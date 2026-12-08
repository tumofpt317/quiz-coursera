import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const source = await readFile(new URL('../content.js', import.meta.url), 'utf8');
const radio = (id, name = id) => `<fieldset id="${id}"><legend>Choose the answer for ${id}</legend><label><input type="radio" ${name ? `name="${name}"` : ''} value="a">First option</label><label><input type="radio" ${name ? `name="${name}"` : ''} value="b">Second option</label></fieldset>`;
const checkbox = id => `<fieldset id="${id}"><legend>Choose all answers for ${id}</legend><label><input type="checkbox" value="a">First option</label><label><input type="checkbox" value="b">Second option</label></fieldset>`;

async function harness(t, html, initialSettings = { enabled: true, autoFill: true }, beforeRun = null) {
  const dom = new JSDOM(`<html><body><form id="quiz">${html}<button id="submitQuiz" type="submit">Submit</button></form></body></html>`, { url: 'https://www.coursera.org/learn/test/quiz', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  const listeners = [];
  const storageListeners = [];
  const store = { settings: { ...initialSettings } };
  let analyze = async () => ({ success: true, data: { answer: ['B'], confidence: 0.8, explanation: 'Test answer.' } });
  let bankSummary = { total: 0, verified: 0, courseCount: 0, courses: [] };
  let apiCalls = 0;
  const requests = [];
  let submits = 0;
  window.console.log = () => {};
  window.Element.prototype.scrollIntoView = function () {};
  window.document.querySelector('form').addEventListener('submit', event => { event.preventDefault(); submits++; });
  window.chrome = {
    storage: {
      local: {
        get(keys, callback) {
          const result = Object.fromEntries(keys.map(key => [key, structuredClone(store[key])]));
          if (callback) queueMicrotask(() => callback(result));
          else return Promise.resolve(result);
        },
        set(values, callback) {
          const changes = {};
          for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: store[key], newValue: value }; store[key] = value; }
          queueMicrotask(() => { storageListeners.forEach(listener => listener(changes, 'local')); callback?.(); });
          return Promise.resolve();
        }
      },
      onChanged: { addListener: listener => storageListeners.push(listener) }
    },
    runtime: {
      lastError: null,
      onMessage: { addListener: listener => listeners.push(listener) },
      sendMessage(request, callback) {
        requests.push(structuredClone(request));
        if (request?.action === 'RECORD_FEEDBACK') {
          Promise.resolve().then(() => ({ success: true, data: { recorded: true } })).then(callback);
          return;
        }
        if (request?.action === 'GET_BANK_SUMMARY') {
          Promise.resolve().then(() => ({ success: true, data: structuredClone(bankSummary) })).then(callback);
          return;
        }
        if (request?.action === 'OPEN_BANK_MANAGER') {
          Promise.resolve().then(() => ({ success: true, data: { opened: true } })).then(callback);
          return;
        }
        if (request?.action === 'GET_COURSE_CODE') {
          Promise.resolve().then(() => ({ success: true, data: { slug: request.slug, code: '' } })).then(callback);
          return;
        }
        if (request?.action === 'SET_COURSE_CODE') {
          Promise.resolve().then(() => ({ success: true, data: { slug: request.slug, code: request.code, updatedCount: 0 } })).then(callback);
          return;
        }
        if (request?.action === 'ANALYZE_ASSIGNMENT') {
          Promise.resolve().then(() => analyze(request)).then(callback);
          return;
        }
        if (request?.action === 'ANALYZE_QUESTION') apiCalls++;
        Promise.resolve().then(() => analyze(request)).then(callback);
      }
    }
  };
  if (typeof beforeRun === 'function') beforeRun(window);
  window.eval(source);
  await delay(0);
  async function send(message) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`No response for ${message.action}`)), 1500);
      let handled = false;
      for (const listener of listeners) {
        const asyncResponse = listener(message, {}, response => { handled = true; clearTimeout(timeout); resolve(JSON.parse(JSON.stringify(response))); });
        if (handled || asyncResponse) return;
      }
      clearTimeout(timeout);
      reject(new Error(`Unhandled message: ${message.action}`));
    });
  }
  async function scan() { return (await send({ action: 'SCAN_QUESTIONS' })).questions; }
  async function apply(question, answers, mode = 'fill') {
    return send({ action: 'APPLY_ANSWER', questionId: question.id, fingerprint: question.fingerprint, answers, mode });
  }
  async function finished() {
    for (let i = 0; i < 400; i++) {
      const progress = (await send({ action: 'GET_ANALYSIS_PROGRESS' })).progress;
      if (!progress.running) return progress;
      await delay(10);
    }
    throw new Error('Batch did not finish');
  }
  return {
    window, document: window.document, send, scan, apply, finished, listeners,
    setAnalyze: callback => { analyze = callback; },
    setBankSummary: summary => { bankSummary = summary; },
    setSettings: async settings => { await window.chrome.storage.local.set({ settings }); await delay(0); },
    get apiCalls() { return apiCalls; }, get requests() { return requests; }, get submits() { return submits; }
  };
}

function checked(h, id) { return Array.from(h.document.querySelectorAll(`#${id} input`)).map(input => input.checked); }

