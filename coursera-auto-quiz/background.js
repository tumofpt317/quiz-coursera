/**
 * Background Service Worker (Manifest V3)
 * Xử lý lưu trữ cấu hình, lịch sử và chuyển tiếp request an toàn
 */

const DEFAULT_SETTINGS = {
  enabled: true,
  mode: 'assist', // Chỉ hiển thị gợi ý, không tự chọn đáp án.
  confidenceThreshold: 0.80,
  backendUrl: 'http://localhost:3030/api/quiz/analyze'
};

const BACKEND_ENDPOINTS = [
  'http://localhost:3030/api/quiz/analyze'
];

function getStoredGeminiApiKey() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['geminiApiKey'], ({ geminiApiKey }) => resolve(geminiApiKey || ''));
  });
}

// Khởi tạo cài đặt mặc định khi cài đặt extension
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['settings', 'history'], (result) => {
    if (!result.settings) {
      chrome.storage.local.set({ settings: DEFAULT_SETTINGS, history: [] });
      console.log('[Background] Đã thiết lập cài đặt mặc định');
    }
  });
});

// Xử lý gửi câu hỏi tới Backend Server có bảo vệ API Key
async function analyzeQuestionWithBackend(payload) {
  let lastError = null;
  const geminiApiKey = await getStoredGeminiApiKey();
  for (const url of BACKEND_ENDPOINTS) {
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

// Lắng nghe request từ Content Script hoặc Popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'ANALYZE_QUESTION') {
    analyzeQuestionWithBackend(request.payload)
      .then(data => sendResponse({ success: true, data: data }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // Giữ kênh sendResponse bất đồng bộ
  }
});
