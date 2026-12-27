// PaperTrail — backend.
// Background refreshers keep an in-memory snapshot warm so the browser always
// gets an instant response and we stay gentle with the upstream APIs.
//
//   stocks  : CNBC batch quotes for the whole universe (cheap, ~every 60s)
//   charts  : one CNBC daily chart for each stock after each close -> RSI/SMA/rating
//   crypto  : CoinGecko (~90s)
//   news    : Google News RSS (~5m)

import "./lib/config.js"; // loads optional .env keys before anything reads them
import express from "express";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasFinnhub, fetchAnalyst, fetchEarnings } from "./lib/finnhub.js";
import { hasFred, fetchMacroIndicators } from "./lib/fred.js";
import { PaperEngine, decideEntry, isRisk, isSameCoin } from "./lib/paper.js";
import { DailyBacktest } from "./lib/backtest-daily.js";
import { autopilotStudy, momentumStudy } from "./lib/studies.js";
import { MomentumEngine, formationReturn } from "./lib/momentum.js";

import { INDICES, EQUITIES, ALL_STOCK_SYMBOLS, normalizeSymbol, displayName, registerSymbols, currencyOf, isScanned } from "./lib/universe.js";
import { fetchScanUniverse } from "./lib/sp500.js";
import {
  fetchQuotes, fetchSingleQuote, fetchChart, fitsYearRange,
  rescoreWithEnrichment, mapPool, datedCloses,
} from "./lib/cnbc.js";
import { ChartStore } from "./lib/charts.js";
import { limiter } from "./lib/limiter.js";
import { isDoubtful } from "./lib/splits.js";
import { isUsMarketOpen } from "./lib/session.js";
import { needsSpyStart, startSpy } from "./lib/book.js";
import { localWritesOnly } from "./lib/guard.js";
import { fetchTopCrypto, fetchCoins, fetchTrendingCrypto, fetchGlobalCrypto } from "./lib/crypto.js";
import { fetchNews, fetchSymbolNews, fetchMacroNews } from "./lib/news.js";
import { themesForSymbol, newsSentiment, eventRisk } from "./lib/catalysts.js";
import { fetchProfile } from "./lib/profile.js";
import { computeOutlook } from "./lib/outlook.js";
import { fetchDjtFeed, fetchMemeFeed } from "./lib/djt/feed.js";
import { computeConviction, computeEntry } from "./lib/conviction.js";
import { sma, rsi, macd, returnPct, cagrFromPoints } from "./lib/indicators.js";

