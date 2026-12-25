import test from "node:test";
import assert from "node:assert/strict";
import { emptyBook, openPosition, followCandles, markToMarket, summary, RULES } from "../lib/meme/book.js";

const cand = (over = {}) => ({
  token: { network: "solana", mint: "MINT1", symbol: "AAA", poolAddress: "POOL1", priceUsd: 1, url: "u", ...over.token },
  scored: { score: 75, band: "high", ...over.scored },
  safety: { details: { provider: "rugcheck" } },
});

test("an alert opens one simulated position, and only one", () => {
  const b = emptyBook();
  assert.ok(openPosition(b, cand()));
  assert.equal(openPosition(b, cand()), null, "must not double-open the same token");
  assert.equal(b.open.length, 1);
  assert.equal(b.open[0].entryPrice, 1);
});

test("a position with no usable price is never opened", () => {
  const b = emptyBook();
  assert.equal(openPosition(b, cand({ token: { priceUsd: 0 } })), null);
  assert.equal(b.open.length, 0);
});

test("hitting the target closes the position as a win", () => {
  const b = emptyBook();
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 1 + RULES.targetPct / 100 + 0.01]]));
  assert.equal(b.open.length, 0);
  assert.equal(b.closed.length, 1);
  assert.equal(b.closed[0].reason, "target");
  assert.equal(b.closed[0].win, true);
});

test("hitting the stop closes the position as a loss", () => {
  const b = emptyBook();
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 0.5]])); // -50%, past the -40% stop
  assert.equal(b.closed[0].reason, "stop");
  assert.equal(b.closed[0].win, false);
  assert.ok(b.closed[0].netPct < -40, "costs make the net loss worse than the gross");
});

test("costs are charged on both sides, so a flat trade loses money", () => {
  const b = emptyBook();
  openPosition(b, cand());
  const now = Date.now() + (RULES.maxHoldHours + 1) * 3.6e6;
  markToMarket(b, new Map([["solana:MINT1", 1]]), now); // exits flat on time
  const c = b.closed[0];
  assert.equal(c.grossPct, 0);
  assert.ok(c.netPct < 0, `flat gross must net negative, got ${c.netPct}`);
  assert.ok(Math.abs(c.netPct + 2 * RULES.costPctPerSide) < 1.5, "≈ two sides of cost");
});

test("the time stop fires and records the hold duration", () => {
  const b = emptyBook();
  openPosition(b, cand());
  const later = Date.now() + (RULES.maxHoldHours + 2) * 3.6e6;
  markToMarket(b, new Map([["solana:MINT1", 1.2]]), later);
  assert.equal(b.closed[0].reason, "time");
  assert.ok(b.closed[0].holdHours >= RULES.maxHoldHours);
});

test("a position that can no longer be priced is closed, not silently dropped", () => {
  const b = emptyBook();
  openPosition(b, cand());
  const later = Date.now() + (RULES.maxHoldHours + 1) * 3.6e6;
  markToMarket(b, new Map(), later); // pool gone — no quote at all
  assert.equal(b.open.length, 0);
  assert.equal(b.closed[0].reason, "unpriceable");
});

test("peak price is tracked so a good signal with a bad exit is distinguishable", () => {
  const b = emptyBook();
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 2.2]])); // +120%, under the target
  markToMarket(b, new Map([["solana:MINT1", 0.5]])); // round-trips into the stop
  const c = b.closed[0];
  assert.equal(c.reason, "stop");
  assert.ok(c.mfePct >= 100, `MFE should record the +120% it offered, got ${c.mfePct}`);
  assert.ok(c.netPct < 0, "but the realised result is still a loss");
});

test("summary refuses to claim significance on a thin sample", () => {
  const b = emptyBook();
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 0.5]]));
  const s = summary(b);
  assert.equal(s.closedCount, 1);
  assert.equal(s.significant, false, "one trade is not a track record");
  assert.equal(s.simulated, true);
});

