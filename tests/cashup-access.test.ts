import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCESS_ROWS, ACTION_ROLES, ROLES, canOpen, canRead, canWrite, ownRowField } from "../lib/access";
import { COLLECTIONS, TABLE } from "../lib/collections";
import { ACTIONS } from "../lib/server/actions";
import { readCollection } from "../lib/server/db";
import { ACTION_ONLY } from "../lib/server/policy";

const DESK = ["admin", "reception", "accounts"];

test("cash-ups are their own collection and change only through the cash-up workflows", () => {
  assert.ok((COLLECTIONS as readonly string[]).includes("cashups"));
  assert.equal(TABLE.cashups, "cashups");
  assert.ok(ACTION_ONLY.has("cashups"), "nobody can create or edit a cash-up through the plain record routes");
});

test("the billing desk closes a cash-up, and only administrators and accounts approve one", () => {
  assert.deepEqual([...ACTION_ROLES["cashup.close"]].sort(), ["accounts", "admin", "reception"]);
  assert.deepEqual([...ACTION_ROLES["cashup.approve"]].sort(), ["accounts", "admin"]);
  assert.equal(typeof ACTIONS["cashup.close"], "function");
  assert.equal(typeof ACTIONS["cashup.approve"], "function");
});

test("every workflow has a list of roles and every list belongs to a workflow", () => {
  assert.deepEqual(Object.keys(ACTIONS).sort(), Object.keys(ACTION_ROLES).sort());
});

test("only the billing desk reads cash-ups, and nobody writes them directly", () => {
  for (const r of ROLES) assert.equal(canRead(r, "cashups"), DESK.includes(r), `read ${r}`);
  for (const r of ROLES.filter((x) => x !== "admin")) assert.equal(canWrite(r, "cashups"), false, `write ${r}`);
});

test("a cashier at the front desk sees only their own cash-ups, finance sees them all", () => {
  assert.equal(ownRowField("reception", "cashups"), "cashierId");
  assert.equal(ownRowField("accounts", "cashups"), null);
  assert.equal(ownRowField("admin", "cashups"), null);
  assert.equal(ownRowField("reception", "payments"), null, "other collections are not narrowed");
});

test("the cash-up screen is open to the billing desk and listed in the roles table", () => {
  assert.ok(ACCESS_ROWS.some((r) => r.path === "/billing/cash-up"));
  for (const r of ROLES) assert.equal(canOpen(r, "/billing/cash-up"), DESK.includes(r), r);
});

test("the data route narrows cash-ups to the cashier's own for the front desk and leaves every other read whole", () => {
  const seen: Array<{ text: string; params: unknown[] }> = [];
  const s = { query: (text: string, params: unknown[] = []) => { seen.push({ text, params }); return {}; } } as any;
  readCollection(s, "reception", 7, "cashups");
  readCollection(s, "accounts", 8, "cashups");
  readCollection(s, "admin", 1, "cashups");
  readCollection(s, "reception", 7, "payments");
  assert.match(seen[0].text, /from "cashups" where data->>\$1::text = \$2::text order by/);
  assert.deepEqual(seen[0].params, ["cashierId", "7"]);
  for (const q of seen.slice(1)) {
    assert.doesNotMatch(q.text, /where/);
    assert.deepEqual(q.params, []);
  }
});
