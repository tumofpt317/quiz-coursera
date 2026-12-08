import { DEFAULT_AI_CONFIG, normalizeAiConfig, getApiUrl } from './services/openai.js';

const ids = [
  'masterSwitch', 'autoFillSwitch', 'useBankSwitch', 'bankOnlySwitch', 'bankSummary', 'openBankManager',
  'statusBadge', 'detectedCountBadge', 'apiBaseUrl',
  'apiType', 'openaiApiKey', 'aiModel', 'saveAiConfig', 'testAiConnection', 'apiStatus', 'apiHostLabel',
  'btnScan', 'btnSolveAll', 'btnStop', 'pageStatus'
];
const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
let settings = { enabled: true, autoFill: true, useBank: true, bankOnly: false, autoSubmitForm: false };
let aiConfig = { ...DEFAULT_AI_CONFIG };
let pageTabId = null;
let ready = false;
let configBusy = false;
let actionBusy = false;
let taskRunning = false;
let scanning = false;
let configDirty = false;
let polling = false;
let pollTimer = null;
let previousPhase = 'idle';

function normalizeSettings(raw = {}) {
  const useBank = raw.useBank !== false;
  return {
    enabled: raw.enabled !== false,
    autoFill: raw.autoFill !== false,
    useBank,
    bankOnly: useBank && raw.bankOnly === true,
    autoSubmitForm: raw.autoSubmitForm === true
  };
}

function backgroundRequest(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error('Không liên lạc được background. Hãy Reload extension tại chrome://extensions rồi mở lại popup.'));
      } else if (!response?.success) {
        const error = new Error(response?.error || 'Extension không trả kết quả.');
        error.code = response?.code;
        reject(error);
      } else {
        resolve(response.data);
      }
    });
  });
}

function showStatus(element, text, kind = '') {
  element.textContent = text;
  element.className = `status-message${kind ? ` ${kind}` : ''}`;
  element.classList.toggle('hidden', !text);
}

function refreshControls() {
  const busy = !ready || configBusy || actionBusy || taskRunning;
  ui.btnSolveAll.disabled = busy || !settings.enabled;
  ui.btnScan.disabled = !ready || scanning || actionBusy;
  ui.saveAiConfig.disabled = !ready || configBusy || taskRunning;
  ui.testAiConnection.disabled = !ready || configBusy || taskRunning;
  ui.autoFillSwitch.disabled = !ready || taskRunning;
  ui.useBankSwitch.disabled = !ready || taskRunning;
  ui.bankOnlySwitch.disabled = !ready || taskRunning || !settings.useBank;
  ui.btnStop.classList.toggle('hidden', !taskRunning);
  ui.btnStop.disabled = actionBusy;
  ui.statusBadge.textContent = !settings.enabled ? 'Đã tắt' : (taskRunning ? 'Đang xử lý' : 'Đã bật');
  ui.statusBadge.className = `badge ${settings.enabled ? 'active' : 'inactive'}`;
  ui.btnSolveAll.textContent = settings.autoFill ? 'Phân tích & điền tất cả' : 'Phân tích & tô gợi ý tất cả';
}

function renderConfig(config) {
  ui.apiBaseUrl.value = config.apiBaseUrl;
  ui.apiType.value = config.apiType === 'responses' ? 'responses' : 'chat';
  ui.openaiApiKey.value = config.apiKey;
  ui.aiModel.value = config.model;
  try { ui.apiHostLabel.textContent = new URL(config.apiBaseUrl).host; }
  catch { ui.apiHostLabel.textContent = 'OpenAI API'; }
}

function readConfig() {
  return normalizeAiConfig({
    apiBaseUrl: ui.apiBaseUrl.value,
    apiType: ui.apiType.value,
    apiKey: ui.openaiApiKey.value,
    model: ui.aiModel.value,
    timeoutMs: DEFAULT_AI_CONFIG.timeoutMs
  });
}

