// The server's side of the paper books: what it prices, how often, and what it does
// when an upstream service fails.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { server, get, post } from "../test-support/start-app.mjs";
import { world, setClock } from "../test-support/fake-upstreams.mjs";

const { store, paper, momentum, refreshStocks, refreshCrypto, refreshCharts, refreshFx, refreshMomentum, loadUniverse } = server;
const MINUTE = 60_000;
// Monday 28 December 2026, 11:00 in New York.
const OPEN = Date.parse("2026-12-28T11:00:00-05:00");

beforeEach(() => {
  setClock(OPEN);
  for (const set of [world.down, world.noQuote, world.noChart]) set.clear();
  for (const map of [world.quote, world.drift, world.chart]) for (const key of Object.keys(map)) delete map[key];
  world.coins.length = 1;
  paper.reset("high");
  momentum.reset();
});

const position = (symbol) => paper.state.positions.find((p) => p.symbol === symbol);

// ---------- outages ----------
test("an outage leaves the last good data on screen with its true age", async () => {
  await refreshStocks();
  await refreshCrypto();
  const before = (await get("/api/dashboard")).body;
  assert.ok(before.stocks.breadth.total > 100);

  world.down.add("quotes").add("coins");
  setClock(OPEN + 2 * MINUTE);
  await refreshStocks();
  await refreshCrypto();
  const after = (await get("/api/dashboard")).body;
  assert.equal(after.stocks.breadth.total, before.stocks.breadth.total);
  assert.equal(after.stocks.updatedAt, before.stocks.updatedAt);
  assert.equal(after.crypto.top.length, 1);
  assert.equal(after.crypto.updatedAt, before.crypto.updatedAt);
  assert.equal(after.status.stocks, "error");
});

test("a stock missing from one scan keeps its last quote, but is not traded on it", async () => {
  await refreshStocks();
  const total = store.stocks.quotes.length;
  await post("/api/paper/position", { symbol: "KO", amount: 250 });
  const price = position("KO").lastPrice;

  world.noQuote.add("KO");
  setClock(OPEN + MINUTE);
  await refreshStocks();
  assert.equal(store.stocks.quotes.length, total);
  assert.equal(store.stocks.errors, 1);
  const old = store.stocks.quotes.find((q) => q.symbol === "KO");
  assert.equal(old.stale, true);
  old.price = price * 2; // an old quote must not reach the book
  await refreshCrypto();
  assert.equal(position("KO").lastPrice, price);

  setClock(OPEN + 90 * MINUTE);
  await refreshStocks();
  assert.equal(store.stocks.quotes.some((q) => q.symbol === "KO"), false, "an hour-old quote is dropped");
});

// ---------- holdings that leave the lists ----------
test("a pinned fund outside the scan is priced on every cycle", async () => {
  world.quote.TLT = { last: "80" };
  assert.equal((await post("/api/paper/position", { symbol: "TLT", amount: 1000 })).status, 200);
  world.quote.TLT = { last: "60" };
  await refreshStocks();
  assert.equal(position("TLT").lastPrice, 60);
});

test("holdings outside the scan stay out of the movers, the radar and the breadth count", async () => {
  await refreshStocks();
  const total = (await get("/api/dashboard")).body.stocks.breadth.total;
  world.quote.TLT = { last: "80", change_pct: "+40%", volume: "900000000" };
  await post("/api/paper/position", { symbol: "TLT", amount: 1000 });
  await refreshStocks();
  const { stocks } = (await get("/api/dashboard")).body;
  assert.equal(stocks.breadth.total, total);
  for (const list of ["gainers", "losers", "mostActive", "opportunities"]) {
    assert.equal(stocks[list].some((q) => q.symbol === "TLT"), false, list);
  }
});

test("a holding that leaves the lists still gets new charts, so its exit rules work", async () => {
  paper.state.positions.push({ symbol: "KO", name: "Coca-Cola", qty: 100, entryPrice: 100, lastPrice: 100, cost: 10_010, stop: 90, openedAt: OPEN, kind: "buyzone" });
  world.quote.KO = { last: "100", change_pct: "0%", volume: "1" }; // on no list
  world.drift.KO = -0.004; // the trend has broken: price is far below its 200-day average
  await refreshStocks();
  await refreshCharts();
  await refreshStocks();
  assert.equal(position("KO"), undefined, "it should have been sold");
  assert.equal(paper.state.closed.at(-1).symbol, "KO");
});