// Build the technical/fundamental context conviction + entry timing read from.
function convictionCtx(q, extra = {}) {
  return {
    price: q.price, sma20: q.sma20, sma50: q.sma50, sma200: q.sma200,
    rsi: q.rsi, macdHist: q.macdHist, ret1m: q.ret1m, ret3m: q.ret3m, ret6m: q.ret6m,
    volRatio: q.volRatio, pctFrom52wHigh: q.pctFrom52wHigh, rangePos: q.rangePos,
    fiftyTwoWeekHigh: q.fiftyTwoWeekHigh, fiftyTwoWeekLow: q.fiftyTwoWeekLow,
    fund: q.fund, ...extra,
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;
// Where the books and saved lists live. Tests point this at a temporary folder.
const DATA_DIR = process.env.PAPERTRAIL_DATA_DIR || path.join(__dirname, "data");

// Simulated paper-trading autopilot (fake money — validates the app's signals).
const paper = new PaperEngine({ file: path.join(DATA_DIR, "paper.json") });

// H1 traded forward: 12-1 momentum, top 15, monthly, no stops. Its own book, so
// it can be compared head-to-head with the breakout autopilot and with SPY.
// In the backtest most of H1's edge is hindsight (docs/results/momentum.json).
// This is the honest test: picks made before the outcome is known.
const momentum = new MomentumEngine({
  file: path.join(DATA_DIR, "momentum.json"),
  topN: 15,
  rebalanceDays: 28,
  minRanked: 1000, // of about 1,500: never rebalance from a partial download
});

// The momentum ranking and the daily ratings each ask for about 1,500 charts, so they
// take turns.
const oneAtATime = limiter(1);
const refreshMomentum = () => (momentum.isDue() ? oneAtATime(rebalanceMomentum) : null);

// Universe rule, fixed and deliberately dumb: every stock the dashboard tracks.
// No screening, no cherry-picking — that's the whole point.
async function rebalanceMomentum() {
  if (!momentum.isDue()) return;
  try {
    log(`momentum[SIM] rebalance due — ranking ${EQUITIES.length} stocks by 12-1 momentum…`);
    const results = await mapPool(EQUITIES, 3, async (sym) => {
      const { points } = await fetchChart(sym, "5Y"); // ~10yr weekly
      return { symbol: sym, momentum: formationReturn(points, points.length - 1), year: points.slice(-53) };
    }, 100);
    // Live prices to trade at. The weekly bars are for RANKING only: their last
    // bar is a stale week-close and can sit >15% away from the current market,
    // which would book a fake gain/loss the moment we mark to market.
    // Ranking takes minutes, so the live prices are read after it.
    const live = new Map(freshStocks().filter((q) => q.price > 0 && inScan(q)).map((q) => [q.symbol, q]));
    const ranked = results
      .filter((r) => r.ok && r.value.momentum != null && live.has(r.value.symbol))
      .filter(({ value: { symbol, year } }) => fitsYearRange(year, live.get(symbol)))
      .map(({ value: { symbol, momentum } }) => {
        const { price, lastClose } = live.get(symbol);
        return { symbol, name: displayName(symbol), price, lastClose, momentum };
      })
      .sort((a, b) => b.momentum - a.momentum);
    if (momentum.rebalance(ranked, Date.now())) {
      log(`momentum[SIM] rebalanced from ${ranked.length} ranked → top ${momentum.topN}: ` +
          momentum.state.positions.map((p) => p.symbol).join(", "));
    } else {
      log(`momentum[SIM] waiting: ${ranked.length} stocks ranked, and either that is too few or a holding may have split`);
    }
  } catch (err) {
    log(`momentum refresh failed: ${err.message}`);
  }
}

function markMomentum(bars) {
  const quotes = Object.fromEntries(freshStocks().map((q) => [q.symbol, q]));
  if (Object.keys(quotes).length) momentum.mark(quotes, Date.now(), bars).forEach(logSplit);
}

const logSplit = ({ symbol, ratio }) =>
  log(`${symbol} has split: ${ratio.toFixed(4)} new shares for each old one. Its share count, prices and stop were restated.`);

// Two years of daily closes, asked for at most once in ten minutes.
const closesCache = new Map(); // symbol -> { at, closes }
async function dailyCloses(sym) {
  const hit = closesCache.get(sym);
  if (Date.now() - hit?.at < 10 * 60_000) return hit.closes;
  const { points } = await fetchChart(sym, "3M").catch(() => ({ points: [] })); // ~2yr daily
  if (!points.length) log(`no daily chart for ${sym}, trying again in ten minutes`);
  closesCache.set(sym, { at: Date.now(), closes: datedCloses(points) });
  return closesCache.get(sym).closes;
}

// The closes of any holding whose price has jumped so far that it may have split.
async function chartsForDoubtful() {
  const quotes = new Map(freshStocks().map((q) => [q.symbol, q]));
  const doubtful = [...paper.state.positions, ...momentum.state.positions]
    .filter((p) => !p.isCrypto && isDoubtful(p, quotes.get(p.symbol)))
    .map((p) => p.symbol);
  const bars = new Map();
  for (const sym of new Set(doubtful)) bars.set(sym, await dailyCloses(sym));
  return bars;
}

// A book from before the comparison with SPY starts at SPY's close before it began.
async function fillBenchmarks() {
  for (const { state } of [paper, momentum]) if (needsSpyStart(state)) startSpy(state, await dailyCloses("SPY"));
}

// Spot FX for the non-USD listings the book holds. Quoted as USD per 1 unit of
// the foreign currency, so multiplying a local price by it yields USD.
const fxRates = { USD: 1 };
const FX_SYMBOLS = { AUD: "AUD=" };

async function refreshFx() {
  try {
    const wanted = Object.entries(FX_SYMBOLS);
    const qs = await fetchQuotes(wanted.map(([, sym]) => sym));
    const bySym = new Map(qs.map((q) => [q.symbol, q]));
    for (const [ccy, sym] of wanted) {
      const p = bySym.get(sym)?.price;
      if (p > 0) fxRates[ccy] = p;
    }
    log(`fx: ${Object.entries(fxRates).filter(([c]) => c !== "USD").map(([c, r]) => `${c}=${r}`).join(" ") || "none"}`);
  } catch (err) {
    // Keep the last known rate rather than reverting to 1, which would
    // silently revalue every foreign position by ~40%.
    log(`fx refresh failed: ${err.message}`);
  }
}

// The books only use prices from the last few minutes. Older ones, kept on screen
// through an outage, never reach them.
const MAX_PRICE_AGE = 3 * 60_000;
const isFresh = (snapshot) => Date.now() - snapshot.updatedAt < MAX_PRICE_AGE;
const freshStocks = () => (isFresh(store.stocks) ? store.stocks.quotes.filter((q) => !q.stale) : []);
const freshCoins = () => (isFresh(store.crypto) ? [...store.crypto.top, ...heldCoins] : []);

// Coins load first and trade at night, so a new book would start with nothing but
// coins. It waits until most stocks are rated and New York is open. Later purchases
// only wait for the ratings.
function mayOpenTrades(stocks) {
  const scanned = stocks.filter(inScan);
  const rated = scanned.filter((q) => q.conviction).length;
  return rated > scanned.length / 2 && (paper.hasTraded || isUsMarketOpen());
}

function runPaperCycle(bars) {
  try {
    const stocks = freshStocks();
    const actions = paper.evaluate({
      stocks,
      crypto: freshCoins(),
      fx: fxRates,
      bars,
      usOpen: isUsMarketOpen(),
      mayOpen: mayOpenTrades(stocks),
      now: Date.now(),
    });
    for (const a of actions) {
      if (a.type === "split") { logSplit(a); continue; }
      log(`paper[SIM] ${a.type === "open" ? "BUY " : "SELL"} ${a.symbol} @ $${a.price}${a.reason ? ` — ${a.reason}` : ""}${a.pnl != null ? ` (P&L $${a.pnl.toFixed(2)})` : ""}`);
    }
  } catch (err) {
    log(`paper cycle failed: ${err.message}`);
  }
}

const STOCK_INTERVAL = 60_000;
const CHART_INTERVAL = 30 * 60_000;
const CRYPTO_INTERVAL = 90_000;
const NEWS_INTERVAL = 300_000;

const indexSet = new Set(INDICES.map((i) => i.symbol));
// Indexes, futures and Treasury yields such as US10Y have no company behind them. A
// company can start with "US" too: US Bancorp is USB.
const isIndex = (sym) => /^[.@]|^US\d+[MY]$/.test(sym);

const charts = new ChartStore({ file: path.join(DATA_DIR, "charts.json") });
// symbol -> analyst consensus (only populated when a Finnhub key is set)
const analystCache = new Map();
// symbol -> { at, data, failed } next-earnings info (12h TTL; dates rarely move)
const earningsCache = new Map();
const EARNINGS_TTL = 12 * 3600_000;
const EARNINGS_RETRY = 5 * 60_000; // after a failed lookup
const hasEarnings = (hit) => hit != null && Date.now() - hit.at < (hit.failed ? EARNINGS_RETRY : EARNINGS_TTL);

async function getEarnings(sym) {
  if (!hasFinnhub()) return null;
  const hit = earningsCache.get(sym);
  if (hasEarnings(hit)) return hit.data;
  const next = await fetchEarnings(sym).then((data) => ({ data }), () => ({ data: hit?.data ?? null, failed: true }));
  earningsCache.set(sym, { ...next, at: Date.now() });
  return next.data;
}

// Low and medium risk avoid companies about to report. So the date is looked up for the
// stocks they would buy, before they buy them.
async function lookUpEarnings() {
  if (!hasFinnhub() || !paper.profile.skipEarningsDays || !isUsMarketOpen()) return;
  const wouldBuy = freshStocks()
    .filter((q) => q.earningsUnknown && decideEntry({ ...q, earningsUnknown: false }, paper.profile))
    .sort((a, b) => b.conviction.score - a.conviction.score)
    .slice(0, 12);
  await mapPool(wouldBuy, 2, (q) => getEarnings(q.symbol), 500);
  wouldBuy.forEach(applyEnrichment);
}

function earningsStatus() {
  if (!hasFinnhub()) return "unavailable";
  const failed = [...earningsCache.values()].some((e) => e.failed && Date.now() - e.at < 30 * 60_000);
  return failed ? "partial" : "ok";
}

const store = {
  startedAt: Date.now(),
  stocks: {
    updatedAt: null, indices: [], quotes: [],
    gainers: [], losers: [], mostActive: [], opportunities: [], errors: 0,
  },
  crypto: { updatedAt: null, global: null, top: [], trending: [] },
  news: { updatedAt: null, items: [] },
  macro: { updatedAt: null, items: [] },
  econ: { updatedAt: null, indicators: [] }, // FRED series (needs FRED_API_KEY)
  djt: { updatedAt: null, origin: null, alerts: [], stats: {} },
  meme: { updatedAt: null, origin: null, candidates: [], rejected: [], stats: {} },
  status: { stocks: "pending", crypto: "pending", news: "pending", djt: "pending", meme: "pending" },
};

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function applyEnrichment(quote) {
  quote.currency = currencyOf(quote.symbol);
  const technicals = charts.read(quote);
  if (!technicals) return quote;
  Object.assign(quote, technicals);
  rescoreWithEnrichment(quote);
  // Full conviction + entry once we have real technicals (folds in analyst
  // consensus + upcoming earnings when cached for this symbol).
  if (quote.rsi != null && quote.sma50 != null) {
    const lookup = earningsCache.get(quote.symbol);
    const earnings = lookup?.data ?? null;
    const ctx = convictionCtx(quote, { analyst: analystCache.get(quote.symbol), earnings });
    quote.conviction = computeConviction(ctx);
    quote.entry = computeEntry(ctx);
    quote.earnings = earnings;
    quote.earningsUnknown = hasFinnhub() && (!lookup || lookup.failed === true);
  }
  return quote;
}

// Rank equities into the gainers/losers/most-active/opportunity lists.
// With small caps in the universe, liquidity gates keep thin/penny names from
// polluting the lists: their delayed prints and easy multi-percent swings
// would otherwise dominate every board.
// Only scanned names priced in dollars take part. A pinned fund, or a listing that
// turns out to be foreign, would be compared on the wrong scale.
const inScan = (q) => isScanned(q.symbol) && q.currency === "USD";
function rankEquities(quotes) {
  const equities = quotes.filter(inScan);
  const liquid = (q, minVol) => (q.price ?? 0) >= 3 && Math.max(q.volume ?? 0, q.avgVol10 ?? 0) >= minVol;
  const byChange = equities.filter((q) => q.changePct != null && liquid(q, 100_000))
    .sort((a, b) => b.changePct - a.changePct);
  const byVolume = [...equities].filter((q) => q.volume != null)
    .sort((a, b) => b.volume - a.volume);
  const byOpportunity = equities.filter((q) => liquid(q, 300_000))
    .sort((a, b) => (b.opportunity?.score || 0) - (a.opportunity?.score || 0));
  return {
    gainers: byChange.slice(0, 15),
    losers: byChange.slice(-15).reverse(),
    mostActive: byVolume.slice(0, 15),
    opportunities: byOpportunity.slice(0, 15),
  };
}

// Works the ratings and lists out again after something they depend on has changed.
function rerate() {
  store.stocks.indices.forEach(applyEnrichment);
  store.stocks.quotes.forEach(applyEnrichment);
  Object.assign(store.stocks, rankEquities(store.stocks.quotes));
}

const KEEP_QUOTE = 60 * 60_000;
let foreignNames = "";
let firstScanDone;
const firstScan = new Promise((resolve) => { firstScanDone = resolve; });

async function refreshStocks() {
  try {
    // Everything the books hold is priced too, even when it is outside the scan.
    const held = [...paper.state.positions, ...momentum.state.positions].filter((p) => !p.isCrypto).map((p) => p.symbol);
    const wanted = [...new Set([...ALL_STOCK_SYMBOLS, ...held])];
    const fresh = await fetchQuotes(wanted);
    if (!fresh.length) throw new Error("no quotes came back");

    // One failed request drops 40 stocks. Show their last quotes until they return.
    const got = new Set(fresh.map((q) => q.symbol));
    const missing = wanted.filter((s) => !got.has(s));
    const last = new Map([...store.stocks.indices, ...store.stocks.quotes].map((q) => [q.symbol, q]));
    const kept = missing.map((s) => last.get(s)).filter((q) => q && Date.now() - q.updated < KEEP_QUOTE);
    const quotes = [...fresh, ...kept.map((q) => ({ ...q, stale: true }))].map(applyEnrichment);

    const indices = INDICES
      .map((i) => {
        const q = quotes.find((x) => x.symbol === i.symbol);
        if (q && i.unit) q.unit = i.unit;
        return q;
      })
      .filter(Boolean);
    const equities = quotes.filter((q) => !indexSet.has(q.symbol));

    store.stocks = {
      updatedAt: Date.now(),
      indices,
      quotes: equities,
      ...rankEquities(equities),
      errors: missing.length,
    };
    store.status.stocks = fresh.length < wanted.length / 2 ? "degraded" : "ok";
    log(`stocks: ${equities.length} equities, ${indices.length} indices, ${missing.length} missing`);
    const foreign = equities.filter((q) => isScanned(q.symbol) && !inScan(q)).map((q) => `${q.symbol} (${q.currency})`).join(", ");
    if (foreign && foreign !== foreignNames) log(`stocks: left out of the lists, not priced in US dollars: ${foreign}`);
    foreignNames = foreign;
    firstScanDone();
    const bars = await chartsForDoubtful();
    await fillBenchmarks();
    await lookUpEarnings();
    runPaperCycle(bars);
    markMomentum(bars);
  } catch (err) {
    store.status.stocks = "error";
    log(`stocks refresh failed: ${err.message}`);
  }
}

// Chart every scanned stock once after each close, so that all of them have a rating
// and the radar compares them on the same terms. It takes about five minutes.
const refreshCharts = () => oneAtATime(async () => {
  try {
    const s = store.stocks;
    const held = new Set(paper.state.positions.filter((p) => !p.isCrypto && !p.manual).map((p) => p.symbol));
    // The autopilot's holdings come first, because its stops need the chart. Then the
    // stocks on show.
    const first = [
      ...s.indices, ...s.quotes.filter((q) => held.has(q.symbol)),
      ...s.opportunities, ...s.gainers, ...s.losers, ...s.mostActive,
    ];
    for (const batch of [[...new Set(first)], s.quotes.filter(inScan)]) {
      const result = await charts.update(batch);
      if (!result) continue;
      rerate();
      const rated = store.stocks.quotes.filter((q) => q.conviction).length;
      log(`charts: ${result.done} of ${result.wanted} fetched, ${rated} of ${store.stocks.quotes.length} stocks rated`);
    }
  } catch (err) {
    log(`charts failed: ${err.message}`);
  }
});

// Pull real analyst consensus for the names we surface on cards, so their 1–5
// rating reflects Wall Street too. Only runs when a Finnhub key is configured.
async function refreshAnalyst() {
  if (!hasFinnhub()) return;
  try {
    const s = store.stocks;
    const wanted = [...new Set([...s.opportunities, ...s.gainers, ...s.losers].map((q) => q.symbol))].slice(0, 24);
    if (!wanted.length) return;
    const results = await mapPool(wanted, 3, (sym) => fetchAnalyst(sym), 300);
    let ok = 0;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r.ok && r.value) { analystCache.set(wanted[i], r.value); ok++; }
    }
    rerate(); // with the analyst overlay
    log(`analyst: ${ok}/${wanted.length} consensus merged`);
  } catch (err) {
    log(`analyst refresh failed: ${err.message}`);
  }
}

