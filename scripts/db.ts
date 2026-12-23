/* Database tasks for Neon. Usage: DATABASE_URL=... npx tsx scripts/db.ts <apply|seed|admin|clear> */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { COLLECTIONS } from "../lib/collections";
import { buildSeed } from "../lib/seed";
import type { Statement } from "../lib/server/restore-plan";
import { clearPlan, seedPlan } from "./db-plan";
import { split } from "./split-sql";

const url = process.env.DATABASE_URL;
if (!url) { console.error("Set DATABASE_URL first."); process.exit(1); }
const sql = neon(url);
const [cmd = "", ...flags] = process.argv.slice(2);

async function apply() {
  const statements = split(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  for (const s of statements) await sql.query(s);
  console.log(`Applied ${statements.length} schema statements.`);
}

const run = (plan: Statement[]) => sql.transaction(plan.map((q) => sql.query(q.text, q.params as any[])));

async function seed() {
  const [{ n }] = await sql.query(`select count(*)::int as n from settings`);
  if (n > 0 && !flags.includes("--force")) { console.log("The database already has data. Add --force to wipe it and load the sample data again."); return; }
  if (n > 0) await run(clearPlan());
  const data = buildSeed();
  await run(seedPlan(data));
  console.log("Loaded sample data: " + COLLECTIONS.map((c) => `${c} ${data[c].length}`).join(", "));
}

async function admin() {
  const email = flags.find((f) => !f.startsWith("--")) || "kingdomfaithbasedhospital@gmail.com";
  const name = (flags.find((f) => f.startsWith("--name=")) || "--name=Hospital Administrator").slice(7);
  const password = randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 14);
  const [, rows] = await sql.transaction([
    // the audit trail names who did it
    sql.query(`select set_config('app.actor', 'database script', true)`),
    flags.includes("--reset")
      ? sql.query(`update app_users set password_hash = crypt($2, gen_salt('bf', 10)), active = true, status = 'active', must_change = true where lower(email) = lower($1) returning id`, [email, password])
      : sql.query(`insert into app_users (email, name, role, password_hash, must_change) values ($1, $3, 'admin', crypt($2, gen_salt('bf', 10)), true) on conflict (lower(email)) do nothing returning id`, [email, password, name]),
  ]);
  console.log(rows.length ? `Administrator ${email} temporary password: ${password}` : `${email} already exists. Add --reset to set a new temporary password.`);
}

async function clear() {
  if (!flags.includes("--yes")) { console.log("This deletes every patient, visit, invoice and other record, and keeps staff logins. Run again with --yes to confirm."); return; }
  await run(clearPlan());
  console.log("Cleared all records. Staff logins and the audit trail were kept. Re-enter your hospital settings and catalogues.");
}

const tasks: Record<string, () => Promise<void>> = { apply, seed, admin, clear };
if (!tasks[cmd]) { console.error("Use one of: apply, seed, admin, clear"); process.exit(1); }
tasks[cmd]().catch((e) => { console.error(e?.message || e); process.exit(1); });
