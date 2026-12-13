// @ts-check
//
// Settings for the scheduled-message feature. Every value has a default and can be overridden
// through the environment.

const { envNumber } = require('./helpers');

module.exports = {
  /** Set SCHEDULER_ENABLED=false to run the API without the background scheduler. */
  enabled: process.env.SCHEDULER_ENABLED !== 'false',

  /** Poll interval in milliseconds; also the worst-case delay before a due message is picked up. */
  pollMs: envNumber('SCHEDULER_POLL_MS', 1000),

  /** A job left in "processing" longer than this is assumed orphaned by a crash and reclaimed. */
  lockTimeoutMs: envNumber('SCHEDULER_LOCK_TIMEOUT_MS', 60_000),

  /** After this many failed attempts a job is marked "failed" permanently. */
  maxAttempts: envNumber('SCHEDULER_MAX_ATTEMPTS', 5),

  /**
   * Time zone used when a request does not send "timezone". Defaults to SCHEDULER_TIMEZONE, then
   * the server's local time zone, then UTC.
   */
  defaultTimezone: process.env.SCHEDULER_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
};