// Warm the earnings cache for the surfaced names (runs on its own cadence,
// offset from the analyst job, to stay inside Finnhub's 60 calls/min).
async function refreshEarnings() {
  if (!hasFinnhub()) return;
  try {
    const s = store.stocks;
    const wanted = [...new Set([...s.opportunities, ...s.gainers, ...s.mostActive].map((q) => q.symbol))]
      .filter((sym) => !hasEarnings(earningsCache.get(sym)))
      .slice(0, 20);
    if (!wanted.length) return;
    const results = await mapPool(wanted, 2, (sym) => getEarnings(sym), 500);
    const ok = results.filter((r) => r.ok && r.value).length;
    rerate(); // cards pick up earnings badges + entry warnings now
    log(`earnings: ${ok}/${wanted.length} upcoming dates cached`);
  } catch (err) {
    log(`earnings refresh failed: ${err.message}`);
  }
}

// Real US macro series via FRED (only when FRED_API_KEY is set). Daily data —
// hourly refresh is plenty.
async function refreshEcon() {
  if (!hasFred()) return;
  try {
    const indicators = await fetchMacroIndicators();
    if (indicators.length) store.econ = { updatedAt: Date.now(), indicators };
    log(`econ: ${indicators.length} FRED indicators`);
  } catch (err) {
    log(`econ refresh failed: ${err.message}`);
  }
}

