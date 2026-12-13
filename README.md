# InsuredMine – Node.js assignment

A Node.js (Express + MongoDB) service that

1. **imports** a CSV/XLSX of insurance policies into six MongoDB collections using a **worker thread**,
2. lets you **search policies by user name** and see **policies aggregated per user**,
3. **monitors CPU** and automatically **restarts the server at 70 %**,
4. accepts **`message` + `day` + `time`** and inserts the message into the database at that moment, and
5. ships a **live demo page** (`/demo`, off by default) that drives all of the above in a browser, so the work can be shown to a team. See "2a. Live demo page".

Everything is plain JavaScript (CommonJS). Types are checked with JSDoc comments and `tsc --noEmit` (`npm run typecheck`); nothing is compiled.

---

## Screenshots

The demo page (see "2a. Live demo page") drives every endpoint. Click an image for the full size.

<table>
<tr>
<td width="50%"><a href="docs/screenshots/01-import.png"><img src="docs/screenshots/01-import.png" alt="Import page after importing the sample CSV: 1,198 rows accepted and 0 rejected, with created and already-existing counts per collection" width="100%"></a><br><sub><b>Task 1 · Import.</b> 1,198 rows accepted, 0 rejected; created versus already-existing documents per collection; API heartbeat during the import.</sub></td>
<td width="50%"><a href="docs/screenshots/02-search.png"><img src="docs/screenshots/02-search.png" alt="Search page showing seven policies whose user name contains 'wan', with the matches highlighted" width="100%"></a><br><sub><b>Task 1 · Search.</b> Partial, case-insensitive search by user name with highlighted matches and paging.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/03-aggregate.png"><img src="docs/screenshots/03-aggregate.png" alt="Policies per user page with the aggregation pipeline stages and an expanded user row listing the policy" width="100%"></a><br><sub><b>Task 1 · Aggregation.</b> Policies per user from a single aggregation pipeline, with its stages and an expandable policy list.</sub></td>
<td width="50%"><a href="docs/screenshots/06-scheduler.png"><img src="docs/screenshots/06-scheduler.png" alt="Scheduled messages page with one done job, two pending jobs counting down and the inserted message" width="100%"></a><br><sub><b>Task 2 · Scheduled messages.</b> A job moves from pending to done and its message is inserted within a second of its due time.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/04-cpu-over-limit.png"><img src="docs/screenshots/04-cpu-over-limit.png" alt="CPU monitor chart with the process CPU spiking above the 70 percent limit and two of three samples recorded" width="100%"></a><br><sub><b>Task 2 · CPU monitor.</b> A burst above the 70 % limit: two of the three consecutive samples needed for a restart are recorded.</sub></td>
<td width="50%"><a href="docs/screenshots/05-cpu-restarted-dark.png"><img src="docs/screenshots/05-cpu-restarted-dark.png" alt="CPU monitor in dark mode after the automatic restart, with the event log showing the restart and its reason" width="100%"></a><br><sub><b>Task 2 · After the automatic restart</b> (dark theme). The event log records the restart and its reason; the restart counter reads 1.</sub></td>
</tr>
</table>

The screenshots were captured from `npm run demo:offline` (in-memory data, so no database is needed). The page and API code are the same as with MongoDB, except that the import runs in-process rather than in a worker thread, and a restart empties the data (all counts read 0 in the last image).

---

## 1. Run it

Requirements: Node 20+ (developed on Node 24), a MongoDB Atlas cluster (or any MongoDB).

```powershell
npm install
copy .env.example .env        # then edit .env: put your connection string in MONGODB_URI
npm run check-db              # optional: proves the connection string works
npm start                     # supervisor + server on http://localhost:3000
```

| Command | What it does |
|---|---|
| `npm start` | **Supervisor + server.** The only mode that restarts on high CPU (Task 2.1) |
| `npm run dev` | nodemon + server; auto-reload while coding (no CPU restarts) |
| `npm run start:direct` | Server only, no supervisor |
| `npm test` | 10 suites / 270 checks, **no database or internet needed** |
| `npm run demo:offline` | The demo page with in-memory data on http://localhost:3100/demo/ (no MongoDB needed; see 2a) |
| `npm run typecheck` | JSDoc type checking with TypeScript |
| `npm run preview-file -- <file>` | Parse + clean a CSV/XLSX and print what *would* be imported (no DB) |
| `npm run check-db` | Connect to MongoDB and ping it (prints `Ping OK` on success) |

`.env` values are documented in `.env.example` (only `MONGODB_URI` is required). If Atlas says `querySrv ECONNREFUSED`, set `DNS_SERVERS=8.8.8.8,1.1.1.1`.

