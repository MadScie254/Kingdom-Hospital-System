import { createHash } from "node:crypto";
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import net from "node:net";
import { pipeline } from "node:stream";
import { redact } from "../offline/redact";

/**
 * The front: the small web server in front of the app on the hospital PC. It serves three things itself (the setup page and its routes, the
 * staff guide, the "starting up" page) and passes everything else to the app. It is plain Node, outside the app, so it keeps answering when
 * the app is down and the web app's code does not change.
 */

/** The address with the IPv4-in-IPv6 wrapping taken off: `::ffff:192.168.1.20` is `192.168.1.20`. */
export function plainAddress(address: string | undefined): string | undefined {
  if (!address) return undefined;
  return /^::ffff:/i.test(address) && net.isIPv4(address.slice(7)) ? address.slice(7) : address;
}

/** True for `127.0.0.0/8`, `::1` and `::ffff:127.x.x.x`. */
export function isLoopback(address: string | undefined): boolean {
  const a = plainAddress(address);
  if (!a) return false;
  if (net.isIPv4(a)) return a.startsWith("127.");
  return a === "::1";
}

/** The Host header of a person at this PC. A name that merely points at 127.0.0.1 (another website, a rebinding trick) does not match. */
const THIS_PC = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
const isThisPc = (host: string | undefined): boolean => !!host && THIS_PC.test(host);

export type FrontOptions = {
  upstream: { host: string; port: number };
  /** The caller's address. Defaults to the socket's. Tests replace it. */
  remoteOf?: (req: IncomingMessage) => string | undefined;
  pages: { setup(): string; guide(): Promise<string>; starting(): string };
  /** The setup routes: answers the request and returns true, or returns false for a route it does not know. */
  api: (req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<boolean>;
  log?: (line: string) => void;
};

/** What a caller must not be able to say about itself, and what belongs to one connection only. */
const DROP_FROM_CALLER = new Set([
  "cf-connecting-ip", "x-real-ip", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-middleware-subrequest",
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "upgrade", "expect",
]);
const DROP_FROM_APP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-connection", "te", "trailer", "upgrade"]);

const inlineHashes = (html: string, tag: "script" | "style"): string[] =>
  [...html.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => `'sha256-${createHash("sha256").update(m[1] ?? "").digest("base64")}'`);

/** A strict policy for a page of the front's own: it may run its own inline script and style (named by hash) and talk to this PC, nothing else. */
const policy = (html: string): string =>
  [
    "default-src 'none'",
    `script-src ${inlineHashes(html, "script").join(" ") || "'none'"}`,
    `style-src ${inlineHashes(html, "style").join(" ") || "'none'"}`,
    "connect-src 'self'",
    "img-src data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

const BASE_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function sendText(res: ServerResponse, status: number, text: string, extra: OutgoingHttpHeaders = {}): void {
  const body = Buffer.from(text, "utf8");
  res.writeHead(status, { ...BASE_HEADERS, "content-type": "text/plain; charset=utf-8", "content-length": body.length, ...extra });
  res.end(body);
}

function sendPage(req: IncomingMessage, res: ServerResponse, status: number, html: string, extra: OutgoingHttpHeaders = {}): void {
  const body = Buffer.from(html, "utf8");
  res.writeHead(status, {
    ...BASE_HEADERS,
    "content-type": "text/html; charset=utf-8",
    "content-length": body.length,
    "content-security-policy": policy(html),
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    ...extra,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

export function createFront(o: FrontOptions): http.Server {
  const remoteOf = o.remoteOf ?? ((req: IncomingMessage) => req.socket.remoteAddress);
  const log = o.log ?? ((line: string) => console.error(line));

  /** Passes the request to the app and the answer back, piece by piece, without reading either whole. */
  function pass(req: IncomingMessage, res: ServerResponse, target: URL, remote: string | undefined): void {
    const address = plainAddress(remote);
    if (!address) return sendText(res, 400, "Bad request.");
    const headers: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) if (value !== undefined && !DROP_FROM_CALLER.has(name)) headers[name] = value;
    headers["cf-connecting-ip"] = address;
    headers["x-forwarded-for"] = address;
    const toApp = http.request(
      { host: o.upstream.host, port: o.upstream.port, method: req.method, path: target.pathname + target.search, headers, agent: false },
      (fromApp) => {
        const answer: OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(fromApp.headers)) if (value !== undefined && !DROP_FROM_APP.has(name)) answer[name] = value;
        res.writeHead(fromApp.statusCode ?? 502, fromApp.statusMessage, answer);
        // pipeline ends or destroys both sides together: a browser that hangs up closes the app's side, an app that breaks mid-answer closes the browser's.
        pipeline(fromApp, res, () => {});
      },
    );
    res.on("close", () => {
      if (!res.writableFinished) toApp.destroy();
    });
    toApp.on("error", () => {
      req.unpipe(toApp);
      req.resume();
      if (res.headersSent) res.destroy();
      else sendPage(req, res, 503, o.pages.starting(), { "retry-after": "5" });
    });
    req.pipe(toApp);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: URL;
    try {
      if (!req.url?.startsWith("/")) return sendText(res, 400, "Bad request.");
      target = new URL(`http://pc${req.url}`);
    } catch {
      return sendText(res, 400, "Bad request.");
    }
    const path = target.pathname;
    const remote = remoteOf(req);
    const readOnly = req.method === "GET" || req.method === "HEAD";

    if (path === "/setup" || path.startsWith("/setup/")) {
      // Only a person at this PC, and only through a name of this PC. Anything else is a plain 404 that says nothing about setup.
      if (!isLoopback(remote) || !isThisPc(req.headers.host)) return sendText(res, 404, "Not found.");
      if (path === "/setup" || path === "/setup/") {
        if (!readOnly) return sendText(res, 405, "Method not allowed.", { allow: "GET, HEAD" });
        return sendPage(req, res, 200, o.pages.setup());
      }
      if (!(await o.api(req, res, path)) && !res.headersSent) sendText(res, 404, "Not found.");
      return;
    }

    if (path === "/guide" || path === "/guide/") {
      if (!readOnly) return sendText(res, 405, "Method not allowed.", { allow: "GET, HEAD" });
      let html: string;
      try {
        html = await o.pages.guide();
      } catch (e) {
        log(`front: the guide could not be read: ${redact(e instanceof Error ? e.message : String(e), [])}`);
        return sendText(res, 500, "The guide is not available right now.");
      }
      return sendPage(req, res, 200, html);
    }

    pass(req, res, target, remote);
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`front: error while answering a request: ${redact(e instanceof Error ? e.message : String(e), [])}`);
      if (!res.headersSent) sendText(res, 500, "Something went wrong.");
      else res.destroy();
    });
  });
}
