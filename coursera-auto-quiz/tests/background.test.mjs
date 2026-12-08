import test from 'node:test';
import assert from 'node:assert/strict';

let scenario = 0;
async function harness(t, initial = {}, allowed = true) {
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  const store = structuredClone(initial);
  let listener;
  const permissions = [];
  let openOptionsCalls = 0;
  const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  globalThis.chrome = {
    storage: { local: {
      get: async keys => {
        if (keys === null || keys === undefined) return structuredClone(store);
        if (typeof keys === 'string') return { [keys]: structuredClone(store[keys]) };
        return Object.fromEntries(keys.map(key => [key, structuredClone(store[key])]));
      },
      set: async values => Object.assign(store, structuredClone(values)),
      remove: async keys => {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const key of list) delete store[key];
      }
    } },
    permissions: { contains: async request => { permissions.push(request); return allowed; } },
    runtime: {
      id, getURL: path => `chrome-extension://${id}/${path}`,
      openOptionsPage: async () => { openOptionsCalls++; },
      onInstalled: { addListener() {} },
      onMessage: { addListener(callback) { listener = callback; } }
    }
  };
  t.after(() => { globalThis.chrome = previousChrome; globalThis.fetch = previousFetch; });
  await import(new URL(`../background.js?scenario=${++scenario}`, import.meta.url));
  function send(request, sender = { id, url: `chrome-extension://${id}/popup.html` }) {
    return new Promise(resolve => {
      let answered = false;
      const asyncResponse = listener(request, sender, response => { answered = true; resolve(response); });
      if (!asyncResponse && !answered) resolve(undefined);
    });
  }
  return { store, send, permissions, id, get openOptionsCalls() { return openOptionsCalls; } };
}

const aiConfig = { apiBaseUrl: 'https://proxy.example/v1', apiKey: 'private-test-key', model: 'example-model', timeoutMs: 1000 };
const payload = { question: 'Choose one', options: ['A. First', 'B. Second'], questionType: 'multiple_choice' };

test('upgrade keeps settings but does not reuse a Gemini key as an OpenAI key', async t => {
  const h = await harness(t, { settings: { enabled: true, mode: 'assist' }, geminiApiKey: 'old-gemini-key' });
  const response = await h.send({ action: 'GET_STATE' });
  assert.equal(response.success, true);
  assert.deepEqual(response.data.settings, { enabled: true, autoFill: true, useBank: true, bankOnly: false, autoSubmitForm: false, autoSubmitQuiz: false });
  assert.equal(response.data.aiConfig.apiKey, '');
});

test('content scripts cannot retrieve or replace API credentials', async t => {
  const h = await harness(t, { aiConfig });
  const sender = { id: h.id, url: 'https://www.coursera.org/learn/test', tab: { id: 1 } };
  for (const action of ['GET_STATE', 'SAVE_AI_CONFIG', 'TEST_CONNECTION']) {
    const response = await h.send({ action, config: { ...aiConfig, apiKey: 'replacement' } }, sender);
    assert.equal(response.success, false);
    assert.equal(response.code, 'FORBIDDEN');
    assert.equal(JSON.stringify(response).includes(aiConfig.apiKey), false);
  }
  assert.equal(h.store.aiConfig.apiKey, aiConfig.apiKey);
});

test('saving a custom API requires permission and does not overwrite key on refusal', async t => {
  const h = await harness(t, { aiConfig }, false);
  const response = await h.send({ action: 'SAVE_AI_CONFIG', config: { ...aiConfig, apiBaseUrl: 'http://localhost:1234/v1', apiKey: 'replacement' } });
  assert.equal(response.code, 'PERMISSION_REQUIRED');
  assert.equal(h.store.aiConfig.apiKey, aiConfig.apiKey);
  assert.deepEqual(h.permissions[0], { origins: ['http://localhost/*'] });
});

