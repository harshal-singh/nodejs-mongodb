// @ts-check
//
// Metrics routes, mounted at /api/metrics in app.js:
//   GET  /api/metrics/cpu             live CPU numbers, history, limits and restart info
//   POST /api/metrics/debug/burn-cpu  demo only; registered when ENABLE_DEBUG_ROUTES=true

const os = require('os');
const path = require('path');
const express = require('express');
const { Worker } = require('worker_threads');
const { parsePositiveInt, parseChoice } = require('../utils/queryParams');

const BURN_WORKER = path.join(__dirname, '..', 'workers', 'cpuBurnWorker.js');
const BURN_MODES = /** @type {const} */ (['thread', 'block']);

/**
 * Builds the metrics router. `monitor` and `config` default to the shared instances and can be
 * injected.
 * @param {Object} [options]
 * @param {ReturnType<typeof import('../monitoring/cpuMonitor').createCpuMonitor>} [options.monitor]
 * @param {typeof import('../config/monitoring')} [options.config]
 */
function createMetricsRouter({
  monitor = require('../monitoring/instance'),
  config = require('../config/monitoring'),
} = {}) {
  const router = express.Router();

  router.get('/cpu', (req, res) => {
    res.json({
      ...monitor.snapshot(),
      uptimeSeconds: Math.round(process.uptime()), // this process only; resets on every restart
      limit: {
        percent: config.thresholdPercent,
        metric: config.metric,
        samplesInARow: config.breachesRequired,
        intervalMs: config.intervalMs,
        graceMs: config.graceMs, // CPU is ignored for this long after every (re)start
        historySize: config.historySize,
      },
      // The supervisor passes these to the server through environment variables.
      restart: {
        supervised: process.env.SUPERVISED === '1' && typeof process.send === 'function',
        count: Number(process.env.RESTART_COUNT || 0),
        lastReason: process.env.LAST_RESTART_REASON || null,
      },
    });
  });

  // Demo only: these routes can overload or freeze the server, so they exist only when
  // ENABLE_DEBUG_ROUTES=true.
  if (config.debugRoutes) {
    // POST rather than GET so a browser prefetch or a crawler cannot trigger it by accident.
    router.post('/debug/burn-cpu', (req, res) => {
      const seconds = parsePositiveInt(req.query.seconds, 'seconds', 10, 60);
      const mode = parseChoice(req.query.mode, 'mode', BURN_MODES, 'thread');
      const ms = seconds * 1000;

      if (mode === 'thread') {
        // Worker threads burn CPU while the main thread keeps answering and reporting, so the
        // supervisor sees the CPU limit being exceeded.
        const threads = parsePositiveInt(req.query.threads, 'threads', 1, os.cpus().length);
        for (let i = 0; i < threads; i++) new Worker(BURN_WORKER, { workerData: { ms } });
        res.json({ burning: 'worker threads', threads, seconds });
      } else {
        // 'block' freezes the main thread: the server stops answering and stops reporting, which
        // only the supervisor's "no report" rule can detect.
        res.json({ burning: 'main thread (server will freeze)', seconds });
        // Block only after the response has finished sending.
        res.once('finish', () => {
          setImmediate(() => {
            const end = Date.now() + ms;
            while (Date.now() < end) {
              // busy-wait
            }
          });
        });
      }
    });
  }

  return router;
}

module.exports = createMetricsRouter;
