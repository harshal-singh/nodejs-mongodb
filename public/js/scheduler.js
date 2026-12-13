// Scheduler panel: POST /api/schedule, then watch the job queue and the messages collection.

import { $, api, h, clear, createPoller, fmtDateTime, fmtClock, fmtMs, countdown, pill } from './util.js';
import { refreshStats } from './status.js';

const el = {
  form: $('#sched-form'),
  message: $('#sch-message'),
  count: $('#sch-count'),
  day: $('#sch-day'),
  time: $('#sch-time'),
  tz: $('#sch-tz'),
  tzList: $('#tz-list'),
  clock: $('#sch-clock'),
  submit: $('#sch-submit'),
  feedback: $('#sch-feedback'),
  jobs: $('#job-list'),
  delivered: $('#delivered-list'),
};

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// ---------------------------------------------------------------------------
// Form helpers
// ---------------------------------------------------------------------------

const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Asia/Kolkata', 'America/New_York', 'Europe/London'];
if (!zones.includes('UTC')) zones.unshift('UTC');
for (const zone of zones) el.tzList.append(h('option', { value: zone }));
el.tz.value = browserZone;

/** The calendar day and clock time a moment has in a given time zone. */
function partsIn(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function setFeedback(kind, text) {
  el.feedback.hidden = !text;
  el.feedback.className = `form-feedback form-feedback--${kind}`;
  el.feedback.textContent = text;
}

function pickOffset(seconds) {
  try {
    const { day, time } = partsIn(new Date(Date.now() + seconds * 1000), el.tz.value.trim() || browserZone);
    el.day.value = day;
    el.time.value = time;
    setFeedback('good', '');
  } catch {
    setFeedback('bad', `“${el.tz.value}” is not a time zone name. Pick one from the list, such as Asia/Kolkata.`);
  }
}

// Once the user edits the day or time themselves, stop refreshing the suggested defaults.
let touched = false;
for (const input of [el.day, el.time]) input.addEventListener('input', () => (touched = true));

document.querySelectorAll('[data-offset]').forEach((button) =>
  button.addEventListener('click', () => {
    touched = false; // a quick pick is a suggestion, not a hand-typed value
    pickOffset(Number(button.dataset.offset));
  })
);
el.tz.addEventListener('change', () => {
  touched = false;
  pickOffset(60);
});
el.message.addEventListener('input', () => {
  el.count.textContent = `${el.message.value.length} / 1000`;
});

function tickClock() {
  try {
    el.clock.textContent = `Now in ${el.tz.value.trim() || browserZone}: ${fmtClock(new Date(), el.tz.value.trim() || browserZone)}`;
  } catch {
    el.clock.textContent = 'Unknown time zone';
  }
}

el.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!el.message.value.trim()) {
    setFeedback('bad', 'Write a message first.');
    el.message.focus();
    return;
  }
  el.submit.disabled = true;
  try {
    const job = await api('/api/schedule', {
      method: 'POST',
      body: { message: el.message.value, day: el.day.value, time: el.time.value, timezone: el.tz.value.trim() },
    });
    setFeedback('good', `Saved. It will be inserted at ${fmtDateTime(job.runAt, job.timezone)} (${job.timezone}).`);
    el.message.value = '';
    el.count.textContent = '0 / 1000';
    touched = false; // next time, suggest a fresh time again
    await Promise.all([pollJobs(), refreshStats()]);
  } catch (err) {
    setFeedback('bad', err.message);
  } finally {
    el.submit.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Live lists
// ---------------------------------------------------------------------------

const STATUS = {
  pending: ['info', 'Pending'],
  processing: ['warn', 'Processing'],
  done: ['good', 'Done'],
  failed: ['bad', 'Failed'],
};

const seenJobs = new Map(); // id -> status, to flash only what changed
let jobsLoaded = false;
const seenMessages = new Set();
let messagesLoaded = false;

function jobRow(job) {
  const [kind, label] = STATUS[job.status] ?? ['neutral', job.status];
  const changed = jobsLoaded && seenJobs.get(job.id) !== job.status;

  let aside;
  if (job.status === 'pending') aside = h('span', { 'data-run-at': job.runAt }, countdown(new Date(job.runAt) - Date.now()));
  else if (job.status === 'processing') aside = h('span', {}, 'inserting…');
  else if (job.status === 'done') aside = h('span', { class: 'delay', title: 'How long after the scheduled moment the message was inserted' }, `+${fmtMs(Math.max(0, new Date(job.processedAt) - new Date(job.runAt)))}`);
  else aside = h('span', {}, 'gave up');

  const subs = [h('span', { class: 'row__sub' }, `${fmtDateTime(job.runAt, job.timezone)} · ${job.timezone}`)];
  if (job.attempts > 1 || job.lastError) subs.push(h('span', { class: `row__sub${job.lastError ? ' is-bad' : ''}` }, job.lastError ? `Attempt ${job.attempts}: ${job.lastError}` : `Attempt ${job.attempts}`));

  return h('li', { class: `row${changed ? ' is-new' : ''}` },
    pill(kind, label, { live: job.status === 'processing' }),
    h('div', { class: 'row__main' }, h('span', { class: 'row__msg' }, job.message), subs),
    h('div', { class: 'row__aside' }, aside)
  );
}

function messageRow(msg) {
  const isNew = messagesLoaded && !seenMessages.has(msg.id);
  const local = (iso) => fmtClock(new Date(iso));
  return h('li', { class: `row${isNew ? ' is-new' : ''}` },
    pill('good', 'Inserted'),
    h('div', { class: 'row__main' },
      h('span', { class: 'row__msg' }, msg.message),
      h('span', { class: 'row__sub' }, `due ${local(msg.scheduledFor)} · inserted ${local(msg.insertedAt)} (your clock)`)),
    h('div', { class: 'row__aside' }, h('span', { class: 'delay', title: 'Delay after the scheduled moment' }, `+${fmtMs(Math.max(0, msg.delayMs ?? 0))}`))
  );
}

async function pollJobs() {
  try {
    const { data } = await api('/api/schedule?limit=8', { timeoutMs: 4000 });
    clear(el.jobs);
    if (data.length === 0) el.jobs.append(h('li', { class: 'row-empty' }, 'No jobs yet. Use “In 30 seconds” and Schedule message to create one.'));
    for (const job of data) el.jobs.append(jobRow(job));
    for (const job of data) seenJobs.set(job.id, job.status);
    jobsLoaded = true;
  } catch {
    /* keep what is on screen while the server is away */
  }
}

async function pollDelivered() {
  try {
    const { data } = await api('/api/schedule/delivered?limit=8', { timeoutMs: 4000 });
    clear(el.delivered);
    if (data.length === 0) el.delivered.append(h('li', { class: 'row-empty' }, 'Nothing has been inserted yet.'));
    for (const msg of data) el.delivered.append(messageRow(msg));
    for (const msg of data) seenMessages.add(msg.id);
    messagesLoaded = true;
  } catch {
    /* same */
  }
}

const jobsPoller = createPoller(pollJobs, 1000);
const deliveredPoller = createPoller(pollDelivered, 1000);

// Countdowns tick four times a second without asking the server.
let ticker = null;
function startTicker() {
  ticker = setInterval(() => {
    tickClock();
    document.querySelectorAll('[data-run-at]').forEach((node) => {
      node.textContent = countdown(new Date(node.dataset.runAt) - Date.now());
    });
  }, 250);
}

export function showScheduler() {
  if (!touched) pickOffset(60); // a form that opens ready to submit must not be minutes out of date
  jobsPoller.start();
  deliveredPoller.start();
  if (!ticker) startTicker();
  tickClock();
}

export function hideScheduler() {
  jobsPoller.stop();
  deliveredPoller.stop();
  clearInterval(ticker);
  ticker = null;
}

export function initScheduler() {
  pickOffset(60); // the form opens ready to submit
}
