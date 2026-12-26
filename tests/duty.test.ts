import assert from "node:assert/strict";
import { test } from "node:test";
import qrcode from "qrcode-generator";
import { GET as adminGet } from "../app/api/duty/admin/route";
import { POST as act } from "../app/api/duty/act/route";
import { POST as keypad } from "../app/api/duty/keypad/route";
import { POST as link } from "../app/api/duty/phone/route";
import { GET as pulse } from "../app/api/duty/pulse/route";
import { GET as screenState, POST as screenRegister } from "../app/api/duty/screen/route";
import * as rules from "../lib/duty/rules";
import { clock, duration, firstName, greeting, lateBy, shiftAt } from "../lib/duty/rules";
import { createSession } from "../lib/server/auth";
import { backupTables } from "../lib/server/backup-tables";
import { clientIp } from "../lib/server/client-ip";
import { qrPath } from "../lib/server/duty/qr";
import { netHash, netKey, qrToken, readPass, readQr, seal, sealPass, unseal } from "../lib/server/duty/tokens";
import { restorePlan } from "../lib/server/restore-plan";

process.env.AUTH_SECRET = "s".repeat(40);

/** A moment on 10 March 2026, Nairobi time. */
const at = (time: string, day = 10) => Date.parse(`2026-03-${day}T${time}:00+03:00`);
const get = (path: string, headers: Record<string, string> = {}) => new Request(`https://kh.test${path}`, { headers });
const post = (path: string, body: object, headers: Record<string, string> = { "x-requested-with": "kh" }) =>
  new Request(`https://kh.test${path}`, { method: "POST", headers, body: JSON.stringify(body) });

test("lateness counts from the start of the shift, after ten minutes of grace", () => {
  assert.equal(lateBy("day", at("06:30")), 0);
  assert.equal(lateBy("day", at("07:10")), 0);
  assert.equal(lateBy("day", at("07:20")), 20);
  assert.equal(lateBy("office", at("18:00")), 0, "arriving after the shift ended is extra work, not lateness");
});

test("a night shift belongs to the evening it started, also after midnight", () => {
  assert.equal(shiftAt("night", at("18:50")).start, at("19:00"));
  assert.equal(shiftAt("night", at("01:00", 11)).start, at("19:00", 10));
  assert.equal(shiftAt("night", at("01:00", 11)).end, at("07:00", 11));
  assert.equal(lateBy("night", at("19:30")), 30);
});

test("times are shown in Nairobi and people are greeted by first name", () => {
  assert.equal(clock(at("07:05")), "07:05");
  assert.equal(duration(90 * 60_000), "1 h 30 min");
  assert.equal(firstName("Dr. Amos Kiplagat"), "Amos");
  assert.equal(firstName("Jane Wafula"), "Jane");
  assert.deepEqual(["02:00", "09:00", "14:00", "20:00"].map((t) => greeting(at(t))), ["Good evening", "Good morning", "Good afternoon", "Good evening"]);
});

test("a scan checks you in by itself, unless you are on duty or left less than an hour ago", () => {
  const now = at("08:00"), ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  assert.equal(rules.autoCheckIn({ onDuty: false, inAt: null, outAt: null }, now), true);
  assert.equal(rules.autoCheckIn({ onDuty: true, inAt: ago(60), outAt: null }, now), false);
  assert.equal(rules.autoCheckIn({ onDuty: false, inAt: ago(600), outAt: ago(59) }, now), false);
  assert.equal(rules.autoCheckIn({ onDuty: false, inAt: ago(600), outAt: ago(61) }, now), true);
  assert.equal(rules.autoCheckIn({ onDuty: false, inAt: ago(2000), outAt: null }, now), true, "a shift nobody closed");
});

test("a phone counts as at the hospital within 200 metres, allowing for some error of its own", () => {
  const place = { lat: 0.6167, lng: 34.7667 };
  const north = (metres: number, accuracy = 10) => ({ lat: place.lat + metres / 111_320, lng: place.lng, accuracy });
  assert.equal(rules.atHospital(place, north(0)), true);
  assert.equal(rules.atHospital(place, north(190)), true);
  assert.equal(rules.atHospital(place, north(230)), false);
  assert.equal(rules.atHospital(place, north(270, 80)), true, "the phone is unsure by 80 metres");
  assert.equal(rules.atHospital(place, north(350, 400)), false, "no more than 100 metres of doubt counts");
  assert.equal(rules.atHospital(place, north(0, 2000)), false, "too vague to tell");
});