async function saveConfig(shouldTest = false) {
  if (configBusy) return;
  configBusy = true;
  refreshControls();
  try {
    const config = readConfig();
    if (shouldTest && !config.apiKey) throw new Error('Hãy nhập API key trước khi kiểm tra kết nối.');
    const endpoint = new URL(getApiUrl(config.apiBaseUrl, config.apiType));
    // Request during this button click, before any asynchronous storage/message work.
    const granted = await chrome.permissions.request({ origins: [`${endpoint.protocol}//${endpoint.hostname}/*`] });
    if (!granted) throw new Error('Bạn chưa cấp quyền truy cập API URL. Nhấn Lưu cấu hình để thử lại.');
    const saved = await backgroundRequest({ action: 'SAVE_AI_CONFIG', config });
    aiConfig = saved.aiConfig;
    configDirty = false;
    renderConfig(aiConfig);
    const apiLabel = aiConfig.apiType === 'responses' ? 'Responses' : 'Chat Completions';
    showStatus(ui.apiStatus, aiConfig.apiKey ? `Đã lưu cấu hình (${apiLabel}). Nhấn Kiểm tra kết nối để xác nhận API key và model.` : 'Đã xóa API key đã lưu. Hãy nhập key trước khi phân tích.', aiConfig.apiKey ? 'success' : 'warning');
    if (shouldTest) {
      showStatus(ui.apiStatus, 'Đang kiểm tra API key và model...');
      const result = await backgroundRequest({ action: 'TEST_CONNECTION' });
      showStatus(ui.apiStatus, `Kết nối thành công · ${result.model || aiConfig.model}`, 'success');
    }
  } catch (error) {
    showStatus(ui.apiStatus, error.message, 'error');
  } finally {
    configBusy = false;
    refreshControls();
  }
}

function supportedPage(url) {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' && (parsed.hostname === 'coursera.org' || parsed.hostname.endsWith('.coursera.org')))
      || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname));
  } catch { return false; }
}

async function getPageTab() {
  const tab = pageTabId === null
    ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    : await chrome.tabs.get(pageTabId);
  if (!tab?.id || !supportedPage(tab.url)) throw new Error('Hãy mở trang quiz Coursera rồi mở lại popup.');
  pageTabId = tab.id;
  return tab;
}

async function pageRequest(message, inject = true) {
  const tab = await getPageTab();
  let response;
  try {
    response = await chrome.tabs.sendMessage(tab.id, message);
    if (!response) throw new Error('Chưa có content script.');
  } catch {
    if (!inject) throw new Error('Mất kết nối với trang quiz. Hãy tải lại trang rồi mở lại popup.');
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      response = await chrome.tabs.sendMessage(tab.id, message);
    } catch {
      throw new Error('Không thể đọc trang quiz. Hãy tải lại trang Coursera sau khi Reload extension.');
    }
  }
  if (!response?.success) {
    const error = new Error(response?.error || 'Trang quiz không trả kết quả.');
    error.code = response?.code;
    throw error;
  }
  return response;
}

function renderQuestions(questions) {
  const count = Array.isArray(questions) ? questions.length : 0;
  ui.detectedCountBadge.textContent = `${count} câu hỏi`;
  ui.detectedCountBadge.className = `question-count-badge ${count ? 'success' : 'warning'}`;
}

async function scanPage() {
  if (scanning) return;
  scanning = true;
  ui.detectedCountBadge.textContent = 'Đang quét...';
  ui.detectedCountBadge.className = 'question-count-badge warning';
  refreshControls();
  try {
    const response = await pageRequest({ action: 'SCAN_QUESTIONS' });
    renderQuestions(response.questions || []);
    showStatus(ui.pageStatus, response.questions?.length ? '' : 'Chưa thấy câu hỏi. Hãy cuộn để trang tải thêm câu, rồi Quét lại.');
  } catch (error) {
    renderQuestions([]);
    showStatus(ui.pageStatus, error.message, 'error');
  } finally {
    scanning = false;
    refreshControls();
  }
}

function renderBankStats(stats) {
  if (!stats || typeof stats.total !== 'number' || stats.total === 0) {
    ui.bankSummary.textContent = 'Chưa có câu nào';
    return;
  }
  const courseCount = Array.isArray(stats.courses) ? stats.courses.length : 0;
  ui.bankSummary.textContent = `${stats.total} câu · ${stats.verified || 0} đã xác nhận · ${courseCount} môn`;
}

function refreshBankStats() {
  return backgroundRequest({ action: 'BANK_STATS' })
    .then(data => renderBankStats(data))
    .catch(() => {});
}

function renderProgress(progress) {
  if (!progress) return;
  taskRunning = Boolean(progress.running);
  const currentPhase = progress.phase || 'idle';
  if (currentPhase === 'complete' && previousPhase !== 'complete') {
    refreshBankStats();
  }
  previousPhase = currentPhase;
  if (progress.lastError && !taskRunning) showStatus(ui.pageStatus, progress.lastError, 'error');
  refreshControls();
}

async function pollProgress() {
  if (polling || pageTabId === null) return;
  polling = true;
  try {
    const response = await pageRequest({ action: 'GET_ANALYSIS_PROGRESS' }, false);
    renderProgress(response.progress);
  } catch (error) {
    if (taskRunning) {
      taskRunning = false;
      showStatus(ui.pageStatus, error.message, 'error');
      refreshControls();
    }
    clearInterval(pollTimer);
    pollTimer = null;
  } finally {
    polling = false;
  }
}

