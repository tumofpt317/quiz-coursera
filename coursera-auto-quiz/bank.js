const STATUS_META = {
  verified: { label: 'Đã xác nhận', className: 'badge-verified' },
  ai: { label: 'AI', className: 'badge-ai' },
  inferred: { label: 'Suy luận', className: 'badge-inferred' },
  manual: { label: 'Thủ công', className: 'badge-manual' },
  wrong: { label: 'Sai – sẽ hỏi lại AI', className: 'badge-wrong' }
};

const ui = {
  statTotal: document.getElementById('statTotal'),
  statVerified: document.getElementById('statVerified'),
  statAi: document.getElementById('statAi'),
  statWrong: document.getElementById('statWrong'),
  statCourses: document.getElementById('statCourses'),
  courseFilter: document.getElementById('courseFilter'),
  searchInput: document.getElementById('searchInput'),
  statusFilter: document.getElementById('statusFilter'),
  exportBtn: document.getElementById('exportBtn'),
  importBtn: document.getElementById('importBtn'),
  importFile: document.getElementById('importFile'),
  clearCourseBtn: document.getElementById('clearCourseBtn'),
  clearAllBtn: document.getElementById('clearAllBtn'),
  statusMessage: document.getElementById('statusMessage'),
  listCount: document.getElementById('listCount'),
  entriesList: document.getElementById('entriesList'),
  emptyState: document.getElementById('emptyState')
};

let searchTimer = null;
let lastStatsCourses = [];

function backgroundRequest(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error('Không liên lạc được background. Hãy Reload extension tại chrome://extensions rồi tải lại trang này.'));
      } else if (!response?.success) {
        reject(new Error(response?.error || 'Không thể xử lý yêu cầu.'));
      } else {
        resolve(response.data);
      }
    });
  });
}

