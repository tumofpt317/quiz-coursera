import {
  DEFAULT_AI_CONFIG,
  normalizeAiConfig,
  normalizePayload,
  getApiUrl,
  analyzeQuizQuestion,
  analyzeAssignment,
  testConnection
} from './services/openai.js';
import {
  computeKeys,
  lookup,
  recordFeedback,
  getCourseCodes,
  setCourseCode,
  stats,
  listEntries,
  exportBank,
  importBank,
  clearBank,
  deleteEntry
} from './services/questionBank.js';

const DEFAULT_SETTINGS = { enabled: true, autoFill: true, useBank: true, bankOnly: false, autoSubmitForm: false, autoSubmitQuiz: false };
const POPUP_ACTIONS = new Set([
  'GET_STATE',
  'SAVE_AI_CONFIG',
  'SAVE_SETTINGS',
  'TEST_CONNECTION',
  'BANK_STATS',
  'BANK_LIST',
  'BANK_EXPORT',
  'BANK_IMPORT',
  'BANK_CLEAR',
  'BANK_DELETE'
]);
const CONTENT_ACTIONS = new Set([
  'ANALYZE_QUESTION',
  'RECORD_FEEDBACK',
  'GET_BANK_SUMMARY',
  'OPEN_BANK_MANAGER',
  'GET_COURSE_CODE',
  'SET_COURSE_CODE',
  'ANALYZE_ASSIGNMENT'
]);

const bankStorage = {
  get: keys => chrome.storage.local.get(keys),
  set: items => chrome.storage.local.set(items),
  remove: keys => chrome.storage.local.remove(keys)
};

function normalizeSettings(settings = {}) {
  const useBank = settings.useBank !== false;
  return {
    enabled: settings.enabled !== false,
    autoFill: settings.autoFill !== false,
    useBank,
    bankOnly: useBank && settings.bankOnly === true,
    autoSubmitForm: settings.autoSubmitForm === true,
    autoSubmitQuiz: settings.autoSubmitQuiz === true
  };
}

async function getState() {
  const stored = await chrome.storage.local.get(['settings', 'aiConfig']);
  return {
    settings: normalizeSettings(stored.settings),
    aiConfig: { ...DEFAULT_AI_CONFIG, ...(stored.aiConfig || {}) }
  };
}

function permissionPattern(config) {
  const url = new URL(getApiUrl(config.apiBaseUrl, config.apiType));
  // Chrome match patterns grant a host across ports; a port is not part of the pattern.
  return `${url.protocol}//${url.hostname}/*`;
}

function endpointSummary(config) {
  try {
    const url = new URL(getApiUrl(config.apiBaseUrl, config.apiType));
    return `${url.origin}${url.pathname}`;
  } catch {
    return config.apiBaseUrl;
  }
}

function keyFingerprint(apiKey) {
  if (!apiKey) return 'trống';
  return `${apiKey.length} ký tự, kết thúc bằng "${apiKey.slice(-4)}"`;
}

/**
 * 401 invalid_api_key thường do key gửi đi khác key người dùng đang nhìn thấy,
 * hoặc do key của nhà cung cấp/proxy khác bị gửi tới máy chủ mặc định của OpenAI.
 * Gắn thêm thông tin không bí mật để popup chỉ rõ endpoint và vân tay key đã gửi.
 */
function withAuthDiagnostics(error, config) {
  if (error?.code !== 'AUTH_ERROR' || typeof error.message !== 'string') return error;
  let hint = '';
  try {
    if (new URL(config.apiBaseUrl).hostname === 'api.openai.com') {
      hint = ' Lưu ý: API URL đang là máy chủ mặc định api.openai.com. Nếu key do nhà cung cấp hoặc proxy khác cấp, hãy đổi API URL sang endpoint của nhà cung cấp đó.';
    }
  } catch {
    // URL đã được kiểm tra khi lưu cấu hình; phần chẩn đoán không được phép ném lỗi.
  }
  error.message = `${error.message} Yêu cầu đã gửi tới ${endpointSummary(config)} với model ${config.model} và key ${keyFingerprint(config.apiKey)}. Hãy so sánh phần cuối key với trang quản lý API.${hint}`;
  return error;
}

async function requireApiPermission(config) {
  const allowed = await chrome.permissions.contains({ origins: [permissionPattern(config)] });
  if (!allowed) {
    const error = new Error('Chưa có quyền truy cập API URL này. Mở popup và nhấn Lưu cấu hình để cấp quyền.');
    error.code = 'PERMISSION_REQUIRED';
    throw error;
  }
}

function supportedPage(url) {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' && (parsed.hostname === 'coursera.org' || parsed.hostname.endsWith('.coursera.org')))
      || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname));
  } catch {
    return false;
  }
}

function isExtensionPage(sender) {
  if (sender.url) return sender.url.startsWith(chrome.runtime.getURL(''));
  return !sender.tab;
}

