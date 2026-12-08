/**
 * Local question bank service (pure ESM, Chrome/Node compatible).
 * Stores analyzed and verified quiz questions under `qb:` keys in storage.
 */

export const BANK_PREFIX = 'qb:';
export const COURSE_CODES_KEY = 'courseCodes';
export const BANK_EXPORT_FORMAT = 'cqsa-question-bank';
export const BANK_EXPORT_VERSION = 1;
export const MAX_IMPORT_ENTRIES = 20000;

const VALID_TYPES = new Set(['multiple_choice', 'multiple_select']);
const VALID_STATUSES = new Set(['ai', 'verified', 'inferred', 'manual', 'wrong']);
const USABLE_STATUSES = new Set(['verified', 'manual']);
const PROTECTED_STATUSES = new Set(['verified', 'manual', 'inferred']);
const VALID_SOURCES = new Set(['ai', 'feedback', 'import']);
const STATUS_RANK = Object.freeze({
  verified: 4,
  manual: 3,
  inferred: 2,
  ai: 1,
  wrong: 0
});

let writeChain = Promise.resolve();

function serialize(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

export function normalizeForKey(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function hashString(value) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function digest(str) {
  return `${str.length}-${hashString(str)}`;
}

export function prettifySlug(slug) {
  return String(slug || '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function normalizeCourseCode(code) {
  return typeof code === 'string' ? code.replace(/\s+/g, '').trim().slice(0, 40) : '';
}

export function normalizeCourse(course) {
  const rawSlug = typeof course?.slug === 'string' ? course.slug.trim().slice(0, 200) : '';
  const code = normalizeCourseCode(course?.code);
  if (!rawSlug || rawSlug === 'unknown') {
    return code
      ? { slug: 'unknown', name: 'Không rõ môn', code }
      : { slug: 'unknown', name: 'Không rõ môn' };
  }
  const rawName = typeof course?.name === 'string'
    ? course.name.replace(/\s+/g, ' ').trim().slice(0, 300)
    : '';
  return {
    slug: rawSlug,
    name: rawName || prettifySlug(rawSlug) || rawSlug,
    ...(code ? { code } : {})
  };
}

function mergeCourse(existingCourse, incomingCourse) {
  const existing = normalizeCourse(existingCourse);
  const incoming = normalizeCourse(incomingCourse);
  const code = incoming.code || existing.code || '';
  if (incoming.slug === 'unknown') {
    return code ? { ...existing, code } : existing;
  }
  if (existing.slug === 'unknown') {
    return code ? { ...incoming, code } : incoming;
  }
  if (existing.slug !== incoming.slug) return existing;
  const fallbackName = prettifySlug(incoming.slug);
  const name = (incoming.name && incoming.name !== fallbackName) ? incoming.name : existing.name;
  return code ? { slug: existing.slug, name, code } : { slug: existing.slug, name };
}

function courseChanged(prevCourse, nextCourse) {
  return nextCourse.slug !== prevCourse?.slug ||
    nextCourse.name !== prevCourse?.name ||
    (nextCourse.code || '') !== (prevCourse?.code || '');
}

export function computeKeys({ prompt, questionType, optionTexts }) {
  const p = normalizeForKey(prompt);
  if (!p || !VALID_TYPES.has(questionType) || !Array.isArray(optionTexts) || optionTexts.length === 0 || optionTexts.length > 26) {
    return null;
  }
  const normOptions = optionTexts.map(normalizeForKey);
  if (normOptions.some(opt => !opt)) return null;
  if (new Set(normOptions).size !== normOptions.length) return null;

  const sortedNormOptions = [...normOptions].sort();
  const keyPayload = JSON.stringify({ v: 1, p, t: questionType, o: sortedNormOptions });
  const promptPayload = JSON.stringify({ v: 1, p, t: questionType });
  return {
    key: `${BANK_PREFIX}${digest(keyPayload)}`,
    promptHash: digest(promptPayload)
  };
}

function normalizedSetKey(texts) {
  if (!Array.isArray(texts)) return '[]';
  const unique = [...new Set(texts.map(normalizeForKey).filter(Boolean))].sort();
  return JSON.stringify(unique);
}

function dedupeTexts(texts, canonicalOptions) {
  const map = new Map(canonicalOptions.map(opt => [normalizeForKey(opt), opt]));
  const seen = new Set();
  const out = [];
  for (const text of Array.isArray(texts) ? texts : []) {
    const norm = normalizeForKey(text);
    const canonical = map.get(norm);
    if (!canonical || seen.has(norm)) continue;
    seen.add(norm);
    out.push(canonical);
  }
  return out;
}

function addWrongCombo(wrongAnswers, combo, canonicalOptions) {
  const mapped = dedupeTexts(combo, canonicalOptions);
  if (mapped.length === 0) return wrongAnswers;
  const comboKey = normalizedSetKey(mapped);
  if (wrongAnswers.some(existing => normalizedSetKey(existing) === comboKey)) {
    return wrongAnswers;
  }
  return [...wrongAnswers, mapped];
}

function isMatchingEntry(entry, prompt, questionType, optionTexts) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  if (entry.questionType !== questionType) return false;
  if (normalizeForKey(entry.prompt) !== normalizeForKey(prompt)) return false;
  if (!Array.isArray(entry.options) || entry.options.length !== optionTexts.length) return false;
  const storedSorted = entry.options.map(normalizeForKey).sort();
  const currentSorted = optionTexts.map(normalizeForKey).sort();
  return storedSorted.every((value, idx) => value === currentSorted[idx]);
}

function mapComboToLabels(combo, normTextToLabel) {
  if (!Array.isArray(combo) || combo.length === 0) return null;
  const seen = new Set();
  const labels = [];
  for (const text of combo) {
    const label = normTextToLabel.get(normalizeForKey(text));
    if (!label) return null;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.length > 0 ? labels : null;
}

function inferMultipleChoiceAnswer(options, wrongAnswers) {
  if (options.length < 2) return null;
  const wrongSingleNorms = new Set();
  for (const combo of wrongAnswers) {
    if (Array.isArray(combo) && combo.length === 1) {
      wrongSingleNorms.add(normalizeForKey(combo[0]));
    }
  }
  const remaining = options.filter(opt => !wrongSingleNorms.has(normalizeForKey(opt)));
  return remaining.length === 1 ? [remaining[0]] : null;
}

function sanitizeBankEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.prompt !== 'string') return null;
  const prompt = raw.prompt.trim();
  if (!prompt || prompt.length > 5000) return null;
  if (!VALID_TYPES.has(raw.questionType)) return null;
  if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 26) return null;

  const options = [];
  for (const opt of raw.options) {
    if (typeof opt !== 'string') return null;
    const trimmed = opt.trim();
    if (!trimmed || trimmed.length > 2000) return null;
    options.push(trimmed);
  }
  const keys = computeKeys({ prompt, questionType: raw.questionType, optionTexts: options });
  if (!keys) return null;

  const normToCanonical = new Map(options.map(opt => [normalizeForKey(opt), opt]));
  if (!Array.isArray(raw.answers)) return null;
  const answers = [];
  const seenAnswers = new Set();
  for (const ans of raw.answers) {
    if (typeof ans !== 'string') return null;
    const norm = normalizeForKey(ans);
    const canonical = normToCanonical.get(norm);
    if (!canonical) return null;
    if (!seenAnswers.has(norm)) {
      seenAnswers.add(norm);
      answers.push(canonical);
    }
  }
  if (raw.questionType === 'multiple_choice' && answers.length > 1) return null;

  const wrongAnswers = [];
  const seenWrongKeys = new Set();
  if (raw.wrongAnswers !== undefined) {
    if (!Array.isArray(raw.wrongAnswers)) return null;
    for (const combo of raw.wrongAnswers) {
      if (!Array.isArray(combo) || combo.length === 0) return null;
      const mapped = [];
      const seenItem = new Set();
      for (const item of combo) {
        if (typeof item !== 'string') return null;
        const norm = normalizeForKey(item);
        const canonical = normToCanonical.get(norm);
        if (!canonical) return null;
        if (!seenItem.has(norm)) {
          seenItem.add(norm);
          mapped.push(canonical);
        }
      }
      if (raw.questionType === 'multiple_choice' && mapped.length !== 1) return null;
      const comboKey = normalizedSetKey(mapped);
      if (!seenWrongKeys.has(comboKey)) {
        seenWrongKeys.add(comboKey);
        wrongAnswers.push(mapped);
      }
    }
  }

  const status = VALID_STATUSES.has(raw.status) ? raw.status : 'ai';
  if (status === 'wrong' || answers.length === 0) {
    return null;
  }
  const finalAnswers = answers;
  let finalWrongAnswers = wrongAnswers;
  if (seenWrongKeys.has(normalizedSetKey(finalAnswers))) {
    if (status === 'verified' || status === 'manual') {
      const answerKey = normalizedSetKey(finalAnswers);
      finalWrongAnswers = finalWrongAnswers.filter(w => normalizedSetKey(w) !== answerKey);
    } else {
      return null;
    }
  }

  if (raw.course !== undefined && raw.course !== null && (typeof raw.course !== 'object' || Array.isArray(raw.course))) {
    return null;
  }
  if (raw.course?.slug !== undefined && typeof raw.course.slug !== 'string') return null;
  if (raw.course?.name !== undefined && typeof raw.course.name !== 'string') return null;
  if (raw.course?.code !== undefined && typeof raw.course.code !== 'string') return null;
  const course = normalizeCourse(raw.course);

  const now = Date.now();
  const explanation = typeof raw.explanation === 'string' ? raw.explanation.trim().slice(0, 5000) : '';
  const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
    ? Math.max(0, Math.min(1, raw.confidence))
    : null;
  const model = typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : '';
  const source = VALID_SOURCES.has(raw.source) ? raw.source : 'import';
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
    ? raw.createdAt
    : now;
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
    ? raw.updatedAt
    : now;
  const hits = typeof raw.hits === 'number' && Number.isFinite(raw.hits) && raw.hits >= 0
    ? Math.floor(raw.hits)
    : 0;

  return {
    v: 1,
    key: keys.key,
    promptHash: keys.promptHash,
    course,
    questionType: raw.questionType,
    prompt,
    options,
    answers: finalAnswers,
    status,
    wrongAnswers: finalWrongAnswers,
    explanation,
    confidence,
    model,
    source,
    createdAt,
    updatedAt,
    hits
  };
}

