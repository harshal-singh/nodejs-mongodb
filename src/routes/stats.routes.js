// @ts-check
//
// Stats route, mounted at /api/stats (demo only, see app.js).
//   GET /api/stats   current document count of each collection

const express = require('express');

/**
 * Build the stats router.
 * @param {{ models?: any }} [options]  tests pass fake models
 */
function createStatsRouter({ models = require('../models') } = {}) {
  const router = express.Router();

  // Key: MongoDB collection name; value: the model that owns it. Listed explicitly so the
  // output shows the real collection names.
  const collections = {
    agents: models.Agent,
    users: models.User,
    user_accounts: models.UserAccount,
    lobs: models.LOB,
    carriers: models.Carrier,
    policies: models.Policy,
    scheduled_messages: models.ScheduledMessage,
    messages: models.Message,
  };

  router.get('/', async (req, res) => {
    const names = Object.keys(collections);
    // countDocuments gives an exact count (estimatedDocumentCount reads collection metadata
    // and may be approximate). The counts run in parallel.
    const counts = await Promise.all(Object.values(collections).map((model) => model.countDocuments({})));
    res.json({
      at: new Date().toISOString(),
      collections: Object.fromEntries(names.map((name, i) => [name, counts[i]])),
    });
  });

  return router;
}

module.exports = createStatsRouter;
