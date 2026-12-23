import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { download } from "../lib/format";

/** A stand-in for the browser pieces download() touches, so the order of events can be checked in Node. */
function fakeBrowser() {
  const events: string[] = [];
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  const link: Record<string, unknown> = {
    href: "",
    download: "",
    click: () => events.push("click"),
    remove: () => events.push("remove"),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { document: g.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  g.document = {
    createElement: () => link,
    body: { appendChild: (el: unknown) => { assert.equal(el, link); events.push("append"); } },
  };
  URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return "blob:test-1"; };
  URL.revokeObjectURL = (u: string) => { revoked.push(u); events.push("revoke"); };
  mock.timers.enable({ apis: ["setTimeout"] });
  return {
    link, events, blobs, revoked,
    restore() {
      mock.timers.reset();
      g.document = saved.document;
      URL.createObjectURL = saved.create;
      URL.revokeObjectURL = saved.revoke;
    },
  };
}

test("the saved file keeps its name and its bytes", () => {
  const b = fakeBrowser();
  try {
    download("report.xlsx", new Uint8Array([80, 75, 3, 4, 0, 255]), "application/x-test");
    assert.equal(b.link.download, "report.xlsx");
    assert.equal(b.link.href, "blob:test-1");
    assert.equal(b.blobs.length, 1);
    assert.equal(b.blobs[0].type, "application/x-test");
    assert.equal(b.blobs[0].size, 6);
  } finally { b.restore(); }
});

test("the audit trail is told the name of every file saved", () => {
  const b = fakeBrowser();
  const sent: Array<{ url: string; init: any }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: unknown) => { sent.push({ url: String(url), init }); return { ok: true, json: async () => ({}) }; }) as any;
  try {
    download("cash-ups.xlsx", new Uint8Array([1]), "application/x-test");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "/api/audit/access");
    assert.equal(sent[0].init.method, "POST");
    assert.deepEqual(JSON.parse(sent[0].init.body), { what: "export", file: "cash-ups.xlsx" });
  } finally {
    globalThis.fetch = original;
    b.restore();
  }
});

test("text files still default to CSV", () => {
  const b = fakeBrowser();
  try {
    download("list.csv", "a,b\n1,2");
    assert.equal(b.blobs[0].type, "text/csv");
  } finally { b.restore(); }
});

test("the link is in the page while it is clicked, then taken out again", () => {
  const b = fakeBrowser();
  try {
    download("report.xlsx", new Uint8Array([1]));
    assert.deepEqual(b.events, ["append", "click", "remove"]);
  } finally { b.restore(); }
});

test("the file is not released straight after the click, so a slow browser can finish saving it", () => {
  const b = fakeBrowser();
  try {
    download("report.xlsx", new Uint8Array([1]));
    assert.deepEqual(b.revoked, [], "released at once");
    mock.timers.tick(29_999);
    assert.deepEqual(b.revoked, [], "released too early");
    mock.timers.tick(1);
    assert.deepEqual(b.revoked, ["blob:test-1"], "never released, so the browser keeps the file in memory");
  } finally { b.restore(); }
});
