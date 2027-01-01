# Offline hospital PC, plan 1 of 3: run on a PC and follow the web app

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the app on one PC against a local PostgreSQL, with SHA replaced by a note, and keep that database a read-only copy of the cloud's, ready for the offline work that plans 2 and 3 add.

**Architecture:** The PC build is the same code built with `NEXT_PUBLIC_KH_OFFLINE_PC=1`. That flag, fixed at build time, swaps in a node-postgres adapter with the same `query` and `transaction` calls as the Neon driver, shows the SHA note, drops the `Secure` cookie flag (the PC serves plain http) and refuses writes while the PC follows. A separate follower script copies the cloud in full once (reusing `restorePlan`), then in cycles reads from the cloud's change list *which* records changed and fetches those records whole. Plan 2 (offline mode, sending work back) and plan 3 (installer, end-to-end test) come after this one.

**Tech Stack:** Next.js 16 (Turbopack), TypeScript, `node:test` through `tsx`, `pg` (node-postgres), PostgreSQL (16 here, 18 on the PC), `@neondatabase/serverless` for the cloud.

**Spec:** `docs/superpowers/specs/2026-12-28-offline-backup-design.md`

**Checkpoints:** Tasks 1 to 3 are stage 1 (estimate 0.25 to 0.4 million tokens). Tasks 4 to 10 are stage 2 (0.3 to 0.5 million). At the end of each stage: run `npm test` and `npm run typecheck`, push, and report tokens and time spent. If a stage is 50% over its estimate, stop and ask the user before going on. Do stage 2 in a fresh session that reads only this plan and the spec.

## Global Constraints

- The web app does not change. Its Worker build stays within 10 KiB of the gzipped size measured in Task 3 step 1 (measured 2926.79 KiB on 28 Dec 2026, so the 3 MiB limit leaves about 145 KiB), and its output holds none of the PC adapter's code. Every PC-only branch sits behind `offlinePc()`.
- The web app's database schema does not change. `db/offline.sql` is applied only to the PC's database, never to the cloud.
- The one change to the live database is a new login role for the PC. This plan only writes its statements (`docs/offline/pc-role.sql`). Applying them needs the user's go-ahead, with the exact statements shown first.
- Exact texts. SHA note: "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app)." Follow note: "The internet is working. Use the online hospital system (the web app)."
- The PC is read-only while the cloud can be reached. Sign in and sign out still work.
- Copies are written with `app.bulk_load = on`, so the PC's own audit trail does not count them as changes.
- The SHA tables `hie_consents`, `hie_events` and `hie_log` are not copied to the PC.
- Reserved numbers: 200 patient numbers, 1,000 invoice numbers and 100 cash-up numbers per block, and a new block when less than half is left. Plain ids are not blocked.
- Secrets: `CLOUD_DATABASE_URL` and `LOCAL_DATABASE_URL` come from the environment and are never printed. `.dev.vars` and `.env.local` point at the real database: never use them in tests or smoke runs. Use disposable local databases only. The follower refuses a `LOCAL_DATABASE_URL` that is not local.
- Tests that need PostgreSQL skip themselves unless `PGTEST_CLOUD` and `PGTEST_PC` are set to the URLs of two disposable local databases. Setup, once: make sure local PostgreSQL 16 runs, then `createdb -h /var/run/postgresql kh_cloud_it kh_pc_it`, and export `PGTEST_CLOUD='postgresql://root@localhost/kh_cloud_it?host=/var/run/postgresql'` and the same for `kh_pc_it` as `PGTEST_PC`. The tests drop and rebuild the `public` schema of those two databases.

## Review Focus

1. A staff member's password hash never appears in the change list, yet the PC must hold it, so the same password signs in on the PC. Pinned in Task 6.
2. A record over 20,000 characters (a scanned file) appears in the change list only as a fingerprint, yet the PC must hold it whole. Pinned in Tasks 5 and 6.
3. A cycle that fails halfway (cloud unreachable, a bad row) must leave the copy and its position as they were. Pinned in Task 6.
4. Changes the change list never saw (a restore or bulk load in the cloud) must be caught by the nightly check and repaired, while a sign-in time alone must not count as a difference. Pinned in Task 7.
5. While following, the PC refuses every write except sign in and sign out, and a refused write changes nothing. Pinned in Task 9.

---

## File structure

- `lib/offline/mode.ts`: the build-time switch and the two exact notes.
- `lib/offline/types.ts`, `state.ts`, `tables.ts`, `copy.ts`, `follow.ts`, `check.ts`, `reserve.ts`, `guard.ts`, `schedule.ts`: one job each, none imported by the web app's code except `mode.ts` and `guard.ts`.
- `lib/server/db-pg.ts`: the adapter. Loaded only in the PC build.
- `scripts/connect.ts`, `scripts/offline.ts`: connection choice for scripts, and the follower's commands.
- `db/offline.sql`: PC-only tables. `docs/offline/pc-role.sql`: the cloud role's statements, never applied by this plan.
- Tests: `tests/offline-pure.test.ts`, `tests/offline-pg.test.ts`, `tests/offline-follow.test.ts`, helper `tests/helpers/offline-db.ts`.