test('scans all separate unnamed radio and checkbox groups exactly once', async t => {
  const h = await harness(t, radio('r1', '') + radio('r2', '') + checkbox('c1') + checkbox('c2'));
  const questions = await h.scan();
  assert.equal(questions.length, 4);
  assert.equal(new Set(questions.map(question => question.id)).size, 4);
  assert.deepEqual(questions.map(question => question.questionType), ['multiple_choice', 'multiple_choice', 'multiple_select', 'multiple_select']);
  assert.deepEqual((await h.scan()).map(question => question.id), questions.map(question => question.id));
});

test('nested question wrappers and ARIA native wrappers do not duplicate questions/options', async t => {
  const h = await harness(t, `<div data-testid="question-item">${radio('nested')}</div><fieldset id="ariaNative"><legend>Choose wrapped input</legend><div role="radio"><label><input type="radio" name="wrapped">First</label></div><div role="radio"><label><input type="radio" name="wrapped">Second</label></div></fieldset>`);
  const questions = await h.scan();
  assert.equal(questions.length, 2);
  assert.deepEqual(questions.map(question => question.options.length), [2, 2]);
});

test('selects radio via click/change and never submits the form', async t => {
  const h = await harness(t, radio('r1'));
  h.document.querySelector('#r1 input[value=a]').checked = true;
  let changes = 0;
  h.document.querySelector('#r1 input[value=b]').addEventListener('change', () => changes++);
  const response = await h.apply((await h.scan())[0], ['B']);
  assert.equal(response.success, true);
  assert.deepEqual(checked(h, 'r1'), [false, true]);
  assert.equal(changes, 1);
  assert.equal(h.submits, 0);
});

test('unnamed radio controls can replace a previously selected answer', async t => {
  const h = await harness(t, radio('r1', ''));
  h.document.querySelector('#r1 input[value=a]').checked = true;
  const response = await h.apply((await h.scan())[0], ['B']);
  assert.equal(response.success, true);
  assert.deepEqual(checked(h, 'r1'), [false, true]);
});

test('checkbox filling both selects target choices and clears non-target choices', async t => {
  const h = await harness(t, checkbox('c1'));
  h.document.querySelector('#c1 input[value=a]').checked = true;
  const response = await h.apply((await h.scan())[0], ['B']);
  assert.equal(response.success, true);
  assert.deepEqual(checked(h, 'c1'), [false, true]);
  assert.equal(h.submits, 0);
});

test('highlight-only never selects controls and keeps highlights for other questions', async t => {
  const h = await harness(t, radio('r1') + radio('r2'));
  const questions = await h.scan();
  assert.equal((await h.apply(questions[0], ['A'], 'highlight')).success, true);
  assert.equal((await h.apply(questions[1], ['B'], 'highlight')).success, true);
  assert.deepEqual(checked(h, 'r1'), [false, false]);
  assert.deepEqual(checked(h, 'r2'), [false, false]);
  assert.equal(h.document.querySelectorAll('.ai-auto-badge').length, 2);
  await h.apply(questions[0], ['B'], 'highlight');
  assert.equal(h.document.querySelectorAll('#r1 .ai-auto-badge').length, 1);
  assert.equal(h.document.querySelector('#r1 input[value=a]').closest('label').hasAttribute('data-cqsa-highlight'), false);
});

test('changed question text or option case rejects stale responses before clicking', async t => {
  const h = await harness(t, radio('r1'));
  const oldQuestion = (await h.scan())[0];
  h.document.querySelector('#r1 label').lastChild.textContent = 'first option';
  const response = await h.apply(oldQuestion, ['B']);
  assert.equal(response.success, false);
  assert.deepEqual(checked(h, 'r1'), [false, false]);
});

test('invalid/conflicting answer labels do not partially fill controls', async t => {
  const h = await harness(t, radio('r1'));
  const question = (await h.scan())[0];
  for (const answers of [['A', 'Z'], ['A', 'B'], ['1']]) {
    const response = await h.apply(question, answers);
    assert.equal(response.success, false);
    assert.deepEqual(checked(h, 'r1'), [false, false]);
  }
});

test('disabled and read-only controls are never clicked or reported filled', async t => {
  const h = await harness(t, radio('disabled') + radio('readonly'));
  h.document.querySelector('#disabled input[value=b]').disabled = true;
  h.document.querySelector('#readonly input[value=b]').readOnly = true;
  let clicks = 0;
  h.document.querySelectorAll('input[value=b]').forEach(input => input.addEventListener('click', () => clicks++));
  for (const question of await h.scan()) assert.equal((await h.apply(question, ['B'])).success, false);
  assert.equal(clicks, 0);
});

test('ARIA radio controls use real click handlers and verify aria-checked', async t => {
  const h = await harness(t, '<div role="radiogroup" aria-label="Choose a role answer"><button type="button" role="radio" aria-checked="true">First</button><button type="button" role="radio" aria-checked="false">Second</button></div>');
  const controls = [...h.document.querySelectorAll('[role=radio]')];
  controls.forEach(control => control.addEventListener('click', () => controls.forEach(other => other.setAttribute('aria-checked', String(other === control)))));
  assert.equal((await h.apply((await h.scan())[0], ['B'])).success, true);
  assert.deepEqual(controls.map(control => control.getAttribute('aria-checked')), ['false', 'true']);
  assert.equal(h.submits, 0);
});

