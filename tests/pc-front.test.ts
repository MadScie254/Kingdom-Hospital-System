import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { ONLINE_URL } from "../lib/offline/mode";
import { createFront, isLoopback } from "../lib/pc/front";
import { guideHtml, setupPageHtml, startingPageHtml } from "../lib/pc/pages";

type FrontOptions = Parameters<typeof createFront>[0];
type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string };
type Answer = { status: number; headers: IncomingHttpHeaders; body: Buffer; text: string; arrivals: number[]; complete: boolean };

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
const stop = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake app. It reads the whole request, notes it, then lets the test decide the answer. */
async function upstream(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const seen: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() });
    await handler(req, res);
  });
  const port = await listen(server);
  return { port, seen, close: () => stop(server) };
}

const PAGES: FrontOptions["pages"] = {
  setup: () => "<!doctype html><title>x</title><p>the setup page</p>",
  guide: async () => "<!doctype html><p>the guide</p>",
  starting: () => "<!doctype html><p>starting up</p>",
};

async function front(upstreamPort: number, o: { remote?: string; pages?: FrontOptions["pages"]; api?: FrontOptions["api"] } = {}) {
  const server = createFront({
    upstream: { host: "127.0.0.1", port: upstreamPort },
    remoteOf: () => o.remote ?? "192.168.1.20",
    pages: o.pages ?? PAGES,
    api: o.api ?? (async () => false),
  });
  const port = await listen(server);
  return { port, close: () => stop(server) };
}

function request(port: number, path: string, o: { method?: string; headers?: Record<string, string>; body?: string; setHost?: boolean } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: o.headers, setHost: o.setHost, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      const arrivals: number[] = [];
      res.on("data", (c: Buffer) => {
        chunks.push(c);
        arrivals.push(Date.now());
      });
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString("utf8"), arrivals, complete: res.complete });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

test("passes the request and the answer through, status, headers and a body that arrives in pieces", async () => {
  const app = await upstream(async (_req, res) => {
    res.writeHead(201, { "content-type": "text/plain", "x-app": "yes", "set-cookie": ["a=1; Path=/", "b=2; Path=/"] });
    res.write("one-");
    await sleep(150);
    res.write("two-");
    await sleep(150);
    res.end("three");
  });
  const f = await front(app.port);
  try {
    const a = await request(f.port, "/echo?x=1&y=%20z", { method: "POST", body: "hello", headers: { "content-type": "text/plain" } });
    assert.equal(a.status, 201);
    assert.equal(a.text, "one-two-three");
    assert.equal(a.headers["x-app"], "yes");
    assert.deepEqual(a.headers["set-cookie"], ["a=1; Path=/", "b=2; Path=/"]);
    assert.ok(a.arrivals.length >= 3, `the pieces arrive one by one, not as one block (${a.arrivals.length})`);
    assert.ok(a.arrivals.at(-1)! - a.arrivals[0]! >= 200, "the first piece does not wait for the last");
    assert.equal(app.seen.length, 1);
    assert.equal(app.seen[0]!.method, "POST");
    assert.equal(app.seen[0]!.url, "/echo?x=1&y=%20z");
    assert.equal(app.seen[0]!.body, "hello");
    assert.equal(app.seen[0]!.headers["content-type"], "text/plain");
  } finally {
    await f.close();
    await app.close();
  }
});

test("keeps the content encoding and the compressed bytes as they are", async () => {
  const packed = gzipSync("compressed hello");
  const app = await upstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": String(packed.length) });
    res.end(packed);
  });
  const f = await front(app.port);
  try {
    const a = await request(f.port, "/x", { headers: { "accept-encoding": "gzip" } });
    assert.equal(a.headers["content-encoding"], "gzip");
    assert.deepEqual(a.body, packed);
    assert.equal(app.seen[0]!.headers["accept-encoding"], "gzip");
  } finally {
    await f.close();
    await app.close();
  }
});

test("passes the Host header unchanged", async () => {
  const app = await upstream((_req, res) => void res.end("ok"));
  const f = await front(app.port);
  try {
    await request(f.port, "/x", { method: "POST", headers: { host: "kh-pc.local:8080", origin: "http://kh-pc.local:8080" }, body: "{}" });
    assert.equal(app.seen[0]!.headers.host, "kh-pc.local:8080");
    assert.equal(app.seen[0]!.headers.origin, "http://kh-pc.local:8080");
  } finally {
    await f.close();
    await app.close();
  }
});

