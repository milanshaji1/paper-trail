// What the paper book must get right for its record to mean anything: the right
// price for each holding, and only trades that could really have been made.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { needsSpyStart, startSpy } from "../lib/book.js";
import { computeEntry } from "../lib/conviction.js";
import { PaperEngine } from "../lib/paper.js";

const DAY = 864e5;
const engine = (over = {}) => new PaperEngine({ file: null, ...over });

// A stock the autopilot wants to buy.
const stock = (over = {}) => ({
  symbol: "ACME", name: "Acme Corp", price: 100, sma50: 95,
  conviction: { rating: 5, score: 90 },
  entry: { verdict: "BUY_NOW", levels: { invalidation: 95 } },
  ...over,
});
// A coin the autopilot wants to buy.
const coin = (over = {}) => ({
  id: "acme-coin", symbol: "ACME", name: "Acme Coin", price: 0.5,
  conviction: { rating: 4, score: 65 }, entry: { verdict: "BUY_NOW" },
  ...over,
});

// ---------- one ticker, two instruments ----------
test("a pinned stock is not priced as the coin that shares its ticker", () => {
  const e = engine();
  e.openManual({ symbol: "SUI", name: "Sun Communities", price: 123.32, notional: 1000 });
  e.evaluate({
    stocks: [{ symbol: "SUI", price: 123.32 }],
    crypto: [{ id: "sui", symbol: "SUI", name: "Sui", price: 0.58 }],
    now: 1,
  });
  assert.equal(e.state.positions[0].lastPrice, 123.32);
});

test("a coin is never sold at the price of the stock that shares its ticker", () => {
  const e = engine();
  e.evaluate({ crypto: [coin({ id: "sui", symbol: "SUI", name: "Sui", price: 0.58 })], now: 1 });
  const before = e.equity();
  // CoinGecko answers nothing this minute, and the stock looks weak.
  e.evaluate({ stocks: [stock({ symbol: "SUI", price: 123.32, conviction: { rating: 1 }, entry: { verdict: "AVOID" } })], crypto: [], now: 60_000 });
  assert.equal(e.state.closed.length, 0);
  assert.equal(e.equity(), before);
});

test("a stock and a coin with one ticker can both be held", () => {
  const e = engine();
  e.evaluate({ stocks: [stock()], crypto: [coin()], now: 1 });
  assert.deepEqual(e.state.positions.map((p) => [p.name, p.entryPrice]).sort(), [["Acme Coin", 0.5], ["Acme Corp", 100]]);
});

test("a coin keeps its own price when another coin has the same ticker", () => {
  const e = engine();
  const other = coin({ id: "other-acme", name: "Other Acme", price: 90 });
  e.evaluate({ crypto: [coin()], now: 1 });
  for (const crypto of [[other, coin({ price: 0.55 })], [coin({ price: 0.55 }), other]]) {
    e.evaluate({ crypto, now: 2 });
    assert.deepEqual(e.state.positions.map((p) => p.lastPrice), [0.55]);
  }
});

test("a coin bought before ids were saved is matched by ticker and name", () => {
  const e = engine();
  e.evaluate({ crypto: [coin()], now: 1 });
  delete e.state.positions[0].coinId; // as an older version saved it
  e.evaluate({ crypto: [coin({ id: "other-acme", name: "Other Acme", price: 90 }), coin({ price: 0.55 })], now: 2 });
  assert.equal(e.state.positions[0].lastPrice, 0.55);
  assert.equal(e.state.positions[0].coinId, "acme-coin");
});

// ---------- risk levels ----------
test("only real risk levels are accepted", () => {
  const e = engine();
  e.reset("toString");
  assert.equal(e.state.risk, "high");
  e.reset("low");
  assert.equal(e.state.risk, "low");
});

// ---------- pinned holdings ----------
const pin = (e, symbol, notional = 250, price = 100) => e.openManual({ symbol, price, notional }, 1);