async function getAllBankEntries(storage) {
  const all = await storage.get(null);
  const entries = [];
  if (!all || typeof all !== 'object') return entries;
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(BANK_PREFIX)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    entries.push({ ...value, key });
  }
  return entries;
}

/**
 * Matches stored options to current review-DOM options via exact match or prefix
 * (review DOM often appends feedback text like "Correct" / "Incorrect" inside labels).
 */
function matchOptionsByPrefix(storedOptions, currentOptions) {
  const n = storedOptions.length;
  if (n !== currentOptions.length) return null;
  const storedNorm = storedOptions.map(normalizeForKey);
  const currNorm = currentOptions.map(normalizeForKey);

  // Order stored indices by longest normalized text first (most constrained first),
  // and try exact match before strict prefix match.
  const order = Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => storedNorm[b].length - storedNorm[a].length);
  const assignment = new Array(n).fill(-1);
  const usedCurr = new Array(n).fill(false);

  function dfs(pos) {
    if (pos === n) return true;
    const sIdx = order[pos];
    const sText = storedNorm[sIdx];
    if (!sText) return false;

    const candidates = [];
    for (let cIdx = 0; cIdx < n; cIdx++) {
      if (usedCurr[cIdx]) continue;
      if (currNorm[cIdx] === sText) candidates.push({ cIdx, exact: 1 });
      else if (currNorm[cIdx].startsWith(sText)) candidates.push({ cIdx, exact: 0 });
    }
    candidates.sort((a, b) => b.exact - a.exact);

    for (const { cIdx } of candidates) {
      usedCurr[cIdx] = true;
      assignment[sIdx] = cIdx;
      if (dfs(pos + 1)) return true;
      usedCurr[cIdx] = false;
      assignment[sIdx] = -1;
    }
    return false;
  }

  return dfs(0) ? assignment : null;
}

