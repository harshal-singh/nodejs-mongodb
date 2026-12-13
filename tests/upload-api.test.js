const fs = require('fs');
const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const d = require('path').join(__dirname, 'helpers').replace(/\\/g, '/') + '/'; const tmp = require('os').tmpdir().replace(/\\/g, '/') + '/';
const { startImport, getJob } = require(P + 'src/services/importService');
const app = require(P + 'src/app');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn() && Date.now() - t < ms) await sleep(50); return fn(); };

(async () => {
  console.log('MONGODB_URI set in this test process?', !!process.env.MONGODB_URI, '(must be false: no secrets used)\n');

  // ===== service with fake workers =====
  const mkTmp = (n) => { const p = tmp + n; fs.writeFileSync(p, 'x'); return p; };
  let f = mkTmp('up1.tmp');
  let job = startImport({ filePath: f, originalName: 'a.csv', workerPath: d + 'fake-ok.js' });
  check('5. new job starts as processing', job.status === 'processing');
  await until(() => getJob(job.id).status !== 'processing');
  check('5. worker done -> completed + summary', getJob(job.id).status === 'completed' && getJob(job.id).summary.note === 'file was a.csv', JSON.stringify(getJob(job.id).progress));
  await until(() => !fs.existsSync(f), 3000);
  check('5. temp upload deleted afterwards', !fs.existsSync(f));

  f = mkTmp('up2.tmp');
  job = startImport({ filePath: f, originalName: 'b.csv', workerPath: d + 'fake-crash.js' });
  await until(() => getJob(job.id).status !== 'processing');
  check('6. worker throws -> failed with message', getJob(job.id).status === 'failed' && /boom/.test(getJob(job.id).error), getJob(job.id).error);

  f = mkTmp('up3.tmp');
  job = startImport({ filePath: f, originalName: 'c.csv', workerPath: d + 'fake-exit.js' });
  await until(() => getJob(job.id).status !== 'processing');
  check('7. worker dies silently -> failed (exit code)', getJob(job.id).status === 'failed' && /exit code 3/.test(getJob(job.id).error), getJob(job.id).error);

  // ===== HTTP routes (real multer, real worker file, no DB URI) =====
  const srv = app.listen(0);
  const base = 'http://localhost:' + srv.address().port;
  const csv = fs.readFileSync(require('path').join(__dirname, 'fixtures', 'data-sheet.csv'));
  const send = (name, body) => { const fd = new FormData(); if (body) fd.append('file', new Blob([body]), name); return fetch(base + '/api/upload', { method: 'POST', body: fd }); };

  let r = await send(null, null);
  check('8. no file -> 400', r.status === 400, JSON.stringify(await r.json()));
  r = await send('notes.txt', 'hello');
  const j8 = await r.json();
  check('9. .txt rejected -> 400 with message', r.status === 400 && /csv and \.xlsx/.test(j8.error), JSON.stringify(j8));
  r = await fetch(base + '/api/upload/does-not-exist');
  check('10. unknown job -> 404', r.status === 404);

  r = await send('data-sheet.csv', csv);
  const j11 = await r.json();
  check('11. csv upload -> 202 + jobId', r.status === 202 && j11.jobId && j11.statusUrl === '/api/upload/' + j11.jobId, JSON.stringify(j11));
  let st;
  await until(async () => false, 1); // noop
  const t0 = Date.now();
  do { await sleep(100); st = await (await fetch(base + j11.statusUrl)).json(); } while (st.status === 'processing' && Date.now() - t0 < 15000);
  check('12. real worker without DB url -> failed, clear message', st.status === 'failed' && /MONGODB_URI is missing/.test(st.error), JSON.stringify({ status: st.status, error: st.error }));
  // The temp file is deleted in the worker's 'exit' handler, which fires just AFTER the 'error'
  // that already flipped the job to "failed". So give the cleanup a moment instead of racing it.
  await until(() => fs.readdirSync(P + 'uploads').length === 0, 3000);
  const left = fs.readdirSync(P + 'uploads');
  check('13. uploads/ folder cleaned up', left.length === 0, JSON.stringify(left));

  srv.close();
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
