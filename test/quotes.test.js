// Turning CNBC's raw quotes into what the rest of the app reads.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { world, setClock } from "../test-support/fake-upstreams.mjs";
import { fetchChart, fetchQuotes } from "../lib/cnbc.js";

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

// ---------- volume so far against a normal day ----------
test("volume is compared with how much of the day has passed", async () => {
  const ratio = async (iso, pct) => {
    at(iso);
    return (await quote("KO", { pcttendayvol: pct })).volRatio;
  };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
  near(await ratio("2026-12-28T12:45:00-05:00", "0.5"), 1);
  near(await ratio("2026-12-24T11:15:00-05:00", "0.5"), 1); // halfway to a 1 pm close
  near(await ratio("2026-12-28T09:31:00-05:00", "0.01"), 0.2); // one minute in: no wild numbers
  near(await ratio("2026-12-28T18:00:00-05:00", "1.3"), 1.3);
  near(await ratio("2026-12-26T12:00:00-05:00", "1.3"), 1.3); // Saturday shows Thursday's day
  assert.equal(await ratio("2026-12-28T08:57:00-05:00", "0.012"), null, "before the open there is nothing to compare");
});

// ---------- growth ----------
test("expected growth comes with the fundamentals", async () => {
  const { fund } = await quote("KO", { eps: "4", feps: "5", revenuettm: "10B", fsales: "11,000,000,000.00" });
  assert.equal(fund.epsGrowth, 25);
  assert.ok(Math.abs(fund.revGrowth - 10) < 1e-9);
  const loss = await quote("KO", { eps: "-1", feps: "2", revenuettm: undefined, fsales: "11B" });
  assert.equal(loss.fund.epsGrowth, null);
  assert.equal(loss.fund.revGrowth, null);
});

// ---------- politeness ----------
test("no more than four charts are asked for at once, whichever job wants them", async () => {
  at("2026-12-28T11:00:00-05:00");
  const inner = globalThis.fetch;
  let open = 0, most = 0;
  globalThis.fetch = async (...args) => {
    most = Math.max(most, ++open);
    try {
      await new Promise((r) => setImmediate(r));
      return await inner(...args);
    } finally { open--; }
  };
  world.noChart.add("BAD");
  try {
    const all = await Promise.allSettled(["BAD", ...Array.from({ length: 19 }, (_, i) => `S${i}`)].map((s) => fetchChart(s)));
    assert.equal(all.filter((r) => r.status === "fulfilled").length, 19);
    assert.equal(most, 4);
  } finally { globalThis.fetch = inner; }
});