## Stage 1: run on a PC

### Task 1: The switch and the SHA note

**Files:**
- Create: `lib/offline/mode.ts`, `components/sha-note.tsx`
- Modify: `lib/nav.ts`, `app/(app)/sha/page.tsx`, `app/(app)/sha/[id]/page.tsx`, `app/api/hie/[action]/route.ts`, `app/api/hie/callback/[secret]/route.ts`
- Test: `tests/offline-pure.test.ts`

**Interfaces:**
- Produces: `offlinePc(): boolean`, `SHA_NOTE: string`, `FOLLOW_NOTE: string`, `ONLINE_URL: string`, `shaLabel(): string`, and the component `ShaNote`.

- [ ] **Step 1: Write the failing tests.** Imports: `offlinePc`, `SHA_NOTE`, `shaLabel` from `lib/offline/mode`; `POST as hie` from `app/api/hie/[action]/route`.

```ts
const flag = (v?: string) => { if (v === undefined) delete process.env.NEXT_PUBLIC_KH_OFFLINE_PC; else process.env.NEXT_PUBLIC_KH_OFFLINE_PC = v; };
afterEach(() => flag());
test("the PC switch is on only for the value 1", () => {
  flag(); assert.equal(offlinePc(), false);
  flag("0"); assert.equal(offlinePc(), false);
  flag("1"); assert.equal(offlinePc(), true);
});
test("the SHA entry reads coming soon on the PC only", () => {
  flag(); assert.equal(shaLabel(), "SHA claims");
  flag("1"); assert.equal(shaLabel(), "SHA (coming soon)");
});
test("SHA calls answer 503 with the note on the PC", async () => {
  flag("1");
  const res = await hie(new Request("https://h.example/api/hie/eligibility", { method: "POST" }), { params: Promise.resolve({ action: "eligibility" }) });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: SHA_NOTE });
});
```

- [ ] **Step 2: Run** `npx tsx --test tests/offline-pure.test.ts`. Expected: FAIL, `lib/offline/mode` not found.
- [ ] **Step 3: Implement.** `mode.ts` exports the five names (`offlinePc` reads `process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1"` on each call; `ONLINE_URL` is `process.env.NEXT_PUBLIC_KH_ONLINE_URL` or `https://kingdom-hospital.dmwanjala254.workers.dev`). In `lib/nav.ts` the SHA item's label becomes `shaLabel()`. First line inside the `handle` callback of the `POST` handler in each of the two HIE routes (each exports only `POST`): `if (offlinePc()) throw new HttpError(503, SHA_NOTE);`. `ShaNote` renders `PageHeader` titled "SHA" with `SHA_NOTE` under it. In each `/sha` page, keep the existing component under a new name and make the default export `offlinePc() ? <ShaNote /> : <Existing {...props} />` (a hook cannot sit after an early return).
- [ ] **Step 4: Run** the test file, then `npm run typecheck`. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `Show a SHA note on the offline PC`.

### Task 2: The node-postgres adapter

**Files:**
- Create: `lib/server/db-pg.ts`, `scripts/connect.ts`, `tests/helpers/offline-db.ts`
- Modify: `package.json` (add `pg` to dependencies and `@types/pg` to devDependencies, with `npm install`), `scripts/db.ts` and `scripts/restore.ts` (replace `neon(url)` with `connect(url)`)
- Test: `tests/offline-pg.test.ts`

**Interfaces:**
- Produces:
```ts
export type LazyQuery = PromiseLike<any[]> & { text: string; params: unknown[] };
export type PgSql = { query(text: string, params?: unknown[]): LazyQuery; transaction(queries: LazyQuery[]): Promise<any[][]>; end(): Promise<void> };
export function pgConnect(url: string): PgSql;                       // lib/server/db-pg.ts
export const isNeonUrl = (url: string): boolean;                       // scripts/connect.ts: host ends with .neon.tech
export const isLocalUrl = (url: string): boolean;                      // host is localhost, 127.0.0.1 or ::1
export function connect(url: string): PgSql | ReturnType<typeof neon>; // Neon HTTP for Neon addresses, pgConnect otherwise
// tests/helpers/offline-db.ts
export const CLOUD: string | undefined, PC: string | undefined;        // from PGTEST_CLOUD, PGTEST_PC
export async function reset(db: PgSql, files: string[]): Promise<void>; // drop schema public cascade, create it, create extension pgcrypto, apply each file with split()
```

- [ ] **Step 1: Write the failing tests** (skip unless `PC` is set; `before` calls `reset(s, ["db/schema.sql"])` and creates `pg_t (n int)`):

