// @ts-check
//
// The shared CPU monitor of this server process. Node caches modules, so every require() of this
// file returns the same instance: main.js starts it and the metrics route reads from it.

const config = require('../config/monitoring');
const { createCpuMonitor } = require('./cpuMonitor');

module.exports = createCpuMonitor({
  intervalMs: config.intervalMs,
  historySize: config.historySize,
});
