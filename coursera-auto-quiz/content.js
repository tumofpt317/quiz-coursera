(() => {
  'use strict';

  const GUARD_KEY = '__COURSERA_QUIZ_STUDY_ASSISTANT_CONTENT_V2__';
  if (window[GUARD_KEY]) return;
  window[GUARD_KEY] = true;

  const WIDGET_ID = 'coursera-ai-assistant-widget';
  const QUESTION_ID_ATTR = 'data-cqsa-question-id';
  const QUESTION_FP_ATTR = 'data-cqsa-question-fingerprint';
  const CONTAINER_TOKEN_ATTR = 'data-cqsa-container-token';
  const UI_ATTR = 'data-cqsa-ui';
  const HIGHLIGHT_ATTR = 'data-cqsa-highlight';
  const DEFAULT_SETTINGS = Object.freeze({ enabled: true, autoFill: true, useBank: true, bankOnly: false, autoSubmitForm: false, autoSubmitQuiz: false });
  const INCORRECT_MARKERS = new Set(['incorrect', 'not correct', 'not quite', 'try again', 'sai', 'không đúng', 'không chính xác', 'chưa đúng', 'chưa chính xác']);
  const INCORRECT_PREFIXES = ['this should not be selected', "you didn't select all the correct answers", 'không nên chọn'];
  const CORRECT_MARKERS = new Set(['correct', 'nice work', 'good job', 'great job', 'well done', 'đúng', 'chính xác']);
  const POINTS_MARKER_RE = /^(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(point|points|pt|pts|điểm)$/;
  const FEEDBACK_SENT = new Set();
  const QUESTION_CONTAINER_SELECTOR = [
    'fieldset',
    '[role="radiogroup"]',
    '[role="group"]',
    '[data-testid="question-item"]',
    '[data-testid="part-container"]',
    '[data-testid*="question"]',
    '[data-testid*="part"]',
    '[data-e2e="question-container"]',
    '[data-e2e*="question"]',
    '.rc-FormPartsQuestion',
    '.c-quiz-question',
    '.rc-QuizQuestion',
    '[class*="FormPartsQuestion"]',
    '[class*="QuestionItem"]',
    '[class*="quiz-question"]'
  ].join(',');
  const PROMPT_SELECTOR = [
    'legend',
    '[data-testid*="prompt"]',
    '[data-testid*="question-prompt"]',
    '.rc-FormPartsQuestion__contentCell',
    '.rc-QuestionPrompt',
    '.c-quiz-question__prompt',
    '[class*="Prompt"]',
    '[class*="prompt"]',
    'h2',
    'h3'
  ].join(',');
  const CONTROL_SELECTOR = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]';
  const ASSIGNMENT_FIELD_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], .public-DraftEditor-content, .ProseMirror, [data-slate-editor="true"]';
  const QUESTION_STORE = new Map();
  const originalHighlightStyles = new WeakMap();
  let settings = { ...DEFAULT_SETTINGS };
  let pageObserver = null;
  let rescanTimer = null;
  let widget = null;
  let widgetDot = null;
  let widgetCount = null;
  let widgetToggle = null;
  let widgetBody = null;
  let widgetCourseCode = null;
  let widgetSaveCodeButton = null;
  let widgetQuizCourseSelect = null;
  let widgetUseBank = null;
  let widgetBankOnly = null;
  let widgetAutoFill = null;
  let widgetAutoSubmitQuiz = null;
  let widgetFillFormButton = null;
  let widgetAutoGradeButton = null;
  let widgetAutoSubmit = null;
  let widgetBankSection = null;
  let widgetBankSummary = null;
  let widgetBankButton = null;
  let widgetRescanButton = null;
  let widgetHarvestButton = null;
  let widgetSettingsButton = null;
  let widgetButton = null;
  let widgetStopButton = null;
  let widgetEnabledToggle = null;
  let widgetCollapsed = false;
  let bankSectionVisible = false;
  let currentCourseCode = '';
  let selectedQuizCourse = '';
  let quizCourseTouched = false;
  let formBusy = false;
  let gradeBusy = false;
  let gradeStopRequested = false;
  let harvestBusy = false;
  let harvestStopRequested = false;
  const AUTO_GRADE_ROUNDS = 4;
  const AUTO_GRADE_STORAGE_KEY = 'cqsa-auto-grade-run';
  const AUTO_GRADE_TTL_MS = 180000;
  const HARVEST_STORAGE_KEY = 'cqsa-course-harvest-run';
  const HARVEST_TTL_MS = 600000;
  let batchToken = 0;
  let startPending = false;
  let stopRequested = false;
  const analysisProgress = {
    running: false,
    total: 0,
    completed: 0,
    successCount: 0,
    failedCount: 0,
    bankHits: 0,
    submitted: false,
    phase: 'idle',
    message: 'Chưa có lượt phân tích.',
    lastError: null,
    lastResult: null
  };

  function normalizeSettings(raw) {
    const useBank = raw?.useBank !== false;
    return {
      enabled: raw?.enabled !== false,
      autoFill: raw?.autoFill !== false,
      useBank,
      bankOnly: useBank && raw?.bankOnly === true,
      autoSubmitForm: raw?.autoSubmitForm === true,
      autoSubmitQuiz: raw?.autoSubmitQuiz === true
    };
  }

  function readSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(['settings'], (result) => {
          if (chrome.runtime?.lastError) {
            resolve({ ...settings });
            return;
          }
          resolve(normalizeSettings(result?.settings));
        });
      } catch (_error) {
        resolve({ ...settings });
      }
    });
  }

  function isExcludedSection(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return true;
    const text = String(el.innerText || el.textContent || '').toLowerCase();
    return text.includes('honor code') ||
      text.includes('understand and agree') ||
      text.includes('chính sách danh dự') ||
      text.includes('cam kết danh dự') ||
      text.includes('submitting work created with ai') ||
      text.includes('i agree') ||
      (text.includes('i, ') && text.includes('understand'));
  }

  function normalizeText(value) {
    return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  }

  function cleanPromptText(raw) {
    return normalizeText(raw)
      .replace(/\s*[0-9]+([.,][0-9]+)?\s*\/\s*[0-9]+([.,][0-9]+)?\s*(point|points|pts|điểm)\b.*/i, '')
      .replace(/^([0-9]+[.:)]|\bQuestion\s+[0-9]+[.:)]?)\s*/i, '')
      .replace(/\s*[0-9]+(\.[0-9]+)?\s*(point|points|pts|điểm)\b.*/i, '')
      .trim();
  }

  function getAccessibleText(el) {
    if (!el) return '';
    const direct = el.getAttribute?.('aria-label');
    if (direct) return normalizeText(direct);
    const labelledBy = el.getAttribute?.('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '')
        .filter(Boolean)
        .join(' ');
      if (text) return normalizeText(text);
    }
    return '';
  }

  function cleanOptionContent(el, control) {
    if (!el) return getAccessibleText(control);
    const clone = el.cloneNode(true);
    clone.querySelectorAll(`input, svg, [role="img"], .ai-auto-badge, .ai-onpage-btn, [${UI_ATTR}]`).forEach((node) => node.remove());
    const text = normalizeText(clone.innerText || clone.textContent || '');
    if (text) return text.replace(/^([A-Z0-9][.)\-:]\s*)/i, '').trim();
    return getAccessibleText(control) || getAccessibleText(el);
  }

  function isQuestionContainer(el) {
    return el instanceof Element && el.matches(QUESTION_CONTAINER_SELECTOR);
  }

  function isValidControl(el) {
    if (!(el instanceof Element) || el.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
    const role = el.getAttribute('role');
    const inputType = el instanceof HTMLInputElement ? el.type.toLowerCase() : '';
    return inputType === 'radio' || inputType === 'checkbox' || role === 'radio' || role === 'checkbox';
  }

  function controlKind(el) {
    if (el instanceof HTMLInputElement) return el.type.toLowerCase();
    return el.getAttribute('role') === 'checkbox' ? 'checkbox' : 'radio';
  }

  function getAllControls(root = document) {
    const all = Array.from(root.querySelectorAll(CONTROL_SELECTOR)).filter(isValidControl);
    const nativeControls = new Set(all.filter((el) => el instanceof HTMLInputElement));
    return all.filter((el) => {
      // Avoid counting an ARIA wrapper and its native input as two answers.
      if (el instanceof HTMLInputElement) return true;
      return !Array.from(el.querySelectorAll('input[type="radio"], input[type="checkbox"]')).some((input) => nativeControls.has(input));
    }).filter((el) => !isExcludedSection(el.closest('label') || el.parentElement || el));
  }

  function findNearestQuestionContainer(el) {
    let current = el;
    while (current && current !== document.body) {
      if (isQuestionContainer(current)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function groupControls(controls) {
    const assigned = new Set();
    const groups = [];
    const usedControlSet = new Set(controls);

    function addGroup(container, kind, members) {
      const fresh = members.filter((control) => usedControlSet.has(control) && !assigned.has(control));
      if (fresh.length < 2) return;
      fresh.forEach((control) => assigned.add(control));
      groups.push({ container, kind, controls: fresh });
    }

    // First group native controls by name, scoped to their nearest question container.
    // The outer Map uses DOM identity; no element is coerced to a string key.
    const namedScopes = new Map();
    controls.forEach((control) => {
      if (assigned.has(control)) return;
      const name = normalizeText(control.getAttribute('name'));
      if (!name) return;
      const scope = findNearestQuestionContainer(control) || control.closest('form') || document;
      if (!namedScopes.has(scope)) namedScopes.set(scope, new Map());
      const scopeGroups = namedScopes.get(scope);
      const key = `${controlKind(control)}\u0000${name}`;
      if (!scopeGroups.has(key)) scopeGroups.set(key, []);
      scopeGroups.get(key).push(control);
    });
    namedScopes.forEach((scopeGroups, scope) => {
      scopeGroups.forEach((members) => addGroup(scope instanceof Element ? scope : members[0].parentElement, controlKind(members[0]), members));
    });

    // Process recognized question blocks from innermost to outermost. Once a control
    // belongs to a smaller block, its ancestor cannot create a duplicate question.
    const containers = Array.from(document.querySelectorAll(QUESTION_CONTAINER_SELECTOR))
      .filter((el) => !isExcludedSection(el))
      .sort((a, b) => {
        const depth = (el) => {
          let n = 0;
          while (el && el.parentElement) { n++; el = el.parentElement; }
          return n;
        };
        return depth(b) - depth(a);
      });
    containers.forEach((container) => {
      const inside = controls.filter((control) => !assigned.has(control) && container.contains(control));
      const kinds = new Set(inside.map(controlKind));
      kinds.forEach((kind) => addGroup(container, kind, inside.filter((control) => controlKind(control) === kind)));
    });

    // Accessible controls without a recognized wrapper: cluster by a shared ARIA
    // name within an actual DOM scope, then by the nearest ancestor containing peers.
    const remaining = controls.filter((control) => !assigned.has(control));
    const ariaScopes = new Map();
    remaining.forEach((control) => {
      const name = getAccessibleText(control) || normalizeText(control.getAttribute('aria-labelledby'));
      if (!name) return;
      const scope = findNearestQuestionContainer(control) || control.closest('form') || control.parentElement || document;
      if (!ariaScopes.has(scope)) ariaScopes.set(scope, new Map());
      const key = `${controlKind(control)}\u0000${name}`;
      if (!ariaScopes.get(scope).has(key)) ariaScopes.get(scope).set(key, []);
      ariaScopes.get(scope).get(key).push(control);
    });
    ariaScopes.forEach((scopeGroups, scope) => {
      scopeGroups.forEach((members) => addGroup(scope instanceof Element ? scope : members[0].parentElement, controlKind(members[0]), members));
    });

    controls.forEach((control) => {
      if (assigned.has(control)) return;
      let ancestor = control.parentElement;
      while (ancestor && ancestor !== document.body) {
        const peers = controls.filter((other) => !assigned.has(other) && controlKind(other) === controlKind(control) && ancestor.contains(other));
        if (peers.length >= 2) {
          addGroup(ancestor, controlKind(control), peers);
          return;
        }
        ancestor = ancestor.parentElement;
      }
    });

    return groups.sort((a, b) => {
      if (a.container === b.container) return 0;
      const relation = a.container.compareDocumentPosition(b.container);
      return relation & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
  }

  function findOptionElement(control) {
    if (control instanceof HTMLInputElement) {
      return control.closest('label') || control.labels?.[0] || control.parentElement || control;
    }
    return control.closest('label') || control;
  }

  function findPromptInScope(scope, firstOption) {
    let current = scope;
    for (let level = 0; current && current !== document.body && level < 4; level++, current = current.parentElement) {
      const accessible = getAccessibleText(current);
      if (accessible && (current === scope || current.getAttribute('role') === 'group' || current.getAttribute('role') === 'radiogroup')) {
        return cleanPromptText(accessible);
      }
      const candidates = [];
      if (current.matches?.(PROMPT_SELECTOR)) candidates.push(current);
      candidates.push(...current.querySelectorAll(PROMPT_SELECTOR));
      for (const candidate of candidates) {
        if (firstOption && (candidate === firstOption || firstOption.contains(candidate))) continue;
        const text = cleanPromptText(candidate.innerText || candidate.textContent || '');
        if (text.length > 3) return text;
      }
    }

    if (!scope || !firstOption) return '';
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      if (firstOption.contains(node)) break;
      const value = normalizeText(node.nodeValue);
      if (value.length > 1 && !/^[0-9]+([.,][0-9]+)?(?:\s*\/\s*[0-9]+([.,][0-9]+)?)?\s*(point|points|pts|điểm)/i.test(value)) parts.push(value);
    }
    return cleanPromptText(parts.join(' '));
  }

  function hashString(value) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
  }

  function createFingerprint(prompt, questionType, options) {
    const content = JSON.stringify({
      version: 1,
      prompt: normalizeText(prompt),
      questionType,
      options: options.map((option) => [option.label, normalizeText(option.text)])
    });
    return `v1-${content.length}-${hashString(content)}`;
  }

  function createContainerToken(container, fingerprint) {
    let token = container.getAttribute(CONTAINER_TOKEN_ATTR);
    if (!token) {
      const semanticId = [container.id, container.getAttribute('data-testid'), container.getAttribute('data-e2e')]
        .filter(Boolean).join('|');
      const entropy = `${semanticId}|${fingerprint}|${Date.now()}|${Math.random()}`;
      token = hashString(entropy);
      container.setAttribute(CONTAINER_TOKEN_ATTR, token);
    }
    return token;
  }

  function createQuestionId(container, fingerprint, questionType, idsInScan) {
    const savedFingerprint = container.getAttribute(QUESTION_FP_ATTR);
    const savedId = container.getAttribute(QUESTION_ID_ATTR);
    if (savedFingerprint === fingerprint && savedId && !idsInScan.has(savedId)) {
      idsInScan.add(savedId);
      return savedId;
    }
    const semanticId = [container.id, container.getAttribute('data-testid'), container.getAttribute('data-e2e')]
      .filter(Boolean).join('|');
    const identity = semanticId || createContainerToken(container, fingerprint);
    let id = `cqsa-${hashString(`${identity}|${questionType}|${fingerprint}`)}`;
    if (idsInScan.has(id)) id = `${id}-${createContainerToken(container, fingerprint)}`;
    container.setAttribute(QUESTION_ID_ATTR, id);
    container.setAttribute(QUESTION_FP_ATTR, fingerprint);
    idsInScan.add(id);
    return id;
  }

  function extractQuestionsFromPage() {
    QUESTION_STORE.clear();
    const controls = getAllControls();
    const groups = groupControls(controls);
    const extracted = [];
    const idsInScan = new Set();

    groups.forEach((group) => {
      const options = group.controls.map((control, index) => {
        const label = String.fromCharCode(65 + index);
        const optionEl = findOptionElement(control);
        const text = cleanOptionContent(optionEl, control) || getAccessibleText(control) || `Phương án ${label}`;
        return { label, text, elementIndex: index, inputEl: control, optEl: optionEl };
      });
      if (options.length < 2) return;

      const firstOption = options[0].optEl || options[0].inputEl;
      const rawPrompt = findPromptInScope(group.container, firstOption);
      const hasPrompt = Boolean(rawPrompt);
      const questionNumber = extracted.length + 1;
      const prompt = rawPrompt || `Câu hỏi ${questionNumber}`;
      const questionType = group.kind === 'checkbox' ? 'multiple_select' : 'multiple_choice';
      const fingerprint = createFingerprint(rawPrompt, questionType, options);
      const id = createQuestionId(group.container || options[0].inputEl.parentElement, fingerprint, questionType, idsInScan);
      const question = {
        id,
        questionNumber,
        questionType,
        prompt,
        hasPrompt,
        options: options.map(({ label, text, elementIndex }) => ({ label, text, elementIndex })),
        fingerprint
      };

      QUESTION_STORE.set(id, {
        ...question,
        container: group.container,
        options
      });
      extracted.push(question);
    });

    return extracted;
  }

  function parseTargetAnswers(answers, options) {
    if (!Array.isArray(answers)) return [];
    const matched = new Set();
    answers.forEach((rawAnswer) => {
      if (rawAnswer === undefined || rawAnswer === null) return;
      const answer = normalizeText(rawAnswer);
      if (!answer) return;
      const upper = answer.toUpperCase();
      const labelMatch = upper.match(/^(?:OPTION|ANSWER|ĐÁP\s*ÁN|LỰA\s*CHỌN)?\s*[:\-]?\s*\[?([A-Z])\]?(?:[.)\s:\-]|$)/i);
      if (labelMatch) {
        const option = options.find((item) => item.label.toUpperCase() === labelMatch[1]);
        if (option) matched.add(option.label);
        return;
      }
      const numberMatch = answer.match(/^(\d+)$/);
      if (numberMatch) {
        const index = Number(numberMatch[1]) - 1;
        if (index >= 0 && index < options.length) matched.add(options[index].label);
        return;
      }
      const exact = options.find((item) => normalizeText(item.text).toLowerCase() === answer.toLowerCase());
      if (exact) matched.add(exact.label);
    });
    return options.filter((option) => matched.has(option.label));
  }

  function clearOldHighlights(question) {
    const elements = new Set(question.options.map((option) => option.optEl).filter(Boolean));
    elements.forEach((el) => {
      const original = originalHighlightStyles.get(el);
      if (original) {
        Object.entries(original).forEach(([property, value]) => {
          if (value.value) el.style.setProperty(property, value.value, value.priority);
          else el.style.removeProperty(property);
        });
        originalHighlightStyles.delete(el);
      }
      el.removeAttribute(HIGHLIGHT_ATTR);
      el.querySelectorAll(`.ai-auto-badge[${UI_ATTR}="badge"]`).forEach((badge) => badge.remove());
    });
  }

  function highlightOption(opt) {
    const el = opt.optEl;
    if (!el) return;
    if (!originalHighlightStyles.has(el)) {
      const original = {};
      ['background-color', 'border-color', 'border-width', 'border-style', 'border-radius', 'box-shadow', 'transition']
        .forEach((property) => {
          original[property] = {
            value: el.style.getPropertyValue(property),
            priority: el.style.getPropertyPriority(property)
          };
        });
      originalHighlightStyles.set(el, original);
    }
    el.setAttribute(HIGHLIGHT_ATTR, 'true');
    el.style.setProperty('transition', 'all 0.3s ease');
    el.style.setProperty('background-color', '#dcfce7');
    el.style.setProperty('border-color', '#16a34a');
    el.style.setProperty('border-width', '2px');
    el.style.setProperty('border-style', 'solid');
    el.style.setProperty('border-radius', '8px');
    el.style.setProperty('box-shadow', '0 0 0 4px rgba(22, 163, 74, 0.25)');
    let badge = el.querySelector(`.ai-auto-badge[${UI_ATTR}="badge"]`);
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'ai-auto-badge';
      badge.setAttribute(UI_ATTR, 'badge');
      badge.style.cssText = 'color:#15803d;font-weight:bold;font-size:11px;margin-left:8px;display:inline-block;';
      el.appendChild(badge);
    }
    badge.textContent = ` AI: ${opt.label}`;
  }

  function isDisabledOrReadOnly(control) {
    if (control.matches?.(':disabled') || control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true') return true;
    if (control instanceof HTMLInputElement && control.readOnly) return true;
    return control.getAttribute('aria-readonly') === 'true';
  }

  function getChecked(control) {
    if (control instanceof HTMLInputElement) return Boolean(control.checked);
    return control.getAttribute('aria-checked') === 'true';
  }

  function canSafelyClick(control) {
    if (isDisabledOrReadOnly(control)) return false;
    // A role control implemented as a submit button/link could navigate or submit.
    if (control instanceof HTMLButtonElement && control.type.toLowerCase() !== 'button') return false;
    if (control instanceof HTMLAnchorElement) return false;
    return true;
  }

  function safeControlClick(control) {
    const form = control.closest('form');
    const blockSubmit = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (form) form.addEventListener('submit', blockSubmit, true);
    try {
      control.click();
    } finally {
      if (form) form.removeEventListener('submit', blockSubmit, true);
    }
  }

  function scrollToQuestion(question) {
    if (question.container?.isConnected && typeof question.container.scrollIntoView === 'function') {
      question.container.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function errorResult(error, code) {
    return { success: false, error, code };
  }

  async function applyAnswerRequest(request, legacy = false) {
    const questionId = request?.questionId;
    if (typeof questionId !== 'string' || !questionId) return errorResult('Thiếu mã câu hỏi.', 'invalid_request');
    if (!legacy && (typeof request?.fingerprint !== 'string' || !request.fingerprint)) {
      return errorResult('Thiếu fingerprint của câu hỏi.', 'invalid_request');
    }
    if (request?.mode && request.mode !== 'fill' && request.mode !== 'highlight') {
      return errorResult('Mode không hợp lệ.', 'invalid_request');
    }
    const mode = legacy ? 'highlight' : (request.mode || 'highlight');
    settings = await readSettings();
    if (!settings.enabled) return errorResult('Tiện ích đang tắt; không áp dụng kết quả.', 'disabled');
    if (mode === 'fill' && !settings.autoFill) return errorResult('AutoFill đã bị tắt; cần phân tích lại ở chế độ hiện tại.', 'settings_changed');
    if (request.batchToken !== undefined &&
      (request.batchToken !== batchToken || stopRequested || !analysisProgress.running)) {
      return errorResult('Lượt phân tích đã dừng; bỏ qua kết quả đang chờ.', 'stopped');
    }

    // Read the live DOM after asynchronous settings work and again after React commits.
    function currentQuestion() {
      extractQuestionsFromPage();
      const current = QUESTION_STORE.get(questionId);
      if (!current || (!legacy && current.fingerprint !== request.fingerprint)) return null;
      return current;
    }
    let question = currentQuestion();
    if (!question) return errorResult('Câu hỏi hoặc phương án đã thay đổi. Hãy quét và phân tích lại.', 'stale_question');
    if (!legacy) {
      const labels = new Set(question.options.map((option) => option.label));
      const valid = Array.isArray(request.answers) && request.answers.length > 0 &&
        request.answers.every((answer) => typeof answer === 'string' && /^[A-Z]$/i.test(answer.trim()) && labels.has(answer.trim().toUpperCase()));
      if (!valid) return errorResult('Nhãn đáp án không hợp lệ; không thay đổi lựa chọn.', 'invalid_answer');
      const unique = new Set(request.answers.map((answer) => answer.trim().toUpperCase()));
      if (unique.size !== request.answers.length || (question.questionType === 'multiple_choice' && unique.size !== 1)) {
        return errorResult('Đáp án trùng hoặc nhiều nhãn cho câu chọn một; không thay đổi lựa chọn.', 'invalid_answer');
      }
    }
    const targets = parseTargetAnswers(request.answers, question.options);
    if (targets.length === 0) return errorResult('Không có nhãn đáp án nào khớp với phương án hiện tại.', 'no_match');
    const targetLabels = new Set(targets.map((option) => option.label));
    if (mode === 'fill' && question.options.some((option) =>
      getChecked(option.inputEl) !== targetLabels.has(option.label) && !canSafelyClick(option.inputEl))) {
      return errorResult('Phương án bị khóa hoặc chỉ đọc; không thể điền câu này.', 'fill_failed');
    }
    clearOldHighlights(question);
    scrollToQuestion(question);
    if (mode === 'highlight') {
      targets.forEach(highlightOption);
      return { success: true, detail: { matched: targets.length, filled: 0, selectedChars: targets.map((option) => option.label) } };
    }

    let filled = 0;
    if (question.questionType === 'multiple_choice') {
      const target = targets[0];
      if (!getChecked(target.inputEl)) {
        safeControlClick(target.inputEl);
        filled++;
      }
      // Nameless native radios are independent in the browser. Synchronize only
      // these controls; named/ARIA groups must update through their click handlers.
      if (target.inputEl instanceof HTMLInputElement && !target.inputEl.name) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
        question.options.forEach((option) => {
          const control = option.inputEl;
          if (!targetLabels.has(option.label) && control instanceof HTMLInputElement &&
            !control.name && control.isConnected && getChecked(control)) {
            setter.call(control, false);
            control.dispatchEvent(new Event('input', { bubbles: true }));
            control.dispatchEvent(new Event('change', { bubbles: true }));
            filled++;
          }
        });
      }
    } else {
      for (const label of question.options.map((option) => option.label)) {
        if (question.options.some((option) => !option.inputEl.isConnected)) {
          question = currentQuestion();
          if (!question) return errorResult('Trang đã đổi trong lúc điền. Hãy quét lại.', 'stale_question');
        }
        const option = question.options.find((item) => item.label === label);
        if (getChecked(option.inputEl) === targetLabels.has(label)) continue;
        if (!canSafelyClick(option.inputEl)) return errorResult('Phương án vừa bị khóa; hãy kiểm tra lại câu hỏi.', 'fill_failed');
        safeControlClick(option.inputEl);
        filled++;
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    question = currentQuestion();
    if (!question) return errorResult('Trang đã đổi trong lúc điền; chưa thể xác nhận kết quả.', 'stale_question');
    const actualSelected = question.options.filter((option) => getChecked(option.inputEl));
    const exact = question.options.every((option) => option.inputEl.isConnected && getChecked(option.inputEl) === targetLabels.has(option.label));
    if (!exact) return errorResult('Không thể xác nhận đã điền chính xác tất cả phương án; đáp án chưa được báo thành công.', 'fill_failed');
    question.options.filter((option) => targetLabels.has(option.label)).forEach(highlightOption);
    return { success: true, detail: { matched: targets.length, filled, selectedChars: actualSelected.map((option) => option.label) } };
  }

  function createWidgetCheckbox(id, labelText) {
    const label = document.createElement('label');
    label.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font-size:13px;color:#334155;cursor:pointer;user-select:none;';
    const input = document.createElement('input');
    input.id = id;
    input.type = 'checkbox';
    input.style.cssText = 'width:15px;height:15px;accent-color:#2563eb;cursor:pointer;margin:0;';
    input.addEventListener('change', handleWidgetSettingChange);
    const span = document.createElement('span');
    span.textContent = labelText;
    label.append(input, span);
    return { label, input };
  }

  function persistWidgetSettings(next) {
    settings = normalizeSettings(next);
    renderWidgetState();
    try {
      chrome.storage.local.set({ settings });
    } catch (_error) {
      // Keep updated in-memory settings if storage is unavailable.
    }
  }

  function handleWidgetSettingChange() {
    if (analysisProgress.running || formBusy) {
      renderWidgetState();
      return;
    }
    const autoSubmitQuiz = widgetAutoSubmitQuiz ? widgetAutoSubmitQuiz.checked : settings.autoSubmitQuiz;
    const autoSubmitForm = widgetAutoSubmit ? widgetAutoSubmit.checked : settings.autoSubmitForm;
    persistWidgetSettings({ ...settings, autoSubmitQuiz, autoSubmitForm });
  }

  function handleWidgetEnabledToggle() {
    if (analysisProgress.running || formBusy) return;
    persistWidgetSettings({ ...settings, enabled: !settings.enabled });
    updateWidgetCount(QUESTION_STORE.size);
  }

  function syncDefaultQuizCourseSelection() {
    if (!widgetQuizCourseSelect || quizCourseTouched) return;
    const info = getCourseInfo();
    const opts = Array.from(widgetQuizCourseSelect.options);
    let nextValue = selectedQuizCourse;
    if (currentCourseCode && opts.some((opt) => opt.value === currentCourseCode)) {
      nextValue = currentCourseCode;
    } else if (info.slug && opts.some((opt) => opt.value === info.slug)) {
      nextValue = info.slug;
    }
    if (nextValue !== undefined && opts.some((opt) => opt.value === nextValue)) {
      selectedQuizCourse = nextValue;
      widgetQuizCourseSelect.value = nextValue;
    }
  }

  function populateQuizCourseOptions(courses) {
    if (!widgetQuizCourseSelect) return;
    const prevSelection = selectedQuizCourse;
    const items = new Map();
    for (const course of Array.isArray(courses) ? courses : []) {
      const value = course?.code || course?.slug || '';
      if (!value) continue;
      const existing = items.get(value);
      const labelBase = course.code || (course.name ? course.name.slice(0, 22) : '') || course.slug;
      const verified = Number(course.verified) || 0;
      if (!existing) {
        items.set(value, { value, labelBase, verified });
      } else {
        existing.verified += verified;
      }
    }

    widgetQuizCourseSelect.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = 'Tất cả ngân hàng';
    widgetQuizCourseSelect.appendChild(allOpt);

    for (const item of items.values()) {
      const opt = document.createElement('option');
      opt.value = item.value;
      opt.textContent = `${item.labelBase} (${item.verified})`;
      widgetQuizCourseSelect.appendChild(opt);
    }

    selectedQuizCourse = prevSelection && items.has(prevSelection) ? prevSelection : '';
    widgetQuizCourseSelect.value = selectedQuizCourse;
    syncDefaultQuizCourseSelection();
  }

  function loadCourseCode() {
    const info = getCourseInfo();
    if (widgetCourseCode) {
      widgetCourseCode.placeholder = info.name
        ? `Mã môn lưu (${info.name.slice(0, 18)})`
        : 'Mã môn lưu (vd: ENW493c)';
    }
    if (!info.slug) return;
    try {
      chrome.runtime.sendMessage({ action: 'GET_COURSE_CODE', slug: info.slug }, (response) => {
        if (chrome.runtime?.lastError) return;
        const code = typeof response?.data?.code === 'string' ? response.data.code : '';
        currentCourseCode = code;
        if (widgetCourseCode && document.activeElement !== widgetCourseCode) {
          widgetCourseCode.value = code;
        }
        syncDefaultQuizCourseSelection();
      });
    } catch (_error) {
      // Ignore if runtime is unavailable.
    }
  }

  function handleWidgetSaveCourseCode() {
    const info = getCourseInfo();
    if (!info.slug) {
      if (widgetCount) widgetCount.textContent = 'Không rõ môn học';
      return;
    }
    const raw = widgetCourseCode ? widgetCourseCode.value : '';
    const cleanCode = String(raw || '').replace(/\s+/g, '').trim().slice(0, 40);
    if (widgetCourseCode) widgetCourseCode.value = cleanCode;
    try {
      chrome.runtime.sendMessage({ action: 'SET_COURSE_CODE', slug: info.slug, code: cleanCode }, (response) => {
        if (chrome.runtime?.lastError || !response?.success) {
          if (widgetCount) widgetCount.textContent = response?.error || 'Lỗi lưu mã môn';
          return;
        }
        currentCourseCode = response.data?.code || '';
        if (widgetCourseCode) widgetCourseCode.value = currentCourseCode;
        if (widgetCount) {
          widgetCount.textContent = currentCourseCode ? `Đã lưu mã ${currentCourseCode}` : 'Đã xóa mã môn';
        }
        refreshWidgetBankSummary();
      });
    } catch (_error) {
      // Ignore if runtime is unavailable.
    }
  }

  function handleWidgetOpenBank() {
    try {
      chrome.runtime.sendMessage({ action: 'OPEN_BANK_MANAGER' }, () => { void chrome.runtime?.lastError; });
    } catch (_error) {
      // Ignore if runtime is unavailable.
    }
  }

  function handleWidgetRescan() {
    if (analysisProgress.running || formBusy || gradeBusy || harvestBusy) return;
    const questions = extractQuestionsFromPage();
    analysisProgress.phase = 'idle';
    updateWidgetCount(questions.length);
    refreshWidgetBankSummary();
  }

  function refreshWidgetBankSummary() {
    if (!widgetBankSummary && !widgetQuizCourseSelect) return;
    try {
      chrome.runtime.sendMessage({ action: 'GET_BANK_SUMMARY' }, (response) => {
        if (chrome.runtime?.lastError) return;
        const data = response?.success ? response.data : null;
        populateQuizCourseOptions(Array.isArray(data?.courses) ? data.courses : []);
        if (!widgetBankSummary) return;
        if (!data || typeof data.total !== 'number' || data.total === 0) {
          widgetBankSummary.textContent = 'Chưa có câu nào';
          return;
        }
        widgetBankSummary.textContent = `${data.total} câu · ${data.verified || 0} xác nhận · ${data.courseCount || 0} môn`;
      });
    } catch (_error) {
      // Summary refresh is best-effort.
    }
  }

  function toggleWidgetCollapse() {
    widgetCollapsed = !widgetCollapsed;
    if (widgetBody) widgetBody.style.display = widgetCollapsed ? 'none' : 'flex';
    if (widgetToggle) {
      widgetToggle.textContent = widgetCollapsed ? '+' : '−';
      widgetToggle.setAttribute('aria-expanded', String(!widgetCollapsed));
      widgetToggle.title = widgetCollapsed ? 'Mở rộng bảng điều khiển' : 'Thu gọn bảng điều khiển';
    }
  }

  function ensureWidget() {
    if (widget?.isConnected) return widget;
    widget = document.getElementById(WIDGET_ID);
    if (widget) {
      widgetDot = widget.querySelector('#ai-widget-dot');
      widgetCount = widget.querySelector('#ai-widget-count');
      widgetToggle = widget.querySelector('#ai-widget-toggle');
      widgetBody = widget.querySelector('#ai-widget-body');
      widgetCourseCode = widget.querySelector('#ai-widget-course-code');
      widgetSaveCodeButton = widget.querySelector('#ai-widget-save-code');
      widgetQuizCourseSelect = widget.querySelector('#ai-widget-quiz-course');
      widgetUseBank = widget.querySelector('#ai-widget-use-bank');
      widgetBankOnly = widget.querySelector('#ai-widget-bank-only');
      widgetAutoFill = widget.querySelector('#ai-widget-autofill');
      widgetAutoSubmitQuiz = widget.querySelector('#ai-widget-auto-submit-quiz');
      widgetFillFormButton = widget.querySelector('#ai-widget-btn-fill-form');
      widgetAutoGradeButton = widget.querySelector('#ai-widget-btn-auto-grade');
      widgetAutoSubmit = widget.querySelector('#ai-widget-auto-submit');
      widgetBankSection = widget.querySelector('#ai-widget-bank-section');
      widgetBankSummary = widget.querySelector('#ai-widget-bank-summary');
      widgetBankButton = widget.querySelector('#ai-widget-btn-bank');
      widgetRescanButton = widget.querySelector('#ai-widget-btn-rescan');
      widgetHarvestButton = widget.querySelector('#ai-widget-btn-harvest-course');
      widgetSettingsButton = widget.querySelector('#ai-widget-btn-settings');
      widgetButton = widget.querySelector('#ai-widget-btn-solve-all');
      widgetStopButton = widget.querySelector('#ai-widget-btn-stop');
      widgetEnabledToggle = widget.querySelector('#ai-widget-enabled-toggle');
      return widget;
    }

    widget = document.createElement('div');
    widget.id = WIDGET_ID;
    widget.setAttribute(UI_ATTR, 'widget');
    widget.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:999999;width:350px;background:#ffffff;color:#1e293b;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 6px 24px rgba(15,23,42,.14);display:flex;flex-direction:column;gap:10px;font-size:14px;';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;gap:8px;';

    widgetDot = document.createElement('span');
    widgetDot.id = 'ai-widget-dot';
    widgetDot.style.cssText = 'display:inline-block;flex-shrink:0;width:10px;height:10px;border-radius:50%;background:#22c55e;';

    const title = document.createElement('strong');
    title.textContent = 'Coursera Quiz AI';
    title.style.cssText = 'color:#0f172a;font-size:15px;font-weight:700;white-space:nowrap;';

    widgetCount = document.createElement('span');
    widgetCount.id = 'ai-widget-count';
    widgetCount.style.cssText = 'margin-left:auto;color:#64748b;font-size:13px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    widgetCount.textContent = 'Đang quét...';

    widgetToggle = document.createElement('button');
    widgetToggle.id = 'ai-widget-toggle';
    widgetToggle.type = 'button';
    widgetToggle.textContent = '−';
    widgetToggle.title = 'Thu gọn bảng điều khiển';
    widgetToggle.setAttribute('aria-expanded', 'true');
    widgetToggle.style.cssText = 'background:transparent;color:#64748b;border:none;border-radius:6px;width:26px;height:26px;line-height:24px;text-align:center;font-size:18px;cursor:pointer;flex-shrink:0;padding:0;';
    widgetToggle.addEventListener('click', toggleWidgetCollapse);
    header.append(widgetDot, title, widgetCount, widgetToggle);

    widgetBody = document.createElement('div');
    widgetBody.id = 'ai-widget-body';
    widgetBody.style.cssText = 'display:flex;flex-direction:column;gap:10px;border-top:1px solid #f1f5f9;padding-top:10px;';

    const quizSection = document.createElement('div');
    quizSection.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    const quizActionRow = document.createElement('div');
    quizActionRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';

    const quizLabel = document.createElement('span');
    quizLabel.textContent = 'Quiz';
    quizLabel.style.cssText = 'font-size:13px;font-weight:600;color:#475569;';

    const quizButtons = document.createElement('div');
    quizButtons.style.cssText = 'display:flex;align-items:center;gap:6px;';

    widgetButton = document.createElement('button');
    widgetButton.id = 'ai-widget-btn-solve-all';
    widgetButton.type = 'button';
    widgetButton.textContent = '▶ Chọn đáp án';
    widgetButton.style.cssText = 'background:#2563eb;color:#ffffff;border:none;padding:7px 14px;border-radius:6px;font-weight:600;font-size:13px;white-space:nowrap;cursor:pointer;';
    widgetButton.addEventListener('click', handleWidgetAnalysis);

    widgetStopButton = document.createElement('button');
    widgetStopButton.id = 'ai-widget-btn-stop';
    widgetStopButton.type = 'button';
    widgetStopButton.textContent = 'Dừng';
    widgetStopButton.style.cssText = 'display:none;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;padding:7px 12px;border-radius:6px;font-weight:600;font-size:13px;white-space:nowrap;cursor:pointer;';
    widgetStopButton.addEventListener('click', stopAnalysis);

    quizButtons.append(widgetButton, widgetStopButton);
    quizActionRow.append(quizLabel, quizButtons);

    const quizCourseRow = document.createElement('div');
    quizCourseRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const quizCourseLabel = document.createElement('span');
    quizCourseLabel.textContent = 'Mã môn:';
    quizCourseLabel.style.cssText = 'font-size:12px;font-weight:600;color:#64748b;white-space:nowrap;';
    widgetQuizCourseSelect = document.createElement('select');
    widgetQuizCourseSelect.id = 'ai-widget-quiz-course';
    widgetQuizCourseSelect.style.cssText = 'flex:1;min-width:0;padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#ffffff;color:#0f172a;font-size:13px;';
    const defaultCourseOpt = document.createElement('option');
    defaultCourseOpt.value = '';
    defaultCourseOpt.textContent = 'Tất cả ngân hàng';
    widgetQuizCourseSelect.appendChild(defaultCourseOpt);
    widgetQuizCourseSelect.addEventListener('change', () => {
      selectedQuizCourse = widgetQuizCourseSelect.value;
      quizCourseTouched = true;
    });
    quizCourseRow.append(quizCourseLabel, widgetQuizCourseSelect);

    const autoSubmitQuizControl = createWidgetCheckbox('ai-widget-auto-submit-quiz', 'Tự động nộp');
    widgetAutoSubmitQuiz = autoSubmitQuizControl.input;

    quizSection.append(quizActionRow, quizCourseRow, autoSubmitQuizControl.label);

    const formSection = document.createElement('div');
    formSection.style.cssText = 'border-top:1px solid #f1f5f9;padding-top:9px;display:flex;flex-direction:column;gap:8px;';

    const formActionRow = document.createElement('div');
    formActionRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';

    const formLabel = document.createElement('span');
    formLabel.textContent = 'Form / Bài tập';
    formLabel.style.cssText = 'font-size:13px;font-weight:600;color:#475569;';

    const formButtons = document.createElement('div');
    formButtons.style.cssText = 'display:flex;gap:6px;';

    widgetFillFormButton = document.createElement('button');
    widgetFillFormButton.id = 'ai-widget-btn-fill-form';
    widgetFillFormButton.type = 'button';
    widgetFillFormButton.textContent = '▶ Điền form';
    widgetFillFormButton.style.cssText = 'background:#0284c7;color:#ffffff;border:none;padding:7px 10px;border-radius:6px;font-weight:600;font-size:13px;white-space:nowrap;cursor:pointer;';
    widgetFillFormButton.addEventListener('click', handleWidgetFillForm);

    widgetAutoGradeButton = document.createElement('button');
    widgetAutoGradeButton.id = 'ai-widget-btn-auto-grade';
    widgetAutoGradeButton.type = 'button';
    widgetAutoGradeButton.textContent = '★ Tự chấm ×4';
    widgetAutoGradeButton.style.cssText = 'background:#16a34a;color:#ffffff;border:none;padding:7px 9px;border-radius:6px;font-weight:600;font-size:13px;white-space:nowrap;cursor:pointer;';
    widgetAutoGradeButton.addEventListener('click', handleWidgetAutoGrade);

    formButtons.append(widgetFillFormButton, widgetAutoGradeButton);
    formActionRow.append(formLabel, formButtons);

    const autoSubmitControl = createWidgetCheckbox('ai-widget-auto-submit', 'Tự động nộp');
    widgetAutoSubmit = autoSubmitControl.input;
    formSection.append(formActionRow, autoSubmitControl.label);

    widgetBankSection = document.createElement('div');
    widgetBankSection.id = 'ai-widget-bank-section';
    widgetBankSection.style.cssText = 'border-top:1px solid #f1f5f9;padding-top:9px;display:none;flex-direction:column;gap:8px;';

    const bankSummaryRow = document.createElement('div');
    bankSummaryRow.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:13px;color:#475569;overflow:hidden;';
    const bankLabel = document.createElement('span');
    bankLabel.textContent = 'Ngân hàng:';
    bankLabel.style.cssText = 'font-weight:600;white-space:nowrap;';
    widgetBankSummary = document.createElement('span');
    widgetBankSummary.id = 'ai-widget-bank-summary';
    widgetBankSummary.textContent = 'Chưa có câu nào';
    widgetBankSummary.style.cssText = 'color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    bankSummaryRow.append(bankLabel, widgetBankSummary);

    const courseRow = document.createElement('div');
    courseRow.style.cssText = 'display:flex;align-items:center;gap:6px;';

    widgetCourseCode = document.createElement('input');
    widgetCourseCode.id = 'ai-widget-course-code';
    widgetCourseCode.type = 'text';
    widgetCourseCode.placeholder = 'Mã môn lưu (vd: ENW493c)';
    widgetCourseCode.autocomplete = 'off';
    widgetCourseCode.spellcheck = false;
    widgetCourseCode.style.cssText = 'flex:1;min-width:0;padding:6px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#ffffff;color:#0f172a;font-size:13px;';
    widgetCourseCode.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleWidgetSaveCourseCode();
      }
    });

    widgetSaveCodeButton = document.createElement('button');
    widgetSaveCodeButton.id = 'ai-widget-save-code';
    widgetSaveCodeButton.type = 'button';
    widgetSaveCodeButton.textContent = 'Lưu';
    widgetSaveCodeButton.style.cssText = 'background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;padding:6px 12px;border-radius:6px;font-weight:600;font-size:13px;cursor:pointer;white-space:nowrap;';
    widgetSaveCodeButton.addEventListener('click', handleWidgetSaveCourseCode);
    courseRow.append(widgetCourseCode, widgetSaveCodeButton);

    const bankBtnRow = document.createElement('div');
    bankBtnRow.style.cssText = 'display:flex;gap:8px;';

    widgetBankButton = document.createElement('button');
    widgetBankButton.id = 'ai-widget-btn-bank';
    widgetBankButton.type = 'button';
    widgetBankButton.textContent = 'Quản lý / Xuất / Nhập';
    widgetBankButton.style.cssText = 'flex:1;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;padding:8px 12px;border-radius:6px;font-weight:600;font-size:13px;cursor:pointer;';
    widgetBankButton.addEventListener('click', handleWidgetOpenBank);

    widgetRescanButton = document.createElement('button');
    widgetRescanButton.id = 'ai-widget-btn-rescan';
    widgetRescanButton.type = 'button';
    widgetRescanButton.textContent = 'Quét lại';
    widgetRescanButton.style.cssText = 'background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;padding:8px 12px;border-radius:6px;font-weight:600;font-size:13px;cursor:pointer;white-space:nowrap;';
    widgetRescanButton.addEventListener('click', handleWidgetRescan);

    bankBtnRow.append(widgetBankButton, widgetRescanButton);

    widgetHarvestButton = document.createElement('button');
    widgetHarvestButton.id = 'ai-widget-btn-harvest-course';
    widgetHarvestButton.type = 'button';
    widgetHarvestButton.textContent = '⬇ Gom bài đã làm';
    widgetHarvestButton.style.cssText = 'width:100%;background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0;padding:7px 12px;border-radius:6px;font-weight:600;font-size:13px;cursor:pointer;';
    widgetHarvestButton.addEventListener('click', handleWidgetHarvestCourse);

    widgetBankSection.append(bankSummaryRow, courseRow, bankBtnRow, widgetHarvestButton);

    const footer = document.createElement('div');
    footer.style.cssText = 'border-top:1px solid #f1f5f9;padding-top:8px;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748b;';

    const footerLeft = document.createElement('div');
    footerLeft.style.cssText = 'display:flex;align-items:center;gap:8px;';

    const versionSpan = document.createElement('span');
    versionSpan.textContent = 'v1.6.0';

    widgetSettingsButton = document.createElement('button');
    widgetSettingsButton.id = 'ai-widget-btn-settings';
    widgetSettingsButton.type = 'button';
    widgetSettingsButton.textContent = '⚙ Setting';
    widgetSettingsButton.title = 'Ẩn / hiện phần Ngân hàng';
    widgetSettingsButton.setAttribute('aria-expanded', 'false');
    widgetSettingsButton.style.cssText = 'border:1px solid #cbd5e1;border-radius:999px;padding:3px 9px;font-size:12px;font-weight:600;cursor:pointer;background:#f1f5f9;color:#475569;';
    widgetSettingsButton.addEventListener('click', () => {
      bankSectionVisible = !bankSectionVisible;
      if (widgetBankSection) widgetBankSection.style.display = bankSectionVisible ? 'flex' : 'none';
      if (widgetSettingsButton) {
        widgetSettingsButton.setAttribute('aria-expanded', String(bankSectionVisible));
        widgetSettingsButton.style.background = bankSectionVisible ? '#e0f2fe' : '#f1f5f9';
        widgetSettingsButton.style.color = bankSectionVisible ? '#0369a1' : '#475569';
        widgetSettingsButton.style.borderColor = bankSectionVisible ? '#7dd3fc' : '#cbd5e1';
      }
    });

    footerLeft.append(versionSpan, widgetSettingsButton);

    widgetEnabledToggle = document.createElement('button');
    widgetEnabledToggle.id = 'ai-widget-enabled-toggle';
    widgetEnabledToggle.type = 'button';
    widgetEnabledToggle.textContent = 'Đang bật';
    widgetEnabledToggle.style.cssText = 'border:none;border-radius:999px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;background:#dcfce7;color:#15803d;';
    widgetEnabledToggle.addEventListener('click', handleWidgetEnabledToggle);

    footer.append(footerLeft, widgetEnabledToggle);
    widgetBody.append(quizSection, formSection, widgetBankSection, footer);
    widget.append(header, widgetBody);
    (document.body || document.documentElement).appendChild(widget);
    renderWidgetState();
    return widget;
  }

  function renderWidgetState() {
    if (!widgetButton || !widgetCount) return;
    const busy = analysisProgress.running || formBusy || gradeBusy || harvestBusy;
    if (widgetDot) widgetDot.style.background = settings.enabled ? '#22c55e' : '#94a3b8';
    if (widgetCourseCode) {
      const info = getCourseInfo();
      widgetCourseCode.placeholder = info.name
        ? `Mã môn lưu (${info.name.slice(0, 18)})`
        : 'Mã môn lưu (vd: ENW493c)';
    }
    if (widgetQuizCourseSelect) {
      widgetQuizCourseSelect.disabled = busy || !settings.useBank;
    }
    if (widgetUseBank) {
      widgetUseBank.checked = settings.useBank;
      widgetUseBank.disabled = busy;
    }
    if (widgetBankOnly) {
      widgetBankOnly.checked = settings.bankOnly;
      widgetBankOnly.disabled = !settings.useBank || busy;
    }
    if (widgetAutoFill) {
      widgetAutoFill.checked = settings.autoFill;
      widgetAutoFill.disabled = busy;
    }
    if (widgetAutoSubmitQuiz) {
      widgetAutoSubmitQuiz.checked = settings.autoSubmitQuiz;
      widgetAutoSubmitQuiz.disabled = busy;
    }
    if (widgetAutoSubmit) {
      widgetAutoSubmit.checked = settings.autoSubmitForm;
      widgetAutoSubmit.disabled = busy;
    }
    if (widgetFillFormButton) {
      widgetFillFormButton.disabled = busy || !settings.enabled;
      widgetFillFormButton.textContent = formBusy ? 'Đang điền...' : '▶ Điền form';
    }
    if (widgetAutoGradeButton) {
      widgetAutoGradeButton.disabled = (!gradeBusy && busy) || !settings.enabled;
      widgetAutoGradeButton.textContent = gradeBusy ? '■ Dừng chấm' : '★ Tự chấm ×4';
      widgetAutoGradeButton.style.background = gradeBusy ? '#dc2626' : '#16a34a';
    }
    if (widgetHarvestButton) {
      widgetHarvestButton.disabled = (!harvestBusy && busy) || !settings.enabled || !settings.useBank;
      widgetHarvestButton.textContent = harvestBusy ? '■ Dừng gom' : '⬇ Gom bài đã làm';
      widgetHarvestButton.style.background = harvestBusy ? '#dc2626' : '#f0fdf4';
      widgetHarvestButton.style.color = harvestBusy ? '#ffffff' : '#15803d';
      widgetHarvestButton.style.borderColor = harvestBusy ? '#dc2626' : '#bbf7d0';
    }
    if (widgetStopButton) {
      widgetStopButton.style.display = analysisProgress.running ? 'inline-block' : 'none';
      widgetStopButton.disabled = stopRequested;
    }
    if (widgetRescanButton) {
      widgetRescanButton.disabled = busy;
    }
    if (widgetEnabledToggle) {
      widgetEnabledToggle.disabled = busy;
      widgetEnabledToggle.textContent = settings.enabled ? 'Đang bật' : 'Đang tắt';
      widgetEnabledToggle.style.background = settings.enabled ? '#dcfce7' : '#f1f5f9';
      widgetEnabledToggle.style.color = settings.enabled ? '#15803d' : '#475569';
    }
    widgetButton.disabled = busy || !settings.enabled;
    widgetButton.title = settings.enabled ? '' : 'Tiện ích đang tắt.';
    if (!analysisProgress.running) {
      widgetButton.textContent = settings.autoFill ? '▶ Chọn đáp án' : '▶ Tô gợi ý';
      if (!settings.enabled) widgetCount.textContent = 'Tiện ích đang tắt';
    }
  }

  function updateWidgetCount(count) {
    ensureWidget();
    if (!widgetCount || gradeBusy || formBusy || harvestBusy) return;
    if (analysisProgress.phase !== 'idle') {
      publishProgress();
      return;
    }
    if (!settings.enabled) {
      widgetCount.textContent = 'Tiện ích đang tắt';
    } else if (!formBusy) {
      if (count > 0) {
        widgetCount.textContent = `${count} câu hỏi`;
      } else {
        const formCount = extractAssignmentFields().fields.length;
        widgetCount.textContent = formCount > 0 ? `${formCount} ô form` : 'Chưa thấy câu hỏi';
      }
    }
    renderWidgetState();
  }

  function sendAnalyzeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'ANALYZE_QUESTION', payload }, (response) => {
          if (chrome.runtime?.lastError) {
            resolve({ success: false, error: chrome.runtime.lastError.message, code: 'background_unavailable' });
            return;
          }
          if (!response || response.success !== true || !response.data) {
            resolve({
              success: false,
              error: response?.error || 'Backend chưa trả kết quả phân tích.',
              code: response?.code || 'analyze_failed'
            });
            return;
          }
          resolve({ success: true, data: response.data });
        });
      } catch (error) {
        resolve({ success: false, error: error?.message || 'Không thể kết nối background.', code: 'background_unavailable' });
      }
    });
  }

  async function handleWidgetAnalysis() {
    const started = await startAnalysis('all');
    if (!started.success && widgetCount) widgetCount.textContent = started.error || 'Không thể bắt đầu phân tích.';
  }

  function prettifyCourseSlug(slug) {
    return String(slug || '')
      .split(/[-_]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  function getCourseInfo() {
    try {
      const pathname = String(window.location?.pathname || '');
      const match = pathname.match(/\/learn\/([^/?#]+)/);
      if (!match || !match[1]) return { slug: '', name: '' };
      let slug = match[1];
      try { slug = decodeURIComponent(slug); } catch (_error) {}
      slug = slug.trim().slice(0, 200);
      if (!slug) return { slug: '', name: '' };

      const withCode = (name) => (currentCourseCode ? { slug, name, code: currentCourseCode } : { slug, name });

      for (const selector of ['[data-e2e="course-name"]', '.rc-CourseNameHeader']) {
        const el = document.querySelector(selector);
        const text = normalizeText(el?.innerText || el?.textContent || '');
        if (text && text.length <= 200) return withCode(text);
      }

      const links = Array.from(document.querySelectorAll('a[href*="/learn/"]'));
      const targetRoot = `/learn/${slug}`;
      const targetHome = `/learn/${slug}/home`;
      for (const matchHref of [
        (href) => href.endsWith(targetRoot) || href.endsWith(`${targetRoot}/`),
        (href) => href.includes(targetHome)
      ]) {
        for (const el of links) {
          const href = el.getAttribute('href') || '';
          if (!matchHref(href)) continue;
          const text = normalizeText(el.innerText || el.textContent || '');
          if (text && text.length <= 200) return withCode(text);
        }
      }
      return withCode(prettifyCourseSlug(slug) || slug);
    } catch (_error) {
      return { slug: '', name: '' };
    }
  }

  function isEditableAssignmentField(el) {
    if (!(el instanceof Element)) return false;
    if (el.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
    if (el.closest('header, nav, [role="banner"], [role="navigation"], [role="search"]')) return false;
    if (isDisabledOrReadOnly(el) || isExcludedSection(el)) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.closest('[hidden], [aria-hidden="true"]')) return false;
    if (typeof window.getComputedStyle === 'function') {
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const style = window.getComputedStyle(node);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      }
    }

    if (el instanceof HTMLInputElement) {
      const rawType = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'radio', 'checkbox', 'button', 'submit', 'reset', 'file', 'search', 'password', 'image'].includes(rawType)) {
        return false;
      }
      return true;
    }
    if (el instanceof HTMLTextAreaElement) return true;
    const ce = el.getAttribute('contenteditable');
    const isRich = ce === 'true' || ce === '' || ce === 'plaintext-only' || el.isContentEditable === true;
    if (isRich) {
      return !el.parentElement?.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]');
    }
    if (el.getAttribute('role') === 'textbox' || el.matches('.public-DraftEditor-content, .ProseMirror, [data-slate-editor="true"]')) {
      if (el.querySelector('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) return false;
      return !el.parentElement?.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"]');
    }
    return false;
  }

  function getFieldLabel(el) {
    if (el.id) {
      const labels = Array.from(document.querySelectorAll('label[for]'));
      const matched = labels.find((node) => node.getAttribute('for') === el.id);
      const labelText = normalizeText(matched?.innerText || matched?.textContent || '');
      if (labelText) return labelText;
    }
    const accessible = getAccessibleText(el);
    if (accessible) return accessible;

    const placeholder = normalizeText(el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '');
    let current = el.parentElement;
    for (let i = 0; i < 12 && current && current !== document.body; i++, current = current.parentElement) {
      const fieldsInside = Array.from(current.querySelectorAll(ASSIGNMENT_FIELD_SELECTOR))
        .filter(isEditableAssignmentField);
      if (fieldsInside.length > 1) break;
      const headings = current.querySelectorAll('label, h1, h2, h3, h4, legend, strong, p');
      for (const node of headings) {
        if (el.contains(node) || node.contains(el)) continue;
        if (el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) continue;
        const text = normalizeText(node.innerText || node.textContent || '');
        if (text && text.length <= 200) return text;
      }
    }
    return placeholder;
  }

  function extractFieldContext(el, label) {
    let bestScope = null;
    let current = el.parentElement;
    for (let i = 0; i < 12 && current && current !== document.body; i++, current = current.parentElement) {
      const inside = Array.from(current.querySelectorAll(ASSIGNMENT_FIELD_SELECTOR))
        .filter(isEditableAssignmentField);
      if (inside.length === 1) bestScope = current;
      else if (inside.length > 1) break;
    }

    const beforeParts = [];
    const afterParts = [];
    if (bestScope) {
      const walker = document.createTreeWalker(bestScope, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || el.contains(parent)) continue;
        if (parent.closest(`#${WIDGET_ID}, [${UI_ATTR}], button, [role="toolbar"], [aria-hidden="true"], [class*="Placeholder"], [class*="placeholder"], svg, script, style`)) continue;
        const text = normalizeText(node.nodeValue);
        if (!text || /^enter text here$/i.test(text)) continue;
        const rel = el.compareDocumentPosition(node);
        if (rel & Node.DOCUMENT_POSITION_PRECEDING) beforeParts.push(text);
        else if (rel & Node.DOCUMENT_POSITION_FOLLOWING) afterParts.push(text);
      }
    }

    let prompt = normalizeText(beforeParts.join(' ')).replace(/\bEnter text here\b/gi, '').trim().slice(0, 2500);
    if (!prompt) prompt = label;
    const constraints = normalizeText(afterParts.join(' ')).replace(/\bEnter text here\b/gi, '').trim().slice(0, 1000);
    return { prompt, constraints };
  }

  function extractAssignmentFields() {
    const titleEl = document.querySelector('[data-e2e="item-title"], h1, h2');
    const assignmentTitle = normalizeText(titleEl?.innerText || titleEl?.textContent || '').slice(0, 300);
    const instrEl = document.querySelector('[data-testid*="instruction"], [class*="Instruction"]');
    const instructions = normalizeText(instrEl?.innerText || instrEl?.textContent || '').slice(0, 3000);

    const candidates = Array.from(document.querySelectorAll(ASSIGNMENT_FIELD_SELECTOR))
      .filter(isEditableAssignmentField);

    const fields = [];
    candidates.forEach((el) => {
      const label = getFieldLabel(el);
      const placeholder = normalizeText(el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '');
      const { prompt, constraints } = extractFieldContext(el, label || placeholder);
      if (el instanceof HTMLInputElement && !label && !prompt && !placeholder) return;
      const fallbackLabel = label || placeholder || assignmentTitle || `Ô trả lời ${fields.length + 1}`;
      const isTitleField = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || /^(?:project\s+)?title$/i.test(label))
        && /title|tiêu đề|descriptive title/i.test(`${label} ${placeholder}`);
      fields.push({
        id: `field-${fields.length}`,
        kind: isTitleField ? 'title' : 'text',
        label: fallbackLabel,
        prompt: prompt || fallbackLabel,
        constraints,
        el
      });
    });

    return { assignmentTitle, instructions, fields };
  }

  function fillAssignmentField(el, value) {
    const textValue = String(value || '');
    if (typeof el.focus === 'function') el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const lastValue = el.value;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, textValue);
      else el.value = textValue;
      if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
        el._valueTracker.setValue(lastValue);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      return;
    }

    try {
      if (typeof window.getSelection === 'function') {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    } catch (_error) {}

    let handled = false;
    try {
      if (typeof ClipboardEvent === 'function' && typeof DataTransfer === 'function') {
        const dt = new DataTransfer();
        dt.setData('text/plain', textValue);
        const pasteEvent = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        el.dispatchEvent(pasteEvent);
        handled = pasteEvent.defaultPrevented || normalizeText(el.textContent) === normalizeText(textValue);
      }
    } catch (_error) {
      handled = false;
    }

    if (!handled) {
      try {
        if (typeof document.execCommand === 'function') {
          const inserted = document.execCommand('insertText', false, textValue);
          handled = Boolean(inserted) && normalizeText(el.textContent) === normalizeText(textValue);
        }
      } catch (_error) {
        handled = false;
      }
    }

    if (!handled && normalizeText(el.textContent) !== normalizeText(textValue)) {
      el.textContent = textValue;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  const RANDOM_LONG_WORDS = [
    'architecture', 'methodology', 'implementation', 'specification', 'configuration',
    'verification', 'documentation', 'collaboration', 'communication', 'optimization',
    'infrastructure', 'visualization', 'synchronization', 'transformation', 'authentication',
    'standardization', 'comprehensive', 'deterministic', 'interoperable', 'maintainability',
    'extensibility', 'orchestration', 'observability', 'compatibility', 'consideration',
    'effectiveness', 'decomposition', 'encapsulation', 'polymorphism', 'concatenation',
    'approximation', 'representation', 'demonstration', 'characteristic', 'investigation',
    'interpretation', 'recommendation', 'administration', 'responsibility', 'unpredictable',
    'extraordinary', 'understandable', 'corresponding', 'establishment', 'accomplishment'
  ];

  function generateRandomLongWords(count = 3) {
    const picked = [];
    const used = new Set();
    while (picked.length < count && used.size < RANDOM_LONG_WORDS.length) {
      const idx = Math.floor(Math.random() * RANDOM_LONG_WORDS.length);
      if (used.has(idx)) continue;
      used.add(idx);
      picked.push(RANDOM_LONG_WORDS[idx]);
    }
    return picked.join(' ');
  }

  async function confirmSubmitDialog(delayMs = 400) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const dialogs = document.querySelectorAll('[role="dialog"], [class*="Modal"], [data-testid*="modal"]');
    for (const dialog of dialogs) {
      if (dialog.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) continue;
      const confirmButtons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter((btn) => {
        if (isDisabledOrReadOnly(btn)) return false;
        const text = normalizeText(btn.innerText || btn.textContent || getAccessibleText(btn));
        return /submit|confirm|yes|nộp|xác nhận/i.test(text) && !/cancel|close|hủy|đóng/i.test(text);
      });
      if (confirmButtons.length > 0) {
        confirmButtons[0].click();
        return true;
      }
    }
    return false;
  }

  function getCheckboxAgreementText(cb) {
    if (!cb) return '';
    const directLabel = cb.closest?.('label') || cb.labels?.[0];
    if (directLabel) {
      const labelText = normalizeText(directLabel.innerText || directLabel.textContent || '');
      if (labelText) return labelText;
    }
    const accessible = getAccessibleText(cb);
    if (accessible) return accessible;

    let bestText = '';
    let current = cb.parentElement;
    for (let depth = 0; depth < 3 && current && current !== document.body; depth++, current = current.parentElement) {
      if (current.querySelectorAll('input[type="checkbox"], [role="checkbox"]').length !== 1) break;
      const candidate = normalizeText(current.innerText || current.textContent || '');
      if (candidate) bestText = candidate;
    }
    return bestText;
  }

  async function tryAutoSubmitAssignment() {
    const agreementRe = /honor|agree|understand|own work|cam kết|đồng ý|chính sách/i;
    const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')).filter((cb) => {
      if (cb.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
      if (isDisabledOrReadOnly(cb) || getChecked(cb)) return false;
      return agreementRe.test(getCheckboxAgreementText(cb));
    });
    for (const cb of checkboxes) {
      cb.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      safeControlClick(cb);
    }

    const findEnabledSubmit = () => Array.from(document.querySelectorAll('button, [role="button"]')).find((btn) => {
      if (btn.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
      if (isDisabledOrReadOnly(btn)) return false;
      const text = normalizeText(btn.innerText || btn.textContent || getAccessibleText(btn));
      return /submit|nộp bài|gửi bài/i.test(text) && !/save|draft|cancel|lưu|hủy|review/i.test(text);
    }) || null;

    let submitBtn = null;
    const deadline = Date.now() + 1500;
    while (Date.now() <= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      submitBtn = findEnabledSubmit();
      if (submitBtn) break;
    }
    if (!submitBtn) return { submitted: false };

    submitBtn.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    submitBtn.click();
    await confirmSubmitDialog(500);
    return { submitted: true };
  }

  async function handleWidgetFillForm() {
    if (formBusy || gradeBusy || harvestBusy || analysisProgress.running) return;
    settings = await readSettings();
    if (!settings.enabled) {
      renderWidgetState();
      return;
    }

    const { fields } = extractAssignmentFields();
    if (fields.length === 0) {
      if (widgetCount) widgetCount.textContent = 'Không thấy form để điền';
      return;
    }

    formBusy = true;
    renderWidgetState();
    if (widgetCount) widgetCount.textContent = 'Đang điền form...';
    try {
      let filledCount = 0;
      for (const field of fields) {
        if (!field?.el?.isConnected) continue;
        const value = generateRandomLongWords(field.kind === 'title' ? 2 : 3);
        fillAssignmentField(field.el, value);
        filledCount++;
      }

      if (filledCount === 0) {
        if (widgetCount) widgetCount.textContent = 'Không điền được ô nào';
        return;
      }

      if (settings.autoSubmitForm) {
        if (widgetCount) widgetCount.textContent = 'Đang nộp form...';
        const submitResult = await tryAutoSubmitAssignment();
        if (widgetCount) {
          widgetCount.textContent = submitResult.submitted
            ? 'Đã điền & nộp form'
            : `Đã điền ${filledCount} ô (chưa thấy nút nộp)`;
        }
      } else if (widgetCount) {
        widgetCount.textContent = `Đã điền ${filledCount} ô`;
      }
    } finally {
      formBusy = false;
      renderWidgetState();
    }
  }

  function parseRubricPointValue(control) {
    const optionEl = findOptionElement(control);
    const parentEl = control?.closest?.('label') || control?.parentElement;
    const rawText = optionEl?.innerText || optionEl?.textContent || parentEl?.innerText || parentEl?.textContent || getAccessibleText(control) || '';
    const text = normalizeText(rawText).replace(/,/g, '.');
    const match = text.match(/\b(\d+(?:\.\d+)?)\s*(?:point|points|pt|pts|điểm)\b/i);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
  }

  function findSubmitReviewButton() {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"]')).filter((btn) => {
      if (btn.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
      return !isDisabledOrReadOnly(btn);
    });
    const exactReview = candidates.find((btn) => {
      const text = normalizeText(btn.innerText || btn.textContent || getAccessibleText(btn));
      return /submit\s+review|gửi\s+đánh\s+giá|nộp\s+đánh\s+giá/i.test(text);
    });
    if (exactReview) return exactReview;
    return candidates.find((btn) => {
      const text = normalizeText(btn.innerText || btn.textContent || getAccessibleText(btn));
      return /^submit$/i.test(text);
    }) || null;
  }

  function getPeerPathPrefix() {
    const path = window.location?.pathname || '';
    const match = path.match(/^(\/learn\/[^/]+\/peer\/[^/]+)/i);
    return match ? match[1] : path;
  }

  function clearAutoGradeRun() {
    try {
      window.sessionStorage?.removeItem(AUTO_GRADE_STORAGE_KEY);
    } catch (_error) {
      // Ignore storage access failures in restricted frames.
    }
  }

  function saveAutoGradeRun(run) {
    try {
      window.sessionStorage?.setItem(AUTO_GRADE_STORAGE_KEY, JSON.stringify(run));
    } catch (_error) {
      // Ignore storage access failures in restricted frames.
    }
  }

  function readAutoGradeRun() {
    try {
      const raw = window.sessionStorage?.getItem(AUTO_GRADE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const total = Number(parsed?.total);
      const done = Number(parsed?.done);
      const expiresAt = Number(parsed?.expiresAt);
      if (!Number.isFinite(total) || !Number.isFinite(done) || !Number.isFinite(expiresAt)) {
        clearAutoGradeRun();
        return null;
      }
      if (done >= total || Date.now() > expiresAt || parsed?.peerPrefix !== getPeerPathPrefix()) {
        clearAutoGradeRun();
        return null;
      }
      return { total, done, peerPrefix: parsed.peerPrefix, expiresAt };
    } catch (_error) {
      clearAutoGradeRun();
      return null;
    }
  }

  function collectRubricRadioGroups() {
    const controls = getAllControls().filter((control) => !isDisabledOrReadOnly(control));
    return groupControls(controls).filter((group) => group.kind === 'radio' && group.controls.length >= 2);
  }

  function collectBlankReviewTextFields() {
    const { fields } = extractAssignmentFields();
    return fields.filter((field) => {
      const el = field?.el;
      if (!el?.isConnected) return false;
      const hint = normalizeText(
        `${el.getAttribute('placeholder') || ''} ${el.getAttribute('data-placeholder') || ''} ${field.label || ''} ${getAccessibleText(el)}`
      );
      if (/share your thoughts/i.test(hint)) return false;
      const currentValue = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
        ? el.value
        : el.textContent;
      return !normalizeText(currentValue);
    });
  }

  function findNextReviewButton() {
    return Array.from(document.querySelectorAll('button, [role="button"]')).find((btn) => {
      if (btn.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
      if (isDisabledOrReadOnly(btn)) return false;
      const text = normalizeText(btn.innerText || btn.textContent || getAccessibleText(btn));
      return /review\s+(?:next|another)|next\s+review|grade\s+another|start\s+reviewing|chấm\s+bài\s+tiếp/i.test(text);
    }) || null;
  }

  async function waitForNextReviewSubmission(prevFirstControl, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    let clickedNextBtn = null;
    while (Date.now() < deadline && !gradeStopRequested) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (gradeStopRequested) return false;

      const radioGroups = collectRubricRadioGroups();
      const textFields = collectBlankReviewTextFields();
      const hasContent = radioGroups.length > 0 || textFields.length > 0;
      if (!prevFirstControl) {
        if (hasContent) return true;
      } else {
        const replaced = !prevFirstControl.isConnected && hasContent;
        const reset = radioGroups.length > 0 && radioGroups.every((group) => group.controls.every((ctrl) => !getChecked(ctrl)));
        if (replaced || reset) return true;
      }

      const nextBtn = findNextReviewButton();
      if (nextBtn && nextBtn !== clickedNextBtn) {
        clickedNextBtn = nextBtn;
        nextBtn.click();
      }
    }
    return false;
  }

  async function gradeSinglePeerReview() {
    const radioGroups = collectRubricRadioGroups();
    const reviewTextFields = collectBlankReviewTextFields();
    if (radioGroups.length === 0 && reviewTextFields.length === 0) {
      return { status: 'empty' };
    }

    const prevFirstControl = radioGroups[0]?.controls[0] || reviewTextFields[0]?.el || null;
    let gradedCount = 0;
    for (const group of radioGroups) {
      let bestControl = null;
      let bestScore = -Infinity;
      for (const control of group.controls) {
        const score = parseRubricPointValue(control);
        if (score !== null && score > bestScore) {
          bestScore = score;
          bestControl = control;
        }
      }
      const target = bestControl || group.controls[group.controls.length - 1];
      if (!target) continue;
      if (!getChecked(target)) {
        safeControlClick(target);
      }
      gradedCount++;
    }

    let filledTextCount = 0;
    for (const field of reviewTextFields) {
      if (!field?.el?.isConnected) continue;
      const value = generateRandomLongWords(field.kind === 'title' ? 2 : 3);
      fillAssignmentField(field.el, value);
      filledTextCount++;
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
    if (gradeStopRequested) {
      return { status: 'stopped' };
    }
    const submitBtn = findSubmitReviewButton();
    if (!submitBtn) {
      return { status: 'no_submit', gradedCount, filledTextCount };
    }

    submitBtn.click();
    await confirmSubmitDialog(400);
    return { status: 'submitted', gradedCount, filledTextCount, prevFirstControl };
  }

  async function runAutoGradeLoop(initialRun) {
    const run = { ...initialRun };
    gradeBusy = true;
    gradeStopRequested = false;
    renderWidgetState();
    try {
      let resumingAfterLoad = run.done > 0;
      while (run.done < run.total && !gradeStopRequested) {
        if (widgetCount) widgetCount.textContent = `Đang chấm ${run.done + 1}/${run.total}...`;
        if (resumingAfterLoad) {
          resumingAfterLoad = false;
          if (collectRubricRadioGroups().length === 0 && collectBlankReviewTextFields().length === 0) {
            const ready = await waitForNextReviewSubmission(null, 6000);
            if (!ready) {
              clearAutoGradeRun();
              if (widgetCount) {
                widgetCount.textContent = gradeStopRequested
                  ? `Đã dừng (${run.done}/${run.total} bài)`
                  : `Đã chấm xong ${run.done}/${run.total} bài`;
              }
              break;
            }
          }
        }

        const res = await gradeSinglePeerReview();
        if (res.status === 'stopped' || gradeStopRequested) break;
        if (res.status === 'empty') {
          clearAutoGradeRun();
          if (widgetCount) {
            widgetCount.textContent = run.done > 0
              ? `Đã chấm xong ${run.done}/${run.total} bài`
              : 'Không thấy mục chấm điểm';
          }
          break;
        }
        if (res.status === 'no_submit') {
          clearAutoGradeRun();
          const summary = res.filledTextCount > 0
            ? `Đã chấm ${res.gradedCount} mục, điền ${res.filledTextCount} ô`
            : `Đã chấm ${res.gradedCount} mục`;
          if (widgetCount) widgetCount.textContent = `${summary} (chưa thấy Submit Review)`;
          break;
        }

        run.done++;
        run.expiresAt = Date.now() + AUTO_GRADE_TTL_MS;
        if (run.done >= run.total) {
          clearAutoGradeRun();
          if (widgetCount) widgetCount.textContent = `Đã chấm xong ${run.done}/${run.total} bài`;
          break;
        }

        saveAutoGradeRun(run);
        if (widgetCount) widgetCount.textContent = `Đã gửi ${run.done}/${run.total}, chờ bài tiếp...`;
        const hasNext = await waitForNextReviewSubmission(res.prevFirstControl, 12000);
        if (!hasNext) {
          clearAutoGradeRun();
          if (widgetCount) {
            widgetCount.textContent = gradeStopRequested
              ? `Đã dừng (${run.done}/${run.total} bài)`
              : `Đã chấm ${run.done}/${run.total} bài`;
          }
          break;
        }
      }
    } finally {
      if (gradeStopRequested) {
        clearAutoGradeRun();
        if (widgetCount) widgetCount.textContent = `Đã dừng (${run.done}/${run.total} bài)`;
      }
      gradeBusy = false;
      gradeStopRequested = false;
      renderWidgetState();
    }
  }

  async function handleWidgetAutoGrade() {
    if (gradeBusy) {
      gradeStopRequested = true;
      clearAutoGradeRun();
      if (widgetCount) widgetCount.textContent = 'Đang dừng chấm...';
      return;
    }
    if (formBusy || harvestBusy || analysisProgress.running) return;
    settings = await readSettings();
    if (!settings.enabled) {
      renderWidgetState();
      return;
    }

    const run = {
      total: AUTO_GRADE_ROUNDS,
      done: 0,
      peerPrefix: getPeerPathPrefix(),
      expiresAt: Date.now() + AUTO_GRADE_TTL_MS
    };
    saveAutoGradeRun(run);
    await runAutoGradeLoop(run);
  }

  function resumeAutoGradeIfPending() {
    const pending = readAutoGradeRun();
    if (!pending || !settings.enabled || gradeBusy || formBusy || analysisProgress.running) return;
    setTimeout(() => {
      const active = readAutoGradeRun();
      if (!active || !settings.enabled || gradeBusy || formBusy || analysisProgress.running) return;
      runAutoGradeLoop(active);
    }, 400);
  }

  function normalizeFeedbackMarker(raw) {
    return String(raw || '')
      .normalize('NFKC')
      .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
      .replace(/[’‘]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/[.!]+$/g, '')
      .trim();
  }

  function findFeedbackScope(question) {
    let scope = question.container;
    let current = question.container?.parentElement;
    for (let depth = 0; depth < 5 && current && current !== document.body && current !== document.documentElement; depth++) {
      if (getAllControls(current).length !== question.options.length) break;
      scope = current;
      current = current.parentElement;
    }
    return scope;
  }

  function detectContainerVerdict(question) {
    const container = findFeedbackScope(question);
    if (!container) return null;
    let hasCorrectPoints = false;
    let hasIncorrectPoints = false;
    let hasCorrectMarker = false;
    let hasIncorrectMarker = false;

    const elements = container.querySelectorAll('*');
    for (const el of elements) {
      if (el.id === WIDGET_ID || el.closest(`[${UI_ATTR}]`)) continue;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const text = normalizeFeedbackMarker(el.innerText || el.textContent || '');
      if (!text || text.length > 120) continue;

      const ownerOpt = question.options.find((opt) => opt.optEl && opt.optEl.contains(el));
      if (ownerOpt && normalizeFeedbackMarker(ownerOpt.text) === text) continue;

      const pointsMatch = text.match(POINTS_MARKER_RE);
      if (pointsMatch) {
        const score = Number(pointsMatch[1].replace(',', '.'));
        const max = Number(pointsMatch[2].replace(',', '.'));
        if (Number.isFinite(score) && Number.isFinite(max) && max > 0) {
          if (score >= max) hasCorrectPoints = true;
          else hasIncorrectPoints = true;
        }
        continue;
      }

      if (INCORRECT_MARKERS.has(text) || INCORRECT_PREFIXES.some((prefix) => text.startsWith(prefix))) {
        hasIncorrectMarker = true;
      } else if (CORRECT_MARKERS.has(text)) {
        hasCorrectMarker = true;
      }
    }

    if (hasIncorrectPoints) return 'incorrect';
    if (hasCorrectPoints) return 'correct';
    if (hasIncorrectMarker) return 'incorrect';
    if (hasCorrectMarker) return 'correct';
    return null;
  }

  function sendFeedbackMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'RECORD_FEEDBACK', payload }, (response) => {
          void chrome.runtime?.lastError;
          resolve(Boolean(response?.success && response?.data?.recorded === true));
        });
      } catch (_error) {
        resolve(false);
      }
    });
  }

  async function reportGradedFeedback() {
    try {
      if (!settings.enabled || !settings.useBank || analysisProgress.running) {
        return { sent: 0, saved: 0 };
      }
      const course = getCourseInfo();
      const pending = [];
      for (const question of QUESTION_STORE.values()) {
        if (!question.hasPrompt || !question.container || !question.container.isConnected) continue;
        if (getAllControls(question.container).length !== question.options.length) continue;

        const selectedOptions = question.options.filter((opt) => getChecked(opt.inputEl));
        if (selectedOptions.length === 0) continue;
        if (question.questionType === 'multiple_choice' && selectedOptions.length !== 1) continue;

        const verdict = detectContainerVerdict(question);
        if (!verdict) continue;

        const selectedLabels = selectedOptions.map((opt) => opt.label).join(',');
        const dedupKey = `${question.fingerprint}|${verdict}|${selectedLabels}`;
        if (FEEDBACK_SENT.has(dedupKey)) continue;
        FEEDBACK_SENT.add(dedupKey);

        pending.push(sendFeedbackMessage({
          prompt: question.prompt,
          questionType: question.questionType,
          options: question.options.map((opt) => opt.text),
          selected: selectedOptions.map((opt) => opt.text),
          verdict,
          course,
          bankable: true
        }));
      }

      if (pending.length === 0) return { sent: 0, saved: 0 };
      const results = await Promise.all(pending);
      const saved = results.filter(Boolean).length;
      refreshWidgetBankSummary();
      return { sent: pending.length, saved };
    } catch (_error) {
      // Feedback capture is passive and must not disrupt the quiz page.
      return { sent: 0, saved: 0 };
    }
  }

  function extractQuizItemKey(urlOrPath) {
    try {
      const path = String(urlOrPath || '');
      const match = path.match(/^\/learn\/([^/]+)\/(assignment-submission|exam|quiz)\/([^/?#]+)/i);
      if (!match) return null;
      const courseSlug = match[1];
      const kind = match[2].toLowerCase();
      const itemId = match[3];
      return { courseSlug, kind, itemId, key: `${courseSlug}/${kind}/${itemId}` };
    } catch (_error) {
      return null;
    }
  }

  function clearHarvestRun() {
    try {
      window.sessionStorage?.removeItem(HARVEST_STORAGE_KEY);
    } catch (_error) {
      // Ignore storage access failures in restricted frames.
    }
  }

  function saveHarvestRun(run) {
    try {
      window.sessionStorage?.setItem(HARVEST_STORAGE_KEY, JSON.stringify(run));
    } catch (_error) {
      // Ignore storage access failures in restricted frames.
    }
  }

  function readHarvestRun() {
    try {
      const raw = window.sessionStorage?.getItem(HARVEST_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const index = Number(parsed?.index);
      const visitedCount = Number(parsed?.visitedCount);
      const savedCount = Number(parsed?.savedCount);
      const expiresAt = Number(parsed?.expiresAt);
      if (!Array.isArray(parsed?.urls) || !Number.isFinite(index) || !Number.isFinite(expiresAt)) {
        clearHarvestRun();
        return null;
      }
      if (index < 0 || index >= parsed.urls.length || Date.now() > expiresAt || parsed?.courseSlug !== getCourseInfo().slug) {
        clearHarvestRun();
        return null;
      }
      return {
        courseSlug: parsed.courseSlug,
        urls: parsed.urls,
        index,
        visitedCount: Number.isFinite(visitedCount) ? visitedCount : 0,
        savedCount: Number.isFinite(savedCount) ? savedCount : 0,
        expiresAt
      };
    } catch (_error) {
      clearHarvestRun();
      return null;
    }
  }

  function collectCourseQuizUrls() {
    const courseSlug = getCourseInfo().slug;
    if (!courseSlug) return [];
    const seen = new Map();
    const links = Array.from(document.querySelectorAll('a[href]')).filter(
      (anchor) => !anchor.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)
    );
    for (const anchor of links) {
      const hrefAttr = anchor.getAttribute('href');
      if (!hrefAttr || hrefAttr.startsWith('#')) continue;
      let parsed;
      try {
        parsed = new URL(hrefAttr, window.location.origin);
      } catch (_error) {
        continue;
      }
      if (parsed.origin !== window.location.origin) continue;
      const info = extractQuizItemKey(parsed.pathname);
      if (!info || info.courseSlug !== courseSlug) continue;
      parsed.pathname = parsed.pathname.replace(/\/attempt\/?$/i, '');
      const prev = seen.get(info.key);
      if (!prev || (!/\/view-feedback\/?$/i.test(prev) && /\/view-feedback\/?$/i.test(parsed.pathname))) {
        seen.set(info.key, parsed.href);
      }
    }

    const currentInfo = extractQuizItemKey(window.location.pathname);
    if (currentInfo && currentInfo.courseSlug === courseSlug && !seen.has(currentInfo.key)) {
      return [window.location.href, ...seen.values()];
    }
    return [...seen.values()];
  }

  function findViewFeedbackTrigger() {
    const feedbackHref = Array.from(document.querySelectorAll('a[href*="/view-feedback"]')).find(
      (el) => !el.closest(`#${WIDGET_ID}, [${UI_ATTR}]`) && !isDisabledOrReadOnly(el)
    );
    if (feedbackHref) return feedbackHref;
    return Array.from(document.querySelectorAll('a, button, [role="button"]')).find((el) => {
      if (el.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return false;
      if (isDisabledOrReadOnly(el)) return false;
      const text = normalizeText(el.innerText || el.textContent || getAccessibleText(el));
      return /view\s+feedback|view\s+submission|xem\s+phản\s+hồi|xem\s+kết\s+quả/i.test(text);
    }) || null;
  }

  function navigateToCourseUrl(targetUrl) {
    let targetParsed;
    try {
      targetParsed = new URL(targetUrl, window.location.origin);
    } catch (_error) {
      return;
    }
    const targetInfo = extractQuizItemKey(targetParsed.pathname);
    const anchors = Array.from(document.querySelectorAll('a[href]')).filter(
      (anchor) => !anchor.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)
    );
    const exactMatch = anchors.find((anchor) => {
      try {
        const url = new URL(anchor.getAttribute('href') || '', window.location.origin);
        return url.origin === targetParsed.origin && url.pathname.replace(/\/+$/, '') === targetParsed.pathname.replace(/\/+$/, '');
      } catch (_error) {
        return false;
      }
    });
    const keyMatch = exactMatch || (targetInfo && anchors.find((anchor) => {
      try {
        const url = new URL(anchor.getAttribute('href') || '', window.location.origin);
        return url.origin === targetParsed.origin && extractQuizItemKey(url.pathname)?.key === targetInfo.key;
      } catch (_error) {
        return false;
      }
    }));
    if (keyMatch) {
      keyMatch.click();
      return;
    }
    try {
      window.location.assign(targetUrl);
    } catch (_error) {
      // Ignore navigation failures in restricted environments.
    }
  }

  function hasGradedQuestionsOnPage() {
    extractQuestionsFromPage();
    for (const question of QUESTION_STORE.values()) {
      if (!question.hasPrompt || !question.container || !question.container.isConnected) continue;
      if (getAllControls(question.container).length !== question.options.length) continue;
      const selectedOptions = question.options.filter((opt) => getChecked(opt.inputEl));
      if (selectedOptions.length === 0) continue;
      if (question.questionType === 'multiple_choice' && selectedOptions.length !== 1) continue;
      if (detectContainerVerdict(question)) return true;
    }
    return false;
  }

  async function waitForItemPageOrFeedback(targetKey, timeoutMs = 4500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !harvestStopRequested) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (harvestStopRequested) return 'none';
      if (targetKey && extractQuizItemKey(window.location.pathname)?.key !== targetKey) continue;
      if (hasGradedQuestionsOnPage()) return 'graded';
      if (findViewFeedbackTrigger()) return 'has_feedback_btn';
    }
    return 'none';
  }

  async function runCourseHarvestLoop(initialRun) {
    const run = { ...initialRun };
    harvestBusy = true;
    harvestStopRequested = false;
    renderWidgetState();
    try {
      while (run.index < run.urls.length && !harvestStopRequested) {
        const targetUrl = run.urls[run.index];
        let targetPath = targetUrl;
        try {
          targetPath = new URL(targetUrl, window.location.origin).pathname;
        } catch (_error) {
          targetPath = targetUrl;
        }
        const targetInfo = extractQuizItemKey(targetPath);
        if (!targetInfo) {
          run.index++;
          continue;
        }

        if (widgetCount) widgetCount.textContent = `Đang gom ${run.index + 1}/${run.urls.length} bài...`;
        if (extractQuizItemKey(window.location.pathname)?.key !== targetInfo.key) {
          saveHarvestRun(run);
          navigateToCourseUrl(targetUrl);
          const navDeadline = Date.now() + 5000;
          while (Date.now() < navDeadline && !harvestStopRequested) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (extractQuizItemKey(window.location.pathname)?.key === targetInfo.key) break;
          }
          if (harvestStopRequested) break;
          if (extractQuizItemKey(window.location.pathname)?.key !== targetInfo.key) {
            run.index++;
            run.expiresAt = Date.now() + HARVEST_TTL_MS;
            if (run.index < run.urls.length) saveHarvestRun(run);
            continue;
          }
        }

        let state = await waitForItemPageOrFeedback(targetInfo.key, 4500);
        if (harvestStopRequested) break;
        if (state === 'has_feedback_btn') {
          const trigger = findViewFeedbackTrigger();
          if (trigger) {
            saveHarvestRun(run);
            trigger.click();
            const fbDeadline = Date.now() + 5000;
            while (Date.now() < fbDeadline && !harvestStopRequested) {
              await new Promise((resolve) => setTimeout(resolve, 300));
              if (hasGradedQuestionsOnPage()) {
                state = 'graded';
                break;
              }
            }
          }
        }
        if (harvestStopRequested) break;

        if (state === 'graded') {
          extractQuestionsFromPage();
          const res = await reportGradedFeedback();
          run.savedCount += res.saved;
          run.visitedCount++;
        }

        run.index++;
        run.expiresAt = Date.now() + HARVEST_TTL_MS;
        if (run.index < run.urls.length) {
          saveHarvestRun(run);
        }
      }

      clearHarvestRun();
      if (widgetCount) {
        widgetCount.textContent = harvestStopRequested
          ? `Đã dừng gom (${run.visitedCount} bài, +${run.savedCount} câu)`
          : `Đã gom ${run.visitedCount}/${run.urls.length} bài (+${run.savedCount} câu đúng)`;
      }
      refreshWidgetBankSummary();
    } finally {
      harvestBusy = false;
      harvestStopRequested = false;
      renderWidgetState();
    }
  }

  async function handleWidgetHarvestCourse() {
    if (harvestBusy) {
      harvestStopRequested = true;
      clearHarvestRun();
      if (widgetCount) widgetCount.textContent = 'Đang dừng gom...';
      return;
    }
    if (formBusy || gradeBusy || analysisProgress.running) return;
    settings = await readSettings();
    if (!settings.enabled || !settings.useBank) {
      renderWidgetState();
      return;
    }

    const urls = collectCourseQuizUrls();
    if (urls.length === 0) {
      if (widgetCount) widgetCount.textContent = 'Không thấy bài Practice/Quiz nào';
      return;
    }

    const run = {
      courseSlug: getCourseInfo().slug,
      urls,
      index: 0,
      visitedCount: 0,
      savedCount: 0,
      expiresAt: Date.now() + HARVEST_TTL_MS
    };
    saveHarvestRun(run);
    await runCourseHarvestLoop(run);
  }

  function resumeCourseHarvestIfPending() {
    const pending = readHarvestRun();
    if (!pending || !settings.enabled || !settings.useBank || harvestBusy || gradeBusy || formBusy || analysisProgress.running) {
      return;
    }
    setTimeout(() => {
      const active = readHarvestRun();
      if (!active || !settings.enabled || !settings.useBank || harvestBusy || gradeBusy || formBusy || analysisProgress.running) {
        return;
      }
      runCourseHarvestLoop(active);
    }, 400);
  }

  function snapshotProgress() {
    return {
      running: analysisProgress.running,
      total: analysisProgress.total,
      completed: analysisProgress.completed,
      successCount: analysisProgress.successCount,
      failedCount: analysisProgress.failedCount,
      bankHits: analysisProgress.bankHits,
      submitted: analysisProgress.submitted,
      phase: analysisProgress.phase,
      message: analysisProgress.message,
      lastError: analysisProgress.lastError,
      lastResult: analysisProgress.lastResult ? { ...analysisProgress.lastResult } : null
    };
  }

  function publishProgress() {
    if (!widgetCount || !widgetButton) return;
    if (analysisProgress.running) {
      widgetCount.textContent = stopRequested
        ? 'Đang dừng...'
        : analysisProgress.total > 0
          ? `Đang chọn ${Math.min(analysisProgress.completed + 1, analysisProgress.total)}/${analysisProgress.total}...`
          : 'Đang quét...';
      widgetButton.textContent = 'Đang chọn...';
      renderWidgetState();
      return;
    }
    renderWidgetState();
    if (!settings.enabled) return;
    if (analysisProgress.phase === 'complete') {
      if (analysisProgress.submitted) {
        widgetCount.textContent = `Xong ${analysisProgress.successCount}/${analysisProgress.total} · Đã nộp`;
      } else {
        widgetCount.textContent = `Xong ${analysisProgress.successCount}/${analysisProgress.total}${analysisProgress.bankHits > 0 ? ` (${analysisProgress.bankHits} ngân hàng)` : ''}`;
      }
    } else if (analysisProgress.phase === 'stopped') {
      widgetCount.textContent = 'Đã dừng';
    } else if (analysisProgress.phase === 'error') {
      widgetCount.textContent = analysisProgress.lastError || 'Không chọn được';
    }
  }

  function finishBatch(token, phase, message, lastError = null) {
    if (token !== batchToken) return;
    analysisProgress.running = false;
    analysisProgress.phase = phase;
    analysisProgress.message = message;
    analysisProgress.lastError = lastError;
    startPending = false;
    stopRequested = false;
    publishProgress();
    if (phase === 'complete') refreshWidgetBankSummary();
  }

  async function startAnalysis(scope) {
    if (scope !== 'first' && scope !== 'all') return { success: false, error: 'Phạm vi phân tích không hợp lệ.', code: 'invalid_scope' };
    if (analysisProgress.running || startPending) return { success: true, progress: snapshotProgress() };

    const token = ++batchToken;
    startPending = true;
    stopRequested = false;
    analysisProgress.running = true;
    analysisProgress.total = 0;
    analysisProgress.completed = 0;
    analysisProgress.successCount = 0;
    analysisProgress.failedCount = 0;
    analysisProgress.bankHits = 0;
    analysisProgress.submitted = false;
    analysisProgress.phase = 'running';
    analysisProgress.message = 'Đang chuẩn bị quét câu hỏi...';
    analysisProgress.lastError = null;
    analysisProgress.lastResult = null;
    publishProgress();

    settings = await readSettings();
    if (token !== batchToken || stopRequested) {
      finishBatch(token, 'stopped', 'Đã dừng theo yêu cầu.', null);
      return { success: true, progress: snapshotProgress() };
    }
    if (!settings.enabled) {
      startPending = false;
      analysisProgress.running = false;
      analysisProgress.phase = 'idle';
      analysisProgress.message = 'Tiện ích đang tắt.';
      publishProgress();
      return { success: false, error: 'Tiện ích đang tắt.', code: 'disabled', progress: snapshotProgress() };
    }

    const scanned = extractQuestionsFromPage();
    const questions = scope === 'first' ? scanned.slice(0, 1) : scanned;
    if (questions.length === 0) {
      startPending = false;
      analysisProgress.running = false;
      analysisProgress.total = 0;
      analysisProgress.completed = 0;
      analysisProgress.successCount = 0;
      analysisProgress.failedCount = 0;
      analysisProgress.phase = 'error';
      analysisProgress.message = 'Không tìm thấy câu hỏi để phân tích.';
      analysisProgress.lastError = analysisProgress.message;
      analysisProgress.lastResult = null;
      publishProgress();
      return { success: false, error: analysisProgress.message, code: 'no_questions', progress: snapshotProgress() };
    }

    startPending = false;
    analysisProgress.total = questions.length;
    analysisProgress.message = `Đang phân tích 0/${questions.length}...`;
    publishProgress();
    runAnalysisBatch(questions, token).catch((error) => {
      finishBatch(token, 'error', 'Lượt phân tích gặp lỗi.', error?.message || 'Lỗi không xác định.');
    });
    return { success: true, progress: snapshotProgress() };
  }

  async function runAnalysisBatch(questions, token) {
    // Pass 1: fill everything we can from the bank (no AI quota). Pass 2: AI only for the misses.
    const useBankPass = settings.useBank !== false;
    const aiQueue = [];
    const passes = useBankPass ? ['bank', 'ai'] : ['ai'];
    for (const pass of passes) {
      const list = pass === 'bank'
        ? questions
        : (useBankPass ? aiQueue : questions);
      if (pass === 'ai' && list.length === 0) break;
     for (const question of list) {
      if (token !== batchToken || stopRequested) {
        finishBatch(token, 'stopped', 'Đã dừng theo yêu cầu.', analysisProgress.lastError);
        return;
      }

      settings = await readSettings();
      if (!settings.enabled) {
        finishBatch(token, 'stopped', 'Đã dừng vì tiện ích bị tắt.', 'Tiện ích bị tắt trước khi gửi câu hỏi tiếp theo.');
        return;
      }

      if (pass === 'bank' && !question.hasPrompt) {
        aiQueue.push(question);
        continue;
      }

      analysisProgress.message = pass === 'bank'
        ? `Đang tra ngân hàng câu ${analysisProgress.completed + 1}/${analysisProgress.total}...`
        : `Đang hỏi AI câu ${analysisProgress.completed + 1}/${analysisProgress.total}...`;
      publishProgress();
      const response = await sendAnalyzeMessage({
        question: question.prompt,
        options: question.options.map((option) => `${option.label}. ${option.text}`),
        questionType: question.questionType,
        course: getCourseInfo(),
        bankCourseFilter: selectedQuizCourse,
        bankable: Boolean(question.hasPrompt),
        ...(pass === 'bank' ? { bankOnlyPass: true } : {})
      });

      if (pass === 'bank' && !response.success && response.code === 'BANK_MISS') {
        aiQueue.push(question);
        continue;
      }

      // STOP/settings off while the API is in flight must discard the response.
      if (token !== batchToken || stopRequested) {
        analysisProgress.completed++;
        finishBatch(token, 'stopped', 'Đã dừng; kết quả đang chờ đã bị bỏ qua.', analysisProgress.lastError);
        return;
      }
      settings = await readSettings();
      if (!settings.enabled) {
        analysisProgress.completed++;
        finishBatch(token, 'stopped', 'Đã dừng vì tiện ích bị tắt; kết quả đang chờ đã bị bỏ qua.', 'Tiện ích bị tắt trong lúc chờ API.');
        return;
      }
      if (token !== batchToken || stopRequested) {
        analysisProgress.completed++;
        finishBatch(token, 'stopped', 'Đã dừng; kết quả đang chờ đã bị bỏ qua.', analysisProgress.lastError);
        return;
      }

      if (!response.success) {
        analysisProgress.failedCount++;
        analysisProgress.completed++;
        analysisProgress.lastError = response.error || 'API không trả kết quả.';
        if (['MISSING_API_KEY', 'AUTH_ERROR', 'RATE_LIMITED', 'NOT_FOUND', 'PERMISSION_REQUIRED',
          'INVALID_CONFIG', 'FETCH_UNAVAILABLE', 'NETWORK_ERROR', 'TIMEOUT', 'background_unavailable'].includes(response.code)) {
          finishBatch(token, 'error', `Đã dừng: ${analysisProgress.lastError}`, analysisProgress.lastError);
          return;
        }
      } else {
        const mode = settings.autoFill ? 'fill' : 'highlight';
        const applied = await applyAnswerRequest({
          questionId: question.id,
          fingerprint: question.fingerprint,
          answers: response.data.answer,
          mode,
          batchToken: token
        });
        if (token !== batchToken || stopRequested) {
          analysisProgress.completed++;
          finishBatch(token, 'stopped', 'Đã dừng; kết quả đang chờ đã bị bỏ qua.', analysisProgress.lastError);
          return;
        }
        if (applied.success) {
          analysisProgress.successCount++;
          if (response.data.fromBank) analysisProgress.bankHits++;
          analysisProgress.lastResult = {
            questionId: question.id,
            questionNumber: question.questionNumber,
            answer: Array.isArray(response.data.answer) ? response.data.answer : [],
            confidence: response.data.confidence ?? null,
            explanation: response.data.explanation || '',
            fromBank: Boolean(response.data.fromBank),
            bankStatus: response.data.bankStatus || null,
            mode
          };
        } else {
          analysisProgress.failedCount++;
          analysisProgress.lastError = applied.error || 'Không thể áp dụng đáp án.';
        }
        analysisProgress.completed++;
      }

      analysisProgress.message = `Đã xử lý ${analysisProgress.completed}/${analysisProgress.total}; áp dụng ${analysisProgress.successCount} (${analysisProgress.bankHits} từ ngân hàng).`;
      publishProgress();
      await new Promise((resolve) => setTimeout(resolve, response.success && response.data.fromBank ? 80 : 250));
     }
    }

    if (token !== batchToken) return;
    if (stopRequested) {
      finishBatch(token, 'stopped', 'Đã dừng theo yêu cầu.', analysisProgress.lastError);
      return;
    }
    const allFailed = analysisProgress.successCount === 0 && analysisProgress.failedCount > 0;
    if (!allFailed && settings.autoSubmitQuiz && analysisProgress.successCount > 0 && analysisProgress.failedCount === 0) {
      if (widgetCount) widgetCount.textContent = 'Đang xác nhận & nộp bài...';
      const submitResult = await tryAutoSubmitAssignment();
      if (token !== batchToken || stopRequested) {
        finishBatch(token, 'stopped', 'Đã dừng theo yêu cầu.', analysisProgress.lastError);
        return;
      }
      analysisProgress.submitted = Boolean(submitResult.submitted);
    }
    const phase = allFailed ? 'error' : 'complete';
    const message = allFailed
      ? `Không áp dụng được gợi ý cho ${analysisProgress.total} câu.`
      : `Hoàn tất: đã áp dụng gợi ý cho ${analysisProgress.successCount}/${analysisProgress.total} câu (${analysisProgress.bankHits} từ ngân hàng, không tốn quota).`;
    finishBatch(token, phase, message, analysisProgress.lastError);
  }

  function stopAnalysis() {
    if (analysisProgress.running) {
      stopRequested = true;
      analysisProgress.message = 'Đang dừng; sẽ bỏ qua kết quả API đang chờ...';
      publishProgress();
    }
    return { success: true, progress: snapshotProgress() };
  }

  function handleMessage(request, _sender, sendResponse) {
    if (request?.action === 'SCAN_QUESTIONS') {
      const questions = extractQuestionsFromPage();
      updateWidgetCount(questions.length);
      sendResponse({ success: true, questions, formFieldsCount: extractAssignmentFields().fields.length });
      return false;
    }
    if (request?.action === 'START_ANALYSIS') {
      startAnalysis(request.scope).then(sendResponse).catch((error) => {
        sendResponse({ success: false, error: error?.message || 'Không thể khởi động phân tích.', code: 'start_failed', progress: snapshotProgress() });
      });
      return true;
    }
    if (request?.action === 'GET_ANALYSIS_PROGRESS') {
      sendResponse({ success: true, progress: snapshotProgress() });
      return false;
    }
    if (request?.action === 'STOP_ANALYSIS') {
      sendResponse(stopAnalysis());
      return false;
    }
    if (request?.action === 'APPLY_ANSWER') {
      applyAnswerRequest(request).then(sendResponse).catch((error) => {
        sendResponse(errorResult(error?.message || 'Không thể áp dụng đáp án.', 'apply_failed'));
      });
      return true;
    }
    if (request?.action === 'HIGHLIGHT_ANSWER') {
      applyAnswerRequest({ ...request, mode: 'highlight' }, true).then(sendResponse).catch((error) => {
        sendResponse(errorResult(error?.message || 'Không thể tô sáng đáp án.', 'apply_failed'));
      });
      return true;
    }
    return false;
  }

  function scheduleRescan() {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      const questions = extractQuestionsFromPage();
      updateWidgetCount(questions.length);
      if (!harvestBusy) reportGradedFeedback();
    }, 900);
  }

  function isAssistantMutation(mutation) {
    if (mutation.target instanceof Element && mutation.target.closest(`#${WIDGET_ID}, [${UI_ATTR}]`)) return true;
    const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return changedNodes.length > 0 && changedNodes.every((node) => {
      if (!(node instanceof Element)) return false;
      return node.matches(`[${UI_ATTR}]`) || Boolean(node.closest(`[${UI_ATTR}]`));
    });
  }

  function startObserver() {
    if (pageObserver || !document.documentElement) return;
    pageObserver = new MutationObserver((mutations) => {
      if (mutations.every(isAssistantMutation)) return;
      scheduleRescan();
    });
    pageObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  chrome.runtime.onMessage.addListener(handleMessage);
  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.settings) return;
      settings = normalizeSettings(changes.settings.newValue);
      if (!settings.enabled && analysisProgress.running) {
        stopRequested = true;
        analysisProgress.message = 'Đang dừng vì tiện ích bị tắt...';
      }
      if (!settings.enabled && gradeBusy) {
        gradeStopRequested = true;
        clearAutoGradeRun();
      }
      if (!settings.enabled && harvestBusy) {
        harvestStopRequested = true;
        clearHarvestRun();
      }
      renderWidgetState();
      if (!analysisProgress.running) updateWidgetCount(QUESTION_STORE.size);
      else publishProgress();
    });
  }

  readSettings().then((latest) => {
    settings = latest;
    try {
      chrome.storage.local.get(['settings'], (result) => {
        const raw = result?.settings;
        const normalized = normalizeSettings(raw);
        const needsMigration = !raw || raw.enabled !== normalized.enabled || raw.autoFill !== normalized.autoFill ||
          raw.useBank !== normalized.useBank || raw.bankOnly !== normalized.bankOnly ||
          raw.autoSubmitForm !== normalized.autoSubmitForm || raw.autoSubmitQuiz !== normalized.autoSubmitQuiz ||
          Object.keys(raw || {}).some((key) => !['enabled', 'autoFill', 'useBank', 'bankOnly', 'autoSubmitForm', 'autoSubmitQuiz'].includes(key));
        if (needsMigration) chrome.storage.local.set({ settings: normalized });
      });
    } catch (_error) {
      // Keep the in-memory defaults if storage is unavailable.
    }
    const initialize = () => {
      const questions = extractQuestionsFromPage();
      updateWidgetCount(questions.length);
      loadCourseCode();
      refreshWidgetBankSummary();
      if (!readHarvestRun()) reportGradedFeedback();
      startObserver();
      resumeAutoGradeIfPending();
      resumeCourseHarvestIfPending();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
    else initialize();
  });

  console.log('[Coursera Quiz Assistant] Content script initialized.');
})();
