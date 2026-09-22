/**
 * Content Script - Coursera Auto Quiz Assistant
 * Quét DOM câu hỏi chính xác (tiêu đề, nội dung phụ, phương án),
 * hiển thị gợi ý ngay trên trang và hỗ trợ thanh công cụ nổi on-page.
 */

console.log('[Coursera Quiz Assistant] Content script đã kích hoạt trên trang Coursera!');

// Bộ nhớ đệm DOM trực tiếp: questionId -> { id, container, prompt, questionType, options: [{ label, text, inputEl, optEl, elementIndex }] }
const QUESTION_STORE = new Map();

// Lắng nghe lệnh từ Popup hoặc Background Script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'SCAN_QUESTIONS') {
    const questions = extractQuestionsFromPage();
    updateFloatingWidget(questions.length);
    sendResponse({ success: true, questions: questions });
  } else if (request.action === 'HIGHLIGHT_ANSWER') {
    const result = applyAnswerHighlight(request.questionId, request.answers, request.mode);
    sendResponse({ success: true, detail: result });
  }
  return true;
});

// Kiểm tra xem phần tử có thuộc phần cam kết danh dự hoặc footer không
function isExcludedSection(el) {
  if (!el) return false;
  const text = (el.innerText || el.textContent || '').toLowerCase();
  return (
    text.includes('honor code') ||
    text.includes('understand and agree') ||
    text.includes('chính sách danh dự') ||
    text.includes('cam kết danh dự') ||
    text.includes('submitting work created with ai') ||
    text.includes('i agree') ||
    (text.includes('i, ') && text.includes('understand'))
  );
}

// Chuẩn hóa văn bản câu hỏi
function cleanPromptText(raw) {
  if (!raw) return '';
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^([0-9]+[\.\:\)]|\bQuestion\s+[0-9]+[\.\:\)]?)\s*/i, '')
    .replace(/\s*[0-9]+(\.[0-9]+)?\s*(point|points|pts|điểm)\b.*/i, '')
    .trim();
}

// Lấy văn bản phương án sạch sẽ
function cleanOptionContent(el) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll('input, svg, [role="img"], .ai-auto-badge, .ai-onpage-btn').forEach(n => n.remove());
  const txt = (clone.innerText || clone.textContent || '').trim();
  return txt.replace(/^([A-Z0-9][\.\)\:\-]\s*)/i, '').trim();
}

// Tìm tổ tiên chung nhỏ nhất (Lowest Common Ancestor)
function findLowestCommonAncestor(elements) {
  if (!elements || elements.length === 0) return null;
  if (elements.length === 1) return elements[0].parentElement;
  let curr = elements[0].parentElement;
  while (curr && curr !== document.body) {
    if (elements.every(el => curr.contains(el))) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return elements[0].parentElement;
}

// Trích xuất tiêu đề câu hỏi thực tế trong khung Coursera
function extractCourseraPrompt(container, firstOptionEl) {
  // 1. Tìm thẻ prompt theo class chuẩn Coursera
  const promptEl = container.querySelector(
    '.rc-FormPartsQuestion__contentCell, .rc-QuestionPrompt, [data-testid*="prompt"], [data-testid*="question-prompt"], .c-quiz-question__prompt, legend, h2, h3, [class*="Prompt"], [class*="prompt"]'
  );
  if (promptEl) {
    const txt = cleanPromptText(promptEl.innerText || promptEl.textContent);
    if (txt && txt.length > 3) return txt;
  }

  // 2. Thu thập các text nodes đứng trước phương án đầu tiên
  if (firstOptionEl) {
    const textParts = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (firstOptionEl.contains(node)) break;
      const val = node.nodeValue?.trim();
      if (val && val.length > 1 && !/^[0-9]+(\.[0-9]+)?\s*(point|points|pts|điểm)/i.test(val)) {
        textParts.push(val);
      }
    }
    const collected = cleanPromptText(textParts.join(' '));
    if (collected && collected.length > 3) return collected;
  }

  return '';
}

