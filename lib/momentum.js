// H1: cross-sectional momentum (12-1), the most-replicated anomaly in finance.
//
// Rank stocks by their 12-month return SKIPPING the most recent month, buy the
// top decile equal-weight, rebalance monthly, no stops. The skip matters: the
// last month carries short-term REVERSAL, which is the opposite effect and
// contaminates the signal if included (Jegadeesh & Titman, 1993).
//
// This is a separate strategy from lib/backtest.js, not a knob on it. That one
// traded daily breakouts with tight stops; this holds ranked winners for a
// month at a time and ignores price action in between.
//
// Same non-negotiable as the other engine: NO LOOK-AHEAD. Every decision at
// index i reads bars[0..i-SKIP] only, and a test proves rewriting the future
// can't change a past decision.
//
// Disclosed biases (not fixable for free):
//   - Hindsight: the universe is TODAY's index members. Many joined an index after
//     they had soared, and companies that failed are absent. Results skew optimistic,
//     and docs/results/momentum.json shows by how much for the S&P 500.
//   - Weekly closes: no intraday fills; monthly rebalance assumed at the close.

import { backUpBook, benchmarkOf, chartPoints, loadBook, noteRules, recordEquity, rulesReport, saveBook, trackDrawdown, trackSpy } from "./book.js";
import { computeMetrics } from "./paper.js";
import { settleSplit } from "./splits.js";

export const LOOKBACK = 52; // weeks (~12 months)
export const SKIP = 4;      // weeks (~1 month) — excluded on purpose
export const FEE = 0.001;   // 0.1% per side

// Return over [i-LOOKBACK-SKIP, i-SKIP]. Deliberately blind to the last SKIP
// weeks and to everything after i. Pure.
export function formationReturn(bars, i, lookback = LOOKBACK, skip = SKIP) {
  const end = i - skip;
  const start = i - lookback - skip;
  if (!bars || start < 0 || end >= bars.length || end <= start) return null;
  const a = bars[start]?.c, b = bars[end]?.c;
  if (!a || !b) return null;
  return ((b - a) / a) * 100;
}

// Strongest-first ranking across the cross-section at index i.
export function rankByMomentum(books, i, lookback = LOOKBACK, skip = SKIP) {
  return books
    .map((bk) => ({ ...bk, momentum: formationReturn(bk.bars, i, lookback, skip) }))
    .filter((x) => x.momentum != null)
    .sort((a, b) => b.momentum - a.momentum);
}

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);

