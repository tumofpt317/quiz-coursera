/**
 * Gemini Service Module
 * Hỗ trợ tạo cấu trúc prompt chuẩn hóa và gửi yêu cầu tới Gemini API
 */

export async function solveQuizQuestion(question, options, questionType = 'multiple_choice') {
  // Gửi tới Backend Proxy để bảo vệ Gemini API Key
  const BACKEND_ENDPOINT = 'http://localhost:3030/api/quiz/analyze';

  const response = await fetch(BACKEND_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question,
      options,
      questionType
    })
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || `Lỗi HTTP: ${response.status}`);
  }

  const result = await response.json();
  return {
    questionType: result.questionType,
    answer: result.answer,
    confidence: result.confidence,
    explanation: result.explanation,
    optionAnalysis: result.optionAnalysis || []
  };
}
