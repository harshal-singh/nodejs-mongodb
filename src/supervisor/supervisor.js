// @ts-check
//
// Supervisor: forks the server, listens to its CPU reports over IPC and restarts it when the
// restart policy says so. A process cannot restart itself, and a server stuck at 100 % CPU may be
// unable to act, so a separate idle process owns the server's lifecycle.

const { fork } = require('child_process');
const { createRestartPolicy } = require('../monitoring/restartPolicy');

/**
 * Runs `script` as a child server process and restarts it on a policy decision or a crash.
 * The server reports `{ type: 'cpu', processPercent, systemPercent, ... }` over IPC; a restart
 * sends `{ type: 'shutdown' }`, force-kills after `shutdownTimeoutMs`, then respawns on exit.
 * @param {Object} options
 * @param {string} options.script  the file to run as the server
 * @param {Record<string, string>} [options.env]  extra environment variables for the server
 * @param {'process' | 'system'} [options.metric]  which CPU number the limit applies to
 * @param {{ thresholdPercent: number, breachesRequired: number, graceMs: number, heartbeatTimeoutMs: number }} options.policy
 * @param {number} [options.tickMs]  how often to check for a silent server
 * @param {number} [options.shutdownTimeoutMs]  how long a graceful shutdown may take
 * @param {{ minMs: number, maxMs: number, stableMs: number }} [options.backoff]  restart delays
 * @param {(message: string) => void} [options.log]
 */
function createSupervisor({
  script,
  env = {},
  metric = 'process',
  policy: policyOptions,
  tickMs = 1000,
  shutdownTimeoutMs = 8000,
  backoff = { minMs: 1000, maxMs: 30_000, stableMs: 60_000 },
  log = (message) => console.log(message),
}) {
  const policy = createRestartPolicy(policyOptions);

  /** @type {import('child_process').ChildProcess | null} */
  let child = null;
  let restartCount = 0;
  /** @type {string | null} */
  let lastReason = null;
  let stopping = false;
  let restarting = false; // true between "decided to restart" and "old server exited"
  let spawnedAt = 0;
  let backoffMs = backoff.minMs;

  /** @type {NodeJS.Timeout | undefined} */ let tickTimer;
  /** @type {NodeJS.Timeout | undefined} */ let killTimer;
  /** @type {NodeJS.Timeout | undefined} */ let respawnTimer;

  /** @type {() => void} */
  let finish = () => {};
  /** Resolves when the supervisor has stopped for good. */
  const done = new Promise((resolve) => {
    finish = () => resolve(undefined);
  });

  function spawn() {
    spawnedAt = Date.now();
    policy.reset(spawnedAt);

    // The server learns its restart history through environment variables.
    const proc = fork(script, [], {
      env: {
        ...process.env,
        ...env,
        SUPERVISED: '1', // tells main.js that a supervisor will restart the server
        RESTART_COUNT: String(restartCount),
        LAST_RESTART_REASON: lastReason ?? '',
      },
    });
    child = proc;
    log(`[supervisor] server started (pid ${proc.pid}, restart #${restartCount})`);

    proc.on('message', (/** @type {any} */ msg) => {
      if (proc !== child || !msg || msg.type !== 'cpu') return; // ignore a previous process
      const percent = metric === 'system' ? msg.systemPercent : msg.processPercent;
      const decision = policy.onSample(percent, Date.now());
      if (decision) requestRestart(decision.reason);
    });

    proc.on('exit', (code, signal) => onExit(proc, code, signal));
    proc.on('error', (err) => log(`[supervisor] process error: ${err.message}`));
  }

  /**
   * Requests a graceful shutdown; force-kills the process if it is still running after
   * `shutdownTimeoutMs`.
   * @param {import('child_process').ChildProcess} proc
   */
  function terminate(proc) {
    if (proc.connected) {
      try {
        proc.send({ type: 'shutdown' });
      } catch {
        // channel already closed: the force-kill below will handle it
      }
    }
    killTimer = setTimeout(() => {
      log(`[supervisor] server did not stop within ${shutdownTimeoutMs} ms: killing it`);
      proc.kill('SIGKILL'); // cannot be caught or ignored
    }, shutdownTimeoutMs);
  }

  /**
   * Begins a graceful restart; ignored while a restart or stop is already in progress.
   * @param {string} reason
   */
  function requestRestart(reason) {
    if (restarting || stopping || !child) return;
    restarting = true;
    restartCount++;
    lastReason = reason;
    log(`[supervisor] RESTARTING server: ${reason}`);
    terminate(child);
  }

  /**
   * Handles a server exit: finish when stopping, respawn after a requested restart, stop on a
   * clean exit, otherwise treat it as a crash.
   * @param {import('child_process').ChildProcess} proc
   * @param {number | null} code
   * @param {NodeJS.Signals | null} signal
   */
  function onExit(proc, code, signal) {
    if (proc !== child) return;
    clearTimeout(killTimer);
    child = null;

    if (stopping) {
      finish();
      return;
    }

    if (restarting) {
      restarting = false;
      log('[supervisor] old server stopped; starting a new one');
      spawn();
      return;
    }

    // The server exited without being asked to.
    if (code === 0) {
      log('[supervisor] server exited normally (code 0): supervisor stopping too');
      stopping = true;
      clearInterval(tickTimer);
      finish();
      return;
    }

    // Crash: restart with exponential backoff. The delay doubles after each quick failure (up to
    // backoff.maxMs) so a permanently broken server does not spin in a restart loop; it resets
    // once the server has run longer than backoff.stableMs.
    if (Date.now() - spawnedAt > backoff.stableMs) backoffMs = backoff.minMs;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, backoff.maxMs);
    restartCount++;
    lastReason = `server crashed (exit code ${code}, signal ${signal})`;
    log(`[supervisor] ${lastReason}; restarting in ${delay} ms`);
    respawnTimer = setTimeout(() => {
      if (!stopping) spawn();
    }, delay);
  }

  return {
    done,

    start() {
      spawn();
      // Periodic check for a silent server: a blocked event loop sends no CPU reports, so only
      // the policy's tick can detect it.
      tickTimer = setInterval(() => {
        if (!child || restarting || stopping) return;
        const decision = policy.onTick(Date.now());
        if (decision) requestRestart(decision.reason);
      }, tickMs);
    },

    /** Stop the server and the supervisor. Resolves when the server has exited. */
    stop() {
      if (stopping) return done;
      stopping = true;
      clearInterval(tickTimer);
      clearTimeout(respawnTimer);
      if (child) terminate(child);
      else finish();
      return done;
    },

    /** Snapshot of the supervisor's current state. */
    status() {
      return { pid: child?.pid ?? null, restartCount, lastReason, restarting, stopping };
    },
  };
}

module.exports = { createSupervisor };
