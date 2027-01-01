# Offline hospital PC, plan 2 of 3: work offline and send the work back

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the hospital PC take over when the web app cannot be reached, let staff work on it, save the offline changes to a file every hour, and send them to the web app when it answers again. Where the web app and the PC both changed the same thing, the web app's version stays and the PC's version goes on a list for an administrator.

**Architecture:** A small engine (`scripts/offline.ts run`) asks the web app's public `robots.txt` for an answer every 30 seconds, takes the PC over after 2 minutes without one, saves the offline changes every hour, and sends them back when the web app answers twice in a row. The app process only reads the PC's mode from `offline_state`; the mode row doubles as a lock, so a copy and a take-over can never overlap. The offline work is read back out of the PC's own audit change list (which keys changed, from what value) together with the rows as they stand, joined into one change per record, and sent to the cloud as one compare-and-set statement per record, 100 records to a transaction.

**Tech Stack:** Next.js 16 (Turbopack), TypeScript, `node:test` through `tsx`, `pg` for the PC's database, `@neondatabase/serverless` for the cloud, PostgreSQL 16 here and 18 on the PC.

**Spec:** `docs/superpowers/specs/2026-12-28-offline-backup-design.md`, sections "Offline" and "When the internet returns: sending the offline work", and the design's stage 3. Plan 1 (`docs/superpowers/plans/2026-12-28-offline-pc-run-and-follow.md`) is built on this branch; this plan uses its modules (`lib/offline/*`, `scripts/offline.ts`) and says where it changes them.

**Checkpoints:** This is the design's stage 3, estimate 0.6 to 1 million written tokens and 2 to 3.5 hours. Checkpoint A after Task 7 and checkpoint B after Task 13: run `npm test` and `npm run typecheck`, push, and report tokens and time spent. If the stage is 50% over its estimate, stop and ask the user before going on. Plan 3 (installer, setup page, end-to-end test on the built PC app) comes after.

**Running the database tests:** they need the two local PostgreSQL 16 databases of plan 1: `export PGTEST_CLOUD='postgresql://root@localhost/kh_cloud_it?host=/var/run/postgresql' PGTEST_PC='postgresql://root@localhost/kh_pc_it?host=/var/run/postgresql'`. If the cluster is down: `pg_ctlcluster 16 main start`. Never point them at a real database. `.dev.vars` and `.env.local` hold the production database address: never use them.

## Global Constraints

- The web app does not change. Its Worker build stays within 10 KiB of 2933.91 KiB gzip (measured at the end of plan 1; the limit is 3072 KiB), and none of the PC-only code is in it. Every PC-only branch sits behind `offlinePc()` written inline, so the bundler drops it. After the Worker build none of these strings may be in `embedded-worker.js`: `offline_review`, `kh-offline-changes/1`, `offline.batch`, `Offline changes to check`.
- The web app's database schema does not change. `db/offline.sql` is applied only to the PC's database.
- The one change to the live database is the PC's login role. This plan only edits its statements (`docs/offline/pc-role.sql`). Applying them needs the user's go-ahead, with the exact statements shown first. Never run `copy`, `follow`, `run` or `push-file` against the real cloud: the first `copy` takes number blocks and moves the web app's next numbers.
- Exact texts. Follow note: "The internet is working. Use the online hospital system (the web app)." SHA note: "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app)." New: online-only note "This needs the internet. Use the online hospital system (the web app)."; returning note "The internet is back. The hospital PC is sending the offline work to the web app. Try again in a minute."; offline banner "Offline hospital system: working on the hospital PC, copy from <time>"; the actor of an offline change in the cloud "<email> (offline on the hospital PC, <YYYY-MM-DD HH:mm Nairobi time>)".
- The cloud database must be left to sleep: while the PC follows and nothing is wrong, no query reaches the cloud database between copy cycles. The 30-second probe is an HTTPS request for a static page of the web app.
- Nothing is lost or overwritten silently. Every refusal says so on the screen, and every clash is on the list.
- Cloud calls use only `query` and `transaction` (a list of statements run together), the two calls both drivers have. No interactive transactions. A cloud transaction holds at most 100 records.
- `app.bulk_load = on` is used for copies from the cloud, never for sending work to the cloud: the cloud's own audit trail must record what the PC sends.
- Offline-created records keep the ids and numbers they got on the PC. Plain ids start at 1,000,000,000 (design). The PC's own audit chain is separate from the cloud's: `audit_log` and `audit_changes` are never copied.

## Review Focus

1. A write that lands on the PC while it switches back (a request already past the guard) is never lost: it is sent in this return, or the return runs again. The final copy from the cloud never replaces unsent work. Pinned in Task 10.
2. Two people change one record, one on the PC and one in the web app: different fields both survive; the same field keeps the web app's value and puts the PC's on the list, and the rest of that record still goes in. Pinned in Task 6.
3. A cut connection half way through sending repeats only the batch that was cut, and repeating a batch that did commit makes no duplicates and no false entries on the list. Pinned in Task 6 and Task 10.
4. The database refusing one record (the same bed taken twice, a second open shift for one person) puts that record on the list and the others of its batch still go in. Pinned in Task 6.
5. A cloud that fails during the return puts the PC back to taking work, never leaves it read-only with unsent work, and is not retried every minute. Pinned in Task 10.

---

## File structure

Create:
- `lib/offline/switch.ts`: take over, start and finish the return; the state keys.
- `lib/offline/probe.ts`: the two probes, the connection-failure test, the pure `decide`.
- `lib/offline/changes.ts`: read the offline work out of the PC's audit lines.
- `lib/offline/push.ts`: send it to the cloud.
- `lib/offline/review.ts`: the list "Offline changes to check".
- `lib/offline/file.ts`: the hourly file and reading it back.
- `lib/offline/engine.ts`: one engine tick, the return procedure.
- `lib/offline/admin.ts`: what the administration page and the banner ask for.
- `app/api/offline/[action]/route.ts`, `app/(app)/offline/page.tsx`, `components/offline/admin.tsx`.
- `tests/offline-switch.test.ts`, `tests/offline-changes.test.ts`, `tests/offline-push.test.ts`, `tests/offline-engine.test.ts`.

Modify: `db/offline.sql`; `lib/offline/{mode,guard,state,tables,follow,copy,check,reserve}.ts`; `lib/server/http.ts`; `components/pc-banner.tsx`; `lib/nav.ts`; `lib/access.ts`; `scripts/offline.ts`; `docs/offline/pc-role.sql`; `README.md`; the design document; `tests/offline-pure.test.ts`; `tests/offline-follow.test.ts`.

## Calls made in this plan (they can be changed)

These go beyond what the design says. Each is repeated in the task that builds it.

