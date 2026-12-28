import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { POST as hie } from "../app/api/hie/[action]/route";
import { POST as hieCallback } from "../app/api/hie/callback/[secret]/route";
import { offlinePc, SHA_NOTE, shaLabel } from "../lib/offline/mode";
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