```ts
test("a query returns the rows as objects", async () => assert.deepEqual(await s.query("select $1::int as n", [7]), [{ n: 7 }]));
test("a query waits until it is awaited", async () => {
  const q = s.query("insert into pg_t values (1)");
  assert.equal((await s.query("select count(*)::int as n from pg_t"))[0].n, 0);
  await q;
  assert.equal((await s.query("select count(*)::int as n from pg_t"))[0].n, 1);
});
test("a transaction returns each statement's rows and commits them together", async () => {
  const [a, b] = await s.transaction([s.query("insert into pg_t values (2) returning n"), s.query("select count(*)::int as n from pg_t")]);
  assert.deepEqual(a, [{ n: 2 }]); assert.deepEqual(b, [{ n: 2 }]);
});
test("a failing statement rolls everything back and keeps the error code", async () => {
  await assert.rejects(s.transaction([s.query("insert into pg_t values (3)"), s.query("select 1 / 0")]), (e: any) => e.code === "22012");
  assert.equal((await s.query("select count(*)::int as n from pg_t where n = 3"))[0].n, 0);
});
test("the app's own guard fails the transaction for a user that does not exist", async () => {
  await assert.rejects(s.transaction([guard(s as any, { uid: 999999, role: "admin" })]), (e: any) => e.code === "22012");
});
test("addresses are told apart", () => { // not skipped
  assert.equal(isNeonUrl("postgresql://u:p@ep-a-pooler.eu-central-1.aws.neon.tech/db"), true);
  assert.equal(isNeonUrl("postgresql://root@localhost/db?host=/var/run/postgresql"), false);
  assert.equal(isLocalUrl("postgresql://root@localhost/db?host=/var/run/postgresql"), true);
  assert.equal(isLocalUrl("postgresql://u:p@ep-a.neon.tech/db"), false);
});
```

- [ ] **Step 2: Run** `npx tsx --test tests/offline-pg.test.ts`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement.** `pgConnect` keeps one `pg.Pool` (max 5) per URL. It loads `pg` with `require`, not a static import: Turbopack compiles a module with a static import of an external package as async, and then `require("./db-pg")` in `sql()` returns a promise (a test reads the source to pin this). `query` returns a lazy object whose `then` runs `pool.query(text, params)` and resolves `rows`. `transaction` takes one client, runs `begin`, each query's own `text` and `params` in order, `commit`, and on any error `rollback`, release and rethrow the original error (so `.code` survives, which `handle()` reads). Keep `pg`'s default type parsing, which matches the Neon driver. `connect` and the two checks live in `scripts/connect.ts`; `scripts/db.ts` and `scripts/restore.ts` use `connect(url)` and nothing else changes in them.
- [ ] **Step 4: Run** the test file with `PGTEST_PC` set, then without it. Expected: PASS with it, the DB tests skipped without it.
- [ ] **Step 5: Commit** `Add a node-postgres adapter for scripts and the PC build`.

### Task 3: The PC build

**Files:**
- Modify: `lib/server/db.ts`, `next.config.ts`, `package.json` (script `"pc:build": "NEXT_PUBLIC_KH_OFFLINE_PC=1 next build"`), `lib/server/auth.ts` (`sessionCookie`, `clearCookie`), `lib/server/duty/tokens.ts` (`setCookie`)
- Test: `tests/offline-pure.test.ts`

**Interfaces:**
- Consumes: `offlinePc` (Task 1), `pgConnect` (Task 2).
- Produces: `sql()` returns the adapter, typed as before, when `offlinePc()`; cookies carry no `Secure` flag when `offlinePc()`.

- [ ] **Step 1: Measure the baseline.** Run `rm -rf .next .open-next && npm run cf:build && npx wrangler deploy --dry-run --outdir <scratch dir>/worker` and write down the `gzip:` figure on the `Total Upload` line (measured 2926.79 KiB on 28 Dec 2026 with tasks 1 and 2 in).
- [ ] **Step 2: Write the failing test** in `tests/offline-pure.test.ts`:

```ts
test("cookies carry Secure on the web app and not on the PC", () => {
  flag(); assert.match(sessionCookie("t"), /; Secure;/); assert.match(clearCookie(), /; Secure;/);
  flag("1"); assert.doesNotMatch(sessionCookie("t"), /Secure/); assert.doesNotMatch(clearCookie(), /Secure/);
});
```
Expected on run: FAIL on the second assertion pair.