test("replaces the caller's own address headers with the real one", async () => {
  const app = await upstream((_req, res) => void res.end("ok"));
  const f = await front(app.port, { remote: "::ffff:192.168.1.20" });
  try {
    await request(f.port, "/x", {
      headers: {
        "cf-connecting-ip": "1.2.3.4",
        "x-forwarded-for": "5.6.7.8, 9.9.9.9",
        "x-real-ip": "10.10.10.10",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
        "x-middleware-subrequest": "middleware",
      },
    });
    const h = app.seen[0]!.headers;
    assert.equal(h["cf-connecting-ip"], "192.168.1.20");
    assert.equal(h["x-forwarded-for"], "192.168.1.20");
    assert.equal(h["x-real-ip"], undefined);
    assert.equal(h["x-forwarded-host"], undefined);
    assert.equal(h["x-forwarded-proto"], undefined);
    assert.equal(h["x-middleware-subrequest"], undefined);
  } finally {
    await f.close();
    await app.close();
  }
});

test("the setup page and its routes answer the PC itself", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  const apiCalls: string[] = [];
  const f = await front(app.port, {
    remote: "::ffff:127.0.0.1",
    api: async (req, res, pathname) => {
      apiCalls.push(`${req.method} ${pathname}`);
      if (pathname !== "/setup/status") return false;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"configured":false}');
      return true;
    },
  });
  try {
    const page = await request(f.port, "/setup");
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-type"]), /text\/html/);
    assert.match(page.text, /the setup page/);
    assert.equal((await request(f.port, "/setup/")).status, 200);
    assert.equal((await request(f.port, "/setup?x=1")).status, 200);
    const head = await request(f.port, "/setup", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
    const status = await request(f.port, "/setup/status");
    assert.equal(status.status, 200);
    assert.equal(status.text, '{"configured":false}');
    assert.equal((await request(f.port, "/setup/unknown")).status, 404, "a route the api does not know is a plain 404");
    assert.equal((await request(f.port, "/setup", { method: "POST", body: "x" })).status, 405);
    assert.equal((await request(f.port, "/setup", { headers: { host: "localhost:8080" } })).status, 200);
    assert.equal((await request(f.port, "/setup", { headers: { host: "LOCALHOST" } })).status, 200);
    assert.equal((await request(f.port, "/setup", { headers: { host: "127.0.0.1:80" } })).status, 200);
    assert.deepEqual(apiCalls.slice(0, 2), ["GET /setup/status", "GET /setup/unknown"]);
    assert.equal(app.seen.length, 0, "the setup page never goes to the app");
  } finally {
    await f.close();
    await app.close();
  }
});

test("a caller from another address gets a plain 404 under /setup and nothing reaches the app", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  let apiCalls = 0;
  const f = await front(app.port, {
    remote: "192.168.1.20",
    api: async () => {
      apiCalls++;
      return true;
    },
  });
  try {
    const tries: [string, string][] = [
      ["GET", "/setup"],
      ["GET", "/setup/"],
      ["GET", "/setup?x=1"],
      ["GET", "/setup/status"],
      ["POST", "/setup/save"],
      ["POST", "/setup/check"],
      ["GET", "/setup/a/b"],
      ["GET", "/x/../setup"],
      ["GET", "/%2e%2e/setup/status"],
    ];
    for (const [method, path] of tries) {
      const a = await request(f.port, path, { method, body: method === "POST" ? "{}" : undefined, headers: { host: "localhost" } });
      assert.equal(a.status, 404, `${method} ${path}`);
      assert.doesNotMatch(a.text, /setup/i, `${method} ${path} says nothing about setup`);
    }
    assert.equal(apiCalls, 0, "the setup routes never run for another address");
    assert.equal(app.seen.length, 0, "and nothing under /setup reaches the app");
  } finally {
    await f.close();
    await app.close();
  }
});

