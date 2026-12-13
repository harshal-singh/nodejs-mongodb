const crypto = require('crypto');
const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const express = require(P + 'node_modules/express');
const mongoose = require(P + 'node_modules/mongoose');
const { createScheduler } = require(P + 'src/services/scheduler');
const { createScheduleService } = require(P + 'src/services/scheduleService');
const createScheduleRouter = require(P + 'src/routes/schedule.routes');
const real = require(P + 'src/models');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fake collections (single-threaded JS => each method is atomic, like Mongo's single-document ops) ----------
class Fake {
  constructor(uniqueField) { this.docs = []; this.uniqueField = uniqueField; this.failCreate = 0; this.failClaim = false; this.createCalls = 0; }
  _m(doc, f) {
    if (f.$or) return f.$or.some((x) => this._m(doc, x));
    return Object.entries(f).every(([k, v]) => {
      if (v && typeof v === 'object' && '$lte' in v) return doc[k] !== undefined && +doc[k] <= +v.$lte;
      return String(doc[k]) === String(v);
    });
  }
  _apply(doc, u) {
    Object.assign(doc, u.$set || {});
    for (const [k, v] of Object.entries(u.$inc || {})) doc[k] = (doc[k] || 0) + v;
    for (const k of Object.keys(u.$unset || {})) delete doc[k];
  }
  async create(data) {
    this.createCalls++;
    if (this.failCreate > 0) { this.failCreate--; throw new Error('simulated db failure'); }
    if (this.uniqueField && this.docs.some((d) => String(d[this.uniqueField]) === String(data[this.uniqueField]))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const doc = { _id: crypto.randomBytes(12).toString('hex'), status: 'pending', attempts: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
    this.docs.push(doc);
    return { ...doc };
  }
  async findOneAndUpdate(filter, update, opts) {
    if (this.failClaim) throw new Error('db unreachable');
    const hits = this.docs.filter((d) => this._m(d, filter));
    if (opts.sort?.availableAt) hits.sort((a, b) => +a.availableAt - +b.availableAt);
    const doc = hits[0]; if (!doc) return null;
    this._apply(doc, update);
    return { ...doc };
  }
  async updateOne(filter, update) { const d = this.docs.find((x) => this._m(x, filter)); if (d) this._apply(d, update); }
  findById(id) { const d = this.docs.find((x) => x._id === id); return { lean: async () => (d ? { ...d } : null) }; }
  find() { let out = [...this.docs]; const c = { sort: () => { out.sort((a, b) => +b.createdAt - +a.createdAt); return c; }, limit: (n) => { out = out.slice(0, n); return c; }, lean: async () => out.map((d) => ({ ...d })) }; return c; }
}
const mkDb = () => ({ ScheduledMessage: new Fake(), Message: new Fake('jobId') });
const job = (db, runAt, extra = {}) => db.ScheduledMessage.create({ message: 'm' + Math.random().toString(36).slice(2, 6), runAt, availableAt: runAt, timezone: 'UTC', day: 'x', time: 'x', ...extra });
const mkSched = (db, clock, o = {}) => createScheduler({ models: db, now: () => new Date(clock.t), lockTimeoutMs: 60000, maxAttempts: 5, pollMs: 100, log: o.log ?? (() => {}), ...o });

(async () => {
  const T0 = Date.parse('2027-01-01T10:00:00Z');

  // ===== 1. due / not due =====
  let db = mkDb(), clock = { t: T0 }, s = mkSched(db, clock);
  await job(db, new Date(T0 + 10_000));
  check('1a before the time: nothing happens', (await s.tick()) === 0 && db.Message.docs.length === 0 && db.ScheduledMessage.docs[0].status === 'pending');
  clock.t = T0 + 9_999;
  check('1b one millisecond early: still nothing', (await s.tick()) === 0 && db.Message.docs.length === 0);
  clock.t = T0 + 10_000;
  check('1c at the scheduled moment: inserted exactly once', (await s.tick()) === 1 && db.Message.docs.length === 1);
  const j = db.ScheduledMessage.docs[0];
  check('1d job marked done, lock cleared, attempt counted', j.status === 'done' && j.attempts === 1 && !('lockedAt' in j) && +j.processedAt === T0 + 10_000, JSON.stringify({ status: j.status, attempts: j.attempts }));
  check('1e message remembers scheduledFor + jobId', +db.Message.docs[0].scheduledFor === T0 + 10_000 && db.Message.docs[0].jobId === j._id);
  check('1f ticking again does not insert again', (await s.tick()) === 0 && db.Message.docs.length === 1);

  // ===== 2. several due, oldest first =====
  db = mkDb(); clock = { t: T0 + 100_000 }; s = mkSched(db, clock);
  const a = await job(db, new Date(T0 + 30_000), { message: 'third' });
  await job(db, new Date(T0 + 10_000), { message: 'first' });
  await job(db, new Date(T0 + 20_000), { message: 'second' });
  await job(db, new Date(T0 + 500_000), { message: 'future' });
  check('2a processes all due jobs in one tick', (await s.tick()) === 3);
  check('2b in order of scheduled time', db.Message.docs.map((m) => m.message).join() === 'first,second,third', db.Message.docs.map((m) => m.message).join());
  check('2c future job untouched', db.ScheduledMessage.docs.find((d) => d.message === 'future').status === 'pending');

  // ===== 3. SERVER WAS DOWN: new scheduler instance catches up =====
  db = mkDb(); clock = { t: T0 };
  await job(db, new Date(T0 + 1_000), { message: 'due while down 1' });
  await job(db, new Date(T0 + 2_000), { message: 'due while down 2' });
  await job(db, new Date(T0 + 3_600_000), { message: 'tomorrow-ish' });
  // ... the process crashes / restarts. Nothing in memory survives. A NEW scheduler starts on the same database, 10 minutes later:
  clock.t = T0 + 600_000;
  const afterRestart = mkSched(db, clock);
  check('3 jobs that became due while the server was down are delivered after restart', (await afterRestart.tick()) === 2 && db.Message.docs.length === 2 && db.ScheduledMessage.docs[2].status === 'pending');

  // ===== 4. crash AFTER insert, BEFORE marking done =====
  db = mkDb(); clock = { t: T0 + 50_000 }; s = mkSched(db, clock);
  const crashed = await job(db, new Date(T0 + 10_000));
  await db.Message.create({ message: 'x', scheduledFor: crashed.runAt, jobId: crashed._id }); // the earlier attempt got this far
  check('4 retry after such a crash creates NO duplicate and completes the job', (await s.tick()) === 1 && db.Message.docs.length === 1 && db.ScheduledMessage.docs[0].status === 'done');

  // ===== 5. stale locks =====
  db = mkDb(); clock = { t: T0 + 200_000 }; s = mkSched(db, clock);
  await job(db, new Date(T0), { status: 'processing', lockedAt: new Date(T0 + 190_000), attempts: 1, message: 'fresh lock' }); // locked 10 s ago: someone is working on it
  check('5a a recently locked job is left alone', (await s.tick()) === 0 && db.Message.docs.length === 0);
  await job(db, new Date(T0), { status: 'processing', lockedAt: new Date(T0 + 100_000), attempts: 1, message: 'stale lock' }); // locked 100 s ago: owner crashed
  check('5b a job locked longer than the timeout is taken over', (await s.tick()) === 1 && db.Message.docs[0].message === 'stale lock');
  db = mkDb(); s = mkSched(db, clock);
  await job(db, new Date(T0), { status: 'processing', lockedAt: new Date(T0), attempts: 5 });
  await s.tick();
  check('5c a job that already used all its attempts is failed, not retried forever', db.ScheduledMessage.docs[0].status === 'failed' && db.Message.docs.length === 0);

  // ===== 6. failures and retries =====
  db = mkDb(); clock = { t: T0 + 50_000 }; const logs = []; s = mkSched(db, clock, { log: (m) => logs.push(m) });
  await job(db, new Date(T0 + 10_000)); db.Message.failCreate = 1;
  await s.tick();
  let d0 = db.ScheduledMessage.docs[0];
  check('6a insert fails once -> job back to pending with the error, NOT retried in the same tick', d0.status === 'pending' && d0.lastError === 'simulated db failure' && d0.attempts === 1 && db.Message.docs.length === 0 && db.Message.createCalls === 1);
  check('6b retry is postponed by 1 s (backoff); original runAt untouched', +d0.availableAt === clock.t + 1000 && +d0.runAt === T0 + 10_000, `availableAt = now + ${+d0.availableAt - clock.t} ms`);
  check('6c ticking again BEFORE the backoff ends does nothing', (await s.tick()) === 0 && db.Message.createCalls === 1);
  clock.t += 1000;
  await s.tick();
  d0 = db.ScheduledMessage.docs[0];
  check('6d after the backoff the retry succeeds and clears the error', d0.status === 'done' && !('lastError' in d0) && d0.attempts === 2 && db.Message.docs.length === 1);
  check('6e the message still carries the ORIGINAL scheduled time', +db.Message.docs[0].scheduledFor === T0 + 10_000);

  db = mkDb(); clock = { t: T0 + 50_000 }; s = mkSched(db, clock, { log: (m) => logs.push(m) }); await job(db, new Date(T0 + 10_000)); db.Message.failCreate = 99;
  const waits = [];
  for (let i = 0; i < 8; i++) { await s.tick(); const d = db.ScheduledMessage.docs[0]; if (d.status === 'pending') waits.push(+d.availableAt - clock.t); clock.t += 60_000; }
  d0 = db.ScheduledMessage.docs[0];
  check('6f always failing -> backoff 1s,2s,4s,8s then "failed" on the 5th attempt, then left alone', d0.status === 'failed' && d0.attempts === 5 && db.Message.createCalls === 5 && waits.join() === '1000,2000,4000,8000', `waits=${waits.join()} attempts=${d0.attempts} create calls=${db.Message.createCalls}`);
  {
    // 50 ticks in a row WITHOUT time passing (= a brief outage): the job must be tried once, not 5 times.
    const d = mkDb(); const c = { t: T0 + 50_000 }; const sx = mkSched(d, c);
    await job(d, new Date(T0)); d.Message.failCreate = 3;
    for (let i = 0; i < 50; i++) await sx.tick();
    const only = d.ScheduledMessage.docs[0];
    check('6g many polls during a short outage do not burn the attempts', only.attempts === 1 && only.status === 'pending' && d.Message.createCalls === 1, `attempts=${only.attempts}, create calls=${d.Message.createCalls}`);
  }

  // ===== 7. two schedulers (two servers) at once =====
  db = mkDb(); clock = { t: T0 + 100_000 };
  for (let i = 0; i < 20; i++) await job(db, new Date(T0 + i * 1000));
  const sA = mkSched(db, clock), sB = mkSched(db, clock);
  const [na, nb] = await Promise.all([sA.tick(), sB.tick()]);
  check('7 two schedulers sharing the queue: every job handled exactly once', na + nb === 20 && db.Message.docs.length === 20 && new Set(db.Message.docs.map((m) => m.jobId)).size === 20, `A=${na}, B=${nb}`);

  // ===== 8. the polling loop with real timers =====
  db = mkDb();
  const loopLogs = [];
  const live = createScheduler({ models: db, pollMs: 100, log: (m) => loopLogs.push(m) });
  live.start();
  { const at = new Date(Date.now() + 400); await db.ScheduledMessage.create({ message: 'loop test', runAt: at, availableAt: at, timezone: 'UTC', day: 'x', time: 'x' }); }
  await sleep(250);
  check('8a not inserted before its time', db.Message.docs.length === 0);
  await sleep(700);
  check('8b inserted shortly after its time (loop works)', db.Message.docs.length === 1);
  const late = db.Message.docs[0].createdAt - db.Message.docs[0].scheduledFor;
  check('8c lateness is at most about one poll interval', late >= 0 && late < 400, `${late} ms late (poll = 100 ms)`);
  await live.stop();
  { const at = new Date(Date.now() - 1000); await db.ScheduledMessage.create({ message: 'after stop', runAt: at, availableAt: at, timezone: 'UTC', day: 'x', time: 'x' }); }
  await sleep(400);
  check('8d after stop() nothing more is processed', db.Message.docs.length === 1);

  // ===== 9. database down: loop survives and does not spam the log =====
  db = mkDb(); db.ScheduledMessage.failClaim = true;
  const errLogs = [];
  const flaky = createScheduler({ models: db, pollMs: 50, log: (m) => errLogs.push(m) });
  flaky.start(); await sleep(600);
  const spamCount = errLogs.filter((l) => /tick failed/.test(l)).length;
  db.ScheduledMessage.failClaim = false;
  { const at = new Date(Date.now() - 10); await db.ScheduledMessage.create({ message: 'recovered', runAt: at, availableAt: at, timezone: 'UTC', day: 'x', time: 'x' }); }
  await sleep(300);
  await flaky.stop();
  check('9a failing DB: error logged once, not every poll (~12 polls happened)', spamCount === 1, `logged ${spamCount}x`);
  check('9b loop keeps running and recovers when the DB is back', db.Message.docs.length === 1);

  // ===== 10. service + HTTP end to end =====
  db = mkDb();
  const service = createScheduleService({ models: db, defaultTimezone: 'UTC' });
  const app = express(); app.use(express.json()); app.use('/api/schedule', createScheduleRouter({ service }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const srv = app.listen(0); const base = `http://localhost:${srv.address().port}/api/schedule`;
  const post = (body, raw) => fetch(base, { method: 'POST', headers: raw ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }, body: raw ?? JSON.stringify(body) });

  const target = new Date(Date.now() + 2500); // 2.5 s from now, expressed as day + time in UTC
  const day = target.toISOString().slice(0, 10), time = target.toISOString().slice(11, 19);
  let res = await post({ message: '  Hello from the future  ', day, time, timezone: 'UTC' });
  const created = await res.json();
  check('10a POST -> 201 + Location + pending job', res.status === 201 && res.headers.get('location') === `/api/schedule/${created.id}` && created.status === 'pending' && created.message === 'Hello from the future', JSON.stringify(created));
  check('10b nothing is in "messages" yet', db.Message.docs.length === 0);
  const sched = createScheduler({ models: db, pollMs: 100, log: () => {} }); sched.start();
  await sleep(1000);
  res = await fetch(`${base}/${created.id}`); let st = await res.json();
  check('10c 1 s later the job is still pending', st.status === 'pending');
  await sleep(2500);
  st = await (await fetch(`${base}/${created.id}`)).json();
  check('10d after its time the job is done', st.status === 'done' && st.processedAt, JSON.stringify({ status: st.status, attempts: st.attempts }));
  const delivered = await (await fetch(`${base}/delivered?limit=5`)).json();
  check('10e GET /delivered shows the message, inserted at (about) the scheduled second', delivered.data.length === 1 && delivered.data[0].message === 'Hello from the future' && delivered.data[0].delayMs >= 0 && delivered.data[0].delayMs < 1500, JSON.stringify(delivered.data[0]));
  await sched.stop();

  // validation through HTTP
  const expect400 = async (label, body, re, raw) => { const r = await post(body, raw); const j = await r.json(); check('10f ' + label, r.status === 400 && re.test(j.error), `${r.status} ${j.error}`); };
  await expect400('missing message', { day, time }, /message is required/);
  await expect400('blank message', { message: '   ', day, time }, /message is required/);
  await expect400('message is not a string', { message: 42, day, time }, /message is required/);
  await expect400('message too long', { message: 'x'.repeat(1001), day, time }, /at most 1000/);
  await expect400('past time', { message: 'm', day: '2020-01-01', time: '10:00', timezone: 'UTC' }, /not in the future/);
  await expect400('bad time zone', { message: 'm', day: '2999-01-01', time: '10:00', timezone: 'Nowhere/Land' }, /IANA/);
  await expect400('bad JSON', null, /JSON|Unexpected|Expected/i, '{"message": ');
  const noBody = await fetch(base, { method: 'POST' });
  check('10f no body at all -> 400 with help', noBody.status === 400 && /JSON body/.test((await noBody.json()).error));
  const arr = await post(null, '[1,2]');
  check('10f JSON array instead of object -> 400', arr.status === 400);
  check('10g GET with a malformed id -> 404', (await fetch(`${base}/not-an-id`)).status === 404);
  check('10g GET with an unknown id -> 404', (await fetch(`${base}/` + 'a'.repeat(24))).status === 404);
  check('10g delivered limit=0 -> 400', (await fetch(`${base}/delivered?limit=0`)).status === 400);
  srv.close();

  // ===== 11. real Mongoose models =====
  const SM = real.ScheduledMessage, MS = real.Message;
  const bad = (m) => { const e = m.validateSync(); return e ? Object.keys(e.errors).join() : 'valid'; };
  const okDoc = { message: ' hi ', runAt: new Date(), availableAt: new Date(), timezone: 'UTC', day: '2027-01-01', time: '10:00:00' };
  check('11a ScheduledMessage: complete doc is valid, defaults applied, message trimmed', bad(new SM(okDoc)) === 'valid' && new SM(okDoc).status === 'pending' && new SM(okDoc).attempts === 0 && new SM(okDoc).message === 'hi');
  check('11b ScheduledMessage: missing fields / bad status / too long rejected', /message/.test(bad(new SM({}))) && /availableAt/.test(bad(new SM({}))) && /status/.test(bad(new SM({ ...okDoc, status: 'weird' }))) && /message/.test(bad(new SM({ ...okDoc, message: 'x'.repeat(1001) }))));
  check('11c Message: jobId required', /jobId/.test(bad(new MS({ message: 'a', scheduledFor: new Date() }))));
  const idx = (m) => JSON.stringify(m.schema.indexes());
  check('11d indexes: {status,availableAt} for the queue; unique jobId on messages', idx(SM).includes('"status":1,"availableAt":1') && /"jobId":1.*"unique":true/.test(idx(MS)), idx(SM) + ' | ' + idx(MS));
  // the real claim query must cast cleanly against the real schema
  const now = new Date();
  const q = SM.findOneAndUpdate({ $or: [{ status: 'pending', availableAt: { $lte: now } }, { status: 'processing', lockedAt: { $lte: new Date(now - 60000) } }] }, { $set: { status: 'processing', lockedAt: now }, $inc: { attempts: 1 } }, { sort: { availableAt: 1 }, returnDocument: 'after' });
  const cast = q.cast(SM);
  check('11e real claim query casts against the schema; options are right', cast.$or[0].availableAt.$lte instanceof Date && q.getOptions().returnDocument === 'after' && q.getOptions().sort.availableAt === 1 && '$inc' in q.getUpdate());

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
