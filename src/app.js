// @ts-check
//
// Express application: middleware, routes, 404 handler and error handler. The app is built here
// and started in main.js, so tests can load it without opening a port or touching the database.

const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const monitoringConfig = require('./config/monitoring');

const app = express();

app.use(express.json());

// Health check: responds 503 while the database connection is down.
app.get('/health', (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;

  res.status(dbConnected ? 200 : 503).json({
    status: dbConnected ? 'ok' : 'degraded',
    database: dbConnected ? 'connected' : 'not connected',
    uptimeSeconds: Math.round(process.uptime()),
  });
});

// The upload module exports a router; the other route modules export factories that build one.
app.use('/api/upload', require('./routes/upload.routes'));
app.use('/api/policies', require('./routes/policy.routes')());
app.use('/api/metrics', require('./routes/metrics.routes')());
app.use('/api/schedule', require('./routes/schedule.routes')());

// Demo-only features (the /demo page, GET /api/stats and the CPU-burn route in
// metrics.routes.js) sit behind a single flag, ENABLE_DEBUG_ROUTES. Never enable it in production.
if (monitoringConfig.debugRoutes) {
  app.use('/api/stats', require('./routes/stats.routes')());
  app.use('/demo', express.static(path.join(__dirname, '..', 'public')));
} else {
  app.get(['/demo', '/demo/*path'], (req, res) => {
    res
      .status(404)
      .type('text/plain')
      .send('The demo page is switched off. Add ENABLE_DEBUG_ROUTES=true to .env and restart the server.');
  });
}

// Registered after all routes: answers whatever nothing else handled.
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Registered last. Express 5 forwards errors thrown or rejected in async handlers here.
/** @type {import('express').ErrorRequestHandler} */
const errorHandler = (err, req, res, next) => {
  // Client errors (multer rejections, or errors carrying a 4xx status) expose their message.
  const isClientError =
    err?.name === 'MulterError' || (typeof err?.status === 'number' && err.status >= 400 && err.status < 500);
  if (isClientError) {
    res.status(err.status ?? 400).json({ error: err.message });
    return;
  }

  // Error details (message, stack) are never sent to clients: log them, reply generically.
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
};
app.use(errorHandler);

module.exports = app;