function matchesCourseFilter(entry, filterNorm) {
  if (!filterNorm) return true;
  const course = normalizeCourse(entry?.course);
  return course.code.toLowerCase() === filterNorm || course.slug.toLowerCase() === filterNorm;
}

async function incrementEntryHit(storage, key, fallbackEntry) {
  try {
    return await serialize(async () => {
      const latestRes = await storage.get([key]);
      const latest = latestRes?.[key];
      if (!latest || typeof latest !== 'object') return fallbackEntry;
      const updated = {
        ...latest,
        hits: (Number.isFinite(latest.hits) ? latest.hits : 0) + 1
      };
      await storage.set({ [key]: updated });
      return updated;
    });
  } catch {
    return fallbackEntry;
  }
}

export async function lookup(storage, q, opts = {}) {
  if (!storage || !q || !Array.isArray(q.options)) return null;
  const optionTexts = q.options.map(opt => opt.text);
  const keys = computeKeys({ prompt: q.question, questionType: q.questionType, optionTexts });
  if (!keys) return null;

  const filterNorm = typeof opts?.course === 'string' ? opts.course.trim().toLowerCase() : '';
  const stored = await storage.get([keys.key]);
  const entry = stored?.[keys.key];
  if (isMatchingEntry(entry, q.question, q.questionType, optionTexts) && matchesCourseFilter(entry, filterNorm)) {
    const normTextToLabel = new Map(q.options.map(opt => [normalizeForKey(opt.text), opt.label]));
    const wrongAnswers = Array.isArray(entry.wrongAnswers) ? entry.wrongAnswers : [];
    const wrongSetKeys = new Set(wrongAnswers.map(normalizedSetKey));
    const previouslyWrongLabels = wrongAnswers
      .map(combo => mapComboToLabels(combo, normTextToLabel))
      .filter(Boolean);

    let answerLabels = [];
    let usable = false;
    if (USABLE_STATUSES.has(entry.status) && Array.isArray(entry.answers) && entry.answers.length > 0) {
      if (!wrongSetKeys.has(normalizedSetKey(entry.answers))) {
        const mapped = mapComboToLabels(entry.answers, normTextToLabel);
        if (mapped && (q.questionType === 'multiple_select' || mapped.length === 1)) {
          answerLabels = mapped;
          usable = true;
        }
      }
    }

    const returnedEntry = usable ? await incrementEntryHit(storage, keys.key, entry) : entry;
    return {
      entry: returnedEntry,
      usable,
      answerLabels,
      previouslyWrongLabels
    };
  }

  // Exact key missed: scan for the same question with reordered/suffixed options (scoped by course when set).
  const allEntries = await getAllBankEntries(storage);
  for (const candidate of allEntries) {
    if (!matchesCourseFilter(candidate, filterNorm)) continue;
    if (candidate.promptHash !== keys.promptHash) continue;
    if (candidate.questionType !== q.questionType) continue;
    if (!USABLE_STATUSES.has(candidate.status)) continue;
    if (!Array.isArray(candidate.options) || candidate.options.length !== optionTexts.length) continue;
    if (!Array.isArray(candidate.answers) || candidate.answers.length === 0) continue;

    const assignment = matchOptionsByPrefix(candidate.options, optionTexts);
    if (!assignment) continue;

    const storedNormToCurrIdx = new Map();
    candidate.options.forEach((optText, sIdx) => {
      storedNormToCurrIdx.set(normalizeForKey(optText), assignment[sIdx]);
    });
    const matchedIndices = new Set();
    let valid = true;
    for (const ans of candidate.answers) {
      const cIdx = storedNormToCurrIdx.get(normalizeForKey(ans));
      if (cIdx === undefined || !q.options[cIdx]) {
        valid = false;
        break;
      }
      matchedIndices.add(cIdx);
    }
    const labels = valid
      ? q.options.filter((_, idx) => matchedIndices.has(idx)).map(opt => opt.label)
      : [];
    if (!valid || labels.length === 0 || (q.questionType === 'multiple_choice' && labels.length !== 1)) continue;

    const updated = await incrementEntryHit(storage, candidate.key, candidate);
    return {
      entry: updated,
      usable: true,
      answerLabels: labels,
      previouslyWrongLabels: []
    };
  }

  return null;
}

function extractCourseCodesMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [slug, code] of Object.entries(raw)) {
    const cleanSlug = typeof slug === 'string' ? slug.trim().slice(0, 200) : '';
    const cleanCode = normalizeCourseCode(code);
    if (cleanSlug && cleanCode) out[cleanSlug] = cleanCode;
  }
  return out;
}

export async function getCourseCodes(storage) {
  if (!storage) return {};
  const stored = await storage.get([COURSE_CODES_KEY]);
  return extractCourseCodesMap(stored?.[COURSE_CODES_KEY]);
}

export async function setCourseCode(storage, slug, code) {
  if (!storage) throw new Error('Thiếu bộ nhớ lưu trữ.');
  const cleanSlug = typeof slug === 'string' ? slug.trim().slice(0, 200) : '';
  if (!cleanSlug) throw new Error('Không xác định được môn học.');
  const cleanCode = normalizeCourseCode(code);

  return serialize(async () => {
    const map = await getCourseCodes(storage);
    if (cleanCode) map[cleanSlug] = cleanCode;
    else delete map[cleanSlug];

    const updates = { [COURSE_CODES_KEY]: map };
    let updatedCount = 0;
    const allEntries = await getAllBankEntries(storage);
    for (const entry of allEntries) {
      const normalized = normalizeCourse(entry.course);
      if (normalized.slug !== cleanSlug) continue;
      if ((normalized.code || '') === cleanCode) continue;
      const nextCourse = { slug: normalized.slug, name: normalized.name };
      if (cleanCode) nextCourse.code = cleanCode;
      updates[entry.key] = { ...entry, course: nextCourse };
      updatedCount++;
    }

    await storage.set(updates);
    return { slug: cleanSlug, code: cleanCode, updatedCount };
  });
}

