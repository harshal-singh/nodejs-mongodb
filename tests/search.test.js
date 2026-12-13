const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const express = require(P + 'node_modules/express');
const mongoose = require(P + 'node_modules/mongoose');
const { runImport } = require(P + 'src/services/importRunner');
const { createPersister } = require(P + 'src/services/persistBatch');
const { createPolicySearch, parseSearchQuery, escapeRegex } = require(P + 'src/services/policySearch');
const createPolicyRouter = require(P + 'src/routes/policy.routes');
const realModels = require(P + 'src/models');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

// ---------- fake DB (supports what persistBatch AND policySearch use) ----------
class FakeModel {
  constructor(name) { this.name = name; this.docs = []; this.n = 1; this.populates = []; }
  _m(doc, f) {
    if (f.$or) return f.$or.some((x) => this._m(doc, x));
    return Object.entries(f).every(([k, v]) => {
      const dv = doc[k];
      if (v instanceof RegExp) return typeof dv === 'string' && v.test(dv);
      if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(dv);
      if (v === null) return dv === undefined || dv === null;
      return String(dv) === String(v);
    });
  }
  find(f) {
    let out = this.docs.filter((d) => this._m(d, f));
    const self = this, pops = [];
    const c = {
      select: () => c,
      sort: (s) => { const [[k, dir]] = Object.entries(s); out = [...out].sort((a, b) => (a[k] < b[k] ? -dir : a[k] > b[k] ? dir : String(a._id).localeCompare(String(b._id)))); return c; },
      skip: (n) => { out = out.slice(n); return c; },
      limit: (n) => { out = out.slice(0, n); return c; },
      populate: (path, fields) => { pops.push([path, fields]); self.populates.push(path); return c; },
      lean: async () => out.map((d) => {
        const copy = { ...d };
        for (const [path, fields] of pops) {
          const target = refs[path]; const ref = target.docs.find((x) => x._id === d[path]);
          if (ref) { const keep = fields.split(' '); copy[path] = Object.fromEntries(Object.entries(ref).filter(([k]) => k === '_id' || keep.includes(k))); }
        }
        return copy;
      }),
    };
    return c;
  }
  async countDocuments(f) { return this.docs.filter((d) => this._m(d, f)).length; }
  async bulkWrite(ops) {
    let upsertedCount = 0, matchedCount = 0;
    for (const { updateOne: { filter, update, upsert } } of ops) {
      const doc = this.docs.find((d) => this._m(d, filter));
      if (doc) { matchedCount++; Object.assign(doc, update.$set || {}); }
      else if (upsert) { upsertedCount++; const nd = { _id: this.name + this.n++ }; for (const [k, v] of Object.entries(filter)) if (v !== null) nd[k] = v; Object.assign(nd, update.$setOnInsert || {}, update.$set || {}); this.docs.push(nd); }
    }
    return { upsertedCount, matchedCount };
  }
}
const fake = { Agent: new FakeModel('A'), User: new FakeModel('U'), UserAccount: new FakeModel('AC'), LOB: new FakeModel('L'), Carrier: new FakeModel('C'), Policy: new FakeModel('P') };
const refs = { userId: fake.User, categoryId: fake.LOB, carrierId: fake.Carrier, agentId: fake.Agent, accountId: fake.UserAccount };