1. Offline, the PC refuses what cannot be sent back safely: staff accounts (`/api/users`, `/api/signup`, `/api/me/password`), password reset and e-mail (`/api/forgot`, `/api/reset`, `/api/mail`), and the check-in administration of HR (`/api/duty/admin`, `/api/duty/phone`). The audit trail never holds a password hash, and those tables have no change list. The screen says so; HR confirms keypad entries in the web app afterwards, as the design already says.
2. "Work offline now" ends only when an administrator presses "Send offline work and go back online". The web app may be down while the cloud database answers, so the PC cannot tell by itself.
3. The PC finds out the cloud is gone from a static page of the web app, not from the database, so Neon can sleep. A copy cycle that fails to reach the database also counts, and then the database is probed too.
4. The PC goes back after two answers in a row (60 seconds), and waits 5 minutes before trying again after a failed return.
5. The PC keeps its own entrance screens: rows of `duty_screens` with an id from 1,000,000,000 are never replaced by a copy, so `/watch` is set up once.
6. The cloud login gets the write rights it needs to send the work: insert, update and delete on the 37 record tables, and insert on the audit tables. It still cannot touch accounts, settings of the check-in, or anything else. The `maintain` grant of plan 1 goes: `update` already lets it take the number-block locks.
7. Every hourly file holds all offline changes since the outage began, so the newest file alone is enough. The PC keeps the newest three in each folder, and also writes one before it starts sending.
8. A retry sends the whole offline set again. What the cloud already holds is recognised and skipped; the price is the rare false entry on the list and a second summary line in the cloud's audit trail for a batch that was sent twice (safe, never a loss).
9. A record the cloud refuses may leave records that point to it without a target (record links live inside the data, with no foreign keys). The list names the refused record so an administrator can re-enter it.

---

### Task 1: What each mode refuses

**Files:**
- Modify: `lib/offline/mode.ts`, `lib/offline/guard.ts`
- Test: `tests/offline-pure.test.ts`, `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: plan 1's `writeBlocked(method, pathname, mode, pc?)`, `guardWrite(req, mode?)`, `currentMode(maxAgeMs?)`, `ALLOWED_WHILE_FOLLOWING`, `FOLLOW_NOTE`.
- Produces:
  - in `mode.ts`: `ONLINE_ONLY_NOTE` and `RETURNING_NOTE`, with the exact texts of the Global Constraints.
  - in `guard.ts`: `type PcMode = "following" | "offline" | "returning"`; `ONLINE_ONLY: readonly string[]` = `/api/forgot`, `/api/reset`, `/api/mail`, `/api/signup`, `/api/me/password`, `/api/users`, `/api/duty/admin`, `/api/duty/phone` (a path matches when it equals one of them or lies under it, so `/api/users/5` and `/api/mail/test` match and `/api/usersx` does not); `refusal(method, pathname, mode, pc?): string | null`, the note to answer with or null; `writeBlocked` stays and becomes `refusal(...) !== null`; `ALLOWED_WHILE_FOLLOWING` gains `/api/duty/screen` (an administrator sets up the PC's own entrance screen) and `/api/offline/` (the PC's own switch; these routes check the user themselves).
- Rules of `refusal`: null when `pc` is false, for anything but POST/PATCH/PUT/DELETE, and for `/api/hie/` in every mode (SHA answers its own note). In `returning`: `RETURNING_NOTE` for every other write, sign in included. In `following`: `FOLLOW_NOTE` unless the path is allowed. In `offline`: `ONLINE_ONLY_NOTE` for the online-only paths, null for the rest.

- [ ] **Step 1: Write the failing tests** in `tests/offline-pure.test.ts`:
  - `refusal("POST", "/api/records/patients", "offline", true) === null`; `refusal("POST", "/api/users", "offline", true) === ONLINE_ONLY_NOTE`; the same for `PATCH /api/users/5`, `POST /api/mail/test`, `POST /api/me/password`, `POST /api/duty/admin`; `refusal("POST", "/api/usersx", "offline", true) === null`.
  - `refusal("POST", "/api/login", "returning", true) === RETURNING_NOTE`; same for `/api/records/patients` and `/api/offline/finish`; `refusal("POST", "/api/hie/eligibility", "returning", true) === null`; every `GET` is null in every mode.
  - `refusal("POST", "/api/duty/screen", "following", true) === null`; `refusal("POST", "/api/offline/start", "following", true) === null`; `refusal("POST", "/api/records/patients", "following", true) === FOLLOW_NOTE`.
  - `refusal(..., false)` is null for every case above (the web app).
  - `writeBlocked` still agrees with plan 1's tests.
  In `tests/offline-follow.test.ts` (DB): `currentMode(0)` gives "offline" for a mode row "offline", "returning" for "returning", "following" for "following", for "banana" and for no row; a POST through `handle(...)` with the row at "returning" answers 409 with `RETURNING_NOTE`.
- [ ] **Step 2: Run them to see them fail.** `npx tsx --test tests/offline-pure.test.ts` and, with the database variables set, `npx tsx --test tests/offline-follow.test.ts`. Expected: FAIL (`refusal` is not exported, "returning" is read as "following").
- [ ] **Step 3: Implement** `refusal`, the two notes, the wider `PcMode`, and `currentMode` reading the three values. `guardWrite` asks the mode for every write except `/api/hie/`, and answers 409 with the note `refusal` gave (cache-control no-store, as now).
- [ ] **Step 4: Run both test files again.** Expected: PASS. Then `npm test` and `npm run typecheck`: clean.
- [ ] **Step 5: Commit.** `git add lib/offline tests && git commit -m "Teach the PC guard three modes"`

---

### Task 2: The PC's tables, the mode lock, the PC's own entrance screens

**Files:**
- Modify: `db/offline.sql`, `lib/offline/state.ts`, `lib/offline/tables.ts`, `lib/offline/follow.ts`, `lib/offline/copy.ts`, `lib/offline/check.ts`, `lib/offline/reserve.ts`
- Test: `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: plan 1's `followOnce(cloud, local, limit?)`, `catchUp(cloud, local, say?)`, `copyAll(cloud, local)`, `checkTables(cloud, local)`, `reserveIfNeeded(cloud, local)`, `WHOLE_TABLES`, `Statement`.
- Produces:
  - `db/offline.sql` adds `offline_review` (below), seeds `insert into offline_state (key, value) values ('mode', 'following') on conflict (key) do nothing`, and sets the `duty_screens` id sequence to `greatest(1000000000, max(id))` (safe to run again).
  - `offline_review`: `id bigserial primary key`, `created_at timestamptz not null default now()`, `dedupe text not null unique`, `kind text not null check (kind in ('field', 'gone', 'kept', 'rejected'))`, `collection text not null`, `record_id text not null`, `field text`, `base jsonb`, `pc jsonb`, `cloud jsonb`, `why text not null default ''`, `actor text not null`, `offline_at timestamptz`, `checked_at timestamptz`, `checked_by text`, `note text`.
  - in `state.ts`: `modeGuardStatement(expect: PcMode): Statement`, a `do` block that reads the `mode` row with `for share` (a missing row counts as "following") and raises error code `KH001` ("The PC is not in the mode this step needs.") when it is not `expect` (a `do` block takes no parameters, so `expect` is checked against the three mode names before it goes into the statement text); `isModeChanged(e): boolean` (`e.code === "KH001"`).
  - `PC_OWN_FIRST_ID = 1_000_000_000` and `WHOLE_KEEP: Record<string, string>` = `{ duty_screens: "id >= 1000000000" }` in `tables.ts`.
  - `followOnce`, `catchUp` and `copyAll` take a last parameter `opts?: { expect?: PcMode }` (default "following"); `copyAll`'s options also take `after?: Statement[]`, run last in the same transaction. `checkTables` and `reserveIfNeeded` always expect "following"; `reserveIfNeeded` also reads the mode first and takes nothing from the cloud unless it is "following", so no numbers are wasted while the PC is offline. Every one of them puts `modeGuardStatement(expect)` first in its local transaction.
  - A whole table with a keep rule is emptied with `delete from "<t>" where not (<rule>)` and then filled from the cloud. `copyAll` reads those rows from the PC before its transaction, puts them back after `restorePlan`, and sets the table's id sequence again to `greatest(1000000000, max(id))`.

