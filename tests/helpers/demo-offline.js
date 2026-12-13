// ---------------------------------------------------------------------------
// tests/helpers/demo-offline.js     ->   npm run demo:offline
//
// The REAL server (app.js, every route, the scheduler, the CPU monitor, the supervisor)
// with ONE difference: the database is an in-memory stand-in, so no MongoDB is needed.
//
// Use it to rehearse the demo page or to test the UI. Data lives in memory and is lost
// whenever the server restarts (which the CPU demo does on purpose). It is NOT a
// replacement for running against Atlas.
//
//   npm run demo:offline      then open http://localhost:3100/demo
// ---------------------------------------------------------------------------

const fs = require('fs');
const http = require('http');
const path = require('path');
const { randomUUID } = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const PORT = Number(process.env.PORT) || 3100;
const BATCH_DELAY_MS = Number(process.env.DEMO_BATCH_DELAY_MS ?? 700); // slows each batch down so progress is visible

if (process.env.DEMO_OFFLINE_CHILD !== '1') {
  // ---- Parent: the real supervisor, which starts this same file as the "server". ----
  const { createSupervisor } = require(path.join(ROOT, 'src', 'supervisor', 'supervisor'));
  const supervisor = createSupervisor({
    script: __filename,
    env: { DEMO_OFFLINE_CHILD: '1', PORT: String(PORT), ENABLE_DEBUG_ROUTES: 'true' },
    policy: { thresholdPercent: 70, breachesRequired: 3, graceMs: 10_000, heartbeatTimeoutMs: 5_000 },
  });
  console.log('==== OFFLINE DEMO: the database is an in-memory stand-in (no MongoDB). Data resets on restart. ====');
  supervisor.start();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void supervisor.stop());
  void supervisor.done.then(() => process.exit(0));

  // Serves the sample CSV with CORS so a browser test can fetch it and "pick" it as a file.
  const fixture = path.join(__dirname, '..', 'fixtures', 'data-sheet.csv');
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/csv' });
      fs.createReadStream(fixture).pipe(res);
    })
    .listen(PORT + 1, () => console.log(`Sample CSV for browser tests: http://localhost:${PORT + 1}/`));
} else {
  // ---- Child: the server, with fake models and a visible-progress import. ----
  const mongoose = require(path.join(ROOT, 'node_modules', 'mongoose'));
  const { createFakeModels } = require('./fakeDb');
  const fakes = createFakeModels();

  // 1. Swap the models BEFORE anything else loads them.
  Object.assign(require(path.join(ROOT, 'src', 'models')), fakes);

  // 2. Report the database as connected (the fake needs no connection).
  Object.defineProperty(mongoose.connection, 'readyState', { get: () => 1 });

  // 3. Run imports in-process with the same runner, pausing between batches so a
  //    progress bar has something to show. (The real server uses a worker thread.)
  const importService = require(path.join(ROOT, 'src', 'services', 'importService'));
  const { runImport } = require(path.join(ROOT, 'src', 'services', 'importRunner'));
  const { createPersister } = require(path.join(ROOT, 'src', 'services', 'persistBatch'));
  const jobs = new Map();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  importService.startImport = ({ filePath, originalName }) => {
    const job = { id: randomUUID(), status: 'processing', originalName, startedAt: new Date().toISOString(), progress: { rowsRead: 0, accepted: 0, rejected: 0 } };
    jobs.set(job.id, job);
    const persister = createPersister(fakes);
    (async () => {
      try {
        const summary = await runImport({
          filePath,
          originalName,
          persist: async (batch) => {
            await sleep(BATCH_DELAY_MS);
            return persister.persistBatch(batch);
          },
          onProgress: (progress) => {
            job.progress = progress;
          },
        });
        job.status = 'completed';
        job.summary = { ...summary, created: persister.created, matched: persister.matched };
        job.progress = { rowsRead: summary.rowsRead, accepted: summary.accepted, rejected: summary.rejected };
      } catch (err) {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : String(err);
      } finally {
        job.finishedAt = new Date().toISOString();
        fs.promises.unlink(filePath).catch(() => {});
      }
    })();
    return job;
  };
  importService.getJob = (id) => jobs.get(id);

  // 4. Start the real server with a do-nothing database connection.
  require(path.join(ROOT, 'src', 'main'))
    .start({ port: PORT, connect: async () => {} })
    .catch((err) => {
      console.error('offline demo failed to start:', err);
      process.exit(1);
    });
}