test("a held coin that leaves the top 50 is still priced, by its id", async () => {
  paper.state.positions.push({ symbol: "ENA", name: "Ethena", isCrypto: true, coinId: "ethena", qty: 1000, entryPrice: 0.5, lastPrice: 0.5, cost: 500.5, stop: 0.425, openedAt: OPEN, kind: "buyzone" });
  for (let i = 1; i < 50; i++) world.coins.push({ id: `coin-${i}`, symbol: `c${i}`, name: `Coin ${i}`, current_price: 1 });
  world.coins.push({ id: "ethena", symbol: "ena", name: "Ethena", current_price: 0.48, price_change_percentage_7d_in_currency: -1 });
  await refreshCrypto();
  assert.equal(position("ENA").lastPrice, 0.48);
  assert.equal((await get("/api/dashboard")).body.crypto.top.length, 50);
});

test("a coin held since before ids were saved is found by ticker and name", async () => {
  paper.state.positions.push({ symbol: "ENA", name: "Ethena", isCrypto: true, qty: 1000, entryPrice: 0.5, lastPrice: 0.5, cost: 500.5, stop: 0.425, openedAt: OPEN, kind: "buyzone" });
  for (let i = 1; i < 50; i++) world.coins.push({ id: `coin-${i}`, symbol: `c${i}`, name: `Coin ${i}`, current_price: 1 });
  world.coins.push({ id: "fake-ena", symbol: "ena", name: "Enamel", current_price: 7 });
  world.coins.push({ id: "ethena", symbol: "ena", name: "Ethena", current_price: 0.48, price_change_percentage_7d_in_currency: -1 });
  await refreshCrypto();
  assert.equal(position("ENA").lastPrice, 0.48);
  assert.equal(position("ENA").coinId, "ethena");
});

// ---------- currencies ----------
test("an Australian share is converted from the currency CNBC reports", async () => {
  world.quote["CBA.AX"] = { last: "160", currencyCode: "AUD" };
  world.quote["AUD="] = { last: "0.65", currencyCode: undefined };
  await refreshFx();
  const { status, body } = await post("/api/paper/position", { symbol: "CBA.AX", amount: 1040 });
  assert.equal(status, 200);
  assert.ok(Math.abs(body.position.qty - 10) < 1e-9, "US$1,040 buys 10 shares at A$160 and 0.65");
});

test("a currency that cannot be converted is refused in plain words", async () => {
  world.quote.SQ = { last: "0.15", currencyCode: "THB" };
  const { status, body } = await post("/api/paper/position", { symbol: "SQ", amount: 250 });
  assert.equal(status, 400);
  assert.match(body.reason, /THB/);
  assert.equal(paper.state.positions.length, 0);
});

test("a scanned stock that is not priced in dollars is left out of the lists", async () => {
  world.quote.KO = { last: "3.83", currencyCode: "CAD", change_pct: "+60%", volume: "900000000" };
  await refreshStocks();
  const { stocks } = (await get("/api/dashboard")).body;
  for (const list of ["gainers", "mostActive", "opportunities"]) {
    assert.equal(stocks[list].some((q) => q.symbol === "KO"), false, list);
  }
});

// ---------- splits ----------
const NEXT_DAY = OPEN + 24 * 60 * MINUTE;
const hold = (symbol) => paper.state.positions.push({
  symbol, name: symbol, qty: 12, entryPrice: 900, lastPrice: 1000, cost: 10_810, stop: 850, openedAt: OPEN, kind: "buyzone",
});

test("a holding keeps its value through a split, even while its chart is a day old", async () => {
  hold("KO");
  world.quote.KO = { last: "1000", previous_day_closing: "990" };
  await refreshStocks();
  await refreshCharts();
  await refreshStocks();
  const before = { equity: paper.equity(), stop: position("KO").stop };

  // The next day KO has split 10 for 1. Its average is still the one from yesterday.
  setClock(NEXT_DAY);
  world.quote.KO = { last: "100", previous_day_closing: "100" };
  await refreshStocks();
  assert.deepEqual(paper.state.closed, []);
  assert.equal(position("KO").qty, 120);
  assert.equal(position("KO").lastPrice, 100);
  assert.ok(Math.abs(position("KO").stop - before.stop / 10) < 1e-9, "the stop moves with the split and nothing else");
  assert.ok(Math.abs(paper.equity() - before.equity) < 1e-6);
});

