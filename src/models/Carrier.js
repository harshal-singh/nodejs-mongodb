// @ts-check
//
// Carrier model (collection `carriers`). The insurance company that issues a policy; the source
// column is `company_name`. Policies reference a carrier by ObjectId.

const mongoose = require('mongoose');

const carrierSchema = new mongoose.Schema(
  {
    companyName: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
  },
  { timestamps: true, collection: 'carriers' }
);

module.exports = mongoose.model('Carrier', carrierSchema);
