// @ts-check
//
// Demo only: keeps one CPU core busy for `workerData.ms` milliseconds inside a worker thread, so
// the main thread keeps answering requests and reporting CPU.
// Spawned by POST /api/metrics/debug/burn-cpu.

const { workerData } = require('worker_threads');

const { ms } = /** @type {{ ms: number }} */ (workerData);
const end = Date.now() + ms;

while (Date.now() < end) {
  // busy-wait
}
