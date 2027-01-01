import pg from "pg";

export type ProvisionOptions = {
  /** The database superuser's address, to the maintenance database (`postgres`). */
  adminUrl: string;
  appRole: string;
  appPassword: string;
  dbName: string;
};

/**
 * Makes the login role the app and the engine use (not a superuser, no other rights) and the database it owns, and sets the role's
 * password to the one in the settings file. Safe to run again: what exists is kept, and the password is set again.
 * The database is made like the cloud's: UTF8, collation C. It uses a client of its own because the app, in the same process, shares one
 * pool per address.
 */
export async function provisionDatabase(o: ProvisionOptions): Promise<void> {
  const client = new pg.Client({ connectionString: o.adminUrl });
  await client.connect();
  try {
    const role = client.escapeIdentifier(o.appRole);
    const password = client.escapeLiteral(o.appPassword);
    const rights = "login nosuperuser nocreatedb nocreaterole noreplication nobypassrls";
    const hasRole = (await client.query("select 1 from pg_roles where rolname = $1", [o.appRole])).rowCount;
    await client.query(`${hasRole ? "alter" : "create"} role ${role} with ${rights} password ${password}`);

    const db = await client.query("select pg_get_userbyid(datdba) as owner from pg_database where datname = $1", [o.dbName]);
    if (!db.rowCount) {
      await client.query(`create database ${client.escapeIdentifier(o.dbName)} owner ${role} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
    } else if (db.rows[0].owner !== o.appRole) {
      await client.query(`alter database ${client.escapeIdentifier(o.dbName)} owner to ${role}`);
    }
  } finally {
    await client.end();
  }
}

/**
 * Waits until the database answers, for at most `ms`. The message names the limit and the last reason, never the address (it holds a password).
 * The database service reports "running" a moment before it takes connections, so the install waits here.
 */
export async function waitForDatabase(url: string, ms = 60_000, pollMs = 1000): Promise<void> {
  const until = Date.now() + ms;
  let last = "no answer";
  for (;;) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 });
    // A refused connection is an 'error' event as well; without a listener it would end the process.
    client.on("error", () => {});
    try {
      await client.connect();
      await client.query("select 1");
      return;
    } catch (e) {
      last = (e as { code?: string; message?: string }).code || (e as Error).message || last;
    } finally {
      await client.end().catch(() => {});
    }
    if (Date.now() >= until) {
      const seconds = Math.round(ms / 1000);
      throw new Error(`The database did not answer within ${seconds} ${seconds === 1 ? "second" : "seconds"} (${last}).`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
