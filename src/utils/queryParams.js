// @ts-check
//
// Validation helpers for query-string parameters, shared by the search and aggregate endpoints.
// Invalid values throw a 400 httpError.

const httpError = require('./httpError');

/**
 * Parse a query-string value as an integer from 1 to `max`, or return `fallback` when it is
 * missing or empty. Only strings are accepted; arrays and objects are rejected.
 * @param {unknown} value
 * @param {string} name  used in the error message
 * @param {number} fallback  used when the parameter is missing
 * @param {number} max
 * @returns {number}
 */
function parsePositiveInt(value, name, fallback, max) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (typeof value !== 'string' || !Number.isInteger(n) || n < 1 || n > max) {
    throw httpError(400, `${name} must be a whole number between 1 and ${max}`);
  }
  return n;
}

/**
 * Accept only values from an allow-list, or return `fallback` when missing. Keeps user-supplied
 * field names out of database sorts and filters.
 * @template {string} T
 * @param {unknown} value
 * @param {string} name
 * @param {readonly T[]} allowed
 * @param {T} fallback
 * @returns {T}
 */
function parseChoice(value, name, allowed, fallback) {
  if (value === undefined || value === '') return fallback;
  if (typeof value === 'string' && /** @type {readonly string[]} */ (allowed).includes(value)) {
    return /** @type {T} */ (value);
  }
  throw httpError(400, `${name} must be one of: ${allowed.join(', ')}`);
}

module.exports = { parsePositiveInt, parseChoice };