test("pinned holdings do not use up the autopilot's slots", () => {
  const e = engine();
  for (let i = 0; i < 12; i++) pin(e, `PIN${i}`);
  e.evaluate({ stocks: [stock()], now: 2 });
  assert.deepEqual(e.summary().autoPositions.map((p) => p.symbol), ["ACME"]);
});

test("the autopilot's return and worst fall leave pinned holdings out", () => {
  const e = engine();
  pin(e, "PIN", 50_000);
  e.evaluate({ stocks: [{ symbol: "PIN", price: 150 }], now: 2 });
  e.evaluate({ stocks: [{ symbol: "PIN", price: 60 }], now: 3 });
  const { metrics, pinned, equity } = e.summary();
  assert.ok(Math.abs(metrics.totalReturnPct) < 1e-9, "it has not traded, so it has not made or lost anything");
  assert.ok(metrics.maxDrawdown < 1e-9);
  assert.equal(pinned.count, 1);
  assert.equal(pinned.value, 30_000);
  assert.ok(Math.abs(pinned.pnl - (30_000 - 50_050)) < 1e-9);
  assert.ok(Math.abs(pinned.pnlPct - (pinned.pnl / 50_050) * 100) < 1e-9);
  assert.ok(Math.abs(equity - 79_950) < 1e-9, "the whole book still counts them");
});

test("the size of a new trade does not depend on how the pins are doing", () => {
  const sizeAfterPinMoves = (price) => {
    const e = engine();
    pin(e, "PIN", 20_000);
    e.evaluate({ stocks: [{ symbol: "PIN", price }, stock()], now: 2 });
    return e.state.positions.find((p) => p.symbol === "ACME").cost;
  };
  assert.ok(Math.abs(sizeAfterPinMoves(300) - sizeAfterPinMoves(30)) < 1e-6);
});

test("a holding can be pinned once", () => {
  const e = engine();
  assert.equal(pin(e, "VOO").ok, true);
  const again = pin(e, "VOO");
  assert.equal(again.ok, false);
  assert.match(again.reason, /already pinned/);
  assert.equal(e.state.positions.length, 1);
});

test("a pinned holding can be closed, and stays out of the autopilot's record", () => {
  const e = engine();
  pin(e, "VOO", 1000);
  e.evaluate({ stocks: [{ symbol: "VOO", price: 120 }], now: 2 });
  const { ok, trade } = e.closeManual("VOO", 3);
  assert.equal(ok, true);
  assert.ok(Math.abs(trade.pnl - (1200 * 0.999 - 1001)) < 1e-9);
  assert.equal(e.state.positions.length, 0);
  assert.ok(Math.abs(e.equity() - (100_000 + trade.pnl)) < 1e-9);
  const { metrics, pinned, closed } = e.summary();
  assert.equal(metrics.trades, 0);
  assert.ok(Math.abs(metrics.totalReturnPct) < 1e-9);
  assert.equal(pinned, null);
  assert.equal(closed[0].manual, true);
  assert.equal(e.closeManual("VOO").ok, false, "there is nothing left to close");
});

test("the autopilot's own holdings cannot be closed as pins", () => {
  const e = engine();
  e.evaluate({ stocks: [stock()], now: 1 });
  assert.equal(e.closeManual("ACME").ok, false);
  assert.equal(e.state.positions.length, 1);
});

test("a book saved with pins starts its peak from the autopilot's own equity", () => {
  const e = engine();
  pin(e, "PIN", 50_000);
  e.evaluate({ stocks: [{ symbol: "PIN", price: 150 }], now: 2 });
  const old = JSON.parse(JSON.stringify(e.state));
  for (const field of ["peak", "maxDrawdown", "rules"]) delete old[field]; // as an older version saved it
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "paper-")), "paper.json");
  fs.writeFileSync(file, JSON.stringify(old));
  const loaded = engine({ file });
  loaded.evaluate({ stocks: [{ symbol: "PIN", price: 150 }], now: 3 });
  assert.ok(loaded.summary().metrics.maxDrawdown < 0.001);
});

