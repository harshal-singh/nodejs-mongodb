// ---------------------------------------------------------------------------
// tests/run-all.js   ->   `npm test`
//
// Runs every *.test.js file in its OWN Node process (so one test cannot disturb
// another), counts the PASS / FAIL lines each one prints and shows a summary.
// A suite counts as failed if it exits with a non-zero code OR prints a FAIL line.
//
// None of these tests need MongoDB, an internet connection or a .env file: the
// database is replaced by small in-memory stand-ins. (Real Atlas is checked by
// following the "Try it yourself" steps in the README.)
//
// Usage:  npm test                  run everything
//         npm test -- scheduler     run only the suites whose file name contains "scheduler"
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const filter = process.argv[2];
const files = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.test.js') && (!filter || f.includes(filter)))
  .sort();

// Make sure tests never connect to a real database by accident.
const env = { ...process.env, MONGODB_URI: '', SCHEDULER_ENABLED: 'false' };

let failedSuites = 0;
let totalPass = 0;
let totalFail = 0;
const started = Date.now();

for (const file of files) {
  const t0 = Date.now();
  const run = spawnSync(process.execPath, [path.join(__dirname, file)], { env, encoding: 'utf8', timeout: 180_000 });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  const pass = (output.match(/^PASS/gm) || []).length;
  const fail = (output.match(/^FAIL/gm) || []).length;
  const ok = run.status === 0 && fail === 0 && pass > 0;

  totalPass += pass;
  totalFail += fail;
  if (!ok) failedSuites++;

  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${file.padEnd(28)} ${String(pass).padStart(3)} checks passed  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  if (!ok) {
    // Show the failing lines (or the tail of the output if the suite crashed).
    const bad = output.split('\n').filter((l) => /^FAIL/.test(l));
    console.log((bad.length ? bad : output.split('\n').slice(-15)).map((l) => '      ' + l).join('\n'));
  }
}

console.log(`\n${files.length - failedSuites}/${files.length} suites passed, ${totalPass} checks passed, ${totalFail} failed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
process.exit(failedSuites ? 1 : 0);
