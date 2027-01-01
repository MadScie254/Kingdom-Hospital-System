import { test } from "node:test";
import assert from "node:assert/strict";
import { appUrl, classify, mayUse, portFrom, startPath, waitingPage } from "../lib/desktop/rules";

test("the program opens this PC's own address", () => {
  assert.equal(appUrl(80), "http://localhost/");
  assert.equal(appUrl(8080), "http://localhost:8080/");
  assert.equal(appUrl(8080, "/setup"), "http://localhost:8080/setup");
});

test("the port comes from the settings the installer wrote, and 80 when there is none", () => {
  assert.equal(portFrom('{"port":8080}'), 8080);
  for (const bad of [null, "", "not json", "{}", '{"port":"8080"}', '{"port":0}', '{"port":70000}', '{"port":80.5}', "null"]) assert.equal(portFrom(bad), 80, String(bad));
});

test("only this PC's own address is shown inside the program", () => {
  for (const url of ["http://localhost/", "http://localhost:80/patients", "http://127.0.0.1/setup", "http://[::1]/guide", "blob:http://localhost/8a1f"]) {
    assert.equal(classify(url, 80), "app", url);
  }
  assert.equal(classify("http://localhost:8080/billing", 8080), "app");
});

test("other sites, mail and phone links open outside", () => {
  for (const url of ["https://maps.google.com/?q=webuye", "http://192.168.1.20/", "http://localhost.evil.example/", "http://localhost@evil.example/", "mailto:info@example.org", "tel:+254700000000", "http://localhost:3811/", "https://localhost/"]) {
    assert.equal(classify(url, 80), "outside", url);
  }
});

test("anything else is refused", () => {
  for (const url of ["file:///C:/Windows/win.ini", "javascript:alert(1)", "data:text/html,hi", "about:blank", "ms-settings:", "blob:https://evil.example/1", "", "not a url"]) {
    assert.equal(classify(url, 80), "refused", url);
  }
});

test("a page of this PC may copy to the clipboard; nothing else is granted", () => {
  assert.equal(mayUse("clipboard-sanitized-write", "http://localhost/staff", 80), true);
  assert.equal(mayUse("clipboard-sanitized-write", "https://evil.example/", 80), false);
  for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "openExternal", "fileSystem"]) {
    assert.equal(mayUse(permission, "http://localhost/", 80), false, permission);
  }
});

test("the program opens at sign-in, or at the setup page on a PC with no web-app login yet", () => {
  assert.equal(startPath('{"configured":false,"cloudHost":null}'), "/setup");
  // Sign-in sends someone who is already signed in straight into the system.
  assert.equal(startPath('{"configured":true,"cloudHost":"ep-x.neon.tech"}'), "/login");
  // An answer that cannot be read must not push a working PC to the setup page.
  assert.equal(startPath("Not found."), "/login");
  assert.equal(startPath(""), "/login");
});

test("the waiting page says what is happening, and what to do when it takes too long", () => {
  const first = waitingPage(false);
  assert.match(first, /starting up/);
  assert.doesNotMatch(first, /Restart this PC/);
  assert.match(waitingPage(true), /Restart this PC/);
  assert.match(waitingPage(true), /Collect diagnostics/);
  // Shown from memory, so it may load nothing from anywhere.
  for (const page of [first, waitingPage(true)]) assert.doesNotMatch(page, /<script|src=|href=|url\(/i);
});
