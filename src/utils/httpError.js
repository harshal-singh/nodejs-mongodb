// @ts-check
//
// Error factory carrying an HTTP status. Throwing httpError(400, '...') in a route or service
// makes the error handler in app.js respond with that 4xx status and message instead of a
// generic 500.

/**
 * @param {number} status  HTTP status, e.g. 400
 * @param {string} message text shown to the API caller
 * @returns {Error & { status: number }}
 */
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

module.exports = httpError;
