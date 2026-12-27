// Forward paper-trading book for the memecoin radar.
//
// Why this exists: a screener that surfaces candidates and never grades itself
// is a tip sheet. PaperTrail's whole posture is that a signal has to earn trust
// by accumulating a visible record first (see PRODUCT.md — "show the work"),
// and that applies hardest here, where the base rate is brutal.
//
// Every alert opens a SIMULATED position. Nothing here touches real money, and
// the numbers are deliberately pessimistic:
//   - a slippage + fee haircut is charged on both sides, because a $30k-liquidity
//     memecoin does not fill at the quoted mid
//   - the peak price is tracked separately from the exit, so the summary can
//     distinguish "the signal was wrong" from "the signal was right and the exit
//     rule was wrong". Those need different fixes.
//   - when a five-minute candle leaves room for doubt, the trade gets the worse
//     of the two readings
//
// Runs can be hours apart, so a position is followed through the candles of its
// own pool from the moment it was opened. The price at the time of the run would
// miss stops, targets and peaks that came and went. lib/meme/mark.js fetches them.

export const RULES = {
  stopPct: Number(process.env.MEME_STOP_PCT || -40),
  targetPct: Number(process.env.MEME_TARGET_PCT || 150),
  maxHoldHours: Number(process.env.MEME_MAX_HOLD_H || 48),
  // 1% swap fee + 2% assumed slippage, charged entering AND exiting.
  costPctPerSide: Number(process.env.MEME_COST_PCT || 3),
};

/**
 * Which rules a trade was opened under. A change to what gets opened, or to how
 * it is closed, starts a new version. Results under different versions are never
 * added together, so bump this with every such change.
 */
export const RULES_VERSION = 2;
const RULES_NOTES = {
  1: "Prices were checked only when the watcher ran, so stops, targets and peaks that came and went between runs were missed.",
  2: "Exits are read from five-minute candles of the trade's own pool. A token on Base is rejected when its safety report lacks a check. A new pool's volume is compared over its real age.",
};
const versionOf = (trade) => trade.rules ?? 1;

/** Is this trade followed through its candles? The first rules used the price at each run. */
export const usesCandles = (trade) => versionOf(trade) >= 2;

/**
 * Trades whose recorded result cannot have happened. They stay in the file as
 * they were saved, and are shown apart from the results.
 */
const EXCLUDED = {
  "base:0xa342ddcd9348fcb57aaf4cc686989f8498183b07 1787497427276":
    "Recorded as sold at $0.0035, half an hour after it was bought at $0.0000493. Its own pool never traded above $0.0000508 while it was held, so that price was not real.",
};
const whyExcluded = (trade) => EXCLUDED[`${trade.key} ${trade.openedAt}`];

export const emptyBook = () => ({ version: 1, open: [], closed: [], startedAt: Date.now() });

const pct = (from, to) => (from > 0 ? ((to - from) / from) * 100 : 0);

/** Open a simulated position for an alerted candidate. */
export function openPosition(book, { token, scored, safety }, now = Date.now()) {
  const key = `${token.network}:${token.mint}`;
  if (book.open.some((p) => p.key === key)) return null; // already holding

  const price = Number(token.priceUsd) || 0;
  if (price <= 0) return null; // cannot simulate an entry without a price
  if (!token.poolAddress) return null; // nor follow it without a pool

  const pos = {
    key,
    rules: RULES_VERSION,
    mint: token.mint,
    network: token.network,
    symbol: token.symbol,
    poolAddress: token.poolAddress,
    url: token.url,
    openedAt: now,
    entryPrice: price,
    peakPrice: price,
    lastPrice: price,
    lastMarkedAt: now,
    score: scored.score,
    band: scored.band,
    safetyProvider: safety?.details?.provider || null,
  };
  book.open.push(pos);
  return pos;
}

