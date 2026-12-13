// Shared helpers for the demo page. No libraries: just the browser's own APIs.

export const $ = (selector, root = document) => root.querySelector(selector);

/**
 * Build a DOM element. All text goes in through textContent / text nodes, NEVER innerHTML,
 * so a value from the database (a name, a message) can never inject markup.
 *   h('li', { class: 'row', onClick: fn }, 'text', otherNode)
 */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const clear = (node) => {
  node.replaceChildren();
  return node;
};

/** A reusable icon from the sprite in index.html. */
export function icon(name, extraClass = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// ---------------------------------------------------------------------------
// Talking to the API
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  /** @param {string} message @param {number} status 0 = the server could not be reached */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * fetch() with JSON in and out, a timeout, and one kind of error to handle.
 * Server error messages ({ "error": "..." }) become ApiError.message, so they can be shown as they are.
 */
export async function api(path, { method = 'GET', body, signal, timeoutMs = 10000 } = {}) {
  const init = { method, headers: { Accept: 'application/json' }, cache: 'no-store' };
  if (body instanceof FormData) {
    init.body = body; // the browser sets the multipart boundary itself
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  init.signal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (signal?.aborted) throw err; // the caller cancelled on purpose (AbortError)
    throw new ApiError(timeout.aborted ? 'The server did not answer in time.' : 'Cannot reach the server.', 0);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* an empty or non-JSON body */
  }
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status}).`, res.status);
  return data;
}

/** Run an API call and also report how long it took. */
export async function timed(call) {
  const t0 = performance.now();
  const data = await call();
  return { data, ms: Math.round(performance.now() - t0) };
}

/** Repeat an async function with a pause between runs. Runs never overlap. */
export function createPoller(fn, intervalMs) {
  let timer = null;
  let active = false;
  async function tick() {
    if (!active) return;
    try {
      await fn();
    } catch (err) {
      console.error(err);
    }
    if (active) timer = setTimeout(tick, intervalMs);
  }
  return {
    start() {
      if (active) return;
      active = true;
      tick();
    },
    stop() {
      active = false;
      clearTimeout(timer);
    },
  };
}

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const numberFormat = new Intl.NumberFormat('en-US');
export const num = (n) => (n === null || n === undefined ? '–' : numberFormat.format(n));

/** Policy dates are stored as midnight UTC, so show them in UTC (no off-by-one day). */
export function fmtDate(iso) {
  if (!iso) return '–';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function fmtClock(date, timeZone) {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone }).format(date);
}

export function fmtDateTime(iso, timeZone) {
  if (!iso) return '–';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone,
  }).format(new Date(iso));
}

export function fmtMs(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
}

export function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "in 12 s", "in 1 min 05 s", "due now". */
export function countdown(msUntil) {
  if (msUntil <= 0) return 'due now';
  return `in ${fmtMs(msUntil)}`;
}

/** Split text so the part matching `query` is wrapped in <mark> (case-insensitive, no regex). */
export function highlight(text, query) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [text];
  return [text.slice(0, at), h('mark', {}, text.slice(at, at + query.length)), text.slice(at + query.length)];
}

export function pill(kind, label, { live = false } = {}) {
  return h('span', { class: `pill pill--${kind}${live ? ' pill--live' : ''}` }, h('span', { class: 'pill__dot' }), label);
}

/** "#rrggbb" + alpha 0..1 -> "rgba(...)" (the chart draws with colours read from the CSS tokens). */
export function withAlpha(hex, alpha) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
