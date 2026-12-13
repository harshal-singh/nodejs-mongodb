// @ts-check
//
// Scheduler: polls for due jobs, claims one atomically and inserts its message. Survives restarts
// because the database is the queue: jobs that became due while the server was down are found
// by the first poll.

const config = require('../config/scheduler');

const MAX_JOBS_PER_TICK = 100; // bounds one tick when a large backlog exists
const ERROR_LOG_EVERY_MS = 30_000; // rate limit for repeated identical error logs
const MAX_RETRY_WAIT_MS = 5 * 60_000; // cap on the retry backoff

/**
 * Create the scheduler. Polling instead of one timer per message avoids losing timers on restart
 * and the setTimeout delay limit (about 24.8 days); a message can be up to `pollMs` late.
 *
 * @param {Object} [options]
 * @param {any} [options.models]  tests pass fakes; normally the real Mongoose models
 * @param {number} [options.pollMs]
 * @param {number} [options.lockTimeoutMs]
 * @param {number} [options.maxAttempts]
 * @param {number} [options.retryBaseMs]  wait before the first retry (doubles each time)
 * @param {() => Date} [options.now]  the clock; tests can replace it
 * @param {(message: string) => void} [options.log]
 */
function createScheduler({
  models = require('../models'),
  pollMs = config.pollMs,
  lockTimeoutMs = config.lockTimeoutMs,
  maxAttempts = config.maxAttempts,
  retryBaseMs = 1000,
  now = () => new Date(),
  log = (message) => console.log(message),
} = {}) {
  const { ScheduledMessage, Message } = models;

  let stopped = true;
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  /** @type {Promise<unknown>} */ let running = Promise.resolve();
  let lastErrorText = '';
  let lastErrorAt = 0;

  /**
   * Atomically claim the oldest due job, or return null if none is due. The single
   * findOneAndUpdate moves it from "pending" to "processing", so with several scheduler
   * instances only one gets a given job. A job is due when it is:
   *   - pending and its availableAt has passed, or
   *   - processing with a lock older than `lockTimeoutMs` (the owner is presumed crashed).
   */
  async function claimNext() {
    const current = now();
    const staleBefore = new Date(current.getTime() - lockTimeoutMs);

    return ScheduledMessage.findOneAndUpdate(
      {
        $or: [
          // availableAt = runAt at first; pushed forward after a failure (retry backoff)
          { status: 'pending', availableAt: { $lte: current } },
          { status: 'processing', lockedAt: { $lte: staleBefore } },
        ],
      },
      {
        $set: { status: 'processing', lockedAt: current },
        $inc: { attempts: 1 },
      },
      // Oldest first; 'after' returns the updated job, so job.attempts includes this try.
      { sort: { availableAt: 1 }, returnDocument: 'after' }
    );
  }

  /**
   * Insert the message for one claimed job and mark the job done.
   * @param {any} job
   */
  async function processJob(job) {
    // Attempts exhausted: mark the job failed instead of retrying forever.
    if (job.attempts > maxAttempts) {
      await ScheduledMessage.updateOne(
        { _id: job._id },
        { $set: { status: 'failed', lastError: job.lastError || 'too many attempts' }, $unset: { lockedAt: 1 } }
      );
      log(`[scheduler] job ${job._id} FAILED after ${maxAttempts} attempts`);
      return;
    }

    try {
      await Message.create({ message: job.message, scheduledFor: job.runAt, jobId: job._id });
    } catch (err) {
      // 11000 = duplicate key on the unique jobId: an earlier attempt already inserted the
      // message and crashed before marking the job done. Treated as success, so no duplicate.
      if (/** @type {any} */ (err)?.code !== 11000) throw err;
    }

    await ScheduledMessage.updateOne(
      { _id: job._id },
      { $set: { status: 'done', processedAt: now() }, $unset: { lockedAt: 1, lastError: 1 } }
    );
    log(`[scheduler] inserted message for job ${job._id} (was due ${job.runAt.toISOString()})`);
  }

  /**
   * Return a failed job to the queue with exponential backoff (`retryBaseMs`, doubling per
   * attempt, capped at 5 minutes), or mark it failed once attempts are exhausted.
   * @param {any} job
   * @param {unknown} err
   */
  async function releaseAfterError(job, err) {
    const text = err instanceof Error ? err.message : String(err);
    const giveUp = job.attempts >= maxAttempts;
    const waitMs = Math.min(retryBaseMs * 2 ** (job.attempts - 1), MAX_RETRY_WAIT_MS);

    await ScheduledMessage.updateOne(
      { _id: job._id },
      {
        $set: {
          status: giveUp ? 'failed' : 'pending',
          lastError: text,
          availableAt: new Date(now().getTime() + waitMs),
        },
        $unset: { lockedAt: 1 },
      }
    );
    log(
      `[scheduler] job ${job._id} error (attempt ${job.attempts}/${maxAttempts}): ${text}` +
        (giveUp ? ' -> FAILED' : ` -> retry in ${waitMs} ms`)
    );
  }

  /**
   * Handle everything that is due right now and return how many jobs were handled.
   * start() calls this every `pollMs`; tests call it directly.
   */
  async function tick() {
    let handled = 0;
    while (handled < MAX_JOBS_PER_TICK) {
      const job = await claimNext();
      if (!job) break;

      try {
        await processJob(job);
      } catch (err) {
        await releaseAfterError(job, err);
      }
      handled++;
    }
    return handled;
  }

  /** One loop turn: tick, then schedule the next turn. Turns never overlap. */
  function loop() {
    if (stopped) return;
    running = tick()
      .catch((err) => {
        // A new error is logged immediately; a repeated one at most every ERROR_LOG_EVERY_MS.
        const text = err instanceof Error ? err.message : String(err);
        if (text !== lastErrorText || Date.now() - lastErrorAt > ERROR_LOG_EVERY_MS) {
          log(`[scheduler] tick failed: ${text}`);
          lastErrorText = text;
          lastErrorAt = Date.now();
        }
      })
      .finally(() => {
        if (stopped) return;
        // setTimeout rather than setInterval: the next turn starts only after this one has
        // finished, so a slow database cannot cause overlapping turns.
        timer = setTimeout(loop, pollMs);
        timer.unref();
      });
  }

  return {
    tick,

    start() {
      if (!stopped) return;
      stopped = false;
      log(`[scheduler] started (checking for due messages every ${pollMs} ms)`);
      loop();
    },

    /** Stop polling and wait for the current turn to finish. */
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

module.exports = { createScheduler };