function startPolling() {
  if (pollTimer === null) pollTimer = setInterval(pollProgress, 700);
}

async function startAnalysis(scope) {
  if (actionBusy || taskRunning || !settings.enabled) return;
  actionBusy = true;
  refreshControls();
  showStatus(ui.pageStatus, '');
  try {
    if (configDirty) throw new Error('Cấu hình vừa thay đổi. Hãy nhấn Lưu cấu hình trước khi phân tích.');
    if (!aiConfig.apiKey && !settings.useBank) throw new Error('Hãy nhập OpenAI API key và Lưu cấu hình, hoặc bật Ngân hàng câu hỏi trước khi phân tích.');
    const response = await pageRequest({ action: 'START_ANALYSIS', scope });
    renderProgress(response.progress);
    startPolling();
  } catch (error) {
    showStatus(ui.pageStatus, error.message, 'error');
  } finally {
    actionBusy = false;
    refreshControls();
  }
}

async function saveSettings() {
  const previous = settings;
  const useBank = ui.useBankSwitch.checked;
  settings = {
    enabled: ui.masterSwitch.checked,
    autoFill: ui.autoFillSwitch.checked,
    useBank,
    bankOnly: useBank && ui.bankOnlySwitch.checked,
    autoSubmitForm: settings.autoSubmitForm === true
  };
  ui.bankOnlySwitch.checked = settings.bankOnly;
  refreshControls();
  try {
    const result = await backgroundRequest({ action: 'SAVE_SETTINGS', settings });
    settings = normalizeSettings(result.settings);
    ui.useBankSwitch.checked = settings.useBank;
    ui.bankOnlySwitch.checked = settings.bankOnly;
  } catch (error) {
    settings = previous;
    ui.masterSwitch.checked = settings.enabled;
    ui.autoFillSwitch.checked = settings.autoFill;
    ui.useBankSwitch.checked = settings.useBank;
    ui.bankOnlySwitch.checked = settings.bankOnly;
    showStatus(ui.pageStatus, error.message, 'error');
  }
  refreshControls();
}

ui.saveAiConfig.addEventListener('click', () => saveConfig(false));
ui.testAiConnection.addEventListener('click', () => saveConfig(true));
[ui.apiBaseUrl, ui.apiType, ui.openaiApiKey, ui.aiModel].forEach(input => input.addEventListener('input', () => {
  configDirty = true;
  showStatus(ui.apiStatus, 'Cấu hình chưa lưu.', 'warning');
}));
ui.masterSwitch.addEventListener('change', saveSettings);
ui.autoFillSwitch.addEventListener('change', saveSettings);
ui.useBankSwitch.addEventListener('change', saveSettings);
ui.bankOnlySwitch.addEventListener('change', saveSettings);
ui.openBankManager.addEventListener('click', () => {
  chrome.runtime.openOptionsPage?.();
});
ui.btnScan.addEventListener('click', scanPage);
ui.btnSolveAll.addEventListener('click', () => startAnalysis('all'));
ui.btnStop.addEventListener('click', async () => {
  actionBusy = true;
  refreshControls();
  try {
    const response = await pageRequest({ action: 'STOP_ANALYSIS' }, false);
    renderProgress(response.progress);
  } catch (error) {
    showStatus(ui.pageStatus, error.message, 'error');
  } finally {
    actionBusy = false;
    refreshControls();
  }
});
window.addEventListener('unload', () => clearInterval(pollTimer));

async function initialize() {
  refreshControls();
  try {
    const state = await backgroundRequest({ action: 'GET_STATE' });
    settings = normalizeSettings(state.settings);
    aiConfig = state.aiConfig;
    renderConfig(aiConfig);
    ui.masterSwitch.checked = settings.enabled;
    ui.autoFillSwitch.checked = settings.autoFill;
    ui.useBankSwitch.checked = settings.useBank;
    ui.bankOnlySwitch.checked = settings.bankOnly;
    if (aiConfig.apiKey) showStatus(ui.apiStatus, 'Đã có cấu hình đã lưu. Bạn có thể kiểm tra kết nối trước khi điền.');
    ready = true;
    refreshControls();
    refreshBankStats();
    await scanPage();
    if (pageTabId !== null) {
      await pollProgress();
      startPolling();
    }
  } catch (error) {
    showStatus(ui.apiStatus, error.message, 'error');
  }
}
initialize();
