/** The offline hospital PC's commands. Usage: npx tsx scripts/offline.ts setup */
import { readFileSync } from "node:fs";
import { connect, isLocalUrl } from "./connect";
import { split } from "./split-sql";

/** The PC's own database. Anything that is not on this computer is refused before a connection is made. */
function localUrl(): string {
  const url = process.env.LOCAL_DATABASE_URL;
  if (!url) { console.error("Set LOCAL_DATABASE_URL first."); process.exit(1); }
  if (!isLocalUrl(url)) { console.error("LOCAL_DATABASE_URL must point at a database on this computer."); process.exit(1); }
  return url;
}

async function setup() {
  const db = connect(localUrl());
  try {
    let n = 0;
    for (const file of ["db/schema.sql", "db/offline.sql"]) {
      for (const statement of split(readFileSync(file, "utf8"))) { await db.query(statement); n++; }
    }
    console.log(`Applied ${n} statements to the PC database.`);
  } finally {
    await db.end();
  }
}

const tasks: Record<string, () => Promise<void>> = { setup };
const [cmd = ""] = process.argv.slice(2);
if (!tasks[cmd]) { console.error("Use one of: " + Object.keys(tasks).join(", ")); process.exit(1); }
tasks[cmd]().catch((e) => { console.error(e?.message || e); process.exit(1); });