function sanitizeCourseInput(course) {
  if (!course || typeof course !== 'object' || Array.isArray(course)) return undefined;
  const code = typeof course.code === 'string' ? course.code.replace(/\s+/g, '').trim().slice(0, 40) : '';
  return {
    slug: typeof course.slug === 'string' ? course.slug.trim().slice(0, 200) : '',
    name: typeof course.name === 'string' ? course.name.replace(/\s+/g, ' ').trim().slice(0, 300) : '',
    ...(code ? { code } : {})
  };
}

function validateFeedbackPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Dữ liệu phản hồi không hợp lệ.');
  }
  if (payload.bankable === false) return false;
  if (typeof payload.prompt !== 'string' || !payload.prompt.trim() || payload.prompt.length > 5000) {
    throw new Error('Nội dung câu hỏi phản hồi không hợp lệ.');
  }
  if (!['multiple_choice', 'multiple_select'].includes(payload.questionType)) {
    throw new Error('Loại câu hỏi phản hồi không hợp lệ.');
  }
  if (!['correct', 'incorrect'].includes(payload.verdict)) {
    throw new Error('Kết quả chấm bài không hợp lệ.');
  }
  if (!Array.isArray(payload.options) || payload.options.length === 0 || payload.options.length > 26 ||
    !payload.options.every(opt => typeof opt === 'string' && opt.trim().length > 0 && opt.length <= 2000)) {
    throw new Error('Danh sách phương án phản hồi không hợp lệ.');
  }
  if (!Array.isArray(payload.selected) || payload.selected.length === 0 || payload.selected.length > payload.options.length ||
    !payload.selected.every(sel => typeof sel === 'string' && sel.trim().length > 0 && sel.length <= 2000)) {
    throw new Error('Đáp án đã chọn trong phản hồi không hợp lệ.');
  }
  return true;
}

async function runAiRequest(task) {
  // Chrome MV3 can suspend an idle worker while a slow model is responding.
  // Only keep it active for this bounded API request, then release the timer.
  const keepAlive = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20000);
  try {
    return await task();
  } finally {
    clearInterval(keepAlive);
  }
}

