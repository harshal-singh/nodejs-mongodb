const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const { createCpuMonitor, processCpuPercent, systemCpuPercent } = require(P + 'src/monitoring/cpuMonitor');
const { createRestartPolicy } = require(P + 'src/monitoring/restartPolicy');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };

// ---------- processCpuPercent ----------
check('P1 700ms CPU in 1000ms = 70%', processCpuPercent({ user: 500_000, system: 200_000 }, 1000) === 70);
check('P2 same CPU over 2000ms = 35%', processCpuPercent({ user: 500_000, system: 200_000 }, 2000) === 35);
check('P3 2 busy threads = 200% (of one core)', processCpuPercent({ user: 2_000_000, system: 0 }, 1000) === 200);
check('P4 zero elapsed time -> 0 (no divide by zero)', processCpuPercent({ user: 1, system: 1 }, 0) === 0);
check('P5 idle = 0%', processCpuPercent({ user: 0, system: 0 }, 1000) === 0);

// ---------- systemCpuPercent ----------
const cpu = (user, sys, idle) => ({ times: { user, nice: 0, sys, idle, irq: 0 } });
const before = [cpu(100, 50, 850), cpu(200, 50, 750)];
const after = [cpu(400, 100, 1500), cpu(500, 100, 1400)]; // delta total = 1300+1250... computed below
const dTotal = (400 + 100 + 1500 - 1000) + (500 + 100 + 1400 - 1000);
const dIdle = (1500 - 850) + (1400 - 750);
check('S1 machine CPU = busy share of all cores', systemCpuPercent(before, after) === Math.round((1 - dIdle / dTotal) * 1000) / 10, `${systemCpuPercent(before, after)}%`);
check('S2 no time passed -> 0', systemCpuPercent(before, before) === 0);

// ---------- monitor with fake readers ----------
let t = 0, u = { user: 0, system: 0 };
let cpus = [cpu(0, 0, 0)];
const mon = createCpuMonitor({ historySize: 3, clock: () => t, readUsage: () => ({ ...u }), readCpus: () => cpus });
const seen = [];
mon.onSample((s) => seen.push(s.processPercent));
const step = (ms, userMicros, idleDelta, busyDelta) => { t += ms; u = { user: u.user + userMicros, system: u.system }; const c = cpus[0].times; cpus = [cpu(c.user + busyDelta, 0, c.idle + idleDelta)]; return mon.sample(); };
let s = step(1000, 700_000, 300, 700);
check('M1 sample = 70% process, 70% machine', s.processPercent === 70 && s.systemPercent === 70, JSON.stringify({ p: s.processPercent, m: s.systemPercent }));
step(1000, 100_000, 900, 100); step(1000, 200_000, 800, 200); step(1000, 300_000, 700, 300);
check('M2 listener called for each sample', seen.join() === '70,10,20,30', seen.join());
const snap = mon.snapshot();
check('M3 history capped at 3 (oldest dropped)', snap.history.length === 3 && snap.history[0].processPercent === 10, snap.history.map((x) => x.processPercent).join());
check('M4 average over history', snap.average.processPercent === 20 && snap.latest.processPercent === 30, JSON.stringify(snap.average));
snap.history.push('x');
check('M5 snapshot returns a copy', mon.snapshot().history.length === 3);

// ---------- restart policy (fake clock) ----------
const mk = () => { const p = createRestartPolicy({ thresholdPercent: 70, breachesRequired: 3, graceMs: 10_000, heartbeatTimeoutMs: 5_000 }); p.reset(0); return p; };
let p = mk();
check('R1 high CPU during start-up grace is ignored', [1000, 2000, 3000, 4000].every((now) => p.onSample(100, now) === null));
p = mk();
check('R2 3 breaches in a row after grace -> restart', p.onSample(90, 11_000) === null && p.onSample(90, 12_000) === null && /CPU at 90%.*3 samples/.test(p.onSample(90, 13_000)?.reason ?? ''));
p = mk();
p.onSample(90, 11_000); p.onSample(90, 12_000);
check('R3 a calm sample resets the count (spike tolerated)', p.onSample(10, 13_000) === null && p.onSample(90, 14_000) === null && p.onSample(90, 15_000) === null);
p = mk();
check('R4 exactly at the limit counts (>=)', (p.onSample(70, 11_000), p.onSample(70, 12_000), p.onSample(70, 13_000)) !== null);
p = mk();
check('R5 just below the limit never restarts', [11, 12, 13, 14, 15, 16].every((s2) => p.onSample(69.9, s2 * 1000) === null));
p = mk();
p.onSample(5, 11_000);
check('R6 silent server: not yet', p.onTick(15_000) === null);
check('R7 silent server: > timeout -> restart', /no CPU report for 6000 ms/.test(p.onTick(17_000)?.reason ?? ''), p.onTick(17_000)?.reason);
p = mk();
check('R8 silence during start-up grace is fine', p.onTick(9_000) === null);
p.onSample(5, 20_000);
check('R9 a report refreshes the silence timer', p.onTick(24_000) === null);
p.reset(30_000);
check('R10 reset() restarts grace + counters', p.onSample(99, 31_000) === null && p.onTick(35_000) === null);
p = mk();
check('R11 slow start-up: silence is counted from the END of the grace period', p.onTick(10_000) === null && p.onTick(14_999) === null && p.onTick(15_000) === null);
check('R12 ... and a server that NEVER reports is restarted once that window is exceeded', /no CPU report for 5001 ms/.test(p.onTick(15_001)?.reason ?? ''), p.onTick(15_001)?.reason);

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
