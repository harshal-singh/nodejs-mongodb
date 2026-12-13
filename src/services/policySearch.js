// @ts-check
//
// Policy search by user name: finds the users whose first name matches, then returns a page of
// their policies with category, carrier, agent and account names populated.
// Entry points: parseSearchQuery, createPolicySearch.

const httpError = require('../utils/httpError');
const { parsePositiveInt } = require('../utils/queryParams');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_USERNAME_LENGTH = 100;

/**
 * Escape regular-expression metacharacters so user input is matched literally. This avoids
 * unintended matches ("a.b" matching "aXb") and ReDoS from inputs such as "(a+)+$".
 * @param {string} text
 * @returns {string}
 */
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Validate and normalise the query-string of the search request.
 * @param {Record<string, unknown>} query  req.query
 * @returns {{ username: string, page: number, limit: number }}
 */
function parseSearchQuery(query) {
  const raw = query.username;

  // Only plain strings are accepted: some query parsers turn "?username[$ne]=x" into an object,
  // which could otherwise reach the database query (NoSQL injection).
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw httpError(400, "Query parameter 'username' is required, e.g. /api/policies/search?username=Lura");
  }
  const username = raw.trim();
  if (username.length > MAX_USERNAME_LENGTH) {
    throw httpError(400, `username must be at most ${MAX_USERNAME_LENGTH} characters`);
  }

  return {
    username,
    page: parsePositiveInt(query.page, 'page', 1, 1_000_000),
    limit: parsePositiveInt(query.limit, 'limit', DEFAULT_LIMIT, MAX_LIMIT),
  };
}

/**
 * Map a policy document with populated references to the API response shape. Keeps internal
 * field names (categoryId, __v) out of the public contract.
 * @param {any} policy
 */
function toPolicyDto(policy) {
  const user = policy.userId; // populated user document
  return {
    id: String(policy._id),
    policyNumber: policy.policyNumber,
    startDate: policy.startDate,
    endDate: policy.endDate,
    user: user
      ? { id: String(user._id), firstName: user.firstName, email: user.email ?? null, state: user.state ?? null }
      : null,
    category: policy.categoryId?.categoryName ?? null,
    carrier: policy.carrierId?.companyName ?? null,
    agent: policy.agentId?.name ?? null,
    account: policy.accountId?.accountName ?? null,
  };
}

/**
 * Create the policy-search service.
 * @param {any} [models]  tests pass fakes; normally the real Mongoose models are used
 */
function createPolicySearch(models = require('../models')) {
  const { User, Policy } = models;

  /**
   * Return one page of policies belonging to users whose first name contains `username`.
   * @param {{ username: string, page: number, limit: number }} params
   */
  async function searchPoliciesByUsername({ username, page, limit }) {
    // Case-insensitive partial match on first name (for example "lura" finds "Lura Lucca").
    const nameRegex = new RegExp(escapeRegex(username), 'i');
    const users = await User.find({ firstName: nameRegex }).select('_id').lean();

    const empty = { query: { username }, page, limit, matchedUsers: 0, total: 0, totalPages: 0, data: [] };
    if (users.length === 0) return empty;

    const filter = { userId: { $in: users.map((/** @type {any} */ u) => u._id) } };

    // The count and the page of results are independent, so they run concurrently.
    const [total, policies] = await Promise.all([
      Policy.countDocuments(filter),
      Policy.find(filter)
        // Newest first; _id as tie-breaker keeps pages stable (no repeats or gaps).
        .sort({ startDate: -1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('userId', 'firstName email state')
        .populate('categoryId', 'categoryName')
        .populate('carrierId', 'companyName')
        .populate('agentId', 'name')
        .populate('accountId', 'accountName')
        .lean(),
    ]);

    return {
      query: { username },
      page,
      limit,
      matchedUsers: users.length,
      total,
      totalPages: Math.ceil(total / limit),
      data: policies.map(toPolicyDto),
    };
  }

  return { searchPoliciesByUsername };
}

module.exports = { createPolicySearch, parseSearchQuery, escapeRegex, toPolicyDto };
