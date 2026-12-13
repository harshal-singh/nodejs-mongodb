// @ts-check
//
// Policy model (collection `policies`). One document per imported row. References category,
// carrier, user and, optionally, agent and account by ObjectId.

const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

const policySchema = new mongoose.Schema(
  {
    // Natural key: imports upsert by policy number, so re-uploading a file does not duplicate rows.
    policyNumber: { type: String, required: true, trim: true, unique: true },

    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },

    categoryId: { type: ObjectId, ref: 'LOB', required: true },
    carrierId: { type: ObjectId, ref: 'Carrier', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },

    agentId: { type: ObjectId, ref: 'Agent' },
    accountId: { type: ObjectId, ref: 'UserAccount' },
  },
  { timestamps: true, collection: 'policies' }
);

// Policy search by user name filters on `userId`; the index avoids scanning every policy.
policySchema.index({ userId: 1 });

module.exports = mongoose.model('Policy', policySchema);
