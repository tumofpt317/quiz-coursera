import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AI_CONFIG, normalizeAiConfig, getChatCompletionsUrl, getApiUrl,
  analyzeQuizQuestion, analyzeAssignment, testConnection
} from '../services/openai.js';

const config = { ...DEFAULT_AI_CONFIG, apiKey: 'test-key-not-real' };
const question = { question: '2 + 2 bằng mấy?', options: ['A. 3', 'B. 4'], questionType: 'multiple_choice' };
const result = { questionType: 'multiple_choice', answer: ['B'], confidence: 0.9, explanation: '2 + 2 = 4.' };
const completion = content => new Response(JSON.stringify({ model: 'test-model', choices: [{ message: { content }, finish_reason: 'stop' }] }), { headers: { 'Content-Type': 'application/json' } });
const mockResult = value => ({ fetchImpl: async () => completion(JSON.stringify(value)) });

test('API URL accepts root, base, full endpoint and preserves proxy query', () => {
  assert.equal(getChatCompletionsUrl('https://api.openai.com'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(getChatCompletionsUrl('https://proxy.example/v1/'), 'https://proxy.example/v1/chat/completions');
  assert.equal(getChatCompletionsUrl('https://proxy.example/v1/chat/completions?version=1'), 'https://proxy.example/v1/chat/completions?version=1');
  assert.equal(getChatCompletionsUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1/chat/completions');
});

test('pasted key wrappers (quotes, Bearer, zero-width) are stripped before sending', async () => {
  const pasted = ['  "sk-live-abcd"  ', 'Bearer sk-live-abcd', '\u200bsk-live-abcd\ufeff', "'sk-live-abcd'"];
  for (const apiKey of pasted) {
    assert.equal(normalizeAiConfig({ apiKey }).apiKey, 'sk-live-abcd');
  }
  let sent;
  await testConnection({ ...config, apiKey: 'Bearer "sk-live-abcd"\u200b' }, { fetchImpl: async (_url, init) => {
    sent = init.headers.Authorization;
    return completion('OK');
  } });
  assert.equal(sent, 'Bearer sk-live-abcd');
});

test('Responses API endpoint replaces the suffix and keeps proxy query', () => {
  assert.equal(getApiUrl('https://api.openai.com/v1', 'responses'), 'https://api.openai.com/v1/responses');
  assert.equal(getApiUrl('https://api.openai.com', 'responses'), 'https://api.openai.com/v1/responses');
  assert.equal(getApiUrl('https://proxy.example/v1/chat/completions', 'responses'), 'https://proxy.example/v1/responses');
  assert.equal(getApiUrl('https://proxy.example/v1/responses', 'chat'), 'https://proxy.example/v1/chat/completions');
  assert.equal(getApiUrl('https://proxy.example/v1?version=2', 'responses'), 'https://proxy.example/v1/responses?version=2');
  assert.equal(normalizeAiConfig({ apiType: 'Responses' }).apiType, 'responses');
  assert.equal(normalizeAiConfig({ apiType: 'chat_completions' }).apiType, 'chat');
  assert.throws(() => normalizeAiConfig({ apiType: 'graphql' }), { code: 'INVALID_CONFIG' });
});

test('Responses API sends input (not messages) and parses output_text parts', async () => {
  const responsesConfig = { ...config, apiType: 'responses' };
  let request;
  const data = await analyzeQuizQuestion(question, responsesConfig, { fetchImpl: async (url, init) => {
    request = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(result) }] }
      ]
    }), { headers: { 'Content-Type': 'application/json' } });
  } });
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.body.messages, undefined);
  assert.equal(request.body.model, config.model);
  assert.equal(request.body.input.length, 2);
  assert.equal(request.body.input[1].role, 'user');
  assert.deepEqual(data.answer, ['B']);
});

test('Responses refusal and incomplete output are rejected with clear errors', async () => {
  const responsesConfig = { ...config, apiType: 'responses' };
  const respond = body => ({ fetchImpl: async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }) });
  await assert.rejects(analyzeQuizQuestion(question, responsesConfig, respond({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }]
  })), { code: 'MODEL_REFUSAL' });
  await assert.rejects(analyzeQuizQuestion(question, responsesConfig, respond({
    status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: []
  })), { code: 'INVALID_RESPONSE' });
});

test('HTTP 403 shows the provider reason and still avoids blaming the key', async () => {
  await assert.rejects(analyzeQuizQuestion(question, { ...config, apiType: 'responses' }, { fetchImpl: async () => new Response(JSON.stringify({
    error: { message: '当前分组无权访问该模型' }
  }), { status: 403 }) }), error => {
    assert.equal(error.code, 'AUTH_ERROR');
    assert.equal(error.status, 403);
    assert.match(error.message, /当前分组无权访问该模型/);
    assert.match(error.message, /chưa đủ để kết luận API key sai/);
    return true;
  });
});

