/**
 * Backend Proxy Server (Node.js + Express)
 * Giữ bí mật GEMINI_API_KEY không để lộ cho client extension
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3030;

app.use(cors());
app.use(express.json());

app.post('/api/quiz/analyze', async (req, res) => {
  try {
    const apiKey = req.get('X-Gemini-API-Key') || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'Chưa có Gemini API key. Hãy nhập và lưu key trong popup extension hoặc cấu hình backend/.env.' });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'coursera-quiz-study-assistant' }
      }
    });

    const { question, options, questionType } = req.body;

    if (!question) {
      return res.status(400).json({ error: 'Nội dung câu hỏi là bắt buộc' });
    }

    const prompt = `Bạn là trợ lý học tập. Phân tích kỹ câu hỏi trắc nghiệm sau, đối chiếu từng lựa chọn và đưa ra gợi ý có giải thích ngắn gọn. Không bịa thông tin khi dữ kiện không đủ.
Câu hỏi: ${question}
Lựa chọn: ${(options || []).join('\n')}

Quy tắc trả lời:
- answer chỉ gồm các nhãn lựa chọn có trong danh sách, ví dụ ["A"] hoặc ["A", "C"] cho câu chọn nhiều.
- Với ${questionType || 'multiple_choice'}, chỉ chọn nhiều nhãn khi đề bài thực sự yêu cầu.
- explanation nêu lý do để người học tự kiểm tra.

Hãy trả về JSON thuần, đúng định dạng:
{
  "questionType": "${questionType || 'multiple_choice'}",
  "answer": ["Ký tự đáp án đúng ví dụ A hoặc B"],
  "confidence": 0.95,
  "explanation": "Giải thích ngắn gọn",
  "optionAnalysis": [{ "label": "A", "reason": "Lý do ngắn" }]
}`;

    const response = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        temperature: 0.2
      }
    });

    const parsed = JSON.parse((response.text || '{}').replace(/^```json\s*|\s*```$/g, ''));
    const validLabels = new Set((options || []).map(option => String(option).trim().match(/^([A-Z])[.)\s]/i)?.[1]?.toUpperCase()).filter(Boolean));
    parsed.answer = Array.isArray(parsed.answer)
      ? parsed.answer.map(answer => String(answer).trim().toUpperCase()).filter(answer => validLabels.has(answer))
      : [];
    if (parsed.answer.length === 0) {
      return res.status(502).json({ error: 'AI không trả về nhãn đáp án hợp lệ. Hãy thử lại câu này.' });
    }
    res.json(parsed);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Backend đang chạy tại http://localhost:${PORT}`);
});
