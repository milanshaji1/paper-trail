// Turning CNBC's raw quotes into what the rest of the app reads.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { world, setClock } from "../test-support/fake-upstreams.mjs";
import { fetchQuotes } from "../lib/cnbc.js";

const at = (iso) => setClock(Date.parse(iso));
const quote = async (symbol, raw) => {
  world.quote[symbol] = raw;
  return (await fetchQuotes([symbol]))[0];
};
beforeEach(() => setClock(null));

// ---------- the last official close, with its date ----------
// Walmart around its 3-for-1 split on Monday 26 February 2024, as CNBC showed it.
test("with New York shut, the last price is the close of the day it carries", async () => {
  at("2024-02-25T09:21:33-05:00"); // Sunday
  const sunday = await quote("WMT", { last: "175.56", previous_day_closing: "175.41", last_time: "2024-02-23" });
  assert.deepEqual(sunday.lastClose, { date: "2024-02-23", close: 175.56 });

  at("2024-02-26T07:41:22-05:00"); // Monday before the open, already restated
  const monday = await quote("WMT", { last: "58.52", previous_day_closing: "58.47", last_time: "2024-02-23" });
  assert.deepEqual(monday.lastClose, { date: "2024-02-23", close: 58.52 });
});

test("while New York trades, the previous close belongs to the session before", async () => {
  at("2024-02-26T12:29:17-05:00");
  const midday = await quote("WMT", { last: "59.76", previous_day_closing: "58.52", last_time: "2024-02-26T12:28:41.000-0500" });
  assert.deepEqual(midday.lastClose, { date: "2024-02-23", close: 58.52 });
});

test("after the close, a live timestamp does not date the previous close", async () => {
  // CNBC moves previous_day_closing forward at some point in the evening.
  at("2026-12-28T18:00:00-05:00");
  const evening = await quote("KO", { last: "94", previous_day_closing: "94", last_time: "2026-12-28T16:00:03.000-0500" });
  assert.equal(evening.lastClose, null);
});
