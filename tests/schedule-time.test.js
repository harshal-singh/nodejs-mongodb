const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const { resolveRunAt } = require(P + 'src/services/scheduleTime');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };

const NOW = new Date('2026-12-11T12:00:00Z'); // a Friday, noon UTC
const run = (input, o = {}) => resolveRunAt(input, { now: o.now ?? NOW, defaultTimezone: o.zone ?? 'UTC' });
const iso = (input, o) => run(input, o).runAt.toISOString();
const bad = (input, o) => { try { run(input, o); return null; } catch (e) { return e.status === 400 ? e.message : 'WRONG ERROR ' + e.message; } };

// ---- dates + zones -> exact UTC instants ----
check('T1 Kolkata (UTC+5:30)', iso({ day: '2027-01-31', time: '14:30', timezone: 'Asia/Kolkata' }) === '2027-01-31T09:00:00.000Z');
check('T2 New York summer (EDT, UTC-4)', iso({ day: '2027-07-15', time: '14:30', timezone: 'America/New_York' }) === '2027-07-15T18:30:00.000Z');
check('T3 New York winter (EST, UTC-5): same clock time, different UTC', iso({ day: '2027-01-15', time: '14:30', timezone: 'America/New_York' }) === '2027-01-15T19:30:00.000Z');
check('T4 seconds kept', iso({ day: '2027-01-31', time: '14:30:45', timezone: 'UTC' }) === '2027-01-31T14:30:45.000Z');
check('T5 server default zone used when none sent', iso({ day: '2027-01-31', time: '09:00' }, { zone: 'Asia/Tokyo' }) === '2027-01-31T00:00:00.000Z');
check('T6 leap day is valid', iso({ day: '2028-02-29', time: '10:00' }) === '2028-02-29T10:00:00.000Z');
const r = run({ day: ' 2027-01-31 ', time: ' 9:05'.trim() === '9:05' ? '09:05' : '', timezone: 'Asia/Kolkata' });
check('T7 normalised output + trimming', r.day === '2027-01-31' && r.time === '09:05:00' && r.timezone === 'Asia/Kolkata', JSON.stringify({ day: r.day, time: r.time }));

// ---- weekdays ("the next one") ----
check('T8 same weekday, time still ahead -> today', iso({ day: 'friday', time: '13:00' }) === '2026-12-11T13:00:00.000Z');
check('T9 same weekday, time already passed -> next week', iso({ day: 'friday', time: '11:00' }) === '2026-12-18T11:00:00.000Z');
check('T10 case-insensitive, later weekday', iso({ day: 'MONDAY', time: '09:00' }) === '2026-12-14T09:00:00.000Z');
check('T11 padded weekday name', iso({ day: ' sunday ', time: '00:00' }) === '2026-12-13T00:00:00.000Z');
check('T12 weekday is judged in the REQUESTER\'s zone (Kolkata is already 17:30 Friday)', iso({ day: 'friday', time: '18:00', timezone: 'Asia/Kolkata' }) === '2026-12-11T12:30:00.000Z');
check('T13 Auckland is already Saturday there', iso({ day: 'saturday', time: '02:00', timezone: 'Pacific/Auckland' }) === '2026-12-11T13:00:00.000Z', iso({ day: 'saturday', time: '02:00', timezone: 'Pacific/Auckland' }));

// ---- must be in the future ----
check('T14 one minute ago -> 400', /not in the future/.test(bad({ day: '2026-12-11', time: '11:59', timezone: 'UTC' }) ?? ''));
check('T15 exactly now -> 400', /not in the future/.test(bad({ day: '2026-12-11', time: '12:00:00', timezone: 'UTC' }) ?? ''));
check('T16 one second from now -> ok', iso({ day: '2026-12-11', time: '12:00:01', timezone: 'UTC' }) === '2026-12-11T12:00:01.000Z');

// ---- invalid input ----
for (const [label, input, re] of [
  ['impossible date 2027-02-30', { day: '2027-02-30', time: '10:00' }, /not a real calendar date/],
  ['month 13', { day: '2027-13-01', time: '10:00' }, /not a real calendar date/],
  ['2-digit year', { day: '27-01-01', time: '10:00' }, /day must be/],
  ['unknown weekday', { day: 'funday', time: '10:00' }, /day must be/],
  ['missing day', { time: '10:00' }, /day is required/],
  ['day is a number', { day: 20270131, time: '10:00' }, /day is required/],
  ['hour 24', { day: '2027-01-31', time: '24:00' }, /time must look like/],
  ['9:30 (no leading zero)', { day: '2027-01-31', time: '9:30' }, /time must look like/],
  ['minute 60', { day: '2027-01-31', time: '14:60' }, /time must look like/],
  ['second 60', { day: '2027-01-31', time: '14:30:60' }, /time must look like/],
  ['missing time', { day: '2027-01-31' }, /time must look like/],
  ['time is a number', { day: '2027-01-31', time: 1430 }, /time must look like/],
  ['unknown time zone', { day: '2027-01-31', time: '10:00', timezone: 'Mars/Phobos' }, /valid IANA time zone/],
  ['time zone is a number', { day: '2027-01-31', time: '10:00', timezone: 123 }, /valid IANA time zone/],
]) {
  const msg = bad(input);
  check('T17 rejects ' + label, msg !== null && re.test(msg), '-> ' + msg);
}

// ---- daylight saving ----
check('T18 spring-forward gap (02:30 never happens on 2027-03-14 in New York) -> 400', /does not exist in America\/New_York/.test(bad({ day: '2027-03-14', time: '02:30', timezone: 'America/New_York' }) ?? ''), bad({ day: '2027-03-14', time: '02:30', timezone: 'America/New_York' }));
check('T19 time just after the gap is fine', iso({ day: '2027-03-14', time: '03:30', timezone: 'America/New_York' }) === '2027-03-14T07:30:00.000Z');
check('T20 fall-back overlap (01:30 happens twice) -> luxon picks the SECOND (standard-time) occurrence, deterministically', iso({ day: '2027-11-07', time: '01:30', timezone: 'America/New_York' }) === '2027-11-07T06:30:00.000Z', iso({ day: '2027-11-07', time: '01:30', timezone: 'America/New_York' }));

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);

