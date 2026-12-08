/** Backend OpenAI tùy chọn; extension có thể gọi API trực tiếp qua background. */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeQuizQuestion, normalizeAiConfig } from '../services/openai.js';

dotenv.config({ path: fileURLToPath(new URL('.env', import.meta.url)) });

const HOST = process.env.HOST?.trim() || '127.0.0.1';
const PORT = Number(process.env.PORT || 3030);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  throw new Error('PORT phải là số nguyên từ 0 đến 65535.');
}

// URL/model chỉ lấy từ môi trường, không lấy từ body/header của request.
// Request không thể chuyển API key đã lưu sang máy chủ tùy ý.
const backendAiConfig = normalizeAiConfig({
  apiBaseUrl: process.env.OPENAI_BASE_URL,
  apiKey: process.env.OPENAI_API_KEY,
  model: process.env.OPENAI_MODEL,
  apiType: process.env.OPENAI_API_TYPE,
  timeoutMs: process.env.OPENAI_TIMEOUT_MS ? Number(process.env.OPENAI_TIMEOUT_MS) : 60000
});

const app = express();
app.disable('x-powered-by');
app.use(cors({
  origin(origin, callback) {
    // Không có Origin: cho phép công cụ cục bộ gọi backend loopback.
    const allowed = !origin
      || /^chrome-extension:\/\/[a-p]{32}$/.test(origin)
      || /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(origin);
    if (allowed) return callback(null, true);
    const error = new Error('Backend chỉ nhận yêu cầu từ Chrome extension hoặc trang localhost.');
    error.name = 'BackendError';
    error.code = 'ORIGIN_NOT_ALLOWED';
    error.status = 403;
    return callback(error);
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-OpenAI-API-Key'],
  credentials: false,
  maxAge: 600
}));
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/health', (req, res) => {
  // Đây chỉ là kiểm tra backend đang hoạt động; không gọi API và không lộ key.
  res.json({ ok: true, service: 'coursera-quiz-openai-backend', model: backendAiConfig.model });
});

app.post('/api/quiz/analyze', async (req, res, next) => {
  try {
    const apiKey = req.get('X-OpenAI-API-Key')?.trim() || backendAiConfig.apiKey;
    const { question, options, questionType } = req.body || {};
    const result = await analyzeQuizQuestion(
      { question, options, questionType },
      { ...backendAiConfig, apiKey }
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'Không tìm thấy endpoint backend. Hãy dùng POST /api/quiz/analyze.', code: 'NOT_FOUND', status: 404 });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Body phải là JSON hợp lệ.', code: 'INVALID_JSON', status: 400 });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Dữ liệu câu hỏi vượt quá giới hạn 256 KB.', code: 'PAYLOAD_TOO_LARGE', status: 413 });
  }
  if (error.name === 'AiClientError' || error.name === 'BackendError') {
    const statusByCode = {
      INVALID_CONFIG: 500,
      INVALID_PAYLOAD: 400,
      MISSING_API_KEY: 503,
      FETCH_UNAVAILABLE: 500,
      NETWORK_ERROR: 502,
      TIMEOUT: 504,
      RATE_LIMITED: 429,
      NOT_FOUND: 404,
      ORIGIN_NOT_ALLOWED: 403
    };
    const upstreamStatus = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      ? error.status : 502;
    const status = statusByCode[error.code] || upstreamStatus;
    return res.status(status).json({ error: error.message, code: error.code, status });
  }
  // Không log/echo lỗi thô có thể chứa header, body hay API key của proxy.
  return res.status(500).json({ error: 'Backend gặp lỗi nội bộ khi xử lý yêu cầu OpenAI.', code: 'INTERNAL_ERROR', status: 500 });
});

export { app };

// Cho phép import app để kiểm thử mà không tự mở cổng mạng.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.listen(PORT, HOST, () => {
    console.log(`Backend OpenAI đang chạy tại http://${HOST}:${PORT}`);
  });
}