async function resolveCourseWithSavedCode(storage, course) {
  const base = normalizeCourse(course);
  if (base.slug === 'unknown' || base.code) return course;
  const codes = await getCourseCodes(storage);
  const savedCode = codes[base.slug];
  if (!savedCode) return course;
  return { ...(course && typeof course === 'object' ? course : {}), slug: base.slug, name: base.name, code: savedCode };
}

export async function saveAiAnswer(storage, q, result, { course, model } = {}) {
  if (!storage || !q || !result || !Array.isArray(q.options)) return null;
  const optionTexts = q.options.map(opt => opt.text);
  const keys = computeKeys({ prompt: q.question, questionType: q.questionType, optionTexts });
  if (!keys) return null;

  const labelToText = new Map(q.options.map(opt => [opt.label.toUpperCase(), opt.text]));
  const answerTexts = (Array.isArray(result.answer) ? result.answer : [])
    .map(label => labelToText.get(String(label || '').trim().toUpperCase()))
    .filter(Boolean);
  if (answerTexts.length === 0) return null;

  return serialize(async () => {
    const effectiveCourse = await resolveCourseWithSavedCode(storage, course);
    const res = await storage.get([keys.key]);
    const rawExisting = res?.[keys.key];
    const existing = isMatchingEntry(rawExisting, q.question, q.questionType, optionTexts) ? rawExisting : null;
    const now = Date.now();
    const answerSetKey = normalizedSetKey(answerTexts);

    if (existing) {
      const wrongAnswers = Array.isArray(existing.wrongAnswers) ? existing.wrongAnswers : [];
      const wrongSetKeys = new Set(wrongAnswers.map(normalizedSetKey));
      const nextCourse = mergeCourse(existing.course, effectiveCourse);

      if (PROTECTED_STATUSES.has(existing.status)) {
        if (courseChanged(existing.course, nextCourse)) {
          const updated = { ...existing, course: nextCourse };
          await storage.set({ [keys.key]: updated });
          return updated;
        }
        return existing;
      }

      if (wrongSetKeys.has(answerSetKey)) {
        if (courseChanged(existing.course, nextCourse)) {
          const updated = { ...existing, course: nextCourse };
          await storage.set({ [keys.key]: updated });
          return updated;
        }
        return existing;
      }

      const updated = {
        ...existing,
        v: 1,
        key: keys.key,
        promptHash: keys.promptHash,
        course: nextCourse,
        answers: answerTexts,
        status: 'ai',
        wrongAnswers,
        explanation: typeof result.explanation === 'string' ? result.explanation.trim().slice(0, 5000) : '',
        confidence: typeof result.confidence === 'number' && Number.isFinite(result.confidence) ? result.confidence : null,
        model: typeof model === 'string' ? model.trim().slice(0, 200) : '',
        source: 'ai',
        updatedAt: now
      };
      await storage.set({ [keys.key]: updated });
      return updated;
    }

    const created = {
      v: 1,
      key: keys.key,
      promptHash: keys.promptHash,
      course: normalizeCourse(effectiveCourse),
      questionType: q.questionType,
      prompt: q.question.trim(),
      options: optionTexts,
      answers: answerTexts,
      status: 'ai',
      wrongAnswers: [],
      explanation: typeof result.explanation === 'string' ? result.explanation.trim().slice(0, 5000) : '',
      confidence: typeof result.confidence === 'number' && Number.isFinite(result.confidence) ? result.confidence : null,
      model: typeof model === 'string' ? model.trim().slice(0, 200) : '',
      source: 'ai',
      createdAt: now,
      updatedAt: now,
      hits: 0
    };
    await storage.set({ [keys.key]: created });
    return created;
  });
}

