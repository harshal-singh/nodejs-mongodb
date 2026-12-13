// @ts-check
//
// Row cleaning for imports. Small pure cleaners (cleanZip, cleanPhone, ...) normalise single
// cells; mapRow() combines them into the data for each collection, or returns a rejection reason.
// Cleaning happens before persistence because bulkWrite skips Mongoose validators.

/**
 * One spreadsheet row: header (lower-case) -> cell text.
 * @typedef {Record<string, string>} RawRow
 */

/**
 * The cleaned content of one row, split by destination collection.
 * @typedef {Object} ParsedRow
 * @property {{ name: string } | undefined} agent
 * @property {{ firstName: string, dob?: Date, address?: string, phone?: string,
 *   state?: string, zipCode?: string, email?: string, gender?: string,
 *   userType: string }} user
 * @property {{ accountName: string } | undefined} account
 * @property {{ categoryName: string }} category
 * @property {{ companyName: string }} carrier
 * @property {{ policyNumber: string, startDate: Date, endDate: Date }} policy
 */

/**
 * Result of mapRow: either clean data, or a human-readable rejection reason.
 * @typedef {{ ok: true, data: ParsedRow } | { ok: false, reason: string }} MapResult
 */

/**
 * Trim a cell. Returns undefined for blank cells so "empty" and "missing" are handled alike.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function cleanString(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text === '' ? undefined : text;
}

/**
 * Parse "YYYY-MM-DD" into a Date at midnight UTC, or undefined if it is not a real calendar date.
 * The value is round-tripped because Date rolls impossible dates over
 * (new Date('2018-02-31') becomes March 3).
 * @param {string | undefined} value
 * @returns {Date | undefined}
 */
function cleanDate(value) {
  const text = cleanString(value);
  if (!text) return undefined;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return undefined;

  // Pinning to midnight UTC keeps the stored value independent of the server time zone.
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return undefined;

  return date.toISOString().slice(0, 10) === text ? date : undefined;
}

/**
 * US zip code -> "12345" or "12345-6789".
 * Handles the placeholder "12345-____" and Excel storing 02134 as the number 2134
 * (leading zero lost).
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function cleanZip(value) {
  let text = cleanString(value);
  if (!text) return undefined;

  text = text.replace(/[-_\s]+$/, ''); // drop a trailing "-____" placeholder
  if (/^\d{4}$/.test(text)) text = text.padStart(5, '0');

  return /^\d{5}(-\d{4})?$/.test(text) ? text : undefined;
}

/**
 * Phone -> digits only, plus " x<ext>" if there is an extension.
 *   "(609) 496-4988"            -> "6094964988"
 *   "(609) 496-4988 Ext.12345"  -> "6094964988 x12345"
 * Anything that does not have exactly 10 digits is treated as unusable.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function cleanPhone(value) {
  const text = cleanString(value);
  if (!text) return undefined;

  // Split on an extension marker ("ext", "ext.", "x"; any case): [main number, extension].
  const [main, ext] = text.split(/\s*(?:ext\.?|x)\s*/i);
  const digits = (main ?? '').replace(/\D/g, '');
  if (digits.length !== 10) return undefined;

  const extDigits = (ext ?? '').replace(/\D/g, '');
  return extDigits ? `${digits} x${extDigits}` : digits;
}

/**
 * Case-insensitive "male"/"m" and "female"/"f" -> "Male"/"Female". Anything else -> undefined.
 * @param {string | undefined} value
 * @returns {'Male' | 'Female' | undefined}
 */
function cleanGender(value) {
  const text = cleanString(value)?.toLowerCase();
  if (text === 'male' || text === 'm') return 'Male';
  if (text === 'female' || text === 'f') return 'Female';
  return undefined;
}

/**
 * Two-letter US state code, upper-cased. Anything else -> undefined.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function cleanState(value) {
  const text = cleanString(value)?.toUpperCase();
  return text && /^[A-Z]{2}$/.test(text) ? text : undefined;
}

/**
 * Lower-cased email if it looks like one (something@something.tld), else undefined.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function cleanEmail(value) {
  const text = cleanString(value)?.toLowerCase();
  return text && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : undefined;
}

/**
 * Convert one raw row into clean data for each collection, or a rejection reason.
 * @param {RawRow} row  keys are the lower-cased header names
 * @returns {MapResult}
 */
function mapRow(row) {
  // Required fields: a missing or invalid value rejects the row; the reason is shown in the
  // upload summary.
  const firstName = cleanString(row.firstname);
  if (!firstName) return { ok: false, reason: 'missing firstname' };

  const policyNumber = cleanString(row.policy_number);
  if (!policyNumber) return { ok: false, reason: 'missing policy_number' };

  const categoryName = cleanString(row.category_name);
  if (!categoryName) return { ok: false, reason: 'missing category_name' };

  const companyName = cleanString(row.company_name);
  if (!companyName) return { ok: false, reason: 'missing company_name' };

  const userType = cleanString(row.usertype);
  if (!userType) return { ok: false, reason: 'missing userType' };

  const startDate = cleanDate(row.policy_start_date);
  if (!startDate) return { ok: false, reason: `invalid policy_start_date "${row.policy_start_date}"` };

  const endDate = cleanDate(row.policy_end_date);
  if (!endDate) return { ok: false, reason: `invalid policy_end_date "${row.policy_end_date}"` };

  if (endDate < startDate) return { ok: false, reason: 'policy_end_date is before policy_start_date' };

  // Optional fields: an invalid value becomes undefined and the row is kept.
  const agentName = cleanString(row.agent);
  const accountName = cleanString(row.account_name);

  return {
    ok: true,
    data: {
      agent: agentName ? { name: agentName } : undefined,
      user: {
        firstName,
        dob: cleanDate(row.dob),
        address: cleanString(row.address),
        phone: cleanPhone(row.phone),
        state: cleanState(row.state),
        zipCode: cleanZip(row.zip),
        email: cleanEmail(row.email),
        gender: cleanGender(row.gender),
        userType,
      },
      account: accountName ? { accountName } : undefined,
      category: { categoryName },
      carrier: { companyName },
      policy: { policyNumber, startDate, endDate },
    },
  };
}

module.exports = {
  mapRow,
  cleanString,
  cleanDate,
  cleanZip,
  cleanPhone,
  cleanGender,
  cleanState,
  cleanEmail,
};