(async () => {
  // ===== A. pure helpers =====
  check('A1 escapeRegex neutralises specials', new RegExp(escapeRegex('a.b*(x)')).test('a.b*(x)') && !new RegExp(escapeRegex('a.b')).test('aXb'));
  check('A2 hostile regex input is harmless', new RegExp(escapeRegex('(a+)+$'), 'i').test('(a+)+$'));
  check('A3 query ok + trims + defaults', JSON.stringify(parseSearchQuery({ username: '  Lura ' })) === '{"username":"Lura","page":1,"limit":20}');
  check('A4 page/limit parsed to numbers', JSON.stringify(parseSearchQuery({ username: 'x', page: '3', limit: '50' })) === '{"username":"x","page":3,"limit":50}');
  for (const [label, q] of [['missing username', {}], ['blank username', { username: '   ' }], ['array username', { username: ['a', 'b'] }], ['object username (NoSQL injection)', { username: { $ne: '' } }], ['page=0', { username: 'x', page: '0' }], ['page=abc', { username: 'x', page: 'abc' }], ['limit=101', { username: 'x', limit: '101' }], ['limit=1.5', { username: 'x', limit: '1.5' }], ['username 101 chars', { username: 'a'.repeat(101) }]]) {
    const e = throws(() => parseSearchQuery(q));
    check('A5 rejects ' + label, e && e.status === 400, e ? '-> ' + e.message : '');
  }

  // ===== B. schema sanity: every populate path exists and has a ref =====
  const refNames = { userId: 'User', categoryId: 'LOB', carrierId: 'Carrier', agentId: 'Agent', accountId: 'UserAccount' };
  const okRefs = Object.entries(refNames).every(([path, name]) => realModels.Policy.schema.path(path)?.options.ref === name && mongoose.modelNames().includes(name));
  check('B1 populate paths match Policy schema refs & registered models', okRefs);
  const q = realModels.Policy.find({ userId: { $in: [new mongoose.Types.ObjectId()] } }).sort({ startDate: -1, _id: 1 }).skip(20).limit(20).populate('userId', 'firstName');
  check('B2 real Mongoose query builds (sort/skip/limit/populate)', JSON.stringify(q.getOptions()) === '{"sort":{"startDate":-1,"_id":1},"skip":20,"limit":20}' && q.getPopulatedPaths().join() === 'userId', JSON.stringify(q.getOptions()));

  // ===== C. service against fake DB loaded with the REAL csv =====
  const per = createPersister(fake);
  await runImport({ filePath: require('path').join(__dirname, 'fixtures', 'data-sheet.csv'), originalName: 'x.csv', persist: per.persistBatch });
  const { searchPoliciesByUsername } = createPolicySearch(fake);

  let r = await searchPoliciesByUsername({ username: 'lura lucca', page: 1, limit: 20 });
  check('C1 case-insensitive search finds Lura', r.total === 1 && r.matchedUsers === 1 && r.data[0].user.firstName === 'Lura Lucca', JSON.stringify(r.data[0]));
  check('C2 DTO has category/carrier/agent/account names', r.data[0].category === 'Commercial Auto' && r.data[0].carrier === 'Integon Gen Ins Corp' && r.data[0].agent === 'Alex Watson' && r.data[0].account === 'Lura Lucca & Owen Dodson');
  check('C3 DTO hides internal fields', !('categoryId' in r.data[0]) && !('__v' in r.data[0]) && !('userId' in r.data[0]));
  r = await searchPoliciesByUsername({ username: 'zzzz-nobody', page: 1, limit: 20 });
  check('C4 no match -> empty result, not an error', r.total === 0 && r.data.length === 0 && r.totalPages === 0);
  r = await searchPoliciesByUsername({ username: 'a', page: 1, limit: 20 });
  const total = r.total;
  check('C5 broad search is paginated', r.data.length === 20 && total > 20 && r.totalPages === Math.ceil(total / 20), `total=${total} pages=${r.totalPages}`);
  const seen = new Set(); let pages = 0, sorted = true, prev = null;
  for (let p = 1; p <= r.totalPages; p++) {
    const x = await searchPoliciesByUsername({ username: 'a', page: p, limit: 20 }); pages++;
    for (const row of x.data) { seen.add(row.id); if (prev && row.startDate > prev) sorted = false; prev = row.startDate; }
  }
  check('C6 paging visits every policy exactly once', seen.size === total, `${seen.size}/${total} over ${pages} pages`);
  check('C7 newest first', sorted);
  r = await searchPoliciesByUsername({ username: '.', page: 1, limit: 20 });
  check('C8 "." is literal (only "Kenneth Burton, Jr." has one, not all 1198)', r.total === 1 && r.data[0].user.firstName === 'Kenneth Burton, Jr.', 'total=' + r.total);

  // ===== D. HTTP =====
  const mini = express();
  let received;
  mini.use('/api/policies', createPolicyRouter({ searchPoliciesByUsername: async (p) => { received = p; return { ok: true }; } }));
  mini.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const srv = mini.listen(0); const base = 'http://localhost:' + srv.address().port;
  let res = await fetch(base + '/api/policies/search?username=%20Lura%20&page=2&limit=5');
  check('D1 route passes parsed params to service', res.status === 200 && JSON.stringify(received) === '{"username":"Lura","page":2,"limit":5}', JSON.stringify(received));
  res = await fetch(base + '/api/policies/search');
  check('D2 missing username -> 400 JSON', res.status === 400 && /username/.test((await res.json()).error));
  res = await fetch(base + '/api/policies/search?username[$ne]=x');
  check('D3 username[$ne]=x -> 400 (no injection)', res.status === 400);
  res = await fetch(base + '/api/policies/search?username=a&username=b');
  check('D4 repeated username -> 400', res.status === 400);
  srv.close();

  // real app: only requests that fail validation (they never reach the DB)
  const app = require(P + 'src/app');
  const s2 = app.listen(0); const b2 = 'http://localhost:' + s2.address().port;
  res = await fetch(b2 + '/api/policies/search?username=');
  const body = await res.json();
  check('D5 real app: error handler returns 400 + message', res.status === 400 && /required/.test(body.error), JSON.stringify(body));
  s2.close();

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();

