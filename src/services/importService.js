// @ts-check
//
// Main-thread side of the import. Starts a worker thread per uploaded file, tracks an in-memory
// job record that clients poll for status, and deletes the temporary upload when the worker exits.
// startImport returns immediately so callers can reply 202 and let clients poll. Jobs are not
// persisted: the last MAX_JOBS_KEPT are held in memory and history is lost on restart.

const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { Worker } = require('worker_threads');

/**
 * @typedef {Object} ImportJob
 * @property {string} id
 * @property {'processing' | 'completed' | 'failed'} status
 * @property {string} originalName
 * @property {string} startedAt
 * @property {string} [finishedAt]
 * @property {import('./importRunner').ImportProgress} progress
 * @property {any} [summary]   present when completed
 * @property {string} [error]  present when failed
 */

const DEFAULT_WORKER_PATH = path.join(__dirname, '..', 'workers', 'importWorker.js');
const MAX_JOBS_KEPT = 100;

/** @type {Map<string, ImportJob>} */
const jobs = new Map(); // insertion order: the first key is the oldest job

/**
 * Start importing a file in a worker thread and return the job record immediately.
 * @param {Object} options
 * @param {string} options.filePath      the saved upload
 * @param {string} options.originalName  the name the user gave it
 * @param {string} [options.workerPath]  only tests change this
 * @returns {ImportJob}
 */
function startImport({ filePath, originalName, workerPath = DEFAULT_WORKER_PATH }) {
  /** @type {ImportJob} */
  const job = {
    id: randomUUID(),
    status: 'processing',
    originalName,
    startedAt: new Date().toISOString(),
    progress: { rowsRead: 0, accepted: 0, rejected: 0 },
  };

  jobs.set(job.id, job);
  if (jobs.size > MAX_JOBS_KEPT) jobs.delete(/** @type {string} */ (jobs.keys().next().value)); // evict the oldest

  /** @param {string} message */
  const fail = (message) => {
    if (job.status !== 'processing') return; // already finished: first outcome wins
    job.status = 'failed';
    job.error = message;
    job.finishedAt = new Date().toISOString();
  };

  const worker = new Worker(workerPath, { workerData: { filePath, originalName } });

  worker.on('message', (/** @type {any} */ msg) => {
    if (msg.type === 'progress') {
      job.progress = msg.progress;
    } else if (msg.type === 'done') {
      job.status = 'completed';
      job.summary = msg.summary;
      job.progress = { rowsRead: msg.summary.rowsRead, accepted: msg.summary.accepted, rejected: msg.summary.rejected };
      job.finishedAt = new Date().toISOString();
    } else if (msg.type === 'error') {
      fail(msg.message);
    }
  });

  // Uncaught exception inside the worker.
  worker.on('error', (err) => fail(err instanceof Error ? err.message : String(err)));

  // 'exit' always fires last. A job still "processing" at that point means the worker died
  // without reporting (crash or kill), so it is marked failed.
  worker.on('exit', (code) => {
    fail(`Import worker stopped unexpectedly (exit code ${code})`);
    // Best-effort removal of the temporary upload.
    fs.promises.unlink(filePath).catch(() => {});
  });

  return job;
}

/**
 * Look up a job by id; undefined if unknown or already evicted.
 * @param {string} id
 * @returns {ImportJob | undefined}
 */
const getJob = (id) => jobs.get(id);

module.exports = { startImport, getJob };
