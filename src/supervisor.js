// @ts-check
//
// Entry point of `npm start`: runs src/server.js under the supervisor, which restarts it when CPU
// usage stays at or above the limit (default 70 %). See supervisor/supervisor.js.

require('./config/loadEnv'); // before config/monitoring.js reads process.env

const path = require('path');
const config = require('./config/monitoring');
const { createSupervisor } = require('./supervisor/supervisor');

const supervisor = createSupervisor({
  script: path.join(__dirname, 'server.js'),
  metric: config.metric,
  shutdownTimeoutMs: config.shutdownTimeoutMs,
  policy: {
    thresholdPercent: config.thresholdPercent,
    breachesRequired: config.breachesRequired,
    graceMs: config.graceMs,
    heartbeatTimeoutMs: config.heartbeatTimeoutMs,
  },
});

console.log(
  `[supervisor] restart rule: ${config.metric} CPU >= ${config.thresholdPercent}% for ${config.breachesRequired} samples ` +
    `in a row (${config.intervalMs} ms apart), ignored for the first ${config.graceMs} ms after each start`
);
supervisor.start();

// On SIGINT or SIGTERM, stop the server first and then exit.
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
  process.on(signal, () => void supervisor.stop());
}

// `done` resolves after stop() or after the server exits cleanly (code 0); exit with it.
void supervisor.done.then(() => process.exit(0));