function closePosition(book, pos, { reason, price: exitPrice, at, noticedAt = at, method }) {
  // Charge the haircut on both legs — entry fill worse than quoted, exit too.
  const c = RULES.costPctPerSide / 100;
  const grossPct = pct(pos.entryPrice, exitPrice);
  const netPct = ((1 + grossPct / 100) * (1 - c) * (1 - c) - 1) * 100;

  const { doubtedPrice, ...entry } = pos;
  book.closed.unshift({
    ...entry,
    closedAt: at,
    noticedAt,
    exitPrice,
    exitMethod: method,
    reason,
    holdHours: Number(((at - pos.openedAt) / 3.6e6).toFixed(2)),
    grossPct: Number(grossPct.toFixed(1)),
    netPct: Number(netPct.toFixed(1)),
    // Max favourable excursion: the best it ever offered. If MFE is strongly
    // positive on losers, the signal worked and the exit rule is what failed.
    mfePct: Number(pct(pos.entryPrice, pos.peakPrice).toFixed(1)),
    win: netPct > 0,
  });
  // Keep the newest 500 under each set of rules, so that new trades never push an
  // older record out.
  const kept = {};
  book.closed = book.closed.filter((t) => (kept[versionOf(t)] = (kept[versionOf(t)] || 0) + 1) <= 500);
  book.open = book.open.filter((p) => p.key !== pos.key);
  return { pos, reason };
}

const HOUR = 3.6e6;
/** How many times the last price a new one may be before something has to confirm it. */
const MAX_JUMP = 10;

/** What the candles of a position's own pool say happened to it: how it ended, or null. */
function readCandles(pos, candles, now) {
  const stop = pos.entryPrice * (1 + RULES.stopPct / 100);
  const target = pos.entryPrice * (1 + RULES.targetPct / 100);
  const limit = pos.openedAt + RULES.maxHoldHours * HOUR;
  let lastTrade = pos.openedAt, before = pos.entryPrice;

  for (const candle of candles) {
    if (candle.end <= pos.openedAt) continue;
    if (candle.start >= limit) break;
    // The high and low of the first candle can be from before the entry.
    const { open, high, low, close: last } = candle.start < pos.openedAt
      ? { open: candle.close, high: candle.close, low: candle.close, close: candle.close }
      : candle;
    const at = Math.min(candle.end, limit, now);

    // Nobody knows in which order a candle's high and low came, so the stop is
    // looked at first. A price that falls through the stop finds no buyers
    // there, so the fill is the worst of the stop, the open and the close.
    if (low <= stop) return { reason: "stop", price: Math.min(stop, open, last), at };
    // One trade at an absurd price is not a price anybody could sell at. After a
    // jump that big, only where the candle ended counts.
    const top = high > before * MAX_JUMP ? last : high;
    pos.peakPrice = Math.max(pos.peakPrice, top);
    if (top >= target) return { reason: "target", price: target, at };
    before = pos.lastPrice = last;
    lastTrade = at;
  }
  if (now < limit) return null;
  // A pool has no candle when nobody trades. After a day of that, its last price
  // is no longer one that anybody could have sold at.
  return { reason: limit - lastTrade > 24 * HOUR ? "unpriceable" : "time", price: pos.lastPrice, at: limit };
}

/**
 * Follow positions through the candles of their own pools, from the entry on, and
 * close each one at the time and price at which it hit a rule.
 * @param {Map<string, {start:number, end:number, open:number, high:number, low:number, close:number}[]>} candlesByKey
 *   "network:mint" → candles, oldest first
 */
export function followCandles(book, candlesByKey, now = Date.now()) {
  const events = [];
  for (const pos of book.open.filter((p) => candlesByKey.has(p.key))) {
    const exit = readCandles(pos, candlesByKey.get(pos.key), now);
    pos.lastMarkedAt = pos.followedAt = now;
    if (exit) events.push(closePosition(book, pos, { ...exit, noticedAt: now, method: "candles" }));
  }
  return events;
}

/**
 * Mark positions at the current price and close any that hit a rule. This was the
 * only method under the first rules, and trades opened then still end this way.
 * @param {Map<string, number>} pricesByKey  "network:mint" → current USD price
 */
