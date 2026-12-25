import { test } from "node:test";
import assert from "node:assert/strict";

import { marketLabel, feedLine, notLoaded } from "../public/status.js";

test("the market is open or closed only when the server says so", () => {
  assert.equal(marketLabel({ usOpen: true }), "US market open");
  assert.equal(marketLabel({ usOpen: false }), "US market closed");
  for (const missing of [undefined, null, {}]) assert.equal(marketLabel(missing), "—");
});

const loaded = { updatedAt: Date.now() - 3 * 3600e3, origin: "github" };
const empty = { updatedAt: null, origin: null };

test("a watcher's title line gives the age of its data, and says when the refresh fails", () => {
  assert.equal(feedLine(loaded, "ok", "watcher"), "updated 3h ago · cloud watcher");
  assert.equal(feedLine(loaded, "error", "watcher"), "updated 3h ago · cloud watcher · refresh failing");
  assert.equal(feedLine({ ...loaded, origin: "local" }, "ok", "watcher"), "updated 3h ago · local");
});

test("without data, it says whether the feed is loading, failing or missing", () => {
  assert.equal(feedLine(empty, "pending", "radar"), "loading…");
  assert.equal(feedLine(empty, "error", "radar"), "could not be loaded");
  assert.equal(feedLine({ ...empty, origin: "absent" }, "degraded", "radar"), "radar has not run yet");
});

test("only a feed that never loaded has something to explain", () => {
  assert.equal(notLoaded(empty, "error"), "Could not load this feed. The server will try again.");
  assert.equal(notLoaded(empty, "pending"), "Loading…");
  for (const status of ["ok", "error"]) assert.equal(notLoaded(loaded, status), "");
  for (const status of ["degraded", undefined]) assert.equal(notLoaded(empty, status), "");
});