export async function recordFeedback(storage, payload) {
  if (!storage || !payload || typeof payload !== 'object') return { recorded: false };
  const { prompt, questionType, options, selected, verdict, course } = payload;
  if (verdict !== 'correct' && verdict !== 'incorrect') return { recorded: false };
  if (!Array.isArray(options) || !Array.isArray(selected) || selected.length === 0) {
    return { recorded: false };
  }
  const keys = computeKeys({ prompt, questionType, optionTexts: options });
  if (!keys) return { recorded: false };

  const currentSelected = dedupeTexts(selected, options);
  if (currentSelected.length === 0) return { recorded: false };
  if (questionType === 'multiple_choice' && currentSelected.length !== 1) {
    return { recorded: false };
  }

  return serialize(async () => {
    const exactRes = await storage.get([keys.key]);
    let matchedEntry = exactRes?.[keys.key];
    let targetKey = keys.key;
    let mappedSelected = currentSelected;

    if (!isMatchingEntry(matchedEntry, prompt, questionType, options)) {
      matchedEntry = null;
      const allEntries = await getAllBankEntries(storage);
      for (const candidate of allEntries) {
        if (candidate.promptHash !== keys.promptHash) continue;
        if (candidate.questionType !== questionType) continue;
        if (!Array.isArray(candidate.options) || candidate.options.length !== options.length) continue;
        const assignment = matchOptionsByPrefix(candidate.options, options);
        if (!assignment) continue;

        const currIdxToStoredText = new Map();
        candidate.options.forEach((storedOpt, sIdx) => {
          currIdxToStoredText.set(assignment[sIdx], storedOpt);
        });
        const currNormToIdx = new Map(options.map((opt, idx) => [normalizeForKey(opt), idx]));
        const mapped = [];
        let ok = true;
        for (const sel of currentSelected) {
          const cIdx = currNormToIdx.get(normalizeForKey(sel));
          const storedOpt = cIdx !== undefined ? currIdxToStoredText.get(cIdx) : null;
          if (!storedOpt) {
            ok = false;
            break;
          }
          mapped.push(storedOpt);
        }
        if (ok && mapped.length > 0) {
          matchedEntry = candidate;
          targetKey = candidate.key;
          mappedSelected = mapped;
          break;
        }
      }
    }

    if (verdict === 'incorrect') {
      const existingAnswers = Array.isArray(matchedEntry?.answers) ? matchedEntry.answers : [];
      const matchesStored = existingAnswers.length > 0
        && normalizedSetKey(existingAnswers) === normalizedSetKey(mappedSelected);
      const shouldRemove = Boolean(
        matchedEntry
        && (matchesStored || !PROTECTED_STATUSES.has(matchedEntry.status) || matchedEntry.status === 'inferred')
      );
      let deleted = false;
      if (shouldRemove && typeof storage.remove === 'function') {
        await storage.remove([targetKey]);
        deleted = true;
      }
      return { recorded: false, removed: deleted, status: 'incorrect' };
    }

    const now = Date.now();
    const canonicalOptions = matchedEntry ? matchedEntry.options : options.map(opt => opt.trim());
    const answers = mappedSelected;
    const status = 'verified';
    const wrongAnswers = [];
    const source = 'feedback';

    const effectiveCourse = await resolveCourseWithSavedCode(storage, course);
    const entry = matchedEntry
      ? {
          ...matchedEntry,
          v: 1,
          key: targetKey,
          promptHash: matchedEntry.promptHash || keys.promptHash,
          course: mergeCourse(matchedEntry.course, effectiveCourse),
          answers,
          status,
          wrongAnswers,
          source,
          updatedAt: now
        }
      : {
          v: 1,
          key: targetKey,
          promptHash: keys.promptHash,
          course: normalizeCourse(effectiveCourse),
          questionType,
          prompt: prompt.trim(),
          options: canonicalOptions,
          answers,
          status,
          wrongAnswers,
          explanation: '',
          confidence: null,
          model: '',
          source,
          createdAt: now,
          updatedAt: now,
          hits: 0
        };

    await storage.set({ [targetKey]: entry });
    return { recorded: true, status: entry.status };
  });
}

