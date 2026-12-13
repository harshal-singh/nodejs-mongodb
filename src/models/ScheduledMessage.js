// @ts-check
//
// Scheduled message model (collection `scheduled_messages`). A persistent job queue: one document
// per request to insert a message later, so pending jobs survive a restart. Processed by
// services/scheduler.js.

const mongoose = require('mongoose');

// Flow: pending -> processing -> done. A failed attempt returns the job to pending with a later
// `availableAt`; once attempts are exhausted it becomes failed.
const STATUSES = /** @type {const} */ (['pending', 'processing', 'done', 'failed']);

const scheduledMessageSchema = new mongoose.Schema(
  {
    message: { type: String, required: true, trim: true, maxlength: 1000 },

    // Target time as a UTC instant. The caller's day, time and time zone are resolved once on
    // creation, so the scheduler only compares instants.
    runAt: { type: Date, required: true },

    // Earliest time the scheduler may (re)try the job. Starts equal to `runAt` and is pushed
    // back after a failed attempt (backoff); `runAt` itself never changes.
    availableAt: { type: Date, required: true },

    // The caller's original input, kept for display (for example "2027-01-31", "14:30:00",
    // "Asia/Kolkata").
    timezone: { type: String, required: true },
    day: { type: String, required: true },
    time: { type: String, required: true },

    status: { type: String, enum: STATUSES, default: 'pending' },
    attempts: { type: Number, default: 0 },
    lockedAt: { type: Date }, // claim time; a stale lock marks a crashed scheduler
    processedAt: { type: Date },
    lastError: { type: String },
  },
  { timestamps: true, collection: 'scheduled_messages' }
);

// Serves the scheduler's poll for due pending jobs.
scheduledMessageSchema.index({ status: 1, availableAt: 1 });

module.exports = mongoose.model('ScheduledMessage', scheduledMessageSchema);