test('400 asking for the Responses API points to the Kiểu API setting', async () => {
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => new Response(JSON.stringify({
    error: { message: '本站已停用 /v1/chat/completions 接口，请改用 /v1/responses（Responses API）' }
  }), { status: 400 }) }), error => {
    assert.equal(error.code, 'API_ERROR');
    assert.match(error.message, /Kiểu API = Responses/);
    return true;
  });
});

test('configuration rejects unsafe/malformed URLs and trims key/model', () => {
  for (const apiBaseUrl of ['not-a-url', 'file:///secret', 'https://user:password@example.com', 'https://example.com/#secret']) {
    assert.throws(() => normalizeAiConfig({ apiBaseUrl }), { code: 'INVALID_CONFIG' });
  }
  const saved = normalizeAiConfig({ apiKey: ' key ', model: ' model ' });
  assert.equal(saved.apiKey, 'key');
  assert.equal(saved.model, 'model');
  assert.equal(normalizeAiConfig({ apiKey: '' }).apiKey, '');
});

test('successful request uses Bearer auth, chosen model and a single Chat Completions call', async () => {
  let calls = 0;
  const data = await analyzeQuizQuestion(question, config, { fetchImpl: async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer test-key-not-real');
    assert.equal(init.redirect, 'error');
    const body = JSON.parse(init.body);
    assert.equal(body.model, config.model);
    assert.equal(body.stream, false);
    assert.equal(body.messages[0].role, 'system');
    const payload = JSON.parse(body.messages[1].content);
    assert.deepEqual(payload.options, [{ label: 'A', text: '3' }, { label: 'B', text: '4' }]);
    return completion(JSON.stringify(result));
  } });
  assert.equal(calls, 1);
  assert.deepEqual(data.answer, ['B']);
  assert.equal(data.explanation, result.explanation);
});

test('code fences and multipart content are accepted without changing answer meaning', async () => {
  const data = await analyzeQuizQuestion(question, config, { fetchImpl: async () => completion([{ type: 'text', text: '```json\n' + JSON.stringify(result) + '\n```' }]) });
  assert.deepEqual(data.answer, ['B']);
});

test('confidence zero is preserved and absent confidence stays unknown', async () => {
  assert.equal((await analyzeQuizQuestion(question, config, mockResult({ answer: ['A'], confidence: 0 }))).confidence, 0);
  assert.equal((await analyzeQuizQuestion(question, config, mockResult({ answer: ['A'] }))).confidence, null);
  assert.equal((await analyzeQuizQuestion(question, config, mockResult({ answer: ['A'], confidence: 4 }))).confidence, 1);
});

test('multiple select keeps all valid choices', async () => {
  const data = await analyzeQuizQuestion({ ...question, questionType: 'multiple_select' }, config, mockResult({ answer: ['a', 'b'] }));
  assert.deepEqual(data.answer, ['A', 'B']);
});

for (const answer of [[], ['Z'], [1], ['1'], ['A. 3']]) {
  test(`invalid answer ${JSON.stringify(answer)} never reaches answer filling`, async () => {
    await assert.rejects(analyzeQuizQuestion(question, config, mockResult({ answer })), { code: 'INVALID_ANSWER' });
  });
}

for (const answer of [['A', 'B'], ['A', 'A']]) {
  test(`conflicting single-choice answer ${JSON.stringify(answer)} is rejected`, async () => {
    await assert.rejects(analyzeQuizQuestion(question, config, mockResult({ answer })), { code: 'CONFLICTING_ANSWER' });
  });
}

test('invalid question/options and missing key do not send a network request', async () => {
  let calls = 0;
  const mock = { fetchImpl: async () => { calls++; return completion(JSON.stringify(result)); } };
  await assert.rejects(analyzeQuizQuestion({ ...question, options: 'wrong-type' }, config, mock), { code: 'INVALID_PAYLOAD' });
  await assert.rejects(analyzeQuizQuestion({ ...question, question: '' }, config, mock), { code: 'INVALID_PAYLOAD' });
  await assert.rejects(analyzeQuizQuestion(question, { ...config, apiKey: '' }, mock), { code: 'MISSING_API_KEY' });
  assert.equal(calls, 0);
});

