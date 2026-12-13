// @ts-check
//
// Batched persistence of cleaned rows. Writes agents, categories, carriers, users, accounts and
// policies with idempotent upserts (one bulkWrite round trip per collection per batch), so
// re-importing the same file creates no duplicates.

/** @typedef {import('./cleaners').ParsedRow} ParsedRow */

/**
 * @typedef {Object} Counts
 * @property {number} agents
 * @property {number} categories
 * @property {number} carriers
 * @property {number} users
 * @property {number} accounts
 * @property {number} policies
 */

/** @returns {Counts} */
const zeroCounts = () => ({ agents: 0, categories: 0, carriers: 0, users: 0, accounts: 0, policies: 0 });

/**
 * Remove keys whose value is `undefined`, so a blank cell never overwrites stored data.
 * @param {Record<string, unknown>} obj
 * @returns {Record<string, unknown>}
 */
const dropUndefined = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

/**
 * In-batch identity of a user; mirrors the unique index on the User model (email + firstName).
 * @param {{ email?: string, firstName: string }} user
 */
const userKey = (user) => `${user.email ?? ''}|${user.firstName}`;

/**
 * Create a persister: the batch-save function plus running created/matched totals.
 * `models` can be overridden (for example with fakes in tests); it defaults to the real models.
 *
 * @param {any} [models]
 */
function createPersister(models = require('../models')) {
  const { Agent, User, UserAccount, LOB, Carrier, Policy } = models;

  /** Documents inserted so far across all batches. */
  const created = zeroCounts();
  /**
   * Documents that already existed: agents/categories/carriers found by name; users, accounts
   * and policies matched by the upsert filter (and updated).
   */
  const matched = zeroCounts();

  // Agents, categories and carriers have low cardinality and repeat in every batch, so their
  // ids (name -> _id) are cached after the first lookup.
  /** @type {Map<string, any>} */ const agentIds = new Map();
  /** @type {Map<string, any>} */ const categoryIds = new Map();
  /** @type {Map<string, any>} */ const carrierIds = new Map();

  /**
   * Ensure a document exists for every name and fill `cache` with name -> _id. Unknown names are
   * looked up first and only the missing ones are upserted, so existing documents are not
   * rewritten on every upload.
   *
   * @param {any} Model
   * @param {string} field  "name" / "categoryName" / "companyName"
   * @param {(string | undefined)[]} names
   * @param {Map<string, any>} cache
   * @param {keyof Counts} countKey
   */
  async function ensureNamed(Model, field, names, cache, countKey) {
    const wanted = [...new Set(names)].filter((n) => n !== undefined && !cache.has(n));
    if (wanted.length === 0) return;

    /** @param {string[]} list */
    const lookup = async (list) => {
      const docs = await Model.find({ [field]: { $in: list } }).select(`_id ${field}`).lean();
      for (const doc of docs) cache.set(doc[field], doc._id);
    };

    await lookup(/** @type {string[]} */ (wanted));

    const missing = /** @type {string[]} */ (wanted).filter((n) => !cache.has(n));
    matched[countKey] += wanted.length - missing.length;
    if (missing.length > 0) {
      const result = await Model.bulkWrite(
        missing.map((n) => ({
          updateOne: {
            filter: { [field]: n },
            update: { $setOnInsert: { [field]: n } },
            upsert: true,
          },
        })),
        { ordered: false } // one failed operation must not abort the rest
      );
      created[countKey] += result.upsertedCount;
      await lookup(missing);
    }
  }

  /**
   * Save one batch. Collections are written in dependency order: agents, categories, carriers
   * and users first, then user accounts (need the user _id), then policies (need all other _ids).
   * @param {ParsedRow[]} rows
   * @returns {Promise<void>}
   */
  async function persistBatch(rows) {
    await ensureNamed(Agent, 'name', rows.map((r) => r.agent?.name), agentIds, 'agents');
    await ensureNamed(LOB, 'categoryName', rows.map((r) => r.category.categoryName), categoryIds, 'categories');
    await ensureNamed(Carrier, 'companyName', rows.map((r) => r.carrier.companyName), carrierIds, 'carriers');

    // The same person can appear on several rows; keep one entry per key.
    /** @type {Map<string, ParsedRow['user']>} */
    const users = new Map();
    for (const r of rows) users.set(userKey(r.user), r.user);

    const userResult = await User.bulkWrite(
      [...users.values()].map((u) => {
        const { email, firstName, ...rest } = u;
        return {
          updateOne: {
            // A missing email is matched as null, which matches documents with no email.
            filter: { email: email ?? null, firstName },
            // Latest upload wins; dropUndefined keeps blank cells from wiping stored data.
            update: { $set: dropUndefined({ ...rest, email }) },
            upsert: true,
          },
        };
      }),
      { ordered: false }
    );
    created.users += userResult.upsertedCount;
    matched.users += userResult.matchedCount;

    // Resolve _ids for new and existing users in a single query.
    const userDocs = await User.find({
      $or: [...users.values()].map((u) => ({ email: u.email ?? null, firstName: u.firstName })),
    })
      .select('_id email firstName')
      .lean();
    /** @type {Map<string, any>} */
    const userIds = new Map(userDocs.map((/** @type {any} */ d) => [userKey(d), d._id]));

    /** @type {Map<string, { userId: any, accountName: string }>} */
    const accounts = new Map();
    for (const r of rows) {
      if (!r.account) continue;
      const userId = userIds.get(userKey(r.user));
      if (userId) accounts.set(`${userId}|${r.account.accountName}`, { userId, accountName: r.account.accountName });
    }

    /** @type {Map<string, any>} */
    const accountIds = new Map();
    if (accounts.size > 0) {
      const accountResult = await UserAccount.bulkWrite(
        [...accounts.values()].map((a) => ({
          updateOne: { filter: { userId: a.userId, accountName: a.accountName }, update: { $set: a }, upsert: true },
        })),
        { ordered: false }
      );
      created.accounts += accountResult.upsertedCount;
      matched.accounts += accountResult.matchedCount;

      const accountDocs = await UserAccount.find({
        $or: [...accounts.values()].map((a) => ({ userId: a.userId, accountName: a.accountName })),
      })
        .select('_id userId accountName')
        .lean();
      for (const d of accountDocs) accountIds.set(`${d.userId}|${d.accountName}`, d._id);
    }

    /** @type {Map<string, any>} */
    const policies = new Map();
    for (const r of rows) {
      const userId = userIds.get(userKey(r.user));
      const categoryId = categoryIds.get(r.category.categoryName);
      const carrierId = carrierIds.get(r.carrier.companyName);
      if (!userId || !categoryId || !carrierId) continue; // defensive: ids resolved above should exist

      policies.set(
        r.policy.policyNumber,
        dropUndefined({
          policyNumber: r.policy.policyNumber,
          startDate: r.policy.startDate,
          endDate: r.policy.endDate,
          categoryId,
          carrierId,
          userId,
          agentId: r.agent ? agentIds.get(r.agent.name) : undefined,
          accountId: r.account ? accountIds.get(`${userId}|${r.account.accountName}`) : undefined,
        })
      );
    }

    if (policies.size > 0) {
      const policyResult = await Policy.bulkWrite(
        [...policies.entries()].map(([policyNumber, doc]) => ({
          updateOne: { filter: { policyNumber }, update: { $set: doc }, upsert: true },
        })),
        { ordered: false }
      );
      created.policies += policyResult.upsertedCount;
      matched.policies += policyResult.matchedCount;
    }
  }

  return { persistBatch, created, matched };
}

module.exports = { createPersister };