test('STOP while API is pending discards the returned answer', async t => {
  const h = await harness(t, radio('r1'));
  let release;
  h.setAnalyze(() => new Promise(resolve => { release = resolve; }));
  await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  while (!release) await delay(1);
  await h.send({ action: 'STOP_ANALYSIS' });
  release({ success: true, data: { answer: ['B'] } });
  const progress = await h.finished();
  assert.equal(progress.phase, 'stopped');
  assert.equal(progress.successCount, 0);
  assert.deepEqual(checked(h, 'r1'), [false, false]);
});

test('turning extension off while API is pending prevents filling', async t => {
  const h = await harness(t, radio('r1'));
  let release;
  h.setAnalyze(() => new Promise(resolve => { release = resolve; }));
  await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  while (!release) await delay(1);
  await h.setSettings({ enabled: false, autoFill: true });
  release({ success: true, data: { answer: ['B'] } });
  const progress = await h.finished();
  assert.equal(progress.phase, 'stopped');
  assert.deepEqual(checked(h, 'r1'), [false, false]);
});

test('batch runs without an open popup, rejects duplicate start and reports progress', async t => {
  const h = await harness(t, radio('r1') + checkbox('c1'));
  const started = await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  assert.equal(started.success, true);
  await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  const progress = await h.finished();
  assert.equal(progress.successCount, 2);
  assert.equal(progress.completed, 2);
  assert.equal(h.apiCalls, 2);
  assert.deepEqual(checked(h, 'r1'), [false, true]);
  assert.deepEqual(checked(h, 'c1'), [false, true]);
  assert.equal(progress.lastResult.mode, 'fill');
});

test('configuration and quota failures stop a batch instead of sending every remaining question', async t => {
  const h = await harness(t, radio('r1') + radio('r2'));
  h.setAnalyze(async () => ({ success: false, error: 'Quota exceeded', code: 'RATE_LIMITED' }));
  await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  const progress = await h.finished();
  assert.equal(progress.phase, 'error');
  assert.equal(h.apiCalls, 1);
});

test('DOM changed during asynchronous settings lookup is revalidated before filling', async t => {
  const h = await harness(t, radio('r1'));
  const question = (await h.scan())[0];
  const originalGet = h.window.chrome.storage.local.get;
  h.window.chrome.storage.local.get = (keys, callback) => originalGet(keys, values => {
    h.document.querySelector('#r1 legend').textContent = 'A different question arrived';
    callback(values);
  });
  const response = await h.apply(question, ['B']);
  assert.equal(response.success, false);
  assert.deepEqual(checked(h, 'r1'), [false, false]);
});

test('React-style replacement after click is checked against live inputs', async t => {
  const h = await harness(t, radio('r1'));
  const question = (await h.scan())[0];
  h.document.querySelector('#r1 input[value=b]').addEventListener('click', () => {
    h.document.querySelector('#r1').outerHTML = radio('r1');
  });
  const response = await h.apply(question, ['B']);
  assert.equal(response.success, false);
  assert.deepEqual(checked(h, 'r1'), [false, false]);
});

test('reinjection is idempotent', async t => {
  const h = await harness(t, radio('r1'));
  h.window.eval(source);
  assert.equal(h.listeners.length, 1);
  assert.equal(h.document.querySelectorAll('#coursera-ai-assistant-widget').length, 1);
});

test('analyze payload includes course slug and bankable flag', async t => {
  const h = await harness(t, radio('r1'));
  await h.send({ action: 'START_ANALYSIS', scope: 'all' });
  await h.finished();
  const analyzeReqs = h.requests.filter(r => r.action === 'ANALYZE_QUESTION');
  assert.equal(analyzeReqs.length, 1);
  assert.equal(analyzeReqs[0].payload.course.slug, 'test');
  assert.equal(analyzeReqs[0].payload.bankable, true);
});