test('disabled extension refuses analysis before fetching', async t => {
  const h = await harness(t, { aiConfig, settings: { enabled: false, autoFill: true } });
  globalThis.fetch = async () => { throw new Error('Must not fetch while disabled'); };
  const response = await h.send({ action: 'ANALYZE_QUESTION', payload });
  assert.equal(response.code, 'DISABLED');
});

test('supported page gets validated answers through a single background request', async t => {
  const h = await harness(t, { aiConfig });
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: ['B'], confidence: 0 }) } }] }));
  };
  const response = await h.send({ action: 'ANALYZE_QUESTION', payload }, { id: h.id, url: 'https://www.coursera.org/learn/test', tab: { id: 1 } });
  assert.equal(response.success, true);
  assert.deepEqual(response.data.answer, ['B']);
  assert.equal(response.data.confidence, 0);
  assert.equal(calls, 1);
});

test('Failed to fetch is returned once without popup-style automatic retry', async t => {
  const h = await harness(t, { aiConfig });
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new TypeError('Failed to fetch'); };
  const response = await h.send({ action: 'ANALYZE_QUESTION', payload });
  assert.equal(response.success, false);
  assert.equal(response.code, 'NETWORK_ERROR');
  assert.equal(calls, 1);
});

test('unrelated webpages cannot use background analysis', async t => {
  const h = await harness(t, { aiConfig });
  const response = await h.send({ action: 'ANALYZE_QUESTION', payload }, { id: h.id, url: 'https://example.com', tab: { id: 1 } });
  assert.equal(response.code, 'FORBIDDEN');
});

test('401 reports the endpoint, model and key tail without exposing the key', async t => {
  const h = await harness(t, { aiConfig });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key' } }), { status: 401 });
  const response = await h.send({ action: 'TEST_CONNECTION' });
  assert.equal(response.code, 'AUTH_ERROR');
  assert.match(response.error, /proxy\.example\/v1\/chat\/completions/);
  assert.match(response.error, /example-model/);
  assert.match(response.error, /kết thúc bằng "-key"/);
  assert.equal(response.error.includes(aiConfig.apiKey), false);
});

test('401 against the default OpenAI host hints that the key may belong to another provider', async t => {
  const openAiConfig = { ...aiConfig, apiBaseUrl: 'https://api.openai.com/v1' };
  const h = await harness(t, { aiConfig: openAiConfig });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key' } }), { status: 401 });
  const response = await h.send({ action: 'TEST_CONNECTION' });
  assert.equal(response.code, 'AUTH_ERROR');
  assert.match(response.error, /api\.openai\.com/);
  assert.match(response.error, /đổi API URL sang endpoint của nhà cung cấp/);
});

test('slow API request keeps the worker active and always releases its heartbeat', async t => {
  const h = await harness(t, { aiConfig });
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const timer = {};
  let heartbeat;
  let cleared = false;
  let platformCalls = 0;
  let finishFetch;
  globalThis.chrome.runtime.getPlatformInfo = async () => { platformCalls++; return { os: 'win' }; };
  globalThis.setInterval = (callback, ms) => { assert.equal(ms, 20000); heartbeat = callback; return timer; };
  globalThis.clearInterval = value => { assert.equal(value, timer); cleared = true; };
  t.after(() => { globalThis.setInterval = originalSetInterval; globalThis.clearInterval = originalClearInterval; });
  globalThis.fetch = () => new Promise(resolve => { finishFetch = resolve; });
  const pending = h.send({ action: 'ANALYZE_QUESTION', payload });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof heartbeat, 'function');
  heartbeat();
  assert.equal(platformCalls, 1);
  finishFetch(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: ['B'] }) } }] })));
  assert.equal((await pending).success, true);
  assert.equal(cleared, true);
});

