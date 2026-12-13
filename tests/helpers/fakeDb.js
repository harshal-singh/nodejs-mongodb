// In-memory stand-ins for the Mongoose models, shared by the demo harness.
// They implement only the handful of methods this project's services call.
// (The automated tests keep their own smaller copies next to each test.)

const crypto = require('crypto');
const path = require('path');
const { aggregate } = require(path.join(__dirname, '..', '..', 'node_modules', 'mingo'));

/** The six data collections: used by persistBatch, search, aggregate and stats. */
class FakeModel {
  constructor(prefix, collectionName) {
    this.prefix = prefix;
    this.docs = [];
    this.n = 1;
    this.collection = { name: collectionName };
    this.refs = {}; // filled in by createFakeModels(): which model a populate() path points at
  }

  _match(doc, filter) {
    if (filter.$or) return filter.$or.some((f) => this._match(doc, f));
    return Object.entries(filter).every(([key, cond]) => {
      const value = doc[key];
      if (cond instanceof RegExp) return typeof value === 'string' && cond.test(value);
      if (cond && typeof cond === 'object' && '$in' in cond) return cond.$in.includes(value);
      if (cond === null) return value === undefined || value === null;
      return String(value) === String(cond);
    });
  }

  find(filter = {}) {
    let out = this.docs.filter((d) => this._match(d, filter));
    const populates = [];
    const chain = {
      select: () => chain,
      sort: (spec) => {
        const [[key, dir]] = Object.entries(spec);
        out = [...out].sort((a, b) => (a[key] < b[key] ? -dir : a[key] > b[key] ? dir : String(a._id).localeCompare(String(b._id))));
        return chain;
      },
      skip: (n) => ((out = out.slice(n)), chain),
      limit: (n) => ((out = out.slice(0, n)), chain),
      populate: (field, fields) => (populates.push([field, fields]), chain),
      lean: async () =>
        out.map((doc) => {
          const copy = { ...doc };
          for (const [field, fields] of populates) {
            const target = this.refs[field];
            const ref = target?.docs.find((x) => x._id === doc[field]);
            if (ref) {
              const keep = fields.split(' ');
              copy[field] = Object.fromEntries(Object.entries(ref).filter(([k]) => k === '_id' || keep.includes(k)));
            }
          }
          return copy;
        }),
    };
    return chain;
  }

  async countDocuments(filter = {}) {
    return this.docs.filter((d) => this._match(d, filter)).length;
  }

  async bulkWrite(ops) {
    let upsertedCount = 0;
    let matchedCount = 0;
    for (const { updateOne: { filter, update, upsert } } of ops) {
      const doc = this.docs.find((d) => this._match(d, filter));
      if (doc) {
        matchedCount++;
        Object.assign(doc, update.$set || {});
      } else if (upsert) {
        upsertedCount++;
        const created = { _id: this.prefix + this.n++ };
        for (const [k, v] of Object.entries(filter)) if (v !== null) created[k] = v;
        Object.assign(created, update.$setOnInsert || {}, update.$set || {});
        this.docs.push(created);
      }
    }
    return { upsertedCount, matchedCount };
  }
}

/** The two queue collections used by the scheduler. */
class FakeQueueModel {
  constructor(uniqueField) {
    this.docs = [];
    this.uniqueField = uniqueField;
  }

  _match(doc, filter) {
    if (filter.$or) return filter.$or.some((f) => this._match(doc, f));
    return Object.entries(filter).every(([key, cond]) => {
      if (cond && typeof cond === 'object' && '$lte' in cond) return doc[key] !== undefined && +doc[key] <= +cond.$lte;
      return String(doc[key]) === String(cond);
    });
  }

  _apply(doc, update) {
    Object.assign(doc, update.$set || {});
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
    for (const k of Object.keys(update.$unset || {})) delete doc[k];
  }

  async create(data) {
    if (this.uniqueField && this.docs.some((d) => String(d[this.uniqueField]) === String(data[this.uniqueField]))) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    const now = new Date();
    const doc = { _id: crypto.randomBytes(12).toString('hex'), status: 'pending', attempts: 0, createdAt: now, updatedAt: now, ...data };
    this.docs.push(doc);
    return { ...doc };
  }

  async findOneAndUpdate(filter, update, options) {
    const hits = this.docs.filter((d) => this._match(d, filter));
    if (options.sort?.availableAt) hits.sort((a, b) => +a.availableAt - +b.availableAt);
    const doc = hits[0];
    if (!doc) return null;
    this._apply(doc, update);
    return { ...doc };
  }

  async updateOne(filter, update) {
    const doc = this.docs.find((d) => this._match(d, filter));
    if (doc) this._apply(doc, update);
  }

  findById(id) {
    const doc = this.docs.find((d) => d._id === id);
    return { lean: async () => (doc ? { ...doc } : null) };
  }

  find() {
    let out = [...this.docs];
    const chain = {
      sort: () => ((out = out.sort((a, b) => +b.createdAt - +a.createdAt)), chain),
      limit: (n) => ((out = out.slice(0, n)), chain),
      lean: async () => out.map((d) => ({ ...d })),
    };
    return chain;
  }

  async countDocuments() {
    return this.docs.length;
  }
}

function createFakeModels() {
  const models = {
    Agent: new FakeModel('A', 'agents'),
    User: new FakeModel('U', 'users'),
    UserAccount: new FakeModel('AC', 'user_accounts'),
    LOB: new FakeModel('L', 'lobs'),
    Carrier: new FakeModel('C', 'carriers'),
    Policy: new FakeModel('P', 'policies'),
    ScheduledMessage: new FakeQueueModel(),
    Message: new FakeQueueModel('jobId'),
  };

  // populate('userId') etc. look the referenced document up in these.
  models.Policy.refs = {
    userId: models.User,
    categoryId: models.LOB,
    carrierId: models.Carrier,
    agentId: models.Agent,
    accountId: models.UserAccount,
  };

  // The aggregation pipeline runs in memory with mingo over the fake collections.
  const byCollection = { policies: models.Policy.docs, users: models.User.docs, lobs: models.LOB.docs, carriers: models.Carrier.docs };
  models.Policy.aggregate = async (pipeline) => aggregate(models.Policy.docs, pipeline, { collectionResolver: (name) => byCollection[name] });

  return models;
}

module.exports = { createFakeModels };
