/**
 * The desktop program of the hospital PC, "Kingdom Hospital.exe": one window onto the server that runs on this PC. It holds no data and no
 * password of its own; the services do the work, and keep doing it for phones and other computers when this window is closed.
 * Bundled into installer/stage/desktop-app and copied to the program's resources\app by the PC tool (lib/pc/desktop.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, net, session, shell, type WebContents } from "electron";
import { appUrl, classify, HOME, mayUse, portFrom, startPath, waitingPage } from "./rules";

const RETRY_MS = 2000;
/** About a minute of tries before the page says that something is wrong. */
const SLOW_AFTER = 30;

function readSettings(): string | null {
  try {
    return readFileSync(join(__dirname, "settings.json"), "utf8");
  } catch {
    return null;
  }
}

const port = portFrom(readSettings());
let win: BrowserWindow | null = null;
let waiting = false;

/** The front's answer about this PC, or null while nothing answers at all. */
async function frontStatus(): Promise<string | null> {
  try {
    const answer = await net.fetch(appUrl(port, "/setup/status"), { cache: "no-store", signal: AbortSignal.timeout(4000) });
    return answer.ok ? await answer.text() : "";
  } catch {
    return null;
  }
}

const show = (html: string) => win!.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

/** Shows the waiting page until the server answers, then the page asked for: the setup page on a PC that is not set up yet. */
async function openWhenReady(path?: string): Promise<void> {
  if (waiting || !win) return;
  waiting = true;
  try {
    let status = await frontStatus();
    if (status === null) {
      await show(waitingPage(false));
      for (let tries = 1; status === null; tries++) {
        await new Promise((done) => setTimeout(done, RETRY_MS));
        if (!win) return;
        if (tries === SLOW_AFTER) await show(waitingPage(true));
        status = await frontStatus();
      }
    }
    if (!win) return;
    // A failed load is answered by did-fail-load, which comes back here.
    await win.loadURL(appUrl(port, path ?? startPath(status))).catch(() => {});
    // The waiting page is not somewhere to go back to.
    win?.webContents.navigationHistory.clear();
  } finally {
    waiting = false;
  }
}

const go = (path: string) => void win?.loadURL(appUrl(port, path)).catch(() => {});

function menu(): Menu {
  const history = () => win?.webContents.navigationHistory;
  return Menu.buildFromTemplate([
    {
      label: "Hospital",
      submenu: [
        { label: "Home", accelerator: "Alt+Home", click: () => go(HOME) },
        { label: "Print…", accelerator: "CmdOrCtrl+P", click: () => win?.webContents.print() },
        { type: "separator" },
        { label: "Setup page", click: () => go("/setup") },
        { label: "Staff guide", click: () => go("/guide") },
        { type: "separator" },
        { label: "Close", role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Back", accelerator: "Alt+Left", click: () => history()?.canGoBack() && history()!.goBack() },
        { label: "Forward", accelerator: "Alt+Right", click: () => history()?.canGoForward() && history()!.goForward() },
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
  ]);
}

/** Every page and window stays on this PC's address; other links go to the browser. */
function guard(contents: WebContents): void {
  const stay = (event: { preventDefault: () => void }, url: string) => {
    const where = classify(url, port);
    if (where === "app") return;
    event.preventDefault();
    if (where === "outside") void shell.openExternal(url);
  };
  contents.on("will-navigate", (event) => stay(event, event.url));
  contents.on("will-redirect", (event) => stay(event, event.url));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const where = classify(url, port);
    if (where === "outside") void shell.openExternal(url);
    if (where === "app") void contents.loadURL(url);
    return { action: "deny" };
  });
  // Electron has no right-click menu of its own, and people paste with the mouse.
  contents.on("context-menu", (_event, at) => {
    const items: MenuItemConstructorOptions[] = at.isEditable
      ? [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" }]
      : at.selectionText.trim()
        ? [{ role: "copy" }]
        : [];
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    title: "Kingdom Hospital",
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: "#ffffff",
    icon: join(__dirname, "kingdom-hospital.ico"),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.once("ready-to-show", () => {
    win?.maximize();
    win?.show();
  });
  win.on("closed", () => (win = null));
  win.webContents.on("did-fail-load", (_event, code, _text, url, isMainFrame) => {
    // -3 is a load that was replaced by another one.
    if (isMainFrame && code !== -3 && classify(url, port) === "app") setTimeout(() => void openWhenReady(new URL(url).pathname), RETRY_MS);
  });
  win.webContents.on("render-process-gone", () => setTimeout(() => void openWhenReady(), RETRY_MS));
  void openWhenReady();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("web-contents-created", (_event, contents) => guard(contents));
  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => {
    app.setAppUserModelId("KingdomHospital.Desktop");
    session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, details) => answer(mayUse(permission, details.requestingUrl, port)));
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => mayUse(permission, origin, port));
    Menu.setApplicationMenu(menu());
    createWindow();
  });
}