- [ ] **Step 3: Implement.** In the three cookie builders, take the attributes from `cookieFlags()` (in `lib/offline/mode.ts`), which drops `Secure` when `offlinePc()`. In `sql()`, before the Neon line: `if (process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1") return require("./db-pg").pgConnect(url) as unknown as ReturnType<typeof neon>;`. The comparison is written out in place, not through `offlinePc()`, so the bundler sees a constant and drops the branch in the web build. In `next.config.ts`: `env: { NEXT_PUBLIC_KH_OFFLINE_PC: process.env.NEXT_PUBLIC_KH_OFFLINE_PC ?? "" }` (this inlines the value, empty or not, so the dead branch is removed) and, only when the flag is `"1"`, `output: "standalone"` and `serverExternalPackages: ["pg"]`.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Check the web app did not change.** Repeat step 1's build. Expected: gzipped size within 10 KiB of the baseline, and `grep -c "database connection error" <scratch dir>/worker/embedded-worker.js` prints 0 (that string exists only in `lib/server/db-pg.ts`; the Neon driver already carries `pg-pool` and `pg-protocol` strings, so those prove nothing). If `pg` code is in the output, replace the `require` with a `turbopack.resolveAlias` of `./db-pg` to an empty module in the web build, and repeat this step.
- [ ] **Step 6: Build and smoke the PC.** Create the local database with `createdb -h /var/run/postgresql kh_pc_smoke`. Run `npm run pc:build`; expected: it succeeds and `.next/standalone/server.js` exists. Then with `DATABASE_URL='postgresql://root@localhost/kh_pc_smoke?host=/var/run/postgresql'` exported in that shell only, run `npm run db:apply`, and start `PORT=3055 AUTH_SECRET=<40 random characters made for this run> node .next/standalone/server.js` in the background, remembering its process id. Expected: `curl -s -o /dev/null -w "%{http_code}" localhost:3055/login` prints 200; `curl -s -o /dev/null -w "%{http_code}" localhost:3055/api/public` prints 200; `curl -s -o /dev/null -w "%{http_code}" -X POST -H 'content-type: application/json' -d '{"email":"nobody@example.invalid","password":"wrong"}' localhost:3055/api/login` prints 401, and `psql -h /var/run/postgresql -d kh_pc_smoke -Atc "select count(*) from audit_log where action = 'session.failed'"` prints 1. Also sign in with a scratch admin made by `npx tsx scripts/db.ts admin <email>` on that database: the answer is 200, the `Set-Cookie` has no `Secure`, and `/api/session` with that cookie says `signedIn`. Stop the server by its process id.
- [ ] **Step 7: Commit** `Add a PC build that runs on a local PostgreSQL`. Stage 1 is done: push and report.

## Stage 2: follow the web app

### Task 4: PC tables and state

**Files:**
- Create: `db/offline.sql`, `lib/offline/types.ts`, `lib/offline/state.ts`, `scripts/offline.ts` (the `setup` command only)
- Test: `tests/offline-follow.test.ts`

**Interfaces:**
- Produces:
```ts
export type Db = { query(text: string, params?: unknown[]): PromiseLike<any[]>; transaction(queries: any[]): Promise<any[][]> };  // types.ts: both the Neon driver and PgSql fit
export const getState = (db: Db, key: string): Promise<string | null>;
export const setStateStatement = (key: string, value: string): Statement;   // an upsert as text and params, for use inside a transaction; Statement is exported by lib/server/restore-plan.ts
export const setState = (db: Db, key: string, value: string): Promise<void>;
```
`db/offline.sql` creates, with `if not exists`: `offline_state (key text primary key, value text not null, updated_at timestamptz not null default now())` and `offline_blocks (seq text primary key, first bigint not null, last bigint not null, taken_at timestamptz not null default now())`.

- [ ] **Step 1: Write the failing test** (skip unless both URLs are set; `before` calls `reset(pc, ["db/schema.sql", "db/offline.sql"])` and `reset(cloud, ["db/schema.sql"])`):

```ts
test("state is empty, then set, then replaced", async () => {
  assert.equal(await getState(pc, "followed_pos"), null);
  await setState(pc, "followed_pos", "5"); assert.equal(await getState(pc, "followed_pos"), "5");
  await setState(pc, "followed_pos", "9"); assert.equal(await getState(pc, "followed_pos"), "9");
});
test("applying the PC tables twice is harmless", async () => { await reset(pc, ["db/schema.sql", "db/offline.sql", "db/offline.sql"]); assert.equal((await pc.query("select count(*)::int as n from offline_state"))[0].n, 0); });
```
- [ ] **Step 2: Run** `npx tsx --test tests/offline-follow.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the three files. `scripts/offline.ts setup` reads `LOCAL_DATABASE_URL`, refuses it unless `isLocalUrl`, and applies `db/schema.sql` then `db/offline.sql` through `split()`.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `Add the PC's own tables and state`.

### Task 5: The full copy

