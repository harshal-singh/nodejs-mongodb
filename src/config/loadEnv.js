// @ts-check
//
// Side-effect module: loads `.env` into process.env. Entry points (server.js, supervisor.js)
// require it before modules that read process.env, such as config/monitoring.js; tests and
// libraries omit it so they control process.env themselves.

const path = require('path');

require('dotenv').config({
  path: path.join(__dirname, '..', '..', '.env'),
  quiet: true, // suppress dotenv's start-up log line
});
