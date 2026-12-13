// @ts-check
//
// CPU monitoring and supervisor settings, read by both the server and the supervisor. Every value
// has a default and can be overridden through an environment variable (.env).

const { envNumber } = require('./helpers');

const config = {
  /** Restart when CPU usage reaches this percentage. */
  thresholdPercent: envNumber('CPU_THRESHOLD_PERCENT', 70),

  /**
   * Which measurement the threshold applies to:
   *   'process' = CPU used by this Node process, as a percentage of one core (above 100 when
   *               several threads are busy)
   *   'system'  = CPU used by the whole machine, averaged over all cores
   */
  metric: /** @type {'process' | 'system'} */ (process.env.CPU_METRIC === 'system' ? 'system' : 'process'),

  /** How often CPU is measured. */
  intervalMs: envNumber('CPU_SAMPLE_INTERVAL_MS', 1000),

  /** Consecutive samples at or above the threshold needed to trigger a restart (filters spikes). */
  breachesRequired: envNumber('CPU_BREACHES_BEFORE_RESTART', 3),

  /** After (re)starting, ignore CPU for this long: start-up itself is CPU-heavy. */
  graceMs: envNumber('CPU_STARTUP_GRACE_MS', 10_000),

  /** Restart if the server sends no CPU report for this long (event loop blocked or frozen). */
  heartbeatTimeoutMs: envNumber('CPU_HEARTBEAT_TIMEOUT_MS', 5_000),

  /** After asking the server to shut down gracefully, wait this long, then kill it. */
  shutdownTimeoutMs: envNumber('SHUTDOWN_TIMEOUT_MS', 8_000),

  /** Print one CPU line to the console every N seconds (0 = never). */
  logEverySeconds: envNumber('CPU_LOG_EVERY_SECONDS', 5),

  /** How many past samples GET /api/metrics/cpu returns. */
  historySize: envNumber('CPU_HISTORY_SIZE', 60),

  /**
   * Enables the demo-only routes (the /demo page, GET /api/stats and
   * POST /api/metrics/debug/burn-cpu). Never enable in production.
   */
  debugRoutes: process.env.ENABLE_DEBUG_ROUTES === 'true',
};

module.exports = config;