function rateCoin(c) {
  const ctx = { isCrypto: true, price: c.price, change24h: c.change24h, change7d: c.change7d };
  c.conviction = computeConviction(ctx);
  c.entry = computeEntry(ctx);
  return c;
}

// Coins the book holds that are no longer in the top 50. They are priced, not listed.
let heldCoins = [];
async function fetchHeldCoins(top) {
  const missing = paper.state.positions.filter((p) => p.isCrypto && !top.some((c) => isSameCoin(p, c)));
  const ids = missing.filter((p) => p.coinId).map((p) => p.coinId);
  const symbols = missing.filter((p) => !p.coinId).map((p) => p.symbol.toLowerCase());
  const found = await Promise.all([
    ids.length ? fetchCoins({ ids }) : [],
    symbols.length ? fetchCoins({ symbols }) : [],
  ]);
  return found.flat();
}

async function refreshCrypto() {
  try {
    const [global, topRaw, trending] = await Promise.all([
      fetchGlobalCrypto().catch(() => store.crypto.global),
      fetchTopCrypto(50),
      fetchTrendingCrypto().catch(() => store.crypto.trending),
    ]);
    if (!topRaw.length) throw new Error("no coins came back");
    const top = topRaw.map(rateCoin);
    heldCoins = (await fetchHeldCoins(top).catch(() => [])).map(rateCoin);
    store.crypto = { updatedAt: Date.now(), global, top, trending };
    store.status.crypto = "ok";
    log(`crypto: ${top.length} coins, ${trending.length} trending`);
    runPaperCycle();
  } catch (err) {
    store.status.crypto = "error";
    log(`crypto refresh failed: ${err.message}`);
  }
}

