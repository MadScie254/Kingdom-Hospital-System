import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RETURNING_NOTE, bannerText } from "../lib/offline/mode";
import { guideHtml } from "../lib/pc/pages";

const file = join(__dirname, "..", "installer", "guide.html");
const html = readFileSync(file, "utf8");
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

const HEADINGS = [
  "What this PC is",
  "When the internet goes down",
  "When the internet comes back",
  "For the administrator: the first time",
  "For the administrator: every month",
  "If the PC itself fails",
  "Updating and removing",
];

test("the guide has every heading and the address placeholder", () => {
  const found = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]!.trim());
  assert.deepEqual(found, HEADINGS, "the seven headings, in this order");
  assert.match(html, /<h1[^>]*>[^<]+<\/h1>/, "one title");
  assert.ok(html.includes("__ADDRESS__"), "the address is a placeholder the front fills in");
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>[^<]+<\/title>/);
});

test("guideHtml puts the addresses in and leaves no placeholder", async () => {
  const out = await guideHtml(file, ["http://192.168.1.10", "http://KH-PC"]);
  assert.ok(!out.includes("__ADDRESS__"));
  assert.ok(out.includes("http://192.168.1.10 or http://KH-PC"));
  assert.ok(!(await guideHtml(file, [])).includes("__ADDRESS__"), "even when no address is known");
  assert.ok((await guideHtml(file, [])).includes("the address of this PC"));
  // The front names the one inline style by its hash: whatever it puts in, the style block must still be exactly one block.
  assert.equal((out.match(/<style>/g) ?? []).length, 1);
  assert.match(createHash("sha256").update(/<style>([\s\S]*?)<\/style>/.exec(out)![1]!).digest("base64"), /^[A-Za-z0-9+/]{43}=$/);
});

test("the guide loads nothing from another website", () => {
  assert.doesNotMatch(html, /<script/i, "no script: the page is plain text and links");
  assert.doesNotMatch(html, /<link\b|<iframe|<object|<embed|<img\b|<form\b/i);
  assert.doesNotMatch(html, /\b(?:src|href|action|poster|data)\s*=\s*["']?\s*(?:https?:)?\/\//i, "no attribute points to another site");
  assert.doesNotMatch(html, /url\(|@import/i, "the style loads no file");
  // The front's policy allows only the one inline style by its hash, so these would be blocked and the page would look broken.
  assert.doesNotMatch(html, /\sstyle\s*=/i, "no style attribute");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no event attribute");
  const hrefs = [...html.matchAll(/\bhref\s*=\s*"([^"]*)"/gi)].map((m) => m[1]!);
  for (const h of hrefs) assert.ok(h.startsWith("#") || h.startsWith("/"), `a link leaves this PC: ${h}`);
});

test("the guide has a print style and a viewport tag", () => {
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /@media print/);
  assert.match(html, /<meta charset="utf-8">/i);
});

test("no TODO or placeholder text is left", () => {
  assert.doesNotMatch(html, /TODO|TBD|FIXME|XXX|lorem ipsum|later task|coming soon/i);
  assert.deepEqual([...new Set(html.match(/__[A-Z][A-Z_]*__/g) ?? [])], ["__ADDRESS__"], "the address is the only placeholder");
});

test("the guide quotes the three banners and the refusal the way the app shows them", () => {
  const t = text(html);
  const none = { copiedAt: null, returned: null, toCheck: 0 } as const;
  for (const mode of ["following", "offline", "returning"] as const) {
    const banner = bannerText({ ...none, mode });
    assert.ok(banner, `the app shows a banner while ${mode}`);
    assert.ok(t.includes(banner), `the guide does not quote the banner of "${mode}": ${banner}`);
  }
  // Wherever the guide quotes the sending banner it must be the whole banner, not a shortened copy of it.
  const sending = bannerText({ ...none, mode: "returning" })!;
  const quotes = [...t.matchAll(/The internet is back\.[^"]*?Please wait\./g)].map((m) => m[0]);
  assert.ok(quotes.length >= 2, "the guide shows the sending banner in the list of banners and where it says what happens");
  for (const q of quotes) assert.equal(q, sending);
  const retry = RETURNING_NOTE.split(". ").pop()!;
  assert.equal(retry, "Try again in a minute.", "the app's refusal while sending still ends the same way");
  assert.ok(t.includes(retry), "the guide tells staff what the refusal says");
});

test("the guide says what staff and the administrator need to do, in the words the screens use", () => {
  const t = text(html);
  const must: [string, RegExp][] = [
    ["the bookmark", /Kingdom Hospital offline/],
    ["what does not work offline", /SHA[\s\S]*staff accounts[\s\S]*passwords[\s\S]*e-?mail[\s\S]*check-in/i],
    ["the entrance screen", /entrance screen[\s\S]*\/watch/i],
    ["HR confirms check-ins", /HR/],
    ["the list to check", /Offline changes to check/],
    ["the administration page", /Offline system/],
    ["the number blocks", /numbers[\s\S]*(run out|used up)/i],
    ["the unknown publisher", /More info[\s\S]*Run anyway/],
    ["the setup page", /\/setup/],
    ["the setup buttons", /Check[\s\S]*Save and copy/],
    ["the router", /router/i],
    ["BitLocker without a start-up PIN", /BitLocker[\s\S]*no start-up PIN/i],
    ["a UPS", /UPS/],
    ["the hourly files", /C:\\ProgramData\\Kingdom Hospital\\offline-changes/],
    ["sending a file by hand", /pc\.cjs push-file/],
    ["the diagnostics", /Collect diagnostics[\s\S]*Run as administrator/],
    ["the data is kept on uninstall", /data stays[\s\S]*Also delete the hospital data/i],
    ["the update rule", /works offline[\s\S]*(wait|until)/i],
  ];
  for (const [what, pattern] of must) assert.match(t, pattern, `the guide does not say: ${what}`);
});