test('graded feedback DOM sends deduplicated RECORD_FEEDBACK for correct and points markers', async t => {
  const hCorrect = await harness(t, `<fieldset id="fb1"><legend>Choose the answer</legend><label><input type="radio" name="fb1" value="a">First option</label><label><input type="radio" name="fb1" value="b" checked>Second option</label><div>Correct</div></fieldset>`);
  const fbReqs1 = () => hCorrect.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(fbReqs1().length, 1);
  assert.equal(fbReqs1()[0].payload.verdict, 'correct');
  assert.deepEqual(fbReqs1()[0].payload.selected, ['Second option']);
  assert.equal(fbReqs1()[0].payload.course.slug, 'test');

  // Trigger a DOM mutation so scheduleRescan runs reportGradedFeedback again; must stay deduplicated.
  const note = hCorrect.document.createElement('div');
  note.textContent = 'Rescan trigger';
  hCorrect.document.body.appendChild(note);
  await delay(960);
  assert.equal(fbReqs1().length, 1);

  const hZeroPoints = await harness(t, `<fieldset id="fb2"><legend>Graded question</legend><label><input type="radio" name="fb2" value="a" checked>First option</label><label><input type="radio" name="fb2" value="b">Second option</label><div>0 / 1 point</div></fieldset>`);
  const fbReqs2 = hZeroPoints.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(fbReqs2.length, 1);
  assert.equal(fbReqs2[0].payload.verdict, 'incorrect');
  assert.deepEqual(fbReqs2[0].payload.selected, ['First option']);

  const hFullPoints = await harness(t, `<fieldset id="fb3"><legend>Graded question 2</legend><label><input type="radio" name="fb3" value="a">First option</label><label><input type="radio" name="fb3" value="b" checked>Second option</label><div>1 / 1 point</div></fieldset>`);
  const fbReqs3 = hFullPoints.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(fbReqs3.length, 1);
  assert.equal(fbReqs3[0].payload.verdict, 'correct');
  assert.deepEqual(fbReqs3[0].payload.selected, ['Second option']);

  // Coursera /view-feedback renders "1 / 1 point" and "Nice work" outside [role="radiogroup"] in .rc-FormPartsQuestion.
  const hViewFeedbackCorrect = await harness(t, `
    <div class="rc-FormPartsQuestion">
      <div><h3>1. Low coupling aids in...</h3><div>1 / 1 point</div></div>
      <div role="radiogroup">
        <label><input type="radio" name="vf1" value="a">First option</label>
        <label><input type="radio" name="vf1" value="b" checked>Second option</label>
      </div>
      <div><span>✓</span><span>Nice work</span></div>
    </div>
    <div class="rc-FormPartsQuestion">
      <div><h3>2. Pending question without feedback</h3></div>
      <div role="radiogroup">
        <label><input type="radio" name="vf2" value="a" checked>First option</label>
        <label><input type="radio" name="vf2" value="b">Second option</label>
      </div>
    </div>
  `);
  const fbReqs4 = hViewFeedbackCorrect.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(fbReqs4.length, 1);
  assert.equal(fbReqs4[0].payload.verdict, 'correct');
  assert.deepEqual(fbReqs4[0].payload.selected, ['Second option']);
  assert.equal(fbReqs4[0].payload.prompt.includes('Low coupling'), true);

  const hViewFeedbackIncorrect = await harness(t, `
    <div class="rc-FormPartsQuestion">
      <div><h3>1. Wrong choice question</h3><div>0 / 1 point</div></div>
      <div role="radiogroup">
        <label><input type="radio" name="vf3" value="a" checked>First option</label>
        <label><input type="radio" name="vf3" value="b">Second option</label>
      </div>
      <div><span>Not quite</span></div>
    </div>
  `);
  const fbReqs5 = hViewFeedbackIncorrect.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(fbReqs5.length, 1);
  assert.equal(fbReqs5[0].payload.verdict, 'incorrect');
  assert.deepEqual(fbReqs5[0].payload.selected, ['First option']);
});

test('questions with no feedback markers or option text literally "Correct" do not emit RECORD_FEEDBACK', async t => {
  const hNoMarkers = await harness(t, `<fieldset id="q1"><legend>Unmarked question</legend><label><input type="radio" name="q1" value="a" checked>First option</label><label><input type="radio" name="q1" value="b">Second option</label></fieldset>`);
  assert.equal(hNoMarkers.requests.filter(r => r.action === 'RECORD_FEEDBACK').length, 0);

  const hLiteralOption = await harness(t, `<fieldset id="q2"><legend>Literal text question</legend><label><input type="radio" name="q2" value="a" checked>Correct</label><label><input type="radio" name="q2" value="b">Incorrect</label></fieldset>`);
  assert.equal(hLiteralOption.requests.filter(r => r.action === 'RECORD_FEEDBACK').length, 0);
});

