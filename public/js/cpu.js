// CPU panel: live chart, restart-rule status, a "try it" control and an event log.
// Data comes from status.js (one request a second); this file only draws and explains it.

import { $, api, h, fmtMs, fmtClock, clear, cssVar, withAlpha } from './util.js';
import { on, store } from './state.js';

const el = {
  banner: $('#cpu-banner'),
  canvas: $('#cpu-chart'),
  legendPrimary: $('#legend-primary'),
  legendSecondary: $('#legend-secondary'),
  process: $('#t-process'),
  system: $('#t-system'),
  avg: $('#t-avg'),
  mem: $('#t-mem'),
  rulePill: $('#rule-pill'),
  ruleState: $('#rule-state'),
  ruleText: $('#rule-text'),
  pips: $('#pips'),
  pipsCaption: $('#pips-caption'),
  grace: $('#grace-text'),
  burnMode: $('#burn-mode'),
  burnSeconds: $('#burn-seconds'),
  burnBtn: $('#burn-btn'),
  burnNote: $('#burn-note'),
  log: $('#event-log'),
};

let visible = false;
let hoverIndex = null;
let breachShown = 0;

// ---------------------------------------------------------------------------
// Event log
// ---------------------------------------------------------------------------

function logEvent(kind, text) {
  el.log.prepend(h('li', { class: `is-${kind}` }, h('time', {}, fmtClock(new Date())), h('i'), h('span', {}, text)));
  while (el.log.children.length > 40) el.log.lastChild.remove();
}

on('connected', (snap) => logEvent('info', `Connected. This server process has been restarted ${snap.restart.count} ${snap.restart.count === 1 ? 'time' : 'times'}.`));
on('offline', () => logEvent('bad', 'The server stopped responding.'));
on('online', ({ downtimeMs, restarted, restart }) => {
  breachShown = 0; // a new process starts with an empty history
  logEvent(
    restarted ? 'good' : 'info',
    restarted
      ? `Back after ${fmtMs(downtimeMs)}. Restart number ${restart.count}. Reason: ${restart.lastReason ?? 'not recorded'}.`
      : `The server answers again after ${fmtMs(downtimeMs)}.`
  );
});

// ---------------------------------------------------------------------------
// Numbers derived from a snapshot
// ---------------------------------------------------------------------------

const metricKey = (snap) => (snap.limit.metric === 'system' ? 'systemPercent' : 'processPercent');

function consecutiveBreaches(snap) {
  const key = metricKey(snap);
  let n = 0;
  for (let i = snap.history.length - 1; i >= 0 && snap.history[i][key] >= snap.limit.percent; i--) n++;
  return n;
}

const pct = (v) => (v === null || v === undefined ? '–' : `${v.toFixed(1)} %`);