test("a name that points at this PC does not count as the PC itself", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  let apiCalls = 0;
  const f = await front(app.port, {
    remote: "127.0.0.1",
    api: async () => {
      apiCalls++;
      return true;
    },
  });
  try {
    for (const host of ["evil.example", "evil.example:80", "localhost.evil.example", "127.0.0.1.evil.example", "xlocalhost", "localhost:abc", "192.168.1.10:8080"]) {
      for (const path of ["/setup", "/setup/status"]) {
        const a = await request(f.port, path, { headers: { host } });
        assert.equal(a.status, 404, `Host "${host}" ${path}`);
      }
    }
    const none = await request(f.port, "/setup", { setHost: false });
    assert.ok(none.status === 400 || none.status === 404, `no Host header at all: refused by Node itself (400) or by the front (404), was ${none.status}`);
    assert.equal(apiCalls, 0);
    assert.equal(app.seen.length, 0);
    assert.equal((await request(f.port, "/setup", { headers: { host: "localhost:80" } })).status, 200);
  } finally {
    await f.close();
    await app.close();
  }
});

test("the guide is open to everyone and shows the PC's address", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-guide-"));
  const file = join(dir, "guide.html");
  writeFileSync(file, "<!doctype html><p>Open __ADDRESS__ on any phone. Again: __ADDRESS__.</p>");
  const app = await upstream((_req, res) => void res.end("app"));
  const f = await front(app.port, { remote: "192.168.1.20", pages: { ...PAGES, guide: () => guideHtml(file, ["http://192.168.1.10", "http://kh-pc"]) } });
  try {
    const a = await request(f.port, "/guide", { headers: { host: "192.168.1.10" } });
    assert.equal(a.status, 200);
    assert.match(String(a.headers["content-type"]), /text\/html/);
    assert.ok(a.text.includes("Open http://192.168.1.10 or http://kh-pc on any phone. Again: http://192.168.1.10 or http://kh-pc."), a.text);
    assert.equal((await request(f.port, "/guide/")).status, 200);
    assert.equal(app.seen.length, 0, "the guide is the front's own page");
    assert.equal(await guideHtml(file, []), "<!doctype html><p>Open the address of this PC on any phone. Again: the address of this PC.</p>");
    assert.equal(await guideHtml(file, ['http://a"<b>&']), '<!doctype html><p>Open http://a&quot;&lt;b&gt;&amp; on any phone. Again: http://a&quot;&lt;b&gt;&amp;.</p>');
    await assert.rejects(guideHtml(join(dir, "missing.html"), []), /ENOENT/);
  } finally {
    await f.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a guide that cannot be read gives a plain 500 and the front keeps running", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  const f = await front(app.port, {
    pages: {
      ...PAGES,
      guide: async () => {
        throw new Error("ENOENT: /secret/place/guide.html");
      },
    },
  });
  try {
    const a = await request(f.port, "/guide");
    assert.equal(a.status, 500);
    assert.doesNotMatch(a.text, /secret|ENOENT/);
    assert.equal((await request(f.port, "/anything")).status, 200);
  } finally {
    await f.close();
    await app.close();
  }
});

test("an error inside the setup routes gives a plain 500 and the front keeps running", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  const f = await front(app.port, {
    remote: "127.0.0.1",
    api: async () => {
      throw new Error("boom at /secret/place");
    },
  });
  try {
    const a = await request(f.port, "/setup/status");
    assert.equal(a.status, 500);
    assert.doesNotMatch(a.text, /boom|secret/);
    assert.equal((await request(f.port, "/setup")).status, 200);
  } finally {
    await f.close();
    await app.close();
  }
});

test("a stopped app gets the starting page, 503 and retry-after, and the front keeps running", async () => {
  const dead = http.createServer();
  const deadPort = await listen(dead);
  await stop(dead);
  const f = await front(deadPort, { remote: "127.0.0.1" });
  let app: Awaited<ReturnType<typeof upstream>> | undefined;
  try {
    const a = await request(f.port, "/patients");
    assert.equal(a.status, 503);
    assert.equal(a.headers["retry-after"], "5");
    assert.match(String(a.headers["content-type"]), /text\/html/);
    assert.match(a.text, /starting up/);
    assert.equal((await request(f.port, "/guide")).status, 200, "the guide still answers");
    assert.equal((await request(f.port, "/setup")).status, 200, "and so does the setup page");
    // The app comes up on the same port: the very next request reaches it.
    const revived = http.createServer((_req, res) => void res.end("app is back"));
    await new Promise<void>((resolve) => revived.listen(deadPort, "127.0.0.1", () => resolve()));
    app = { port: deadPort, seen: [], close: () => stop(revived) };
    assert.equal((await request(f.port, "/patients")).text, "app is back");
  } finally {
    await f.close();
    await app?.close();
  }
});

