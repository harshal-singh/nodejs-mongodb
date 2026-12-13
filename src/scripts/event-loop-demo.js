// @ts-check
//
// Benchmark comparing main-thread blocking when 1.5 s of CPU-bound work runs inline versus in a
// worker thread, using a 50 ms heartbeat timer to report the longest gap between ticks.
// The file doubles as the worker entry point. Run with `npm run event-loop-demo`.

const { Worker, isMainThread, parentPort } = require('worker_threads');

const WORK_MS = 1500;
const HEARTBEAT_MS = 50;

/** CPU-bound loop that keeps the thread busy without yielding to the event loop. */
function busyWork(/** @type {number} */ ms) {
  const end = Date.now() + ms;
  let x = 0;
  while (Date.now() < end) x += Math.sqrt(x + 1);
  return x;
}

if (!isMainThread) {
  busyWork(WORK_MS);
  parentPort?.postMessage('done');
} else {
  /**
   * Run `work` while a heartbeat timer ticks; report the longest gap between ticks.
   * @param {string} label
   * @param {() => Promise<void>} work
   */
  async function measure(label, work) {
    let last = Date.now();
    let worstGap = 0;
    // A busy thread delays the timer callback, which shows up as a larger gap.
    const timer = setInterval(() => {
      const now = Date.now();
      worstGap = Math.max(worstGap, now - last);
      last = now;
    }, HEARTBEAT_MS);

    await work();
    // Wait two heartbeat periods so a delayed tick can fire and be recorded; clearing the timer
    // immediately would hide the blocking.
    await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS * 2));
    clearInterval(timer);

    const verdict = worstGap > HEARTBEAT_MS * 4 ? 'FROZE  (server could not answer anyone)' : 'stayed responsive';
    console.log(`${label.padEnd(30)} longest gap between heartbeats: ${String(worstGap).padStart(5)} ms  -> ${verdict}`);
  }

  (async () => {
    console.log(`Doing ${WORK_MS} ms of heavy CPU work; the heartbeat should tick every ${HEARTBEAT_MS} ms.\n`);

    await measure('A) on the main thread', async () => {
      // Let the heartbeat start before blocking.
      await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS * 2));
      busyWork(WORK_MS);
    });

    await measure('B) in a worker thread', () => {
      return new Promise((resolve, reject) => {
        const worker = new Worker(__filename);
        worker.once('message', () => resolve());
        worker.once('error', reject);
      });
    });
  })();
}
