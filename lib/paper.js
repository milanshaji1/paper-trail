// Paper-trading autopilot — 100% SIMULATED. Fake money, no brokerage, no real
// orders, ever. It follows the dashboard's own conviction/entry signals so the
// system builds an honest track record (win rate, P&L, drawdown) you can judge
// before risking anything real.
//
// Pure decision functions are exported for tests; PaperEngine owns state and
// JSON-file persistence and is driven by the server's refresh cycles.

import { backUpBook, benchmarkOf, chartPoints, loadBook, noteRules, recordEquity, rulesReport, saveBook, trackDrawdown, trackSpy } from "./book.js";
import { plain } from "./plain.js";
import { settleSplit } from "./splits.js";

export const FEE_RATE = 0.001; // 0.1% per side — keeps results understated

// Low risk holds no coins: a coin can score 4 out of 5 at most, and low risk needs 5.
export const RISK_PROFILES = {
  low: { minRating: 5, kinds: ["buyzone"], pct: 0.05, maxPositions: 8, maxCrypto: 0, skipEarningsDays: 7 },
  medium: { minRating: 4, kinds: ["buyzone"], pct: 0.08, maxPositions: 10, maxCrypto: 3, skipEarningsDays: 3 },
  high: { minRating: 4, kinds: ["buyzone", "breakout"], pct: 0.12, maxPositions: 12, maxCrypto: 4, skipEarningsDays: 0 },
};

export const isRisk = (risk) => typeof risk === "string" && Object.hasOwn(RISK_PROFILES, risk);

const MIN_NOTIONAL = 500; // don't open dust positions

// Raise the version when a change alters which trades are made.
const RULES = {
  version: 2,
  note: "Since version 2: any scanned stock can be bought, not only those on the day's lists; expected growth counts in the rating; shares trade only while New York is open; high risk also buys a rise above the 52-week high; and a name that was sold is not bought back for 20 hours.",
};

// The live book is checked every minute, and a price can wobble across its stop all
// day. 20 hours stops that, and is short enough not to change a daily backtest.
const COOLDOWN = 20 * 36e5;

// Some coins share a ticker with a stock (SUI, LTC and CC do today), so a holding
// and its price are matched on ticker and kind together.
const keyOf = (x) => (x.isCrypto ? "c:" : "s:") + x.symbol;

// A held coin is matched by its CoinGecko id. Older books did not save the id, so
// for those the ticker and name must both agree.
export const isSameCoin = (pos, coin) =>
  pos.coinId ? coin.id === pos.coinId : coin.symbol === pos.symbol && (coin.name || coin.symbol) === pos.name;

// Does this quote qualify for a new position under the given risk profile?
// `crossed` is the 52-week high the price has just passed, if it has.
// Returns { kind, reason } or null.
export function decideEntry(q, profile, crossed = null) {
  const rating = q?.conviction?.rating;
  const entry = q?.entry;
  if (!rating || !entry || q.price == null) return null;
  if (rating < profile.minRating) return null;

  // Earnings gate (low/medium skip imminent reports; high takes them, tagged).
  const days = q.earnings?.daysAway;
  const earningsSoon = days != null && days >= 0 && days <= 14;
  if (profile.skipEarningsDays > 0 && days != null && days >= 0 && days <= profile.skipEarningsDays) return null;
  if (profile.skipEarningsDays > 0 && q.earningsUnknown) return null; // the lookup failed or has not run

  let kind = null;
  if (crossed != null && profile.kinds.includes("breakout")) kind = "breakout";
  else if (entry.verdict === "BUY_NOW") kind = "buyzone";
  if (!kind) return null;

  const reason =
    (kind === "breakout"
      ? `Crossed breakout trigger $${crossed} at ${rating}/5 conviction`
      : `${rating}/5 conviction in buy zone (${entry.reason || entry.headline || "constructive setup"})`) +
    (earningsSoon && profile.skipEarningsDays === 0 ? ` — earnings in ${days}d (high-risk: taken anyway)` : "");
  return { kind, reason };
}