**Files:**
- Create: `lib/offline/tables.ts`, `lib/offline/copy.ts`
- Test: `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: `backupTables`, `backupSelect`, `HIE_BACKUP_TABLES` (`lib/server/backup-tables.ts`), `restorePlan` and `Statement` (`lib/server/restore-plan.ts`), `TABLE` (`lib/collections.ts`, collection name to table name, for example `labOrders` to `lab_orders`), `setStateStatement`, `Db`.
- Produces:
```ts
export const WHOLE_TABLES: readonly string[];                      // duty_people, duty_devices, duty_codes, duty_screens, app_config: copied whole on every cycle; app_config only for keys like 'duty\_%' (the mail relay token and alert addresses stay in the cloud)
export const tableOfCollection = (collection: string): string | undefined;  // "app_users" is itself; a name found in TABLE maps to its table; anything else is undefined
export async function copyTables(cloud: Db): Promise<string[]>;     // backupTables(cloud.query) without the HIE tables, plus app_config when it exists
export const replaceAppConfig: (rows: unknown[]) => Statement[];     // app_config has no id column, so restorePlan cannot take it: delete the duty_ keys and insert the cloud's
export async function copyAll(cloud: Db, local: Db): Promise<{ tables: number; rows: number; pos: number }>;
```

- [ ] **Step 1: Write the failing tests:**

```ts
test("the table list leaves out SHA and adds app_config", async () => {
  const t = await copyTables(cloud);
  assert.ok(["patients", "app_users", "app_config"].every((n) => t.includes(n)));
  assert.ok(!t.some((n) => n.startsWith("hie_")));
});
test("a full copy brings rows, password hashes and a very large value, and notes the position", async () => {
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Amina", scan: "x".repeat(30000) })]);
  await cloud.query(`insert into app_users (email, name, role, password_hash) values ('a@b.c', 'A', 'admin', crypt('pw', gen_salt('bf', 4)))`);
  const pos = (await cloud.query(`select max(chain_pos)::text as p from audit_changes`))[0].p;
  await copyAll(cloud, pc);
  assert.equal((await pc.query(`select length(data->>'scan') as n from patients`))[0].n, 30000);
  assert.deepEqual(await pc.query(`select password_hash from app_users`), await cloud.query(`select password_hash from app_users`));
  assert.equal(await getState(pc, "followed_pos"), pos);
  await copyAll(cloud, pc);   // again: same result
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 1);
});
test("tableOfCollection maps names", () => {
  assert.equal(tableOfCollection("labOrders"), "lab_orders"); assert.equal(tableOfCollection("app_users"), "app_users"); assert.equal(tableOfCollection("nope"), undefined);
});
```
- [ ] **Step 2: Run** the file. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `copyAll` reads the cloud's highest `chain_pos` first, then every table with `backupSelect`, then runs `restorePlan(map, "offline copy")` plus the `followed_pos` and `copied_at` upserts in one `local.transaction`. Reading the position first means a change that lands during the copy is applied again by the next cycle, which is harmless.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `Copy the whole cloud database to the PC`.

### Task 6: The follow cycle

**Files:**
- Create: `lib/offline/follow.ts`
- Test: `tests/offline-pure.test.ts` (touched), `tests/offline-follow.test.ts` (followOnce)

**Interfaces:**
- Consumes: `tableOfCollection`, `WHOLE_TABLES` (Task 5), `getState`, `setStateStatement`, `Db` (Task 4).
- Produces:
```ts
export type ChangeLine = { collection: string; record_id: string; op: "create" | "update" | "delete"; chain_pos: number | string };
export type Touched = { fetch: Map<string, number[]>; gone: Map<string, number[]>; last: number };
export function touched(lines: ChangeLine[]): Touched;   // the last line for each record decides: delete means gone, create or update means fetch; unknown collections are ignored; last is the highest chain_pos
export type Followed = { resync: false; lines: number; tables: number; pos: number } | { resync: true; why: string };
export async function followOnce(cloud: Db, local: Db, limit?: number): Promise<Followed>;   // limit defaults to 5000 lines
```

- [ ] **Step 1: Write the failing tests.** Pure:

```ts
test("the last line for a record decides", () => {
  const t = touched([
    { collection: "patients", record_id: "1", op: "create", chain_pos: "1" }, { collection: "patients", record_id: "1", op: "delete", chain_pos: "2" },
    { collection: "patients", record_id: "2", op: "update", chain_pos: 3 }, { collection: "patients", record_id: "2", op: "update", chain_pos: 4 },
    { collection: "patients", record_id: "3", op: "delete", chain_pos: 5 }, { collection: "patients", record_id: "3", op: "create", chain_pos: 6 },
    { collection: "nope", record_id: "9", op: "create", chain_pos: 7 },
  ]);
  assert.deepEqual(t.fetch.get("patients"), [2, 3]); assert.deepEqual(t.gone.get("patients"), [1]); assert.equal(t.last, 7);
});
```
Database (each starts from `copyAll(cloud, pc)` on a clean pair):

```ts
test("creates, updates and deletes in the cloud reach the PC", async () => { /* insert two patients, copyAll, then insert a third, update the first, delete the second, followOnce; PC rows equal cloud rows */ });
test("a changed password hash reaches the PC, though the change list never holds it", async () => { /* update app_users set password_hash = crypt('new', gen_salt('bf', 4)); followOnce; PC hash equals cloud hash */ });
test("a very large record arrives whole", async () => { /* update a patient to hold a 30000 character value; followOnce; length 30000 on the PC */ });
test("a failed cycle changes nothing and the next one catches up", async () => {
  const broken = { ...pc, transaction: async () => { throw new Error("cloud went away"); } } as Db;
  /* make a cloud change; await assert.rejects(followOnce(cloud, broken)); followed_pos unchanged; then followOnce(cloud, pc) applies it */
});
test("a position the cloud does not have asks for a new full copy", async () => {
  await setState(pc, "followed_pos", String(Number(cloudMax) + 10));
  const r = await followOnce(cloud, pc); assert.equal(r.resync, true);
});
test("small tables are copied whole and a quiet cycle writes no trail on the PC", async () => { /* update app_config in the cloud; followOnce; PC has it; and count(*) of the PC's audit_changes is unchanged by the cycle */ });
```
(Write each body fully in the test file; the comments above say what each asserts.)

- [ ] **Step 2: Run** both files. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `followOnce`: read `followed_pos` (missing means "run the full copy first": throw). Read the cloud's lines `select collection, record_id, op, chain_pos from audit_changes where chain_pos > $1 order by chain_pos limit $2`. If the cloud's highest `chain_pos` is below `followed_pos`, or the first line returned is not `followed_pos + 1`, return `{ resync: true, why }` without changing anything. For each table in `touched`, read `select * from "t" where id = any($1::bigint[])` from the cloud (a fetched id the cloud no longer has counts as gone). Then one `local.transaction`: `set_config('app.bulk_load', 'on', true)`, per table `delete from "t" where id = any($1::bigint[])` for fetch and gone ids, `insert into "t" select * from jsonb_populate_recordset(null::"t", $1::jsonb)` for the fetched rows (the same form `restorePlan` uses), then for each `WHOLE_TABLES` entry that exists a `delete` and an insert of the cloud's rows, and last the `followed_pos` and `copied_at` upserts. The transaction is all or nothing. Lines are read after the previous position only, so a cycle with nothing new does no writes beyond the timestamp.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `Follow the cloud: read which records changed, then fetch them whole`.

### Task 7: The nightly check

**Files:**
- Create: `lib/offline/check.ts`
- Test: `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: `copyTables` (Task 5), `backupSelect` (`lib/server/backup-tables.ts`), `restorePlan` (`lib/server/restore-plan.ts`), `Db`.
- Produces:
```ts
export const checksumSql = (table: string): string;      // one row: n (the count) and sum (a total of hashtextextended over each row as jsonb text), leaving out the volatile columns last_login_at and session_version
export async function checkTables(cloud: Db, local: Db): Promise<string[]>;   // the tables it had to copy again
```

