// @ts-check
//
// User model (collection `users`). The policy holder. Policies and accounts reference a user by
// ObjectId. Email is not unique per person in the source data, so identity is email + firstName.

const mongoose = require('mongoose');

/**
 * Setter that turns an empty cell ("") into `undefined` so the field is not stored. Without it,
 * an empty gender would fail the enum validation.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
const emptyToUndefined = (value) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const userSchema = new mongoose.Schema(
  {
    // Holds the full name; the source column `firstname` contains values such as "Lura Lucca".
    firstName: { type: String, required: true, trim: true },

    dob: { type: Date },

    address: { type: String, trim: true, set: emptyToUndefined },
    // Strings, not numbers: values can carry leading zeros or formatting such as "27101-3843".
    phone: { type: String, trim: true, set: emptyToUndefined },
    state: { type: String, trim: true, uppercase: true, set: emptyToUndefined },
    zipCode: { type: String, trim: true, set: emptyToUndefined },

    email: { type: String, trim: true, lowercase: true },

    gender: {
      type: String,
      enum: ['Male', 'Female'],
      set: emptyToUndefined,
    },

    userType: { type: String, required: true, trim: true },
  },
  { timestamps: true, collection: 'users' }
);

// Several people can share one email (for example family members), so a user is identified by
// email plus name. The unique index makes re-importing a file idempotent.
userSchema.index({ email: 1, firstName: 1 }, { unique: true });

// Serves the user-name search in services/policySearch.js.
userSchema.index({ firstName: 1 });

module.exports = mongoose.model('User', userSchema);
