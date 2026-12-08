import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANK_EXPORT_FORMAT,
  BANK_EXPORT_VERSION,
  computeKeys,
  lookup,
  saveAiAnswer,
  recordFeedback,
  stats,
  listEntries,
  exportBank,
  importBank,
  clearBank,
  deleteEntry,
  getCourseCodes,
  setCourseCode
} from '../services/questionBank.js';

function createMemoryStorage(initial = {}) {
  const store = structuredClone(initial);
  return {
    store,
    async get(keys) {
      if (keys === null || keys === undefined) return structuredClone(store);
      if (typeof keys === 'string') return { [keys]: structuredClone(store[keys]) };
      return Object.fromEntries(keys.map(k => [k, structuredClone(store[k])]));
    },
    async set(items) {
      Object.assign(store, structuredClone(items));
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete store[k];
    }
  };
}

const sampleQ = {
  question: 'What is 2 + 2?',
  questionType: 'multiple_choice',
  options: [
    { label: 'A', text: '3' },
    { label: 'B', text: '4' },
    { label: 'C', text: '5' }
  ]
};

test('unverified ai entry is ignored by lookup until verified with correct feedback, then maps shuffled options and increments hits', async () => {
  const storage = createMemoryStorage();
  await saveAiAnswer(storage, sampleQ, { answer: ['B'], confidence: 0.9, explanation: 'Two plus two equals four.' }, {
    course: { slug: 'math-101', name: 'Math 101' },
    model: 'gpt-4o-mini'
  });

  const shuffledQ = {
    question: '  What is 2 + 2?  ',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: '4' },
      { label: 'B', text: '5' },
      { label: 'C', text: '3' }
    ]
  };
  const unverifiedHit = await lookup(storage, shuffledQ);
  assert.ok(unverifiedHit);
  assert.equal(unverifiedHit.usable, false);
  assert.deepEqual(unverifiedHit.answerLabels, []);
  assert.equal(unverifiedHit.entry.hits, 0);
  assert.equal(unverifiedHit.entry.status, 'ai');

  await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['4'],
    verdict: 'correct',
    course: { slug: 'math-101', name: 'Math 101' }
  });

  const hit = await lookup(storage, shuffledQ);
  assert.ok(hit);
  assert.equal(hit.usable, true);
  assert.deepEqual(hit.answerLabels, ['A']);
  assert.equal(hit.entry.hits, 1);
  assert.equal(hit.entry.status, 'verified');
});

test('different option set results in cache miss', async () => {
  const storage = createMemoryStorage();
  await saveAiAnswer(storage, sampleQ, { answer: ['B'] }, { course: { slug: 'math-101', name: 'Math 101' } });
  const otherQ = {
    question: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: '3' },
      { label: 'B', text: '4' },
      { label: 'C', text: '6' }
    ]
  };
  assert.equal(await lookup(storage, otherQ), null);
});

