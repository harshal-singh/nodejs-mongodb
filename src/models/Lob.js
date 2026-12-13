// @ts-check
//
// Line of business model (collection `lobs`). Holds the policy categories (for example
// Commercial Auto or Homeowners), stored once and referenced by policies through `categoryId`.

const mongoose = require('mongoose');

const lobSchema = new mongoose.Schema(
  {
    categoryName: {
      type: String,
      required: true,
      trim: true,
      unique: true, // one document per category
    },
  },
  { timestamps: true, collection: 'lobs' }
);

module.exports = mongoose.model('LOB', lobSchema);