- [ ] **Step 1: Write the failing tests:**

```ts
test("after a full copy the check finds nothing", async () => { await copyAll(cloud, pc); assert.deepEqual(await checkTables(cloud, pc), []); });
test("a change the change list never saw is found and repaired", async () => {
  await cloud.transaction([cloud.query(`select set_config('app.bulk_load', 'on', true)`), cloud.query(`update patients set data = data || '{"name":"Changed"}'`)]);
  assert.deepEqual(await checkTables(cloud, pc), ["patients"]);
  assert.deepEqual(await pc.query(`select data from patients order by id`), await cloud.query(`select data from patients order by id`));
});
test("a sign-in time alone is not a difference", async () => {
  await cloud.query(`update app_users set last_login_at = now()`);
  assert.deepEqual(await checkTables(cloud, pc), []);
});
```
- [ ] **Step 2: Run** the file. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Both sides run each checksum inside a transaction that first sets `TimeZone` to UTC with `set_config('TimeZone', 'UTC', true)`, so timestamps print the same. A table whose pair differs is read whole from the cloud with `backupSelect` and applied with `restorePlan(new Map([[table, rows]]), "offline check")`. It does not move `followed_pos`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `Check the copy every night and repair what differs`.

### Task 8: Reserved numbers

**Files:**
- Create: `lib/offline/reserve.ts`
- Test: `tests/offline-pure.test.ts` (remaining), `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: `Db` (Task 4).
- Produces:
```ts
export type Numbered = { seq: string; table: string; size: number };
export const NUMBERED: readonly Numbered[];   // patient_mrn_seq on patients, 200; invoice_no_seq on invoices, 1000; cashup_no_seq on cashups, 100
export type Block = { seq: string; first: number; last: number };
export const remaining = (block: Block, current: number): number;   // numbers still unused: last - max(current, first - 1)
export async function takeBlock(cloud: Db, n: Numbered): Promise<Block>;
export async function reserveIfNeeded(cloud: Db, local: Db): Promise<Block[]>;   // the blocks taken by this call
```

- [ ] **Step 1: Write the failing tests.** Pure: `remaining({ seq: "s", first: 101, last: 300 }, 100) === 200`, `... 250) === 50`, `... 5) === 200`. Database:

```ts
test("a block starts at the cloud's next number and the cloud carries on after it", async () => {
  const b = await takeBlock(cloud, NUMBERED[0]);
  assert.equal(b.first, 100300); assert.equal(b.last, 100499);
  assert.equal(Number((await cloud.query(`select nextval('patient_mrn_seq') as n`))[0].n), 100500);
});
test("reserving sets the PC's sequence to the block, and gives out exactly the block", async () => {
  await reserveIfNeeded(cloud, pc);
  assert.equal(Number((await pc.query(`select nextval('invoice_no_seq') as n`))[0].n), 1271);   // first block of a fresh cloud
  await pc.query(`select setval('invoice_no_seq', 2270)`);                                     // the block's last number
  await assert.rejects(pc.query(`select nextval('invoice_no_seq')`), /maximum value/);
});
test("a block is replaced only when less than half is left", async () => {
  assert.deepEqual(await reserveIfNeeded(cloud, pc), []);                 // everything unused: nothing taken
  await pc.query(`select setval('invoice_no_seq', 1271 + 600)`);          // more than half used
  const taken = await reserveIfNeeded(cloud, pc);
  assert.deepEqual(taken.map((b) => b.seq), ["invoice_no_seq"]);
});
test("a block waits for an insert that is still open", async () => {
  /* open a second cloud connection: begin; insert into patients (data) values ('{}') and keep it open;
     start takeBlock(cloud, NUMBERED[0]); assert it has not finished after 300 ms; commit the insert; takeBlock resolves */
});
```
Each test starts from a clean pair (`reset` both, `copyAll`). The second test relies on the first block of a fresh cloud starting at the sequence's start (1271 for invoices).
- [ ] **Step 2: Run** both files. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `takeBlock` runs one cloud transaction: `lock table "<table>" in share row exclusive mode`, then `select setval($1::regclass, nextval($1::regclass) + $2::bigint - 1) as last`; `first = last - size + 1`. The lock waits for open inserts, so no web app record can land inside the block. `reserveIfNeeded` reads each local sequence (`select last_value, is_called from <seq>`), works out `current` (`last_value` if `is_called`, else `last_value - 1`), and for each `NUMBERED` entry takes a block when the PC has no `offline_blocks` row for it or `remaining(block, current) < size / 2`. It then applies the block locally in one transaction: `alter sequence <seq> start with <first> minvalue <first> maxvalue <last> restart with <first>` (the `start with` is needed: a sequence cannot have a minvalue above its start) and an upsert into `offline_blocks`. The sequence names come from the constant list, never from input.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `Reserve blocks of visible numbers for offline use`.

### Task 9: The read-only guard and banner

**Files:**
- Create: `lib/offline/guard.ts`, `components/pc-banner.tsx`
- Modify: `lib/server/http.ts` (`handle`), `components/shell.tsx`
- Test: `tests/offline-pure.test.ts`, `tests/offline-follow.test.ts`

**Interfaces:**
- Consumes: `offlinePc`, `FOLLOW_NOTE`, `ONLINE_URL`, `sql` (`lib/server/db.ts`).
- Produces:
```ts
export type PcMode = "following" | "offline";
export const ALLOWED_WHILE_FOLLOWING: readonly string[];   // "/api/login", "/api/logout", "/api/audit/access" (the log of who opened a record writes only the PC's own audit log, so it must keep working) and the prefix "/api/hie/" (SHA answers with its own note in every mode, so the guard leaves it alone)
export function writeBlocked(method: string, pathname: string, mode: PcMode, pc?: boolean): boolean;   // pc defaults to offlinePc()
export async function currentMode(): Promise<PcMode>;       // offline_state "mode" through sql(), cached 5 seconds, "following" when unset or unreadable
export async function guardWrite(req: Request, mode?: () => Promise<PcMode>): Promise<Response | null>;   // a 409 with FOLLOW_NOTE, or null
export function PcBanner(): JSX.Element | null;             // the follow note and a link to ONLINE_URL on the PC, nothing otherwise
```

- [ ] **Step 1: Write the failing tests.** Pure:

```ts
test("writes are refused while following, except sign in and out", () => {
  for (const m of ["POST", "PATCH", "PUT", "DELETE"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), true);
  for (const m of ["GET", "HEAD"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/login", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/logout", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/hie/eligibility", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/records/patients", "offline", true), false);
  assert.equal(writeBlocked("POST", "/api/records/patients", "following", false), false);
});
test("a refused write answers 409 with the note, and the web app is never refused", async () => {
  const post = () => new Request("https://h.example/api/records/patients", { method: "POST" });
  flag("1");
  const res = await guardWrite(post(), async () => "following");
  assert.equal(res?.status, 409); assert.deepEqual(await res?.json(), { error: FOLLOW_NOTE });
  flag(); assert.equal(await guardWrite(post(), async () => "following"), null);
});
test("the banner shows on the PC only", () => {
  flag(); assert.equal(renderToStaticMarkup(createElement(PcBanner)), "");
  flag("1"); assert.match(renderToStaticMarkup(createElement(PcBanner)), /The internet is working\. Use the online hospital system/);
});
```
Database, with `NEXT_PUBLIC_KH_OFFLINE_PC=1` and `DATABASE_URL` set to the PC test database:

```ts
test("handle refuses a write on the PC and does not run it", async () => {
  let ran = false;
  const route = handle(async () => { ran = true; return ok({}); });
  const res = await route(new Request("https://h.example/api/records/patients", { method: "POST" }), {});
  assert.equal(res.status, 409); assert.equal(ran, false);
  const login = await handle(async () => ok({ in: true }))(new Request("https://h.example/api/login", { method: "POST" }), {});
  assert.equal(login.status, 200);
});
```
- [ ] **Step 2: Run** both files. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `guardWrite` returns `null` at once when `offlinePc()` is false, so the web app does no extra work. `currentMode` loads `sql` with a dynamic `import("../server/db")` so `http.ts` and `db.ts` never import each other. `handle` calls `const refused = await guardWrite(req); if (refused) return refused;` before `fn`. `PcBanner` is a plain component with no hooks; `shell.tsx` renders it at the top of the main area.
- [ ] **Step 4: Run** both files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Keep the PC read-only while it follows`.