/** @param {object | null} snap  @param {boolean} [announce]  write to the event log (off for a stale snapshot) */
function render(snap, announce = true) {
  if (!snap) return;
  const key = metricKey(snap);
  const limit = snap.limit;
  const latest = snap.latest;
  const breaches = consecutiveBreaches(snap);

  // Legend names the series the rule uses first.
  el.legendPrimary.textContent = limit.metric === 'system' ? 'Whole machine (rule)' : 'Process, % of one core (rule)';
  el.legendSecondary.textContent = limit.metric === 'system' ? 'Process' : 'Whole machine';

  // Tiles
  el.process.textContent = pct(latest?.processPercent);
  el.system.textContent = pct(latest?.systemPercent);
  el.avg.textContent = pct(snap.average[key]);
  el.mem.textContent = latest ? `${latest.rssMb.toFixed(0)} MB` : '–';
  el.process.parentElement.classList.toggle('is-hot', limit.metric === 'process' && (latest?.processPercent ?? 0) >= limit.percent);
  el.system.parentElement.classList.toggle('is-hot', limit.metric === 'system' && (latest?.systemPercent ?? 0) >= limit.percent);

  // Rule card
  const what = limit.metric === 'system' ? 'whole-machine' : 'process';
  el.ruleText.textContent = `Restart when ${what} CPU is at or above ${limit.percent} % for ${limit.samplesInARow} samples in a row. One sample is taken every ${fmtMs(limit.intervalMs)}.`;

  if (el.pips.children.length !== limit.samplesInARow) {
    clear(el.pips);
    for (let i = 0; i < limit.samplesInARow; i++) el.pips.append(h('span', { class: 'pip' }));
  }
  [...el.pips.children].forEach((pip, i) => pip.classList.toggle('is-on', i < breaches));
  el.pipsCaption.textContent = `${Math.min(breaches, limit.samplesInARow)} of ${limit.samplesInARow} samples over the limit`;

  const uptimeMs = snap.uptimeSeconds * 1000;
  const inGrace = uptimeMs < limit.graceMs;
  if (!snap.restart.supervised) setRule('warn', 'Not supervised');
  else if (!store.online) setRule('bad', 'Restarting');
  else if (breaches >= limit.samplesInARow) setRule('bad', 'Limit reached');
  else if (inGrace) setRule('info', 'Start-up grace');
  else setRule('good', 'Watching');

  el.grace.textContent = inGrace
    ? `Start-up grace: CPU is ignored for the first ${fmtMs(limit.graceMs)} after each start. ${fmtMs(limit.graceMs - uptimeMs)} left.`
    : `Start-up grace of ${fmtMs(limit.graceMs)} is over, so the rule is active.`;

  // Log a line when the number of high samples changes (never for a snapshot that is no longer fresh).
  if (announce && breaches !== breachShown) {
    if (breaches > 0 && breaches < limit.samplesInARow) logEvent('warn', `CPU at or above ${limit.percent} %: ${breaches} of ${limit.samplesInARow} samples.`);
    if (breaches >= limit.samplesInARow) logEvent('bad', `Limit reached after ${limit.samplesInARow} samples. The supervisor restarts the server now.`);
    breachShown = breaches;
  }

  renderBanner(snap);
  renderBurnState(snap);
  el.canvas.setAttribute('aria-label', `CPU usage over the last minute. Now ${pct(latest?.[key])}, limit ${limit.percent} %.`);
}

function setRule(kind, text) {
  el.rulePill.className = `pill pill--${kind}`;
  el.ruleState.textContent = text;
}

function renderBanner(snap) {
  let text = '';
  if (!store.online) text = 'The server is not answering. If it was started with npm start, the supervisor is bringing up a new process.';
  else if (!snap.restart.supervised) text = 'This server was started without the supervisor, so nothing can restart it. Stop it and run npm start.';
  el.banner.hidden = !text;
  el.banner.textContent = text;
}

function renderBurnState(snap) {
  const canBurn = store.online && snap.restart.supervised;
  el.burnBtn.disabled = !canBurn;
  if (burnArmed) return; // leave the "confirm" text alone
  el.burnNote.textContent = canBurn ? '' : 'Available when the server runs under the supervisor (npm start).';
}

on('cpu', (snap) => {
  render(snap ?? store.cpu, store.online);
  draw();
});

// ---------------------------------------------------------------------------
// "Try it"
// ---------------------------------------------------------------------------

let burnArmed = null;

function disarm() {
  clearTimeout(burnArmed);
  burnArmed = null;
  el.burnBtn.textContent = 'Push CPU over the limit';
}

el.burnBtn.addEventListener('click', async () => {
  if (!burnArmed) {
    el.burnBtn.textContent = 'Click again to confirm';
    el.burnNote.textContent = 'This restarts the server.';
    burnArmed = setTimeout(() => {
      disarm();
      el.burnNote.textContent = '';
    }, 3500);
    return;
  }
  disarm();

  const mode = el.burnMode.value;
  const seconds = Math.max(5, Math.min(60, Number(el.burnSeconds.value) || 20));
  el.burnNote.textContent = '';
  try {
    await api(`/api/metrics/debug/burn-cpu?seconds=${seconds}&mode=${mode}`, { method: 'POST' });
    logEvent(
      'info',
      mode === 'thread'
        ? `Load started: a worker thread burns CPU for ${seconds} s.`
        : `Main thread frozen for ${seconds} s. It cannot report CPU, so the supervisor restarts it after 5 s of silence.`
    );
  } catch (err) {
    el.burnNote.textContent = err.status === 404 ? 'This route is off. Set ENABLE_DEBUG_ROUTES=true and restart.' : err.message;
  }
});

