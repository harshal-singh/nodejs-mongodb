// Import panel: choose a file, upload it, then follow the worker thread's progress.
//
// While the import runs, a second loop pings /health four times a second. If the worker
// thread really keeps the main thread free, those pings stay fast: that is the proof.

import { $, api, h, num, fmtBytes, fmtMs, clear, createPoller } from './util.js';
import { refreshStats } from './status.js';

const MAX_BYTES = 50 * 1024 * 1024;
const JOB_KEY = 'importJob';

const el = {
  dropzone: $('#dropzone'),
  input: $('#file-input'),
  fileCard: $('#file-card'),
  fileName: $('#file-name'),
  fileMeta: $('#file-meta'),
  start: $('#start-import'),
  clear: $('#clear-file'),
  error: $('#import-error'),
  jobPill: $('#job-pill'),
  jobState: $('#job-state'),
  steps: { upload: $('#step-upload'), work: $('#step-work'), done: $('#step-done') },
  progress: $('.progress'),
  bar: $('#bar-fill'),
  caption: $('#bar-caption'),
  read: $('#st-read'),
  ok: $('#st-ok'),
  bad: $('#st-bad'),
  time: $('#st-time'),
  hbBars: $('#hb-bars'),
  hbText: $('#hb-text'),
  results: $('#import-results'),
  resultsBody: $('#results-body'),
  resultsTook: $('#results-took'),
  rejectedBlock: $('#rejected-block'),
  rejectedList: $('#rejected-list'),
};

// Names shown in the results table: what the import calls them -> the MongoDB collection.
const RESULT_ROWS = [
  ['agents', 'Agents', 'agents'],
  ['categories', 'Policy categories', 'lobs'],
  ['carriers', 'Carriers', 'carriers'],
  ['users', 'Users', 'users'],
  ['accounts', 'User accounts', 'user_accounts'],
  ['policies', 'Policies', 'policies'],
];

let file = null;
let estimatedRows = null;
let jobId = null;
let startedAt = null;
let running = false;

// ---------------------------------------------------------------------------
// Choosing a file
// ---------------------------------------------------------------------------

function showError(message) {
  el.error.textContent = message;
  el.error.hidden = !message;
}

async function chooseFile(chosen) {
  showError('');
  if (!chosen) return;
  const name = chosen.name.toLowerCase();
  if (!name.endsWith('.csv') && !name.endsWith('.xlsx')) {
    showError('Only .csv and .xlsx files can be imported.');
    return;
  }
  if (chosen.size > MAX_BYTES) {
    showError(`That file is ${fmtBytes(chosen.size)}. The limit is 50 MB.`);
    return;
  }

  file = chosen;
  estimatedRows = null;
  el.fileName.textContent = chosen.name;
  el.fileMeta.textContent = fmtBytes(chosen.size);
  el.fileCard.hidden = false;
  el.clear.hidden = false;
  el.dropzone.hidden = true;
  el.start.disabled = running;

  // For CSV, count lines in the browser so the progress bar can show a real percentage.
  if (name.endsWith('.csv') && chosen.size < 30 * 1024 * 1024) {
    const text = await chosen.text();
    const newlines = (text.match(/\n/g) || []).length;
    estimatedRows = Math.max(0, text.endsWith('\n') ? newlines - 1 : newlines);
    el.fileMeta.textContent = `${fmtBytes(chosen.size)} · about ${num(estimatedRows)} rows`;
  }
}

function resetFile() {
  file = null;
  el.input.value = '';
  el.fileCard.hidden = true;
  el.clear.hidden = true;
  el.dropzone.hidden = false;
  el.start.disabled = true;
  showError('');
}

el.input.addEventListener('change', () => chooseFile(el.input.files[0]));
el.clear.addEventListener('click', resetFile);
for (const type of ['dragenter', 'dragover']) {
  el.dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    el.dropzone.classList.add('is-over');
  });
}
for (const type of ['dragleave', 'drop']) {
  el.dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    el.dropzone.classList.remove('is-over');
  });
}
el.dropzone.addEventListener('drop', (e) => chooseFile(e.dataTransfer.files[0]));