// Kiểm tra xem phương án có khớp với đáp án mục tiêu không
function matchesOption(opt, targetAnswers) {
  if (!targetAnswers || !Array.isArray(targetAnswers) || targetAnswers.length === 0) return false;

  const optChar = String(opt.label || '').trim().toUpperCase(); // "A", "B", ...
  const optIdx = opt.elementIndex !== undefined ? opt.elementIndex : -1;
  const optNum = String(optIdx + 1); // "1", "2", ...
  const optZeroIdx = String(optIdx); // "0", "1", ...
  const optText = String(opt.text || '').toLowerCase().trim();

  for (const rawAns of targetAnswers) {
    if (rawAns === undefined || rawAns === null) continue;
    const ans = String(rawAns).trim();
    const ansUpper = ans.toUpperCase();
    const answerLetter = ansUpper.match(/(?:^|\b)(?:OPTION|ANSWER|ĐÁP\s*ÁN|LỰA\s*CHỌN)\s*[:\-]?\s*([A-Z])\b/i)?.[1];
    const answerNumber = ans.match(/^\s*(\d+)\s*[.)\-:]/)?.[1];

    // 1. Khớp chính xác ký tự: "A" === "A"
    if (ansUpper === optChar || answerLetter === optChar) return true;

    // 2. Khớp tiền tố: "A.", "A)", "A:", "A -", "[A]", "(A)"
    if (
      ansUpper.startsWith(optChar + '.') ||
      ansUpper.startsWith(optChar + ')') ||
      ansUpper.startsWith(optChar + ':') ||
      ansUpper.startsWith(optChar + ' ') ||
      ansUpper.startsWith('[' + optChar + ']') ||
      ansUpper.startsWith('(' + optChar + ')')
    ) {
      return true;
    }

    // 3. Khớp số thứ tự 1, 2, 3...
    if (ans === optNum || ans === optZeroIdx || answerNumber === optNum) return true;

    // 4. Khớp theo nội dung chữ
    const cleanAns = ans
      .replace(/^\s*(?:\[?[A-Z0-9]+[.)\]:\-]?|(?:option|answer|đáp\s*án|lựa\s*chọn)\s*[A-Z0-9]+)\s*/i, '')
      .toLowerCase()
      .trim();

    if (cleanAns.length >= 2) {
      if (optText === cleanAns) return true;
      if (optText.length >= 2 && (optText.includes(cleanAns) || cleanAns.includes(optText))) return true;
    }
  }
  return false;
}

// ==========================================================
// THU THẬP CÂU HỎI VÀ LƯU VÀO QUESTION_STORE
// ==========================================================