test("a holding is not touched while its chart cannot be reached", async () => {
  hold("PEP");
  world.quote.PEP = { last: "1000", previous_day_closing: "990" };
  await refreshStocks();
  setClock(NEXT_DAY);
  world.quote.PEP = { last: "100", previous_day_closing: "100" };
  world.noChart.add("PEP");
  await refreshStocks();
  assert.equal(position("PEP").qty, 12);
  assert.equal(position("PEP").lastPrice, 1000);

  world.noChart.clear();
  setClock(NEXT_DAY + 11 * MINUTE);
  await refreshStocks();
  assert.equal(position("PEP").qty, 120);
});

// ---------- the momentum book ----------
test("the momentum book does not sell out when only the short built-in list is there", async () => {
  await refreshStocks();
  momentum.state.lastRebalanceAt = OPEN - 40 * 864e5;
  momentum.state.positions.push({ symbol: "OLD", name: "Old Holding", qty: 10, entryPrice: 50, lastPrice: 50, cost: 500, openedAt: OPEN - 40 * 864e5 });
  await refreshMomentum();
  assert.deepEqual(momentum.state.positions.map((p) => p.symbol), ["OLD"]);
});

// ---------- trading hours ----------
test("the autopilot waits for New York to open, whatever CNBC's flag says", async () => {
  store.crypto.top = [];
  world.drift.KO = 0.002;
  world.quote.KO = { yrhiprice: "100", last: "100", previous_day_closing: "100", ROETTM: "40", NETPROFTTM: "25", GROSMGNTTM: "60", fpe: "15", eps: "5", feps: "6" };
  const buy = { rating: 5, score: 90 };
  await refreshStocks();
  await refreshCharts();
  const scan = async () => {
    await refreshStocks();
    // Make KO a clear buy, so that only the clock decides.
    Object.assign(store.stocks.quotes.find((q) => q.symbol === "KO"), { conviction: buy, entry: { verdict: "BUY_NOW", levels: { invalidation: 90 } } });
    await refreshCrypto();
  };
  setClock(Date.parse("2026-12-28T08:58:00-05:00"));
  await scan();
  assert.equal(store.stocks.quotes.find((q) => q.symbol === "KO").marketState, "REGULAR");
  assert.equal((await get("/api/dashboard")).body.market.usOpen, false);
  assert.equal(position("KO"), undefined);

  setClock(OPEN);
  await scan();
  assert.equal((await get("/api/dashboard")).body.market.usOpen, true);
  assert.equal(position("KO")?.kind, "buyzone");
});

// ---------- pinning ----------
test("a pinned holding can be closed again", async () => {
  await refreshStocks();
  await post("/api/paper/position", { symbol: "KO", amount: 250 });
  assert.equal((await get("/api/paper")).body.pinned.count, 1);
  const { status, body } = await post("/api/paper/position/close", { symbol: "ko" });
  assert.equal(status, 200);
  assert.equal(body.trade.symbol, "KO");
  assert.equal(position("KO"), undefined);
  assert.equal((await post("/api/paper/position/close", { symbol: "KO" })).status, 404);
});

test("a pin outside the scan has its real name, and its note is plain text", async () => {
  world.quote.TLT = { last: "80", name: "iShares 20+ Year <b>Treasury</b> Bond ETF" };
  const { body } = await post("/api/paper/position", { symbol: "TLT", amount: 250, note: "<img src=x onerror=alert(1)>" + "x".repeat(500) });
  assert.match(body.position.name, /^iShares 20\+ Year/);
  for (const text of [body.position.name, body.position.reason]) assert.doesNotMatch(text, /[<>]/);
  assert.ok(body.position.reason.length <= 200);
});

test("a pin is booked at the price now, not at one left over from an outage", async () => {
  world.quote.KO = { last: "60" };
  await refreshStocks();
  world.down.add("quotes");
  setClock(OPEN + 10 * MINUTE);
  await refreshStocks();
  assert.equal((await post("/api/paper/position", { symbol: "KO", amount: 250 })).status, 404);

  world.down.clear();
  world.quote.KO = { last: "66" };
  await post("/api/paper/position", { symbol: "KO", amount: 250 });
  assert.equal(position("KO").entryPrice, 66);
});

