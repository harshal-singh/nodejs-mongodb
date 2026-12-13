// @ts-check
//
// Worker-thread entry point for imports (started by importService.startImport). Opens its own
// MongoDB connection, runs the import pipeline and reports to the main thread via postMessage:
//   { type: 'progress', progress: { rowsRead, accepted, rejected } }
//   { type: 'done',     summary:  { ...ImportSummary, created, matched } }
//   { type: 'error',    message:  string }

const { parentPort, workerData } = require('worker_threads');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { runImport } = require('../services/importRunner');
const { createPersister } = require('../services/persistBatch');

// parentPort is null when the file is run directly instead of as a worker.
if (!parentPort) {
  throw new Error('importWorker.js must be started as a worker thread (see importService.js)');
}
const port = parentPort; // narrowed to non-null for use below

// Provided by importService.startImport.
const { filePath, originalName } = /** @type {{ filePath: string, originalName: string }} */ (workerData);

(async () => {
  try {
    // A Mongoose connection cannot be shared across threads, so the worker opens its own.
    // process.env is copied into the worker, so MONGODB_URI is available.
    await connectDB();

    const persister = createPersister();

    const summary = await runImport({
      filePath,
      originalName,
      persist: persister.persistBatch,
      onProgress: (progress) => port.postMessage({ type: 'progress', progress }),
    });

    port.postMessage({
      type: 'done',
      summary: { ...summary, created: persister.created, matched: persister.matched },
    });
  } catch (err) {
    port.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    await mongoose.disconnect(); // close the connection so the thread can exit
  }
})();