function extractQuestionsFromPage() {
  const extractedList = [];
  QUESTION_STORE.clear();
  const processedContainers = new Set();
  const processedControls = new Set();

  // CHIẾN LƯỢC 1: Gom nhóm theo thuộc tính 'name' của thẻ radio
  const allRadios = Array.from(document.querySelectorAll('input[type="radio"], [role="radio"]'));
  const radioGroups = new Map();

  allRadios.forEach(radio => {
    const parentLabel = radio.closest('label') || radio.parentElement;
    if (isExcludedSection(parentLabel)) return;

    const nameAttr = radio.getAttribute('name') ||
                     radio.closest('[role="radiogroup"]')?.getAttribute('aria-label') ||
                     radio.closest('[role="radiogroup"]')?.getAttribute('id') ||
                     '';
    const groupKey = nameAttr || ('group_' + (radio.closest('fieldset, form, div[role="group"]') || radio.parentElement));
    if (!radioGroups.has(groupKey)) {
      radioGroups.set(groupKey, []);
    }
    radioGroups.get(groupKey).push(radio);
  });

  radioGroups.forEach((radios) => {
    if (radios.length < 2) return;

    let container = findLowestCommonAncestor(radios);
    if (!container) return;

    // Duyệt lên để tìm khung bao toàn bộ câu hỏi (bao gồm cả đề bài)
    let current = container;
    for (let step = 0; step < 5; step++) {
      if (!current || current === document.body) break;
      if (
        current.classList.contains('rc-FormPartsQuestion') ||
        current.getAttribute('data-testid')?.includes('question') ||
        current.getAttribute('data-testid')?.includes('part') ||
        current.tagName === 'FIELDSET'
      ) {
        container = current;
        break;
      }
      current = current.parentElement;
    }

    if (processedContainers.has(container)) return;
    processedContainers.add(container);
    radios.forEach(radio => processedControls.add(radio));

    const firstRadioLabel = radios[0].closest('label') || radios[0].parentElement;
    let promptText = extractCourseraPrompt(container, firstRadioLabel);
    if (!promptText || promptText.length < 3) {
      promptText = 'Câu hỏi ' + (extractedList.length + 1);
    }

    const qId = 'ai_q_' + extractedList.length;
    container.setAttribute('data-ai-qid', qId);

    const options = [];
    radios.forEach((radio, idx) => {
      const optEl = radio.closest('label') || radio.closest('div[role="radio"]') || radio.parentElement;
      const charLabel = String.fromCharCode(65 + idx);
      const text = cleanOptionContent(optEl);

      optEl.setAttribute('data-ai-qid', qId);
      optEl.setAttribute('data-ai-opt-idx', String(idx));
      optEl.setAttribute('data-ai-opt-char', charLabel);
      if (radio && radio.setAttribute) {
        radio.setAttribute('data-ai-qid', qId);
        radio.setAttribute('data-ai-opt-idx', String(idx));
        radio.setAttribute('data-ai-opt-char', charLabel);
      }

      options.push({
        label: charLabel,
        text: text || ('Phương án ' + charLabel),
        elementIndex: idx,
        inputEl: radio,
        optEl: optEl
      });
    });

    QUESTION_STORE.set(qId, {
      id: qId,
      questionNumber: extractedList.length + 1,
      questionType: 'multiple_choice',
      prompt: promptText,
      container: container,
      options: options
    });

    extractedList.push({
      id: qId,
      questionNumber: extractedList.length + 1,
      questionType: 'multiple_choice',
      prompt: promptText,
      options: options.map(o => ({ label: o.label, text: o.text, elementIndex: o.elementIndex }))
    });
  });

  // CHIẾN LƯỢC 2: Bổ sung các khung đặc thù mà chiến lược radio không tìm được.
  // Không chỉ chạy khi số câu hỏi là 0: một bài có thể trộn radio, checkbox và role-based controls.
  {
    const questionBlocks = document.querySelectorAll([
      'fieldset',
      'div[role="radiogroup"]',
      'div[role="group"]',
      'div[data-testid="question-item"]',
      'div[data-testid="part-container"]',
      'div[data-testid*="question"]',
      'div[data-testid*="part"]',
      'div[data-e2e="question-container"]',
      'div[data-e2e*="question"]',
      'div.rc-FormPartsQuestion',
      'div.c-quiz-question',
      'div.rc-QuizQuestion',
      'div[class*="FormPartsQuestion"]',
      'div[class*="QuestionItem"]',
      'div[class*="quiz-question"]'
    ].join(', '));

    questionBlocks.forEach((block) => {
      if (isExcludedSection(block)) return;

      const rawOptions = Array.from(block.querySelectorAll(
        'label, div[role="radio"], div[role="checkbox"], .c-radio, .c-checkbox, .rc-Option'
      ));

      // Lọc bỏ phần tử lồng nhau để tránh trùng lặp
      const optionElements = rawOptions.filter(el => {
        return !rawOptions.some(parent => parent !== el && parent.contains(el));
      });

      if (optionElements.length < 2) return;

      const blockControls = Array.from(block.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'));
      if (blockControls.length > 0 && blockControls.every(control => processedControls.has(control))) return;

      const promptText = extractCourseraPrompt(block, optionElements[0]) || ('Câu hỏi ' + (extractedList.length + 1));
      const qId = 'ai_q_' + extractedList.length;
      block.setAttribute('data-ai-qid', qId);

      const options = [];
      optionElements.forEach((optEl, idx) => {
        const charLabel = String.fromCharCode(65 + idx);
        const text = cleanOptionContent(optEl);
        const inputEl = optEl.querySelector('input') || (optEl.tagName === 'INPUT' ? optEl : null);

        optEl.setAttribute('data-ai-qid', qId);
        optEl.setAttribute('data-ai-opt-idx', String(idx));
        optEl.setAttribute('data-ai-opt-char', charLabel);
        if (inputEl) {
          inputEl.setAttribute('data-ai-qid', qId);
          inputEl.setAttribute('data-ai-opt-idx', String(idx));
          inputEl.setAttribute('data-ai-opt-char', charLabel);
          processedControls.add(inputEl);
        }

        options.push({
          label: charLabel,
          text: text || ('Phương án ' + charLabel),
          elementIndex: idx,
          inputEl: inputEl,
          optEl: optEl
        });
      });

      QUESTION_STORE.set(qId, {
        id: qId,
        questionNumber: extractedList.length + 1,
        questionType: block.querySelectorAll('input[type="checkbox"]').length > 0 ? 'multiple_select' : 'multiple_choice',
        prompt: promptText,
        container: block,
        options: options
      });

      extractedList.push({
        id: qId,
        questionNumber: extractedList.length + 1,
        questionType: block.querySelectorAll('input[type="checkbox"]').length > 0 ? 'multiple_select' : 'multiple_choice',
        prompt: promptText,
        options: options.map(o => ({ label: o.label, text: o.text, elementIndex: o.elementIndex }))
      });
    });
  }

  // CHIẾN LƯỢC 3: Dạng câu hỏi nhiều đáp án (Checkboxes)
  const allCheckboxes = Array.from(document.querySelectorAll('input[type="checkbox"]'));
  const validCheckboxes = allCheckboxes.filter(cb => !isExcludedSection(cb.closest('label') || cb.parentElement));
  if (validCheckboxes.length >= 2 && validCheckboxes.some(cb => !processedControls.has(cb))) {
    const parent = findLowestCommonAncestor(validCheckboxes);
    if (parent && !isExcludedSection(parent)) {
      const qId = 'ai_q_' + extractedList.length;
      parent.setAttribute('data-ai-qid', qId);
      const promptText = extractCourseraPrompt(parent, validCheckboxes[0].closest('label')) || 'Câu hỏi chọn nhiều đáp án';

      const options = validCheckboxes.map((cb, idx) => {
        const optEl = cb.closest('label') || cb.parentElement;
        const charLabel = String.fromCharCode(65 + idx);
        optEl.setAttribute('data-ai-qid', qId);
        optEl.setAttribute('data-ai-opt-idx', String(idx));
        optEl.setAttribute('data-ai-opt-char', charLabel);
        cb.setAttribute('data-ai-qid', qId);
        cb.setAttribute('data-ai-opt-idx', String(idx));
        cb.setAttribute('data-ai-opt-char', charLabel);

        return {
          label: charLabel,
          text: cleanOptionContent(optEl) || ('Lựa chọn ' + charLabel),
          elementIndex: idx,
          inputEl: cb,
          optEl: optEl
        };
      });

      QUESTION_STORE.set(qId, {
        id: qId,
        questionNumber: extractedList.length + 1,
        questionType: 'multiple_select',
        prompt: promptText,
        container: parent,
        options: options
      });

      extractedList.push({
        id: qId,
        questionNumber: extractedList.length + 1,
        questionType: 'multiple_select',
        prompt: promptText,
        options: options.map(o => ({ label: o.label, text: o.text, elementIndex: o.elementIndex }))
      });
    }
  }

  console.log('[Coursera Quiz Assistant] Đã quét và nạp cache thành công ' + extractedList.length + ' câu hỏi.');
  return extractedList;
}

// ==========================================================
// ÁP DỤNG GỢI Ý TRỰC QUAN (KHÔNG THAY ĐỔI LỰA CHỌN CỦA NGƯỜI HỌC)
// ==========================================================

function applyAnswerHighlight(questionId, targetAnswers) {
  if (!targetAnswers || !Array.isArray(targetAnswers)) return { matched: 0 };

  // 1. Tìm câu hỏi trong QUESTION_STORE
  let qData = QUESTION_STORE.get(questionId);

  // Fallback: nếu chưa có trong store hoặc trang vừa reload, thử quét lại
  if (!qData) {
    extractQuestionsFromPage();
    qData = QUESTION_STORE.get(questionId);
  }

  // Fallback 2: tìm theo index nếu questionId là dạng ai_q_X
  if (!qData && typeof questionId === 'string' && questionId.startsWith('ai_q_')) {
    const idx = parseInt(questionId.replace('ai_q_', ''), 10);
    const all = Array.from(QUESTION_STORE.values());
    if (all[idx]) qData = all[idx];
  }

  if (!qData) {
    console.warn('[Coursera Quiz Assistant] Không tìm thấy dữ liệu cho questionId:', questionId);
    return { matched: 0 };
  }

  // Cuộn mượt đến câu hỏi
  if (qData.container && typeof qData.container.scrollIntoView === 'function') {
    qData.container.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  let matchedCount = 0;
  const selectedChars = [];

  qData.options.forEach((opt) => {
    const isMatched = matchesOption(opt, targetAnswers);

    if (isMatched) {
      matchedCount++;
      selectedChars.push(opt.label);

      // A. Đổi màu viền & nền nổi bật
      if (opt.optEl) {
        opt.optEl.style.transition = 'all 0.3s ease';
        opt.optEl.style.backgroundColor = '#dcfce7'; // green-100
        opt.optEl.style.borderColor = '#16a34a'; // green-600
        opt.optEl.style.borderWidth = '2px';
        opt.optEl.style.borderStyle = 'solid';
        opt.optEl.style.borderRadius = '8px';
        opt.optEl.style.boxShadow = '0 0 0 4px rgba(22, 163, 74, 0.25)';

        // Gắn huy hiệu thông báo
        let badge = opt.optEl.querySelector('.ai-auto-badge');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'ai-auto-badge';
          badge.innerText = ' [✓ Đã chọn: ' + opt.label + ']';
          badge.style.cssText = 'color: #15803d; font-weight: bold; font-size: 11px; margin-left: 8px; display: inline-block;';
          opt.optEl.appendChild(badge);
        }
      }

    }
  });

  return { matched: matchedCount, selectedChars: selectedChars };
}

// ==========================================================
// THANH CÔNG CỤ NỔI TRỰC TIẾP TRÊN TRANG COURSERA (ON-PAGE WIDGET)
// ==========================================================

function updateFloatingWidget(questionCount) {
  let widget = document.getElementById('coursera-ai-assistant-widget');
  if (!widget) {
    widget = document.createElement('div');
    widget.id = 'coursera-ai-assistant-widget';
    widget.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 999999;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 10px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.4);
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 13px;
    `;

    widget.innerHTML = `
      <div style="display: flex; align-items: center; gap: 8px;">
        <span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: #22c55e;"></span>
        <strong style="color: #ffffff;">Coursera AI:</strong>
        <span id="ai-widget-count" style="color: #94a3b8;">Đang quét...</span>
      </div>
      <button id="ai-widget-btn-solve-all" style="
        background: #2563eb;
        color: white;
        border: none;
        padding: 6px 14px;
        border-radius: 6px;
        font-weight: 600;
        font-size: 12px;
        cursor: pointer;
        transition: all 0.2s;
      ">✨ Phân tích & gợi ý</button>
    `;

    document.body.appendChild(widget);

    const btn = widget.querySelector('#ai-widget-btn-solve-all');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.innerText = '⏳ Đang giải...';
      const countEl = widget.querySelector('#ai-widget-count');

      const qs = Array.from(QUESTION_STORE.values());
      if (qs.length === 0) {
        extractQuestionsFromPage();
      }
      const questionsToSolve = Array.from(QUESTION_STORE.values());
      let successCount = 0;
      let lastError = null;

      for (let i = 0; i < questionsToSolve.length; i++) {
        const q = questionsToSolve[i];
        countEl.innerText = `Đang giải ${i + 1}/${questionsToSolve.length}...`;
        try {
          // Gửi qua Background Service Worker để tránh Mixed Content & CSP
          const response = await new Promise((resolve) => {
            chrome.runtime.sendMessage({
              action: 'ANALYZE_QUESTION',
              payload: {
                question: q.prompt,
                options: q.options.map(o => `${o.label}. ${o.text}`),
                questionType: q.questionType
              }
            }, resolve);
          });

          if (response && response.success && response.data) {
            applyAnswerHighlight(q.id, response.data.answer);
            successCount++;
          } else {
            lastError = new Error(response?.error || 'Backend chưa sẵn sàng.');
          }
        } catch (e) {
          lastError = e;
          console.error(e);
        }
        await new Promise(r => setTimeout(r, 200));
      }

      countEl.innerText = successCount > 0
        ? `✓ Đã hiển thị gợi ý cho ${successCount}/${questionsToSolve.length} câu`
        : `Không thể lấy gợi ý: ${lastError?.message || 'Backend chưa sẵn sàng.'}`;
      btn.disabled = false;
      btn.innerText = '✨ Phân tích & gợi ý lại';
    });
  }

  const countSpan = widget.querySelector('#ai-widget-count');
  if (countSpan) {
    countSpan.innerText = questionCount > 0 ? (questionCount + ' câu hỏi') : 'Chưa thấy câu hỏi';
  }
}

// Tự động quét sau khi trang nạp xong DOM
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      const questions = extractQuestionsFromPage();
      updateFloatingWidget(questions.length);
    }, 1000);
  });
} else {
  setTimeout(() => {
    const questions = extractQuestionsFromPage();
    updateFloatingWidget(questions.length);
  }, 800);
}

// Coursera là ứng dụng một trang; các câu phía dưới có thể chỉ được nạp sau khi
// người học cuộn. Theo dõi DOM để quét lại và cập nhật số câu mà không cần reload.
let rescanTimer = null;
const pageObserver = new MutationObserver((mutations) => {
  const changedOutsideWidget = mutations.some((mutation) => {
    const target = mutation.target;
    return !(target instanceof Element && target.closest('#coursera-ai-assistant-widget'));
  });
  if (!changedOutsideWidget) return;

  clearTimeout(rescanTimer);
  rescanTimer = setTimeout(() => {
    const questions = extractQuestionsFromPage();
    updateFloatingWidget(questions.length);
  }, 900);
});

pageObserver.observe(document.documentElement, { childList: true, subtree: true });
