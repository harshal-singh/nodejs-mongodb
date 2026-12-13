const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const express = require(P + 'node_modules/express');
const mongoose = require(P + 'node_modules/mongoose');
const { aggregate } = require(P + 'node_modules/mingo');
const { runImport } = require(P + 'src/services/importRunner');
const { createPersister } = require(P + 'src/services/persistBatch');
const { createPolicyAggregate, parseAggregateQuery, buildPipeline } = require(P + 'src/services/policyAggregate');
const createPolicyRouter = require(P + 'src/routes/policy.routes');
const realModels = require(P + 'src/models');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

class FakeModel {
  constructor(name) { this.name = name; this.docs = []; this.n = 1; }
  _m(doc, f) {
    if (f.$or) return f.$or.some((x) => this._m(doc, x));
    return Object.entries(f).every(([k, v]) => {
      const dv = doc[k];
      if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(dv);
      if (v === null) return dv === undefined || dv === null;
      return String(dv) === String(v);
    });
  }
  find(f) { const out = this.docs.filter((d) => this._m(d, f)); const c = { select: () => c, lean: async () => out.map((d) => ({ ...d })) }; return c; }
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

// Stand-in "models" for createPolicyAggregate: collection names come from the REAL models,
// and Policy.aggregate runs the pipeline in memory with mingo over the fake collections.
const resolver = { policies: fake.Policy.docs, users: fake.User.docs, lobs: fake.LOB.docs, carriers: fake.Carrier.docs };
const standIn = {
  Policy: { aggregate: async (pipeline) => aggregate(fake.Policy.docs, pipeline, { collectionResolver: (n) => resolver[n] }) },
  User: { collection: { name: realModels.User.collection.name } },
  LOB: { collection: { name: realModels.LOB.collection.name } },
  Carrier: { collection: { name: realModels.Carrier.collection.name } },
};

(async () => {
  // ===== validation =====
  check('V1 defaults', JSON.stringify(parseAggregateQuery({})) === '{"page":1,"limit":20,"sort":"policies","minPolicies":1}');
  check('V2 values parsed', JSON.stringify(parseAggregateQuery({ page: '2', limit: '5', sort: 'name', minPolicies: '3' })) === '{"page":2,"limit":5,"sort":"name","minPolicies":3}');
  for (const [label, q] of [['sort=evil', { sort: 'evil' }], ['sort=user.email (field name from URL)', { sort: 'user.email' }], ['sort as object', { sort: { $ne: 1 } }], ['minPolicies=0', { minPolicies: '0' }], ['limit=101', { limit: '101' }], ['page=-1', { page: '-1' }]]) {
    const e = throws(() => parseAggregateQuery(q));
    check('V3 rejects ' + label, e && e.status === 400, e ? '-> ' + e.message : '');
  }

  // ===== real-Mongoose sanity =====
  check('R1 real collection names', realModels.User.collection.name === 'users' && realModels.LOB.collection.name === 'lobs' && realModels.Carrier.collection.name === 'carriers' && realModels.Policy.collection.name === 'policies');
  const p0 = buildPipeline({ page: 1, limit: 20, sort: 'policies', minPolicies: 1 }, { users: 'users', categories: 'lobs', carriers: 'carriers' });
  const built = realModels.Policy.aggregate(p0).pipeline();
  check('R2 real Policy.aggregate accepts the pipeline', built.length === p0.length && JSON.stringify(built) === JSON.stringify(p0), `${built.length} stages`);
  check('R3 stage order', p0.map((s) => Object.keys(s)[0]).join(' ') === '$sort $lookup $lookup $unwind $unwind $group $match $lookup $unwind $sort $facet', p0.map((s) => Object.keys(s)[0]).join(' '));

  // ===== load real CSV into the fake DB, then add multi-policy users =====
  const per = createPolicyAggregate && createPersister(fake);
  await runImport({ filePath: require('path').join(__dirname, 'fixtures', 'data-sheet.csv'), originalName: 'x.csv', persist: per.persistBatch });
  const [u1, u2] = fake.User.docs;
  const cat = (n) => fake.LOB.docs.find((c) => c.categoryName === n)._id;
  const car = fake.Carrier.docs[5]._id;
  const extra = (num, user, c, start, end) => fake.Policy.docs.push({ _id: 'PX' + num, policyNumber: 'EXTRA' + num, startDate: new Date(start), endDate: new Date(end), categoryId: cat(c), carrierId: car, userId: user._id });
  extra(1, u1, 'Homeowners', '2021-03-01', '2022-03-01');
  extra(2, u1, 'Condo', '2020-01-15', '2021-01-15');
  extra(3, u1, 'Homeowners', '2022-06-01', '2023-06-01');   // same category again -> categories must stay distinct
  extra(4, u2, 'Renters', '2019-05-05', '2020-05-05');
  fake.Policy.docs.push({ _id: 'PG', policyNumber: 'GHOST1', startDate: new Date('2020-01-01'), endDate: new Date('2021-01-01'), categoryId: cat('Condo'), carrierId: car, userId: 'U-DOES-NOT-EXIST' }); // dangling user
  fake.Policy.docs.push({ _id: 'PN', policyNumber: 'NOCAT1', startDate: new Date('2023-01-01'), endDate: new Date('2024-01-01'), categoryId: 'L-DOES-NOT-EXIST', carrierId: car, userId: u2._id }); // dangling category
  const totalPolicies = fake.Policy.docs.length; // 1198 + 4 + 2

  const { aggregatePoliciesByUser } = createPolicyAggregate(standIn);
  const run = (o = {}) => aggregatePoliciesByUser({ page: 1, limit: 20, sort: 'policies', minPolicies: 1, ...o });

  // ===== default view =====
  let r = await run();
  check('A1 1198 users counted (ghost user excluded)', r.totalUsers === 1198 && r.totalPages === 60, `totalUsers=${r.totalUsers} pages=${r.totalPages}`);
  check('A2 page has 20 users', r.data.length === 20);
  const first = r.data[0], second = r.data[1];
  check('A3 most policies first', first.user.firstName === u1.firstName && first.policyCount === 4 && second.policyCount === 3, `${first.policyCount}, ${second.policyCount}`);
  check('A4 counts never increase down the page', r.data.every((x, i) => i === 0 || x.policyCount <= r.data[i - 1].policyCount));
  check('A5 policies newest first', first.policies.map((p) => p.policyNumber.slice(0, 5)).join() !== '' && first.policies.every((p, i) => i === 0 || first.policies[i - 1].startDate >= p.startDate), first.policies.map((p) => p.startDate.toISOString().slice(0, 10)).join(' > '));
  const origCat = fake.LOB.docs.find((c) => c._id === fake.Policy.docs[0].categoryId).categoryName;
  check('A6 categories distinct + sorted', JSON.stringify(first.categories) === JSON.stringify([...new Set(['Condo', 'Homeowners', origCat])].sort()), JSON.stringify(first.categories));
  const starts = fake.Policy.docs.filter((p) => p.userId === u1._id).map((p) => +p.startDate), ends = fake.Policy.docs.filter((p) => p.userId === u1._id).map((p) => +p.endDate);
  check('A7 earliestStart / latestEnd correct', +first.earliestStart === Math.min(...starts) && +first.latestEnd === Math.max(...ends));
  check('A8 names, not ids, in policies', first.policies.every((p) => typeof p.category === 'string' && typeof p.carrier === 'string'), JSON.stringify(first.policies[0]));
  check('A9 user info attached', first.user.email === u1.email && first.user.id === u1._id && first.user.state === u1.state);
  check('A10 dangling CATEGORY keeps the policy with category null', (() => { const u = r.data.find((x) => x.user.id === u2._id); const p = u.policies.find((x) => x.policyNumber === 'NOCAT1'); return u.policyCount === 3 && p && p.category === null; })());

  // ===== paging covers everything exactly once =====
  let seenUsers = new Set(), sum = 0;
  for (let p = 1; p <= r.totalPages; p++) { const x = await run({ page: p }); for (const row of x.data) { seenUsers.add(row.user.id); sum += row.policyCount; } }
  check('P1 every user once across pages', seenUsers.size === 1198);
  check('P2 policy counts add up (all policies except the dangling-user one)', sum === totalPolicies - 1, `sum=${sum} expected=${totalPolicies - 1}`);
  const a = await run({ page: 1, limit: 5 }), b = await run({ page: 2, limit: 5 });
  check('P3 pages do not overlap', a.data.length === 5 && b.data.every((x) => !a.data.some((y) => y.user.id === x.user.id)));
  r = await run({ page: 999 });
  check('P4 page beyond the end -> empty data, correct totals', r.data.length === 0 && r.totalUsers === 1198);

  // ===== filters / sorting =====
  r = await run({ minPolicies: 2 });
  check('F1 minPolicies=2 -> only the 2 multi-policy users', r.totalUsers === 2 && r.data.map((x) => x.policyCount).join() === '4,3', JSON.stringify(r.data.map((x) => x.policyCount)));
  r = await run({ minPolicies: 5 });
  check('F2 minPolicies=5 -> nobody (and no crash on empty $count)', r.totalUsers === 0 && r.data.length === 0 && r.totalPages === 0);
  r = await run({ sort: 'name', limit: 100 });
  const names = r.data.map((x) => x.user.firstName);
  check('F3 sort=name ascending', names.every((n, i) => i === 0 || names[i - 1] <= n), names.slice(0, 3).join(' | '));

  // ===== empty database =====
  const empty = createPolicyAggregate({ ...standIn, Policy: { aggregate: async (p) => aggregate([], p, { collectionResolver: (n) => resolver[n] }) } });
  const e = await empty.aggregatePoliciesByUser({ page: 1, limit: 20, sort: 'policies', minPolicies: 1 });
  check('E1 no policies at all -> totals 0, no crash', e.totalUsers === 0 && e.data.length === 0 && e.totalPages === 0);

  // ===== HTTP =====
  const mini = express(); let received;
  mini.use('/api/policies', createPolicyRouter({ aggregatePoliciesByUser: async (p) => { received = p; return { ok: true }; }, searchPoliciesByUsername: async () => ({}) }));
  mini.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const srv = mini.listen(0); const base = 'http://localhost:' + srv.address().port;
  let res = await fetch(base + '/api/policies/aggregate?page=2&limit=5&sort=name&minPolicies=2');
  check('H1 route passes parsed params', res.status === 200 && JSON.stringify(received) === '{"page":2,"limit":5,"sort":"name","minPolicies":2}', JSON.stringify(received));
  res = await fetch(base + '/api/policies/aggregate');
  check('H2 defaults applied', JSON.stringify(received) === '{"page":1,"limit":20,"sort":"policies","minPolicies":1}');
  res = await fetch(base + '/api/policies/aggregate?sort=evil');
  check('H3 bad sort -> 400 with message', res.status === 400 && /sort must be one of: policies, name/.test((await res.json()).error));
  // Close the server (and its keep-alive sockets) and let Node exit by itself.
  // Calling process.exit() while sockets are still closing triggers a libuv
  // assertion on Windows.
  await new Promise((resolve) => { srv.close(resolve); srv.closeAllConnections(); });

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exitCode = failures ? 1 : 0;
})();
