// @ts-check
//
// Import pipeline: file -> readRows -> mapRow (clean) -> batches -> persist(batch).
// The runner knows nothing about MongoDB or worker threads: the batch writer is injected as
// `persist`, so the same code runs in the worker (real database) and in tests (fake persister).

const { readRows } = require('./fileReader');
const { mapRow } = require('./cleaners');

/** @typedef {import('./cleaners').ParsedRow} ParsedRow */

/**
 * @typedef {Object} ImportProgress
 * @property {number} rowsRead  data rows read so far (header not counted)
 * @property {number} accepted  rows that passed cleaning
 * @property {number} rejected  rows that failed cleaning
 */

/**
 * @typedef {ImportProgress & {
 *   rejectedSamples: { row: number, reason: string }[],
 *   durationMs: number }} ImportSummary
 */

const BATCH_SIZE = 500;
const MAX_REJECT_SAMPLES = 20; // bounds the size of the rejection report for a badly formed file

/**
 * Stream a file through cleaning and persist the accepted rows in batches. Rejected rows are
 * counted, and the first MAX_REJECT_SAMPLES are reported with their reasons.
 * @param {Object} options
 * @param {string} options.filePath  where the file is on disk
 * @param {string} options.originalName  its real name (extension picks CSV vs XLSX)
 * @param {(rows: ParsedRow[]) => Promise<void>} options.persist  saves one batch
 * @param {(progress: ImportProgress) => void} [options.onProgress]  called after each batch
 * @param {number} [options.batchSize]
 * @returns {Promise<ImportSummary>}
 */
async function runImport({ filePath, originalName, persist, onProgress = () => {}, batchSize = BATCH_SIZE }) {
  const startedAt = Date.now();

  /** @type {ImportSummary} */
  const summary = { rowsRead: 0, accepted: 0, rejected: 0, rejectedSamples: [], durationMs: 0 };

  /** @type {ParsedRow[]} */
  let batch = [];

  // Batching trades off round trips against memory: one write per row is slow, and holding the
  // whole file grows memory with its size.
  for await (const raw of readRows(filePath, originalName)) {
    summary.rowsRead++; // sample row numbers are 1-based data rows (header excluded)

    const result = mapRow(raw);
    if (!result.ok) {
      summary.rejected++;
      if (summary.rejectedSamples.length < MAX_REJECT_SAMPLES) {
        summary.rejectedSamples.push({ row: summary.rowsRead, reason: result.reason });
      }
      continue;
    }

    summary.accepted++;
    batch.push(result.data);

    if (batch.length >= batchSize) {
      await persist(batch); // reading pauses until the batch is saved (backpressure)
      batch = [];
      onProgress({ rowsRead: summary.rowsRead, accepted: summary.accepted, rejected: summary.rejected });
    }
  }

  if (batch.length > 0) await persist(batch);

  summary.durationMs = Date.now() - startedAt;
  onProgress({ rowsRead: summary.rowsRead, accepted: summary.accepted, rejected: summary.rejected });
  return summary;
}

module.exports = { runImport, BATCH_SIZE };