// ---------- buying back what was just sold ----------
test("something the autopilot sold is not bought back for 20 hours", () => {
  const e = engine();
  const HOUR = 36e5;
  e.evaluate({ stocks: [stock()], now: 0 });
  e.evaluate({ stocks: [stock({ price: 94.9 })], now: HOUR });
  assert.equal(e.state.closed.length, 1);
  for (const now of [HOUR, HOUR + 60_000, 20 * HOUR]) {
    e.evaluate({ stocks: [stock()], now });
    assert.equal(e.state.positions.length, 0, `after ${(now - HOUR) / HOUR} hours`);
  }
  e.evaluate({ stocks: [stock()], now: 25 * HOUR });
  assert.equal(e.state.positions.length, 1);
});

// ---------- trading hours ----------
test("stocks are priced but not traded while New York is shut", () => {
  const e = engine();
  const regular = { marketState: "REGULAR" }; // CNBC says this at night too
  assert.deepEqual(e.evaluate({ stocks: [stock(regular)], usOpen: false, now: 1 }), []);
  e.evaluate({ stocks: [stock(regular)], usOpen: true, now: 2 });
  assert.equal(e.state.positions.length, 1);

  assert.deepEqual(e.evaluate({ stocks: [stock({ ...regular, price: 80 })], usOpen: false, now: 3 }), []);
  assert.equal(e.state.positions[0].lastPrice, 80);
  assert.equal(e.evaluate({ stocks: [stock({ ...regular, price: 80 })], usOpen: true, now: 4 })[0].type, "close");
});

test("a stock that has not traded yet today is not traded on yesterday's price", () => {
  const e = engine();
  e.evaluate({ stocks: [stock({ tradedToday: false })], usOpen: true, now: 1 });
  assert.equal(e.state.positions.length, 0);
});

test("coins trade at any hour", () => {
  const e = engine();
  e.evaluate({ crypto: [coin()], usOpen: false, now: 1 });
  assert.equal(e.state.positions.length, 1);
});

// ---------- breakouts ----------
// A share in an uptrend that has traded as high as 100, with the entry plan the app
// itself would write. It is overbought by the time it nears that high, so it is never
// in the buy zone.
const climber = (price, over = {}) => {
  const { rsi = price < 97 ? 60 : 72, rating = 4, high = Math.max(100, price), ...rest } = over;
  const c = { price, sma20: 94, sma50: 92, sma200: 85, rsi, fiftyTwoWeekHigh: high, pctFrom52wHigh: (price / high - 1) * 100 };
  return { symbol: "ACME", name: "Acme Corp", price, sma50: 92, conviction: { rating, score: 70 }, entry: computeEntry(c), ...rest };
};
const walk = (e, ...quotes) => {
  quotes.forEach((q, i) => e.evaluate({ stocks: [q], now: (i + 1) * DAY }));
  return e.state.positions;
};

test("a rise above the 52-week high is bought as a breakout", () => {
  assert.equal(climber(95).entry.verdict, "WAIT_BREAKOUT");
  assert.deepEqual(walk(engine(), climber(95), climber(98)), [], "not yet");
  const [pos] = walk(engine(), climber(95), climber(98), climber(101));
  assert.equal(pos.kind, "breakout");
  assert.equal(pos.entryPrice, 101);
  assert.match(pos.reason, /\$100/);
});

test("a breakout is still a breakout when the price is also in the buy zone", () => {
  const steps = [climber(95, { rsi: 60, rating: 3 }), climber(98, { rsi: 60, rating: 3 }), climber(101, { rsi: 60 })];
  assert.equal(steps[2].entry.verdict, "BUY_NOW");
  assert.equal(walk(engine(), ...steps)[0].kind, "breakout");
  assert.equal(walk(engine({ risk: "medium" }), ...steps)[0].kind, "buyzone", "medium risk does not take breakouts");
});

test("a high that was passed on an earlier day is not chased", () => {
  // The app was off for a week, or a reverse split lifted the price scale. Either way
  // the last close is already above the level.
  const e = engine();
  assert.deepEqual(walk(e, climber(95), climber(120, { prevClose: 115 }), climber(121, { prevClose: 99 })), []);
});

