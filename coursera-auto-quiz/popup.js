/**
 * Popup Logic - Coursera Auto Quiz Assistant
 * Điều phối quét câu hỏi, kết nối backend Gemini và hiển thị gợi ý học tập.
 */

document.addEventListener('DOMContentLoaded', async () => {
  const masterSwitch = document.getElementById('masterSwitch');
  const btnScan = document.getElementById('btnScan');
  const btnSolve = document.getElementById('btnSolve');
  const btnSolveAll = document.getElementById('btnSolveAll');
  const refreshScanLink = document.getElementById('refreshScanLink');
  const detectedCountBadge = document.getElementById('detectedCountBadge');
  const questionsContainer = document.getElementById('questionsContainer');
  const questionsList = document.getElementById('questionsList');
  const progressBox = document.getElementById('progressBox');
  const progressText = document.getElementById('progressText');
  const progressBarFill = document.getElementById('progressBarFill');
  const resultBox = document.getElementById('resultContainer');
  const answerText = document.getElementById('answerText');
  const explanationText = document.getElementById('explanationText');
  const confidenceValue = document.getElementById('confidenceValue');
  const geminiApiKeyInput = document.getElementById('geminiApiKey');
  const saveGeminiApiKeyButton = document.getElementById('saveGeminiApiKey');
  const apiKeyStatus = document.getElementById('apiKeyStatus');

  let currentQuestions = [];

  chrome.storage.local.get(['geminiApiKey'], ({ geminiApiKey }) => {
    if (geminiApiKey) {
      geminiApiKeyInput.value = geminiApiKey;
      apiKeyStatus.innerText = 'API key đã lưu trong bộ nhớ của extension.';
    }
  });

  saveGeminiApiKeyButton.addEventListener('click', () => {
    const apiKey = geminiApiKeyInput.value.trim();
    if (!apiKey) {
      apiKeyStatus.innerText = 'Hãy dán Gemini API key trước khi lưu.';
      return;
    }
    chrome.storage.local.set({ geminiApiKey: apiKey }, () => {
      apiKeyStatus.innerText = 'Đã lưu API key. Bạn có thể phân tích câu hỏi ngay.';
    });
  });

  // Lấy tab hiện tại
  async function getCurrentTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  // Giao tiếp với Tab (Tự động inject content.js nếu tab mở trước khi load extension)
  function sendTabMessage(tabId, message, callback) {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError || !response) {
        // Tab chưa nạp script: tiến hành inject động qua chrome.scripting
        if (chrome.scripting) {
          chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ['utils/parser.js', 'content.js']
          }, () => {
            if (chrome.runtime.lastError) {
              callback(null);
              return;
            }
            setTimeout(() => {
              chrome.tabs.sendMessage(tabId, message, (retryResponse) => {
                callback(retryResponse);
              });
            }, 250);
          });
        } else {
          callback(null);
        }
      } else {
        callback(response);
      }
    });
  }

  // Gọi phân tích Gemini qua Background Service Worker hoặc Direct Fetch
  async function callAnalyzeApi(payload) {
    // 1. Ưu tiên gửi qua background service worker (tránh CORS và chia sẻ cache)
    try {
      const bgPromise = new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'ANALYZE_QUESTION', payload: payload }, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (response && response.success && response.data) {
            resolve(response.data);
          } else {
            reject(new Error(response?.error || 'Lỗi xử lý AI'));
          }
        });
      });
      return await bgPromise;
    } catch (bgErr) {
      console.warn('[Popup] Chuyển sang fallback fetch trực tiếp:', bgErr);
    }

    // 2. Dự phòng: chỉ dùng backend cục bộ đã được người học cấu hình.
    const endpoints = [
      'http://localhost:3030/api/quiz/analyze'
    ];
    const { geminiApiKey } = await chrome.storage.local.get(['geminiApiKey']);

    let lastError = null;
    for (const url of endpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(geminiApiKey ? { 'X-Gemini-API-Key': geminiApiKey } : {})
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timer);
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error('Backend không trả dữ liệu JSON. Hãy dùng backend cục bộ theo README.');
        }
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Backend trả lỗi HTTP ${res.status}.`);
        }
        if (!Array.isArray(data.answer) || data.answer.length === 0) {
          throw new Error(data.error || 'Backend không trả gợi ý hợp lệ.');
        }
        return data;
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(lastError ? lastError.message : 'Không thể kết nối Backend AI');
  }

  // Quét câu hỏi trên trang
  async function scanPage() {
    detectedCountBadge.innerText = 'Đang quét...';
    detectedCountBadge.className = 'question-count-badge warning';

    const tab = await getCurrentTab();
    if (!tab || !tab.id) {
      detectedCountBadge.innerText = 'Không có tab';
      return;
    }

    // sendTabMessage dùng callback; bọc nó trong Promise để các nút Phân tích
    // chỉ tiếp tục sau khi danh sách câu hỏi đã thực sự được cập nhật.
    const response = await new Promise((resolve) => {
      sendTabMessage(tab.id, { action: 'SCAN_QUESTIONS' }, resolve);
    });

    if (!response || !response.questions) {
      currentQuestions = [];
      detectedCountBadge.innerText = '0 câu (tải lại trang)';
      detectedCountBadge.className = 'question-count-badge error';
      questionsContainer.classList.add('hidden');
      return currentQuestions;
    }

    currentQuestions = response.questions;
    detectedCountBadge.innerText = currentQuestions.length + ' câu hỏi';
    detectedCountBadge.className = 'question-count-badge success';

    // Hiển thị danh sách câu hỏi
    if (currentQuestions.length > 0) {
      questionsContainer.classList.remove('hidden');
      questionsList.innerHTML = '';
      currentQuestions.forEach((q, idx) => {
        const item = document.createElement('div');
        item.className = 'question-item';
        item.innerHTML = `
          <div class="q-title"><strong>Câu ${idx + 1}:</strong> ${q.prompt.slice(0, 60)}${q.prompt.length > 60 ? '...' : ''}</div>
          <div class="q-sub">${q.options.length} phương án</div>
        `;
        questionsList.appendChild(item);
      });
    } else {
      questionsContainer.classList.add('hidden');
    }

    return currentQuestions;
  }

  // Tự động quét ngay khi mở popup
  scanPage();

  btnScan.addEventListener('click', scanPage);
  if (refreshScanLink) refreshScanLink.addEventListener('click', scanPage);

  // Giải 1 câu đầu tiên
  btnSolve.addEventListener('click', async () => {
    if (currentQuestions.length === 0) {
      await scanPage();
      if (currentQuestions.length === 0) {
        alert('Không tìm thấy câu hỏi trên trang Coursera này!');
        return;
      }
    }

    const firstQ = currentQuestions[0];
    btnSolve.disabled = true;
    btnSolve.innerText = 'Đang giải câu 1...';

    try {
      const data = await callAnalyzeApi({
        question: firstQ.prompt,
        options: firstQ.options.map(o => `${o.label}. ${o.text}`),
        questionType: firstQ.questionType
      });

      resultBox.classList.remove('hidden');
      answerText.innerText = (data.answer || []).join(', ');
      confidenceValue.innerText = Math.round((data.confidence || 0.9) * 100) + '% tin cậy';
      explanationText.innerText = data.explanation || 'Đã phân tích phương án tối ưu.';

      const tab = await getCurrentTab();
      sendTabMessage(tab.id, {
        action: 'HIGHLIGHT_ANSWER',
        questionId: firstQ.id,
        answers: data.answer
      }, () => {});

    } catch (err) {
      alert('Lỗi phân tích: ' + err.message);
    } finally {
      btnSolve.disabled = false;
      btnSolve.innerText = '⚡ Giải câu 1';
    }
  });

  // PHÂN TÍCH VÀ HIỂN THỊ GỢI Ý CHO TẤT CẢ CÂU HỎI
  btnSolveAll.addEventListener('click', async () => {
    if (currentQuestions.length === 0) {
      await scanPage();
      if (currentQuestions.length === 0) {
        alert('Không tìm thấy câu hỏi nào trên trang Coursera!');
        return;
      }
    }

    btnSolveAll.disabled = true;
    btnSolveAll.innerText = '⏳ Đang phân tích...';
    progressBox.classList.remove('hidden');

    const total = currentQuestions.length;
    let successCount = 0;
    let lastError = null;
    const tab = await getCurrentTab();

    for (let i = 0; i < total; i++) {
      const q = currentQuestions[i];
      const progressPercent = Math.round(((i + 1) / total) * 100);
      progressBarFill.style.width = progressPercent + '%';
      progressText.innerText = `Đang giải câu ${i + 1}/${total}...`;

      try {
        const data = await callAnalyzeApi({
          question: q.prompt,
          options: q.options.map(o => `${o.label}. ${o.text}`),
          questionType: q.questionType
        });

        // Gửi lệnh làm nổi bật gợi ý; không kích hoạt lựa chọn trên Coursera.
        sendTabMessage(tab.id, {
          action: 'HIGHLIGHT_ANSWER',
          questionId: q.id,
          answers: data.answer
        }, () => {});

        successCount++;
        // Chờ 300ms giữa các câu để tạo trải nghiệm mượt mà
        await new Promise(r => setTimeout(r, 350));
      } catch (err) {
        lastError = err;
        console.error('Lỗi giải câu ' + (i + 1), err);
      }
    }

    if (successCount === 0) {
      progressText.innerText = `Không thể lấy gợi ý: ${lastError?.message || 'Backend chưa sẵn sàng.'}`;
      progressBarFill.style.width = '0%';
    } else {
      progressText.innerText = `✓ Đã hiển thị gợi ý cho ${successCount}/${total} câu hỏi.`;
      progressBarFill.style.width = '100%';
    }
    btnSolveAll.disabled = false;
    btnSolveAll.innerText = '✨ Phân tích & Gợi ý TẤT CẢ';
  });
});
