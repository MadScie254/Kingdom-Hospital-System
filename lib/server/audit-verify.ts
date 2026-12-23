/**
 * Checks the seal on the audit trail. `bad` is the first line, counted along the chain, that does not match what it was
 * sealed with or does not follow the line before it: null when the chain is whole. The oldest line present is taken as
 * the start, because a trail restored from a backup does not go back to line 1.
 */
export const verifySql = (table: "audit_log" | "audit_changes") =>
  `with x as (select coalesce(chain_pos, 0) as pos, prev_hash, hash, ${table}_hash(t) as calc, lag(hash) over w as last_hash, lag(chain_pos) over w as last_pos from ${table} t window w as (order by chain_pos)) ` +
  `select count(*)::int as checked, min(pos) filter (where hash is distinct from calc or (last_pos is not null and (prev_hash is distinct from last_hash or pos <> last_pos + 1))) as bad from x`;
