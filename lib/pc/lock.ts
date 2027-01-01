import pg from "pg";

/** The key of the engine's advisory lock on the PC's own database. The database tests use another one (hashtext('kh_offline_tests')). */
export const ENGINE_LOCK_KEY = 746801;

/**
 * Takes the engine lock on the PC's database and keeps it for as long as the connection lives. Only one engine may run on a PC, even
 * when a second one is started by hand or an old process is left over. Returns null when another engine holds it. `onLost` runs once
 * when the connection breaks or the database goes away (never after a release on purpose): the engine must stop then, because it no
 * longer holds the lock. The connection is its own `pg.Client`, never taken from a pool, so nothing else can return it or reuse it.
 */
export async function acquireEngineLock(localUrl: string, onLost: () => void): Promise<{ release(): Promise<void> } | null> {
  const client = new pg.Client({ connectionString: localUrl });
  await client.connect();
  let done = false;
  const gone = () => {
    if (done) return;
    done = true;
    onLost();
  };
  client.on("error", gone);
  client.on("end", gone);
  try {
    const { rows } = await client.query<{ got: boolean }>("select pg_try_advisory_lock($1::bigint) as got", [ENGINE_LOCK_KEY]);
    if (!rows[0]?.got) {
      done = true;
      await client.end();
      return null;
    }
  } catch (e) {
    done = true;
    await client.end().catch(() => {});
    throw e;
  }
  return {
    release: async () => {
      done = true;
      await client.end().catch(() => {});
    },
  };
}
