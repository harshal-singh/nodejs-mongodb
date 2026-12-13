// @ts-check
//
// Resolves a "day" + "time" (+ optional IANA time zone) into one exact UTC instant using luxon.
// Pure: no database access and no clock of its own.
//   day       "YYYY-MM-DD", or a weekday name ("monday" ... "sunday") meaning its next occurrence
//   time      "HH:mm" or "HH:mm:ss" (24-hour clock)
//   timezone  optional IANA name such as "Asia/Kolkata"; defaults to the server time zone

const { DateTime, IANAZone } = require('luxon');
const httpError = require('../utils/httpError');

// Order matches luxon weekday numbering (Monday = 1).
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
// HH:mm with optional :ss; hours 00-23, minutes and seconds 00-59.
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/**
 * @typedef {Object} ResolvedTime
 * @property {Date} runAt  the exact instant (UTC)
 * @property {string} timezone  the zone that was used
 * @property {string} day  "YYYY-MM-DD" as seen in that zone
 * @property {string} time  "HH:mm:ss" as seen in that zone
 */

/**
 * Resolve the request to a UTC instant, or throw a 400 describing what is invalid. The instant
 * must lie in the future.
 * @param {{ day?: unknown, time?: unknown, timezone?: unknown }} input
 * @param {{ now: Date, defaultTimezone: string }} options  `now` is injected for testability
 * @returns {ResolvedTime}
 */
function resolveRunAt(input, { now, defaultTimezone }) {
  const zone = input.timezone === undefined || input.timezone === '' ? defaultTimezone : input.timezone;
  if (typeof zone !== 'string' || !IANAZone.isValidZone(zone)) {
    throw httpError(400, `timezone must be a valid IANA time zone name such as "Asia/Kolkata" or "America/New_York" (got ${JSON.stringify(zone)})`);
  }

  const timeMatch = typeof input.time === 'string' ? TIME_PATTERN.exec(input.time.trim()) : null;
  if (!timeMatch) {
    throw httpError(400, 'time must look like "14:30" or "14:30:45" (24-hour clock)');
  }
  const [, hh, mm, ss = '00'] = timeMatch;
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);

  if (typeof input.day !== 'string' || input.day.trim() === '') {
    throw httpError(400, 'day is required: a date like "2027-01-31" or a weekday like "monday"');
  }
  const dayText = input.day.trim();
  const nowInZone = DateTime.fromJSDate(now, { zone });

  /** @type {DateTime} */
  let target;

  if (DATE_PATTERN.test(dayText)) {
    // luxon marks impossible dates such as 2027-02-30 as invalid.
    target = DateTime.fromISO(`${dayText}T${hh}:${mm}:${ss}`, { zone });
    if (!target.isValid) {
      throw httpError(400, `day "${dayText}" is not a real calendar date`);
    }
  } else if (WEEKDAYS.includes(dayText.toLowerCase())) {
    // A weekday means its next occurrence: the first matching day, today included, whose
    // time is still in the future.
    const wanted = WEEKDAYS.indexOf(dayText.toLowerCase()) + 1;
    let found;
    for (let offset = 0; offset <= 7 && !found; offset++) {
      // plus({ days }) is calendar arithmetic, so it stays correct across daylight-saving changes.
      const candidate = nowInZone.startOf('day').plus({ days: offset }).set({ hour, minute, second });
      if (candidate.weekday === wanted && candidate.toMillis() > now.getTime()) found = candidate;
    }
    if (!found) throw httpError(400, `could not find the next ${dayText}`); // defensive guard
    target = found;
  } else {
    throw httpError(400, 'day must be a date like "2027-01-31" or a weekday like "monday"');
  }

  // When clocks jump forward (e.g. 02:00 -> 03:00) a time such as 02:30 does not exist. luxon
  // silently moves it to 03:30; reject it instead of scheduling a different time.
  if (target.hour !== hour || target.minute !== minute) {
    throw httpError(400, `${dayText} ${hh}:${mm} does not exist in ${zone} (daylight-saving change); choose another time`);
  }

  if (target.toMillis() <= now.getTime()) {
    throw httpError(400, `that moment (${target.toFormat("yyyy-LL-dd HH:mm:ss")} ${zone}) is not in the future; it is now ${nowInZone.toFormat('yyyy-LL-dd HH:mm:ss')} in ${zone}`);
  }

  return {
    runAt: target.toJSDate(),
    timezone: zone,
    day: target.toFormat('yyyy-LL-dd'),
    time: target.toFormat('HH:mm:ss'),
  };
}

module.exports = { resolveRunAt, WEEKDAYS };