A **Postman collection** is in `postman/InsuredMine.postman_collection.json` (import it; the `baseUrl` variable defaults to `http://localhost:3000`).

---

## 2. Try it yourself (5 minutes, against your database)

```powershell
# 1. Import the sample file (returns 202 + a job id immediately)
curl.exe -F "file=@tests/fixtures/data-sheet.csv" http://localhost:3000/api/upload

# 2. Poll the job until status is "completed"
curl.exe http://localhost:3000/api/upload/<jobId>

# 3. Search by user name (partial, case-insensitive)
curl.exe "http://localhost:3000/api/policies/search?username=lura"

# 4. Aggregated policies per user
curl.exe "http://localhost:3000/api/policies/aggregate?limit=5"

# 5. Live CPU numbers
curl.exe http://localhost:3000/api/metrics/cpu

# 6. Schedule a message 1-2 minutes ahead (use today's date and a near time), then watch it appear
curl.exe -X POST http://localhost:3000/api/schedule -H "Content-Type: application/json" -d '{\"message\":\"hello\",\"day\":\"2026-12-11\",\"time\":\"19:30\"}'
curl.exe http://localhost:3000/api/schedule/<id>
curl.exe http://localhost:3000/api/schedule/delivered
```

Expected result of step 1 on the supplied file: **1198 rows read, 1198 accepted, 0 rejected**, creating 3 agents, 19 categories, 46 carriers and 1198 users / accounts / policies. Uploading the same file again creates nothing new (see "Idempotent import").