test('second ANALYZE_QUESTION with shuffled options uses question bank without a second fetch', async t => {
  const h = await harness(t, { aiConfig });
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: ['B'], confidence: 0.95, explanation: 'Because Second.' }) } }] }));
  };
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/ml-course/quiz', tab: { id: 1 } };
  const first = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: { ...payload, course: { slug: 'ml-course', name: 'ML Course' } }
  }, courseraSender);
  assert.equal(first.success, true);
  assert.equal(first.data.fromBank, false);
  assert.deepEqual(first.data.answer, ['B']);
  assert.equal(calls, 1);

  // Unverified AI answer is not saved, so shuffled repeat still calls fetch.
  const unverifiedRepeat = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Choose one',
      options: ['A. Second', 'B. First'],
      questionType: 'multiple_choice',
      course: { slug: 'ml-course', name: 'ML Course' }
    }
  }, courseraSender);
  assert.equal(unverifiedRepeat.success, true);
  assert.equal(unverifiedRepeat.data.fromBank, false);
  assert.equal(calls, 2);

  // Incorrect feedback is never saved to the bank.
  const wrongFeedback = await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: 'Choose one',
      questionType: 'multiple_choice',
      options: ['First', 'Second'],
      selected: ['First'],
      verdict: 'incorrect',
      course: { slug: 'ml-course', name: 'ML Course' },
      bankable: true
    }
  }, courseraSender);
  assert.equal(wrongFeedback.success, true);
  assert.equal(wrongFeedback.data.recorded, false);

  // Verified correct feedback enables bank hit with shuffled options.
  const correctFeedback = await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: 'Choose one',
      questionType: 'multiple_choice',
      options: ['First', 'Second'],
      selected: ['Second'],
      verdict: 'correct',
      course: { slug: 'ml-course', name: 'ML Course' },
      bankable: true
    }
  }, courseraSender);
  assert.equal(correctFeedback.success, true);
  assert.equal(correctFeedback.data.recorded, true);
  assert.equal(correctFeedback.data.status, 'verified');

  const second = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Choose one',
      options: ['A. Second', 'B. First'],
      questionType: 'multiple_choice',
      course: { slug: 'ml-course', name: 'ML Course' }
    }
  }, courseraSender);
  assert.equal(second.success, true);
  assert.equal(second.data.fromBank, true);
  assert.deepEqual(second.data.answer, ['A']);
  assert.equal(calls, 2);
});

test('bankOnly miss returns BANK_MISS without calling fetch', async t => {
  const h = await harness(t, { aiConfig, settings: { enabled: true, autoFill: true, useBank: true, bankOnly: true } });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}'); };
  const response = await h.send({ action: 'ANALYZE_QUESTION', payload }, { id: h.id, url: 'https://www.coursera.org/learn/test', tab: { id: 1 } });
  assert.equal(response.success, false);
  assert.equal(response.code, 'BANK_MISS');
  assert.equal(calls, 0);
});

test('missing apiKey returns BANK_MISS on miss or unverified AI answer and succeeds from bank after verified feedback', async t => {
  const h = await harness(t, { aiConfig });
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: ['B'] }) } }] }));
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/test', tab: { id: 1 } };
  const verifiedQuestion = {
    question: 'Pick the verified option',
    options: ['A. Alpha', 'B. Beta'],
    questionType: 'multiple_choice',
    course: { slug: 'test', name: 'Test Course' }
  };
  await h.send({ action: 'ANALYZE_QUESTION', payload: verifiedQuestion }, courseraSender);

  h.store.aiConfig.apiKey = '';
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Must not fetch without key'); };

  // Unverified AI response was not saved, so lookup without key still misses.
  const unverifiedMiss = await h.send({ action: 'ANALYZE_QUESTION', payload: verifiedQuestion }, courseraSender);
  assert.equal(unverifiedMiss.success, false);
  assert.equal(unverifiedMiss.code, 'BANK_MISS');
  assert.equal(calls, 0);

  // Record verified correct feedback, then confirm bank hit works offline without apiKey.
  const fb = await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: verifiedQuestion.question,
      questionType: 'multiple_choice',
      options: ['Alpha', 'Beta'],
      selected: ['Beta'],
      verdict: 'correct',
      course: verifiedQuestion.course,
      bankable: true
    }
  }, courseraSender);
  assert.equal(fb.success, true);
  assert.equal(fb.data.recorded, true);

  const hit = await h.send({ action: 'ANALYZE_QUESTION', payload: verifiedQuestion }, courseraSender);
  assert.equal(hit.success, true);
  assert.equal(hit.data.fromBank, true);
  assert.deepEqual(hit.data.answer, ['B']);
  assert.equal(calls, 0);

  const miss = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: { question: 'Unseen question', options: ['A. Yes', 'B. No'], questionType: 'multiple_choice' }
  }, courseraSender);
  assert.equal(miss.success, false);
  assert.equal(miss.code, 'BANK_MISS');
  assert.equal(calls, 0);
});

