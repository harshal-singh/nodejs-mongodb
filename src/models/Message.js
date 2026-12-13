// @ts-check
//
// Message model (collection `messages`). The scheduler inserts a document here when a
// ScheduledMessage job falls due; `jobId` points back to that job.

const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    message: { type: String, required: true, trim: true },

    // When the message was due. Compared with `createdAt`, it gives the scheduling delay.
    scheduledFor: { type: Date, required: true },

    // Unique so a job yields at most one message: a retry after a crash hits a duplicate-key
    // error instead of inserting twice (see services/scheduler.js).
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'ScheduledMessage', required: true, unique: true },
  },
  { timestamps: true, collection: 'messages' }
);

module.exports = mongoose.model('Message', messageSchema);
