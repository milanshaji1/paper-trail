// Every scanned stock needs a daily chart before it can be rated. That is about 1,500
// requests, so these tests cover asking for each one no more often than needed, and
// keeping the answer right as the price moves in between.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { setClock } from "../test-support/fake-upstreams.mjs";
import { ChartStore, technicals } from "../lib/charts.js";
import { limiter } from "../lib/limiter.js";
import { lastFinishedSession, previousSession } from "../lib/session.js";

const names = Array.from({ length: 60 }, (_, i) => `N${i}`);
const quotes = names.map((symbol) => ({ symbol }));
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "charts-")), "charts.json");

// 251 closes that rise and wobble, up to and including `last`.
const CLOSES = Array.from({ length: 251 }, (_, i) => 80 + i / 10 + 2 * Math.sin(i));
function barsUpTo(last) {
  const dates = [last];
  while (dates.length < CLOSES.length) dates.push(previousSession(dates.at(-1)));
  return dates.reverse().map((date, i) => ({ t: Date.parse(`${date}T05:00:00Z`), c: CLOSES[i] }));
}

// A store whose source always has the last finished session, unless a test says otherwise.
let down, published;
function open(file = tmpFile()) {
  const asked = [];
  const store = new ChartStore({
    file, pauseMs: 0,
    fetch: async (symbol) => {
      asked.push(symbol);
      if (down(symbol)) throw new Error("timeout");
      return { points: barsUpTo(published ?? lastFinishedSession()) };
    },
  });
  const run = async (qs = quotes) => {
    asked.length = 0;
    await store.update(qs);
    return asked.filter((s) => s !== "SPY");
  };
  return { store, file, asked, run };
}
beforeEach(() => { down = () => false; published = null; });
after(() => setClock(null));
const at = (iso) => setClock(Date.parse(iso));

// ---------- asking ----------
test("each stock is charted once after each close", async () => {
  const { store, run } = open();
  at("2026-12-23T11:00:00-05:00");
  assert.equal((await run()).length, 60);
  assert.ok(store.read(quotes[1]).rsi > 0);
  assert.equal((await run()).length, 0);
  at("2026-12-24T11:00:00-05:00");
  assert.equal((await run()).length, 60, "the 23rd has finished");
  at("2026-12-24T13:30:00-05:00");
  assert.equal((await run()).length, 0, "too soon after the 1 pm close");
  at("2026-12-24T14:05:00-05:00");
  assert.equal((await run()).length, 60);
  at("2026-12-27T20:00:00-05:00");
  assert.equal((await run()).length, 0, "a long weekend");
});

test("a restart uses the saved charts, and a damaged file only means asking again", async () => {
  at("2026-12-23T11:00:00-05:00");
  const first = open();
  await first.run();
  const again = open(first.file);
  assert.deepEqual(again.store.read(quotes[7]), first.store.read(quotes[7]));
  assert.equal((await again.run()).length, 0);
  fs.writeFileSync(first.file, '{"N0":');
  const damaged = open(first.file);
  assert.equal(damaged.store.read(quotes[7]), null);
  assert.equal((await damaged.run()).length, 60);
});

test("a source that is down is left alone, and the next run asks only for the rest", async () => {
  at("2026-12-23T11:00:00-05:00");
  const { run } = open();
  let served = 0;
  down = (s) => s !== "SPY" && ++served > 25;
  const first = await run();
  assert.ok(first.length < 40, `${first.length} requests`);
  down = () => false;
  const second = await run();
  assert.equal(second.length, 60 - 25);
  assert.equal(new Set([...second, ...first.slice(0, 25)]).size, 60);
});

test("stocks that never have a chart do not keep the others from being asked for", async () => {
  at("2026-12-23T11:00:00-05:00");
  const { run } = open();
  const broken = new Set(names.slice(0, 20));
  down = (s) => broken.has(s);
  const asked = [...(await run()), ...(await run()), ...(await run())];
  assert.deepEqual(names.filter((s) => !asked.includes(s)), []);
});

test("nothing is asked for until the source has the new day", async () => {
  at("2026-12-23T18:00:00-05:00");
  const { run, asked } = open();
  published = "2026-12-22";
  assert.deepEqual(await run(), []);
  assert.deepEqual(asked, ["SPY"]);
  published = null;
  assert.equal((await run()).length, 60);
});

test("a chart more than one session old is not used", async () => {
  at("2026-12-22T11:00:00-05:00"); // covers the 21st
  const { store, run } = open();
  await run();
  at("2026-12-23T11:00:00-05:00");
  assert.ok(store.read(quotes[1]), "one session behind is fine until the new chart is in");
  at("2026-12-24T11:00:00-05:00");
  assert.equal(store.read(quotes[1]), null);
});

test("a chart on an old price scale is not used, and is fetched again", async () => {
  at("2026-12-23T11:00:00-05:00");
  const { store, run } = open();
  await run();
  const split = { symbol: "N3", lastClose: { date: "2026-12-22", close: CLOSES.at(-1) / 10 } };
  assert.equal(store.read(split), null);
  assert.deepEqual(await run([...quotes.filter((q) => q.symbol !== "N3"), split]), ["N3"]);
});

// ---------- the price since the chart ----------
test("the live price counts as today's close", async () => {
  at("2026-12-23T08:00:00-05:00");
  const { store, run } = open();
  await run();
  const last = { date: "2026-12-22", close: CLOSES.at(-1) };
  const before = { symbol: "N1", price: last.close, tradedToday: false, lastClose: last };
  assert.deepEqual(store.read(before), technicals(CLOSES));

  at("2026-12-23T11:00:00-05:00");
  const live = { ...before, price: 110, tradedToday: true };
  assert.deepEqual(store.read(live), technicals([...CLOSES, 110]));
  assert.ok(store.read(live).rsi > store.read(before).rsi + 5);

  // That evening, before the new chart is in, the quote carries the official close.
  at("2026-12-24T08:00:00-05:00");
  const next = { symbol: "N1", price: 111, tradedToday: false, lastClose: { date: "2026-12-23", close: 111 } };
  assert.deepEqual(store.read(next), technicals([...CLOSES, 111]));
});

test("a chart fetched during the day already has today's bar, which follows the price", async () => {
  at("2026-12-23T11:00:00-05:00");
  published = "2026-12-23";
  const { store, run } = open();
  await run();
  const live = { symbol: "N1", price: 110, tradedToday: true, lastClose: { date: "2026-12-22", close: CLOSES.at(-2) } };
  assert.deepEqual(store.read(live), technicals([...CLOSES.slice(0, -1), 110]));
});

// ---------- taking turns ----------
test("a limiter keeps jobs in line, and a failed job lets the next one through", async () => {
  const one = limiter(1);
  const log = [];
  const job = (name, fail) => one(async () => {
    log.push(`${name} starts`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`${name} ends`);
    if (fail) throw new Error("no");
    return name;
  });
  const results = await Promise.allSettled([job("a", true), job("b"), job("c")]);
  assert.deepEqual(results.map((r) => r.value ?? r.status), ["rejected", "b", "c"]);
  assert.deepEqual(log, ["a starts", "a ends", "b starts", "b ends", "c starts", "c ends"]);
});