test("each high counts once, and only while the share is worth buying", () => {
  assert.deepEqual(walk(engine(), climber(95), climber(101, { rating: 3 }), climber(102)), [], "it was not good enough on the day");
  const falling = climber(80, { entry: { verdict: "AVOID", levels: {} } });
  assert.deepEqual(walk(engine(), climber(95), falling, climber(101)), [], "the plan was called off");
});

test("a level is remembered through a restart", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "paper-")), "paper.json");
  walk(engine({ file }), climber(95));
  assert.equal(walk(engine({ file }), climber(101))[0].kind, "breakout");
});

// ---------- which rules a trade was made under ----------
test("trades made under the old rules and the new ones are kept apart", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "paper-")), "paper.json");
  const oldTrade = { symbol: "OLD", pnl: 500, pnlPct: 5, openedAt: 1, closedAt: 2 };
  fs.writeFileSync(file, JSON.stringify({
    version: 1, createdAt: 1, startingCash: 100_000, cash: 100_500, risk: "high",
    positions: [], closed: [oldTrade], equityHistory: [{ t: 1, equity: 100_000 }], lastEvalAt: 2,
  }));
  const e = engine({ file });
  e.evaluate({ stocks: [stock()], now: DAY });
  assert.equal(e.state.positions[0].rules, 2);
  e.evaluate({ stocks: [stock({ price: 90 })], now: 2 * DAY });

  assert.deepEqual(e.state.closed[0], oldTrade, "old trades are not rewritten");
  const { rules } = e.summary();
  assert.equal(rules.version, 2);
  assert.equal(typeof rules.since, "number");
  assert.match(rules.note, /New York/);
  const [first, second] = rules.history;
  assert.deepEqual([first.version, first.since, first.trades, first.winRate], [1, 1, 1, 1]);
  assert.ok(Math.abs(first.returnPct - 0.5) < 1e-9);
  assert.deepEqual([second.version, second.trades, second.winRate], [2, 1, 0]);
  assert.ok(second.returnPct < 0);
});

test("a new book has only ever used the current rules", () => {
  const e = engine();
  assert.deepEqual(e.summary().rules.history.map((r) => r.version), [2]);
  e.reset();
  assert.deepEqual(e.summary().rules.history.map((r) => r.version), [2]);
});

// ---------- compared with the market ----------
test("the book is compared with holding SPY since it began", () => {
  const e = engine();
  assert.equal(e.summary().benchmark, null, "nothing to compare with yet");
  e.evaluate({ stocks: [{ symbol: "SPY", price: 100 }], now: DAY });
  e.evaluate({ stocks: [{ symbol: "SPY", price: 110 }], now: 2 * DAY });
  const { symbol, returnPct, since } = e.summary().benchmark;
  assert.equal(symbol, "SPY");
  assert.ok(Math.abs(returnPct - 10) < 1e-9);
  assert.equal(since, DAY);
  e.reset();
  assert.equal(e.summary().benchmark, null);
});

test("a book that began before the comparison existed does not start it late", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "paper-")), "paper.json");
  const createdAt = Date.parse("2026-12-10T21:00:00-05:00");
  fs.writeFileSync(file, JSON.stringify({
    version: 1, createdAt, startingCash: 100_000, cash: 100_000, risk: "high",
    positions: [], closed: [], equityHistory: [{ t: createdAt, equity: 100_000 }], lastEvalAt: createdAt,
  }));
  const e = engine({ file });
  e.evaluate({ stocks: [{ symbol: "SPY", price: 110 }] });
  assert.equal(needsSpyStart(e.state), true);
  assert.equal(e.summary().benchmark, null, "today's price is not where it began");
  startSpy(e.state, [["2026-12-09", 90], ["2026-12-10", 100], ["2026-12-11", 105]]);
  assert.equal(needsSpyStart(e.state), false);
  assert.ok(Math.abs(e.summary().benchmark.returnPct - 10) < 1e-9);
  assert.equal(e.summary().benchmark.since, createdAt);
});