Demo of the 70 % rule: set `ENABLE_DEBUG_ROUTES=true` in `.env`, run `npm start`, then
`curl.exe -X POST "http://localhost:3000/api/metrics/debug/burn-cpu?seconds=20&mode=thread"` (or press the red button on the demo page's CPU panel).
Once the 10 s start-up grace has passed, the supervisor logs (after 3 high samples, about 3 s) `RESTARTING server: CPU at ...%` and a new process starts; `/api/metrics/cpu` then shows `restart.count: 1` and the reason. **Never enable that flag in production.**

---

## 2a. Live demo page

A single page that uses every endpoint, built for showing the work to a team. It is plain HTML, CSS and JavaScript in `public/` (no build step, no framework, no chart library; the CPU chart is drawn on a `<canvas>`).

**Turn it on** (it is **off by default**): put `ENABLE_DEBUG_ROUTES=true` in `.env`, run `npm start`, open **http://localhost:3000/demo/**. That one flag also enables `GET /api/stats` and the CPU-burn route, which exist only for demos. With the flag off, `/demo` answers a plain-text 404 that says how to enable it. **Never set it in production.**

**No MongoDB handy?** `npm run demo:offline` starts the real supervisor and server with in-memory data on **http://localhost:3100/demo/**. The CPU rule, restart, scheduler, search and aggregation are the real code. Two differences: the import runs in-process instead of in a worker thread (so the page's "API heartbeat" is not proof of the worker there), and the data is lost on every restart, including a CPU restart.

| Panel | What it shows | Endpoints |
|---|---|---|
| **Status strip** (always visible) | Server up or restarting, database connected, live CPU gauge with the 70 % mark, restart count, uptime, and a live document count for each of the 8 collections | `GET /api/metrics/cpu`, `/health`, `/api/stats` (every 1-2 s) |
| **Import file** | Pick or drop a CSV/XLSX, watch the worker's progress, see *created vs. already there* per collection. A heartbeat chart pings `/health` every 250 ms during the import to show the API stays responsive | `POST /api/upload`, `GET /api/upload/:jobId` |
| **Search policies** | Type-ahead search by user name with highlighted matches and paging | `GET /api/policies/search` |
| **Policies per user** | Sort, minimum-policies filter, expandable rows, and the aggregation pipeline stages | `GET /api/policies/aggregate` |
| **CPU monitor** | Live chart of the last minute with the 70 % line, the restart rule with "n of 3 samples" pips, the start-up grace countdown, an event log, and a button that pushes CPU over the limit | `GET /api/metrics/cpu`, `POST /api/metrics/debug/burn-cpu` |
| **Scheduled messages** | Form with quick picks ("in 30 seconds") and a time zone, the job queue moving *pending → done*, and the inserted messages with how late each one was | `POST /api/schedule`, `GET /api/schedule`, `GET /api/schedule/delivered` |

**A 5-minute demo script**

1. *Import.* Drop `data-sheet.csv`, press **Start import**. Point at the heartbeat staying green while the worker runs, then the table: 3 agents, 19 categories, 46 carriers, 1198 users / accounts / policies, and the collection chips at the top filling up. Press **Start import** again: everything now reads *already there*, so nothing was duplicated.
2. *Search.* Type `lura`. One policy, highlighted. Then try `torie`.
3. *Aggregate.* Expand a row. Note the blue callout: every user in this file has exactly one policy, which is a property of the data (set "at least" to 2 for the empty state).
4. *Scheduler.* Type a message, press **In 30 seconds**, submit. Watch it count down, turn *Done*, and appear under *Inserted messages* with a delay of a few hundred ms. Try a past date or `Mars/Phobos` to show the validation messages.
5. *CPU.* Open the CPU monitor and press **Push CPU over the limit** twice (the first press asks to confirm). Watch the pips fill to 3 of 3, the server go offline, and come back with *Restarts: 1* and the reason in the log. **A restart empties the demo's in-memory data in `demo:offline` mode; with a real database nothing is lost.**

Design notes: one accent colour, separate good / warning / bad colours, light and dark themes (follows the system, with a manual toggle), keyboard focus styles, `prefers-reduced-motion` respected, responsive down to phone width. The page builds its DOM with `textContent` only, never `innerHTML`, so data from the API cannot inject markup. Fonts (Bricolage Grotesque, IBM Plex) load from Google Fonts and fall back to system fonts when offline.

---

## 3. API reference

All responses are JSON. Errors look like `{ "error": "..." }` with a 4xx status for bad input and a generic message for 5xx.

### Task 1 – data

| Method & path | Purpose |
|---|---|
| `POST /api/upload` | multipart form, field **`file`** (`.csv` or `.xlsx`, max 50 MB). Returns **202** `{ jobId, status, statusUrl }`; the import runs in a worker thread |
| `GET /api/upload/:jobId` | Job state: `status` is `processing`, `completed` or `failed`; plus `progress` (`rowsRead`, `accepted`, `rejected`), and `summary` when completed or `error` when failed |
| `GET /api/policies/search?username=&page=&limit=` | Policies of every user whose name contains `username` (newest first). `limit` max 100 |
| `GET /api/policies/aggregate?page=&limit=&sort=&minPolicies=` | One row per user: `policyCount`, `earliestStart`, `latestEnd`, `categories`, `policies[]`. `sort` = `policies` (default) or `name`; `minPolicies` filters |

Search response (abridged):

```json
{ "query": { "username": "lura" }, "page": 1, "limit": 20, "matchedUsers": 1, "total": 1, "totalPages": 1,
  "data": [ { "id": "...", "policyNumber": "YEEX9MOIBU7X", "startDate": "2018-11-02T00:00:00.000Z", "endDate": "...",
              "user": { "id": "...", "firstName": "Lura Lucca", "email": "madler@yahoo.ca", "state": "..." },
              "category": "Commercial Auto", "carrier": "Integon Gen Ins Corp", "agent": "...", "account": "..." } ] }
```

Aggregate response (abridged):

```json
{ "page": 1, "limit": 5, "sort": "policies", "minPolicies": 1, "totalUsers": 1198, "totalPages": 240,
  "data": [ { "user": { "id": "...", "firstName": "...", "email": "...", "state": "..." },
              "policyCount": 1, "earliestStart": "...", "latestEnd": "...", "categories": ["Commercial Auto"],
              "policies": [ { "policyNumber": "...", "category": "...", "carrier": "...", "startDate": "...", "endDate": "..." } ] } ] }
```

### Task 2 – operations

| Method & path | Purpose |
|---|---|
| `GET /api/metrics/cpu` | Latest CPU sample, 1-minute average, last 60 samples, `uptimeSeconds` of this process, the rule (`limit`: `percent`, `metric`, `samplesInARow`, `intervalMs`, `graceMs`, `historySize`), restart count and last restart reason |
| `POST /api/schedule` | Body `{ "message", "day", "time", "timezone"? }`. **201** + `Location`; returns the job with its status |
| `GET /api/schedule?limit=` | The most recent jobs of any status, newest first (`limit` 1-100, default 20) |
| `GET /api/schedule/:id` | Job status: `pending` → `processing` → `done` (or `failed` with `lastError`) |
| `GET /api/schedule/delivered?limit=` | Messages already inserted, with `scheduledFor`, `insertedAt`, `delayMs` |
| `GET /health` | Liveness check |

**Demo only** (exist only when `ENABLE_DEBUG_ROUTES=true`):

| Method & path | Purpose |
|---|---|
| `GET /demo/` | The live demo page (see 2a). Without the flag: plain-text 404 |
| `GET /api/stats` | `{ at, collections: { agents, users, user_accounts, lobs, carriers, policies, scheduled_messages, messages } }`, exact document counts |
| `POST /api/metrics/debug/burn-cpu?seconds=&mode=` | Pushes CPU over the limit (`mode=thread` keeps the server responsive; `mode=block` freezes it) |

`day` is a calendar date `YYYY-MM-DD` **or** a weekday name (`monday` = the next one). `time` is 24-hour `HH:mm` or `HH:mm:ss`. `timezone` is an IANA name such as `Asia/Kolkata`; without it the server's zone (or `SCHEDULER_TIMEZONE`) is used. The moment must be in the future.

---

## 4. Design

```
                       ┌──────────── npm start ────────────┐
 supervisor.js ──fork──►  server.js → main.js → app.js (Express)
   (restarts on 70 % CPU)                │         ├─ /api/upload   ──► worker thread ──► MongoDB
         ▲   IPC: cpu reports            │         ├─ /api/policies ──► MongoDB
         └───────────────────────────────┤         ├─ /api/metrics
                                         │         └─ /api/schedule ──► MongoDB (jobs)
                                         ├─ CPU monitor (1 sample/s)
                                         └─ scheduler loop (1 poll/s) ──► MongoDB (messages)
```

```
src/
  app.js, main.js, server.js, supervisor.js   wiring, start-up, shutdown, entry points
  config/        env loading and tunables (db, monitoring, scheduler)
  models/        six Mongoose models for the brief + ScheduledMessage + Message
  routes/        thin HTTP layer (upload, policy, metrics, schedule, stats)
  services/      the logic: cleaners, fileReader, importRunner, persistBatch, importService,
                 policySearch, policyAggregate, scheduleTime, scheduleService, scheduler
  workers/       importWorker (CSV/XLSX import), cpuBurnWorker (demo only)
  monitoring/    cpuMonitor, restartPolicy (pure decision logic), shared instance
  supervisor/    the process that restarts the server
  utils/, scripts/
public/          the demo page (index.html, css/styles.css, js/*.js), served at /demo only when ENABLE_DEBUG_ROUTES=true
docs/            screenshots used in this README
tests/           10 suites run by `npm test`, with in-memory stand-ins for MongoDB; helpers/demo-offline.js runs the demo without a database
```

### Data model (each entity = its own collection)

| Collection | Fields |
|---|---|
| `agents` | name (unique) |
| `users` | firstName, dob, address, phone, state, zipCode, email, gender, userType |
| `user_accounts` | accountName, userId |
| `lobs` (policy category) | categoryName (unique) |
| `carriers` | companyName (unique) |
| `policies` | policyNumber (unique), startDate, endDate, categoryId, carrierId, userId (+ agentId, accountId) |
| `scheduled_messages` | the job queue for Task 2.2 |
| `messages` | the inserted messages (`jobId` unique) |

References are ObjectIds, so the policy collection holds ids of category, carrier and user as the brief asks.

### Task 1.1 – import with a worker thread
`POST /api/upload` saves the file to disk (multer streams it, so nothing big sits in memory), starts a **`worker_thread`** and answers **202** straight away. The worker streams the file row by row (`csv-parse`, or `exceljs`'s streaming reader for `.xlsx`), cleans each row, and writes in **batches of 500** with `bulkWrite` upserts. The main thread only relays progress, so the API stays responsive (measured: a 1.5 s main-thread freeze when parsing inline vs 65 ms with a worker, `npm run event-loop-demo`).

Cleaning rules: trimmed strings, strict date parsing (`2018-02-31` is rejected), ZIP `12345-____` → `12345` and a 4-digit ZIP is zero-padded, phone digits normalised (extension kept as `x123`), gender/state/email normalised. Rows missing required fields are counted and sampled in the job summary instead of aborting the file.

### Idempotent import
Upserts keyed on natural keys make re-uploading safe: agents / categories / carriers by name, policies by `policyNumber`, users by **email + first name**, accounts by user + name. Uploading twice creates 0 new documents.

### Task 1.2 / 1.3 – search and aggregation
- **Search**: users whose `firstName` matches (case-insensitive, regex special characters escaped, only plain strings accepted → no NoSQL-injection or ReDoS), then their policies, paginated and sorted newest first with `_id` as tie-breaker, then `populate`d with category / carrier / agent / account names.
- **Aggregate**: one pipeline: `$sort → $lookup×2 → $unwind×2 → $group (by user) → $match (HAVING) → $lookup user → $unwind → $sort → $facet (page + total)`. Sort choices are whitelisted.

### Task 2.1 – CPU monitor and restart
A process cannot restart itself, so `npm start` runs a small **supervisor** that forks the server and listens to its CPU reports over IPC.

- CPU % = CPU time used ÷ wall time, sampled every second (`process.cpuUsage()`; `CPU_METRIC=system` uses the whole machine instead). Default metric is **the Node process as % of one core**.
- **Restart rule:** ≥ 70 % for **3 consecutive samples** (so one spike does not restart the server), ignoring the first 10 s after each start. Set `CPU_BREACHES_BEFORE_RESTART=1` for "restart the first time it hits 70 %".
- A **frozen** server (infinite loop) cannot report anything, so **5 s of silence** also triggers a restart.
- Restart is graceful (a `shutdown` message → close HTTP and DB, exit 0), and forceful (`SIGKILL`) if it does not finish in 8 s. Crashes are respawned with exponential backoff; a clean exit (code 0) stops the supervisor.

### Task 2.2 – scheduled messages
`setTimeout` would lose every message on restart (and Task 2.1 restarts the server on purpose), so **the database is the queue**: the API stores a job; a loop checks once a second for due jobs, **atomically claims** one (`findOneAndUpdate` pending → processing), inserts the message, and marks the job done.

- **Exactly-once effect:** `messages.jobId` is unique, so if the server dies between inserting and marking done, the retry hits a duplicate-key error that is treated as success.
- **Catch-up:** messages that became due while the server was down are inserted at the next start-up.
- **Safe with several servers:** the claim is atomic; each job is handled once.
- **Retries** with exponential backoff (1, 2, 4, 8 s), `failed` after 5 attempts; stale locks (> 60 s) are taken over.
- **Time zones:** `day` + `time` + `timezone` are converted with `luxon` to one UTC instant. A time that does not exist (daylight-saving gap) is rejected.

---

## 5. Tests and verification

`npm test` runs **10 suites, 270 checks** in 30-60 s (depending on the machine), without MongoDB. They cover the cleaners, the persistence order and idempotency, the aggregation pipeline (run in memory with `mingo` on the real CSV), search, the upload API and worker failure modes, the restart policy, the time/zone logic, the scheduler (restart catch-up, crash-before-mark-done, two schedulers, retries, outage), the demo-only routes (the `ENABLE_DEBUG_ROUTES` switch, `/api/stats`, the job list, the extra CPU fields), and a **live test that starts real processes** and checks the CPU restart, frozen-server kill, crash backoff and clean exit.

**The demo page itself has no automated browser tests.** It was exercised manually in a browser against `npm run demo:offline` (import and re-import, search, aggregate, the scheduler including its error messages, a CPU burn through to the restart), with a spot check of dark mode and of a phone-width layout (not every panel in both). Its back-end routes are covered by the suite above.

**What was *not* verified by automated tests:** a run against a real MongoDB Atlas cluster (the database is replaced by in-memory stand-ins; Mongoose's schemas and the real claim-query casting *are* exercised). Section 2 is the real-database check.

## 6. Data findings and assumptions

- **User identity.** The sheet has no user id. A user is `email + first name`. 47 emails are shared by different people, so email alone would merge them.
- **One policy per user.** Every name in the supplied file is unique, so the aggregate shows `policyCount: 1` for everyone (`minPolicies=2` is empty). The pipeline is tested with synthetic multi-policy users.
- **`_Copy` carriers.** Six carrier names end in `_Copy` and each has a plain twin (for example `X` and `X_Copy`). They are imported as given, not merged.
- **`agentId` and `accountId` on policies** are additions to the brief's field list so a policy can be traced back to its agent and account.
- **"Name" means the `firstname` column**, which holds the full name in this file.
- **Scheduling** supports a one-off calendar date or weekday, not recurring schedules. Missed messages are delivered late rather than dropped.

## 7. Known limitations

- Import jobs live in memory: a restart (including a CPU restart) kills a running import and loses its status; re-uploading is safe because of the upserts. In production, persist job state and resume from the last batch.
- A worker thread parsing at 100 % of a core for 3+ seconds counts as high CPU. For huge imports raise the threshold or count only the main thread.
- The uploaded file is deleted when its worker exits. If the whole server is killed mid-import (for example by the CPU restart), that temp file stays in `uploads/`. Harmless, but a production version should sweep old files at start-up.
- The demo page and its routes are for demonstrations only: no authentication, and the CPU-burn route is deliberately dangerous. Keep `ENABLE_DEBUG_ROUTES` off anywhere shared.
- Scheduler timing is "within about one poll interval" (≈ 1 s) of the requested time.
- No authentication or rate limiting (not in the brief).
- Done jobs are never purged; add a TTL index in production.
