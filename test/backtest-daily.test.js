// One backtest on 30 stocks is mostly luck. These tests cover how the stocks are
// drawn, how the spread of many runs is reported, and how the day's prices are kept.
import { test } from "node:test";
import assert from "node:assert/strict";

import { runBacktest, runSamples } from "../lib/backtest.js";
import { DailyBacktest } from "../lib/backtest-daily.js";
import { draw, seeded } from "../lib/sampling.js";

const DAY = 864e5;
const END = Date.parse("2026-12-23T05:00:00Z"); // midnight in New York
// Each name gets its own steady growth and wobble, so runs on different names differ.
function bars(name, n = 260) {
  const k = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);
  return Array.from({ length: n }, (_, i) => ({
    t: END - (n - 1 - i) * DAY,
    c: 50 + (k % 90) + i * ((k % 13) - 4) * 0.03 + Math.sin(i / (3 + (k % 5))) * 3,
    v: 1e6,
  }));
}
const names = Array.from({ length: 120 }, (_, i) => `N${String(i).padStart(3, "0")}`);
const books = names.slice(0, 12).map((symbol) => ({ symbol, name: symbol, bars: bars(symbol) }));

// ---------- drawing by lot ----------
test("a draw depends on its seed, not on the order the names come in", () => {
  const a = draw(names, 30, seeded(20261224));
  assert.deepEqual(draw([...names].reverse(), 30, seeded(20261224)), a);
  assert.notDeepEqual(draw(names, 30, seeded(20261225)), a);
  assert.equal(new Set(a).size, 30, "no name twice");
  assert.equal(draw(names.slice(0, 5), 30, seeded(1)).length, 5);
});

test("every name has the same chance of being drawn", () => {
  const times = Object.fromEntries(names.map((n) => [n, 0]));
  for (let seed = 1; seed <= 2000; seed++) for (const n of draw(names, 30, seeded(seed))) times[n]++;
  for (const [n, count] of Object.entries(times)) assert.ok(Math.abs(count - 500) < 100, `${n} was drawn ${count} times`);
});

// ---------- many samples ----------
test("samples report the median and the range against SPY", async () => {
  const SPY = bars("SPY");
  const r = await runSamples({ books, benchmarkBars: SPY, seed: 7, count: 5, size: 4 });

  const random = seeded(7);
  const one = Array.from({ length: 5 }, () => draw(books.map((b) => b.symbol), 4, random))
    .map((pick) => runBacktest({ symbols: books.filter((b) => pick.includes(b.symbol)), benchmarkBars: SPY }));
  const sorted = (key) => one.map(key).sort((a, b) => a - b);
  const vs = sorted((x) => x.vsBenchmarkPct);
  assert.deepEqual(r.samples, {
    count: 5, size: 4, pool: 12, seed: 7,
    beat: vs.filter((x) => x > 0).length,
    medianReturnPct: sorted((x) => x.metrics.totalReturnPct)[2],
    medianVsSpyPct: vs[2], minVsSpyPct: vs[0], maxVsSpyPct: vs[4],
  });
  assert.equal(r.warning, null);
  assert.deepEqual(r.metrics, one[0].metrics, "the run shown in full is the first sample");
  assert.deepEqual(r.equityHistory, one[0].equityHistory);
});

test("the server can answer other requests while samples run", async () => {
  let turns = 0;
  const timer = setInterval(() => turns++, 0);
  await runSamples({ books, benchmarkBars: bars("SPY"), seed: 7, count: 5, size: 4 });
  clearInterval(timer);
  assert.ok(turns >= 10, `${turns} turns`);
});

// ---------- one pool a day ----------
const NOW = Date.parse("2026-12-24T12:00:00-05:00"); // the last finished session is the 23rd
function daily(over = {}) {
  const asked = [];
  const job = new DailyBacktest({
    names: () => ["SPY", ...names],
    fetchBars: async (symbol) => {
      asked.push(symbol);
      return over.fetchBars ? over.fetchBars(symbol, asked) : bars(symbol);
    },
    pauseMs: 0,
  });
  return { job, asked };
}

test("the day's prices are fetched once and shared by all risk levels", async () => {
  const { job, asked } = daily();
  const [high, again] = await Promise.all([job.run("high", NOW), job.run("high", NOW)]);
  assert.equal(high.samples.pool, 90);
  assert.equal(high.samples.size, 30);
  assert.ok(high.samples.count >= 10);
  assert.equal(high.samples.seed, 20261223);
  assert.deepEqual(again.samples, high.samples);
  assert.equal(asked.length, 91);
  assert.equal(asked.filter((s) => s === "SPY").length, 1, "SPY is the yardstick, never one of the stocks");
  assert.equal((await job.run("low", NOW + 36e5)).risk, "low");
  assert.equal(asked.length, 91);
  const first = asked.splice(0);

  await job.run("high", Date.parse("2026-12-24T18:00:00-05:00"));
  assert.equal(asked.length, 91, "the next session has its own draw");
  assert.notDeepEqual(new Set(asked), new Set(first));
});

test("the session still in progress is left out", async () => {
  const { job } = daily({ fetchBars: (s) => [...bars(s), { t: END + DAY, c: 9999, v: 1 }] });
  assert.equal((await job.run("high", NOW)).to, END);
});

test("a failed SPY chart is asked for twice, then said plainly, and not kept", async () => {
  let down = 1;
  const { job, asked } = daily({ fetchBars: (s) => {
    if (s === "SPY" && down-- > 0) throw new Error("timeout");
    return bars(s);
  } });
  assert.equal((await job.run("high", NOW)).warning, null, "one failure is made up for");

  const other = daily({ fetchBars: (s) => {
    if (s === "SPY" && down) throw new Error("timeout");
    return bars(s);
  } });
  down = true;
  const r = await other.job.run("high", NOW);
  assert.match(r.warning, /SPY/);
  assert.equal(r.vsBenchmarkPct, null);
  assert.equal(r.samples, null);
  down = false;
  other.asked.length = 0;
  assert.equal((await other.job.run("high", NOW)).warning, null);
  assert.deepEqual(other.asked, ["SPY"], "the other 90 are kept");
  assert.ok(asked.length > 0);
});

test("too few price charts is an error, not a verdict", async () => {
  const { job } = daily({ fetchBars: (s) => {
    if (s > "N020" && s !== "SPY") throw new Error("timeout");
    return bars(s);
  } });
  await assert.rejects(job.run("high", NOW), /price history/);
});

test("no pool is drawn before the index lists have loaded", async () => {
  const job = new DailyBacktest({ names: () => names, fetchBars: async (s) => bars(s), minNames: 1000 });
  await assert.rejects(job.run("high", NOW), /lists/);
});