test("destroys the other side when one side hangs up", async () => {
  let appSideClosed = false;
  const app = await upstream((_req, res) => {
    res.on("close", () => {
      appSideClosed = true;
    });
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("start"); // never ends
  });
  const f = await front(app.port);
  try {
    await new Promise<void>((resolve) => {
      const req = http.get({ host: "127.0.0.1", port: f.port, path: "/slow", agent: false }, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => {});
    });
    for (let i = 0; i < 30 && !appSideClosed; i++) await sleep(100);
    assert.ok(appSideClosed, "the app's side is closed within 3 seconds of the browser hanging up");
  } finally {
    await f.close();
    await app.close();
  }

  const cut = await upstream((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("start");
    setTimeout(() => req.socket.destroy(), 100);
  });
  const g = await front(cut.port);
  try {
    const a = await new Promise<{ complete: boolean }>((resolve) => {
      const req = http.get({ host: "127.0.0.1", port: g.port, path: "/cut", agent: false }, (res) => {
        res.on("data", () => {});
        res.on("error", () => {});
        res.on("close", () => resolve({ complete: res.complete }));
      });
      req.on("error", () => resolve({ complete: false }));
    });
    assert.equal(a.complete, false, "a cut answer is not passed on as a finished one");
  } finally {
    await g.close();
    await cut.close();
  }
});

test("the front's own pages carry a strict content policy and are never kept", async () => {
  const app = await upstream((_req, res) => void res.end("app"));
  const f = await front(app.port, { remote: "127.0.0.1", pages: { setup: setupPageHtml, guide: async () => "<!doctype html><style>p{color:red}</style><p>g</p>", starting: startingPageHtml } });
  try {
    const a = await request(f.port, "/setup");
    const script = /<script>([\s\S]*?)<\/script>/.exec(a.text)?.[1];
    assert.ok(script, "the setup page has one inline script");
    const csp = String(a.headers["content-security-policy"]);
    assert.ok(csp.includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`), csp);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    for (const part of ["default-src 'none'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(part), `${part} in ${csp}`);
    assert.equal(a.headers["cache-control"], "no-store");
    assert.equal(a.headers["x-content-type-options"], "nosniff");
    assert.equal(a.headers["x-frame-options"], "DENY");
    assert.equal(a.headers["referrer-policy"], "no-referrer");
    assert.doesNotMatch(a.text, /\sstyle=|\son[a-z]+=/i, "no inline style attribute or event attribute: the policy would block them");
    const g = await request(f.port, "/guide");
    assert.match(String(g.headers["content-security-policy"]), /style-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(String(g.headers["content-security-policy"]), /script-src 'none'/);
  } finally {
    await f.close();
    await app.close();
  }
});

test("the setup page says what it does in plain words and needs nothing from outside", () => {
  const html = setupPageHtml();
  assert.match(html, /#0A6AE0/i);
  for (const word of [/Check/, /Save and copy/, /first copy/i, /200/, /1000/, /\b100\b/, /type="password"/, /x-requested-with/, /\/setup\/check/, /\/setup\/save/, /\/setup\/status/]) assert.match(html, word);
  assert.ok(html.includes(`value="${ONLINE_URL}"`), "the web app's address is filled in");
  const withoutOwnAddress = html.split(ONLINE_URL).join("");
  assert.doesNotMatch(withoutOwnAddress, /(?:src|href)\s*=\s*["']?https?:/i, "no script, font, image or link from outside");
  assert.doesNotMatch(withoutOwnAddress, /url\(\s*["']?https?:/i);
  assert.doesNotMatch(html, /innerHTML|document\.write|eval\(/, "answers are put on the page as text");
});

test("the starting page says so and reloads by itself", () => {
  const html = startingPageHtml();
  assert.match(html, /starting/i);
  assert.match(html, /<meta http-equiv="refresh" content="5">/);
});

test("isLoopback", () => {
  for (const yes of ["127.0.0.1", "127.255.255.254", "::1", "::ffff:127.0.0.1", "::FFFF:127.0.0.5"]) assert.equal(isLoopback(yes), true, yes);
  for (const no of ["192.168.1.5", "::ffff:192.168.1.5", "10.0.0.1", "128.0.0.1", "0.0.0.0", "1270.0.0.1", "127.0.0.1.evil", "127.0.0", "localhost", "::2", "fe80::1", "", undefined])
    assert.equal(isLoopback(no), false, String(no));
});