export function markToMarket(book, pricesByKey, now = Date.now(), positions = book.open) {
  const events = [];

  for (const pos of [...positions]) {
    let price = pricesByKey.get(pos.key);
    const ageH = (now - pos.openedAt) / 3.6e6;

    // One odd quote must not close a trade at a price nobody paid, so after a big
    // jump the next run has to see it too.
    const jump = pos.lastPrice * MAX_JUMP;
    if (price > jump && !(pos.doubtedPrice > jump)) {
      pos.doubtedPrice = price;
      price = undefined;
    } else if (price) delete pos.doubtedPrice;

    if (Number.isFinite(price) && price > 0) {
      pos.lastPrice = price;
      pos.lastMarkedAt = now;
      if (price > pos.peakPrice) pos.peakPrice = price;

      const move = pct(pos.entryPrice, price);
      if (move <= RULES.stopPct) { events.push(closePosition(book, pos, { reason: "stop", price, at: now, method: "spot" })); continue; }
      if (move >= RULES.targetPct) { events.push(closePosition(book, pos, { reason: "target", price, at: now, method: "spot" })); continue; }
    }

    // Time-stop uses the last known price. A position we can no longer price is
    // usually one whose pool died — closing it at its last mark is the honest
    // outcome, not dropping it from the record.
    if (ageH >= RULES.maxHoldHours) {
      events.push(closePosition(book, pos, { reason: Number.isFinite(price) ? "time" : "unpriceable", price: pos.lastPrice, at: now, method: "spot" }));
    }
  }
  return events;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Number((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(1));
};

const mean = (xs) => (xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1)) : null);

/** The results of one set of trades. */
function results(closed) {
  const rets = closed.map((c) => c.netPct);
  const winRate = (trades) => (trades.length ? Number(((trades.filter((c) => c.win).length / trades.length) * 100).toFixed(0)) : null);

  const byBand = {};
  for (const band of ["high", "medium"]) {
    const sub = closed.filter((c) => c.band === band);
    byBand[band] = { n: sub.length, winRate: winRate(sub), median: median(sub.map((c) => c.netPct)) };
  }

  return {
    closedCount: closed.length,
    // Below ~20 closed trades none of this means anything, and the UI should
    // say so rather than render a win rate off three samples.
    significant: closed.length >= 20,
    winRate: winRate(closed),
    medianReturnPct: median(rets),
    meanReturnPct: mean(rets),
    bestPct: rets.length ? Math.max(...rets) : null,
    worstPct: rets.length ? Math.min(...rets) : null,
    // If this is high while medianReturn is negative, the entries were fine and
    // the exit rule is throwing the gains away.
    medianMfePct: median(closed.map((c) => c.mfePct)),
    exitReasons: closed.reduce((a, c) => ({ ...a, [c.reason]: (a[c.reason] || 0) + 1 }), {}),
    byBand,
  };
}

/** Honest scorecard. Reports "not enough data" rather than a flattering number. */
export function summary(book) {
  const open = book.open || [];
  const all = book.closed || [];
  const closed = all.filter((c) => !whyExcluded(c));

  const under = (version, trades) => trades.filter((t) => versionOf(t) === version);
  const versions = [...new Set([RULES_VERSION, ...open.map(versionOf), ...closed.map(versionOf)])].sort((a, b) => b - a);
  const byRules = versions.map((version) => {
    const starts = under(version, [...closed, ...open]).map((t) => t.openedAt);
    return { version, since: starts.length ? Math.min(...starts) : null, note: RULES_NOTES[version], ...results(under(version, closed)) };
  });
  // The headline is one set of rules and never a mix: the newest that has enough
  // trades to mean something, or failing that the newest that has any.
  const { version, since, note, ...headline } =
    byRules.find((r) => r.significant) || byRules.find((r) => r.closedCount) || byRules[0];

  return {
    simulated: true,
    rules: { ...RULES, version, since, note },
    startedAt: book.startedAt,
    openCount: open.length,
    ...headline,
    byRules,
    excluded: all.filter(whyExcluded).map((c) => ({
      symbol: c.symbol, network: c.network, openedAt: c.openedAt, closedAt: c.closedAt, netPct: c.netPct, why: whyExcluded(c),
      meanWithItPct: mean([c, ...under(versionOf(c), closed)].map((t) => t.netPct)),
    })),
    open: open.map((p) => ({
      symbol: p.symbol, network: p.network, band: p.band, score: p.score, url: p.url, rules: versionOf(p),
      entryPrice: p.entryPrice, lastPrice: p.lastPrice,
      unrealisedPct: Number(pct(p.entryPrice, p.lastPrice).toFixed(1)),
      ageHours: Number(((Date.now() - p.openedAt) / 3.6e6).toFixed(1)),
    })),
    recent: closed.slice(0, 20).map((c) => ({
      symbol: c.symbol, network: c.network, band: c.band, score: c.score, rules: versionOf(c),
      netPct: c.netPct, mfePct: c.mfePct, reason: c.reason, holdHours: c.holdHours, closedAt: c.closedAt,
    })),
  };
}
