import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ACCESS_ROWS, ROLES, canOpen } from "../lib/access";
import { AUDIT_ROLES, auditScope } from "../lib/audit-trail";
import { visibleNav } from "../lib/nav";

const hrefs = (role: (typeof ROLES)[number]) => visibleNav(role).flatMap((g) => g.items.flatMap((i) => [i.href, ...(i.children ?? []).map((c) => c.href)]));

test("the Audit trail screen opens for the administrator and for accounts, and for nobody else", () => {
  for (const role of ROLES) assert.equal(canOpen(role, "/audit"), AUDIT_ROLES.includes(role), role);
});

test("the menu shows Audit trail to exactly the roles that can open it", () => {
  for (const role of ROLES) assert.equal(hrefs(role).includes("/audit"), AUDIT_ROLES.includes(role), role);
});

test("the roles table on Staff accounts lists the audit trail", () => {
  assert.ok(ACCESS_ROWS.some((r) => r.path === "/audit"));
});

test("the screen and the server agree on who may read: the same roles, and a scope for each", () => {
  for (const role of ROLES) assert.equal(auditScope(role) !== null, canOpen(role, "/audit"), role);
});

test("the audit route asks for a signed in person in one of those roles before it does anything else", () => {
  const src = readFileSync(new URL("../app/api/audit/route.ts", import.meta.url), "utf8");
  assert.match(src, /requireUser\(req, \{ roles: AUDIT_ROLES \}\)/);
  assert.ok(src.indexOf("requireUser") < src.indexOf("readAudit("), "the check comes after the read");
  assert.doesNotMatch(src, /export const (POST|PUT|PATCH|DELETE)/, "the trail can be read here and nothing else");
});

test("nothing can change the trail from the browser: no records route accepts the audit table", () => {
  const src = readFileSync(new URL("../lib/collections.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /audit/i);
});
