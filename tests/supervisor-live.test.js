const net = require('net');
const P = require('path').join(__dirname, '..').replace(/\\/g, '/') + '/';
const D = require('path').join(__dirname, 'helpers').replace(/\\/g, '/') + '/';
const { createSupervisor } = require(P + 'src/supervisor/supervisor');
let failures = 0;
const check = (label, ok, extra = '') => { if (!ok) failures++; console.log(ok ? 'PASS' : 'FAIL', label, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); } return null; };
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const isUp = async (port) => { try { return (await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(400) })).status > 0; } catch { return false; } };
const metrics = async (port) => (await fetch(`http://localhost:${port}/api/metrics/cpu`, { signal: AbortSignal.timeout(800) })).json();

(async () => {
  const port = await freePort();
  const logs = [];
  const sup = createSupervisor({
    script: D + 'harness-server.js',
    env: { PORT: String(port), SCHEDULER_ENABLED: 'false', ENABLE_DEBUG_ROUTES: 'true', CPU_SAMPLE_INTERVAL_MS: '250', CPU_LOG_EVERY_SECONDS: '0' },
    policy: { thresholdPercent: 70, breachesRequired: 3, graceMs: 2500, heartbeatTimeoutMs: 1500 },
    tickMs: 250,
    shutdownTimeoutMs: 1500,
    backoff: { minMs: 300, maxMs: 2000, stableMs: 60000 },
    log: (m) => { logs.push(m); console.log('   ' + m); },
  });

  // ===== S1: starts, serves, reports =====
  sup.start();
  check('S1 server comes up under the supervisor', !!(await until(() => isUp(port))));
  await sleep(1200);
  let m = await metrics(port);
  check('S1 /api/metrics/cpu reports live data', m.latest && typeof m.latest.processPercent === 'number' && m.history.length >= 2, `latest=${JSON.stringify(m.latest)}`);
  check('S1 reports supervised, 0 restarts, limit 70', m.restart.supervised === true && m.restart.count === 0 && m.limit.percent === 70, JSON.stringify({ restart: m.restart, limit: m.limit }));
  const pid1 = sup.status().pid;

  // ===== S2: CPU burn in a worker thread -> restart because CPU >= 70% =====
  await sleep(1800); // past the start-up grace period (2.5 s after launch)
  console.log('\n--- S2: burning one core for 20 s in a worker thread ---');
  const t2 = Date.now();
  let r = await fetch(`http://localhost:${port}/api/metrics/debug/burn-cpu?seconds=20&mode=thread&threads=1`, { method: 'POST' });
  check('S2 burn route accepted', r.status === 200, JSON.stringify(await r.json()));
  const restarted = await until(() => sup.status().restartCount === 1 && sup.status().pid && sup.status().pid !== pid1 && sup.status().restarting === false, 15000);
  check('S2 supervisor restarted the server on high CPU', !!restarted, `took ${Date.now() - t2} ms`);
  check('S2 reason mentions CPU and the limit', /CPU at \d+(\.\d)?% \(limit 70%\)/.test(sup.status().lastReason ?? ''), sup.status().lastReason);
  check('S2 graceful shutdown was used (no kill needed)', !logs.some((l) => /killing it/.test(l)));
  check('S2 new server comes up', !!(await until(() => isUp(port))));
  m = await metrics(port);
  check('S2 new server knows it was restarted and why', m.restart.count === 1 && /CPU at/.test(m.restart.lastReason ?? ''), JSON.stringify(m.restart));
  const pid2 = sup.status().pid;
  check('S2 new process id differs', pid2 !== pid1, `${pid1} -> ${pid2}`);

  // ===== S3: main thread frozen -> restart because no report =====
  await sleep(2500); // grace period again
  console.log('\n--- S3: freezing the main thread for 30 s ---');
  const t3 = Date.now();
  r = await fetch(`http://localhost:${port}/api/metrics/debug/burn-cpu?seconds=30&mode=block`, { method: 'POST' });
  check('S3 block route accepted', r.status === 200);
  await sleep(600);
  check('S3 server really is frozen (health check times out)', (await isUp(port)) === false);
  const restarted3 = await until(() => sup.status().restartCount === 2 && sup.status().pid && sup.status().pid !== pid2 && sup.status().restarting === false, 15000);
  check('S3 supervisor restarted the frozen server', !!restarted3, `took ${Date.now() - t3} ms`);
  check('S3 reason = no CPU report', /no CPU report/.test(sup.status().lastReason ?? ''), sup.status().lastReason);
  check('S3 frozen server had to be force-killed', logs.some((l) => /killing it/.test(l)));
  check('S3 new server answers again', !!(await until(() => isUp(port))));
  const pid3 = sup.status().pid;

  // ===== S4: crash from outside -> respawn with backoff =====
  console.log('\n--- S4: killing the server process from outside ---');
  process.kill(pid3, 'SIGKILL');
  const restarted4 = await until(() => sup.status().restartCount === 3 && sup.status().pid && sup.status().pid !== pid3, 10000);
  check('S4 crashed server is restarted automatically', !!restarted4);
  check('S4 reason says crashed', /crashed/.test(sup.status().lastReason ?? ''), sup.status().lastReason);
  check('S4 new server answers', !!(await until(() => isUp(port))));

  // ===== S5: stop() =====
  console.log('\n--- S5: stopping the supervisor ---');
  const pid4 = sup.status().pid;
  await sup.stop();
  check('S5 stop() resolves', true);
  await sleep(1200);
  check('S5 server no longer answers', (await isUp(port)) === false);
  let alive = true; try { process.kill(pid4, 0); } catch { alive = false; }
  check('S5 server process is gone and not respawned', !alive && sup.status().pid === null);

  // ===== S6: crash loop -> backoff, then stop =====
  console.log('\n--- S6: a server that always crashes ---');
  const logs6 = [];
  const sup6 = createSupervisor({ script: D + 'crash-always.js', policy: { thresholdPercent: 70, breachesRequired: 3, graceMs: 100, heartbeatTimeoutMs: 100000 }, backoff: { minMs: 200, maxMs: 1600, stableMs: 60000 }, log: (x) => logs6.push(x) });
  sup6.start();
  await sleep(3000);
  await sup6.stop();
  const delays = logs6.map((l) => /restarting in (\d+) ms/.exec(l)?.[1]).filter(Boolean).map(Number);
  check('S6 retry delays grow (exponential backoff)', delays.length >= 3 && delays[0] === 200 && delays[1] === 400 && delays[2] === 800, delays.join(', '));

  // ===== S7: clean exit by itself -> supervisor stops too =====
  const sup7 = createSupervisor({ script: D + 'exit-clean.js', policy: { thresholdPercent: 70, breachesRequired: 3, graceMs: 100, heartbeatTimeoutMs: 100000 }, log: () => {} });
  sup7.start();
  const finished = await Promise.race([sup7.done.then(() => true), sleep(4000).then(() => false)]);
  check('S7 server exiting with code 0 ends supervision (no respawn)', finished && sup7.status().restartCount === 0);

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