function showStatus(text, kind = '') {
  ui.statusMessage.textContent = text;
  ui.statusMessage.className = `status-message${kind ? ` ${kind}` : ''}`;
  ui.statusMessage.classList.toggle('hidden', !text);
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function renderStats(stats) {
  ui.statTotal.textContent = String(stats.total || 0);
  ui.statVerified.textContent = String(stats.verified || 0);
  ui.statAi.textContent = String((stats.ai || 0) + (stats.inferred || 0));
  ui.statWrong.textContent = String(stats.wrong || 0);
  const courses = Array.isArray(stats.courses) ? stats.courses : [];
  lastStatsCourses = courses;
  ui.statCourses.textContent = String(courses.length);

  const selectedCourse = ui.courseFilter.value;
  ui.courseFilter.replaceChildren();
  const allOption = document.createElement('option');
  allOption.value = '';
  allOption.textContent = 'Tất cả môn';
  ui.courseFilter.appendChild(allOption);

  let foundSelected = false;
  for (const course of courses) {
    const option = document.createElement('option');
    option.value = course.slug;
    option.textContent = `${course.code ? `[${course.code}] ` : ''}${course.name} (${course.total})`;
    if (course.slug === selectedCourse) foundSelected = true;
    ui.courseFilter.appendChild(option);
  }
  ui.courseFilter.value = foundSelected ? selectedCourse : '';
  ui.clearCourseBtn.disabled = !ui.courseFilter.value;
  ui.clearAllBtn.disabled = !stats.total;
}

function renderEntries(result) {
  const entries = Array.isArray(result?.entries) ? result.entries : [];
  const total = Number(result?.total) || 0;
  ui.listCount.textContent = total > entries.length
    ? `Hiển thị ${entries.length} / ${total} câu hỏi`
    : `${total} câu hỏi`;

  ui.entriesList.replaceChildren();
  ui.emptyState.classList.toggle('hidden', entries.length > 0);

  for (const entry of entries) {
    const card = document.createElement('article');
    card.className = 'entry-card';

    const top = document.createElement('div');
    top.className = 'entry-top';

    const badges = document.createElement('div');
    badges.className = 'entry-badges';

    const courseBadge = document.createElement('span');
    courseBadge.className = 'badge badge-course';
    courseBadge.textContent = entry.course?.code || entry.course?.name || 'Không rõ môn';
    if (entry.course?.name) courseBadge.title = entry.course.name;

    const statusMeta = STATUS_META[entry.status] || STATUS_META.ai;
    const statusBadge = document.createElement('span');
    statusBadge.className = `badge ${statusMeta.className}`;
    statusBadge.textContent = statusMeta.label;

    const meta = document.createElement('span');
    meta.className = 'entry-meta';
    const hits = Number(entry.hits) || 0;
    const updated = entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('vi-VN') : '';
    meta.textContent = `${hits} lần dùng lại${updated ? ` · ${updated}` : ''}`;

    badges.append(courseBadge, statusBadge, meta);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-danger-outline btn-small';
    deleteBtn.textContent = 'Xoá';
    deleteBtn.addEventListener('click', () => handleDelete(entry.key));

    top.append(badges, deleteBtn);

    const prompt = document.createElement('div');
    prompt.className = 'entry-prompt';
    prompt.textContent = entry.prompt || '';

    const answerSet = new Set((Array.isArray(entry.answers) ? entry.answers : []).map(normalizeText));
    const optionsList = document.createElement('ul');
    optionsList.className = 'entry-options';

    for (const optText of Array.isArray(entry.options) ? entry.options : []) {
      const li = document.createElement('li');
      const isAnswer = answerSet.has(normalizeText(optText));
      li.className = `entry-option${isAnswer ? ' is-answer' : ''}`;

      const mark = document.createElement('span');
      mark.className = 'option-mark';
      mark.textContent = isAnswer ? '✓' : '·';

      const text = document.createElement('span');
      text.textContent = optText;

      li.append(mark, text);
      optionsList.appendChild(li);
    }

    card.append(top, prompt, optionsList);
    ui.entriesList.appendChild(card);
  }
}

async function refresh() {
  try {
    const stats = await backgroundRequest({ action: 'BANK_STATS' });
    renderStats(stats);
    ui.clearCourseBtn.disabled = !ui.courseFilter.value;
    const list = await backgroundRequest({
      action: 'BANK_LIST',
      filter: {
        course: ui.courseFilter.value,
        query: ui.searchInput.value,
        status: ui.statusFilter.value,
        limit: 200
      }
    });
    renderEntries(list);
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function handleDelete(key) {
  try {
    await backgroundRequest({ action: 'BANK_DELETE', key });
    showStatus('Đã xoá câu hỏi khỏi ngân hàng.', 'success');
    await refresh();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function handleExport() {
  try {
    const course = ui.courseFilter.value;
    const data = await backgroundRequest({ action: 'BANK_EXPORT', filter: { course } });
    const count = Array.isArray(data.entries) ? data.entries.length : 0;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const selectedCourse = lastStatsCourses.find(c => c.slug === course);
    const safeCode = selectedCourse?.code ? selectedCourse.code.replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const date = new Date().toISOString().slice(0, 10);
    link.download = safeCode ? `question-bank-${safeCode}-${date}.json` : `question-bank-${date}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus(`Đã xuất ${count} câu hỏi ra file JSON.`, 'success');
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function handleImportFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('File không phải JSON hợp lệ.');
    }
    const result = await backgroundRequest({ action: 'BANK_IMPORT', data: parsed });
    showStatus(
      `Nhập hoàn tất: thêm ${result.added} câu, cập nhật ${result.updated} câu, bỏ qua ${result.skipped} câu.`,
      result.skipped > 0 ? 'warning' : 'success'
    );
    await refresh();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function handleClearCourse() {
  const course = ui.courseFilter.value;
  if (!course) return;
  const label = ui.courseFilter.selectedOptions?.[0]?.textContent || course;
  if (!window.confirm(`Xoá toàn bộ câu hỏi của môn "${label}"?`)) return;
  try {
    const result = await backgroundRequest({ action: 'BANK_CLEAR', filter: { course } });
    showStatus(`Đã xoá ${result.removed} câu hỏi của môn đã chọn.`, 'success');
    await refresh();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function handleClearAll() {
  if (!window.confirm('Xoá toàn bộ ngân hàng câu hỏi trên máy này? Hành động này không thể hoàn tác.')) return;
  try {
    const result = await backgroundRequest({ action: 'BANK_CLEAR', filter: {} });
    showStatus(`Đã xoá toàn bộ ${result.removed} câu hỏi.`, 'success');
    await refresh();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

ui.courseFilter.addEventListener('change', () => {
  ui.clearCourseBtn.disabled = !ui.courseFilter.value;
  refresh();
});
ui.statusFilter.addEventListener('change', refresh);
ui.searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 180);
});
ui.exportBtn.addEventListener('click', handleExport);
ui.importBtn.addEventListener('click', () => ui.importFile.click());
ui.importFile.addEventListener('change', handleImportFile);
ui.clearCourseBtn.addEventListener('click', handleClearCourse);
ui.clearAllBtn.addEventListener('click', handleClearAll);

refresh();
