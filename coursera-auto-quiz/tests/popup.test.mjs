import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { DEFAULT_AI_CONFIG } from '../services/openai.js';

const html = await readFile(new URL('../popup.html', import.meta.url), 'utf8');
let scenario = 0;
async function until(check) {
  for (let i = 0; i < 100; i++) { if (check()) return; await delay(2); }
  throw new Error('Popup did not reach the expected state');
}
async function harness(t, key = '') {
  const previous = { chrome: globalThis.chrome, document: globalThis.document, window: globalThis.window };
  const dom = new JSDOM(html, { url: 'https://extension.example/popup.html', runScripts: 'outside-only' });
  const { window } = dom;
  const record = [];
  const state = { settings: { enabled: true, autoFill: true }, aiConfig: { ...DEFAULT_AI_CONFIG, apiKey: key } };
  const progress = { running: false, total: 0, completed: 0, phase: 'idle', message: '', lastResult: null };
  let testResponse = { success: true, data: { model: 'gpt-4o-mini', message: 'OK' } };
  let polls = 0;
  const chrome = {
    permissions: { request: request => { record.push({ action: 'PERMISSION', request }); return Promise.resolve(true); } },
    runtime: {
      lastError: null,
      openOptionsPage: () => { record.push({ action: 'OPEN_OPTIONS_PAGE' }); },
      sendMessage(request, callback) {
        record.push(request);
        queueMicrotask(() => {
          let data;
          if (request.action === 'GET_STATE') data = state;
          if (request.action === 'SAVE_AI_CONFIG') { state.aiConfig = request.config; data = { aiConfig: state.aiConfig }; }
          if (request.action === 'SAVE_SETTINGS') { state.settings = request.settings; data = { settings: state.settings }; }
          if (request.action === 'TEST_CONNECTION') return callback(testResponse);
          callback({ success: true, data: structuredClone(data) });
        });
      }
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://www.coursera.org/learn/example/quiz' }],
      get: async () => ({ id: 1, url: 'https://www.coursera.org/learn/example/quiz' }),
      sendMessage: async (_tabId, message) => {
        record.push(message);
        if (message.action === 'SCAN_QUESTIONS') return { success: true, questions: [{ id: 'q1', prompt: 'Question <img src=x>', options: [{ label: 'A', text: 'One' }, { label: 'B', text: 'Two' }], questionType: 'multiple_choice' }] };
        if (message.action === 'GET_ANALYSIS_PROGRESS') polls++;
        if (message.action === 'START_ANALYSIS') Object.assign(progress, { running: true, total: 1, phase: 'running', message: 'Đang phân tích...' });
        if (message.action === 'STOP_ANALYSIS') Object.assign(progress, { running: false, phase: 'stopped', message: 'Đã dừng' });
        return { success: true, progress: structuredClone(progress) };
      }
    },
    scripting: { executeScript: async () => {} }
  };
  globalThis.chrome = chrome;
  globalThis.window = window;
  globalThis.document = window.document;
  t.after(() => {
    window.dispatchEvent(new window.Event('unload'));
    window.close();
    Object.assign(globalThis, previous);
  });
  await import(new URL(`../popup.js?scenario=${++scenario}`, import.meta.url));
  await until(() => polls > 0);
  record.length = 0;
  return { window, document: window.document, record, state, setTestResponse: response => { testResponse = response; } };
}

test('popup initializes bindings without removed question list, progress bar, or answer panel', async t => {
  const h = await harness(t);
  assert.equal(h.document.querySelector('#apiBaseUrl').value, DEFAULT_AI_CONFIG.apiBaseUrl);
  assert.equal(h.document.querySelector('#aiModel').value, DEFAULT_AI_CONFIG.model);
  assert.equal(h.document.querySelector('#saveAiConfig').disabled, false);
  assert.equal(h.document.querySelector('#questionsList'), null);
  assert.equal(h.document.querySelector('#progressBox'), null);
  assert.equal(h.document.querySelector('#resultContainer'), null);
  assert.equal(h.document.querySelector('#detectedCountBadge').textContent, '1 câu hỏi');
});

test('saving custom URL requests host permission during click before saving credentials', async t => {
  const h = await harness(t);
  h.document.querySelector('#apiBaseUrl').value = 'https://proxy.example/v1';
  h.document.querySelector('#openaiApiKey').value = 'test-openai-key';
  h.document.querySelector('#saveAiConfig').click();
  assert.equal(h.record[0].action, 'PERMISSION');
  assert.deepEqual(h.record[0].request, { origins: ['https://proxy.example/*'] });
  await until(() => h.document.querySelector('#apiStatus').classList.contains('success'));
  assert.equal(h.state.aiConfig.apiKey, 'test-openai-key');
  assert.equal(h.state.aiConfig.apiBaseUrl, 'https://proxy.example/v1');
});

test('test button shows classified API errors without a second request', async t => {
  const h = await harness(t, 'test-openai-key');
  h.setTestResponse({ success: false, error: 'API key không hợp lệ.', code: 'AUTH_ERROR' });
  h.document.querySelector('#testAiConnection').click();
  await until(() => h.document.querySelector('#apiStatus').classList.contains('error'));
  assert.match(h.document.querySelector('#apiStatus').textContent, /không hợp lệ/);
  assert.equal(h.record.filter(item => item.action === 'TEST_CONNECTION').length, 1);
});

test('popup can switch to the Responses API and saves that choice', async t => {
  const h = await harness(t, 'test-openai-key');
  const select = h.document.querySelector('#apiType');
  assert.equal(select.value, 'chat');
  select.value = 'responses';
  select.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  h.document.querySelector('#saveAiConfig').click();
  await until(() => h.document.querySelector('#apiStatus').classList.contains('success'));
  assert.equal(h.state.aiConfig.apiType, 'responses');
  assert.deepEqual(h.record[0].request, { origins: ['https://api.openai.com/*'] });
});

test('popup delegates batch to content worker and does not send individual AI requests', async t => {
  const h = await harness(t, 'test-openai-key');
  h.document.querySelector('#btnSolveAll').click();
  await until(() => h.document.querySelector('#btnStop').classList.contains('hidden') === false);
  assert.equal(h.record.filter(item => item.action === 'START_ANALYSIS' && item.scope === 'all').length, 1);
  assert.equal(h.record.filter(item => item.action === 'ANALYZE_QUESTION').length, 0);
  assert.equal(h.document.querySelector('#btnSolveAll').disabled, true);
});

test('popup allows START_ANALYSIS without API key when question bank is enabled', async t => {
  const h = await harness(t, '');
  h.document.querySelector('#btnSolveAll').click();
  await until(() => h.record.some(item => item.action === 'START_ANALYSIS' && item.scope === 'all'));
  assert.equal(h.record.filter(item => item.action === 'START_ANALYSIS').length, 1);
});

test('toggling useBankSwitch sends SAVE_SETTINGS with useBank false and openBankManager calls openOptionsPage', async t => {
  const h = await harness(t, '');
  const useBankSwitch = h.document.querySelector('#useBankSwitch');
  assert.equal(useBankSwitch.checked, true);
  useBankSwitch.checked = false;
  useBankSwitch.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await until(() => h.record.some(item => item.action === 'SAVE_SETTINGS'));
  const saved = h.record.find(item => item.action === 'SAVE_SETTINGS');
  assert.equal(saved.settings.useBank, false);
  assert.equal(saved.settings.bankOnly, false);

  h.document.querySelector('#openBankManager').click();
  assert.equal(h.record.filter(item => item.action === 'OPEN_OPTIONS_PAGE').length, 1);
});
