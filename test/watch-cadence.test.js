import test from "node:test";
import assert from "node:assert/strict";
import { cadence } from "../lib/djt/cadence.js";

const HOUR = 3.6e6;
const start = Date.UTC(2026, 11, 1);

test("the gaps between runs give the median, the longest and the rate", () => {
  // Gaps of 1, 2, 9 and 12 hours, given out of order.
  const c = cadence([12, 0, 24, 1, 3].map((h) => start + h * HOUR));
  assert.deepEqual(c, { since: start, until: start + 24 * HOUR, runs: 5, perDay: 4, medianGapMin: 330, longestGapMin: 720 });
});

test("an odd number of gaps has a middle one", () => {
  assert.equal(cadence([0, 1, 3, 12].map((h) => start + h * HOUR)).medianGapMin, 120);
});

test("one run has no gap to measure", () => {
  assert.equal(cadence([start]), null);
  assert.equal(cadence([]), null);
});
