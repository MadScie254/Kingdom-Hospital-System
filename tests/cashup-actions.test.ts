import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS } from "../lib/server/actions";
import { HttpError } from "../lib/server/http";

type Q = { text: string; params: unknown[] };
/**
 * A stand-in for the database. query() records what was asked and answers a read with `read`; transaction() records the
 * statements it was given and answers with `tx`. Nothing here checks the SQL itself: that is done on a real PostgreSQL.
 * What these tests pin down is what the action asks for, what it refuses before it asks, and what it does with the answer.
 */
function fake(o: { read?: any[]; tx?: any[][] } = {}) {
  const reads: Q[] = [];
  const sent: Q[][] = [];
  const s = {
    // like the real driver, a query is a promise of its rows that also carries its text, so a transaction can be handed a list of them
    query: (text: string, params: unknown[] = []) => {
      const q: Q = { text, params };
      reads.push(q);
      return Object.assign(Promise.resolve(o.read ?? []), { __q: q });
    },
    transaction: async (list: Array<{ __q: Q }>) => { sent.push(list.map((x) => x.__q)); return o.tx ?? []; },
  };
  return { s: s as any, reads, sent };
}
const jane = { uid: 7, email: "jane@kingdom.test", name: "Jane Wanjiru", role: "reception", exp: 0, sv: 0 } as any;
const peter = { uid: 8, email: "peter@kingdom.test", name: "Peter Otieno", role: "accounts", exp: 0, sv: 0 } as any;
const GUARD = [{ ok: 1 }];
const refused = (status: number, message?: RegExp) => (e: unknown) => {
  assert.ok(e instanceof HttpError, String(e));
  assert.equal(e.status, status, e.message);
  if (message) assert.match(e.message, message);
  return true;
};
const close = ACTIONS["cashup.close"], approve = ACTIONS["cashup.approve"];

const closedRow = { id: 4, data: { no: "CU0004", cashierId: 7, cashier: "Jane Wanjiru", status: "Closed", expectedCash: 1000, countedCash: 1000, variance: 0 } };
const answer = (r: Record<string, unknown>) => [GUARD, [r]];

test("a count that is not an amount is refused before the database is asked anything", async () => {
  for (const countedCash of ["", "abc", "-5", "12.345", undefined, null]) {
    const { s, reads, sent } = fake();
    await assert.rejects(close(s, jane, { countedCash }), refused(400, /cash you counted/));
    assert.equal(reads.length + sent.length, 0, String(countedCash));
  }
});

test("closing sends the cashier, the count and the trimmed note, guarded and in one statement", async () => {
  const { s, sent } = fake({ tx: answer({ cashup: closedRow, payments: [], open_count: 2, expected_cash: 1000 }) });
  await close(s, jane, { countedCash: "1,000.00", note: "  all there  " });
  assert.equal(sent.length, 1);
  const [guard, stmt] = sent[0];
  assert.equal(sent[0].length, 2);
  assert.match(guard.text, /app_users/);
  assert.deepEqual(stmt.params, [7, "Jane Wanjiru", 1000, "all there", "jane@kingdom.test"]);
  assert.match(stmt.text, /for update/i, "the payments being closed are locked, so two closes cannot take the same ones");
  assert.match(stmt.text, /'cashupId'/, "each payment is marked with the cash-up in the same statement");
  assert.match(stmt.text, /insert into audit_log/, "the audit entry is written only if the cash-up is");
});

test("a very long note is cut to 300 characters", async () => {
  const { s, sent } = fake({ tx: answer({ cashup: closedRow, payments: [], open_count: 1, expected_cash: 0 }) });
  await close(s, jane, { countedCash: 0, note: "x".repeat(900) });
  assert.equal((sent[0][1].params[3] as string).length, 300);
});

test("a closed cash-up comes back with the payments it closed", async () => {
  const pay = { id: 11, data: { invoiceNo: "INV0001", amount: 1000, method: "Cash", receivedById: 7, cashupId: 4 } };
  const { s } = fake({ tx: answer({ cashup: closedRow, payments: [pay], open_count: 1, expected_cash: 1000 }) });
  const out = await close(s, jane, { countedCash: 1000 });
  assert.deepEqual(out, {
    changes: { cashups: [{ ...closedRow.data, id: 4 }], payments: [{ ...pay.data, id: 11 }] },
    result: { no: "CU0004" },
  });
});