test("summary reports win rate, medians and exit-reason mix", () => {
  const b = emptyBook();
  for (let i = 0; i < 4; i++) {
    openPosition(b, cand({ token: { mint: `M${i}` }, scored: { band: i < 2 ? "high" : "medium", score: 60 } }));
  }
  // Two winners, two losers.
  markToMarket(b, new Map([["solana:M0", 3], ["solana:M1", 0.4], ["solana:M2", 3], ["solana:M3", 0.4]]));
  const s = summary(b);
  assert.equal(s.closedCount, 4);
  assert.equal(s.winRate, 50);
  assert.equal(s.exitReasons.target, 2);
  assert.equal(s.exitReasons.stop, 2);
  assert.equal(s.byBand.high.n, 2);
  assert.equal(s.byBand.medium.n, 2);
});

test("open positions report unrealised P&L without closing", () => {
  const b = emptyBook();
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 1.5]])); // +50%, between stop and target
  const s = summary(b);
  assert.equal(s.openCount, 1);
  assert.equal(s.closedCount, 0);
  assert.equal(s.open[0].unrealisedPct, 50);
});

test("a position with no pool to price it from is never opened", () => {
  assert.equal(openPosition(emptyBook(), cand({ token: { poolAddress: null } })), null);
});

test("a price more than ten times the last one is not believed until the next run repeats it", () => {
  const b = emptyBook();
  openPosition(b, cand());
  const quote = (price) => markToMarket(b, new Map([["solana:MINT1", price]]));

  quote(71);
  assert.equal(b.open.length, 1, "one odd quote closes nothing");
  assert.equal(b.open[0].peakPrice, 1);
  quote(1.02);
  quote(71);
  assert.equal(b.open.length, 1, "and it starts again after a normal one");
  quote(72);
  assert.equal(b.closed[0].reason, "target");
});

// --- Exits read from candles --------------------------------------------------

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const opened = Date.UTC(2026, 11, 1, 10, 2);
/** Five-minute candles from the one the trade opened in, each given as [open, high, low, close]. */
const candles = (...rows) => new Map([["solana:MINT1", rows.map(([open, high, low, close], i) => {
  const start = opened - 2 * MINUTE + i * 5 * MINUTE;
  return { start, end: start + 5 * MINUTE, open, high, low, close };
})]]);
const follow = (rows, hoursLater = 10) => {
  const b = emptyBook();
  openPosition(b, cand(), opened);
  followCandles(b, candles(...rows), opened + hoursLater * HOUR);
  return b;
};

test("a rise to the target between two runs is not hidden by the fall after it", () => {
  const { closed: [c] } = follow([[1, 1, 1, 1], [1, 2.7, 1, 2.6], [2.6, 2.6, 0.4, 0.4]]);
  assert.equal(c.reason, "target");
  assert.ok(c.mfePct >= 150);
  assert.equal(c.grossPct, 150, "sold at the target, not at a better price");
  assert.equal(c.closedAt, opened + 8 * MINUTE, "when it happened, not when the run saw it");
  assert.equal(c.noticedAt, opened + 10 * HOUR);
  assert.equal(c.exitMethod, "candles");
});

test("a candle that reaches both the stop and the target counts as a stop", () => {
  const { closed: [c] } = follow([[1, 1, 1, 1], [1, 3, 0.5, 0.9]]);
  assert.equal(c.reason, "stop");
  assert.equal(c.grossPct, -40);
  assert.equal(c.mfePct, 0);
});

test("a stop is filled no better than where the candle opened or closed", () => {
  assert.equal(follow([[1, 1, 1, 1], [0.3, 0.7, 0.2, 0.65]]).closed[0].grossPct, -70, "opened below the stop");
  assert.equal(follow([[1, 1, 1, 1], [1, 1, 0.02, 0.05]]).closed[0].grossPct, -95, "fell straight through it");
});

test("one trade at an absurd price inside a candle is neither a win nor a peak", () => {
  const { open: [p] } = follow([[1, 1, 1, 1], [1, 71, 1, 1.02]]);
  assert.equal(p?.peakPrice, 1.02);
  assert.equal(follow([[1, 1, 1, 1], [1, 14, 1, 12]]).closed[0].reason, "target", "a jump that holds is real");
});