// Initial protective stop for a new position.
export function initialStop(q) {
  if (q.isCrypto) return q.price * 0.85; // fixed -15%
  return q.entry?.levels?.invalidation ?? q.sma50 ?? q.price * 0.92; // fallback -8%
}

// Trail stops upward only. Equities follow the rising 50-day average; crypto
// ratchets to breakeven once up 10%.
//
// `mode` exists so the backtester can test the stop as a hypothesis rather than
// an assumption: "trail" (default, hug the 50-day), "buffer" (trail 5% below it,
// leaving room for normal wobble), "fixed" (never trail; original stop stands).
// Crypto ignores mode — it has its own rule.
export const STOP_BUFFER = 0.95;
export function updateStop(pos, q, mode = "trail") {
  if (pos.isCrypto) {
    if (q.price >= pos.entryPrice * 1.10) pos.stop = Math.max(pos.stop, pos.entryPrice);
  } else if (mode !== "fixed" && q.sma50 != null) {
    const target = mode === "buffer" ? q.sma50 * STOP_BUFFER : q.sma50;
    pos.stop = Math.max(pos.stop, target);
  }
  return pos.stop;
}

// Should an open position be closed? Returns { reason } or null.
export function decideExit(pos, q) {
  // Manual holds are pinned by the owner and never auto-closed. They are still
  // marked to market so equity stays correct — they simply sit outside the
  // engine's judgement. Their P&L is therefore NOT evidence about the signals,
  // which is why summary() reports them separately.
  if (pos.manual) return null;
  if (q.price != null && q.price <= pos.stop) return { reason: "stop" };
  if (q.entry?.verdict === "AVOID") return { reason: "avoid-flip" };
  const rating = q.conviction?.rating;
  if (rating != null && rating <= 2) return { reason: "conviction-collapse" };
  return null;
}

// Change in equity since the start of the current (local) day. Baseline is
// yesterday's last snapshot when one exists, else today's first snapshot.
export function dayChange(history, currentEquity, now = Date.now()) {
  if (!history?.length) return null;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const sod = d.getTime();
  let base = null;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].t < sod) { base = history[i]; break; }
  }
  if (!base) base = history.find((p) => p.t >= sod && p.t < now) || null;
  if (!base || !base.equity) return null;
  const abs = currentEquity - base.equity;
  return { abs, pct: (abs / base.equity) * 100 };
}

// Portfolio metrics from the closed-trade log and equity history.
export function computeMetrics(closed, equityHistory, startingCash, currentEquity) {
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  let peak = -Infinity, maxDrawdown = 0;
  for (const p of equityHistory) {
    peak = Math.max(peak, p.equity);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - p.equity) / peak);
  }
  return {
    totalReturnPct: startingCash ? ((currentEquity - startingCash) / startingCash) * 100 : 0,
    trades: closed.length,
    winRate: closed.length ? wins.length / closed.length : null,
    avgWinPct: wins.length ? wins.reduce((a, t) => a + t.pnlPct, 0) / wins.length : null,
    avgLossPct: losses.length ? losses.reduce((a, t) => a + t.pnlPct, 0) / losses.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : wins.length ? null : null,
    maxDrawdown,
  };
}

function totalsOf(pins) {
  if (!pins.length) return null;
  const cost = pins.reduce((a, p) => a + p.cost, 0);
  const value = pins.reduce((a, p) => a + p.qty * p.lastPrice, 0);
  return { count: pins.length, cost, value, pnl: value - cost, pnlPct: (value / cost - 1) * 100 };
}

const newBook = (startingCash, risk) => ({
  version: 1, createdAt: Date.now(), startingCash, cash: startingCash, risk,
  positions: [], closed: [], equityHistory: [], rules: [], lastEvalAt: null,
});