test("leaving more than ten minutes before the shift ends is early", () => {
  assert.equal(rules.leftEarly("day", at("07:00"), at("18:49")), true);
  assert.equal(rules.leftEarly("day", at("07:00"), at("18:50")), false);
  assert.equal(rules.leftEarly("day", at("07:00"), at("19:30")), false);
  assert.equal(rules.leftEarly("night", at("19:00"), at("06:00", 11)), true);
  assert.equal(rules.leftEarly("office", at("18:00"), at("18:30")), false, "work after the shift is never early");
});

test("a site's network is one address on IPv4 and its first half on IPv6", async () => {
  assert.equal(netKey("::ffff:41.90.1.2"), "41.90.1.2");
  assert.equal(netKey("2c0f:fe38:0001:0002::1"), "2c0f:fe38:1:2::/64");
  assert.equal(await netHash("2c0f:fe38:1:2:aaaa:bbbb:cccc:dddd"), await netHash("2c0f:fe38:1:2::9"));
  assert.notEqual(await netHash("41.90.1.2"), await netHash("41.90.1.3"));
});

test("a scanned code is good for five minutes, and no longer", async () => {
  const now = at("08:00");
  const code = await qrToken(3, "41.90.1.2", now);
  assert.deepEqual(await readQr(code, now), { screenId: 3, net: await netHash("41.90.1.2") });
  assert.ok(await readQr(code, now + 29_000 + 5 * 60_000), "five minutes after the last moment it was on screen");
  assert.equal(await readQr(code, now + 6 * 60_000), null);
  assert.equal(await readQr(code, now - 30_000), null);
  assert.equal(await readQr(code.replace(/^3\./, "4."), now), null, "another screen's number");
  assert.equal(await readQr(code.slice(0, -1) + (code.endsWith("a") ? "b" : "a"), now), null);
});

test("a pass runs out, and one kind of signed string is never taken for another", async () => {
  const now = at("08:00");
  const pass = await sealPass({ s: 3, n: "abc", p: 7 }, 60, now);
  assert.equal((await readPass(pass, now + 59_000))?.p, 7);
  assert.equal(await readPass(pass, now + 60_000), null);
  assert.equal(await unseal("screen", pass, now), null);
  assert.equal(await readPass(await seal("screen", { id: 3 }), now), null);
  const secret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "t".repeat(40);
  assert.equal(await readPass(pass, now), null, "a different secret");
  process.env.AUTH_SECRET = secret;
});

test("only the host's own header says where a request came from", () => {
  const req = get("/", { "cf-connecting-ip": "1.1.1.1", "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3, 4.4.4.4" });
  const was = process.env.VERCEL;
  delete process.env.VERCEL;
  assert.equal(clientIp(req), "1.1.1.1");
  process.env.VERCEL = "1";
  assert.equal(clientIp(req), "2.2.2.2");
  assert.equal(clientIp(get("/", { "x-forwarded-for": "3.3.3.3, 4.4.4.4", "cf-connecting-ip": "1.1.1.1" })), "3.3.3.3");
  if (was === undefined) delete process.env.VERCEL; else process.env.VERCEL = was;
});

test("the drawn code is the same squares the library made", () => {
  const text = "https://kh.test/in/go?k=1.abc.defgh.ijklmnopqrstuvwx";
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const { size, path } = qrPath(text);
  assert.equal(size, qr.getModuleCount());
  const dark = new Set<string>();
  for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(w); i++) dark.add(`${Number(x) + i},${y}`);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) assert.equal(dark.has(`${c},${r}`), qr.isDark(r, c), `module ${r},${c}`);
});

test("the entrance screen gets a code only when it has been set up", async () => {
  assert.equal((await pulse(get("/api/duty/pulse"), undefined)).status, 401);
  assert.equal((await screenState(get("/api/duty/screen"), undefined)).status, 401);
  assert.equal((await screenState(get("/api/duty/screen", { cookie: "kh_screen=made.up" }), undefined)).status, 401);

  const cookie = `kh_screen=${await seal("screen", { id: 5 })}`;
  const first = await (await pulse(get("/api/duty/pulse", { cookie }), undefined)).json();
  const k = new URL(first.code.link).searchParams.get("k")!;
  assert.equal(new URL(first.code.link).pathname, "/in/go");
  assert.equal((await readQr(k))?.screenId, 5);
  assert.ok(first.expiresIn > 0 && first.expiresIn <= 30_000);
  const again = await (await pulse(get(`/api/duty/pulse?have=${first.window}`, { cookie }), undefined)).json();
  assert.equal(again.code, null);
});