test('recordFeedback stores only verified correct answers, never creates entries on incorrect, and deletes matching stored entries', async () => {
  const storage = createMemoryStorage();

  // Incorrect verdict when bank is empty stores nothing.
  const emptyWrongRes = await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['3'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(emptyWrongRes, { recorded: false, removed: false, status: 'incorrect' });
  assert.equal(await lookup(storage, sampleQ), null);
  assert.equal((await stats(storage)).total, 0);

  // Incorrect verdict removes an existing unverified 'ai' entry.
  await saveAiAnswer(storage, sampleQ, { answer: ['A'] }, { course: { slug: 'math-101', name: 'Math 101' } });
  const aiWrongRes = await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['3'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(aiWrongRes, { recorded: false, removed: true, status: 'incorrect' });
  assert.equal(await lookup(storage, sampleQ), null);

  // Correct verdict persists a verified entry and maps shuffled lookups.
  const verifyRes = await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['4'],
    verdict: 'correct',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(verifyRes, { recorded: true, status: 'verified' });

  const hitAfterVerify = await lookup(storage, sampleQ);
  assert.equal(hitAfterVerify.usable, true);
  assert.deepEqual(hitAfterVerify.answerLabels, ['B']);
  assert.equal(hitAfterVerify.entry.status, 'verified');

  // Incorrect feedback on a different wrong option does not delete an already-verified answer.
  const wrongOtherRes = await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['3'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(wrongOtherRes, { recorded: false, removed: false, status: 'incorrect' });
  assert.equal((await lookup(storage, sampleQ)).usable, true);

  // Incorrect feedback matching the stored verified answer removes it.
  const wrongSameRes = await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['4'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(wrongSameRes, { recorded: false, removed: true, status: 'incorrect' });
  assert.equal(await lookup(storage, sampleQ), null);
});

test('multiple_choice never stores or infers answers from incorrect feedback', async () => {
  const storage = createMemoryStorage();
  const firstWrong = await recordFeedback(storage, {
    prompt: 'Pick the prime',
    questionType: 'multiple_choice',
    options: ['4', '6', '7'],
    selected: ['4'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(firstWrong, { recorded: false, removed: false, status: 'incorrect' });

  const secondWrong = await recordFeedback(storage, {
    prompt: 'Pick the prime',
    questionType: 'multiple_choice',
    options: ['4', '6', '7'],
    selected: ['6'],
    verdict: 'incorrect',
    course: { slug: 'math-101', name: 'Math 101' }
  });
  assert.deepEqual(secondWrong, { recorded: false, removed: false, status: 'incorrect' });
  assert.equal(await lookup(storage, {
    question: 'Pick the prime',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: '7' },
      { label: 'B', text: '4' },
      { label: 'C', text: '6' }
    ]
  }), null);
  assert.equal((await stats(storage)).total, 0);
});

test('recordFeedback matches stored entry via prefix when review DOM appends feedback text to options', async () => {
  const storage = createMemoryStorage();
  await saveAiAnswer(storage, {
    question: 'Capital of France?',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: 'London' },
      { label: 'B', text: 'Paris' }
    ]
  }, { answer: ['B'] }, { course: { slug: 'geo', name: 'Geography' } });

  const feedbackRes = await recordFeedback(storage, {
    prompt: 'Capital of France?',
    questionType: 'multiple_choice',
    options: ['Paris Correct', 'London'],
    selected: ['Paris Correct'],
    verdict: 'correct',
    course: { slug: 'geo', name: 'Geo' }
  });
  assert.equal(feedbackRes.recorded, true);
  assert.equal(feedbackRes.status, 'verified');

  const hit = await lookup(storage, {
    question: 'Capital of France?',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: 'London' },
      { label: 'B', text: 'Paris' }
    ]
  });
  assert.equal(hit.usable, true);
  assert.equal(hit.entry.status, 'verified');
  assert.deepEqual(hit.answerLabels, ['B']);
});

test('import validates schema, recomputes keys, drops unknown fields, and merges by status rank', async () => {
  const storage = createMemoryStorage({
    aiConfig: { apiKey: 'secret-should-not-export' }
  });
  await saveAiAnswer(storage, sampleQ, { answer: ['A'] }, { course: { slug: 'math-101', name: 'Math 101' } });
  const keys = computeKeys({ prompt: sampleQ.question, questionType: sampleQ.questionType, optionTexts: ['3', '4', '5'] });

  const imported = await importBank(storage, {
    format: BANK_EXPORT_FORMAT,
    version: BANK_EXPORT_VERSION,
    entries: [
      {
        key: 'qb:tampered-key',
        injectedField: 'must-be-dropped',
        questionType: 'multiple_choice',
        prompt: 'What is 2 + 2?',
        options: ['4', '3', '5'],
        answers: ['4'],
        wrongAnswers: [['3']],
        status: 'verified',
        course: { slug: 'math-101', name: 'Math 101' },
        hits: 5,
        createdAt: 1000,
        updatedAt: 2000
      },
      {
        questionType: 'multiple_choice',
        prompt: '',
        options: ['A', 'B'],
        answers: ['A']
      },
      {
        questionType: 'multiple_choice',
        prompt: 'Bad answer outside options',
        options: ['X', 'Y'],
        answers: ['Z']
      },
      {
        questionType: 'multiple_choice',
        prompt: 'New valid question',
        options: ['True', 'False'],
        answers: ['True'],
        status: 'ai',
        course: { slug: 'logic-1', name: 'Logic 1' }
      },
      {
        questionType: 'multiple_choice',
        prompt: 'Wrong entry must be skipped',
        options: ['Yes', 'No'],
        answers: [],
        wrongAnswers: [['Yes']],
        status: 'wrong',
        course: { slug: 'logic-1', name: 'Logic 1' }
      }
    ]
  });
  assert.deepEqual(imported, { added: 1, updated: 1, skipped: 3 });
  assert.equal(storage.store['qb:tampered-key'], undefined);
  assert.equal(storage.store[keys.key].status, 'verified');
  assert.equal(storage.store[keys.key].injectedField, undefined);
  assert.equal(storage.store[keys.key].hits, 5);
  assert.equal(storage.store[keys.key].createdAt, 1000);
  assert.deepEqual(storage.store[keys.key].wrongAnswers, [['3']]);

  // Lower-ranked import cannot overwrite verified entry, but wrongAnswers still union.
  const downgradeAttempt = await importBank(storage, {
    format: BANK_EXPORT_FORMAT,
    version: BANK_EXPORT_VERSION,
    entries: [
      {
        questionType: 'multiple_choice',
        prompt: 'What is 2 + 2?',
        options: ['3', '4', '5'],
        answers: ['3'],
        wrongAnswers: [['5']],
        status: 'ai',
        hits: 2
      }
    ]
  });
  assert.deepEqual(downgradeAttempt, { added: 0, updated: 1, skipped: 0 });
  assert.equal(storage.store[keys.key].status, 'verified');
  assert.deepEqual(storage.store[keys.key].answers, ['4']);
  assert.equal(storage.store[keys.key].wrongAnswers.length, 2);
  assert.equal(storage.store[keys.key].hits, 5);

  const exported = await exportBank(storage);
  assert.equal(exported.format, BANK_EXPORT_FORMAT);
  assert.equal(exported.entries.length, 2);
  assert.equal(JSON.stringify(exported).includes('secret-should-not-export'), false);
});

test('stats, listEntries, clearBank by course, and deleteEntry', async () => {
  const storage = createMemoryStorage({ aiConfig: { apiKey: 'keep-me' } });
  await saveAiAnswer(storage, sampleQ, { answer: ['B'] }, { course: { slug: 'course-a', name: 'Course A' } });
  await recordFeedback(storage, {
    prompt: 'What is 2 + 2?',
    questionType: 'multiple_choice',
    options: ['3', '4', '5'],
    selected: ['4'],
    verdict: 'correct',
    course: { slug: 'course-a', name: 'Advanced Math A' }
  });
  await saveAiAnswer(storage, {
    question: 'Second course question',
    questionType: 'multiple_choice',
    options: [{ label: 'A', text: 'Yes' }, { label: 'B', text: 'No' }]
  }, { answer: ['A'] }, { course: { slug: 'course-b', name: 'Course B' } });

  const s = await stats(storage);
  assert.equal(s.total, 2);
  assert.equal(s.verified, 1);
  assert.equal(s.ai, 1);
  assert.equal(s.courses.length, 2);
  assert.equal(s.courses.find(c => c.slug === 'course-a').name, 'Advanced Math A');

  const listed = await listEntries(storage, { course: 'course-a', query: '2 + 2' });
  assert.equal(listed.total, 1);
  assert.equal(listed.entries[0].course.slug, 'course-a');

  const cleared = await clearBank(storage, { course: 'course-a' });
  assert.equal(cleared.removed, 1);
  assert.equal(storage.store.aiConfig.apiKey, 'keep-me');
  assert.equal((await stats(storage)).total, 1);

  const remaining = await listEntries(storage);
  assert.equal((await deleteEntry(storage, 'aiConfig')).removed, 0);
  assert.equal((await deleteEntry(storage, remaining.entries[0].key)).removed, 1);
  assert.equal((await stats(storage)).total, 0);
  assert.equal(storage.store.aiConfig.apiKey, 'keep-me');
});

test('setCourseCode attaches code to existing and new entries, stats, search, export and import', async () => {
  const storage = createMemoryStorage();
  await saveAiAnswer(storage, sampleQ, { answer: ['B'] }, {
    course: { slug: 'academic-writing', name: 'Academic Writing' }
  });

  const saved = await setCourseCode(storage, 'academic-writing', ' ENW493c ');
  assert.equal(saved.slug, 'academic-writing');
  assert.equal(saved.code, 'ENW493c');
  assert.equal(saved.updatedCount, 1);

  const codes = await getCourseCodes(storage);
  assert.equal(codes['academic-writing'], 'ENW493c');

  // New question saved for same slug automatically inherits the saved course code.
  await saveAiAnswer(storage, {
    question: 'What is a thesis statement?',
    questionType: 'multiple_choice',
    options: [{ label: 'A', text: 'Main claim' }, { label: 'B', text: 'Bibliography' }]
  }, { answer: ['A'] }, {
    course: { slug: 'academic-writing', name: 'Academic Writing' }
  });

  const s = await stats(storage);
  assert.equal(s.courses[0].code, 'ENW493c');

  const byQuery = await listEntries(storage, { query: 'enw493c' });
  assert.equal(byQuery.total, 2);

  const byFilter = await listEntries(storage, { course: 'ENW493c' });
  assert.equal(byFilter.total, 2);

  const exported = await exportBank(storage, { course: 'academic-writing' });
  assert.equal(exported.entries.length, 2);
  assert.equal(exported.entries[0].course.code, 'ENW493c');

  const freshStorage = createMemoryStorage();
  const imported = await importBank(freshStorage, exported);
  assert.equal(imported.added, 2);
  assert.equal((await getCourseCodes(freshStorage))['academic-writing'], 'ENW493c');
  assert.equal((await stats(freshStorage)).courses[0].code, 'ENW493c');
});

test('lookup filters by course code/slug, supports prefix-matched options within course, and searches all when empty', async () => {
  const storage = createMemoryStorage();
  await recordFeedback(storage, {
    prompt: 'What is a topic sentence?',
    questionType: 'multiple_choice',
    options: ['First sentence', 'Last paragraph'],
    selected: ['First sentence'],
    verdict: 'correct',
    course: { slug: 'academic-writing', name: 'Academic Writing', code: 'ENW493c' }
  });
  await recordFeedback(storage, {
    prompt: 'What is cohesion?',
    questionType: 'multiple_choice',
    options: ['Logical flow between ideas', 'Random font size'],
    selected: ['Logical flow between ideas'],
    verdict: 'correct',
    course: { slug: 'software-processes', name: 'Software Processes', code: 'SWE201c' }
  });

  const qEnwExact = {
    question: 'What is a topic sentence?',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: 'Last paragraph' },
      { label: 'B', text: 'First sentence' }
    ]
  };
  const qEnwPrefix = {
    question: 'What is a topic sentence?',
    questionType: 'multiple_choice',
    options: [
      { label: 'A', text: 'First sentence Correct' },
      { label: 'B', text: 'Last paragraph' }
    ]
  };

  // Matching course code hits both exact and prefix-matched options.
  const hitEnw = await lookup(storage, qEnwExact, { course: 'ENW493c' });
  assert.equal(hitEnw?.usable, true);
  assert.deepEqual(hitEnw?.answerLabels, ['B']);

  const hitPrefix = await lookup(storage, qEnwPrefix, { course: 'enw493c' });
  assert.equal(hitPrefix?.usable, true);
  assert.deepEqual(hitPrefix?.answerLabels, ['A']);

  // Another course code misses the ENW493c entry.
  assert.equal(await lookup(storage, qEnwExact, { course: 'SWE201c' }), null);

  // Empty course searches across all saved questions.
  const hitAll = await lookup(storage, qEnwExact, { course: '' });
  assert.equal(hitAll?.usable, true);
  assert.deepEqual(hitAll?.answerLabels, ['B']);
});
