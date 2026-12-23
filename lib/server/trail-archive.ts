/**
 * The audit trail only grows, so the nightly backup does not copy it whole: each line is copied once, soon after it is
 * written, into pieces that are kept for good. A database that starts a trail of its own gets a folder of its own, so it
 * can never write over another's copy. Used by the backup (lib/server/backup.ts) and by scripts/restore.ts.
 */
export const TRAIL_TABLES = ["audit_log", "audit_changes"] as const;
export type TrailTable = (typeof TRAIL_TABLES)[number];
/** Lines in one piece. A change can hold two copies of a large record, so its pieces are shorter. */
export const trailPage = (table: TrailTable) => (table === "audit_changes" ? 500 : 2000);

type Row = Record<string, any>;
type Query = (text: string, params?: unknown[]) => Promise<Row[]>;
type Store = { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<unknown> };

export const FIRST_LINE = `select hash from audit_log where chain_pos is not null order by chain_pos limit 1`;
export const HEAD_LINE = (table: TrailTable) => `select chain_pos, hash from ${table} where chain_pos is not null order by chain_pos desc limit 1`;
/** The folder of one trail: named after its first line, which no other trail shares. */
export const chainOf = (hash: unknown) => String(hash).slice(0, 16);

/** Copies the lines written since the last copy. It remembers how far it got after every piece. */
export async function archiveTrail(query: Query, store: Store, page: (table: TrailTable) => number = trailPage) {
  let lines = 0, bytes = 0;
  const [first] = await query(FIRST_LINE);
  if (!first) return { lines, bytes };
  const folder = `trail/${chainOf(first.hash)}`;
  for (const table of TRAIL_TABLES) {
    const limit = page(table);
    let after = Number(await store.get(`${folder}/${table}.last`)) || 0;
    for (;;) {
      const rows = await query(`select * from ${table} where chain_pos > $1 order by chain_pos limit ${limit}`, [after]);
      if (!rows.length) break;
      const body = JSON.stringify(rows);
      await store.put(`${folder}/${table}/${String(rows[0].chain_pos).padStart(12, "0")}.json`, body);
      after = Number(rows[rows.length - 1].chain_pos);
      await store.put(`${folder}/${table}.last`, String(after));
      lines += rows.length;
      bytes += body.length;
      if (rows.length < limit) break;
    }
  }
  return { lines, bytes };
}

/**
 * The copied lines a restore should add: all of them to an empty trail; those that follow, to a trail that is the start
 * of the copied one; none (null) to any other trail, which is left exactly as it is.
 */
export function linesToLoad(copied: Row[], head: Row | undefined): Row[] | null {
  const at = (r: Row) => Number(r.chain_pos ?? r.id);
  const lines = [...new Map(copied.map((r) => [at(r), r])).values()].sort((a, b) => at(a) - at(b));
  if (!head) return lines;
  const i = lines.findIndex((r) => at(r) === Number(head.chain_pos) && r.hash === head.hash);
  return i < 0 ? null : lines.slice(i + 1);
}
