// Which stocks get a rating, whether it is the same everywhere, and what the autopilot
// does before the ratings and report dates are in.
import { test, beforeEach, before } from "node:test";
import assert from "node:assert/strict";

import { server, get } from "../test-support/start-app.mjs";
import { world, setClock } from "../test-support/fake-upstreams.mjs";

const { store, paper, momentum, refreshStocks, refreshCrypto, refreshCharts, refreshMomentum, loadUniverse } = server;
const MINUTE = 60_000;
// Monday 28 December 2026, 11:00 in New York.
const OPEN = Date.parse("2026-12-28T11:00:00-05:00");
const chartCalls = () => world.calls.filter((c) => c.host === "ts-api.cnbc.com")
  .map((c) => ({ symbol: c.query.get("symbol"), range: c.path.split("/").pop().replace(".json", "") }));
const quoteOf = (symbol) => store.stocks.quotes.find((q) => q.symbol === symbol);
// A stock that even low risk would buy: strong, at its high, and not overbought.
const makeBuy = (symbol) => {
  world.drift[symbol] = 0.0005;
  world.quote[symbol] = {
    last: "100", previous_day_closing: "100", yrhiprice: "100", yrloprice: "50", eps: "4", feps: "5", fpe: "18",
    revenuettm: "10B", fsales: "11.5B", ROETTM: "40%", NETPROFTTM: "25%", GROSMGNTTM: "60%",
  };
};

before(() => loadUniverse());
// A coin the autopilot wants to buy: 4 out of 5, and in the buy zone.
Object.assign(world.coins[0], { price_change_percentage_24h_in_currency: 3, price_change_percentage_7d_in_currency: 9 });
beforeEach(() => {
  setClock(OPEN);
  for (const set of [world.down, world.noQuote, world.noChart]) set.clear();
  for (const map of [world.quote, world.drift, world.chart, world.earnings]) for (const key of Object.keys(map)) delete map[key];
  world.calls.length = 0;
  paper.reset("high");
  momentum.reset();
  delete process.env.FINNHUB_API_KEY;
});

// ---------- before there are ratings ----------
test("nothing is bought before stocks are rated, so coins do not fill a new book", async () => {
  await refreshCrypto();
  await refreshStocks();
  await refreshCrypto();
  assert.equal(store.crypto.top[0].entry.verdict, "BUY_NOW");
  assert.equal(store.crypto.top[0].conviction.rating, 4);
  assert.equal(quoteOf("KO").conviction, undefined);
  assert.equal(paper.state.positions.length, 0);
});

// ---------- all of them ----------
test("every scanned stock is rated, and the best one reaches the radar from outside the lists", async () => {
  await refreshStocks();
  const listed = ["gainers", "losers", "mostActive", "opportunities"].flatMap((k) => store.stocks[k]).map((q) => q.symbol);
  const best = store.stocks.quotes.map((q) => q.symbol).find((s) => /^C.*Q$/.test(s) && !listed.includes(s));
  world.quote[best] = { change_pct: "-1%", last: "100", previous_day_closing: "100" };
  // Only its chart shows how strong it is: up 9% in a month and 28% in three.
  world.chart[best] = Array.from({ length: 251 }, (_, i) => 100 * 1.004 ** (i - 250) * (i % 2 ? 1.01 : 1));
  await refreshStocks();
  assert.equal(store.stocks.opportunities.some((q) => q.symbol === best), false);

  await refreshCharts();
  await refreshStocks();
  const scanned = store.stocks.quotes.filter((q) => q.conviction?.rating >= 1);
  assert.equal(scanned.length, store.stocks.quotes.length);
  assert.ok(scanned.length > 1500);
  assert.equal(store.stocks.opportunities[0].symbol, best);
});

// ---------- the same everywhere ----------
test("a stock has the same rating on its card and in the analysis view", async () => {
  world.quote.KO = { eps: "4", feps: "5", fpe: "20", revenuettm: "10B", fsales: "11.5B", ROETTM: "20%", NETPROFTTM: "12%", GROSMGNTTM: "45%" };
  await refreshStocks();
  await refreshCharts();
  world.quote.KO.last = String(quoteOf("KO").price * 1.04); // moves after the chart was fetched
  await refreshStocks();
  const card = quoteOf("KO");
  const { body } = await get("/api/analysis/KO");
  assert.equal(body.fundamentals.epsGrowth, 25);
  assert.ok(Math.abs(card.rsi - body.technicals.rsi) < 1e-9, `${card.rsi} and ${body.technicals.rsi}`);
  assert.equal(card.conviction.score, body.conviction.score);
  assert.deepEqual(card.conviction.sub, body.conviction.sub);
  assert.equal(card.entry.verdict, body.entry.verdict);
});

