// @ts-check
//
// Agent model (collection `agents`). Policies reference an agent by ObjectId.

const mongoose = require('mongoose');

const agentSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      // Imports look agents up by name; the unique index keeps one document per agent.
      unique: true,
    },
  },
  {
    timestamps: true,
    // Explicit, because Mongoose would otherwise derive the name from the model name.
    collection: 'agents',
  }
);

module.exports = mongoose.model('Agent', agentSchema);
