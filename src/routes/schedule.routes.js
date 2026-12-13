// @ts-check
//
// Schedule routes, mounted at /api/schedule in app.js.
//   POST /api/schedule             body: { message, day, time, timezone? }
//   GET  /api/schedule?limit=      most recent jobs (any status), newest first
//   GET  /api/schedule/delivered   messages that have already been inserted
//   GET  /api/schedule/:id         status of one scheduled message

const express = require('express');
const httpError = require('../utils/httpError');
const { parsePositiveInt } = require('../utils/queryParams');
const { createScheduleService } = require('../services/scheduleService');

/**
 * Build the schedule router.
 * @param {{ service?: ReturnType<typeof createScheduleService> }} [options]  tests inject a fake service
 */
function createScheduleRouter({ service = createScheduleService() } = {}) {
  const router = express.Router();

  router.post('/', async (req, res) => {
    // req.body is undefined when the caller sent no JSON body (or the wrong Content-Type).
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw httpError(400, 'Send a JSON body (Content-Type: application/json) like { "message": "Hello", "day": "2027-01-31", "time": "14:30" }');
    }

    const job = await service.schedule(body);
    res.status(201).location(`/api/schedule/${job.id}`).json(job);
  });

  router.get('/', async (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 'limit', 20, 100);
    res.json({ limit, data: await service.listJobs(limit) });
  });

  // Registered before "/:id" so that "delivered" is not read as an id.
  router.get('/delivered', async (req, res) => {
    const limit = parsePositiveInt(req.query.limit, 'limit', 20, 100);
    res.json({ limit, data: await service.listDelivered(limit) });
  });

  router.get('/:id', async (req, res) => {
    res.json(await service.getJob(req.params.id));
  });

  return router;
}

module.exports = createScheduleRouter;
