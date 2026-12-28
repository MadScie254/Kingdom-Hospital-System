import { readFileSync } from "node:fs";
import pg from "pg";
import type { PgSql } from "../../lib/server/db-pg";
import { isLocalUrl } from "../../scripts/connect";
import { split } from "../../scripts/split-sql";

/** Tests that need PostgreSQL run only when these name two disposable local databases. */
const local = (url?: string) => {
  if (url && !isLocalUrl(url)) throw new Error("PGTEST_CLOUD and PGTEST_PC must point at a local database.");
  return url;
};
export const CLOUD = local(process.env.PGTEST_CLOUD);
export const PC = local(process.env.PGTEST_PC);

/**
 * Test files run side by side, and each one that resets a database needs it to itself. This takes a lock on the
 * database and keeps it until the returned function is called. A file that uses both databases locks CLOUD first.
 */
export async function holdDb(url: string): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("select pg_advisory_lock(hashtext('kh_offline_tests'))");
  return () => client.end();
}

/** Empties the public schema of a disposable database, then applies the SQL files in order. */
export async function reset(db: PgSql, files: string[]): Promise<void> {
  await db.query("drop schema public cascade");
  await db.query("create schema public");
  await db.query("create extension if not exists pgcrypto");
  for (const file of files) for (const statement of split(readFileSync(file, "utf8"))) await db.query(statement);
}