test('bottom-right widget provides quick controls without interfering with quiz scan and syncs settings', async t => {
  const h = await harness(t, radio('r1'));
  const widget = h.document.querySelector('#coursera-ai-assistant-widget');
  assert.ok(widget);
  const courseCodeInput = h.document.querySelector('#ai-widget-course-code');
  const saveCodeBtn = h.document.querySelector('#ai-widget-save-code');
  const quizCourseSelect = h.document.querySelector('#ai-widget-quiz-course');
  const bankSection = h.document.querySelector('#ai-widget-bank-section');
  const settingsBtn = h.document.querySelector('#ai-widget-btn-settings');
  const fillFormBtn = h.document.querySelector('#ai-widget-btn-fill-form');
  const autoGradeBtn = h.document.querySelector('#ai-widget-btn-auto-grade');
  const autoSubmitCb = h.document.querySelector('#ai-widget-auto-submit');
  const bankSummary = h.document.querySelector('#ai-widget-bank-summary');
  const openBankBtn = h.document.querySelector('#ai-widget-btn-bank');
  const rescanBtn = h.document.querySelector('#ai-widget-btn-rescan');
  const harvestBtn = h.document.querySelector('#ai-widget-btn-harvest-course');
  const autoSubmitQuizCb = h.document.querySelector('#ai-widget-auto-submit-quiz');
  const solveBtn = h.document.querySelector('#ai-widget-btn-solve-all');
  const toggleBtn = h.document.querySelector('#ai-widget-toggle');
  assert.ok(courseCodeInput && saveCodeBtn && quizCourseSelect && bankSection && settingsBtn && fillFormBtn && autoGradeBtn && autoSubmitCb && bankSummary && openBankBtn && rescanBtn && harvestBtn && autoSubmitQuizCb && solveBtn && toggleBtn);
  assert.equal(h.document.querySelector('#ai-widget-use-bank'), null);
  assert.equal(h.document.querySelector('#ai-widget-bank-only'), null);
  assert.equal(h.document.querySelector('#ai-widget-autofill'), null);
  assert.equal(bankSection.contains(courseCodeInput), true);
  assert.equal(bankSection.style.display, 'none');
  settingsBtn.click();
  assert.equal(bankSection.style.display, 'flex');
  settingsBtn.click();
  assert.equal(bankSection.style.display, 'none');
  settingsBtn.click();
  assert.equal(bankSummary.textContent, 'Chưa có câu nào');

  assert.equal((await h.scan()).length, 1);

  courseCodeInput.value = 'ENW493c';
  saveCodeBtn.click();
  await delay(10);
  const setReq = h.requests.find(r => r.action === 'SET_COURSE_CODE');
  assert.ok(setReq);
  assert.equal(setReq.slug, 'test');
  assert.equal(setReq.code, 'ENW493c');

  autoSubmitQuizCb.checked = true;
  autoSubmitQuizCb.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await delay(10);
  const stored = await new Promise(resolve => h.window.chrome.storage.local.get(['settings'], resolve));
  assert.equal(stored.settings.autoSubmitQuiz, true);

  openBankBtn.click();
  await delay(5);
  assert.equal(h.requests.filter(r => r.action === 'OPEN_BANK_MANAGER').length, 1);

  h.setBankSummary({
    total: 5,
    verified: 5,
    courseCount: 2,
    courses: [
      { slug: 'test', name: 'Test Course', code: 'SWE201c', total: 2, verified: 2 },
      { slug: 'academic-writing', name: 'Academic Writing', code: 'ENW493c', total: 3, verified: 3 }
    ]
  });
  rescanBtn.click();
  await delay(10);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, '1 câu hỏi');
  assert.deepEqual(Array.from(quizCourseSelect.options).map(o => o.value), ['', 'SWE201c', 'ENW493c']);

  quizCourseSelect.value = 'ENW493c';
  quizCourseSelect.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  solveBtn.click();
  await h.finished();
  const analyzeReq = h.requests.find(r => r.action === 'ANALYZE_QUESTION');
  assert.ok(analyzeReq);
  assert.equal(analyzeReq.payload.bankCourseFilter, 'ENW493c');

  toggleBtn.click();
  assert.equal(h.document.querySelector('#ai-widget-body').style.display, 'none');
  toggleBtn.click();
  assert.equal(h.document.querySelector('#ai-widget-body').style.display, 'flex');
});

test('quiz autoSubmitQuiz ticks nested Coursera Honor Code checkbox, waits for Submit to enable, and submits after answering all questions', async t => {
  const quizHtml = `
    ${radio('q1')}
    ${radio('q2')}
    <div id="honor-section">
      <strong>Coursera Honor Code</strong>
      <div><span><input id="honor-cb" type="checkbox"></span><span>I, Test User, understand and agree.</span></div>
      <button id="quiz-submit-btn" type="button" disabled>Submit</button>
    </div>
  `;
  const h = await harness(t, quizHtml);
  h.document.querySelector('#submitQuiz').disabled = true;

  const honorCb = h.document.querySelector('#honor-cb');
  const submitBtn = h.document.querySelector('#quiz-submit-btn');
  let submitClicks = 0;
  honorCb.addEventListener('change', () => {
    setTimeout(() => { submitBtn.disabled = !honorCb.checked; }, 50);
  });
  submitBtn.addEventListener('click', () => { submitClicks++; });

  const autoSubmitQuizCb = h.document.querySelector('#ai-widget-auto-submit-quiz');
  autoSubmitQuizCb.checked = true;
  autoSubmitQuizCb.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await delay(10);

  h.document.querySelector('#ai-widget-btn-solve-all').click();
  const progress = await h.finished();

  assert.equal(progress.submitted, true);
  assert.deepEqual(checked(h, 'q1'), [false, true]);
  assert.deepEqual(checked(h, 'q2'), [false, true]);
  assert.equal(honorCb.checked, true);
  assert.equal(submitClicks, 1);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Xong 2/2 · Đã nộp');
});

test('quiz runs bank-only pass across all questions before spending AI quota on misses', async t => {
  const h = await harness(t, `${radio('q1')}${radio('q2')}${radio('q3')}`);
  h.setAnalyze(async (request) => {
    const qText = request.payload.question;
    if (request.payload.bankOnlyPass) {
      if (qText.includes('q2')) {
        return { success: false, code: 'BANK_MISS', error: 'Chưa có trong ngân hàng.' };
      }
      return { success: true, data: { answer: ['B'], fromBank: true, confidence: 1, explanation: 'From bank' } };
    }
    return { success: true, data: { answer: ['A'], fromBank: false, confidence: 0.9, explanation: 'From AI' } };
  });

  h.document.querySelector('#ai-widget-btn-solve-all').click();
  await h.finished();

  const analyzeReqs = h.requests.filter(r => r.action === 'ANALYZE_QUESTION');
  assert.equal(analyzeReqs.length, 4);
  assert.equal(analyzeReqs[0].payload.bankOnlyPass, true);
  assert.equal(analyzeReqs[1].payload.bankOnlyPass, true);
  assert.equal(analyzeReqs[2].payload.bankOnlyPass, true);
  assert.equal(analyzeReqs[3].payload.bankOnlyPass, undefined);
  assert.match(analyzeReqs[3].payload.question, /q2/);
  assert.deepEqual(checked(h, 'q1'), [false, true]);
  assert.deepEqual(checked(h, 'q2'), [true, false]);
  assert.deepEqual(checked(h, 'q3'), [false, true]);
});