async function refreshNews() {
  try {
    const [items, macro] = await Promise.all([
      fetchNews(),
      fetchMacroNews().catch(() => []),
    ]);
    store.news = { updatedAt: Date.now(), items };
    store.macro = { updatedAt: Date.now(), items: macro };
    store.status.news = items.length ? "ok" : "degraded";
    log(`news: ${items.length} headlines, ${macro.length} macro`);
  } catch (err) {
    store.status.news = "error";
    log(`news refresh failed: ${err.message}`);
  }
}

// Watcher output. Published by scripts/djt-watch.js + scripts/meme-watch.js,
// either locally or by the GitHub Actions run; we only read it.
async function refreshWatchers() {
  const [djt, meme] = await Promise.allSettled([fetchDjtFeed(), fetchMemeFeed()]);
  if (djt.status === "fulfilled") {
    store.djt = djt.value;
    store.status.djt = djt.value.origin === "absent" ? "degraded" : "ok";
    log(`djt feed: ${djt.value.alerts.length} alerts (${djt.value.origin})`);
  } else {
    store.status.djt = "error";
    log(`djt feed failed: ${djt.reason.message}`);
  }
  if (meme.status === "fulfilled") {
    store.meme = meme.value;
    store.status.meme = meme.value.origin === "absent" ? "degraded" : "ok";
    log(`meme feed: ${meme.value.candidates.length} candidates (${meme.value.origin})`);
  } else {
    store.status.meme = "error";
    log(`meme feed failed: ${meme.reason.message}`);
  }
}

function schedule(fn, interval, delay = 0) {
  setTimeout(() => { fn(); setInterval(fn, interval); }, delay);
}

// --- HTTP ---
const app = express();
app.use(express.static(path.join(__dirname, "public")));

// Express 4 does not catch an error in an async route, and Node exits on one.
const safe = (route) => (req, res, next) => route(req, res, next).catch(next);

// Covers /api/paper/position/close as well. A backtest changes nothing, so it is open.
app.use(["/api/momentum/reset", "/api/paper/reset", "/api/paper/position"], localWritesOnly);