test("a scan of a bad or old code leads to scan again, with nothing granted", async () => {
  const { GET: go } = await import("../app/in/go/route");
  const res = await go(get("/in/go?k=1.abc.defghijk.nope"));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/in?go=old");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("writes are refused before anything is read when the request is not from the app or is not signed", async () => {
  const { POST: where } = await import("../app/api/duty/where/route");
  const scanned = await sealPass({ s: 1, n: "x", at: Date.now(), ok: "wifi" }, 60);
  const unplaced = await sealPass({ s: 1, n: "x", at: Date.now() }, 60);
  const keypadPass = await sealPass({ s: 1, n: "", p: 2 }, 60);
  const phone = (pass: string) => ({ "x-requested-with": "kh", cookie: `kh_pass=${pass}` });

  assert.equal((await act(post("/api/duty/act", { action: "in" }, { cookie: `kh_pass=${scanned}` }), undefined)).status, 403);
  assert.equal((await act(post("/api/duty/act", { action: "sleep" }, phone(scanned)), undefined)).status, 400);
  assert.equal((await act(post("/api/duty/act", { action: "in" }), undefined)).status, 401, "nothing was scanned");
  assert.equal((await act(post("/api/duty/act", { action: "in" }, phone("forged.pass")), undefined)).status, 401);
  assert.equal((await act(post("/api/duty/act", { action: "in" }, phone(unplaced)), undefined)).status, 401, "not yet shown to be at the hospital");

  assert.equal((await link(post("/api/duty/phone", { staffNo: "1234" }, { cookie: `kh_pass=${scanned}` }), undefined)).status, 403);
  assert.equal((await link(post("/api/duty/phone", { staffNo: "1234" }, phone("forged.pass")), undefined)).status, 401);
  assert.equal((await link(post("/api/duty/phone", { staffNo: "1234" }, phone(unplaced)), undefined)).status, 401);
  assert.equal((await link(post("/api/duty/phone", { staffNo: "1234" }, phone(keypadPass)), undefined)).status, 401, "a keypad pass cannot link a phone");
  assert.equal((await link(post("/api/duty/phone", { staffNo: "12" }, phone(scanned)), undefined)).status, 400);

  assert.equal((await where(post("/api/duty/where", { lat: 0, lng: 0, accuracy: 10 }, { cookie: `kh_pass=${unplaced}` }), undefined)).status, 403);
  assert.equal((await where(post("/api/duty/where", { lat: 0, lng: 0, accuracy: 10 }, phone("forged.pass")), undefined)).status, 401);
  assert.equal((await where(post("/api/duty/where", { lat: "here", lng: 0, accuracy: 10 }, phone(unplaced)), undefined)).status, 400);

  assert.equal((await keypad(post("/api/duty/keypad", { staffNo: "1234" }), undefined)).status, 401, "not an entrance screen");
  const screen = { "x-requested-with": "kh", cookie: `kh_screen=${await seal("screen", { id: 1 })}` };
  assert.equal((await keypad(post("/api/duty/keypad", { staffNo: "12" }, screen), undefined)).status, 400);
});

test("only an administrator sets up screens and manages people", async () => {
  assert.equal((await adminGet(get("/api/duty/admin"), undefined)).status, 401);
  assert.equal((await screenRegister(post("/api/duty/screen", {}), undefined)).status, 401);
  const nurse = `kh_session=${await createSession({ id: 9, email: "nurse@kh.test", name: "Nurse", role: "nurse" })}`;
  assert.equal((await adminGet(get("/api/duty/admin", { cookie: nurse }), undefined)).status, 403);
  assert.equal((await screenRegister(post("/api/duty/screen", {}, { "x-requested-with": "kh", cookie: nurse }), undefined)).status, 403);
});

test("the check in tables are backed up once they exist, and restored after the person they point at", async () => {
  const names = ["duty_people", "duty_devices", "duty_codes", "duty_screens"];
  const found = await backupTables(async (_text, params) => ((params?.[0] as string[]) || []).filter((n) => names.includes(n)).map((name) => ({ name })));
  assert.deepEqual(found.filter((t) => t.startsWith("duty_")), names);
  // a restore reads the pieces back in the order of their names
  const plan = restorePlan(new Map([["duty_codes", []], ["duty_devices", []], ["duty_people", []]]), "test");
  const order = plan.map((s) => s.text.match(/^insert into "(duty_\w+)"/)?.[1]).filter(Boolean);
  assert.equal(order[0], "duty_people");
});
