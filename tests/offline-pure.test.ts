import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { POST as hie } from "../app/api/hie/[action]/route";
import { POST as hieCallback } from "../app/api/hie/callback/[secret]/route";
import { PcBanner } from "../components/pc-banner";
import { touched } from "../lib/offline/follow";
import { guardWrite, writeBlocked } from "../lib/offline/guard";
import { FOLLOW_NOTE, offlinePc, SHA_NOTE, shaLabel } from "../lib/offline/mode";
import { NUMBERED, remaining } from "../lib/offline/reserve";
import { clearCookie, sessionCookie } from "../lib/server/auth";
import { setCookie } from "../lib/server/duty/tokens";

const flag = (v?: string) => {
  if (v === undefined) delete process.env.NEXT_PUBLIC_KH_OFFLINE_PC;
  else process.env.NEXT_PUBLIC_KH_OFFLINE_PC = v;
};
afterEach(() => flag());

test("the PC switch is on only for the value 1", () => {
  flag(); assert.equal(offlinePc(), false);
  flag("0"); assert.equal(offlinePc(), false);
  flag("1"); assert.equal(offlinePc(), true);
});

test("the SHA entry reads coming soon on the PC only", () => {
  flag(); assert.equal(shaLabel(), "SHA claims");
  flag("1"); assert.equal(shaLabel(), "SHA (coming soon)");
});

test("SHA calls answer 503 with the note on the PC", async () => {
  flag("1");
  const res = await hie(new Request("https://h.example/api/hie/eligibility", { method: "POST" }), { params: Promise.resolve({ action: "eligibility" }) });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: SHA_NOTE });
});

test("the SHA callback answers 503 with the note on the PC", async () => {
  flag("1");
  const res = await hieCallback(new Request("https://h.example/api/hie/callback/x", { method: "POST" }), { params: Promise.resolve({ secret: "x" }) });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: SHA_NOTE });
});

test("cookies carry Secure on the web app and not on the PC", () => {
  flag();
  assert.match(sessionCookie("t"), /; Secure;/);
  assert.match(clearCookie(), /; Secure;/);
  assert.match(setCookie("n", "v", 5), /; Secure;/);
  flag("1");
  assert.doesNotMatch(sessionCookie("t"), /Secure/);
  assert.doesNotMatch(clearCookie(), /Secure/);
  assert.doesNotMatch(setCookie("n", "v", 5), /Secure/);
});

test("the last line for a record decides what the PC does with it", () => {
  const t = touched([
    { collection: "patients", record_id: "1", op: "create", chain_pos: "1" },
    { collection: "patients", record_id: "1", op: "delete", chain_pos: "2" },
    { collection: "patients", record_id: "2", op: "update", chain_pos: 3 },
    { collection: "patients", record_id: "2", op: "update", chain_pos: 4 },
    { collection: "patients", record_id: "3", op: "delete", chain_pos: 5 },
    { collection: "patients", record_id: "3", op: "create", chain_pos: 6 },
    { collection: "labOrders", record_id: "9", op: "create", chain_pos: 7 },
    { collection: "nope", record_id: "9", op: "create", chain_pos: 8 },
  ]);
  assert.deepEqual(t.fetch.get("patients"), [2, 3]);
  assert.deepEqual(t.gone.get("patients"), [1]);
  assert.deepEqual(t.fetch.get("lab_orders"), [9]);
  assert.equal(t.fetch.has("nope"), false);
  assert.equal(t.last, 8);
});

test("numbers still unused in a block", () => {
  const b = { seq: "s", first: 101, last: 300 };
  assert.equal(remaining(b, 100), 200); // nothing used: the sequence sits just before the block
  assert.equal(remaining(b, 250), 50);
  assert.equal(remaining(b, 5), 200);   // a sequence from before the block counts as nothing used
  assert.equal(remaining(b, 300), 0);
});

test("the three numbered sequences and their block sizes", () => {
  assert.deepEqual(NUMBERED.map((n) => [n.seq, n.table, n.size]), [["patient_mrn_seq", "patients", 200], ["invoice_no_seq", "invoices", 1000], ["cashup_no_seq", "cashups", 100]]);
});

test("writes are refused while following, except sign in and out", () => {
  for (const m of ["POST", "PATCH", "PUT", "DELETE"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), true);
  for (const m of ["GET", "HEAD"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), false);
  assert.equal(writeBlocked("post", "/api/records/patients", "following", true), true); // method case does not matter
  assert.equal(writeBlocked("POST", "/api/login", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/logout", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/hie/eligibility", "following", true), false); // SHA answers with its own note
  assert.equal(writeBlocked("POST", "/api/loginx", "following", true), true); // the allowed paths are exact, not prefixes
  assert.equal(writeBlocked("POST", "/api/records/patients", "offline", true), false);
  assert.equal(writeBlocked("POST", "/api/records/patients", "following", false), false);
});

test("a refused write answers 409 with the note, and the web app is never refused", async () => {
  const post = () => new Request("https://h.example/api/records/patients", { method: "POST" });
  flag("1");
  const res = await guardWrite(post(), async () => "following");
  assert.equal(res?.status, 409);
  assert.deepEqual(await res?.json(), { error: FOLLOW_NOTE });
  flag();
  assert.equal(await guardWrite(post(), async () => "following"), null);
});

test("the mode is asked only for a write that could be refused, and an offline PC lets writes through", async () => {
  flag("1");
  const never = async () => { throw new Error("the mode was asked"); };
  assert.equal(await guardWrite(new Request("https://h.example/api/data", { method: "GET" }), never), null);
  assert.equal(await guardWrite(new Request("https://h.example/api/login", { method: "POST" }), never), null);
  assert.equal(await guardWrite(new Request("https://h.example/api/records/patients", { method: "POST" }), async () => "offline"), null);
});

test("the banner shows on the PC only", () => {
  flag();
  assert.equal(renderToStaticMarkup(createElement(PcBanner)), "");
  flag("1");
  assert.match(renderToStaticMarkup(createElement(PcBanner)), /The internet is working\. Use the online hospital system/);
});