// ---------- requests that make no sense ----------
test("a numeric ticker gets an answer and does not stop the server", async () => {
  world.noQuote.add("7203");
  const { status } = await post("/api/paper/position", { symbol: 7203, amount: 250 });
  assert.equal(status, 404);
  assert.equal((await get("/api/health")).body.ok, true);
});

test("a broken request body gets a short JSON error", async () => {
  const { status, body } = await post("/api/paper/position", '{"symbol": ');
  assert.equal(status, 400);
  assert.equal(typeof body.error, "string");
  assert.doesNotMatch(body.error, /\n|node_modules/);
});

test("a risk level that only exists on every object is refused", async () => {
  assert.equal((await post("/api/paper/reset", { risk: "toString" })).status, 400);
  assert.equal(paper.state.risk, "high");
});

// ---------- the list of stocks ----------
// Last, because the longer list stays for the rest of the run.
test("a list that failed at launch is added once Wikipedia answers again", async () => {
  const size = async () => (await get("/api/dashboard")).body.universeSize;
  const builtIn = await size();
  world.down.add("wikipedia");
  await loadUniverse();
  assert.equal(await size(), builtIn);
  world.down.clear();
  await loadUniverse();
  assert.equal(await size(), builtIn + 1504);
});

test("the momentum book does not buy a rise that is only a fault in the price history", async () => {
  const weekly = (closeAt) => Array.from({ length: 522 }, (_, i) => closeAt(521 - i)); // weeks ago
  const priced = (low) => ({ last: "100", previous_day_closing: "100", yrhiprice: "104", yrloprice: low });
  world.quote.PEP = priced("33"); // rose for real
  world.chart.PEP = weekly((ago) => 100 * Math.exp(-0.02 * ago));
  world.quote.KO = priced("93"); // never moved, but its older prices are on another scale
  world.chart.KO = weekly((ago) => (ago < 20 ? 100 : 20));
  await loadUniverse();
  await refreshStocks();
  await refreshMomentum();
  const held = momentum.state.positions.map((p) => p.symbol);
  assert.deepEqual([held.length, held.includes("PEP"), held.includes("KO")], [15, true, false]);
});

// ---------- compared with the market ----------
test("both books show SPY's return, and an older book starts from SPY's close on its first day", async () => {
  await refreshStocks();
  for (const key of ["paper", "momentum"]) {
    assert.equal((await get("/api/dashboard")).body[key].benchmark.returnPct, 0);
  }

  // A book from an older version, started two sessions before the last close.
  delete paper.state.spy;
  paper.state.createdAt = Date.parse("2026-12-22T20:00:00-05:00");
  paper.state.equityHistory = [{ t: paper.state.createdAt, equity: 100_000 }];
  world.quote.SPY = { last: "121", previous_day_closing: "120" };
  world.chart.SPY = [...Array(497).fill(90), 100, 110, 120]; // ends 22, 23 and 24 December
  world.noChart.add("SPY");
  await refreshStocks();
  assert.equal((await get("/api/paper")).body.benchmark, null, "not known yet");
  world.noChart.clear();
  setClock(OPEN + 11 * MINUTE);
  await refreshStocks();
  const { returnPct, since } = (await get("/api/paper")).body.benchmark;
  assert.ok(Math.abs(returnPct - 21) < 1e-9);
  assert.equal(since, paper.state.createdAt);
});

// ---------- backtest ----------
test("a backtest draws its stocks from the whole scan, whatever today's lists show", async () => {
  await loadUniverse();
  await refreshStocks();
  const charts = () => world.calls.filter((c) => c.host === "ts-api.cnbc.com").map((c) => c.query.get("symbol"));
  world.calls.length = 0;
  const { status, body } = await post("/api/backtest", { risk: "high" });
  assert.equal(status, 200);
  assert.equal(body.warning, null);
  assert.equal(body.samples.pool, 90);
  assert.equal(body.universe, 30);
  const { stocks } = (await get("/api/dashboard")).body;
  const listed = new Set(["gainers", "losers", "mostActive", "opportunities"].flatMap((k) => stocks[k]).map((q) => q.symbol));
  const used = charts();
  assert.equal(used.length, 91);
  assert.ok(used.filter((s) => listed.has(s)).length < 15, "today's lists have no special place in it");

  world.calls.length = 0;
  assert.equal((await post("/api/backtest", { risk: "high" })).body.cached, true);
  assert.equal(charts().length, 0);
});
