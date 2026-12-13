// @ts-check
//
// CPU monitor: samples process and system CPU usage on a timer and keeps a bounded history.
// Usage % = CPU time consumed between two samples / wall-clock time between them. Process % is
// relative to one core (it can exceed 100 with several busy threads); system % is the machine-wide
// average over all cores.

const os = require('os');
const { performance } = require('perf_hooks');

/**
 * @typedef {Object} CpuSample
 * @property {string} at  ISO time of the sample
 * @property {number} processPercent  this process, % of one core
 * @property {number} systemPercent   whole machine, % of all cores
 * @property {number} rssMb  memory held by the process, in MB
 */

/** @param {number} n */
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * CPU used by this process during one sampling window, as % of one core.
 * @param {{ user: number, system: number }} usedMicros  CPU microseconds used in the window
 * @param {number} elapsedMs  real (wall-clock) milliseconds the window lasted
 * @returns {number}
 */
function processCpuPercent(usedMicros, elapsedMs) {
  if (elapsedMs <= 0) return 0;
  const cpuMs = (usedMicros.user + usedMicros.system) / 1000; // microseconds -> milliseconds
  return round1((cpuMs / elapsedMs) * 100);
}

/**
 * Sums the idle and total CPU time counters across all cores.
 * @param {{ times: { user: number, nice: number, sys: number, idle: number, irq: number } }[]} cpus
 */
function sumCpuTimes(cpus) {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/**
 * Whole-machine CPU use between two os.cpus() readings: the share of time the cores were not idle.
 * @param {ReturnType<typeof os.cpus>} before
 * @param {ReturnType<typeof os.cpus>} after
 * @returns {number}
 */
function systemCpuPercent(before, after) {
  const a = sumCpuTimes(before);
  const b = sumCpuTimes(after);
  const total = b.total - a.total;
  if (total <= 0) return 0;
  return round1((1 - (b.idle - a.idle) / total) * 100);
}

/**
 * Creates a monitor that samples CPU usage every `intervalMs` and keeps the last `historySize`
 * samples. The clock and the counter readers are injectable for tests.
 * @param {Object} [options]
 * @param {number} [options.intervalMs]   time between samples
 * @param {number} [options.historySize]  how many samples to remember
 * @param {() => number} [options.clock]  ms clock; tests can replace it
 * @param {() => { user: number, system: number }} [options.readUsage]  process CPU counters
 * @param {() => ReturnType<typeof os.cpus>} [options.readCpus]  machine CPU counters
 */
function createCpuMonitor({
  intervalMs = 1000,
  historySize = 60,
  clock = () => performance.now(),
  readUsage = () => process.cpuUsage(),
  readCpus = () => os.cpus(),
} = {}) {
  /** @type {CpuSample[]} */
  const history = [];
  /** @type {((sample: CpuSample) => void)[]} */
  const listeners = [];
  /** @type {NodeJS.Timeout | undefined} */
  let timer;

  // Previous readings; each sample reports the change since them.
  let lastUsage = readUsage();
  let lastCpus = readCpus();
  let lastTime = clock();

  /** Takes one measurement, records it in the history and notifies the listeners. */
  function sample() {
    const now = clock();
    const usage = readUsage();
    const cpus = readCpus();

    /** @type {CpuSample} */
    const result = {
      at: new Date().toISOString(),
      processPercent: processCpuPercent(
        { user: usage.user - lastUsage.user, system: usage.system - lastUsage.system },
        now - lastTime
      ),
      systemPercent: systemCpuPercent(lastCpus, cpus),
      rssMb: round1(process.memoryUsage().rss / 1024 / 1024),
    };

    lastUsage = usage;
    lastCpus = cpus;
    lastTime = now;

    history.push(result);
    if (history.length > historySize) history.shift();

    for (const listener of listeners) listener(result);
    return result;
  }

  return {
    sample,

    /** Begin sampling every `intervalMs`. */
    start() {
      if (timer) return;
      // Reset the baseline so the first sample covers only the time since start().
      lastUsage = readUsage();
      lastCpus = readCpus();
      lastTime = clock();
      timer = setInterval(sample, intervalMs);
      timer.unref(); // does not keep the process alive on its own
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },

    /**
     * Registers a listener that is called after every sample.
     * @param {(sample: CpuSample) => void} listener
     */
    onSample(listener) {
      listeners.push(listener);
    },

    /** Latest reading, averages, and recent history. */
    snapshot() {
      const avg = (/** @type {(s: CpuSample) => number} */ pick) =>
        history.length ? round1(history.reduce((sum, s) => sum + pick(s), 0) / history.length) : null;
      return {
        intervalMs,
        cores: os.cpus().length,
        latest: history[history.length - 1] ?? null,
        average: {
          samples: history.length,
          processPercent: avg((s) => s.processPercent),
          systemPercent: avg((s) => s.systemPercent),
        },
        history: [...history], // a copy, so callers cannot modify the internal history
      };
    },
  };
}

module.exports = { createCpuMonitor, processCpuPercent, systemCpuPercent };
