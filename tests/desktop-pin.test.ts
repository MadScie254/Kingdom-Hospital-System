import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

test("the pinned desktop download is the Electron the program is written for, with the hash its makers publish", () => {
  const { desktop } = read("installer/versions.json") as { desktop: { electron: string; file: string; sha256: string; size: number; urls: string[] } };
  const dev = read("package.json").devDependencies.electron;
  assert.equal(desktop.electron, dev, "installer/versions.json and the electron dev dependency must move together");
  assert.equal(read("node_modules/electron/package.json").version, desktop.electron);
  assert.equal(desktop.file, `electron-v${desktop.electron}-win32-x64.zip`);
  assert.equal(desktop.sha256, read("node_modules/electron/checksums.json")[desktop.file]);
  assert.ok(desktop.size > 100 * 1024 * 1024);
  assert.ok(desktop.urls.length >= 2, "a second address for when the first cannot be reached");
  for (const url of desktop.urls) assert.match(url, new RegExp(`^https://.*/${desktop.file.replace(/\./g, "\\.")}$`));
});
