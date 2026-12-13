// @ts-check
//
// Policy routes, mounted at /api/policies in app.js.
//   GET /api/policies/search?username=Lura&page=1&limit=20
//   GET /api/policies/aggregate?page=1&limit=20&sort=policies&minPolicies=1

const express = require('express');
const { createPolicySearch, parseSearchQuery } = require('../services/policySearch');
const { createPolicyAggregate, parseAggregateQuery } = require('../services/policyAggregate');

/**
 * Build the policy router. The service functions are injectable so tests can pass fakes; the
 * defaults use the real database-backed implementations.
 *
 * @param {{
 *   searchPoliciesByUsername?: ReturnType<typeof createPolicySearch>['searchPoliciesByUsername'],
 *   aggregatePoliciesByUser?: ReturnType<typeof createPolicyAggregate>['aggregatePoliciesByUser']
 * }} [options]
 */
function createPolicyRouter({
  searchPoliciesByUsername = createPolicySearch().searchPoliciesByUsername,
  aggregatePoliciesByUser = createPolicyAggregate().aggregatePoliciesByUser,
} = {}) {
  const router = express.Router();

  // Express 5 forwards errors thrown in async handlers (including validation errors) to the
  // error handler.
  router.get('/search', async (req, res) => {
    const params = parseSearchQuery(req.query); // throws a 400 error if invalid
    res.json(await searchPoliciesByUsername(params));
  });

  router.get('/aggregate', async (req, res) => {
    const params = parseAggregateQuery(req.query);
    res.json(await aggregatePoliciesByUser(params));
  });

  return router;
}

module.exports = createPolicyRouter;