- [ ] **Step 1: Write the failing tests** in `tests/offline-follow.test.ts` (use `fresh()`):
  - Change plan 1's "applying the PC tables twice is harmless": after applying twice, `offline_state` has exactly one row, `mode` = "following".
  - "a copy waits for a take-over and then refuses": hold a PC transaction that runs `select value from offline_state where key = 'mode' for update` (second pooled connection), start `followOnce(cloud, pc)`, show it is not finished after 300 ms, update the mode row to "offline" and commit, then `await assert.rejects(followOnce promise, isModeChanged)`; the PC's tables are as they were.
  - "copyAll refuses in the wrong mode": the row says "following", `copyAll(cloud, pc, { expect: "returning" })` rejects with `KH001`; with the row at "returning" it succeeds and its `after` statements ran (use `setStateStatement("probe", "yes")`).
  - "the PC's own entrance screen survives": the cloud has `duty_screens` ids 1 and 2; the PC holds id 1000000001 (insert it with plain `insert ... (name)` after `offline.sql`, and assert the new id is above 1,000,000,000); after `followOnce` and again after `copyAll` the PC holds ids 1, 2 and 1000000001, and the next plain insert gets an id above 1000000001.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (no `modeGuardStatement`, the screen is deleted by the follow).
- [ ] **Step 3: Implement** as in Interfaces. The follow and copy keep their behaviour in every other way.
- [ ] **Step 4: Run the test file, then `npm test` and `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 5: Commit.** `git add db lib tests && git commit -m "Lock the mode against copies and keep the PC's own screens"`

---

### Task 3: Taking over and handing back

**Files:**
- Create: `lib/offline/switch.ts`
- Test: `tests/offline-switch.test.ts`

**Interfaces:**
- Consumes: `getState`, `setStateStatement`, `Db`, `Statement`, `TABLE` (`lib/collections.ts`), `PC_OWN_FIRST_ID`.
- Produces in `switch.ts`:
  - `type Reason = "auto" | "manual"`.
  - `KEYS`: the state keys `offline_reason`, `offline_since`, `takeover_pos`, `takeover_log_pos`, `push_head`, `push_next`, `returned_at`, `last_return` (plus plan 1's `mode`).
  - `takeOver(local: Db, reason: Reason, now?: Date): Promise<{ since: string }>`. One local transaction that first locks the mode row `for update`. "following" becomes "offline"; "offline" is left as it is (it returns the existing `since`); "returning" throws `Error("The PC is sending its offline work.")`. When it takes over it: sets every record table's id sequence to `greatest(1000000000, max(id))` (every table of `TABLE`; the next id is one above); stores `offline_reason`, `offline_since` (ISO), `takeover_pos` = the highest `audit_changes.chain_pos` (0 if none) and `takeover_log_pos` = the highest `audit_log.chain_pos`, both read before its own line; writes one `audit_log` line (actor "hospital PC", action `offline.start`, collection `session`, detail the reason); and sets the mode to "offline".
  - `startReturn(local): Promise<boolean>`: "offline" becomes "returning" (true); "returning" stays (true, so a restarted engine resumes); "following" is false.
  - `resumeOffline(local): Promise<void>`: "returning" becomes "offline".
  - `finishStatements(summary: { applied: number; same: number; toCheck: number }, now?: Date): Statement[]`: sets the mode to "following", deletes `offline_reason`, `offline_since`, `takeover_pos`, `takeover_log_pos`, `push_head`, `push_next`, sets `returned_at` and `last_return` (JSON of the summary and the time). Meant for `copyAll`'s `after`.

- [ ] **Step 1: Write the failing tests** in `tests/offline-switch.test.ts` (header as in `tests/offline-follow.test.ts`: `holdDb` CLOUD then PC, `fresh()`):
  - "taking over records where the offline work starts": an audited PC insert exists (made with `app.actor` set, so `audit_changes` has a line at position 1); `takeOver(pc, "auto")`; the mode is "offline", `takeover_pos` is "1", `offline_reason` is "auto", `offline_since` parses as a date; one `audit_log` line `offline.start` exists; a later audited insert has `chain_pos` 2 and an `audit_log` position above `takeover_log_pos`.
  - "plain ids jump to a range no cloud sequence reaches": after the take-over `insert into patients (data) values ('{}')` gives an id of 1000000001 and a visit gets 1000000001 too (own table, own sequence); with a patient at 1500000000 already there the next patient id is 1500000001; a second `takeOver` changes nothing and returns the same `since`.
  - "take-over from returning refuses": the row is "returning", `takeOver` rejects with the message above.
  - "the return states move one step each": `startReturn` is false while "following", true from "offline", true again from "returning"; `resumeOffline` brings "returning" back to "offline" and does nothing from "following".
  - "finishing clears what the outage left": after `takeOver`, `setState(pc, "push_next", "3")`, then running `finishStatements({ applied: 4, same: 1, toCheck: 2 })` in one transaction: mode "following", the cleared keys read null, `returned_at` is set, `JSON.parse(last_return).toCheck === 2`.
  - "a take-over waits for a copy that is running": hold a transaction with `select ... for share` on the mode row, start `takeOver`, show it waits, release, show it then completes.
- [ ] **Step 2: Run to see them fail.** `npx tsx --test tests/offline-switch.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** as above. One approach for `takeOver`: a single `do` block in the transaction (lock the row, branch on its value, loop over the table names taken from `TABLE`, never from input).
- [ ] **Step 4: Run it again, then the whole suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `git add lib/offline/switch.ts tests/offline-switch.test.ts && git commit -m "Take the PC over and hand it back"`

---

### Task 4: Telling when the web app is gone

**Files:**
- Create: `lib/offline/probe.ts`
- Test: `tests/offline-pure.test.ts`, `tests/offline-switch.test.ts`