async function handleMessage(request) {
  const state = await getState();
  switch (request.action) {
    case 'GET_STATE':
      return state;
    case 'SAVE_SETTINGS': {
      const settings = normalizeSettings({ ...state.settings, ...request.settings });
      await chrome.storage.local.set({ settings });
      return { settings };
    }
    case 'SAVE_AI_CONFIG': {
      const aiConfig = normalizeAiConfig(request.config || {});
      await requireApiPermission(aiConfig);
      await chrome.storage.local.set({ aiConfig });
      return { aiConfig };
    }
    case 'TEST_CONNECTION': {
      const config = normalizeAiConfig(state.aiConfig);
      await requireApiPermission(config);
      return runAiRequest(() => testConnection(config)).catch(error => {
        throw withAuthDiagnostics(error, config);
      });
    }
    case 'ANALYZE_QUESTION': {
      if (!state.settings.enabled) {
        const error = new Error('Tiện ích đang tắt. Bật công tắc trong popup trước khi phân tích.');
        error.code = 'DISABLED';
        throw error;
      }
      const payload = request.payload || {};
      const q = normalizePayload(payload);
      const bankKeys = state.settings.useBank && payload.bankable !== false
        ? computeKeys({ prompt: q.question, questionType: q.questionType, optionTexts: q.options.map(opt => opt.text) })
        : null;
      const bankable = Boolean(bankKeys);

      const bankCourseFilter = typeof payload.bankCourseFilter === 'string'
        ? payload.bankCourseFilter.trim().slice(0, 200)
        : '';

      let previouslyWrongLabels = [];
      if (bankable) {
        let hit = await lookup(bankStorage, q, { course: bankCourseFilter }).catch(() => null);
        if (!hit?.usable && bankCourseFilter) {
          // Not found in the selected course: search the whole bank before spending AI quota.
          const globalHit = await lookup(bankStorage, q).catch(() => null);
          if (globalHit?.usable || (!hit && globalHit)) hit = globalHit;
        }
        if (hit?.usable) {
          return {
            questionType: q.questionType,
            answer: hit.answerLabels,
            confidence: hit.entry.confidence ?? null,
            explanation: hit.entry.explanation || '',
            optionAnalysis: [],
            fromBank: true,
            bankStatus: hit.entry.status
          };
        }
        if (hit?.previouslyWrongLabels?.length) {
          previouslyWrongLabels = hit.previouslyWrongLabels;
        }
      }

      if (payload.bankOnlyPass === true) {
        const error = new Error('Chưa có trong ngân hàng.');
        error.code = 'BANK_MISS';
        throw error;
      }

      if (state.settings.bankOnly) {
        const error = new Error('Câu này chưa có trong ngân hàng (đang bật chế độ chỉ dùng ngân hàng).');
        error.code = 'BANK_MISS';
        throw error;
      }

      const config = normalizeAiConfig(state.aiConfig);
      if (!config.apiKey && state.settings.useBank) {
        const error = new Error('Chưa có trong ngân hàng và chưa cấu hình API key.');
        error.code = 'BANK_MISS';
        throw error;
      }

      await requireApiPermission(config);
      const aiPayload = previouslyWrongLabels.length > 0
        ? { ...q, previouslyWrong: previouslyWrongLabels }
        : q;
      const result = await runAiRequest(() => analyzeQuizQuestion(aiPayload, config)).catch(error => {
        throw withAuthDiagnostics(error, config);
      });
      return { ...result, fromBank: false };
    }
    case 'RECORD_FEEDBACK': {
      if (!state.settings.enabled || !state.settings.useBank) {
        return { recorded: false };
      }
      if (!validateFeedbackPayload(request.payload)) {
        return { recorded: false };
      }
      const payload = request.payload;
      return recordFeedback(bankStorage, {
        prompt: payload.prompt,
        questionType: payload.questionType,
        options: payload.options,
        selected: payload.selected,
        verdict: payload.verdict,
        course: sanitizeCourseInput(payload.course)
      });
    }
    case 'GET_COURSE_CODE': {
      const slug = typeof request.slug === 'string' ? request.slug.trim().slice(0, 200) : '';
      if (!slug) return { slug: '', code: '' };
      const codes = await getCourseCodes(bankStorage);
      return { slug, code: codes[slug] || '' };
    }
    case 'SET_COURSE_CODE': {
      const slug = typeof request.slug === 'string' ? request.slug.trim().slice(0, 200) : '';
      if (!slug) throw new Error('Không xác định được môn học để gắn mã môn.');
      return setCourseCode(bankStorage, slug, request.code);
    }
    case 'ANALYZE_ASSIGNMENT': {
      if (!state.settings.enabled) {
        const error = new Error('Tiện ích đang tắt. Bật công tắc trước khi điền form.');
        error.code = 'DISABLED';
        throw error;
      }
      const config = normalizeAiConfig(state.aiConfig);
      await requireApiPermission(config);
      return runAiRequest(() => analyzeAssignment(request.payload, config)).catch(error => {
        throw withAuthDiagnostics(error, config);
      });
    }
    case 'GET_BANK_SUMMARY': {
      const s = await stats(bankStorage);
      const savedCodes = await getCourseCodes(bankStorage);
      const courseMap = new Map(
        s.courses.map((c) => [
          c.slug,
          { slug: c.slug, name: c.name, code: c.code || savedCodes[c.slug] || '', total: c.total, verified: c.verified }
        ])
      );
      for (const [slug, code] of Object.entries(savedCodes)) {
        if (!courseMap.has(slug) && code) {
          courseMap.set(slug, { slug, name: slug, code, total: 0, verified: 0 });
        }
      }
      const courses = [...courseMap.values()];
      return { total: s.total, verified: s.verified, courseCount: s.courses.length, courses };
    }
    case 'OPEN_BANK_MANAGER': {
      await chrome.runtime.openOptionsPage?.();
      return { opened: true };
    }
    case 'BANK_STATS':
      return stats(bankStorage);
    case 'BANK_LIST':
      return listEntries(bankStorage, request.filter || {});
    case 'BANK_EXPORT':
      return exportBank(bankStorage, request.filter || {});
    case 'BANK_IMPORT':
      return importBank(bankStorage, request.data);
    case 'BANK_CLEAR':
      return clearBank(bankStorage, request.filter || {});
    case 'BANK_DELETE':
      return deleteEntry(bankStorage, request.key);
    default:
      throw new Error('Lệnh không được hỗ trợ.');
  }
}

chrome.runtime.onInstalled.addListener(() => {
  getState()
    .then(state => chrome.storage.local.set(state))
    .catch(() => console.error('[Coursera AI] Không thể khởi tạo cấu hình extension.'));
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !request || typeof request.action !== 'string') return false;
  if (!POPUP_ACTIONS.has(request.action) && !CONTENT_ACTIONS.has(request.action)) return false;
  const extensionPage = isExtensionPage(sender);
  if (POPUP_ACTIONS.has(request.action) && !extensionPage) {
    sendResponse({ success: false, error: 'Lệnh này chỉ có thể thực hiện trong popup extension.', code: 'FORBIDDEN' });
    return false;
  }
  if (!extensionPage && sender.tab && !supportedPage(sender.url || sender.tab.url)) {
    sendResponse({ success: false, error: 'Trang hiện tại không được hỗ trợ.', code: 'FORBIDDEN' });
    return false;
  }

  handleMessage(request)
    .then(data => sendResponse({ success: true, data }))
    .catch(error => sendResponse({
      success: false,
      error: error?.message || 'Không thể xử lý yêu cầu OpenAI.',
      code: error?.code || 'UNKNOWN_ERROR',
      status: error?.status || null
    }));
  return true;
});