app.get("/api/dashboard", (_req, res) => {
  // Ship rankings + a breadth summary, not all ~500 raw quotes (payload size).
  const { quotes: priced, ...stocksLite } = store.stocks;
  const quotes = priced.filter(inScan);
  const adv = quotes.filter((q) => (q.changePct ?? 0) > 0).length;
  const dec = quotes.filter((q) => (q.changePct ?? 0) < 0).length;
  const avg = quotes.length ? quotes.reduce((a, q) => a + (q.changePct ?? 0), 0) / quotes.length : null;
  res.json({
    status: store.status,
    market: { usOpen: isUsMarketOpen() },
    universeSize: EQUITIES.length,
    stocks: { ...stocksLite, breadth: { adv, dec, avg, total: quotes.length } },
    crypto: store.crypto,
    news: store.news,
    macro: store.macro,
    econ: store.econ,
    djt: store.djt,
    meme: store.meme,
    paper: paperSummary(),
    momentum: momentumSummary(),
  });
});

app.get("/api/djt", (_req, res) => res.json(store.djt));
app.get("/api/meme", (_req, res) => res.json(store.meme));

// H1 forward book (simulated).
const momentumSummary = () => ({ ...momentum.summary(), study: momentumStudy() });
app.get("/api/momentum", (_req, res) => res.json(momentumSummary()));
app.post("/api/momentum/reset", express.json(), (_req, res) => {
  momentum.reset();
  log("momentum[SIM] book reset");
  res.json(momentumSummary());
});

// Historical backtest — replays the same rules over ~2 years of real daily bars.
const dailyBacktest = new DailyBacktest({
  names: () => EQUITIES,
  minNames: 1000, // the built-in names alone are today's best-known winners
  fetchBars: async (sym) => (await fetchChart(sym, "3M")).points, // "3M" is CNBC's name for ~2yr daily
});

app.post("/api/backtest", express.json(), async (req, res) => {
  const risk = isRisk(req.body?.risk) ? req.body.risk : paper.state.risk;
  try {
    const r = await dailyBacktest.run(risk);
    if (!r.cached) {
      log(`backtest[SIM] ${r.days} days at ${risk} risk: ` + (r.warning ??
        `median ${r.samples.medianVsSpyPct.toFixed(1)} points against SPY, ${r.samples.beat} of ${r.samples.count} samples beat it`));
    }
    res.json(r);
  } catch (err) {
    log(`backtest failed: ${err.message}`);
    res.status(err.status ?? 500).json({ error: `Backtest failed: ${err.message}` });
  }
});

// Paper-trading autopilot (simulated). Full state, and reset with a risk level.
const paperSummary = () => ({ ...paper.summary(), earnings: earningsStatus(), study: autopilotStudy(paper.state.risk, paper.stopMode) });
app.get("/api/paper", (_req, res) => res.json(paperSummary()));

// Open a pinned manual position. Simulated money only — same book, same rules
// for marking, but exempt from the engine's entry and exit logic.
const refuse = (res, status, reason) => res.status(status).json({ ok: false, reason, error: reason });
app.post("/api/paper/position", express.json(), safe(async (req, res) => {
  const { symbol, amount, note } = req.body || {};
  const sym = normalizeSymbol(symbol);
  if (!sym) return refuse(res, 400, "symbol required");

  // Not in the latest scan: fetch it directly rather than refuse.
  const quote = freshStocks().find((q) => q.symbol === sym) ?? (await fetchQuotes([sym]))[0];
  const price = quote?.price;
  if (price == null) return refuse(res, 404, `no price for ${sym}`);

  const currency = currencyOf(sym);
  const fxRate = fxRates[currency];
  if (currency !== "USD" && !FX_SYMBOLS[currency]) {
    return refuse(res, 400, `${sym} is priced in ${currency}, which PaperTrail cannot convert to US dollars`);
  }
  if (currency !== "USD" && !(fxRate > 0)) {
    return refuse(res, 503, `no ${currency}/USD rate available yet — try again shortly`);
  }
  const r = paper.openManual({
    symbol: sym, name: quote.name, price, notional: Number(amount), note,
    currency, fxRate: fxRate ?? 1, lastClose: quote.lastClose,
  });
  if (!r.ok) return refuse(res, 400, r.reason);
  log(`paper[SIM] manual open ${sym} $${Number(amount).toFixed(2)} @ ${price}`);
  res.json(r);
}));
app.post("/api/paper/position/close", express.json(), (req, res) => {
  const sym = normalizeSymbol(req.body?.symbol);
  const r = paper.closeManual(sym);
  if (!r.ok) return refuse(res, 404, r.reason);
  log(`paper[SIM] manual close ${sym} @ ${r.trade.exitPrice} (P&L $${r.trade.pnl.toFixed(2)})`);
  res.json(r);
});
app.post("/api/paper/reset", express.json(), (req, res) => {
  const risk = req.body?.risk;
  if (risk != null && !isRisk(risk)) {
    return res.status(400).json({ error: `Unknown risk level: ${risk}` });
  }
  paper.reset(risk);
  log(`paper[SIM] book reset (risk=${paper.state.risk})`);
  res.json(paperSummary());
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, uptimeMs: Date.now() - store.startedAt, status: store.status, providers: { finnhub: hasFinnhub(), fred: hasFred() } });
});

