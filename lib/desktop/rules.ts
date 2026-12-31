/**
 * The decisions of the desktop program, kept apart from Electron so they can be tested: which address it opens, what may be shown inside it,
 * and what it shows while the server on this PC is not answering yet. The window itself is lib/desktop/main.ts.
 */

export type Where = "app" | "outside" | "refused";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export const appUrl = (port: number, path = "/"): string => `http://localhost${port === 80 ? "" : `:${port}`}${path}`;

/** The port in the settings file the installer writes beside the program. 80 when it is missing or damaged. */
export function portFrom(text: string | null): number {
  try {
    const port = (JSON.parse(text ?? "") as { port?: unknown } | null)?.port;
    if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) return port;
  } catch {
    // damaged: the usual port
  }
  return 80;
}

/** `app`: this PC's hospital system. `outside`: a web, mail or phone link, for the browser. `refused`: anything else. */
export function classify(url: string, port: number): Where {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "refused";
  }
  // A file the page made itself (an export) has an address of the form blob:http://localhost/…
  if (u.protocol === "blob:") return u.origin !== "null" && classify(u.origin, port) === "app" ? "app" : "refused";
  if (u.protocol === "mailto:" || u.protocol === "tel:") return "outside";
  if (u.protocol !== "http:" && u.protocol !== "https:") return "refused";
  return u.protocol === "http:" && LOOPBACK.includes(u.hostname) && Number(u.port || 80) === port ? "app" : "outside";
}

/** The pages copy links and short texts for staff. Nothing else a browser can ask for is needed. */
export const mayUse = (permission: string, url: string, port: number): boolean => permission === "clipboard-sanitized-write" && classify(url, port) === "app";

/** The portal's sign-in page, which sends someone who is already signed in straight into the system. */
export const HOME = "/login";

/** Where the program opens, from the answer of GET /setup/status: the setup page only when it clearly says there is no web-app login yet. */
export function startPath(statusText: string): string {
  try {
    if ((JSON.parse(statusText) as { configured?: unknown } | null)?.configured === false) return "/setup";
  } catch {
    // an answer that cannot be read: the usual page
  }
  return HOME;
}

/** Shown from memory while nothing answers, so it loads nothing. `slow` after a minute of trying. */
export function waitingPage(slow: boolean): string {
  const help = slow
    ? `<p><strong>This is taking longer than usual.</strong> Restart this PC. If it still does not open, open the Start menu, right-click <em>Collect diagnostics</em>, choose <em>Run as administrator</em>, and send that file to the person who looks after this PC.</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Kingdom Hospital</title>
<style>
  body { margin: 0; font: 16px/1.6 "Segoe UI", system-ui, sans-serif; color: #0f172a; background: #fff; }
  main { max-width: 34rem; margin: 0 auto; padding: 22vh 1.5rem 0; text-align: center; }
  h1 { font-size: 1.5rem; margin: 0 0 .5rem; }
  p { color: #475569; }
</style>
</head>
<body>
<main>
<h1>The hospital system is starting up</h1>
<p>This takes about a minute after the PC has been switched on. The program keeps trying by itself.</p>
${help}
</main>
</body>
</html>
`;
}