test('assignment form auto-fill populates title and contenteditable fields with random long words and auto-submits when enabled', async t => {
  const formHtml = `
    <div id="peer-assignment">
      <h1>Project Scenario 1</h1>
      <div class="field-group">
        <label for="project-title">Project Title</label>
        <input id="project-title" type="text" placeholder="Give your project a descriptive title">
      </div>
      <div class="field-group">
        <p>What software development methodology would you suggest for this situation and why?</p>
        <ul><li>Step 1: Identify characteristics</li><li>Step 2: Select a model</li></ul>
        <div id="rich-editor" contenteditable="true" role="textbox"></div>
        <p>Your answer needs to be a little bit longer. Write a few sentences.</p>
      </div>
      <label><input id="honor-agree" type="checkbox"> I understand that submitting work that isn't my own may fail.</label>
      <button id="peer-submit-btn" type="button">Submit</button>
    </div>
  `;
  const h = await harness(t, formHtml);
  let peerSubmits = 0;
  h.document.querySelector('#peer-submit-btn').addEventListener('click', () => { peerSubmits++; });

  const autoSubmitCb = h.document.querySelector('#ai-widget-auto-submit');
  autoSubmitCb.checked = true;
  autoSubmitCb.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await delay(10);

  h.document.querySelector('#ai-widget-btn-fill-form').click();
  await delay(1000);

  assert.equal(h.requests.filter(r => r.action === 'ANALYZE_ASSIGNMENT').length, 0);
  assert.match(h.document.querySelector('#project-title').value, /^[a-z]{8,} [a-z]{8,}$/);
  assert.match(h.document.querySelector('#rich-editor').textContent, /^[a-z]{8,} [a-z]{8,} [a-z]{8,}$/);
  assert.equal(h.document.querySelector('#honor-agree').checked, true);
  assert.equal(peerSubmits, 1);
});

test('deeply nested Draft.js assignment form shows form field count in widget and fills random long words without AI call', async t => {
  const nestedHtml = `
    <div id="peer-deep">
      <h1>Project Scenario 1</h1>
      <div class="title-block">
        <p><strong>Project Title</strong></p>
        <input id="deep-title" type="text" placeholder="Give your project a descriptive title">
      </div>
      <div class="question-block">
        <p>What software development methodology would you suggest for this situation and why?</p>
        <ul><li>Step 1: Analyze scenario characteristics</li><li>Step 2: Justify your choice</li></ul>
        <div class="w1"><div class="w2"><div class="w3"><div class="w4"><div class="w5"><div class="w6"><div class="w7"><div class="w8">
          <div class="public-DraftEditorPlaceholder-root"><div class="public-DraftEditorPlaceholder-inner">Enter text here</div></div>
          <div id="deep-draft" class="public-DraftEditor-content" contenteditable="true" role="textbox"></div>
        </div></div></div></div></div></div></div></div>
        <p>Your answer needs to be a little bit longer. Write a few sentences to complete your assignment.</p>
      </div>
    </div>
  `;
  const h = await harness(t, nestedHtml);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, '2 ô form');

  h.document.querySelector('#ai-widget-btn-fill-form').click();
  await delay(30);

  assert.equal(h.requests.filter(r => r.action === 'ANALYZE_ASSIGNMENT').length, 0);
  assert.match(h.document.querySelector('#deep-title').value, /^[a-z]{8,} [a-z]{8,}$/);
  assert.match(h.document.querySelector('#deep-draft').textContent, /^[a-z]{8,} [a-z]{8,} [a-z]{8,}$/);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Đã điền 2 ô');
});

test('ignores hidden inputs, detects textarea Project Title, triggers React _valueTracker/blur, and fills fields randomly', async t => {
  const html = `
    <div id="react-form">
      <h1>Project Scenario 1</h1>
      <div style="display:none"><input id="hidden-input" type="text" placeholder="Hidden tab input"></div>
      <div>
        <label for="react-title">Project Title</label>
        <input id="react-title" type="text" placeholder="Project Title">
      </div>
      <div>
        <textarea id="ta-title" placeholder="Give your project a descriptive title"></textarea>
      </div>
      <div>
        <textarea id="essay-box" placeholder="Answer here"></textarea>
      </div>
    </div>
  `;
  const h = await harness(t, html);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, '3 ô form');

  const reactTitle = h.document.querySelector('#react-title');
  const taTitle = h.document.querySelector('#ta-title');
  const trackerCalls = [];
  reactTitle._valueTracker = { setValue: val => trackerCalls.push(val) };
  const events = [];
  ['input', 'change', 'blur'].forEach(ev => reactTitle.addEventListener(ev, () => events.push(ev)));

  h.document.querySelector('#ai-widget-btn-fill-form').click();
  await delay(30);

  assert.equal(h.requests.filter(r => r.action === 'ANALYZE_ASSIGNMENT').length, 0);
  assert.match(reactTitle.value, /^[a-z]{8,} [a-z]{8,}$/);
  assert.deepEqual(trackerCalls, ['']);
  assert.deepEqual(events.slice(0, 3), ['input', 'change', 'blur']);
  assert.match(taTitle.value, /^[a-z]{8,} [a-z]{8,}$/);
  assert.match(h.document.querySelector('#essay-box').value, /^[a-z]{8,} [a-z]{8,} [a-z]{8,}$/);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Đã điền 3 ô');
});

