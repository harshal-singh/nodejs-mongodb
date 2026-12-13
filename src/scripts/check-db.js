// @ts-check
//
// Connectivity check for the configured MongoDB database: connects, pings, and sets a non-zero
// exit code on failure. Run with `npm run check-db`.

// Load .env before MONGODB_URI is read; the explicit path works from any working directory.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const mongoose = require('mongoose');
const connectDB = require('../config/db');

(async () => {
  try {
    await connectDB();

    const db = mongoose.connection.db;
    if (!db) throw new Error('Connected, but no database handle is available.');

    await db.admin().ping();
    console.log('Ping OK - your Atlas setup works.');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Connection FAILED:', message);
    process.exitCode = 1;
  } finally {
    // Close the connection so the process can exit.
    await mongoose.disconnect();
  }
})();