test("the candle a trade opened in counts only by its close", () => {
  assert.equal(follow([[0.5, 3, 0.5, 1], [1, 1.1, 1, 1.1]]).open.length, 1, "its high and low may be from before the entry");
  assert.equal(follow([[1, 1, 0.1, 0.1]]).closed[0].reason, "stop");
});

test("the time limit closes at the price at the limit, however late the run", () => {
  const rows = Array.from({ length: 700 }, (_, i) => (i < 577 ? [1.2, 1.2, 1.2, 1.2] : [0.1, 0.1, 0.1, 0.1]));
  const { closed: [c] } = follow(rows, 80);
  assert.equal(c.reason, "time");
  assert.equal(c.grossPct, 20);
  assert.equal(c.holdHours, RULES.maxHoldHours);
});

test("a time exit in a pool nobody has traded in for a day is called unpriceable", () => {
  const { closed: [c] } = follow([[1, 1, 1, 1], [1, 1.2, 1, 1.2]], 50);
  assert.equal(c.reason, "unpriceable");
  assert.equal(c.grossPct, 20);
});

test("a position that no rule has closed stays open, marked at the last close", () => {
  const { open: [p] } = follow([[1, 1, 1, 1], [1, 1.8, 1, 1.5]]);
  assert.equal(p.lastPrice, 1.5);
  assert.equal(p.peakPrice, 1.8);
});

// --- One set of rules at a time -------------------------------------------------

/** A finished trade as an older or newer version of the book saved it. */
const done = (netPct, over = {}) => ({ key: "solana:X", symbol: "X", network: "solana", band: "high", openedAt: 1000, closedAt: 2000, netPct, mfePct: 0, win: netPct > 0, reason: "stop", ...over });

test("results under different rules are never added together", () => {
  const b = emptyBook();
  b.closed = [...Array(5).fill(done(100, { rules: 2, openedAt: 5000 })), ...Array(30).fill(done(-50))];
  const s = summary(b);
  assert.deepEqual(s.byRules.map((r) => [r.version, r.closedCount, r.winRate]), [[2, 5, 100], [1, 30, 0]]);
  assert.deepEqual([s.rules.version, s.closedCount, s.medianReturnPct], [1, 30, -50], "five trades are not a record yet");

  b.closed.unshift(...Array(15).fill(done(100, { rules: 2, openedAt: 5000 })));
  const later = summary(b);
  assert.deepEqual([later.rules.version, later.rules.since, later.closedCount], [2, 5000, 20]);
});

test("a new trade says which rules it was opened under", () => {
  const b = emptyBook();
  openPosition(b, cand());
  assert.equal(b.open[0].rules, 2);
  assert.equal(summary(b).byRules[0].version, 2);
});

test("the trade with an impossible price is shown apart, with the reason, and stays in the file", () => {
  const b = emptyBook();
  const impossible = done(6581.4, { key: "base:0xa342ddcd9348fcb57aaf4cc686989f8498183b07", symbol: "BASE", network: "base", openedAt: 1787497427276, reason: "target" });
  b.closed = [impossible, done(-50)];
  const s = summary(b);
  assert.equal(s.closedCount, 1);
  assert.equal(s.bestPct, -50);
  assert.deepEqual(s.excluded.map((e) => [e.symbol, e.netPct]), [["BASE", 6581.4]]);
  assert.match(s.excluded[0].why, /pool/);
  assert.equal(s.excluded[0].meanWithItPct, 3265.7);
  assert.equal(b.closed.length, 2);
});

test("a long run of new trades does not push older rules out of the file", () => {
  const b = emptyBook();
  b.closed = [...Array(500).fill(done(1, { rules: 2 })), ...Array(3).fill(done(-50))];
  openPosition(b, cand());
  markToMarket(b, new Map([["solana:MINT1", 0.5]]));
  assert.equal(b.closed.filter((c) => c.rules === 2).length, 500);
  assert.equal(b.closed.filter((c) => !c.rules).length, 3);
});