### Task 10: The follower, the schedule, the role statements and the notes

**Files:**
- Create: `lib/offline/schedule.ts`, `docs/offline/pc-role.sql`
- Modify: `scripts/offline.ts` (add `copy`, `follow`, `check`), `README.md`
- Test: `tests/offline-pure.test.ts`

**Interfaces:**
- Consumes: `copyAll`, `followOnce`, `checkTables`, `reserveIfNeeded`, `connect`, `isLocalUrl`.
- Produces:
```ts
export function nextDelayMs(now: Date): number;                            // 15 minutes from 06:00 up to 22:00 Nairobi time (UTC+3), otherwise 2 hours
export function checkDue(now: Date, lastCheck: Date | null): boolean;      // from 02:00 to 05:00 Nairobi time, once per Nairobi date
```

- [ ] **Step 1: Write the failing tests:**

```ts
const at = (iso: string) => new Date(iso);
test("the delay is 15 minutes by day and 2 hours by night, in Nairobi time", () => {
  assert.equal(nextDelayMs(at("2026-12-28T03:00:00Z")), 15 * 60_000);   // 06:00 in Nairobi
  assert.equal(nextDelayMs(at("2026-12-28T18:59:00Z")), 15 * 60_000);   // 21:59
  assert.equal(nextDelayMs(at("2026-12-28T19:00:00Z")), 2 * 3_600_000); // 22:00
  assert.equal(nextDelayMs(at("2026-12-28T02:59:00Z")), 2 * 3_600_000); // 05:59
});
test("the check is due once a night between 02:00 and 05:00", () => {
  assert.equal(checkDue(at("2026-12-27T23:30:00Z"), null), true);                            // 02:30
  assert.equal(checkDue(at("2026-12-27T23:30:00Z"), at("2026-12-27T23:00:00Z")), false);     // already done tonight
  assert.equal(checkDue(at("2026-12-28T23:30:00Z"), at("2026-12-27T23:30:00Z")), true);      // a new night
  assert.equal(checkDue(at("2026-12-28T10:00:00Z"), null), false);                           // 13:00
});
```
- [ ] **Step 2: Run** `npx tsx --test tests/offline-pure.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `schedule.ts`. In `scripts/offline.ts`, `copy` runs `copyAll` then `reserveIfNeeded`. `follow` loops (or runs one cycle and exits with `--once`): `followOnce` (a `resync` result runs `copyAll`), then `reserveIfNeeded`, then `checkTables` when `checkDue`; it logs one line per cycle (counts and position only, never an address) and logs an error, then waits as usual, when the cloud cannot be reached; it stops cleanly on SIGINT. `check` runs one `checkTables`. All commands read `CLOUD_DATABASE_URL` and `LOCAL_DATABASE_URL`, refuse to run when the two are equal, and refuse a `LOCAL_DATABASE_URL` that fails `isLocalUrl`. Write `docs/offline/pc-role.sql` as statements only, with a first comment saying they are run once by the database owner after the user has read them: create the role `kh_pc` with a placeholder password, `grant connect`, `grant usage on schema public`, `grant select on all tables in schema public`, `grant maintain on patients, invoices, cashups` (the right to lock them, with no right to change their rows; needs PostgreSQL 17 or later, and the cloud runs 18.7) and `grant usage, update on patient_mrn_seq, invoice_no_seq, cashup_no_seq`. Add a short README section "Offline hospital PC" saying what stages 1 and 2 do, the build flag, the four commands and what is not done yet (offline mode, sending work back, installer).
- [ ] **Step 4: Run, whole branch.** `npm test` (with `PGTEST_CLOUD` and `PGTEST_PC` set), `npm run typecheck`, then the Task 3 step 5 measurement once more. Expected: all tests pass, no type errors, web app size within 10 KiB of the baseline and no `pg` code in it. Run `copy` and then `follow --once` by hand against the two test databases and read the output.
- [ ] **Step 5: Commit** `Run the follower on a schedule, with notes for the cloud role`. Stage 2 is done: push, update the draft pull request, and report tokens and time.

---

## Self-review

- **Spec coverage, stages 1 and 2:** run on a plain PC with a local PostgreSQL and the switch (Tasks 2 and 3); the note that replaces SHA (Task 1); following with the change list, whole small tables and the nightly check (Tasks 5 to 7); reserved numbers (Task 8); read-only while the cloud can be reached, with the banner (Task 9); night spacing of copies (Task 10); a cloud login for the PC, statements only (Task 10). Left to plans 2 and 3 by design: offline mode and its switch, the hourly file, sending work back, plain ids from 1,000,000,000, the installer, the setup page and the end-to-end test.
- **Changes from the spec, with reasons:** the change list says which records changed and the PC fetches them whole, because the change list keeps only changed fields, trims values over 20,000 characters and never holds password hashes; plain ids use a range of their own and only the three visible numbers use blocks, so the web app's ids never jump.
- **Types:** `Db`, `PgSql`, `LazyQuery`, `Block`, `Numbered`, `Touched`, `Followed`, `PcMode` are each defined once and used with the same names in later tasks.