**Interfaces:**
- Consumes: `Db`, `PcMode`, `Reason`.
- Produces in `probe.ts`:
  - constants `PROBE_EVERY_MS = 30_000`, `PROBE_TIMEOUT_MS = 8_000`, `OFFLINE_AFTER_MS = 120_000`, `ONLINE_AFTER_OKS = 2`, `RETURN_RETRY_MS = 300_000`.
  - `probeWeb(baseUrl: string, opts?: { fetch?: typeof fetch; timeoutMs?: number }): Promise<boolean>`: GET `<baseUrl>/robots.txt`; true only for status 200; false for any other status, any error, or no answer within the timeout.
  - `unreachable(e: unknown): boolean`: true for a lost connection: an error, looked at together with its `cause` and its `sourceError` (the cloud driver wraps the network error in its own), whose `code` is `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, `EPIPE`, `57P01` or `57P03`, or whose message contains "fetch failed", "Error connecting to database", "Connection terminated" or "socket hang up"; false for everything else (a permission error, a bad statement, a statement timeout).
  - `probeDb(cloud: Db): Promise<boolean | null>`: `select 1`; true when it answers, false when `unreachable(e)`, null for any other error.
  - `decide(i: { mode: PcMode; reason: Reason; now: number; downSince: number | null; okRun: number; web: boolean; db: boolean | null }): { action: "stay" | "takeover" | "return"; downSince: number | null; okRun: number }`. Following: the cloud is down when `!web || db === false`; down since the first such moment; "takeover" once `now - downSince >= OFFLINE_AFTER_MS`; up again clears `downSince`. Offline with reason "auto": up when `web && db === true`; `okRun` counts the answers in a row and goes to 0 on a failure; "return" when it reaches `ONLINE_AFTER_OKS`. Offline "manual" and "returning": always "stay".

- [ ] **Step 1: Write the failing tests.** Pure, in `tests/offline-pure.test.ts`:
  - `decide` table: following, `web` true, `db` null → stay, `downSince` null; `web` false at 0 → stay with `downSince` 0; at 90_000 → stay; at 120_000 → takeover; `web` false at 0 then true at 60_000 → `downSince` null; `web` true with `db` false counts as down; offline auto, `web` and `db` true once → stay with `okRun` 1, twice → return; a false between two trues resets `okRun`; offline manual with three answers → stay; returning → stay.
  - `unreachable`: true for `{ code: "ECONNREFUSED" }`, `{ cause: { code: "ENOTFOUND" } }`, `new TypeError("fetch failed")` and `Object.assign(new Error("Error connecting to database"), { sourceError: new TypeError("fetch failed") })`; false for `{ code: "42501" }`, `{ code: "57014", message: "canceling statement due to statement timeout" }` and `new Error("syntax error")`.
  - `probeWeb` against a local `http.createServer`: 200 on `/robots.txt` → true; 500 → false; a closed port → false; a server that never answers with `timeoutMs: 200` → false in under a second.
  In `tests/offline-switch.test.ts` (DB): `probeDb(pc)` is true; `probeDb` of a pool to a closed local port (`postgresql://root@localhost:1/x`) is false.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement** as above. `probeWeb` must not follow redirects into other hosts: use `redirect: "manual"` and count only 200.
- [ ] **Step 4: Run both files.** Expected: PASS.
- [ ] **Step 5: Commit.** `git add lib/offline/probe.ts tests && git commit -m "Tell when the web app is gone, without waking the database"`

---

### Task 5: Reading the offline work

**Files:**
- Create: `lib/offline/changes.ts`
- Test: `tests/offline-changes.test.ts`

**Interfaces:**
- Consumes: `Db`, `tableOfCollection`, `TABLE`, state keys `takeover_pos` and `takeover_log_pos`, the PC's `audit_changes` (`chain_pos`, `at`, `actor`, `collection`, `record_id`, `op` in create/update/delete, `before` and `after` as JSON text: the changed keys only for an update, the whole record for a create or delete, a value over 20,000 characters replaced by `{"omitted": n, "sha256": ...}`) and the database function `audit_doc(jsonb)` (the record with those replacements).
- Produces in `changes.ts`:
  - `type Line = { chain_pos: string | number; at: string; actor: string; collection: string; record_id: string; op: "create" | "update" | "delete"; before: string | null; after: string | null }`.
  - `type Change = { kind: "insert"; collection: string; table: string; id: number; row: Record<string, any>; actor: string; at: string } | { kind: "update"; collection: string; table: string; id: number; base: Record<string, unknown>; set: Record<string, unknown>; remove: string[]; actor: string; at: string } | { kind: "delete"; collection: string; table: string; id: number; base: Record<string, unknown>; actor: string; at: string }`. For an update `base` holds, for each key that changed, the value the cloud should still hold (as `audit_doc` shows it), `set` the new real values and `remove` the keys that no longer exist. For a delete `base` is the whole record as it was when the outage began.
  - `type Skipped = { collection: string; record_id: string; why: string }`.
  - `type ChangeSet = { format: "kh-offline-changes/1"; pc: string; since: string; takeoverPos: number; head: number; logHead: number; at: string; records: Change[]; skipped: Skipped[]; trail: { log: Record<string, unknown>[]; changes: Record<string, unknown>[] } }`.
  - `foldLines(lines: Line[], current: Map<string, { row: Record<string, any>; view: Record<string, unknown> }>): { records: Change[]; skipped: Skipped[] }`: pure. `current` is keyed `"<collection>:<record_id>"` and holds the record as it stands on the PC (`row` is `to_jsonb` of the whole row, `view` is `audit_doc(data)`), absent when the record no longer exists.
  - `buildChangeSet(local: Db, now?: Date): Promise<ChangeSet>`: one `repeatable read` transaction that reads the lines after `takeover_pos`, the `audit_log` lines after `takeover_log_pos` (columns `at, actor, action, collection, record_id, detail`), and, per table of `TABLE`, the current rows of the records those lines name; `pc` is the computer's host name; `head` and `logHead` are the highest positions read.
- Rules of `foldLines`, per record, lines in chain order, "first" and "last" meaning the first and last line of that record:
  1. First line `create`: the record is new. Record exists now → one `insert` with its current row. Gone now → nothing (created and deleted offline).
  2. First line `update` or `delete`: the record existed when the outage began. Row exists now → one `update`: for every key named in any line, `base[k]` is the `before` value of the first line that names k; `set[k]` is the current real value (`row.data[k]`); a key absent now goes to `remove`; a key whose current `view[k]` equals `base[k]` (null counts as absent) is left out; no key left → nothing. Row gone now (last line `delete`) → one `delete` whose `base` is the last line's `before` with the earlier updates undone, latest first (a `before` of null removes the key).
  3. `actor` and `at` are the last line's. A collection or id that does not map to a record table (an `app_users` line, say) goes to `skipped` with a reason and is never sent.

- [ ] **Step 1: Write the failing tests** in `tests/offline-changes.test.ts`. Helper `act(email, text, params)` runs `set_config('app.actor', $1, true)` and the statement in one `pc.transaction`; after `fresh()` and `takeOver(pc, "auto")`. Cases:
  - a patient inserted and then updated offline → one `insert` whose row has the final data and `actor` of the last editor; inserted and deleted offline → `records` empty.
  - a patient that was there at take-over (insert it before taking over, with `app.bulk_load` on so it has no line): `name` changed twice and `phone` changed once → one `update`, `base.name` the original name, `set.name` the last name, `base.phone` the original phone; `name` changed and changed back → no change; a key added → `base[k]` null and `set[k]` the value; a key removed (`data = data - 'phone'`) → it is in `remove`.
  - a patient updated and then deleted → one `delete` with `base` equal to `audit_doc` of the record as it was at take-over (read it before the edits and compare).
  - a value of 30,000 characters: edit that key → `set[k]` is the real value, `base[k]` is an `{ omitted, sha256 }` object, and `foldLines` never recomputes a fingerprint.
  - a line from before the take-over is ignored; `head` equals the highest position read; the trail holds the `audit_log` lines after `takeover_log_pos` and none before.
  - an `app_users` line (insert one with `app.actor` set) ends in `skipped`, not in `records`.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** Compare views with a deep equality on parsed JSON. Build the per-table reads from `TABLE`, never from input.