// ---------------------------------------------------------------------------
// Heartbeat: is the API still answering while the worker thread is busy?
// ---------------------------------------------------------------------------

const BAR_COUNT = 40;
const pings = [];
let slowest = 0;
let totalPings = 0;

function renderHeartbeat(active) {
  clear(el.hbBars);
  for (let i = 0; i < BAR_COUNT; i++) {
    const ms = pings[pings.length - BAR_COUNT + i];
    if (ms === undefined) {
      el.hbBars.append(h('i', { class: 'is-idle', style: 'height: 12%' }));
      continue;
    }
    const kind = ms > 500 ? 'is-stalled' : ms > 100 ? 'is-slow' : '';
    el.hbBars.append(h('i', { class: kind, style: `height: ${Math.min(100, 12 + ms * 0.9)}%` }));
  }
  if (totalPings === 0) return;
  const last = pings[pings.length - 1];
  el.hbText.textContent = active
    ? `Last reply ${last} ms · slowest ${slowest} ms`
    : `Stayed responsive: slowest reply ${slowest} ms in ${num(totalPings)} checks`;
}

const heartbeat = createPoller(async () => {
  const t0 = performance.now();
  try {
    await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  } catch {
    /* a timeout is recorded as a very slow reply below */
  }
  const ms = Math.round(performance.now() - t0);
  pings.push(ms);
  totalPings += 1;
  slowest = Math.max(slowest, ms);
  renderHeartbeat(true);
}, 250);

renderHeartbeat(false);

// ---------------------------------------------------------------------------
// Rendering a job
// ---------------------------------------------------------------------------

function setStep(name, state) {
  el.steps[name].className = `steps__item${state ? ` is-${state}` : ''}`;
}

function setJobPill(kind, text, live = false) {
  el.jobPill.className = `pill pill--${kind}${live ? ' pill--live' : ''}`;
  el.jobState.textContent = text;
}

function setBar(percent, mode) {
  el.progress.className = `progress${mode ? ` is-${mode}` : ''}`;
  el.bar.style.width = `${percent}%`;
  el.progress.setAttribute('aria-valuenow', String(Math.round(percent)));
}

function renderCounts(progress) {
  el.read.textContent = num(progress.rowsRead);
  el.ok.textContent = num(progress.accepted);
  el.bad.textContent = num(progress.rejected);
}

function renderJob(job) {
  renderCounts(job.progress);
  const elapsed = (job.finishedAt ? new Date(job.finishedAt) : new Date()) - new Date(startedAt ?? job.startedAt);
  el.time.textContent = fmtMs(Math.max(0, elapsed));

  if (job.status === 'processing') {
    setJobPill('info', 'Importing', true);
    setStep('upload', 'done');
    setStep('work', 'active');
    setStep('done', '');
    if (estimatedRows) {
      // Never show 100 % before the server says so: the estimate can be off by a few rows.
      setBar(Math.min(99, (job.progress.rowsRead / estimatedRows) * 100), '');
      el.caption.textContent = `${num(job.progress.rowsRead)} of about ${num(estimatedRows)} rows`;
    } else {
      setBar(35, 'indeterminate');
      el.caption.textContent = `${num(job.progress.rowsRead)} rows read so far`;
    }
  } else if (job.status === 'completed') {
    setJobPill('good', 'Finished');
    setStep('upload', 'done');
    setStep('work', 'done');
    setStep('done', 'done');
    setBar(100, 'done');
    el.caption.textContent = `Done in ${fmtMs(job.summary.durationMs)}.`;
    renderResults(job.summary);
  } else {
    setJobPill('bad', 'Failed');
    setStep('upload', 'done');
    setStep('work', 'failed');
    setStep('done', '');
    setBar(100, 'failed');
    el.caption.textContent = job.error || 'The import failed.';
  }
}

