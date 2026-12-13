// @ts-check
//
// Small helpers shared by the config modules.

/**
 * Reads a numeric environment variable. Returns `fallback` when the variable is unset, blank or
 * not a finite number.
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

module.exports = { envNumber };