- [ ] **Step 4: Run the file, then `npm test` and `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 5: Commit.** `git add lib/offline/changes.ts tests/offline-changes.test.ts && git commit -m "Read the offline work out of the PC's audit lines"`

---

### Task 6: Sending it to the cloud

**Files:**
- Create: `lib/offline/push.ts`
- Test: `tests/offline-push.test.ts`

**Interfaces:**
- Consumes: `ChangeSet`, `Change` (Task 5), `Db`, `unreachable` (Task 4), the statement of `actAs` in `lib/server/db.ts`, written out again in `push.ts` because that file belongs to the web app and is not imported: `select set_config('app.actor', $1, true), pg_advisory_xact_lock(hashtext('kh_audit'))`, run first in every cloud transaction and again before each record, as the web app does before a write, the cloud database functions `audit_value` and `audit_doc`.
- Produces in `push.ts`:
  - `type Clash = { kind: "field" | "gone" | "kept" | "rejected"; collection: string; recordId: string; field: string | null; base: unknown; pc: unknown; cloud: unknown; why: string; actor: string; at: string }`.
  - `type Sink = { review(items: Clash[]): Promise<void> }`.
  - What a clash carries in `pc`: the PC's value of the key for `field`; the `set` object for `gone`; the `base` record for `kept`; for `rejected` the record's data (an insert: the row's `data`; an update: the `set` object; a delete: the `base`). An administrator re-enters the work from the list, so it must be enough to do that.
  - `BATCH = 100`, `TRAIL_PIECE = 500`, `actorText(actor: string, at: string): string`, which gives "<actor> (offline on the hospital PC, <at in Nairobi time as YYYY-MM-DD HH:mm>)".
  - `pushChanges(cloud: Db, set: ChangeSet, sink: Sink, opts?: { batchSize?: number; resume?: number; mark?: (next: number) => Promise<void> }): Promise<{ batches: number; applied: number; same: number; clashes: number }>`. Batches are numbered: the record batches first, then the trail batches. It starts at `resume` (default 0) and calls `mark(i + 1)` after batch `i` has committed and its clashes have reached the sink.
- Rules, per record (one statement each; the actor is set before it):
  - **insert:** `insert into "<t>" select * from jsonb_populate_recordset(null::"<t>", $1::jsonb) on conflict (id) do nothing`, with the row the cloud already holds at that id read in the same statement. Inserted → applied. Already there and its `data` equals the PC's → same. Already there and different → `rejected`, why "A record with this number already exists in the web app and is different."
  - **update:** read the cloud record `for update` and, key by key, compare its `audit_value` with `base[k]`: equal → apply (set or remove that key and set `updated_at = now()`); else equal to the audit value of the new value → same; else a `field` clash with `base`, `pc`, `cloud` filled in. Record missing → one `gone` clash (`field` null, `pc` the `set` object). One statement, so the compare and the write cannot be split by a web app write.
  - **delete:** delete only where `jsonb_strip_nulls(audit_doc(data)) = jsonb_strip_nulls(base)`; record missing → same; different → `kept`.
  - **a database refusal** (SQLSTATE class 23) anywhere in a batch rolls the batch back; the batch is then run again one record per transaction, and the record that raises is a `rejected` clash with the database's message cut to 300 characters. Any other error is thrown and the caller retries.
  - **summary line:** each record batch ends with `insert into audit_log (actor, action, collection, detail) values ('hospital PC (offline)', 'offline.batch', 'session', <JSON {pc, batch, of, applied, same, toCheck: [ids]}>)`. The trail goes in as separate batches after the records: the `log` entries and then the `changes` entries of `set.trail`, `TRAIL_PIECE` to a line, action `offline.trail`, detail JSON `{pc, piece, of, entries: [...]}`.
  - Clashes go to `sink.review` after the batch commits and before `mark`.

- [ ] **Step 1: Write the failing tests** in `tests/offline-push.test.ts`: the cloud schema, the PC schema, `takeOver`, offline work done on the PC with `act(...)`, `buildChangeSet(pc)`, then `pushChanges(cloud, set, sink)` with a sink that collects:
  - "a new record arrives whole": a patient made on the PC is in the cloud with its id (above 1,000,000,000), MRN and timestamps; the cloud's `audit_changes` line says `create` and its actor is `ann@x.c (offline on the hospital PC, 2026-12-28 14:05)`-shaped; an `offline.batch` line exists; pushing the same set again adds no row and no clash.
  - "different fields of one record both survive": the PC changes `name`, the cloud changes `phone` after the take-over; both values are in the cloud, no clash.
  - "the same field keeps the web app's value": both change `name`; the cloud keeps its own, one `field` clash carries base, pc and cloud values, and a second key the PC changed on the same record is applied.
  - "already there is not a clash": the cloud already holds the PC's new value → counted `same`, no clash.
  - "the web app deleted it": PC edits, cloud deleted → one `gone` clash and the record stays deleted.
  - "deleting": PC deleted, cloud unchanged → deleted; cloud changed `phone` since → `kept` clash, record stays.
  - "the same bed twice": the cloud holds an `Admitted` admission on bed 7 for patient 1; the PC admits patient 2 to bed 7, and also makes two unrelated records in the same batch → one `rejected` clash (the message names the index `admissions_one_per_bed`), the two unrelated records are in the cloud.
  - "a cut connection": wrap `cloud` so the second `transaction` call throws `Object.assign(new Error("fetch failed"), { code: "ECONNRESET" })`; with `batchSize: 1` and 3 records `pushChanges` rejects, `mark` was called with 1 only; a second call with `resume: 1` finishes; the cloud then equals a clean run and no record is there twice.
  - "the trail": 1,200 PC trail entries become three `offline.trail` lines of 500, 500 and 200 entries.
  - "a very large value": a key of 30,000 characters changed in the cloud and on the PC is a `field` clash (fingerprints compared), changed only on the PC is applied.
- [ ] **Step 2: Run to see them fail.** `npx tsx --test tests/offline-push.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** as above. For an update, one statement with a `with cur as (select ... for update)` that also updates and returns the classification per key and the cloud's views of the touched keys, so no whole record is read back.
- [ ] **Step 4: Prove the compare is the thing that protects:** change the update statement so it always writes, run the "same field" test, see it fail, put it back.
- [ ] **Step 5: Run the file, then `npm test` and `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 6: Commit.** `git add lib/offline/push.ts tests/offline-push.test.ts && git commit -m "Send offline work to the cloud, field by field"`

---

### Task 7: The cloud login for the PC, with the rights to send work (checkpoint A)

**Files:**
- Modify: `docs/offline/pc-role.sql`, `README.md`
- Test: `tests/offline-pure.test.ts`, `tests/offline-push.test.ts`

**Interfaces:**
- Consumes: the plan 1 file (read-only grants on the 37 record tables, `app_users`, `app_config`, `duty_*`; four columns of `audit_changes`; the three number sequences; `grant maintain`).
- Produces: statements, never run against the real cloud, that add for role `kh_pc`: `insert, update, delete` on the 37 record tables; `insert` on `audit_log` and `audit_changes`; `usage, select` on their id sequences; the column reads that the chain triggers and the "every change has a line" trigger need (expected: `select (tx, chain_pos, hash)` on `audit_log` and `hash` added to the `audit_changes` columns; the test below decides, nothing wider); no `maintain` grant (a role with `update` may take the table locks, and the comment says so). Nothing on `app_users`, `app_config`, `duty_*`, `hie_*`, `password_resets` or `email_log` beyond plan 1.

- [ ] **Step 1: Rewrite plan 1's text test** in `tests/offline-pure.test.ts` ("the cloud login for the PC reads what the PC copies, only that, and cannot change a row") as "the cloud login for the PC reads what the PC copies and changes only what sending offline work needs". Keep its read-list assertion, the first-line comment and the `create role` ones. Replace the others with: the `grant insert, update, delete on` list equals the 37 record tables exactly; `insert` is granted only on those and on `audit_log, audit_changes`; `update` only on those and the three number sequences; `delete` only on those; the code has no `maintain`, `truncate`, `references`, `trigger` or `grant all`; `hie_`, `password_resets`, `email_log` and `duty_attempts` are not in the code; `app_users`, `app_config` and the `duty_` tables appear only in the `grant select` list.
- [ ] **Step 2: Write the failing database test** in `tests/offline-push.test.ts`: create the role `kh_pc_it` on the local cluster (skip with a message if it exists), apply the statements of the file to the cloud test database as its owner with `kh_pc` replaced by `kh_pc_it`, `kingdom_hospital` by `kh_cloud_it` and the password placeholder by any text, then open a pool whose sessions run as that role (the URL with `options=-c role=kh_pc_it`, as plan 1's time-zone test did for its second pool). As that role: `followOnce`, `takeBlock` (patients) and `pushChanges` for a set with an insert, an update and a delete all succeed, and the cloud's `audit_changes` lines show the offline actor; `select * from audit_log`, `select password_hash from app_users`, `update app_users set name = 'x'`, `insert into app_config ...`, `update audit_changes set actor = 'x'`, `select * from hie_log` and `select * from email_log` all fail with a permission error. Drop the role (`drop owned by`, `drop role`) in `after`.
- [ ] **Step 3: Run both to see them fail.** `npx tsx --test tests/offline-pure.test.ts` and, with the database variables set, `npx tsx --test tests/offline-push.test.ts`. Expected: FAIL (no write grants; the old file still has `maintain`).
- [ ] **Step 4: Edit `docs/offline/pc-role.sql`** until both pass: the least rights that make the first group of the database test pass, nothing more. Its header sentence "It cannot change a row of any table" is no longer true: say what the login can change.
- [ ] **Step 5: Remove the PostgreSQL 17 remark** in the file, the README and the design document wherever they say `maintain` is needed.
- [ ] **Step 6: Run both files, then `npm test` and `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 7: Commit.** `git add docs tests README.md && git commit -m "Give the PC's cloud login the rights to send work, and no more"`
- [ ] **Step 8: Checkpoint A.** Push the branch and report tokens and time spent so far.