function renderResults(summary) {
  el.results.hidden = false;
  el.resultsTook.textContent = `${num(summary.rowsRead)} rows in ${fmtMs(summary.durationMs)}`;
  clear(el.resultsBody);
  for (const [key, label, collection] of RESULT_ROWS) {
    el.resultsBody.append(
      h('tr', {},
        h('td', {}, h('span', { class: 'cell-main' }, label), h('span', { class: 'cell-sub mono' }, collection)),
        h('td', { class: 'num' }, num(summary.created?.[key] ?? 0)),
        h('td', { class: 'num' }, num(summary.matched?.[key] ?? 0))
      )
    );
  }

  const samples = summary.rejectedSamples || [];
  el.rejectedBlock.hidden = samples.length === 0;
  clear(el.rejectedList);
  for (const s of samples) el.rejectedList.append(h('li', {}, h('b', {}, `row ${s.row}`), s.reason));
}

// ---------------------------------------------------------------------------
// Running an import
// ---------------------------------------------------------------------------

function finish() {
  running = false;
  heartbeat.stop();
  renderHeartbeat(false);
  el.start.disabled = !file;
  el.clear.disabled = false;
  sessionStorage.removeItem(JOB_KEY);
  refreshStats();
}

const jobPoller = createPoller(async () => {
  let job;
  try {
    job = await api(`/api/upload/${jobId}`, { timeoutMs: 4000 });
  } catch (err) {
    if (err.status === 404) {
      // Jobs live in the server's memory, so a restart forgets them.
      jobPoller.stop();
      setJobPill('bad', 'Status lost');
      setStep('work', 'failed');
      setBar(100, 'failed');
      el.caption.textContent = 'The server restarted, so this import was interrupted. Uploading the same file again is safe.';
      finish();
    } else {
      el.caption.textContent = 'Waiting for the server to answer…';
    }
    return;
  }
  renderJob(job);
  if (job.status !== 'processing') {
    jobPoller.stop();
    finish();
  }
}, 400);

function beginFollowing(id, since) {
  jobId = id;
  startedAt = since;
  running = true;
  sessionStorage.setItem(JOB_KEY, id);
  el.results.hidden = true;
  pings.length = 0;
  slowest = 0;
  totalPings = 0;
  el.start.disabled = true;
  heartbeat.start();
  jobPoller.start();
}

async function startImport() {
  if (!file || running) return;
  showError('');
  el.start.disabled = true;
  setJobPill('info', 'Uploading', true);
  setStep('upload', 'active');
  setStep('work', '');
  setStep('done', '');
  setBar(35, 'indeterminate');
  el.caption.textContent = `Sending ${file.name}…`;
  renderCounts({ rowsRead: 0, accepted: 0, rejected: 0 });

  const form = new FormData();
  form.append('file', file);
  try {
    const { jobId: id } = await api('/api/upload', { method: 'POST', body: form, timeoutMs: 120000 });
    beginFollowing(id, Date.now());
  } catch (err) {
    showError(err.message);
    setJobPill('bad', 'Not started');
    setStep('upload', 'failed');
    setBar(0, '');
    el.caption.textContent = 'Nothing was imported.';
    el.start.disabled = false;
  }
}

el.start.addEventListener('click', startImport);

// If the page is reloaded mid-import, pick the job up again.
export async function resumeImport() {
  const saved = sessionStorage.getItem(JOB_KEY);
  if (!saved) return;
  try {
    const job = await api(`/api/upload/${saved}`, { timeoutMs: 4000 });
    startedAt = job.startedAt;
    renderJob(job);
    if (job.status === 'processing') beginFollowing(saved, job.startedAt);
    else sessionStorage.removeItem(JOB_KEY);
  } catch {
    sessionStorage.removeItem(JOB_KEY);
  }
}