// ---------------------------------------------------------------------------
// Chart (canvas, drawn by hand: no library)
// ---------------------------------------------------------------------------

const PAD = { l: 46, r: 88, t: 14, b: 28 };

/** On a phone the right margin (it holds the "70 % limit" label) shrinks so the plot keeps its width. */
let narrow = false;
function syncPad(width) {
  narrow = width < 460;
  PAD.l = narrow ? 38 : 46;
  PAD.r = narrow ? 44 : 88;
}

function draw() {
  if (!visible) return;
  const box = el.canvas.parentElement.getBoundingClientRect();
  const W = Math.floor(box.width);
  const H = Math.floor(box.height);
  if (!W || !H) return;
  syncPad(W);

  const dpr = window.devicePixelRatio || 1;
  if (el.canvas.width !== W * dpr || el.canvas.height !== H * dpr) {
    el.canvas.width = W * dpr;
    el.canvas.height = H * dpr;
  }
  const ctx = el.canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const col = {
    ink: cssVar('--ink'), ink3: cssVar('--ink-3'), line: cssVar('--line'), accent: cssVar('--accent'),
    bad: cssVar('--bad'), surface: cssVar('--surface'), mono: cssVar('--font-mono'),
  };
  ctx.font = `11px ${col.mono}`;
  ctx.textBaseline = 'middle';

  const snap = store.cpu;
  if (!snap || snap.history.length === 0) {
    ctx.fillStyle = col.ink3;
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for the first CPU sample…', W / 2, H / 2);
    return;
  }

  const { history } = snap;
  const key = metricKey(snap);
  const otherKey = key === 'systemPercent' ? 'processPercent' : 'systemPercent';
  const limit = snap.limit.percent;
  const slots = Math.max(snap.limit.historySize || 60, history.length);
  const maxSeen = Math.max(...history.map((s) => Math.max(s[key], s[otherKey])));
  const yMax = Math.max(100, Math.ceil(maxSeen / 25) * 25);

  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const x = (i) => PAD.l + plotW * ((slots - history.length + i) / (slots - 1));
  const y = (v) => PAD.t + plotH * (1 - v / yMax);

  // Zone above the limit
  if (limit < yMax) {
    ctx.fillStyle = withAlpha(col.bad, 0.07);
    ctx.fillRect(PAD.l, PAD.t, plotW, y(limit) - PAD.t);
  }

  // Grid and y labels (every label is a value the axis reaches)
  ctx.textAlign = 'right';
  ctx.lineWidth = 1;
  for (let v = 0; v <= yMax; v += 25) {
    ctx.strokeStyle = col.line;
    ctx.beginPath();
    ctx.moveTo(PAD.l, y(v) + 0.5);
    ctx.lineTo(PAD.l + plotW, y(v) + 0.5);
    ctx.stroke();
    ctx.fillStyle = col.ink3;
    ctx.fillText(`${v} %`, PAD.l - 8, y(v));
  }

  // x labels: how long ago
  const windowSec = Math.round(((slots - 1) * (snap.limit.intervalMs || 1000)) / 1000);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = col.ink3;
  ctx.textAlign = 'left';
  ctx.fillText(`${windowSec} s ago`, PAD.l, H - 8);
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(windowSec / 2)} s`, PAD.l + plotW / 2, H - 8);
  ctx.textAlign = 'right';
  ctx.fillText('now', PAD.l + plotW, H - 8);
  ctx.textBaseline = 'middle';

  // Limit line
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = col.bad;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD.l, y(limit));
  ctx.lineTo(PAD.l + plotW, y(limit));
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = col.bad;
  ctx.textAlign = 'left';
  ctx.fillText(narrow ? `${limit} %` : `${limit} % limit`, PAD.l + plotW + 8, y(limit));

  const trace = (k) => {
    ctx.beginPath();
    history.forEach((s, i) => (i === 0 ? ctx.moveTo(x(i), y(s[k])) : ctx.lineTo(x(i), y(s[k]))));
  };

  // Secondary series, dashed and quiet
  if (history.length > 1) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = col.ink3;
    ctx.lineWidth = 1.5;
    trace(otherKey);
    ctx.stroke();
    ctx.restore();
  }

  // Primary series: area, line, and the part above the limit in red
  const gradient = ctx.createLinearGradient(0, PAD.t, 0, PAD.t + plotH);
  gradient.addColorStop(0, withAlpha(col.accent, 0.28));
  gradient.addColorStop(1, withAlpha(col.accent, 0));
  trace(key);
  ctx.lineTo(x(history.length - 1), y(0));
  ctx.lineTo(x(0), y(0));
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.25;
  ctx.strokeStyle = col.accent;
  trace(key);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.l, PAD.t, plotW, Math.max(0, y(limit) - PAD.t));
  ctx.clip();
  ctx.strokeStyle = col.bad;
  trace(key);
  ctx.stroke();
  ctx.restore();

  // End point and its value
  const last = history[history.length - 1];
  const hot = last[key] >= limit;
  const ex = x(history.length - 1);
  const ey = y(last[key]);
  ctx.fillStyle = col.surface;
  ctx.beginPath();
  ctx.arc(ex, ey, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = hot ? col.bad : col.accent;
  ctx.beginPath();
  ctx.arc(ex, ey, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `500 12px ${col.mono}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${last[key].toFixed(1)} %`, ex - 10, Math.max(PAD.t + 8, ey - 12));
  ctx.font = `11px ${col.mono}`;

  // Hover readout
  if (hoverIndex !== null && history[hoverIndex]) {
    const s = history[hoverIndex];
    const hx = x(hoverIndex);
    ctx.strokeStyle = col.ink3;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx + 0.5, PAD.t);
    ctx.lineTo(hx + 0.5, PAD.t + plotH);
    ctx.stroke();
    ctx.fillStyle = col.accent;
    ctx.beginPath();
    ctx.arc(hx, y(s[key]), 4, 0, Math.PI * 2);
    ctx.fill();

    const label = `${fmtClock(new Date(s.at))}   ${s[key].toFixed(1)} %`;
    const tw = ctx.measureText(label).width + 20;
    const bx = Math.min(Math.max(hx - tw / 2, PAD.l), PAD.l + plotW - tw);
    ctx.fillStyle = col.surface;
    ctx.strokeStyle = col.line;
    ctx.beginPath();
    ctx.roundRect(bx, PAD.t + 2, tw, 24, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = col.ink;
    ctx.textAlign = 'left';
    ctx.fillText(label, bx + 10, PAD.t + 14);
  }

  // Offline veil
  if (!store.online) {
    ctx.fillStyle = withAlpha(col.surface, 0.72);
    ctx.fillRect(PAD.l, PAD.t, plotW, plotH);
    ctx.fillStyle = col.bad;
    ctx.font = `500 13px ${col.mono}`;
    ctx.textAlign = 'center';
    ctx.fillText('Server not responding', PAD.l + plotW / 2, PAD.t + plotH / 2);
  }
}

el.canvas.addEventListener('mousemove', (e) => {
  const snap = store.cpu;
  if (!snap) return;
  const rect = el.canvas.getBoundingClientRect();
  syncPad(rect.width);
  const plotW = rect.width - PAD.l - PAD.r;
  const slots = Math.max(snap.limit.historySize || 60, snap.history.length);
  const slot = Math.round(((e.clientX - rect.left - PAD.l) / plotW) * (slots - 1));
  const index = slot - (slots - snap.history.length);
  hoverIndex = index >= 0 && index < snap.history.length ? index : null;
  draw();
});
el.canvas.addEventListener('mouseleave', () => {
  hoverIndex = null;
  draw();
});

new ResizeObserver(draw).observe(el.canvas.parentElement);
on('theme', draw);

export function showCpu() {
  visible = true;
  render(store.cpu, false);
  requestAnimationFrame(draw);
}

export function hideCpu() {
  visible = false;
}
