import type { Pool } from "pg";

// pg is loaded with require, not a static import. A static import of an external package makes Turbopack compile this
// module as async, and sql() has to get it back at once.
const { Pool: PgPool } = require("pg") as typeof import("pg");

/** A query that runs only when it is awaited, like the Neon driver's, so `transaction([...])` can run it inside one transaction. */
export type LazyQuery = PromiseLike<any[]> & { text: string; params: unknown[] };

/** The part of the Neon driver the app uses (`query` and `transaction`), on top of node-postgres. */
export type PgSql = {
  query(text: string, params?: unknown[]): LazyQuery;
  transaction(queries: LazyQuery[]): Promise<any[][]>;
  end(): Promise<void>;
};

const pools = new Map<string, Pool>();
function poolFor(url: string): Pool {
  let pool = pools.get(url);
  if (!pool) {
    pool = new PgPool({ connectionString: url, max: 5 });
    // An idle connection that drops must not crash the process; the next query opens a new one.
    pool.on("error", (e) => console.error("database connection error", e.message));
    pools.set(url, pool);
  }
  return pool;
}

export function pgConnect(url: string): PgSql {
  const pool = poolFor(url);
  const query = (text: string, params: unknown[] = []): LazyQuery => ({
    text,
    params,
    then: (onFulfilled, onRejected) => pool.query(text, params as any[]).then((r) => r.rows as any[]).then(onFulfilled, onRejected),
  });
  return {
    query,
    async transaction(queries) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const results: any[][] = [];
        for (const q of queries) results.push((await client.query(q.text, q.params as any[])).rows);
        await client.query("commit");
        return results;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async end() {
      pools.delete(url);
      await pool.end();
    },
  };
}
