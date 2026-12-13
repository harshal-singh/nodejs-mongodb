// @ts-check
//
// Server entry point. `npm start` runs it under src/supervisor.js; `npm run start:direct` and
// `npm run dev` run it on its own, without CPU-based restarts.

// .env must be loaded before any module reads process.env.
require('./config/loadEnv');

const { start } = require('./main');

// A failed start (for example an unreachable database) exits non-zero so a supervisor can retry.
start().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