export class PaperEngine {
  constructor({ file, startingCash = 100_000, risk = "high", stopMode = "trail" } = {}) {
    this.file = file;
    this.stopMode = stopMode;
    this.#use(loadBook(file) || newBook(startingCash, risk));
  }

  #use(state) {
    this.state = state;
    trackDrawdown(state, this.ownEquity());
    noteRules(state, RULES.version, this.ownEquity());
  }

  get profile() {
    return RISK_PROFILES[this.state.risk] || RISK_PROFILES.high;
  }

  // Whether the autopilot has made a trade of its own yet.
  get hasTraded() {
    return [...this.state.positions, ...this.state.closed].some((x) => !x.manual);
  }

  equity() {
    return this.state.cash + this.state.positions.reduce((a, p) => a + p.qty * (p.lastPrice ?? p.entryPrice), 0);
  }

  // The book without the gains and losses of pinned holdings, open or closed. This is
  // the autopilot's own result, and what the size of its trades is based on.
  ownEquity() {
    const { positions, closed } = this.state;
    const open = positions.filter((p) => p.manual).reduce((a, p) => a + p.qty * p.lastPrice - p.cost, 0);
    return this.equity() - open - closed.filter((t) => t.manual).reduce((a, t) => a + t.pnl, 0);
  }

  // One decision pass over the latest data. Returns the actions taken.
  // `bars` holds [date, close] pairs by symbol for holdings that may have split.
  // `usOpen` is false while New York is shut. `mayOpen` is false while nothing new should
  // be bought.
  evaluate({ stocks = [], crypto = [], fx = {}, bars = new Map(), usOpen = true, mayOpen = true, now = Date.now() } = {}) {
    const s = this.state;
    const profile = this.profile;
    const actions = [];
    // At night, or before its first trade of the day, a share's price is an old close.
    // It is good enough to value a holding, but nobody could trade at it.
    const canTrade = (q) => q.isCrypto || (usOpen && q.tradedToday !== false);
    const coins = crypto.map((c) => ({ ...c, isCrypto: true }));
    const quotes = new Map();
    // Coins are listed largest first. If two share a ticker, the larger is traded.
    for (const q of [...stocks, ...coins]) if (!quotes.has(keyOf(q))) quotes.set(keyOf(q), q);
    const quoteFor = (pos) => {
      if (!pos.isCrypto) return quotes.get(keyOf(pos));
      const coin = coins.find((c) => isSameCoin(pos, c));
      if (coin?.id) pos.coinId = coin.id;
      return coin;
    };

    // --- manage open positions: mark, trail, exit ---
    for (const pos of [...s.positions]) {
      const q = quoteFor(pos);
      if (!q || q.price == null) continue; // no fresh price this cycle — hold
      const ratio = settleSplit(pos, q, bars.get(pos.symbol));
      if (ratio == null) continue; // may have split — leave it alone until a chart settles it
      if (ratio !== 1) actions.push({ type: "split", symbol: pos.symbol, ratio });
      // Foreign listings are converted every cycle. Falling back to the entry
      // rate when FX is briefly unavailable keeps the position marked at a
      // stale-but-correct-unit value rather than a 1.4x-wrong one.
      const rate = pos.currency && pos.currency !== "USD" ? (fx[pos.currency] ?? pos.fxRate ?? 1) : 1;
      if (rate !== 1) pos.fxRate = rate;
      pos.localPrice = q.price;
      pos.lastPrice = q.price * rate;
      if (pos.manual || !canTrade(q)) continue; // pinned holdings are never trailed or exited
      updateStop(pos, q, this.stopMode);
      const exit = decideExit(pos, q);
      if (exit) {
        const { pnl } = this.#close(pos, exit.reason, now);
        actions.push({ type: "close", symbol: pos.symbol, price: q.price, reason: exit.reason, pnl });
      }
    }

    // --- new entries, best conviction first ---
    const held = new Set(s.positions.map(keyOf));
    const justSold = new Set(s.closed.filter((t) => now - t.closedAt < COOLDOWN).map(keyOf));
    const candidates = [];
    for (const [key, q] of quotes) {
      if (!mayOpen || !canTrade(q)) continue;
      const crossed = profile.kinds.includes("breakout") ? this.#crossed(key, q) : null;
      if (held.has(key) || justSold.has(key)) continue;
      // Auto-entry stays USD-only: decideEntry, stops and MIN_NOTIONAL all
      // compare raw prices, and a foreign quote would be silently mis-scaled.
      if (q.currency && q.currency !== "USD") continue;
      const d = decideEntry(q, profile, crossed);
      if (d) candidates.push({ q, d });
    }
    candidates.sort(
      (a, b) =>
        (b.q.conviction?.rating || 0) - (a.q.conviction?.rating || 0) ||
        (b.q.conviction?.score || 0) - (a.q.conviction?.score || 0)
    );
    for (const { q, d } of candidates) {
      if (s.positions.filter((p) => !p.manual).length >= profile.maxPositions) break;
      if (q.isCrypto && s.positions.filter((p) => p.isCrypto).length >= profile.maxCrypto) continue;
      const notional = this.ownEquity() * profile.pct;
      const cost = notional * (1 + FEE_RATE);
      if (notional < MIN_NOTIONAL || cost > s.cash) continue;
      const pos = {
        symbol: q.symbol, name: q.name || q.symbol, isCrypto: !!q.isCrypto, coinId: q.isCrypto ? q.id : undefined,
        qty: notional / q.price, entryPrice: q.price, lastPrice: q.price,
        cost, stop: initialStop(q), openedAt: now, kind: d.kind, reason: d.reason,
        ratingAtEntry: q.conviction?.rating ?? null, seen: q.lastClose ?? undefined, rules: RULES.version,
      };
      s.cash -= cost;
      s.positions.push(pos);
      actions.push({ type: "open", symbol: q.symbol, price: q.price, kind: d.kind, reason: d.reason });
    }

    trackSpy(s, quotes.get("s:SPY")?.price, now);

    // --- worst fall, equity history (throttled) + persist ---
    trackDrawdown(s, this.ownEquity());
    recordEquity(s, this.equity(), now, { gap: 5 * 60_000, jump: 0.001 });
    s.lastEvalAt = now;
    saveBook(this.file, s);
    return actions;
  }

  // The entry plan names the 52-week high as the breakout level only while the price is
  // well below it. So the level is remembered here until the price gets there, and
  // returned on that day. Then, or when the plan turns to AVOID, it is forgotten.
  #crossed(key, q) {
    const levels = (this.state.armed ??= {});
    const { verdict } = q.entry ?? {};
    if (verdict === "WAIT_BREAKOUT") {
      levels[key] = q.entry.levels?.breakoutTrigger;
      return null;
    }
    const level = levels[key];
    const reached = q.price >= level;
    if (reached || verdict === "AVOID") delete levels[key];
    // Already above it at the last close: the app was off on the day, or a reverse split
    // has lifted the price scale. Neither is a breakout now.
    return reached && verdict !== "AVOID" && !(q.prevClose >= level) ? level : null;
  }

  // Sells the whole holding at its last price and adds it to the trade log.
  #close(pos, reason, now) {
    const s = this.state;
    const proceeds = pos.qty * pos.lastPrice * (1 - FEE_RATE);
    const pnl = proceeds - pos.cost;
    const trade = {
      symbol: pos.symbol, name: pos.name, isCrypto: !!pos.isCrypto,
      qty: pos.qty, entryPrice: pos.entryPrice, exitPrice: pos.lastPrice,
      openedAt: pos.openedAt, closedAt: now,
      reason, entryReason: pos.reason, kind: pos.kind, manual: pos.manual, rules: pos.rules,
      pnl, pnlPct: (pnl / pos.cost) * 100,
    };
    s.cash += proceeds;
    s.positions = s.positions.filter((p) => p !== pos);
    s.closed.push(trade);
    return trade;
  }

  /**
   * Open a pinned position by hand. Bypasses decideEntry, MIN_NOTIONAL and the
   * risk profile entirely — this is the owner overriding the engine, not the
   * engine deciding. Pinned positions are never auto-closed.
   *
   * Fractional quantities are used, so a $250 order works on a $700 share.
   * @returns {{ok:boolean, reason?:string, position?:object}}
   */
  openManual({ symbol, name, price, notional, note = null, currency = "USD", fxRate = 1, lastClose }, now = Date.now()) {
    if (!symbol || !(price > 0)) return { ok: false, reason: "need a symbol and a positive price" };
    if (!(notional > 0)) return { ok: false, reason: "need a positive amount" };
    if (this.state.positions.some((p) => p.manual && p.symbol === symbol)) {
      return { ok: false, reason: `${symbol} is already pinned` };
    }
    if (currency !== "USD" && !(fxRate > 0)) {
      return { ok: false, reason: `no FX rate for ${currency}; refusing to book a foreign price as USD` };
    }

    // The book is denominated in USD. A foreign listing's quote is converted
    // here and again on every mark, so its value is never a bare local number.
    const priceUsd = price * fxRate;

    const cost = notional * (1 + FEE_RATE);
    if (cost > this.state.cash) {
      return { ok: false, reason: `insufficient cash: need $${cost.toFixed(2)}, have $${this.state.cash.toFixed(2)}` };
    }

    const pos = {
      symbol, name: name || symbol, isCrypto: false,
      currency, fxRate,
      qty: notional / priceUsd, entryPrice: priceUsd, lastPrice: priceUsd,
      localPrice: price,
      cost, openedAt: now,
      // No stop: a pinned hold is not stop-managed, and carrying a number the
      // engine never acts on would imply protection that does not exist.
      stop: null, manual: true, kind: "manual", reason: plain(note).slice(0, 200) || "manual hold",
      ratingAtEntry: null, seen: lastClose ?? undefined,
    };
    this.state.cash -= cost;
    this.state.positions.push(pos);
    saveBook(this.file, this.state);
    return { ok: true, position: pos };
  }

  // Closes a pinned holding at the last price the book saw.
  closeManual(symbol, now = Date.now()) {
    const pos = this.state.positions.find((p) => p.manual && p.symbol === symbol);
    if (!pos) return { ok: false, reason: `${symbol} is not pinned` };
    const trade = this.#close(pos, "closed by hand", now);
    saveBook(this.file, this.state);
    return { ok: true, trade };
  }

  summary() {
    const s = this.state;
    const equity = this.equity();
    const own = this.ownEquity();
    const ownTrades = s.closed.filter((t) => !t.manual);
    const pins = s.positions.filter((p) => p.manual);
    return {
      simulated: true,
      risk: s.risk,
      startingCash: s.startingCash,
      cash: s.cash,
      equity,
      createdAt: s.createdAt,
      lastEvalAt: s.lastEvalAt,
      positions: s.positions,
      // Split out so the engine's hit rate is never confused with positions the
      // owner pinned. metrics below cover the autopilot's own trades and equity.
      // The equity above and its history are the whole book, pins included.
      autoPositions: s.positions.filter((p) => !p.manual),
      manualPositions: pins,
      pinned: totalsOf(pins),
      closed: s.closed.slice(-100).reverse(),
      equityHistory: chartPoints(s.equityHistory),
      metrics: { ...computeMetrics(ownTrades, s.equityHistory, s.startingCash, own), maxDrawdown: s.maxDrawdown },
      benchmark: benchmarkOf(s),
      rules: rulesReport(s, RULES.note, ownTrades, own),
      dayChange: dayChange(s.equityHistory, equity),
    };
  }

  reset(risk) {
    backUpBook(this.file, this.state);
    this.#use(newBook(this.state.startingCash || 100_000, isRisk(risk) ? risk : this.state.risk));
    saveBook(this.file, this.state);
  }
}