test('RECORD_FEEDBACK allowed from Coursera tab, BANK_EXPORT forbidden from content tab, BANK_STATS allowed from bank.html tab, and export omits apiKey', async t => {
  const h = await harness(t, { aiConfig });
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/test/review', tab: { id: 1 } };
  const bankPageSender = { id: h.id, url: `chrome-extension://${h.id}/bank.html`, tab: { id: 2 } };

  const feedback = await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: 'Choose one',
      questionType: 'multiple_choice',
      options: ['First', 'Second'],
      selected: ['Second'],
      verdict: 'correct',
      course: { slug: 'test', name: 'Test Course' },
      bankable: true
    }
  }, courseraSender);
  assert.equal(feedback.success, true);
  assert.equal(feedback.data.recorded, true);
  assert.equal(feedback.data.status, 'verified');

  const forbiddenExport = await h.send({ action: 'BANK_EXPORT' }, courseraSender);
  assert.equal(forbiddenExport.success, false);
  assert.equal(forbiddenExport.code, 'FORBIDDEN');

  const statsRes = await h.send({ action: 'BANK_STATS' }, bankPageSender);
  assert.equal(statsRes.success, true);
  assert.equal(statsRes.data.total, 1);
  assert.equal(statsRes.data.verified, 1);

  const exported = await h.send({ action: 'BANK_EXPORT' }, bankPageSender);
  assert.equal(exported.success, true);
  assert.equal(exported.data.entries.length, 1);
  assert.equal(JSON.stringify(exported.data).includes(aiConfig.apiKey), false);
});

test('GET_BANK_SUMMARY and OPEN_BANK_MANAGER work from Coursera tab without exposing apiKey', async t => {
  const h = await harness(t, { aiConfig });
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/test/quiz', tab: { id: 1 } };
  await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: 'Choose one',
      questionType: 'multiple_choice',
      options: ['First', 'Second'],
      selected: ['Second'],
      verdict: 'correct',
      course: { slug: 'test', name: 'Test Course' },
      bankable: true
    }
  }, courseraSender);

  const summary = await h.send({ action: 'GET_BANK_SUMMARY' }, courseraSender);
  assert.equal(summary.success, true);
  assert.deepEqual(summary.data, {
    total: 1,
    verified: 1,
    courseCount: 1,
    courses: [{ slug: 'test', name: 'Test Course', code: '', total: 1, verified: 1 }]
  });
  assert.equal(JSON.stringify(summary).includes(aiConfig.apiKey), false);

  const openRes = await h.send({ action: 'OPEN_BANK_MANAGER' }, courseraSender);
  assert.equal(openRes.success, true);
  assert.equal(openRes.data.opened, true);
  assert.equal(h.openOptionsCalls, 1);
});

