const fs = require('fs');
const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const { parse } = require(require.resolve('csv-parse/sync', { paths: [P] }));
const { runImport } = require(P + 'src/services/importRunner');
const { createPersister } = require(P + 'src/services/persistBatch');
const csvPath = require('path').join(__dirname, 'fixtures', 'data-sheet.csv');
const scratch = require('os').tmpdir().replace(/\\/g, '/') + '/';
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };

// ---- A tiny in-memory imitation of the Mongoose methods persistBatch uses ----
class FakeModel {
  constructor(name) { this.name = name; this.docs = []; this.n = 1; this.bulkCalls = 0; }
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
    this.bulkCalls++; let upsertedCount = 0, matchedCount = 0;
    for (const { updateOne: { filter, update, upsert } } of ops) {
      const doc = this.docs.find((d) => this._m(d, filter));
      if (doc) { matchedCount++; Object.assign(doc, update.$set || {}); }
      else if (upsert) {
        upsertedCount++;
        const nd = { _id: this.name + this.n++ };
        for (const [k, v] of Object.entries(filter)) if (v !== null) nd[k] = v;
        Object.assign(nd, update.$setOnInsert || {}, update.$set || {});
        this.docs.push(nd);
      }
    }
    return { upsertedCount, matchedCount };
  }
}
const mk = () => ({ Agent: new FakeModel('A'), User: new FakeModel('U'), UserAccount: new FakeModel('AC'), LOB: new FakeModel('L'), Carrier: new FakeModel('C'), Policy: new FakeModel('P') });

(async () => {
  // ===== 1. runImport batching (fake persist) =====
  const sizes = [];
  const prog = [];
  const s1 = await runImport({ filePath: csvPath, originalName: 'data-sheet.csv', persist: async (b) => { sizes.push(b.length); }, onProgress: (p) => prog.push(p.rowsRead) });
  check('1. batches of 500', JSON.stringify(sizes) === '[500,500,198]', JSON.stringify(sizes));
  check('1. summary counts', s1.rowsRead === 1198 && s1.accepted === 1198 && s1.rejected === 0, JSON.stringify({ r: s1.rowsRead, a: s1.accepted }));
  check('1. progress reported', prog.length === 3 && prog[prog.length - 1] === 1198, JSON.stringify(prog));

  // bad rows: 2 broken rows among good ones
  const bad = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).slice(0, 6);
  bad[2] = bad[2].replace(/2018-11-09/g, 'soon');         // invalid start/end date on data row 2
  bad[4] = bad[4].replace(/,[A-Z0-9]{12},/, ',,');         // blank policy number on data row 4
  fs.writeFileSync(scratch + 'bad-rows.csv', bad.join('\n'));
  const s2 = await runImport({ filePath: scratch + 'bad-rows.csv', originalName: 'bad-rows.csv', persist: async () => {} });
  check('1. rejects counted with row numbers', s2.rejected === 2 && s2.rejectedSamples.map((x) => x.row).join() === '2,4', JSON.stringify(s2.rejectedSamples));

  // ===== 2. persistBatch against the fake DB =====
  const records = parse(fs.readFileSync(csvPath), { columns: true, skip_empty_lines: true, bom: true });
  const models = mk();
  const per = createPersister(models);
  await runImport({ filePath: csvPath, originalName: 'x.csv', persist: per.persistBatch });
  const c = per.created;
  check('2. created counts', c.agents === 3 && c.categories === 19 && c.carriers === 46 && c.users === 1198 && c.accounts === 1198 && c.policies === 1198, JSON.stringify(c));
  check('2. docs stored', models.Policy.docs.length === 1198 && models.User.docs.length === 1198 && models.Agent.docs.length === 3);
  // every policy points to the RIGHT user/category/carrier/agent/account
  const byId = (m) => new Map(m.docs.map((d) => [d._id, d]));
  const U = byId(models.User), L = byId(models.LOB), C = byId(models.Carrier), A = byId(models.Agent), AC = byId(models.UserAccount);
  const rowByPolicy = new Map(records.map((r) => [r.policy_number, r]));
  let wrong = 0;
  for (const p of models.Policy.docs) {
    const r = rowByPolicy.get(p.policyNumber);
    if (U.get(p.userId)?.firstName !== r.firstname.trim() || L.get(p.categoryId)?.categoryName !== r.category_name || C.get(p.carrierId)?.companyName !== r.company_name || A.get(p.agentId)?.name !== r.agent || AC.get(p.accountId)?.accountName !== r.account_name || AC.get(p.accountId)?.userId !== p.userId) wrong++;
  }
  check('2. every policy links to the right documents', wrong === 0, `(${wrong} wrong)`);
  console.log('   user sample:', JSON.stringify(models.User.docs[0]));
  console.log('   bulkWrite calls on Policy:', models.Policy.bulkCalls, '(1198 rows in 3 batches)');

  // ===== 3. re-upload the same file: no duplicates =====
  const per2 = createPersister(models);
  await runImport({ filePath: csvPath, originalName: 'x.csv', persist: per2.persistBatch });
  const c2 = per2.created, m2 = per2.matched;
  const zero = Object.values(c2).every((v) => v === 0);
  check('3. re-upload creates nothing new', zero, JSON.stringify(c2));
  check('3. re-upload matches existing', m2.users === 1198 && m2.accounts === 1198 && m2.policies === 1198, JSON.stringify(m2));
  check('3. re-upload also reports the agents / categories / carriers it found', m2.agents === 3 && m2.categories === 19 && m2.carriers === 46, JSON.stringify(m2));
  const m1 = per.matched;
  check('3. first upload found none of them already there', m1.agents === 0 && m1.categories === 0 && m1.carriers === 0, JSON.stringify(m1));
  check('3. collection sizes unchanged', models.Policy.docs.length === 1198 && models.User.docs.length === 1198 && models.Carrier.docs.length === 46);

  // ===== 4. persister handles a user with no email & shared emails =====
  const m4 = mk(); const p4 = createPersister(m4);
  const row = (name, email, pol) => ({ agent: undefined, user: { firstName: name, email, userType: 'Active Client' }, account: undefined, category: { categoryName: 'Condo' }, carrier: { companyName: 'X' }, policy: { policyNumber: pol, startDate: new Date('2019-01-01'), endDate: new Date('2020-01-01') } });
  await p4.persistBatch([row('Ann A', 'shared@x.com', 'P1'), row('Bob B', 'shared@x.com', 'P2'), row('Cy C', undefined, 'P3'), row('Ann A', 'shared@x.com', 'P4')]);
  check('4. shared email -> 2 users; no-email user ok; same user twice -> one user', m4.User.docs.length === 3 && m4.Policy.docs.length === 4, `users=${m4.User.docs.length} policies=${m4.Policy.docs.length}`);
  const ann = m4.User.docs.find((u) => u.firstName === 'Ann A')._id;
  check('4. both Ann policies share one user id', m4.Policy.docs.filter((p) => p.userId === ann).length === 2);

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
})();