export async function stats(storage) {
  const all = await storage.get(null);
  const codes = extractCourseCodesMap(all?.[COURSE_CODES_KEY]);
  const entries = [];
  if (all && typeof all === 'object') {
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(BANK_PREFIX)) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      entries.push({ ...value, key });
    }
  }
  let verified = 0;
  let ai = 0;
  let inferred = 0;
  let wrong = 0;
  const courseMap = new Map();

  for (const entry of entries) {
    if (entry.status === 'verified') verified++;
    else if (entry.status === 'ai') ai++;
    else if (entry.status === 'inferred') inferred++;
    else if (entry.status === 'wrong') wrong++;

    const course = normalizeCourse(entry.course);
    let bucket = courseMap.get(course.slug);
    if (!bucket) {
      bucket = {
        slug: course.slug,
        name: course.name,
        code: codes[course.slug] || course.code || '',
        total: 0,
        verified: 0
      };
      courseMap.set(course.slug, bucket);
    } else {
      if (course.slug !== 'unknown' && course.name !== prettifySlug(course.slug)) {
        bucket.name = course.name;
      }
      if (!bucket.code && course.code) {
        bucket.code = course.code;
      }
    }
    bucket.total++;
    if (entry.status === 'verified') bucket.verified++;
  }

  const courses = [...courseMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return {
    total: entries.length,
    verified,
    ai,
    inferred,
    wrong,
    courses
  };
}

export async function listEntries(storage, { course, query, status, limit = 200 } = {}) {
  const all = await getAllBankEntries(storage);
  const courseFilter = typeof course === 'string' && course && course !== 'all' ? course : '';
  const courseFilterLower = courseFilter.toLowerCase();
  const statusFilter = typeof status === 'string' && status && status !== 'all' ? status : '';
  const queryNorm = typeof query === 'string' ? normalizeForKey(query) : '';

  const filtered = all.filter(entry => {
    const normCourse = normalizeCourse(entry.course);
    if (courseFilter) {
      const slugMatch = normCourse.slug === courseFilter;
      const codeMatch = Boolean(normCourse.code && normCourse.code.toLowerCase() === courseFilterLower);
      if (!slugMatch && !codeMatch) return false;
    }
    if (statusFilter && entry.status !== statusFilter) return false;
    if (queryNorm) {
      const promptMatch = normalizeForKey(entry.prompt).includes(queryNorm);
      const optionMatch = Array.isArray(entry.options) && entry.options.some(opt => normalizeForKey(opt).includes(queryNorm));
      const courseMatch = normalizeForKey(normCourse.name).includes(queryNorm) ||
        normalizeForKey(normCourse.slug).includes(queryNorm) ||
        Boolean(normCourse.code && normalizeForKey(normCourse.code).includes(queryNorm));
      if (!promptMatch && !optionMatch && !courseMatch) return false;
    }
    return true;
  });

  filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const clampedLimit = Math.max(0, Math.min(1000, Number(limit) || 200));
  return {
    total: filtered.length,
    entries: filtered.slice(0, clampedLimit)
  };
}

export async function exportBank(storage, { course } = {}) {
  const all = await getAllBankEntries(storage);
  const courseFilter = typeof course === 'string' && course && course !== 'all' ? course : '';
  const entries = (courseFilter
    ? all.filter(entry => normalizeCourse(entry.course).slug === courseFilter)
    : all)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  return {
    format: BANK_EXPORT_FORMAT,
    version: BANK_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    entries
  };
}

