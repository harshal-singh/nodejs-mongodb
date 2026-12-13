// A tiny publish/subscribe bus plus the few values every panel shares.
//
// status.js polls the server and publishes what it sees; the panels listen. That way
// the CPU chart, the top bar and the event log all use ONE request per second.

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, []);
  listeners.get(event).push(fn);
}

export function emit(event, data) {
  for (const fn of listeners.get(event) || []) fn(data);
}

export const store = {
  /** Latest GET /api/metrics/cpu response, or null before the first one. */
  cpu: null,
  /** false while the server is not answering. */
  online: true,
  /** Latest GET /health response. */
  health: null,
  /** Latest GET /api/stats .collections object. */
  counts: null,
};
