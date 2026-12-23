import assert from "node:assert/strict";
import { test } from "node:test";
import { canOpen, ROLES } from "../lib/access";
import { commandsFor } from "../lib/palette";

const patients = [
  { id: 1, name: "Mary Wanjiku", mrn: "KH-0001", phone: "0712 345 678" },
  { id: 2, name: "John Wafula", mrn: "KH-0002", phone: "0722 000 111" },
];

const labels = (role: (typeof ROLES)[number], q: string) => commandsFor(role, patients, q).map((c) => c.label);

test("with nothing typed it offers the things to do and the main screens, but no patients", () => {
  const list = commandsFor("admin", patients, "");
  assert.deepEqual(list.filter((c) => c.group === "Do").map((c) => c.href), ["/patients/new", "/appointments", "/billing/new"]);
  assert.ok(list.some((c) => c.group === "Go to" && c.href === "/dashboard"));
  assert.equal(list.filter((c) => c.group === "Patients").length, 0);
});

test("a name, a file number or a phone number finds the patient first", () => {
  assert.equal(commandsFor("admin", patients, "wafu")[0].href, "/patients/2");
  assert.equal(commandsFor("admin", patients, "kh-0001")[0].label, "Mary Wanjiku");
  assert.equal(commandsFor("admin", patients, "0712345")[0].label, "Mary Wanjiku");
  assert.equal(commandsFor("admin", patients, "m").filter((c) => c.group === "Patients").length, 0, "one letter is too little to search patients");
});

test("typing finds a screen by any word in its name or its section", () => {
  assert.equal(commandsFor("admin", patients, "cash")[0].href, "/billing/cash-up");
  assert.equal(commandsFor("admin", patients, "new inv")[0].href, "/billing/new");
  assert.ok(labels("admin", "lab results").includes("Results and analysis"), "the section name counts too");
});

test("a screen is offered once, even when it is both a thing to do and a page", () => {
  const hrefs = commandsFor("admin", patients, "new").map((c) => c.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
});

test("nobody is offered anything their role cannot open", () => {
  for (const role of ROLES) {
    for (const q of ["", "a", "new", "bill", "pat", "wa"]) {
      for (const c of commandsFor(role, patients, q)) assert.ok(canOpen(role, c.href), `${role} was offered ${c.href} for "${q}"`);
    }
  }
  assert.ok(!labels("accounts", "").includes("Register patient"));
  assert.equal(commandsFor("pharmacy", patients, "wafula").filter((c) => c.group === "Patients").length, 0, "pharmacy cannot open a patient's file, so is not offered one");
});

test("something that matches nothing gives an empty list", () => {
  assert.deepEqual(commandsFor("admin", patients, "zzzz qqq"), []);
});

test("two letters match names only, so a section's name does not drag in unrelated screens", () => {
  assert.ok(!labels("admin", "wa").includes("Ambulance"), '"wa" is in "Diagnostics and wards" but not in "Ambulance"');
  assert.ok(labels("admin", "ward").includes("Ambulance"), "a whole word of the section still finds it");
});
