// The status strip at the top: server, database, CPU gauge, restarts, uptime and the
// document count of every collection. It polls on its own and publishes events that
// the other panels use (so nothing asks the server for the same thing twice).

import { $, api, h, num, fmtMs, createPoller } from './util.js';
import { store, emit } from './state.js';

const COLLECTIONS = ['agents', 'users', 'user_accounts', 'lobs', 'carriers', 'policies', 'scheduled_messages', 'messages'];

const els = {
  srvPill: $('#srv-pill'),
  srvText: $('#srv-text'),
  dbPill: $('#db-pill'),
  dbText: $('#db-text'),
  cpuNow: $('#cpu-now'),
  gaugeFill: $('#gauge-fill'),
  gaugeTick: $('#gauge-tick'),
  metricLabel: $('#cpu-metric-label'),
  restarts: $('#restart-count'),
  uptime: $('#uptime'),
  collections: $('#collections'),
};

function setPill(pill, textEl, kind, text, live = false) {
  pill.className = `pill pill--${kind}${live ? ' pill--live' : ''}`;
  textEl.textContent = text;
}

// ---- collection chips (built once, updated in place) ----
const chipValues = new Map();
for (const name of COLLECTIONS) {
  const value = h('b', {}, '–');
  chipValues.set(name, value);
  els.collections.append(h('li', { class: 'coll', title: `MongoDB collection "${name}"` }, name, value));
}

function renderCounts(counts) {
  for (const name of COLLECTIONS) {
    const el = chipValues.get(name);
    const next = num(counts[name]);
    if (el.textContent !== next) {
      const changed = el.textContent !== '–';
      el.textContent = next;
      if (changed) {
        const chip = el.parentElement;
        chip.classList.remove('is-new');
        void chip.offsetWidth; // restart the CSS animation
        chip.classList.add('is-new');
      }
    }
  }
}

// ---- server / CPU ----
let failures = 0;
let lastOkAt = null;
let lastRestartCount = null;

function renderOffline() {
  setPill(els.srvPill, els.srvText, 'bad', 'Not responding', true);
  els.cpuNow.textContent = '–';
  els.uptime.textContent = '–';
}

function renderCpu(snap) {
  const key = snap.limit.metric === 'system' ? 'systemPercent' : 'processPercent';
  const value = snap.latest ? snap.latest[key] : null;
  const limit = snap.limit.percent;

  els.metricLabel.textContent = snap.limit.metric === 'system' ? 'machine' : 'process';
  els.gaugeTick.style.left = `${Math.min(limit, 100)}%`;
  els.cpuNow.textContent = value === null ? '–' : `${value.toFixed(1)} %`;
  els.gaugeFill.style.width = `${Math.min(100, value ?? 0)}%`;
  els.gaugeFill.classList.toggle('is-hot', value !== null && value >= limit);
  els.restarts.textContent = String(snap.restart.count);
  els.uptime.textContent = fmtMs(snap.uptimeSeconds * 1000);

  if (snap.restart.supervised) setPill(els.srvPill, els.srvText, 'good', 'Online · supervised');
  else setPill(els.srvPill, els.srvText, 'warn', 'Online · not supervised');
}

async function pollCpu() {
  try {
    const snap = await api('/api/metrics/cpu', { timeoutMs: 2500 });
    const wasDown = failures > 0;
    store.cpu = snap;
    store.online = true;
    failures = 0;

    if (wasDown) {
      emit('online', {
        downtimeMs: Date.now() - lastOkAt,
        restarted: lastRestartCount !== null && snap.restart.count !== lastRestartCount,
        restart: snap.restart,
      });
    } else if (lastRestartCount === null) {
      emit('connected', snap);
    }
    lastRestartCount = snap.restart.count;
    lastOkAt = Date.now();

    renderCpu(snap);
    emit('cpu', snap);
  } catch {
    failures += 1;
    store.online = false;
    if (failures === 1) emit('offline');
    renderOffline();
    emit('cpu', store.cpu);
  }
}

async function pollHealth() {
  try {
    // /health answers 503 with a JSON body when the database is down, so use fetch directly.
    const res = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    const body = await res.json();
    store.health = body;
    if (body.database === 'connected') setPill(els.dbPill, els.dbText, 'good', 'Connected');
    else setPill(els.dbPill, els.dbText, 'bad', 'Not connected');
  } catch {
    store.health = null;
    setPill(els.dbPill, els.dbText, 'neutral', 'Unknown');
  }
}

async function pollStats() {
  try {
    const { collections } = await api('/api/stats', { timeoutMs: 4000 });
    store.counts = collections;
    renderCounts(collections);
    emit('counts', collections);
  } catch {
    /* the strip keeps its last numbers while the server is away */
  }
}

export function startStatus() {
  createPoller(pollCpu, 1000).start();
  createPoller(pollHealth, 2000).start();
  createPoller(pollStats, 2000).start();
}

/** Other panels can force a fresh count right after they change data. */
export const refreshStats = pollStats;
