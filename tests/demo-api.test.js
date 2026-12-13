// ---------------------------------------------------------------------------
// tests/demo-api.test.js
//
// Covers everything the demo page added to the backend, through the REAL app and
// real routes (only the database is replaced by in-memory fakes):
//
//   * the ENABLE_DEBUG_ROUTES switch:  /demo and /api/stats exist only when it is on
//   * GET /api/stats                    document counts of the eight collections
//   * GET /api/schedule                 recent jobs of any status (list), newest first
//   * GET /api/metrics/cpu              the extra fields the page needs (limit.*, uptimeSeconds)
//
// No MongoDB, no .env, no internet.
// ---------------------------------------------------------------------------

const path = require('path');
const P = path.join(__dirname, '..').replace(/\\/g, '/') + '/';
const { createFakeModels } = require('./helpers/fakeDb');

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) failures++;
  console.log(ok ? 'PASS' : 'FAIL', label, extra);
};

/** Start the given Express app on a free port and return helpers to call it. */
function serve(app) {
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  let closed = false;
  return {
    base,
    async get(url) {
      const res = await fetch(base + url);
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON (HTML, CSS, plain text): fine */
      }
      return { status: res.status, type: res.headers.get('content-type') || '', text, json };
    },
    close() {
      if (closed) return; // safe to call twice (the `finally` below always calls it)
      closed = true;
      server.close();
      server.closeAllConnections(); // keep-alive sockets would otherwise delay shutdown (and upset libuv on Windows)
    },
  };
}

/** Load src/app.js from scratch, so it re-reads ENABLE_DEBUG_ROUTES. */
function loadFreshApp() {
  delete require.cache[require.resolve(P + 'src/config/monitoring')];
  delete require.cache[require.resolve(P + 'src/app')];
  return require(P + 'src/app');
}

/** The server currently under test; the `finally` at the bottom closes it even if an assertion crashes. */
let api = null;

