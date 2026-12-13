// @ts-check
//
// User account model (collection `user_accounts`). The account name from the `account_name`
// column (for example "Lura Lucca & Owen Dodson"), belonging to a user via `userId`.

const mongoose = require('mongoose');

const userAccountSchema = new mongoose.Schema(
  {
    accountName: { type: String, required: true, trim: true },

    // MongoDB does not enforce that the referenced user exists; the import creates users first.
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, collection: 'user_accounts' }
);

// A user has each account name at most once.
userAccountSchema.index({ userId: 1, accountName: 1 }, { unique: true });

module.exports = mongoose.model('UserAccount', userAccountSchema);
