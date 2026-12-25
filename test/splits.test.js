// A split changes the share count and the price together, so it must never look
// like a gain or a loss. The Walmart numbers are what CNBC showed around its
// 3-for-1 split on Monday 26 February 2024.
import { test } from "node:test";
import assert from "node:assert/strict";

import { splitRatio, settleSplit, isDoubtful } from "../lib/splits.js";
import { PaperEngine } from "../lib/paper.js";
import { MomentumEngine } from "../lib/momentum.js";

const close = (date, price) => ({ date, close: price });

// ---------- telling a split from a price move ----------
test("the same day's close at a third of the price is a 3-for-1 split", () => {
  // Friday's close as shown on Sunday, then as shown on Monday morning.
  assert.equal(splitRatio(close("2024-02-23", 175.56), close("2024-02-23", 58.52)), 3);
});

test("a reverse split gives a ratio below one", () => {
  assert.equal(splitRatio(close("2026-12-22", 0.1573), close("2026-12-22", 1.573)), 0.1);
});

test("a 3-for-2 split is measured even though it is not a whole number", () => {
  assert.equal(splitRatio(close("2026-03-02", 90), close("2026-03-02", 60)), 1.5);
});

test("ordinary moves between two days are not splits", () => {
  assert.equal(splitRatio(close("2026-12-22", 100), close("2026-12-23", 91)), 1);
  assert.equal(splitRatio(close("2026-12-22", 100), close("2026-12-23", 112)), 1);
});

test("a big gap between two different days cannot be judged without a chart", () => {
  assert.equal(splitRatio(close("2026-12-18", 100), close("2026-12-23", 48)), null);
});

test("the chart shows whether past closes were restated", () => {
  const crash = [["2026-12-18", 100], ["2026-12-21", 97], ["2026-12-22", 50], ["2026-12-23", 48]];
  assert.equal(splitRatio(close("2026-12-18", 100), close("2026-12-23", 48), crash), 1, "a real fall of half stays a loss");

  const split = [["2026-12-18", 50], ["2026-12-21", 48.5], ["2026-12-22", 48], ["2026-12-23", 48]];
  assert.equal(splitRatio(close("2026-12-18", 100), close("2026-12-23", 48), split), 2);

  // The quote has been restated and the chart has not caught up yet.
  const late = [["2026-12-18", 100], ["2026-12-21", 97], ["2026-12-22", 96], ["2026-12-23", 96]];
  assert.equal(splitRatio(close("2026-12-18", 100), close("2026-12-23", 48), late), 2);
});

test("a chart without the newest close cannot settle it yet", () => {
  assert.equal(splitRatio(close("2026-12-18", 100), close("2026-12-23", 48), [["2026-12-18", 100], ["2026-12-21", 97]]), null);
});

test("without dates only a clean whole ratio counts", () => {
  assert.equal(splitRatio({ close: 1000 }, { close: 100 }), 10);
  assert.equal(splitRatio({ close: 1000 }, { close: 101.5 }), 10);
  assert.equal(splitRatio({ close: 100 }, { close: 70 }), 1);
});

test("settling a split keeps the value of the holding", () => {
  const pos = { qty: 12, entryPrice: 900, lastPrice: 1000, localPrice: 1000, stop: 850, cost: 10_810, seen: close("2026-12-23", 1000) };
  assert.equal(settleSplit(pos, { price: 101, lastClose: close("2026-12-23", 100) }), 10);
  assert.deepEqual(
    { qty: pos.qty, entry: pos.entryPrice, last: pos.lastPrice, stop: pos.stop, cost: pos.cost },
    { qty: 120, entry: 90, last: 100, stop: 85, cost: 10_810 }
  );
  assert.deepEqual(pos.seen, close("2026-12-23", 100), "the next comparison starts from the new price");
});

test("a pinned holding has no stop, and a split leaves it that way", () => {
  const pos = { qty: 1, entryPrice: 700, lastPrice: 700, stop: null, seen: close("2026-12-23", 700) };
  settleSplit(pos, { price: 350, lastClose: close("2026-12-23", 350) });
  assert.equal(pos.stop, null);
  assert.equal(pos.qty, 2);
});

test("isDoubtful picks out the holdings that need a chart", () => {
  const pos = { symbol: "A", lastPrice: 100, seen: close("2026-12-18", 100) };
  assert.equal(isDoubtful(pos, { price: 48, lastClose: close("2026-12-23", 48) }), true);
  assert.equal(isDoubtful(pos, { price: 96, lastClose: close("2026-12-23", 96) }), false);
  assert.equal(isDoubtful(pos, undefined), false, "no quote, nothing to judge");
});