// ---------- the first trades ----------
test("a new book makes its first trades once New York is open", async () => {
  const SUNDAY = Date.parse("2026-12-27T20:00:00-05:00");
  setClock(SUNDAY);
  makeBuy("KO");
  await refreshStocks();
  await refreshCharts();
  await refreshStocks();
  await refreshCrypto();
  assert.equal(quoteOf("KO").entry.verdict, "BUY_NOW");
  assert.equal(paper.state.positions.length, 0, "only coins could be bought now");

  // Once the autopilot has traded, coins are bought at any hour.
  paper.state.closed.push({ symbol: "KO", isCrypto: false, pnl: 1, pnlPct: 1, openedAt: 0, closedAt: 0 });
  await refreshCrypto();
  assert.deepEqual(paper.state.positions.map((p) => p.symbol), ["BTC"]);

  paper.reset("high");
  setClock(OPEN);
  await refreshCrypto();
  assert.equal(paper.state.positions.length, 0, "the stocks on hand are Sunday's");
  await refreshStocks();
  assert.deepEqual(paper.state.positions.map((p) => p.symbol), ["KO", "BTC"], "the best rating first");
});

// ---------- how often charts are asked for ----------
// From here on the tests move the clock forward, a day at a time.
test("the stocks on show are charted first, and nothing is charted twice", async () => {
  setClock(OPEN + 24 * 60 * MINUTE);
  await refreshStocks();
  const { stocks } = store;
  const shown = new Set([stocks.indices, stocks.opportunities, stocks.gainers, stocks.losers, stocks.mostActive].flat().map((q) => q.symbol));
  world.calls.length = 0;
  await refreshCharts();
  const asked = chartCalls().map((c) => c.symbol).filter((s) => s !== "SPY");
  assert.deepEqual(new Set(asked.slice(0, shown.size)), shown);
  assert.equal(new Set(asked).size, asked.length);
  world.calls.length = 0;
  await refreshCharts();
  assert.equal(chartCalls().length, 0);
});

test("the ratings and the momentum ranking do not run at the same time", async () => {
  setClock(OPEN + 48 * 60 * MINUTE);
  await refreshStocks();
  world.calls.length = 0;
  await Promise.all([refreshCharts(), refreshMomentum()]);
  const ranges = chartCalls().map((c) => c.range);
  assert.ok(ranges.filter((r) => r === "1M").length > 1500 && ranges.filter((r) => r === "5Y").length > 1500);
  assert.ok(ranges.lastIndexOf("1M") < ranges.indexOf("5Y"), "one had to finish first");
});

// ---------- company reports ----------
test("low risk looks up the report date before it buys, and waits if it cannot", async () => {
  process.env.FINNHUB_API_KEY = "test";
  setClock(OPEN + 72 * 60 * MINUTE); // Thursday 31 December
  paper.reset("low");
  ["KO", "PEP", "MCD"].forEach(makeBuy);
  world.earnings.PEP = "2027-01-04";
  world.down.add("earnings");
  await refreshStocks();
  await refreshCharts();
  await refreshStocks();
  assert.equal(quoteOf("KO").conviction.rating, 5);
  assert.equal(quoteOf("KO").entry.verdict, "BUY_NOW");
  assert.equal(paper.state.positions.length, 0, "a failed lookup is not a clear calendar");
  assert.equal((await get("/api/dashboard")).body.paper.earnings, "partial");

  world.down.clear();
  setClock(OPEN + 72 * 60 * MINUTE + 6 * MINUTE); // failures are asked for again after five minutes
  await refreshStocks();
  const bought = paper.state.positions.map((p) => p.symbol);
  assert.ok(bought.includes("KO") && bought.includes("MCD"), bought.join());
  assert.equal(bought.includes("PEP"), false, "it reports in four days");
  assert.equal((await get("/api/paper")).body.earnings, "ok");
});

test("without a Finnhub key the dashboard says that report dates are unavailable", async () => {
  paper.reset("low");
  assert.equal((await get("/api/dashboard")).body.paper.earnings, "unavailable");
});