for (const [status, code] of [[401, 'AUTH_ERROR'], [403, 'AUTH_ERROR'], [404, 'NOT_FOUND'], [429, 'RATE_LIMITED'], [500, 'API_ERROR']]) {
  test(`HTTP ${status} is classified without retrying or exposing upstream secrets`, async () => {
    let calls = 0;
    await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: 'echo test-key-not-real' } }), { status });
    } }), error => error.code === code && error.status === status && !error.message.includes(config.apiKey));
    assert.equal(calls, 1);
  });
}

test('HTTP 400 shows a redacted provider reason so the model or channel can be corrected', async () => {
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => new Response(JSON.stringify({
    error: { message: `model gpt-6.1-sol is not available in this group; key ${config.apiKey}` }
  }), { status: 400 }) }), error => {
    assert.equal(error.code, 'API_ERROR');
    assert.equal(error.status, 400);
    assert.match(error.message, /not available in this group/);
    assert.match(error.message, /\[đã ẩn key\]/);
    assert.equal(error.message.includes(config.apiKey), false);
    return true;
  });
});

test('HTTP 400 without a provider message keeps the generic advice', async () => {
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => new Response('{}', { status: 400 }) }), error => {
    assert.equal(error.code, 'API_ERROR');
    assert.match(error.message, /kiểm tra API URL, model/);
    return true;
  });
});

test('HTML and invalid JSON responses are classified', async () => {
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => new Response('<html>Login</html>', { headers: { 'Content-Type': 'text/html' } }) }), { code: 'NON_JSON_RESPONSE' });
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => completion('not JSON') }), { code: 'INVALID_JSON' });
});

test('Failed to fetch is converted to a useful connection error', async () => {
  await assert.rejects(analyzeQuizQuestion(question, config, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), error => error.code === 'NETWORK_ERROR' && /API URL/.test(error.message));
});

test('timeout aborts request instead of silently retrying', async () => {
  let aborted = false;
  await assert.rejects(analyzeQuizQuestion(question, { ...config, timeoutMs: 15 }, { fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  }) }), { code: 'TIMEOUT' });
  assert.equal(aborted, true);
});

test('connection test uses the same chat endpoint and validates model access', async () => {
  const data = await testConnection(config, { fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(JSON.parse(init.body).model, config.model);
    return completion('OK');
  } });
  assert.equal(data.model, 'test-model');
});

test('previouslyWrong is sanitized, omitted when empty, and preserved when valid', async () => {
  let sentBody;
  await analyzeQuizQuestion(
    { ...question, previouslyWrong: [['a'], ['Z'], ['A', 'B'], 'bad', []] },
    config,
    { fetchImpl: async (_url, init) => { sentBody = JSON.parse(init.body); return completion(JSON.stringify(result)); } }
  );
  assert.match(sentBody.messages[0].content, /previouslyWrong/);
  const sentPayload = JSON.parse(sentBody.messages[1].content);
  assert.deepEqual(sentPayload.previouslyWrong, [['A']]);

  let cleanBody;
  await analyzeQuizQuestion(
    { ...question, previouslyWrong: [['Z']] },
    config,
    { fetchImpl: async (_url, init) => { cleanBody = JSON.parse(init.body); return completion(JSON.stringify(result)); } }
  );
  assert.equal('previouslyWrong' in JSON.parse(cleanBody.messages[1].content), false);
});

test('analyzeAssignment sends structured fields and parses filled field values', async () => {
  let sentBody;
  const data = await analyzeAssignment(
    {
      assignmentTitle: 'Project Scenario 1',
      instructions: 'Complete all steps carefully.',
      fields: [
        { id: 'field-0', kind: 'title', label: 'Project Title', prompt: 'Give your project a descriptive title' },
        { id: 'field-1', kind: 'text', label: 'Methodology', prompt: 'Step 1: Identify characteristics. Step 2: Select a model.', constraints: 'Write a few sentences.' }
      ]
    },
    config,
    {
      fetchImpl: async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return completion(JSON.stringify({
          fields: [
            { id: 'field-0', value: 'Adaptive Incremental Software Methodology Proposal' },
            { id: 'field-1', value: 'In Step 1, user needs are evolving. In Step 2, an iterative model fits best.' },
            { id: 'unknown-field', value: 'Ignored' }
          ]
        }));
      }
    }
  );
  const sentPayload = JSON.parse(sentBody.messages[1].content);
  assert.equal(sentPayload.assignmentTitle, 'Project Scenario 1');
  assert.equal(sentPayload.fields.length, 2);
  assert.deepEqual(data.fields, [
    { id: 'field-0', value: 'Adaptive Incremental Software Methodology Proposal' },
    { id: 'field-1', value: 'In Step 1, user needs are evolving. In Step 2, an iterative model fits best.' }
  ]);
});
