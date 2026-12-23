/* Restore the database from a nightly backup kept in Cloudflare KV.
   Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, KV_NAMESPACE_ID and DATABASE_URL. Apply the schema first.
   Usage: npx tsx scripts/restore.ts 2026-11-15         shows what the backup holds
          npx tsx scripts/restore.ts 2026-11-15 --yes   replaces the records with it
   The audit trail is never emptied: lines the database is missing are added back, lines it has are left alone. */
import { neon } from "@neondatabase/serverless";
import { restorePlan, trailPlan, type Statement } from "../lib/server/restore-plan";
import { FIRST_LINE, HEAD_LINE, TRAIL_TABLES, chainOf, linesToLoad, type TrailTable } from "../lib/server/trail-archive";

const [day, flag] = process.argv.slice(2);
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, KV_NAMESPACE_ID: ns, DATABASE_URL: url } = process.env;
if (!day || !token || !account || !ns || !url) { console.error("Give a date like 2026-11-15 and set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, KV_NAMESPACE_ID and DATABASE_URL."); process.exit(1); }
const base = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${ns}`;
const headers = { authorization: `Bearer ${token}` };

async function listKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "";
  do {
    const r = await (await fetch(`${base}/keys?prefix=${encodeURIComponent(prefix)}&limit=1000${cursor ? `&cursor=${cursor}` : ""}`, { headers })).json();
    if (!r.success) throw new Error(JSON.stringify(r.errors));
    keys.push(...r.result.map((k: { name: string }) => k.name));
    cursor = r.result_info?.cursor || "";
  } while (cursor);
  return keys;
}

async function read(key: string): Promise<any[]> {
  const res = await fetch(`${base}/values/${encodeURIComponent(key)}`, { headers });
  if (!res.ok) throw new Error(`Could not read ${key}: ${res.status}`);
  return res.json();
}

async function main() {
  const keys = (await listKeys(`backup/${day}/`)).filter((k) => !k.endsWith("manifest.json"));
  if (!keys.length) { console.error(`No backup found for ${day}.`); process.exit(1); }
  const tables = new Map<string, any[]>();
  for (const key of keys) {
    const table = key.split("/")[2].split(".")[0];
    const rows = await read(key);
    tables.set(table, [...(tables.get(table) || []), ...rows]);
  }
  const records = [...tables].filter(([t]) => !(TRAIL_TABLES as readonly string[]).includes(t));
  console.log(`Backup ${day}: ` + records.map(([t, r]) => `${t} ${r.length}`).join(", "));

  // The audit trail has its own copy, under trail/<first line of that trail>/. Use the database's own; for an empty one, the longest.
  const sql = neon(url!);
  const [first] = await sql.query(FIRST_LINE);
  const trailKeys = (await listKeys("trail/")).filter((k) => k.endsWith(".json"));
  const lastPiece = (chain: string) => trailKeys.filter((k) => k.startsWith(`trail/${chain}/audit_log/`)).sort().at(-1)?.split("/")[3] ?? "";
  const chains = [...new Set(trailKeys.map((k) => k.split("/")[1]))].sort((a, b) => lastPiece(b).localeCompare(lastPiece(a)));
  const chain = first ? chainOf(first.hash) : chains[0];

  const missing = new Map<TrailTable, any[]>();
  let kept = false;
  for (const table of TRAIL_TABLES) {
    const pieces = trailKeys.filter((k) => k.startsWith(`trail/${chain}/${table}/`));
    // a backup made before the trail had its own copy holds the lines itself
    const copied = pieces.length ? (await Promise.all(pieces.map(read))).flat() : tables.get(table) || [];
    const [head] = await sql.query(HEAD_LINE(table));
    const lines = linesToLoad(copied, head);
    if (lines === null) kept = true;
    else if (lines.length) missing.set(table, lines);
  }
  if (kept) missing.clear();
  const plural = [...missing].map(([t, l]) => `${l.length} lines of ${t}`).join(" and ");
  const trailNote = kept ? "kept the audit trail that was already here" : plural ? `added back ${plural}` : "the audit trail was already complete";
  console.log(`Audit trail: ${trailNote}.`);
  if (chains.length > 1) console.log(`There are copies of ${chains.length} different trails (${chains.join(", ")}). This run uses ${chain}.`);
  if (flag !== "--yes") { console.log("Nothing changed. Add --yes to replace the records with this backup."); process.exit(0); }

  const run = (plan: Statement[]) => sql.transaction(plan.map((q) => sql.query(q.text, q.params as any[])));
  // the trail first, so that the line about this restore follows the lines put back
  for (const [table, lines] of missing) for (const piece of trailPlan(table, lines)) await run(piece);
  await run(restorePlan(tables, `backup of ${day}, ${trailNote}`));
  console.log("Restored.");
}

main().catch((e) => { console.error(e?.message || e); process.exit(1); });
