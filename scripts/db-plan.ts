/** What scripts/db.ts runs to clear and to fill the database, apart from it so that it can be tested against a real one. */
import { COLLECTIONS, TABLE } from "../lib/collections";
import type { Statement } from "../lib/server/restore-plan";

const q = (text: string, params: unknown[] = []): Statement => ({ text, params });
const note = (action: string, detail: string) => q(`insert into audit_log (actor, action, collection, detail) values ('database script', $1, 'session', $2)`, [action, detail]);
const trailLock = () => q(`select pg_advisory_xact_lock(hashtext('kh_audit'))`);

/** Deletes every record and keeps staff logins. The audit trail stays, and gets a line saying so. Run as one transaction. */
export function clearPlan(): Statement[] {
  return [
    trailLock(),
    // cascade also empties what points at these records, such as the consents held for SHA claims
    q(`truncate ${COLLECTIONS.map((c) => `"${TABLE[c]}"`).join(", ")}, login_attempts restart identity cascade`),
    q(`alter sequence patient_mrn_seq restart with 100300`),
    q(`alter sequence invoice_no_seq restart with 1271`),
    q(`alter sequence sha_claim_seq restart with 314`),
    note("data.clear", "all records deleted, staff logins kept"),
  ];
}

/** Loads sample records into an empty database, with one line in the trail for all of them. Run as one transaction. */
export function seedPlan(data: Record<string, unknown[]>): Statement[] {
  return [
    q(`select set_config('app.bulk_load', 'on', true)`),
    trailLock(),
    ...COLLECTIONS.map((c) => q(
      `insert into "${TABLE[c]}" (id, data, created_at) select (r->>'id')::int, r - 'id', now() - make_interval(secs => ord::int) from jsonb_array_elements($1::jsonb) with ordinality as t(r, ord)`,
      [JSON.stringify(data[c] ?? [])],
    )),
    ...COLLECTIONS.map((c) => q(`select setval(pg_get_serial_sequence('"${TABLE[c]}"', 'id'), greatest((select coalesce(max(id), 0) from "${TABLE[c]}"), 1))`)),
    note("data.seed", "sample data loaded"),
  ];
}