// A book is { symbol, name, bars }. With `joinedAt` it is not ranked before that time.
export function runMomentumBacktest({
  books = [], benchmarkBars = [], topN = 15,
  lookback = LOOKBACK, skip = SKIP, rebalanceEvery = 4, firstRebalance = 0, // in weeks
  startingCash = 100_000, fee = FEE,
} = {}) {
  const warmup = lookback + skip;

  // Index every book by date so the cross-section walks one shared calendar.
  const indexed = books
    .filter((b) => b.bars?.length > warmup)
    .map((b) => ({ ...b, index: new Map(b.bars.map((x, i) => [dayKey(x.t), i])) }));

  const calSrc = benchmarkBars.length > warmup
    ? benchmarkBars
    : indexed.slice().sort((a, b) => b.bars.length - a.bars.length)[0]?.bars || [];
  const calendar = calSrc.slice(warmup);

  const empty = {
    rebalances: 0, startingCash, finalEquity: startingCash, holdings: [],
    metrics: { totalReturnPct: 0, trades: 0, winRate: null, avgWinPct: null, avgLossPct: null, profitFactor: null, maxDrawdown: 0 },
    benchmark: { returnPct: null }, vsBenchmarkPct: null, equityHistory: [], closed: [],
  };
  if (!indexed.length || calendar.length < rebalanceEvery) {
    return { ...empty, warning: `Not enough history — need more than ${warmup} weekly bars (12-month formation + 1-month skip).` };
  }

  let cash = startingCash;
  let positions = []; // { symbol, name, qty, entryPrice, lastPrice, cost, openedAt }
  const closed = [];
  const equityHistory = [];
  let rebalances = 0;

  const priceAt = (book, key) => {
    const i = book.index.get(key);
    return i == null ? null : book.bars[i].c;
  };
  const equity = () => cash + positions.reduce((a, p) => a + p.qty * p.lastPrice, 0);

  for (let step = 0; step < calendar.length; step++) {
    const key = dayKey(calendar[step].t);

    // Mark to market every week (so drawdown is honest, not just at rebalances).
    for (const p of positions) {
      const bk = indexed.find((b) => b.symbol === p.symbol);
      const px = bk && priceAt(bk, key);
      if (px) p.lastPrice = px;
    }

    if (step % rebalanceEvery === firstRebalance) {
      // Rank the cross-section using ONLY data available at this date.
      const ranked = [];
      for (const bk of indexed) {
        const i = bk.index.get(key);
        if (i == null || i < warmup || calendar[step].t < bk.joinedAt) continue;
        const momentum = formationReturn(bk.bars, i, lookback, skip);
        if (momentum != null) ranked.push({ bk, momentum, price: bk.bars[i].c });
      }
      if (ranked.length >= topN) {
        ranked.sort((a, b) => b.momentum - a.momentum);
        const target = ranked.slice(0, topN);
        const targetSyms = new Set(target.map((t) => t.bk.symbol));

        // Sell anything that fell out of the top decile.
        for (const p of [...positions]) {
          if (targetSyms.has(p.symbol)) continue;
          const proceeds = p.qty * p.lastPrice * (1 - fee);
          const pnl = proceeds - p.cost;
          cash += proceeds;
          positions = positions.filter((x) => x !== p);
          closed.push({
            symbol: p.symbol, name: p.name, entryPrice: p.entryPrice, exitPrice: p.lastPrice,
            openedAt: p.openedAt, closedAt: calendar[step].t, reason: "rank-drop",
            pnl, pnlPct: (pnl / p.cost) * 100,
          });
        }

        // TRUE equal weight: trim winners and top up laggards back to equity/topN
        // every month. Trimming IS the strategy (systematic sell-high) — letting
        // winners ride indefinitely is a different, unregistered strategy.
        const slice = equity() / topN / (1 + fee);

        // Trim overweight names first so the cash exists for the buys.
        for (const t of target) {
          const p = positions.find((x) => x.symbol === t.bk.symbol);
          if (!p) continue;
          p.lastPrice = t.price;
          const excess = p.qty - slice / t.price;
          if (excess <= 1e-9) continue;
          const proceeds = excess * t.price * (1 - fee);
          p.cost -= p.cost * (excess / p.qty);
          p.qty -= excess;
          cash += proceeds; // realized trim gain stays in equity, not the trade log
        }

        // Top up / open the rest.
        for (const t of target) {
          const held = positions.find((p) => p.symbol === t.bk.symbol);
          const addQty = slice / t.price - (held ? held.qty : 0);
          if (addQty <= 1e-9) continue;
          const buyQty = Math.min(addQty, cash / (t.price * (1 + fee)));
          if (buyQty <= 1e-9) continue;
          const cost = buyQty * t.price * (1 + fee);
          cash -= cost;
          if (held) { held.qty += buyQty; held.cost += cost; held.lastPrice = t.price; }
          else {
            positions.push({
              symbol: t.bk.symbol, name: t.bk.name || t.bk.symbol,
              qty: buyQty, entryPrice: t.price, lastPrice: t.price,
              cost, openedAt: calendar[step].t,
            });
          }
        }
        rebalances++;
      }
    }

    equityHistory.push({ t: calendar[step].t, equity: equity() });
  }

  const finalEquity = equity();
  // A missing benchmark is not a flat market, so then there is nothing to compare with.
  const compared = benchmarkBars.length > warmup + 1;
  const bEntry = benchmarkBars[warmup]?.c;
  const bExit = benchmarkBars[benchmarkBars.length - 1]?.c;
  const benchmark = compared
    ? { returnPct: (((bExit / bEntry) * (1 - fee) * (1 - fee)) - 1) * 100, entry: bEntry, exit: bExit }
    : { returnPct: null };

  const totalReturnPct = ((finalEquity - startingCash) / startingCash) * 100;
  return {
    rebalances,
    from: calendar[0]?.t ?? null,
    to: calendar[calendar.length - 1]?.t ?? null,
    universe: indexed.length,
    topN,
    startingCash,
    finalEquity,
    holdings: positions,
    metrics: { ...computeMetrics(closed, equityHistory, startingCash, finalEquity), totalReturnPct },
    benchmark,
    vsBenchmarkPct: compared ? totalReturnPct - benchmark.returnPct : null,
    warning: compared ? null : "SPY's price history is missing, so the result cannot be compared with the market.",
    equityHistory,
    closed: closed.slice(-60).reverse(),
  };
}

