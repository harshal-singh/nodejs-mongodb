// @ts-check
//
// Server bootstrap: starts CPU monitoring, connects to the database, opens the HTTP port and
// installs graceful shutdown. Under the supervisor it also reports CPU samples over IPC and
// shuts down on request. server.js loads .env and calls start(); tests pass a fake `connect`.

const mongoose = require('mongoose');
const app = require('./app');
const connectDB = require('./config/db');
const config = require('./config/monitoring');
const monitor = require('./monitoring/instance');
const schedulerConfig = require('./config/scheduler');
const { createScheduler } = require('./services/scheduler');

let signalsInstalled = false;

/**
 * Starts the CPU monitor, connects to the database, listens on `port` and starts the scheduler
 * when enabled. Resolves with the HTTP server and a `shutdown` function.
 * @param {Object} [options]
 * @param {number} [options.port]
 * @param {() => Promise<void>} [options.connect]  database connector (tests pass a fake)
 */
async function start({ port = Number(process.env.PORT) || 3000, connect = connectDB } = {}) {
  // Sampling starts before the slow steps (database, listen) so the supervisor hears from the
  // server early.
  let sampleCount = 0;
  const logEvery = Math.max(1, Math.round((config.logEverySeconds * 1000) / config.intervalMs));

  // process.send is checked in addition to SUPERVISED because other tools (e.g. nodemon) also
  // provide an IPC channel without restarting on CPU usage.
  const supervised = process.env.SUPERVISED === '1' && typeof process.send === 'function';

  monitor.onSample((sample) => {
    if (supervised && process.send) process.send({ type: 'cpu', ...sample });

    sampleCount++;
    if (config.logEverySeconds > 0 && sampleCount % logEvery === 0) {
      console.log(
        `[cpu] process ${sample.processPercent}% | machine ${sample.systemPercent}% | memory ${sample.rssMb} MB` +
          ` (restart limit: ${config.thresholdPercent}% ${config.metric})`
      );
    }
  });
  monitor.start();

  await connect();

  const server = await new Promise((resolve) => {
    const listening = app.listen(port, () => resolve(listening));
  });
  // The scheduler needs the database, so it starts after the connection is up. Its queue is
  // stored in the database, so a restart picks up whatever became due in the meantime.
  const scheduler = createScheduler();
  if (schedulerConfig.enabled) scheduler.start();

  console.log(`Server running on http://localhost:${port}${supervised ? ' (supervised)' : ' (NOT supervised: CPU restarts are disabled)'}`);

  let shuttingDown = false;

  /** @param {string} why */
  async function shutdown(why) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down (${why})...`);

    // Safety net: force exit if cleanup hangs. unref() so the timer alone does not keep Node alive.
    setTimeout(() => process.exit(1), 5000).unref();

    // Order: stop sampling, drain in-flight requests, let the scheduler finish a message that is
    // being inserted, and only then close the database connection.
    monitor.stop();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    await scheduler.stop();
    await mongoose.disconnect();
    process.exit(0);
  }

  // Process-wide handlers are installed once, even if start() is called more than once.
  if (!signalsInstalled) {
    signalsInstalled = true;
    // The supervisor requests shutdown with a message: on Windows a signal such as SIGTERM
    // terminates the process immediately instead of triggering a graceful stop.
    process.on('message', (/** @type {any} */ msg) => {
      if (msg && msg.type === 'shutdown') void shutdown('requested by supervisor');
    });
    process.on('SIGINT', () => void shutdown('Ctrl+C'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  }

  return { server, shutdown };
}

module.exports = { start };
