// @ts-check
//
// Schedule service behind the schedule API: validates a request and stores a pending job
// (schedule), reads jobs back (getJob, listJobs) and lists delivered messages (listDelivered).
// Inserting the message itself is the scheduler's job.

const { DateTime } = require('luxon');
const httpError = require('../utils/httpError');
const config = require('../config/scheduler');
const { resolveRunAt } = require('./scheduleTime');

const MAX_MESSAGE_LENGTH = 1000;
const ID_PATTERN = /^[0-9a-f]{24}$/i; // ObjectId as 24 hex digits

/**
 * Return the trimmed message, or throw a 400 if it is missing, blank or too long.
 * @param {unknown} value
 * @returns {string}
 */
function validateMessage(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw httpError(400, 'message is required and must be a non-empty string');
  }
  const text = value.trim();
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw httpError(400, `message must be at most ${MAX_MESSAGE_LENGTH} characters`);
  }
  return text;
}

/**
 * The shape of a job in API responses.
 * @param {any} job
 */
function toJobDto(job) {
  return {
    id: String(job._id),
    message: job.message,
    status: job.status,
    // runAt is the UTC instant; runAtLocal is the same instant in the job's time zone.
    runAt: job.runAt,
    runAtLocal: DateTime.fromJSDate(job.runAt, { zone: job.timezone }).toISO(),
    timezone: job.timezone,
    attempts: job.attempts,
    processedAt: job.processedAt ?? null,
    lastError: job.lastError ?? null,
  };
}

/**
 * The shape of a delivered message in API responses.
 * @param {any} msg
 */
function toMessageDto(msg) {
  return {
    id: String(msg._id),
    message: msg.message,
    scheduledFor: msg.scheduledFor,
    insertedAt: msg.createdAt,
    // Lateness in milliseconds: insertion time minus scheduled time.
    delayMs: msg.createdAt ? new Date(msg.createdAt).getTime() - new Date(msg.scheduledFor).getTime() : null,
  };
}

/**
 * Create the schedule service.
 * @param {Object} [options]
 * @param {any} [options.models]
 * @param {() => Date} [options.now]
 * @param {string} [options.defaultTimezone]
 */
function createScheduleService({
  models = require('../models'),
  now = () => new Date(),
  defaultTimezone = config.defaultTimezone,
} = {}) {
  const { ScheduledMessage, Message } = models;

  return {
    /**
     * Validate the request and store a pending job.
     * @param {{ message?: unknown, day?: unknown, time?: unknown, timezone?: unknown }} input
     */
    async schedule(input) {
      const message = validateMessage(input.message);
      const when = resolveRunAt(input, { now: now(), defaultTimezone });

      const job = await ScheduledMessage.create({
        message,
        runAt: when.runAt,
        availableAt: when.runAt, // first attempt at the scheduled moment itself
        timezone: when.timezone,
        day: when.day,
        time: when.time,
      });
      return toJobDto(job);
    },

    /** @param {string} id */
    async getJob(id) {
      // A malformed id is a plain 404 instead of a CastError from the ObjectId cast.
      if (!ID_PATTERN.test(id)) throw httpError(404, 'Scheduled message not found');
      const job = await ScheduledMessage.findById(id).lean();
      if (!job) throw httpError(404, 'Scheduled message not found');
      return toJobDto(job);
    },

    /**
     * The most recently created jobs, newest first (any status).
     * @param {number} limit
     */
    async listJobs(limit) {
      const docs = await ScheduledMessage.find().sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
      return docs.map(toJobDto);
    },

    /**
     * Messages already inserted by the scheduler, newest first.
     * @param {number} limit
     */
    async listDelivered(limit) {
      const docs = await Message.find().sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
      return docs.map(toMessageDto);
    },
  };
}

module.exports = { createScheduleService };