export async function importBank(storage, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('File JSON không đúng định dạng đối tượng.');
  }
  if (data.format !== BANK_EXPORT_FORMAT || data.version !== BANK_EXPORT_VERSION || !Array.isArray(data.entries)) {
    throw new Error('File JSON không phải định dạng ngân hàng câu hỏi hợp lệ.');
  }
  if (data.entries.length > MAX_IMPORT_ENTRIES) {
    throw new Error(`File vượt quá giới hạn tối đa ${MAX_IMPORT_ENTRIES} câu.`);
  }

  let skipped = 0;
  const sanitizedList = [];
  for (const raw of data.entries) {
    const clean = sanitizeBankEntry(raw);
    if (!clean) skipped++;
    else sanitizedList.push(clean);
  }

  if (sanitizedList.length === 0) {
    return { added: 0, updated: 0, skipped };
  }

  return serialize(async () => {
    const uniqueKeys = [...new Set(sanitizedList.map(entry => entry.key))];
    const stored = await storage.get([...uniqueKeys, COURSE_CODES_KEY]);
    const existingMap = new Map();
    const preexistingKeys = new Set();
    const courseCodes = extractCourseCodesMap(stored?.[COURSE_CODES_KEY]);
    let courseCodesChanged = false;

    for (const key of uniqueKeys) {
      const value = stored?.[key];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        existingMap.set(key, value);
        preexistingKeys.add(key);
      }
    }

    const touchedKeys = new Set();
    for (const incoming of sanitizedList) {
      if (incoming.course.slug !== 'unknown' && incoming.course.code && !courseCodes[incoming.course.slug]) {
        courseCodes[incoming.course.slug] = incoming.course.code;
        courseCodesChanged = true;
      }
      const existing = existingMap.get(incoming.key);
      if (!existing) {
        existingMap.set(incoming.key, incoming);
        touchedKeys.add(incoming.key);
        continue;
      }

      const incomingRank = STATUS_RANK[incoming.status] ?? 0;
      const existingRank = STATUS_RANK[existing.status] ?? 0;
      let unionWrong = Array.isArray(existing.wrongAnswers) ? [...existing.wrongAnswers] : [];
      for (const combo of incoming.wrongAnswers) {
        unionWrong = addWrongCombo(unionWrong, combo, existing.options || incoming.options);
      }

      const useIncoming = incomingRank > existingRank;
      let nextAnswers = useIncoming ? incoming.answers : (Array.isArray(existing.answers) ? existing.answers : []);
      let nextStatus = useIncoming ? incoming.status : (VALID_STATUSES.has(existing.status) ? existing.status : 'ai');
      const nextSource = useIncoming ? incoming.source : (VALID_SOURCES.has(existing.source) ? existing.source : 'import');

      const wrongKeySet = new Set(unionWrong.map(normalizedSetKey));
      if (nextAnswers.length > 0 && wrongKeySet.has(normalizedSetKey(nextAnswers))) {
        if (nextStatus === 'verified' || nextStatus === 'manual') {
          const answerKey = normalizedSetKey(nextAnswers);
          unionWrong = unionWrong.filter(combo => normalizedSetKey(combo) !== answerKey);
        } else {
          nextAnswers = [];
          nextStatus = 'wrong';
        }
      }

      const merged = {
        ...existing,
        v: 1,
        key: incoming.key,
        promptHash: incoming.promptHash,
        course: mergeCourse(existing.course, incoming.course),
        questionType: existing.questionType || incoming.questionType,
        prompt: existing.prompt || incoming.prompt,
        options: Array.isArray(existing.options) && existing.options.length > 0 ? existing.options : incoming.options,
        answers: nextAnswers,
        status: nextStatus,
        wrongAnswers: unionWrong,
        explanation: useIncoming ? (incoming.explanation || existing.explanation || '') : (existing.explanation || incoming.explanation || ''),
        confidence: useIncoming ? (incoming.confidence ?? existing.confidence ?? null) : (existing.confidence ?? incoming.confidence ?? null),
        model: useIncoming ? (incoming.model || existing.model || '') : (existing.model || incoming.model || ''),
        source: nextSource,
        createdAt: Math.min(existing.createdAt || incoming.createdAt, incoming.createdAt),
        updatedAt: Math.max(existing.updatedAt || incoming.updatedAt, incoming.updatedAt),
        hits: Math.max(existing.hits || 0, incoming.hits || 0)
      };

      existingMap.set(incoming.key, merged);
      touchedKeys.add(incoming.key);
    }

    const updates = {};
    let added = 0;
    let updated = 0;
    for (const key of touchedKeys) {
      updates[key] = existingMap.get(key);
      if (preexistingKeys.has(key)) updated++;
      else added++;
    }
    if (courseCodesChanged) {
      updates[COURSE_CODES_KEY] = courseCodes;
    }

    if (Object.keys(updates).length > 0) {
      await storage.set(updates);
    }
    return { added, updated, skipped };
  });
}

export async function clearBank(storage, { course } = {}) {
  const courseFilter = typeof course === 'string' && course && course !== 'all' ? course : '';
  return serialize(async () => {
    const all = await storage.get(null);
    if (!all || typeof all !== 'object') return { removed: 0 };
    const keysToRemove = Object.entries(all)
      .filter(([key, value]) => {
        if (!key.startsWith(BANK_PREFIX)) return false;
        if (!courseFilter) return true;
        return normalizeCourse(value?.course).slug === courseFilter;
      })
      .map(([key]) => key);
    if (keysToRemove.length > 0) {
      await storage.remove(keysToRemove);
    }
    return { removed: keysToRemove.length };
  });
}

export async function deleteEntry(storage, key) {
  if (typeof key !== 'string' || !key.startsWith(BANK_PREFIX)) {
    return { removed: 0 };
  }
  return serialize(async () => {
    const existing = await storage.get([key]);
    if (!existing?.[key]) return { removed: 0 };
    await storage.remove([key]);
    return { removed: 1 };
  });
}
