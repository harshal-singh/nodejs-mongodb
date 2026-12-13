// @ts-check
//
// Restart policy: decides when the server should be restarted, either because CPU stayed at or
// above the threshold for several consecutive samples, or because no CPU report arrived for too
// long. It only makes decisions and takes the time as an argument, so tests can fast-forward.

/**
 * @typedef {Object} RestartDecision
 * @property {string} reason  human-readable explanation (logged and shown in /api/metrics/cpu)
 */

/**
 * Creates the policy. `onSample` (CPU reports) and `onTick` (silence) return a restart decision
 * or null; `reset` marks a new server process.
 * @param {Object} options
 * @param {number} options.thresholdPercent
 * @param {number} options.breachesRequired
 * @param {number} options.graceMs
 * @param {number} options.heartbeatTimeoutMs
 */
function createRestartPolicy({ thresholdPercent, breachesRequired, graceMs, heartbeatTimeoutMs }) {
  let startedAt = 0;
  let lastReportAt = 0;
  let breaches = 0;

  return {
    /**
     * Call when a (new) server process starts.
     * @param {number} now  ms timestamp
     */
    reset(now) {
      startedAt = now;
      lastReportAt = now;
      breaches = 0;
    },

    /**
     * Evaluates one CPU report. Returns a decision after `breachesRequired` breaches in a row.
     * @param {number} percent  the metric being watched
     * @param {number} now
     * @returns {RestartDecision | null}
     */
    onSample(percent, now) {
      lastReportAt = now;

      // Start-up grace period: loading modules and connecting to the database burns CPU.
      if (now - startedAt < graceMs) {
        breaches = 0;
        return null;
      }

      // Consecutive breaches are required so that a one-off spike (a heavy request, garbage
      // collection) does not cause a restart; a sample below the threshold resets the count.
      breaches = percent >= thresholdPercent ? breaches + 1 : 0;
      if (breaches >= breachesRequired) {
        return { reason: `CPU at ${percent}% (limit ${thresholdPercent}%) for ${breaches} samples in a row` };
      }
      return null;
    },

    /**
     * Call regularly, also when no report arrives. Detects a silent server: CPU is reported from a
     * timer on the main thread, so a blocked event loop sends nothing and silence is the signal.
     * @param {number} now
     * @returns {RestartDecision | null}
     */
    onTick(now) {
      if (now - startedAt < graceMs) return null;

      // Silence is measured from the end of the grace period or the last report, whichever is
      // later. Otherwise a slow start could be judged frozen before its first report.
      const silentSince = Math.max(lastReportAt, startedAt + graceMs);
      const silentFor = now - silentSince;
      if (silentFor > heartbeatTimeoutMs) {
        return { reason: `no CPU report for ${silentFor} ms: event loop blocked or server frozen` };
      }
      return null;
    },
  };
}

module.exports = { createRestartPolicy };