test("with nothing taken since the last cash-up there is nothing to close", async () => {
  const { s } = fake({ tx: answer({ cashup: null, payments: [], open_count: 0, expected_cash: 0 }) });
  await assert.rejects(close(s, jane, { countedCash: 0 }), refused(409, /Nothing to cash up/));
});

test("a drawer that does not balance is refused until a note says why, and the message gives both figures", async () => {
  const { s } = fake({ tx: answer({ cashup: null, payments: [], open_count: 3, expected_cash: 1000 }) });
  await assert.rejects(close(s, jane, { countedCash: 950 }), refused(400, /Short by KES 50\.00.*KES 1,000\.00.*KES 950\.00.*note/));
  const over = fake({ tx: answer({ cashup: null, payments: [], open_count: 3, expected_cash: "1000.00" }) });
  await assert.rejects(close(over.s, jane, { countedCash: 1000.5 }), refused(400, /Over by KES 0\.50/));
});

test("approving needs a real cash-up number", async () => {
  for (const id of [undefined, 0, -1, "abc", 1.5]) {
    const { s, reads, sent } = fake();
    await assert.rejects(approve(s, peter, { id }), refused(400), String(id));
    assert.equal(reads.length + sent.length, 0);
  }
});

test("a cash-up that does not exist, is your own, or is already approved is refused before anything is written", async () => {
  const none = fake({ read: [] });
  await assert.rejects(approve(none.s, peter, { id: 4 }), refused(404));
  assert.equal(none.sent.length, 0);

  const own = fake({ read: [closedRow] });
  await assert.rejects(approve(own.s, jane, { id: 4 }), refused(403, /your own/));
  assert.equal(own.sent.length, 0);

  const done = fake({ read: [{ id: 4, data: { ...closedRow.data, status: "Approved" } }] });
  await assert.rejects(approve(done.s, peter, { id: 4 }), refused(409, /already approved/i));
  assert.equal(done.sent.length, 0);
});

test("approving records who approved it, guarded, and returns the cash-up", async () => {
  const approved = { id: 4, data: { ...closedRow.data, status: "Approved", approvedBy: "Peter Otieno", approvedById: 8 } };
  const { s, sent } = fake({ read: [closedRow], tx: answer({ cashup: approved }) });
  const out = await approve(s, peter, { id: "4" });
  assert.deepEqual(out.changes, { cashups: [{ ...approved.data, id: 4 }] });
  assert.equal(sent[0].length, 2);
  assert.match(sent[0][0].text, /app_users/);
  assert.deepEqual(sent[0][1].params, [4, 8, "Peter Otieno", "peter@kingdom.test"]);
  assert.match(sent[0][1].text, /insert into audit_log/);
  assert.match(sent[0][1].text, /'Closed'/, "the update itself only touches a cash-up that is still waiting");
});

test("a cash-up approved by someone else a moment earlier is refused, not approved twice", async () => {
  const { s } = fake({ read: [closedRow], tx: answer({ cashup: null }) });
  await assert.rejects(approve(s, peter, { id: 4 }), refused(409, /could not be approved/));
});

test("a payment recorded at the desk is stamped with the cashier who took it", async () => {
  const { s, sent } = fake({ tx: [GUARD, [{ invoice: { id: 1, data: { no: "INV0001" } }, payment: { id: 9, data: { amount: 500 } } }]] });
  await ACTIONS["payment.record"](s, jane, { invoiceNo: "INV0001", amount: 500, method: "M Pesa", reference: "SBK7XY" });
  const stmt = sent[0][1];
  assert.deepEqual(stmt.params, ["INV0001", 500, "M Pesa", "SBK7XY", 7, "Jane Wanjiru"]);
  assert.match(stmt.text, /'receivedById', \$5::int, 'receivedBy', \$6::text/);
});

test("a deposit taken when an invoice is made is stamped with the cashier too", async () => {
  const { s, sent } = fake({ tx: [GUARD, [{ id: 1, data: { no: "INV0001" } }], [{ id: 2, data: { amount: 300 } }], []] });
  await ACTIONS["invoice.create"](s, jane, {
    patientId: 1, doctorId: 1, date: "2026-12-04", dueDate: "2026-12-18", items: [{ description: "Consultation", qty: 1, price: 1000 }], deposit: 300, method: "Cash",
  });
  const stmt = sent[0].find((q) => /insert into payments/.test(q.text));
  assert.ok(stmt, "the deposit is recorded as a payment");
  assert.ok(stmt.params.includes(7) && stmt.params.includes("Jane Wanjiru"));
  assert.match(stmt.text, /'receivedById'.*'receivedBy'/s);
});