// ---------------------------------------------------------------------------
// LIVE book: H1 traded FORWARD, in simulation.
//
// This is the only honest test of H1. A backtest on today's index members already
// knows which companies did well: most of its gain over SPY is hindsight (see
// docs/results/momentum.json). Running forward removes that: these stocks are picked
// before anyone knows the outcome.
//
// Deliberately boring: rank in, equal-weight out, monthly, NO stops. Every knob
// we could turn here is a knob we could use to fool ourselves.
// Fake money. No brokerage. It cannot place a real order.
// ---------------------------------------------------------------------------

// Raise the version when a change alters which trades are made.
const RULES = {
  version: 2,
  note: "Since version 2, a rebalance waits until at least 1,000 stocks can be ranked. Shares priced in other currencies are left out, and so are stocks whose price history does not fit their quote.",
};

export class MomentumEngine {
  constructor({ file, startingCash = 100_000, topN = 15, rebalanceDays = 28, minRanked = 0 } = {}) {
    this.file = file;
    this.topN = topN;
    this.minRanked = minRanked;
    this.rebalanceDays = rebalanceDays;
    this.#use(loadBook(file) || this.#newBook(startingCash));
  }

  #newBook(startingCash) {
    return {
      version: 1, strategy: "12-1 momentum", createdAt: Date.now(),
      startingCash, cash: startingCash, topN: this.topN, rebalanceDays: this.rebalanceDays,
      positions: [], closed: [], trims: [], equityHistory: [], rules: [], lastRebalanceAt: null, rebalances: 0,
    };
  }

  #use(state) {
    this.state = state;
    trackDrawdown(state, this.equity());
    noteRules(state, RULES.version, this.equity());
  }

  equity() {
    return this.state.cash + this.state.positions.reduce((a, p) => a + p.qty * (p.lastPrice ?? p.entryPrice), 0);
  }

  get nextRebalanceAt() {
    const last = this.state.lastRebalanceAt;
    return last == null ? null : last + this.rebalanceDays * 864e5;
  }

  isDue(now = Date.now()) {
    const next = this.nextRebalanceAt;
    return next == null || now >= next;
  }

  // ranked: [{ symbol, name, price, momentum, lastClose }] strongest-first.
  // Returns true if it actually traded.
  rebalance(ranked = [], now = Date.now()) {
    const usable = ranked.filter((r) => r.price > 0 && r.momentum != null);
    if (usable.length < this.topN) return false; // too thin to fill the book honestly

    const s = this.state;
    // A failed download can leave only a slice of the market. The best of a slice is
    // not the best of the market, so wait for the rest instead of selling the book.
    if (usable.length < this.minRanked || usable.length < 0.8 * (s.lastRanked ?? 0)) return false;
    if (s.positions.some((p) => p.maySplit)) return false; // its value is not known yet
    const target = usable.slice(0, this.topN);
    const keep = new Map(target.map((t) => [t.symbol, t]));

    // 1. Sell whatever fell out of the top decile (frees cash first).
    for (const p of [...s.positions]) {
      if (keep.has(p.symbol)) continue;
      const px = p.lastPrice ?? p.entryPrice;
      this.#sell(p, px, p.qty, now, "rank-drop");
    }

    // 2. True equal weight: every held name is trimmed or topped up to equity/topN.
    //    Trimming winners IS the strategy (systematic sell-high), not churn.
    //    Slice is fee-inclusive so topN buys fit inside equity.
    const slice = this.equity() / this.topN / (1 + FEE);

    // 2a. Trim overweight names first so the cash exists for the buys.
    for (const p of [...s.positions]) {
      const t = keep.get(p.symbol);
      if (!t) continue;
      p.lastPrice = t.price;
      const excessQty = p.qty - slice / t.price;
      if (excessQty > 1e-9) this.#sell(p, t.price, excessQty, now, "trim");
    }

    // 2b. Top up / open the rest with whatever cash is available.
    for (const t of target) {
      const held = s.positions.find((p) => p.symbol === t.symbol);
      const haveQty = held ? held.qty : 0;
      const wantQty = slice / t.price;
      const addQty = wantQty - haveQty;
      if (addQty <= 1e-9) continue;
      const affordable = Math.min(addQty, s.cash / (t.price * (1 + FEE)));
      if (affordable <= 1e-9) continue;
      const cost = affordable * t.price * (1 + FEE);
      s.cash -= cost;
      if (held) {
        held.qty += affordable;
        held.cost += cost;
        held.lastPrice = t.price;
      } else {
        s.positions.push({
          symbol: t.symbol, name: t.name || t.symbol,
          qty: affordable, entryPrice: t.price, lastPrice: t.price,
          cost, openedAt: now, momentumAtEntry: t.momentum, seen: t.lastClose ?? undefined, rules: RULES.version,
        });
      }
    }

    s.lastRebalanceAt = now;
    s.lastRanked = usable.length;
    s.rebalances++;
    this.#record(now);
    return true;
  }

  // Mark to market from whatever this cycle has: a quote or a bare price for each
  // symbol. Unknown symbols keep their last known price rather than being zeroed.
  // `bars` holds [date, close] pairs by symbol for holdings that may have split.
  // Returns the splits it found.
  mark(quotes = {}, now = Date.now(), bars = new Map()) {
    const splits = [];
    const quoteOf = (symbol) => (typeof quotes[symbol] === "number" ? { price: quotes[symbol] } : quotes[symbol]);
    trackSpy(this.state, quoteOf("SPY")?.price, now);
    for (const p of this.state.positions) {
      const q = quoteOf(p.symbol);
      if (!(q?.price > 0)) continue;
      const ratio = settleSplit(p, q, bars.get(p.symbol));
      p.maySplit = ratio == null || undefined; // until a chart settles it, leave it alone
      if (ratio == null) continue;
      if (ratio !== 1) splits.push({ type: "split", symbol: p.symbol, ratio });
      p.lastPrice = q.price;
    }
    this.#record(now);
    return splits;
  }

  summary() {
    const s = this.state;
    const equity = this.equity();
    return {
      simulated: true,
      strategy: s.strategy,
      topN: this.topN,
      rebalanceDays: this.rebalanceDays,
      rebalances: s.rebalances,
      startingCash: s.startingCash,
      cash: s.cash,
      equity,
      createdAt: s.createdAt,
      lastRebalanceAt: s.lastRebalanceAt,
      nextRebalanceAt: this.nextRebalanceAt,
      positions: s.positions,
      closed: s.closed.slice(-60).reverse(),
      equityHistory: chartPoints(s.equityHistory),
      metrics: { ...computeMetrics(s.closed, s.equityHistory, s.startingCash, equity), maxDrawdown: s.maxDrawdown },
      benchmark: benchmarkOf(s),
      rules: rulesReport(s, RULES.note, s.closed, equity),
    };
  }

  reset() {
    backUpBook(this.file, this.state);
    this.#use(this.#newBook(this.state.startingCash || 100_000));
    saveBook(this.file, this.state);
  }

  // Sell `qty` of a position at `px`. Partial sells (trims) keep the position
  // open and shrink its cost basis proportionally; full sells close it and log
  // the realized trade.
  #sell(p, px, qty, now, reason) {
    const s = this.state;
    const q = Math.min(qty, p.qty);
    if (q <= 1e-9 || !(px > 0)) return;
    const proceeds = q * px * (1 - FEE);
    const costPart = p.cost * (q / p.qty);
    s.cash += proceeds;
    p.qty -= q;
    p.cost -= costPart;
    const pnl = proceeds - costPart;
    if (p.qty <= 1e-9) s.positions = s.positions.filter((x) => x !== p);
    const record = {
      symbol: p.symbol, name: p.name, qty: q,
      entryPrice: p.entryPrice, exitPrice: px,
      openedAt: p.openedAt, closedAt: now, reason, rules: p.rules,
      pnl, pnlPct: costPart > 0 ? (pnl / costPart) * 100 : 0,
    };
    // Trims are position maintenance, not trade decisions. Their P&L is real
    // (cash + reduced basis) but counting them as "trades" would distort win
    // rate and profit factor, so they live in their own log.
    if (reason === "trim") {
      s.trims = s.trims || [];
      s.trims.push(record);
      if (s.trims.length > 500) s.trims.splice(0, s.trims.length - 500);
    } else {
      s.closed.push(record);
    }
  }

  #record(now) {
    trackDrawdown(this.state, this.equity());
    recordEquity(this.state, this.equity(), now, { gap: 60 * 60_000, jump: 0.002 });
    saveBook(this.file, this.state);
  }
}
