// @ts-check
//
// Policies aggregated per user: a single aggregation pipeline that returns each user with their
// policy count, date range, categories and policy list, paginated and sortable.
// Entry points: parseAggregateQuery, buildPipeline, createPolicyAggregate.

const { parsePositiveInt, parseChoice } = require('../utils/queryParams');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** The only sort orders a caller may request; a field name from the URL is never used directly. */
const SORTS = /** @type {const} */ (['policies', 'name']);

/**
 * @typedef {Object} AggregateParams
 * @property {number} page
 * @property {number} limit
 * @property {'policies' | 'name'} sort
 * @property {number} minPolicies  only users with at least this many policies
 */

/**
 * Validate the query string of GET /api/policies/aggregate.
 * @param {Record<string, unknown>} query
 * @returns {AggregateParams}
 */
function parseAggregateQuery(query) {
  return {
    page: parsePositiveInt(query.page, 'page', 1, 1_000_000),
    limit: parsePositiveInt(query.limit, 'limit', DEFAULT_LIMIT, MAX_LIMIT),
    sort: parseChoice(query.sort, 'sort', SORTS, 'policies'),
    minPolicies: parsePositiveInt(query.minPolicies, 'minPolicies', 1, 1000),
  };
}

/**
 * Build the pipeline as plain data, so it can be inspected and tested without a database.
 * Collection names for `$lookup.from` are read from the models because a wrong name silently
 * produces empty joins.
 *
 * @param {AggregateParams} params
 * @param {{ users: string, categories: string, carriers: string }} collections
 * @returns {Record<string, any>[]}
 */
function buildPipeline({ page, limit, sort, minPolicies }, collections) {
  // Name, then _id, break ties so the order (and therefore pagination) is deterministic.
  /** @type {Record<string, 1 | -1>} */
  const sortSpec =
    sort === 'name'
      ? { 'user.firstName': 1, _id: 1 }
      : { policyCount: -1, 'user.firstName': 1, _id: 1 };

  return [
    // Newest policy first, so $push below yields each user's policies newest-first.
    { $sort: { startDate: -1, _id: 1 } },

    // $lookup always returns an array, even for a single match.
    { $lookup: { from: collections.categories, localField: 'categoryId', foreignField: '_id', as: 'category' } },
    { $lookup: { from: collections.carriers, localField: 'carrierId', foreignField: '_id', as: 'carrier' } },

    // Flatten to single objects. preserveNullAndEmptyArrays keeps policies whose category or
    // carrier document is missing instead of dropping them.
    { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
    { $unwind: { path: '$carrier', preserveNullAndEmptyArrays: true } },

    // One document per user.
    {
      $group: {
        _id: '$userId',
        policyCount: { $sum: 1 },
        earliestStart: { $min: '$startDate' },
        latestEnd: { $max: '$endDate' },
        categories: { $addToSet: '$category.categoryName' },
        policies: {
          $push: {
            policyNumber: '$policyNumber',
            category: '$category.categoryName',
            carrier: '$carrier.companyName',
            startDate: '$startDate',
            endDate: '$endDate',
          },
        },
      },
    },

    // Placed after $group so it filters on the per-user count.
    { $match: { policyCount: { $gte: minPolicies } } },

    // Joined after grouping so the lookup runs once per user, not once per policy. The plain
    // $unwind drops groups whose user no longer exists.
    { $lookup: { from: collections.users, localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },

    { $sort: sortSpec },

    // One round trip returns the requested page (data) and the total user count (total).
    {
      $facet: {
        data: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              userId: '$_id',
              firstName: '$user.firstName',
              email: '$user.email',
              state: '$user.state',
              policyCount: 1,
              earliestStart: 1,
              latestEnd: 1,
              categories: 1,
              policies: 1,
            },
          },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ];
}

/**
 * Shape one pipeline row for the API response.
 * @param {any} row
 */
function toUserAggregateDto(row) {
  return {
    user: { id: String(row.userId), firstName: row.firstName, email: row.email ?? null, state: row.state ?? null },
    policyCount: row.policyCount,
    earliestStart: row.earliestStart,
    latestEnd: row.latestEnd,
    // $addToSet output is unordered and may contain null.
    categories: (row.categories ?? []).filter(Boolean).sort(),
    policies: (row.policies ?? []).map((/** @type {any} */ p) => ({
      policyNumber: p.policyNumber,
      category: p.category ?? null,
      carrier: p.carrier ?? null,
      startDate: p.startDate,
      endDate: p.endDate,
    })),
  };
}

/**
 * Create the per-user policy aggregation service.
 * @param {any} [models]  tests may pass stand-ins; normally the real models
 */
function createPolicyAggregate(models = require('../models')) {
  const { Policy, User, LOB, Carrier } = models;

  /**
   * Run the pipeline and return one page of users with their policies plus pagination totals.
   * @param {AggregateParams} params
   */
  async function aggregatePoliciesByUser(params) {
    const pipeline = buildPipeline(params, {
      users: User.collection.name,
      categories: LOB.collection.name,
      carriers: Carrier.collection.name,
    });

    // Mongoose does not cast values inside aggregation pipelines (unlike find()), so the
    // parameters must already have the right types.
    const [result] = await Policy.aggregate(pipeline); // $facet always yields exactly 1 document

    const total = result?.total?.[0]?.count ?? 0; // $count outputs nothing when there are 0 users
    return {
      page: params.page,
      limit: params.limit,
      sort: params.sort,
      minPolicies: params.minPolicies,
      totalUsers: total,
      totalPages: Math.ceil(total / params.limit),
      data: (result?.data ?? []).map(toUserAggregateDto),
    };
  }

  return { aggregatePoliciesByUser };
}

module.exports = { createPolicyAggregate, parseAggregateQuery, buildPipeline, toUserAggregateDto, SORTS };
