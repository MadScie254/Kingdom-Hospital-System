import assert from "node:assert/strict";
import { test } from "node:test";
import { scrollFor, stepAt } from "../components/site/showcase-math";

// A section 2,800 px tall in an 800 px window leaves 2,000 px of travel. Seven services share it evenly.
const box = { height: 2800, viewport: 800, count: 7 };

test("the first service shows until the section has scrolled into place", () => {
  assert.equal(stepAt({ ...box, top: 400 }), 0);
  assert.equal(stepAt({ ...box, top: 0 }), 0);
});

test("each seventh of the travel shows the next service, and the last one holds at the end", () => {
  assert.equal(stepAt({ ...box, top: -286 }), 1);
  assert.equal(stepAt({ ...box, top: -1000 }), 3);
  assert.equal(stepAt({ ...box, top: -2000 }), 6);
  assert.equal(stepAt({ ...box, top: -5000 }), 6);
});

test("a section no taller than the window shows the first service", () => {
  assert.equal(stepAt({ ...box, height: 800, top: -200 }), 0);
});

test("choosing a service scrolls to the middle of its share, so the scroll agrees with the choice", () => {
  for (let i = 0; i < box.count; i++) {
    const down = scrollFor({ ...box, index: i });
    assert.equal(stepAt({ ...box, top: -down }), i);
  }
});