test('ANALYZE_QUESTION prioritizes bank match within bankCourseFilter and falls back to AI when missed', async t => {
  const h = await harness(t, { aiConfig });
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/academic-writing/quiz', tab: { id: 1 } };

  await h.send({ action: 'SET_COURSE_CODE', slug: 'academic-writing', code: 'ENW493c' }, courseraSender);
  await h.send({
    action: 'RECORD_FEEDBACK',
    payload: {
      prompt: 'Choose thesis feature',
      questionType: 'multiple_choice',
      options: ['Clear claim', 'Unrelated'],
      selected: ['Clear claim'],
      verdict: 'correct',
      course: { slug: 'academic-writing', name: 'Academic Writing' },
      bankable: true
    }
  }, courseraSender);

  let aiCalls = 0;
  globalThis.fetch = async () => {
    aiCalls++;
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ answer: ['A'] }) } }]
    }));
  };

  // Hit inside matching bankCourseFilter ('ENW493c') without calling AI.
  const bankHit = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Choose thesis feature',
      options: ['A. Clear claim', 'B. Unrelated'],
      questionType: 'multiple_choice',
      bankCourseFilter: 'ENW493c',
      course: { slug: 'academic-writing', name: 'Academic Writing' }
    }
  }, courseraSender);
  assert.equal(bankHit.success, true);
  assert.equal(bankHit.data.fromBank, true);
  assert.deepEqual(bankHit.data.answer, ['A']);
  assert.equal(aiCalls, 0);

  // Filtering by another course code falls back to the full bank before using AI quota.
  const crossCourseHit = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Choose thesis feature',
      options: ['A. Clear claim', 'B. Unrelated'],
      questionType: 'multiple_choice',
      bankCourseFilter: 'SWE201c',
      course: { slug: 'software-processes', name: 'Software Processes' }
    }
  }, courseraSender);
  assert.equal(crossCourseHit.success, true);
  assert.equal(crossCourseHit.data.fromBank, true);
  assert.deepEqual(crossCourseHit.data.answer, ['A']);
  assert.equal(aiCalls, 0);

  // Pass 1 (bankOnlyPass: true) returns BANK_MISS on unseen question without calling AI.
  const bankPassMiss = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Brand new unseen question',
      options: ['A. First', 'B. Second'],
      questionType: 'multiple_choice',
      bankCourseFilter: 'SWE201c',
      bankOnlyPass: true
    }
  }, courseraSender);
  assert.equal(bankPassMiss.success, false);
  assert.equal(bankPassMiss.code, 'BANK_MISS');
  assert.equal(aiCalls, 0);

  // Pass 2 (AI fallback) calls AI only when missed in both filtered and full bank.
  const aiFallback = await h.send({
    action: 'ANALYZE_QUESTION',
    payload: {
      question: 'Brand new unseen question',
      options: ['A. First', 'B. Second'],
      questionType: 'multiple_choice',
      bankCourseFilter: 'SWE201c'
    }
  }, courseraSender);
  assert.equal(aiFallback.success, true);
  assert.equal(aiFallback.data.fromBank, false);
  assert.equal(aiCalls, 1);
});

test('SET_COURSE_CODE, GET_COURSE_CODE and ANALYZE_ASSIGNMENT work from Coursera tab', async t => {
  const h = await harness(t, { aiConfig });
  const courseraSender = { id: h.id, url: 'https://www.coursera.org/learn/academic-writing/peer/123/submit', tab: { id: 1 } };

  const setRes = await h.send({ action: 'SET_COURSE_CODE', slug: 'academic-writing', code: 'ENW493c' }, courseraSender);
  assert.equal(setRes.success, true);
  assert.equal(setRes.data.code, 'ENW493c');

  const getRes = await h.send({ action: 'GET_COURSE_CODE', slug: 'academic-writing' }, courseraSender);
  assert.equal(getRes.success, true);
  assert.equal(getRes.data.code, 'ENW493c');

  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          fields: [{ id: 'field-0', value: 'Project Plan Title' }]
        })
      }
    }]
  }));

  const formRes = await h.send({
    action: 'ANALYZE_ASSIGNMENT',
    payload: {
      assignmentTitle: 'Project Scenario 1',
      fields: [{ id: 'field-0', kind: 'title', label: 'Project Title', prompt: 'Give your project a title' }]
    }
  }, courseraSender);
  assert.equal(formRes.success, true);
  assert.deepEqual(formRes.data.fields, [{ id: 'field-0', value: 'Project Plan Title' }]);
});
