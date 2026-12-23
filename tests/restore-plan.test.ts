import assert from "node:assert/strict";
import { test } from "node:test";
import { restorePlan, trailPlan } from "../lib/server/restore-plan";

const backup = () => new Map<string, unknown[]>([
  ["hie_consents", [{ id: 1 }]], ["sha_claims", [{ id: 1 }]], ["patients", [{ id: 1 }]], ["app_users", [{ id: 1 }]],
  ["audit_log", [{ id: 1 }]], ["audit_changes", [{ id: 1 }]],
]);
const inserts = (texts: string[]) => texts.filter((t) => t.startsWith("insert into")).map((t) => t.split(" ")[2]);

test("a restore replaces the records and never empties or overwrites the audit trail", () => {
  const texts = restorePlan(backup(), "backup of 2026-12-20").map((s) => s.text);
  const truncates = texts.filter((t) => t.startsWith("truncate"));
  assert.equal(truncates.length, 1);
  assert.match(truncates[0], /"patients"/);
  assert.doesNotMatch(truncates[0], /audit_/);
  // claims go in before their consents, and the only line added to the trail is the restore's own
  assert.deepEqual(inserts(texts), ['"sha_claims"', '"patients"', '"app_users"', '"hie_consents"', "audit_log"]);
});

test("it is a bulk load that takes the trail's lock before any table, and writes its own line last", () => {
  const plan = restorePlan(backup(), "backup of 2026-12-20");
  assert.match(plan[0].text, /set_config\('app\.bulk_load', 'on', true\)/);
  assert.match(plan[1].text, /pg_advisory_xact_lock\(hashtext\('kh_audit'\)\)/);
  const last = plan[plan.length - 1];
  assert.match(last.text, /insert into audit_log .*'data\.restore'/);
  assert.deepEqual(last.params, ["restore script", "backup of 2026-12-20"]);
});

test("missing trail lines go back in pieces, each a bulk load in the order the lines were written", () => {
  const missing = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, chain_pos: i + 1 }));
  const pieces = trailPlan("audit_log", missing, 2);
  assert.equal(pieces.length, 3);
  for (const [load, insert, sequence] of pieces) {
    assert.match(load.text, /bulk_load/);
    assert.match(insert.text, /^insert into "audit_log" select \* from jsonb_populate_recordset\(null::"audit_log", \$1::jsonb\) order by chain_pos, id$/);
    assert.match(sequence.text, /setval/);
  }
  assert.deepEqual(JSON.parse(pieces[2][1].params[0] as string), [missing[4]]);
  assert.deepEqual(trailPlan("audit_changes", [], 2), []);
});