// One quote with its rating, for a watchlist row. Every row asks at every refresh, so a
// scanned stock is answered from the last scan.
app.get("/api/quote/:symbol", async (req, res) => {
  try {
    const sym = normalizeSymbol(req.params.symbol);
    const q = freshStocks().find((x) => x.symbol === sym) ?? (await fetchSingleQuote(sym));
    try {
      if (charts.needs(q)) await charts.load(sym);
    } catch { /* the quote is still worth showing without a chart */ }
    // Warm earnings too so watchlist rows can badge + alert on report dates.
    if (hasFinnhub() && !isIndex(sym)) await getEarnings(sym);
    res.json(applyEnrichment(q));
  } catch (err) {
    res.status(404).json({ error: `Could not fetch ${req.params.symbol}`, detail: err.message });
  }
});

// Full analysis: quote + company summary + recent news + multi-horizon outlook.
const analysisCache = new Map(); // symbol -> { at, data }
app.get("/api/analysis/:symbol", async (req, res) => {
  const sym = normalizeSymbol(req.params.symbol);
  try {
    const hit = analysisCache.get(sym);
    if (hit && Date.now() - hit.at < 5 * 60_000) return res.json(hit.data);

    const name = displayName(sym);
    const [quote, daily, weekly, profile, news] = await Promise.all([
      fetchSingleQuote(sym),
      fetchChart(sym, "1M").catch(() => ({ points: [] })),   // ~1yr daily
      fetchChart(sym, "5Y").catch(() => ({ points: [] })),   // ~10yr weekly
      fetchProfile(sym, name).catch(() => null),
      fetchSymbolNews(sym, name).catch(() => []),
    ]);

    const closes = daily.points.map((p) => p.c);
    const m = macd(closes);
    const f = quote.fund || {};
    const { epsGrowth, revGrowth } = f;

    const technicals = {
      price: quote.price,
      sma20: sma(closes, 20),
      sma50: sma(closes, 50),
      sma200: sma(closes, 200),
      rsi: rsi(closes, 14),
      macdHist: m?.hist ?? null,
      ret5d: returnPct(closes, 5),
      ret1m: returnPct(closes, 21),
      ret3m: returnPct(closes, 63),
      ret6m: returnPct(closes, 126),
      volRatio: quote.volRatio,
      pctFrom52wHigh: quote.pctFrom52wHigh,
      rangePos: quote.rangePos,
    };
    const cagr = {
      y1: cagrFromPoints(weekly.points, 1),
      y5: cagrFromPoints(weekly.points, 5),
      y10: cagrFromPoints(weekly.points, 10),
    };

    const outlook = computeOutlook({
      ...technicals,
      fpe: f.fpe, epsGrowth, revGrowth, roe: f.roe, netMargin: f.netMargin,
      grossMargin: f.grossMargin, debtEquity: f.debtEquity, dividendYield: f.dividendYield,
      cagr5y: cagr.y5, cagr10y: cagr.y10,
    });

    const isIdx = isIndex(sym);

    // Optional: real analyst consensus + next earnings (Finnhub key required).
    const [analyst, earnings] = !isIdx && hasFinnhub()
      ? await Promise.all([
          fetchAnalyst(sym, quote.price).catch(() => null),
          getEarnings(sym),
        ])
      : [null, null];

    const cvCtx = convictionCtx(quote, {
      ...technicals,
      analyst,  // folds real analyst consensus into the 1–5 rating
      earnings, // adds the earnings event-risk warning to the entry plan
    });
    const conviction = computeConviction(cvCtx);
    const entry = computeEntry(cvCtx);

    const catalysts = {
      themes: isIdx ? [] : themesForSymbol(sym),
      sentiment: newsSentiment(news),
      eventRisk: eventRisk(quote),
    };

    const data = {
      symbol: sym, name, quote, profile, news, technicals,
      fundamentals: f,
      cagr, outlook, conviction, entry, catalysts, analyst, earnings,
      tradingViewSymbol: toTradingView(sym, quote.exchange),
      generatedAt: Date.now(),
    };
    analysisCache.set(sym, { at: Date.now(), data });
    res.json(data);
  } catch (err) {
    res.status(404).json({ error: `Could not analyze ${req.params.symbol}`, detail: err.message });
  }
});

// Best-effort mapping to a TradingView symbol for the embedded live chart.
const TV_INDEX = {
  ".SPX": "SP:SPX", ".IXIC": "NASDAQ:IXIC", ".DJI": "DJ:DJI", ".RUT": "TVC:RUT",
  ".VIX": "TVC:VIX", ".DXY": "TVC:DXY", "US10Y": "TVC:US10Y",
  "@GC.1": "COMEX:GC1!", "@CL.1": "NYMEX:CL1!",
};
function toTradingView(sym, exchange) {
  if (TV_INDEX[sym]) return TV_INDEX[sym];
  if (isIndex(sym)) return null;
  const e = (exchange || "").toUpperCase();
  let prefix = "NASDAQ";
  if (e.includes("NYSE") || e.includes("NEW YORK")) prefix = "NYSE";
  else if (e.includes("NASDAQ")) prefix = "NASDAQ";
  else if (e.includes("ARCA") || e.includes("BATS") || e.includes("AMEX")) prefix = "AMEX";
  return `${prefix}:${sym}`;
}

