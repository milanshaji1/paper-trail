// What the paper book must get right for its record to mean anything: the right
// price for each holding, and only trades that could really have been made.
import { test } from "node:test";
import assert from "node:assert/strict";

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