test('auto peer review runs 4 rounds in a row across SPA transitions, fills open feedback, skips bottom comments, and submits each round', async t => {
  const renderRound = (idx) => `
    <div id="peer-review">
      <div role="radiogroup">
        <p>Round ${idx}: Known User Needs</p>
        <label><input type="radio" name="r1-${idx}" value="0">0 points</label>
        <label><input type="radio" name="r1-${idx}" value="1">1 point</label>
        <label><input type="radio" name="r1-${idx}" value="2">2 points</label>
      </div>
      <div role="radiogroup">
        <p>Round ${idx}: Known Solution</p>
        <label><input type="radio" name="r2-${idx}" value="0">0 points</label>
        <label><input type="radio" name="r2-${idx}" value="2">2 points</label>
      </div>
      <div role="radiogroup">
        <p>Round ${idx}: Overall quality</p>
        <label><input type="radio" name="r3-${idx}" value="0">0 points</label>
        <label><input type="radio" name="r3-${idx}" value="10">10 points</label>
      </div>
      <div>
        <p>Any other open feedback for this question?</p>
        <textarea id="open-feedback" placeholder="Write feedback"></textarea>
      </div>
      <button id="submit-review-btn" type="button">Submit Review</button>
      <div>
        <p>Comments</p>
        <textarea id="bottom-comment" placeholder="Share your thoughts..."></textarea>
      </div>
    </div>
  `;

  const h = await harness(t, `<div id="spa-root">${renderRound(1)}</div>`);
  const rounds = [];

  const attachRoundHandler = (roundIdx) => {
    const btn = h.document.querySelector('#submit-review-btn');
    btn.addEventListener('click', () => {
      rounds.push({
        round: roundIdx,
        r1: h.document.querySelector(`input[name="r1-${roundIdx}"][value="2"]`)?.checked,
        r2: h.document.querySelector(`input[name="r2-${roundIdx}"][value="2"]`)?.checked,
        r3: h.document.querySelector(`input[name="r3-${roundIdx}"][value="10"]`)?.checked,
        feedback: h.document.querySelector('#open-feedback')?.value || '',
        comment: h.document.querySelector('#bottom-comment')?.value || ''
      });
      if (roundIdx < 4) {
        setTimeout(() => {
          h.document.querySelector('#spa-root').innerHTML = renderRound(roundIdx + 1);
          attachRoundHandler(roundIdx + 1);
        }, 60);
      }
    });
  };
  attachRoundHandler(1);

  h.document.querySelector('#ai-widget-btn-auto-grade').click();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && h.document.querySelector('#ai-widget-count').textContent !== 'Đã chấm xong 4/4 bài') {
    await delay(100);
  }

  assert.equal(rounds.length, 4);
  for (const item of rounds) {
    assert.equal(item.r1, true);
    assert.equal(item.r2, true);
    assert.equal(item.r3, true);
    assert.match(item.feedback, /^[a-z]{8,} [a-z]{8,} [a-z]{8,}$/);
    assert.equal(item.comment, '');
  }
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Đã chấm xong 4/4 bài');
  assert.equal(h.window.sessionStorage.getItem('cqsa-auto-grade-run'), null);
});

