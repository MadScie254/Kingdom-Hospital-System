import { readFile } from "node:fs/promises";
import { ONLINE_URL } from "../offline/mode";

/**
 * The three pages the PC's front serves itself, outside the app: the setup page, the staff guide and the "starting up" page. They are plain
 * HTML with one inline style and one inline script and nothing from outside, so they work with no internet and while the app is down. The
 * front gives them a strict content policy that names the style and the script by their hash, so they carry no inline attribute (no style="",
 * no onclick=) and put answers on the page as text, never as HTML.
 */

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const BLUE = "#0A6AE0";

const SHARED_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 18px/1.55 system-ui, "Segoe UI", Arial, sans-serif; color: #14304f; background: #fff; }
  main { max-width: 42rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
  h1 { color: ${BLUE}; font-size: 1.6rem; line-height: 1.25; margin: 0 0 .75rem; }
  h2 { font-size: 1.15rem; margin: 2rem 0 .25rem; }
  p { margin: .5rem 0; }
  .hint { color: #4a5f78; font-size: .9rem; }
`;

const page = (title: string, style: string, body: string, head = ""): string =>
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head}<title>${escapeHtml(title)}</title>
<style>${SHARED_STYLE}${style}</style>
</head>
<body>
${body}
</body>
</html>
`;

export function startingPageHtml(): string {
  return page(
    "Kingdom Hospital: starting",
    "main { text-align: center; padding-top: 18vh; }",
    `<main>
<h1>The hospital system is starting up</h1>
<p>This takes about a minute after the PC has been switched on. This page tries again by itself every few seconds.</p>
<p class="hint">If it is still here after five minutes, tell the person who looks after this PC.</p>
</main>`,
    `<meta http-equiv="refresh" content="5">\n`,
  );
}

/** Reads the staff guide and puts the PC's addresses in. `__ADDRESS__` becomes the addresses joined with "or", escaped for HTML. */
export async function guideHtml(file: string, addresses: string[]): Promise<string> {
  const template = await readFile(file, "utf8");
  const where = addresses.length ? addresses.map(escapeHtml).join(" or ") : "the address of this PC";
  return template.split("__ADDRESS__").join(where);
}

const SETUP_STYLE = `
  label { display: block; font-weight: 600; margin: 1.25rem 0 .25rem; }
  input[type=password], input[type=text] { width: 100%; font: inherit; padding: .6rem .7rem; border: 2px solid #9db2cc; border-radius: 8px; color: inherit; background: #fff; }
  input:focus-visible, button:focus-visible { outline: 3px solid ${BLUE}; outline-offset: 2px; }
  .show { display: flex; gap: .5rem; align-items: center; font-weight: 400; margin: .5rem 0 0; }
  .buttons { display: flex; flex-wrap: wrap; gap: .75rem; margin: 1.5rem 0 .5rem; }
  button { font: inherit; font-weight: 600; padding: .65rem 1.3rem; border-radius: 8px; border: 2px solid ${BLUE}; background: #fff; color: ${BLUE}; cursor: pointer; }
  button.primary { background: ${BLUE}; color: #fff; }
  button:disabled { opacity: .55; cursor: wait; }
  #result { min-height: 2.5rem; margin: .75rem 0; padding: .6rem .8rem; border-radius: 8px; border: 2px solid transparent; }
  #result.good { border-color: #1b7f3b; background: #eaf7ee; }
  #result.bad { border-color: #b3261e; background: #fdeceb; }
  #result.wait { border-color: #9db2cc; background: #f2f6fb; }
  .note { border-left: 6px solid ${BLUE}; background: #f2f6fb; padding: .75rem 1rem; margin: 2rem 0 1rem; border-radius: 0 8px 8px 0; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .35rem 1rem; margin: .5rem 0; }
  dt { font-weight: 600; }
  dd { margin: 0; }
  #problem { color: #b3261e; }
`;

const SETUP_SCRIPT = `
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var busy = false;

  function say(text, kind) {
    var box = $("result");
    box.textContent = text;
    box.className = kind || "";
  }
  function lock(on) {
    busy = on;
    $("check").disabled = on;
    $("save").disabled = on;
  }
  function post(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "kh" },
      body: JSON.stringify(body),
      cache: "no-store"
    }).then(function (r) { return r.json(); });
  }
  function values() {
    return { cloudUrl: $("login").value.trim(), webUrl: $("web").value.trim() };
  }
  function run(path, working, done) {
    if (busy) { return; }
    lock(true);
    say(working, "wait");
    post(path, values()).then(function (answer) {
      if (answer && answer.ok) { say(done(answer), "good"); }
      else { say((answer && answer.message) || "That did not work. Try again.", "bad"); }
    }).catch(function () {
      say("This page could not reach the setup service on the PC. Reload the page and try again.", "bad");
    }).then(function () {
      lock(false);
      refresh();
    });
  }

  function stateText(s) {
    if (!s.configured) { return "Not connected to the web app yet."; }
    if (s.mode === "offline") { return "The internet is down. This PC is working on its own."; }
    if (s.mode === "returning") { return "The internet is back. This PC is sending its work to the web app."; }
    if (s.mode === null) { return "Waiting for the PC's own database."; }
    return s.copiedAt ? "Following the web app." : "Making the first copy. This can take several minutes.";
  }
  function refresh() {
    fetch("/setup/status", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (s) {
      $("host").textContent = s.cloudHost || "Nothing yet";
      $("state").textContent = stateText(s);
      $("copied").textContent = s.copiedAt ? new Date(s.copiedAt).toLocaleString() : "Not yet";
      $("problem").textContent = s.error || "";
    }).catch(function () {
      $("state").textContent = "This page cannot reach the PC right now.";
    });
  }

  $("show").addEventListener("change", function () {
    $("login").type = $("show").checked ? "text" : "password";
  });
  $("check").addEventListener("click", function () {
    run("/setup/check", "Checking the login...", function (a) {
      return "The login works. It signs in as " + a.role + " on PostgreSQL " + a.server + ". Nothing has been saved yet.";
    });
  });
  $("save").addEventListener("click", function () {
    run("/setup/save", "Checking and saving...", function () {
      $("login").value = "";
      return "Saved. The PC is now making its first copy. This can take several minutes. The table below shows how far it has got.";
    });
  });
  refresh();
  setInterval(refresh, 3000);
})();
`;

/** The setup page: the cloud login in, the web app's address, a check, a save, and what the PC is doing. */
export function setupPageHtml(): string {
  return page(
    "Kingdom Hospital: set up this PC",
    SETUP_STYLE,
    `<main>
<h1>Set up the offline hospital system on this PC</h1>
<p>This PC keeps its own copy of the hospital's data. When the internet goes down it takes over, so the hospital keeps working. When the internet is back it sends the work it did to the online hospital system (the web app). This page connects the PC to the web app. You do it once.</p>

<label for="login">The web app's database login</label>
<input id="login" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste the login here">
<label class="show" for="show"><input id="show" type="checkbox"> Show what I typed</label>
<p class="hint">The person who looks after the web app's database gives you this: one long line that starts with postgresql://. It is a secret. It stays on this PC, and this page never shows it again.</p>

<label for="web">The web app's address</label>
<input id="web" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(ONLINE_URL)}">
<p class="hint">The PC opens this address every half minute to find out whether the internet and the web app are working.</p>

<div class="buttons">
<button id="check" type="button">Check</button>
<button id="save" type="button" class="primary">Save and copy</button>
</div>
<p id="result" role="status" aria-live="polite"></p>

<div class="note">
<p><strong>Before you press Save and copy.</strong> The first copy sets aside blocks of numbers for this PC, so it can go on numbering patients, invoices and cash-ups while the internet is down. In the web app, the next patient number jumps by 200, the next invoice number by 1000 and the next cash-up number by 100, once. Nothing is lost. There are only gaps in the numbers.</p>
</div>

<h2>What the PC is doing</h2>
<dl>
<dt>Connected to</dt><dd id="host">Nothing yet</dd>
<dt>State</dt><dd id="state">Looking...</dd>
<dt>Last copy</dt><dd id="copied">Not yet</dd>
</dl>
<p id="problem" role="alert"></p>
<p class="hint">Staff guide for this PC: <a href="/guide">/guide</a>. It also works from other computers and phones on this network.</p>
</main>
<script>${SETUP_SCRIPT}</script>`,
  );
}