(async () => {
  console.log('MONGODB_URI set in this test process?', !!process.env.MONGODB_URI, '(must be false: no secrets used)\n');

  // ===== 1. switch OFF (the default): the demo does not exist =====
  delete process.env.ENABLE_DEBUG_ROUTES;
  api = serve(loadFreshApp());

  let r = await api.get('/demo/');
  check('1a. /demo/ -> 404 plain text that says how to turn it on', r.status === 404 && /text\/plain/.test(r.type) && /ENABLE_DEBUG_ROUTES=true/.test(r.text), `${r.status} ${r.type}`);
  r = await api.get('/demo');
  check('1b. /demo (no slash) -> the same 404 text', r.status === 404 && /ENABLE_DEBUG_ROUTES=true/.test(r.text));
  r = await api.get('/demo/js/main.js');
  check('1c. no page file is served while off', r.status === 404 && !/import /.test(r.text));
  r = await api.get('/api/stats');
  check('1d. /api/stats -> 404 (route not mounted)', r.status === 404 && /Route not found/.test(r.json?.error ?? ''), JSON.stringify(r.json));
  api.close();

  // ===== 2. switch ON: fresh app, fake models =====
  // Put fake models where `require('src/models')` finds them, BEFORE the app is
  // built: stats.routes and scheduleService then pick them up through their normal
  // default arguments, so the real wiring is what gets tested.
  const fakes = createFakeModels();
  const modelsPath = require.resolve(P + 'src/models');
  require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: fakes, children: [], paths: [] };

  process.env.ENABLE_DEBUG_ROUTES = 'true';
  api = serve(loadFreshApp());

  r = await api.get('/demo/');
  check('2a. /demo/ -> 200 HTML page', r.status === 200 && /text\/html/.test(r.type) && /<title>.*InsuredMine/i.test(r.text), `${r.status} ${r.type}`);
  check('2b. the page loads its script as a module', /<script[^>]+type="module"[^>]+src="js\/main\.js"/.test(r.text));
  r = await api.get('/demo/css/styles.css');
  check('2c. stylesheet served as CSS', r.status === 200 && /text\/css/.test(r.type) && r.text.includes('--accent'), r.type);
  r = await api.get('/demo/js/main.js');
  check('2d. script served as JavaScript', r.status === 200 && /javascript/.test(r.type), r.type);
  r = await api.get('/demo/js/does-not-exist.js');
  check('2e. a missing file is a 404, not the page', r.status === 404);
  // fetch() would tidy "/demo/../package.json" into "/package.json" before sending, so the
  // dots are percent-encoded here to reach the server exactly as an attacker would send them.
  r = await api.get('/demo/%2e%2e/package.json');
  const r2 = await api.get('/demo/..%2fpackage.json');
  check('2f. cannot walk out of the public folder', [r, r2].every((x) => x.status >= 400 && !x.text.includes('"dependencies"')), `${r.status} / ${r2.status}`);

  // ===== 3. GET /api/stats =====
  const names = ['agents', 'users', 'user_accounts', 'lobs', 'carriers', 'policies', 'scheduled_messages', 'messages'];
  r = await api.get('/api/stats');
  check('3a. all eight collections, all zero on an empty database', r.status === 200 && JSON.stringify(Object.keys(r.json.collections)) === JSON.stringify(names) && Object.values(r.json.collections).every((n) => n === 0), JSON.stringify(r.json?.collections));
  check('3b. `at` is an ISO timestamp from just now', !Number.isNaN(Date.parse(r.json.at)) && Math.abs(Date.now() - Date.parse(r.json.at)) < 5000, r.json.at);

  fakes.Agent.docs.push({ _id: 'a1' });
  for (let i = 1; i <= 3; i++) fakes.User.docs.push({ _id: 'u' + i });
  for (let i = 1; i <= 2; i++) fakes.Policy.docs.push({ _id: 'p' + i });
  r = await api.get('/api/stats');
  check('3c. counts follow the data', r.json.collections.agents === 1 && r.json.collections.users === 3 && r.json.collections.policies === 2 && r.json.collections.carriers === 0, JSON.stringify(r.json.collections));

  const realError = console.error;
  console.error = () => {}; // the error handler logs; keep the test output clean
  const realCount = fakes.Carrier.countDocuments;
  fakes.Carrier.countDocuments = async () => { throw new Error('db exploded: secret-connection-detail'); };
  r = await api.get('/api/stats');
  console.error = realError;
  fakes.Carrier.countDocuments = realCount;
  check('3d. a database failure -> 500 with a generic message (no internals leaked)', r.status === 500 && r.json?.error === 'Internal server error' && !r.text.includes('secret-connection-detail'), r.text);

  // ===== 4. GET /api/schedule (list of jobs) =====
  r = await api.get('/api/schedule');
  check('4a. empty list -> { limit: 20, data: [] }', r.status === 200 && r.json.limit === 20 && Array.isArray(r.json.data) && r.json.data.length === 0, r.text);

  // Three jobs created one second apart: "old" (done), "mid" (pending), "new" (pending).
  const t0 = Date.now();
  const mk = (message, status, ageMs, extra = {}) =>
    fakes.ScheduledMessage.create({
      message, status, runAt: new Date(t0 + 60_000), availableAt: new Date(t0 + 60_000), timezone: 'Asia/Kolkata',
      day: '2030-01-01', time: '10:00:00', createdAt: new Date(t0 - ageMs), ...extra,
    });
  await mk('old', 'done', 3000, { attempts: 1, processedAt: new Date(t0) });
  await mk('mid', 'pending', 2000);
  await mk('new', 'pending', 1000);

  r = await api.get('/api/schedule');
  check('4b. newest job first', r.status === 200 && r.json.data.map((j) => j.message).join() === 'new,mid,old', r.json.data.map((j) => j.message).join());
  const job = r.json.data[2];
  check('4c. each job has the fields the page reads', ['id', 'message', 'status', 'runAt', 'runAtLocal', 'timezone', 'attempts', 'processedAt', 'lastError'].every((k) => k in job), Object.keys(job).join());
  check('4d. a finished job shows status, attempts and processedAt', job.status === 'done' && job.attempts === 1 && job.processedAt !== null, JSON.stringify(job));
  check('4e. runAtLocal is the same moment in the job\'s own zone', /\+05:30$/.test(job.runAtLocal), job.runAtLocal);

  // The in-memory fake always returns newest-first, so it cannot prove the service ASKED for
  // that order. Spy on the query it builds instead: this is what MongoDB would receive.
  const realFind = fakes.ScheduledMessage.find.bind(fakes.ScheduledMessage);
  let sortArg, limitArg;
  fakes.ScheduledMessage.find = () => {
    const chain = realFind();
    const { sort, limit } = chain;
    chain.sort = (spec) => ((sortArg = spec), sort(spec));
    chain.limit = (n) => ((limitArg = n), limit(n));
    return chain;
  };
  r = await api.get('/api/schedule?limit=2');
  fakes.ScheduledMessage.find = realFind;
  check('4f. ?limit=2 returns the two newest', r.json.limit === 2 && r.json.data.map((j) => j.message).join() === 'new,mid', r.text);
  check('4f2. the database query sorts newest first (createdAt, then _id) and applies the limit', JSON.stringify(sortArg) === '{"createdAt":-1,"_id":-1}' && limitArg === 2, `${JSON.stringify(sortArg)} limit=${limitArg}`);
  for (const bad of ['0', '101', 'abc', '1.5', '-3']) {
    r = await api.get('/api/schedule?limit=' + bad);
    check(`4g. ?limit=${bad} -> 400 with a clear message`, r.status === 400 && /limit must be a whole number between 1 and 100/.test(r.json?.error ?? ''), r.text);
  }

  // The list route must not swallow its neighbours.
  r = await api.get('/api/schedule/delivered');
  check('4h. /delivered still works next to the list route', r.status === 200 && Array.isArray(r.json.data), r.text);
  const someId = (await api.get('/api/schedule?limit=1')).json.data[0].id;
  r = await api.get('/api/schedule/' + someId);
  check('4i. /:id still works next to the list route', r.status === 200 && r.json.id === someId && r.json.message === 'new', r.text);
  r = await api.get('/api/schedule/not-an-id');
  check('4j. a malformed id is still a 404', r.status === 404, r.text);

  // ===== 5. GET /api/metrics/cpu: fields the page needs =====
  const monitoring = require(P + 'src/config/monitoring');
  r = await api.get('/api/metrics/cpu');
  const L = r.json?.limit ?? {};
  check('5a. limit.* mirrors the real configuration', L.percent === monitoring.thresholdPercent && L.metric === monitoring.metric && L.samplesInARow === monitoring.breachesRequired && L.intervalMs === monitoring.intervalMs && L.graceMs === monitoring.graceMs && L.historySize === monitoring.historySize, JSON.stringify(L));
  check('5b. all limit values are numbers (except metric)', ['percent', 'samplesInARow', 'intervalMs', 'graceMs', 'historySize'].every((k) => typeof L[k] === 'number'), JSON.stringify(L));
  check('5c. uptimeSeconds is this process\'s uptime', typeof r.json.uptimeSeconds === 'number' && r.json.uptimeSeconds >= 0 && r.json.uptimeSeconds <= Math.round(process.uptime()) + 1, String(r.json.uptimeSeconds));
  check('5d. restart info is present (not supervised in a test)', r.json.restart && r.json.restart.supervised === false && r.json.restart.count === 0, JSON.stringify(r.json.restart));
  check('5e. history is an array (the chart draws from it)', Array.isArray(r.json.history));

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exitCode = failures ? 1 : 0;
})()
  .catch((err) => {
    console.error('FAIL test crashed:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    api?.close();
    delete process.env.ENABLE_DEBUG_ROUTES;
  });