// Historical series for the detail chart.
app.get("/api/history/:symbol", async (req, res) => {
  try {
    const sym = normalizeSymbol(req.params.symbol);
    const range = req.query.range || "6M";
    res.json(await fetchChart(sym, range));
  } catch (err) {
    res.status(404).json({ error: `No history for ${req.params.symbol}`, detail: err.message });
  }
});

// Errors come back as JSON, like every other answer, and without a stack trace.
app.use((err, _req, res, _next) => {
  const badRequest = err.status >= 400 && err.status < 500;
  if (!badRequest) log(`request failed: ${err.stack}`);
  res.status(badRequest ? err.status : 500).json({ error: badRequest ? "The request could not be read." : "Something went wrong on the server." });
});

// This machine's LAN IPv4 addresses — the URLs a phone on the same Wi-Fi uses.
function lanUrls(port) {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === "IPv4" && !ni.internal) out.push(`http://${ni.address}:${port}`);
    }
  }
  return out;
}

// Expand the scan universe to the live S&P 1500 (large + mid + small caps), so the
// Opportunity Radar screens the whole investable US market plus the curated
// momentum/ADR names. If an index list is missing, keep trying in the background.
async function loadUniverse() {
  const { list, breakdown, complete } = await fetchScanUniverse({ cacheFile: path.join(DATA_DIR, "universe.json") });
  registerSymbols(list);
  console.log(`  Scan universe: \x1b[32m${EQUITIES.length} stocks\x1b[0m (${breakdown.join(" · ")} + curated extras/ADRs)`);
  if (!complete) setTimeout(loadUniverse, 30 * 60_000).unref();
}

async function onListening() {
  console.log("\n  \x1b[33m▁▂▃▅▂▇\x1b[0m  PAPERTRAIL is live\n");
  console.log(`  On this Mac:   http://localhost:${PORT}`);
  const lan = lanUrls(PORT);
  if (lan.length) {
    console.log(`  On your phone: ${lan[0]}   \x1b[2m(same Wi-Fi network)\x1b[0m`);
    lan.slice(1).forEach((u) => console.log(`                 ${u}`));
  }

  await loadUniverse();
  console.log(`  Analyst data:  ${hasFinnhub() ? "\x1b[32mFinnhub key active ✓ (analyst consensus + earnings dates)\x1b[0m" : "\x1b[2mno key (add FINNHUB_API_KEY to .env for analyst consensus)\x1b[0m"}`);
  console.log(`  Macro data:    ${hasFred() ? "\x1b[32mFRED key active ✓ (rates, CPI, yield curve)\x1b[0m" : "\x1b[2mno key (add FRED_API_KEY to .env for real macro series)\x1b[0m"}`);
  console.log("");
  // FX first and often — the paper book cannot mark foreign holdings without it.
  schedule(refreshFx, 10 * 60_000, 0);
  schedule(refreshStocks, STOCK_INTERVAL, 0);
  // Charts wait for the first scan, which decides whose charts are wanted first.
  firstScan.then(() => schedule(refreshCharts, CHART_INTERVAL));
  schedule(refreshCrypto, CRYPTO_INTERVAL, 500);
  schedule(refreshNews, NEWS_INTERVAL, 1000);
  if (hasFinnhub()) {
    schedule(refreshAnalyst, 5 * 60_000, 12_000);
    schedule(refreshEarnings, 30 * 60_000, 90_000); // offset from analyst job (rate limit)
  }
  if (hasFred()) schedule(refreshEcon, 60 * 60_000, 2_000);
  // Self-gates on isDue(); the actual rebalance only fires every 28 days.
  schedule(refreshMomentum, 6 * 60 * 60_000, 60_000);
  schedule(refreshWatchers, 5 * 60_000, 2_500);
}

// Friendly message instead of a stack trace if the port is taken.
function onListenError(err) {
  if (err.code === "EADDRINUSE") {
    console.error(`\n  PaperTrail may already be running — port ${PORT} is in use.`);
    console.error(`  • Just open http://localhost:${PORT} in your browser, or`);
    console.error(`  • Free the port and relaunch:  lsof -ti tcp:${PORT} -sTCP:LISTEN | xargs kill\n`);
    process.exit(1);
  }
  throw err;
}

// True for "node server.js", false when a test imports this file.
function isMain() {
  try {
    return createRequire(import.meta.url).resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) {
  // Bind to 0.0.0.0 so other devices on the network (your phone) can reach it.
  app.listen(PORT, "0.0.0.0", onListening).on("error", onListenError);
}

export {
  app, store, paper, momentum,
  refreshStocks, refreshCharts, refreshCrypto, refreshFx, refreshMomentum, loadUniverse,
};