---

### Task 8: The administration page and the banner

**Files:**
- Create: `lib/offline/review.ts`, `lib/offline/admin.ts`, `app/api/offline/[action]/route.ts`, `app/(app)/offline/page.tsx`, `components/offline/admin.tsx`
- Modify: `components/pc-banner.tsx`, `lib/nav.ts`, `lib/access.ts`, `lib/offline/mode.ts`, `lib/offline/types.ts`
- Test: `tests/offline-switch.test.ts`, `tests/offline-pure.test.ts`

**Interfaces:**
- Consumes: `Clash`, `Sink` (Task 6), `takeOver`, `startReturn` (Task 3), the `offline_review` table (Task 2), `NUMBERED` and `remaining` (plan 1).
- Produces:
  - `review.ts`: `addReview(local, items: Clash[]): Promise<number>` (insert with `dedupe` = collection, record id, field, kind and a hash of the PC's value, `on conflict (dedupe) do nothing`; returns the rows added); `localSink(local): Sink`; `listReview(local, checked: boolean): Promise<ReviewRow[]>`; `markChecked(local, id: number, by: string, note: string): Promise<boolean>`.
  - `admin.ts`: `getStatus(local: Db): Promise<Status>`, where `Status = { mode: PcMode; reason: Reason | null; since: string | null; copiedAt: string | null; toCheck: number; numbers: { label: string; left: number }[]; file: { at: string | null; status: string | null }; returned: { at: string; applied: number; same: number; toCheck: number } | null; error: string | null }` lives in `lib/offline/types.ts` so the banner can use it; `setCopyDir(local, path: string): Promise<void>` (state key `copy_dir`, empty clears it); `startOffline(local, user: { id: number; email: string }, password: string): Promise<"started" | "already">`, which checks the password against `app_users` (`password_hash = crypt($2, password_hash)`, the account active) and throws `HttpError(403, "That password is not right.")` otherwise, then `takeOver(local, "manual")`; `finishOffline(local): Promise<boolean>` (`startReturn`).
  - in `lib/offline/mode.ts` (pure, safe for the browser, `PcMode` imported as a type only): `bannerText(s: Pick<Status, "mode" | "copiedAt" | "returned" | "toCheck">, now?: Date): string | null`: the follow note for "following" (plus, when `returned` is under 24 hours old, "Offline work was sent to the web app at <time>: <applied> changes<, N to check>."), "Offline hospital system: working on the hospital PC, copy from <time>" for "offline", "The internet is back. Sending the offline work to the web app. Please wait." for "returning". Times read "14:05, 28 Dec" in Nairobi time.
  - the route: `GET /api/offline/status` and `GET /api/offline/review?checked=0|1` (any signed-in user for status; administrator for review); `POST /api/offline/start` `{ password }`, `finish`, `checked` `{ id, note }`, `folder` `{ path }` (administrator, `x-requested-with` header as every write). The file only calls `lib/offline/admin.ts` and `review.ts` through a dynamic `import()` inside an inline `process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1"` test; on the web build every action answers 404.
  - the page `/offline` for administrators (`lib/access.ts`: `["/offline", ["admin"]]`; a nav entry "Offline system" in Administration only when `offlinePc()`): the status, a field for the second folder, the buttons "Work offline now" (asks for the administrator's password in a small dialog; only while "following") and "Send offline work and go back online" (only while "offline"), and the table "Offline changes to check" (kind in words, record, field, the PC's value, the web app's value, who and when, a note box and "Mark as checked"), with a switch to show the checked ones. The page returns `notFound()` on the web build.
  - `PcBanner` becomes a client component that fetches `/api/offline/status` every 15 seconds on the PC (nothing on the web build: the body of the live part sits behind the inline test) and shows `bannerText`; an administrator also sees a link to `/offline` while anything is to check.

- [ ] **Step 1: Write the failing tests.** In `tests/offline-switch.test.ts` (DB): `addReview` twice with the same clash adds one row; `listReview(pc, false)` returns it, `markChecked(pc, id, "admin@x.c", "re-entered")` returns true and moves it to `listReview(pc, true)`; `startOffline` with a wrong password rejects with status 403 and leaves the mode "following", with the right one (an `app_users` row made with `crypt('pw', gen_salt('bf', 4))`) returns "started" and the mode is "offline", and a second call returns "already"; `finishOffline` is true from "offline" and false from "following"; `getStatus` after a take-over says mode "offline", reason "manual", and `numbers` lists patient, invoice and cash-up with `left` computed from the blocks (take a block into `offline_blocks` first). In `tests/offline-pure.test.ts`: `bannerText` for each mode and the 24-hour rule, with exact strings.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the modules, the route, the page, the banner, the nav and access entries. Use the existing admin pages for look and spacing; no new design.
- [ ] **Step 4: Run the files, `npm test`, `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 5: Check the web build keeps none of it.** Run `rm -rf .next .open-next && npm run cf:build`, then `npx wrangler deploy --dry-run --outdir <scratch dir>/worker` and `grep -c` each marker of the Global Constraints in `<scratch dir>/worker/embedded-worker.js`: all 0. Note the `gzip:` figure; it must be within 10 KiB of 2933.91. If the page or the banner's live part cannot be dropped from the web build, make the smallest change that drops it; if none, record a ruling with the measured size.
- [ ] **Step 6: Commit.** `git add app components lib tests && git commit -m "Add the offline administration page and a banner that follows the mode"`

---

### Task 9: The hourly file, and sending a file by hand

**Files:**
- Create: `lib/offline/file.ts`
- Modify: `scripts/offline.ts`
- Test: `tests/offline-engine.test.ts`

**Interfaces:**
- Consumes: `ChangeSet` (Task 5), `pushChanges`, `Sink` (Task 6), `connect` from `scripts/connect.ts`.
- Produces in `file.ts`: `FILE_EVERY_MS = 3_600_000`; `writeChangeFile(set: ChangeSet, dirs: string[], now?: Date): Promise<{ ok: string[]; failed: { dir: string; message: string }[] }>` writes `offline-changes-YYYYMMDD-HHmm.json` (Nairobi time) into each folder, through a temporary file and a rename, creates the folder if it is missing, keeps the newest three `offline-changes-*.json` of that folder and deletes older ones, and never lets one folder's failure stop another; `readChangeFile(path: string): Promise<ChangeSet>` (rejects unless `format` is `kh-offline-changes/1`).
- The command `scripts/offline.ts push-file <path>`: reads `CLOUD_DATABASE_URL` only, reads the file, pushes it with `pushChanges` and a sink that collects, prints counts, and writes the clashes to `<path>.to-check.json`. It is for the day the PC is dead.

- [ ] **Step 1: Write the failing tests** in `tests/offline-engine.test.ts`: `writeChangeFile` into two temporary folders writes the same JSON to both; five writes at five different minutes leave three files in each; one folder that cannot be written (a path under a regular file) is in `failed` while the other is in `ok`; `readChangeFile` of the written file equals the set; of a file with another `format` rejects. A `push-file` run through `spawnSync(npx tsx scripts/offline.ts push-file <file>)` with `CLOUD_DATABASE_URL` = the local cloud database applies a one-record file and prints "applied 1" and a second run prints "applied 0, already there 1".
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** `push-file` reads `CLOUD_DATABASE_URL` only, connects with `connect()` and always ends the connection; it does not call `open()` (which needs both addresses) and never touches a PC database. Add `push-file <file>` to the usage lines in the header comment and to the `tasks` table of `scripts/offline.ts`.
- [ ] **Step 4: Run the file.** Expected: PASS.
- [ ] **Step 5: Commit.** `git add lib scripts tests && git commit -m "Save the offline work to a file and send a file by hand"`

---

### Task 10: The engine

**Files:**
- Create: `lib/offline/engine.ts`
- Modify: `scripts/offline.ts`, `lib/offline/schedule.ts` only if a helper is missing
- Test: `tests/offline-engine.test.ts`

**Interfaces:**
- Consumes: everything above, plan 1's `catchUp`, `reserveIfNeeded`, `checkTables`, `checkDue`, `nextDelayMs`, `redact`.
- Produces in `engine.ts`:
  - `type EngineIO = { cloud: Db; local: Db; webUrl: string; probeWeb: () => Promise<boolean>; probeDb: () => Promise<boolean | null>; now: () => Date; say: (line: string) => void; dirs: () => Promise<string[]>; wait: (ms: number) => Promise<void>; batchSize?: number }` (`batchSize` is for tests and goes to `pushChanges`) and `type Memory = { downSince: number | null; okRun: number; nextCycleAt: number; returnRetryAt: number }`.
  - `DRAIN_MS = 6_000` (the guard keeps the mode 5 seconds, plus one).
  - `cycle(cloud: Db, local: Db, say: (line: string) => void, secrets: string[]): Promise<boolean | null>`, with `fullCopy`, `numbers` and `nightlyCheck`: plan 1's functions of the same names, moved here from `scripts/offline.ts` (which now imports them for `copy`, `follow` and `check`) with their behaviour unchanged. `cycle` answers true when the copy step worked, false when it failed because the cloud could not be reached (`unreachable(e)`), and null for any other failure or when the mode changed under it (`isModeChanged`: it says "follow: the PC is not following now" and returns).
  - `tick(io: EngineIO, mem: Memory): Promise<void>`. It reads the mode from `offline_state` (never from the app's cache). Following: probe the web app; when a cycle is due (`mem.nextCycleAt`, which starts at 0 and moves on by `nextDelayMs(now)` after each cycle), run `cycle` and take its answer as `db`; when `downSince` is set and no cycle ran, probe the database through `io.probeDb`; otherwise never query the cloud. Then `decide`; on "takeover" call `takeOver(local, "auto")` and write the hourly file at once. A cycle that answers null because the mode changed under it is not an error. Offline: write the hourly file when `FILE_EVERY_MS` has passed since state `file_at` (folders `dirs()`, the result in state `file_status`); for reason "auto" probe the web app and the database each tick, `decide`, and on "return" call `startReturn` and `returnToOnline`, but not before `mem.returnRetryAt`. Returning (also after a restart): `returnToOnline`. Memory resets when the mode changes.
  - `returnToOnline(io: EngineIO, mem: Memory): Promise<"done" | "failed">`: wait `DRAIN_MS` through `io.wait`; then up to 3 rounds of: `buildChangeSet(local)`, `writeChangeFile` (the last chance file; its failure is only logged), `pushChanges(cloud, set, localSink(local), { resume, mark })` where `resume` is state `push_next` when state `push_head` equals `<head>:<logHead>` of this set, else 0, and `mark` stores `push_next` and `push_head`; then compare the highest `audit_changes` and `audit_log` positions with the set's: if either moved, round again; when stable, `copyAll(cloud, local, { expect: "returning", after: finishStatements({ applied, same, toCheck }) })`. Any error from the cloud, or three rounds without a stable head: `resumeOffline(local)`, `mem.returnRetryAt = now + RETURN_RETRY_MS`, state `last_return_error` set to the redacted message, say so, and return "failed". On "done": delete `last_return_error` and say how many records went and how many are to check.
  - In `scripts/offline.ts`: the new command `run` (flags `--once` for one tick) builds `EngineIO` from `CLOUD_DATABASE_URL`, `LOCAL_DATABASE_URL`, `KH_ONLINE_URL` (default `ONLINE_URL`), `KH_OFFLINE_DIR` (default `./offline-changes`; the second folder is state `copy_dir`), and the test-only timing variables `KH_PROBE_EVERY_MS`, `KH_OFFLINE_AFTER_MS`; it stops cleanly on SIGINT and SIGTERM as `follow` does. `follow [--once]` keeps working as in plan 1, through the moved functions.

- [ ] **Step 1: Write the failing tests** in `tests/offline-engine.test.ts` (both databases, a fake clock, fake probes, `wait` that records and returns at once, `dirs` returning one temporary folder; a helper `work(email, text, params)` as in Task 5):
  - "a healthy PC does not wake the database": with mode "following", `probeWeb` true and `mem.nextCycleAt` ten hours ahead, ten ticks 30 seconds apart make 0 queries on a `cloud` wrapper that counts `query` and `transaction` calls.
  - "it takes over after two minutes, not before": `probeWeb` false from t0; ticks at 0, 30, 60, 90 s leave the mode "following"; the tick at 120 s sets "offline" with reason "auto", and a file exists in the folder. A web answer at 60 s resets the clock.
  - "a copy that cannot reach the database counts": a cycle due, `cloud.query` throwing `{ code: "ECONNREFUSED" }`, `probeWeb` true: after that tick `downSince` is set and the next ticks probe the database; a cycle failing with `{ code: "42501" }` does not set it.
  - "work offline, then send it back" (the whole story): cloud with patient 1 (name "Ann", phone "1"), visit 1 and an `Admitted` admission of patient 9 on bed 7; copy to the PC; take over (auto). On the PC: register a new patient, change patient 1's name, delete visit 1, admit patient 2 to bed 7, check in a person (an `attendance` row). In the cloud: change patient 1's phone to "2". Ticks with `probeWeb` and `probeDb` true: the first leaves "offline" (okRun 1), the second returns. Expected after it: mode "following"; the cloud has the new patient with its PC id, patient 1 with the new name and phone "2", no visit 1, the attendance row, and not the PC's admission; `offline_review` has one `rejected` row for the admission; the PC's tables equal the cloud's (`checkTables(cloud, pc)` returns `[]`); `returned_at` is set; `JSON.parse(last_return)` counts match; a change file was written before sending.
  - "a late write is not lost" (Review Focus 1): `wait` runs a PC insert (with `app.actor` set) the first time it is called, and a wrapper on `cloud.transaction` runs a second one right after the first record batch commits; both records end in the cloud, `offline_review` is empty, and the engine ran two rounds.
  - "a cloud that fails half way" (Review Focus 5): three records, `io.batchSize` 1, the wrapper on `cloud.transaction` throws a connection error on the second batch: `returnToOnline` answers "failed", the mode is "offline" (`currentMode(0)` too), `push_next` is "1", `last_return_error` is set and contains no password or host; a new write is accepted; a tick before `returnRetryAt` does not start a return, one after it does and finishes with the same cloud contents as a clean run.
  - "manual offline never returns by itself": `takeOver(pc, "manual")`, five ticks with every probe true → still "offline"; `finishOffline(pc)` then a tick sends the work.
  - "a restart in the middle of a return": mode "returning" at the start of a tick → it finishes the return.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `engine.ts`, move the cycle code, add the `run` command. No new behaviour for `follow`.
- [ ] **Step 4: Prove the late-write check protects:** skip the "head moved" comparison, run the late-write test, see it fail, put it back.
- [ ] **Step 5: Run the file, then `npm test` and `npm run typecheck`.** Expected: PASS, clean. Run `npx tsx scripts/offline.ts run --once` by hand against the two local databases with `KH_ONLINE_URL` pointing at a stopped local port, and `KH_OFFLINE_AFTER_MS=0`: the log says it took over; `follow --once` then logs "follow: the PC is not following now" and exits with code 0.
- [ ] **Step 6: Commit.** `git add lib scripts tests && git commit -m "Run the offline engine: probe, take over, save, send back"`

---

### Task 11: Running out of numbers

**Files:**
- Modify: `lib/offline/mode.ts`, `lib/server/http.ts`
- Test: `tests/offline-pure.test.ts`

**Interfaces:**
- Consumes: `NUMBERED` (plan 1), the `handle` error mapping.
- Produces: `exhaustedNote(e: unknown): string | null` in `mode.ts`: for an error with code `2200H` whose message names `patient_mrn_seq`, `invoice_no_seq` or `cashup_no_seq`, the note "The patient numbers kept on this PC have run out, so no new patient can be registered until the internet is back. Other work can go on." (for invoices: "The invoice numbers kept on this PC have run out, so no new invoice can be made until the internet is back. Other work can go on."; for cash-ups: "The cash-up numbers kept on this PC have run out, so no cash-up can be closed until the internet is back. Other work can go on."); null for anything else. `handle` answers 409 with it, only when `offlinePc()` (written inline).

- [ ] **Step 1: Write the failing tests** in `tests/offline-pure.test.ts`: the three notes for errors shaped like Postgres's `{ code: "2200H", message: 'nextval: reached maximum value of sequence "patient_mrn_seq" (100499)' }`; null for another sequence and for another code. In `tests/offline-follow.test.ts` (DB): take a block of 2 patient numbers into the PC (`alter sequence ... maxvalue`), take over, make two patients, the third insert through `handle` answers 409 with the patient note.
- [ ] **Step 2: Run to see them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.** In the web build the branch in `handle` must be dead code.
- [ ] **Step 4: Run both files and `npm run typecheck`.** Expected: PASS, clean.
- [ ] **Step 5: Commit.** `git add lib tests && git commit -m "Say plainly when the PC's reserved numbers are used up"`

---

### Task 12: Notes for the next reader

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-12-28-offline-backup-design.md`

- [ ] **Step 1: README, section "Offline hospital PC":** the three modes and what each refuses; `run`, `follow`, `check`, `copy`, `setup`, `push-file`, their environment variables (`CLOUD_DATABASE_URL`, `LOCAL_DATABASE_URL`, `KH_ONLINE_URL`, `KH_OFFLINE_DIR`); where the hourly files go and how to send one by hand; the administration page; that the cloud login now needs write rights and what they are; what is still plan 3.
- [ ] **Step 2: Design document:** add the calls of this plan to "Calls made without asking", and correct the sentence about the change log for the check-in tables: attendance is audited, the PC keeps its own entrance screens, and the check-in administration is refused offline.
- [ ] **Step 3: Commit.** `git add README.md docs && git commit -m "Document working offline and sending the work back"`

---

### Task 13: Prove it end to end and review (checkpoint B)

**Files:** none new; scratch scripts go in the scratchpad.

- [ ] **Step 1: The whole suite and typecheck.** `npm test` with both database variables, then `npm run typecheck`. Expected: all pass, clean.
- [ ] **Step 2: The Worker.** `rm -rf .next .open-next && npm run cf:build`, `npx wrangler deploy --dry-run --outdir <scratch dir>/worker` (never without `--dry-run`): the `gzip:` figure within 10 KiB of 2933.91 KiB, and each marker of the Global Constraints counted 0 in `<scratch dir>/worker/embedded-worker.js`.
- [ ] **Step 3: The PC build, driven for real.** `npm run pc:build` with a dummy `AUTH_SECRET` and `DATABASE_URL` pointing at a scratch local database (`kh_pc_smoke`: `setup`, a scratch administrator made with `crypt`); a tiny local web server answering `/robots.txt`; `scripts/offline.ts run` with `CLOUD_DATABASE_URL` the local cloud scratch database, `KH_ONLINE_URL` that server, `KH_PROBE_EVERY_MS=1000`, `KH_OFFLINE_AFTER_MS=3000`. Check with real HTTP and a browser: following → a write answers 409 with the follow note; stop the fake web server → within about 4 seconds the banner reads "Offline hospital system: working on the hospital PC, copy from ..."; a patient can be registered and gets an MRN from the block; `POST /api/users` answers 409 with the online-only note; `/watch` works after an administrator sets the screen up while the PC was still following (set it up first), and a staff number checks in; start the fake server again → after about 2 probes the banner says it is sending, then the follow note with "Offline work was sent ..."; the patient is in the cloud scratch database; the administration page shows the numbers and an empty list; "Work offline now" with a wrong password is refused and with the right one switches, and "Send offline work and go back online" returns. Read at least one screenshot. Stop only the processes you started; drop the scratch databases you made.
- [ ] **Step 4: Review of the whole branch** against the Review Focus and the design; fix Critical and Important findings test-first, ledger the rest.
- [ ] **Step 5: Checkpoint B.** Push, update the draft pull request (plan 2 built, checks, size, rulings, deferred minors, what plan 3 still owes, the role file not applied), report tokens and time.
