/**
 * DOM Parser Utilities cho các dạng trang trắc nghiệm Coursera
 * Hỗ trợ đa dạng UI: Classic, CDS Design System, React Emotion FormParts
 */

const SELECTOR_CHAIN = {
  questionContainers: [
    'fieldset',
    'div[role="radiogroup"]',
    'div[role="group"]',
    'div[data-testid="question-item"]',
    'div[data-testid="part-container"]',
    'div[data-testid*="question"]',
    'div[data-e2e="question-container"]',
    'div.rc-FormPartsQuestion',
    'div.c-quiz-question',
    'div.rc-QuizQuestion',
    'div[class*="FormPartsQuestion"]',
    'div[class*="QuestionItem"]',
    'div[class*="quiz-question"]'
  ],
  prompts: [
    'legend',
    '[data-testid*="prompt"]',
    '.c-quiz-question__prompt',
    '.rc-FormPartsQuestion__contentCell',
    '.rc-QuestionPrompt',
    'h2',
    'h3',
    'p[class*="prompt"]',
    '[class*="Prompt"]'
  ],
  options: [
    'label',
    'div[role="radio"]',
    'div[role="checkbox"]',
    'label.c-radio',
    'label.c-checkbox',
    'label.rc-Option',
    '[class*="Option"]'
  ]
};

// Tìm phần tử bằng chuỗi fallback an toàn
function querySelectorWithFallback(parent, selectorList) {
  for (const selector of selectorList) {
    const el = parent.querySelector(selector);
    if (el) return el;
  }
  return null;
}

// Chuẩn hóa văn bản câu hỏi
function sanitizeQuestionText(rawText) {
  if (!rawText) return '';
  return rawText
    .replace(/\s+/g, ' ')
    .replace(/^([0-9]+[\.\:\)]|\bQuestion\s+[0-9]+[\.\:\)]?)\s*/i, '')
    .replace(/\s*[0-9]+(\.[0-9]+)?\s*(point|points|pts|điểm)\b.*/i, '')
    .trim();
}