// ---------- the breakout autopilot ----------
const stock = (over = {}) => ({
  symbol: "SPLT", name: "Splitting Corp", price: 1000, sma50: 950,
  conviction: { rating: 5, score: 90 },
  entry: { verdict: "BUY_NOW", levels: { invalidation: 900 } },
  ...over,
});
const DAY = 864e5;

test("the autopilot keeps a holding through a 10-for-1 split", () => {
  const e = new PaperEngine({ file: null });
  e.evaluate({ stocks: [stock()], now: 1 });
  const before = { qty: e.state.positions[0].qty, equity: e.equity() };
  e.evaluate({ stocks: [stock({ price: 100, prevClose: 100, sma50: 95 })], now: 1 + DAY });

  assert.equal(e.state.positions.length, 1, "a split is not a stop-out");
  const pos = e.state.positions[0];
  assert.ok(Math.abs(pos.qty - before.qty * 10) < 1e-9);
  assert.equal(pos.entryPrice, 100);
  assert.equal(pos.stop, 95, "the stop moves to the new price scale and then trails as usual");
  assert.ok(Math.abs(e.equity() - before.equity) < 1e-6, "equity is unchanged");
  assert.equal(e.state.closed.length, 0);
});

test("a holding that may have split is left alone until a chart settles it", () => {
  const e = new PaperEngine({ file: null });
  e.evaluate({ stocks: [stock({ lastClose: close("2026-12-18", 1000) })], now: 1 });
  const equity = e.equity();
  const after = stock({ price: 104, sma50: 99, lastClose: close("2026-12-23", 104) });

  e.evaluate({ stocks: [after], now: 1 + DAY });
  assert.equal(e.state.positions.length, 1, "no sale on a price that cannot be compared");
  assert.equal(e.equity(), equity, "and no change in value");

  const bars = new Map([["SPLT", [["2026-12-18", 100], ["2026-12-21", 101], ["2026-12-22", 103], ["2026-12-23", 104]]]]);
  e.evaluate({ stocks: [after], bars, now: 2 + DAY });
  assert.equal(e.state.positions[0].entryPrice, 100);
  assert.equal(e.state.positions[0].lastPrice, 104);
});

test("a real 60% fall while the app was off is still booked as a loss", () => {
  const e = new PaperEngine({ file: null });
  e.evaluate({ stocks: [stock({ lastClose: close("2026-12-18", 1000) })], now: 1 });
  const bars = new Map([["SPLT", [["2026-12-18", 1000], ["2026-12-21", 990], ["2026-12-22", 410], ["2026-12-23", 400]]]]);
  e.evaluate({ stocks: [stock({ price: 400, sma50: 940, lastClose: close("2026-12-23", 400) })], bars, now: 1 + DAY });
  assert.equal(e.state.closed.length, 1);
  assert.equal(e.state.closed[0].reason, "stop");
  assert.ok(e.state.closed[0].pnlPct < -55);
});

// ---------- the momentum book ----------
test("the momentum book keeps its value through a split", () => {
  const e = new MomentumEngine({ file: null, topN: 3 });
  e.rebalance(["A", "B", "C"].map((symbol, i) => ({ symbol, name: symbol, price: 1000, momentum: 90 - i })), 1);
  e.mark({ A: { price: 1000, prevClose: 990 }, B: { price: 1000, prevClose: 990 }, C: { price: 1000, prevClose: 990 } }, 2);
  const before = e.equity();
  e.mark({ A: { price: 100, prevClose: 100 }, B: { price: 1000, prevClose: 1000 }, C: { price: 1000, prevClose: 1000 } }, 2 + DAY);
  assert.ok(Math.abs(e.equity() - before) < 1e-6, `equity went from ${before} to ${e.equity()}`);
  assert.equal(e.state.positions.find((p) => p.symbol === "A").entryPrice, 100);
});

test("the momentum book does not rebalance while a holding may have split", () => {
  const e = new MomentumEngine({ file: null, topN: 2, rebalanceDays: 28 });
  const ranked = (a, b) => [{ symbol: "A", name: "A", price: a, momentum: 9 }, { symbol: "B", name: "B", price: b, momentum: 8 }];
  e.rebalance(ranked(1000, 1000), 1);
  e.mark({ A: { price: 1000, lastClose: close("2026-12-18", 1000) }, B: { price: 1000 } }, 2);
  const halfKnown = { A: { price: 104, lastClose: close("2026-12-23", 104) }, B: { price: 1000 } };
  e.mark(halfKnown, 3);
  const qty = e.state.positions.map((p) => p.qty);
  assert.equal(e.rebalance(ranked(104, 1000), 30 * DAY), false);
  assert.deepEqual(e.state.positions.map((p) => p.qty), qty);

  e.mark(halfKnown, 4, new Map([["A", [["2026-12-18", 100], ["2026-12-23", 104]]]]));
  assert.equal(e.rebalance(ranked(104, 1000), 30 * DAY), true);
});