test('auto peer review resumes remaining round after full-page reload via sessionStorage and supports Stop', async t => {
  const html = `
    <div id="peer-reload">
      <div role="radiogroup">
        <p>Criterion</p>
        <label><input type="radio" name="rr" value="0">0 points</label>
        <label><input type="radio" name="rr" value="2">2 points</label>
      </div>
      <button id="submit-review-btn" type="button">Submit Review</button>
    </div>
  `;
  const h = await harness(t, html, { enabled: true, autoFill: true }, (win) => {
    win.sessionStorage.setItem('cqsa-auto-grade-run', JSON.stringify({
      total: 4,
      done: 3,
      peerPrefix: '/learn/test/quiz',
      expiresAt: Date.now() + 60000
    }));
  });
  let submitClicks = 0;
  h.document.querySelector('#submit-review-btn').addEventListener('click', () => { submitClicks++; });

  const resumeDeadline = Date.now() + 4000;
  while (Date.now() < resumeDeadline && h.document.querySelector('#ai-widget-count').textContent !== 'Đã chấm xong 4/4 bài') {
    await delay(100);
  }
  assert.equal(h.document.querySelector('input[name="rr"][value="2"]').checked, true);
  assert.equal(submitClicks, 1);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Đã chấm xong 4/4 bài');
  assert.equal(h.window.sessionStorage.getItem('cqsa-auto-grade-run'), null);

  // Start a fresh 4-round run and click Stop immediately while round 1 is running.
  const hStop = await harness(t, html);
  const autoGradeBtn = hStop.document.querySelector('#ai-widget-btn-auto-grade');
  autoGradeBtn.click();
  await delay(50);
  assert.equal(autoGradeBtn.textContent, '■ Dừng chấm');
  autoGradeBtn.click();

  const stopDeadline = Date.now() + 3000;
  while (Date.now() < stopDeadline && autoGradeBtn.textContent !== '★ Tự chấm ×4') {
    await delay(100);
  }
  assert.equal(autoGradeBtn.textContent, '★ Tự chấm ×4');
  assert.match(hStop.document.querySelector('#ai-widget-count').textContent, /^Đã dừng \(/);
  assert.equal(hStop.window.sessionStorage.getItem('cqsa-auto-grade-run'), null);
});

test('course harvester collects Practice/Graded Assignment links, opens View feedback, saves verified answers, and skips uncompleted items', async t => {
  const sidebarHtml = `
    <nav id="course-sidebar">
      <a id="nav-vid" href="/learn/test/lecture/vid-1/intro-video">Video 1</a>
      <a id="nav-peer" href="/learn/test/peer/p-1/project/submit">Peer Assignment</a>
      <a id="nav-item1" href="/learn/test/assignment-submission/item-1/first-practice">Practice 1</a>
      <a id="nav-item2" href="/learn/test/assignment-submission/item-2/second-practice">Practice 2</a>
      <a id="nav-item3" href="/learn/test/assignment-submission/item-3/unsubmitted-practice">Practice 3 (Incomplete)</a>
    </nav>
    <div id="page-content"><p>Course overview</p></div>
  `;
  const h = await harness(t, sidebarHtml, { enabled: true, autoFill: true, useBank: true });
  let nonQuizVisits = 0;
  h.document.querySelectorAll('#nav-vid, #nav-peer').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      nonQuizVisits++;
    });
  });

  const renderFeedbackView1 = () => {
    h.document.querySelector('#page-content').innerHTML = `
      <div class="rc-FormPartsQuestion">
        <div><h3>1. Harvested Practice One</h3><div>1 / 1 point</div></div>
        <div role="radiogroup">
          <label><input type="radio" name="h1" value="a">Choice A1</label>
          <label><input type="radio" name="h1" value="b" checked>Choice B1</label>
        </div>
        <div><span>Nice work</span></div>
      </div>
    `;
  };

  h.document.querySelector('#nav-item1').addEventListener('click', (event) => {
    event.preventDefault();
    h.window.history.pushState({}, '', '/learn/test/assignment-submission/item-1/first-practice');
    h.document.querySelector('#page-content').innerHTML = `
      <div><h2>Practice 1 Cover</h2><a id="vf-link-1" href="/learn/test/assignment-submission/item-1/first-practice/view-feedback">View feedback</a></div>
    `;
    h.document.querySelector('#vf-link-1').addEventListener('click', (vfEvent) => {
      vfEvent.preventDefault();
      h.window.history.pushState({}, '', '/learn/test/assignment-submission/item-1/first-practice/view-feedback');
      renderFeedbackView1();
    });
  });

  h.document.querySelector('#nav-item2').addEventListener('click', (event) => {
    event.preventDefault();
    h.window.history.pushState({}, '', '/learn/test/assignment-submission/item-2/second-practice/view-feedback');
    h.document.querySelector('#page-content').innerHTML = `
      <div class="rc-FormPartsQuestion">
        <div><h3>1. Harvested Practice Two</h3><div>1 / 1 point</div></div>
        <div role="radiogroup">
          <label><input type="radio" name="h2" value="a" checked>Choice A2</label>
          <label><input type="radio" name="h2" value="b">Choice B2</label>
        </div>
      </div>
    `;
  });

  h.document.querySelector('#nav-item3').addEventListener('click', (event) => {
    event.preventDefault();
    h.window.history.pushState({}, '', '/learn/test/assignment-submission/item-3/unsubmitted-practice');
    h.document.querySelector('#page-content').innerHTML = `
      <div>
        <h3>1. Uncompleted Question</h3>
        <fieldset>
          <label><input type="radio" name="h3" value="a">Opt 1</label>
          <label><input type="radio" name="h3" value="b">Opt 2</label>
        </fieldset>
      </div>
    `;
  });

  h.document.querySelector('#ai-widget-btn-harvest-course').click();
  const deadline = Date.now() + 12000;
  while (
    Date.now() < deadline
    && !h.document.querySelector('#ai-widget-count').textContent.startsWith('Đã gom ')
  ) {
    await delay(100);
  }

  const feedbackReqs = h.requests.filter(r => r.action === 'RECORD_FEEDBACK');
  assert.equal(feedbackReqs.length, 2);
  assert.equal(feedbackReqs[0].payload.prompt, 'Harvested Practice One');
  assert.deepEqual(feedbackReqs[0].payload.selected, ['Choice B1']);
  assert.equal(feedbackReqs[0].payload.verdict, 'correct');
  assert.equal(feedbackReqs[1].payload.prompt, 'Harvested Practice Two');
  assert.deepEqual(feedbackReqs[1].payload.selected, ['Choice A2']);
  assert.equal(feedbackReqs[1].payload.verdict, 'correct');
  assert.equal(nonQuizVisits, 0);
  assert.equal(h.document.querySelector('#ai-widget-count').textContent, 'Đã gom 2/3 bài (+2 câu đúng)');
  assert.equal(h.window.sessionStorage.getItem('cqsa-course-harvest-run'), null);
});
