import { test } from "node:test";
import assert from "node:assert/strict";
import { autopilotStudyNote, benchmarkTile, bookNotes, earningsNote, holdingPnlPct, momentumStudyNote, pinnedBlock, radarNotes } from "../public/books.js";

// The words a reader sees: inline tags vanish, other tags separate words.
const text = (html) => html.replace(/<\/?span[^>]*>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const START = Date.UTC(2026, 9, 24), LATER = Date.UTC(2026, 11, 21);

test("SPY's return is shown with the date it is measured from", () => {
  assert.equal(text(benchmarkTile({ symbol: "SPY", returnPct: 2.17, since: START })), "SPY since 2026-10-24 +2.17%");
  for (const missing of [undefined, null]) assert.equal(text(benchmarkTile(missing)), "SPY buy & hold —");
});

test("a book that is older than its SPY record says the two returns cover different periods", () => {
  const benchmark = { symbol: "SPY", returnPct: 2.17, since: LATER };
  assert.match(text(bookNotes({ benchmark, createdAt: START })), /SPY is only recorded from 2026-12-21, and this book started on 2026-10-24/);
  assert.equal(bookNotes({ benchmark: { ...benchmark, since: START + 36e5 }, createdAt: START }), "");
});

test("a change of rules is dated, and says that earlier trades followed the old ones", () => {
  const rules = { version: 2, since: LATER, note: "A stock that was just sold is not bought again for 20 hours." };
  assert.equal(text(bookNotes({ rules, createdAt: START })),
    "The rules of this book changed on 2026-12-21 (version 2). A stock that was just sold is not bought again for 20 hours. Trades before that date followed the old rules.");
  assert.equal(bookNotes({ rules: null, createdAt: START }), "");
});

test("a new book, which notes its first rules a moment after it starts, has not changed them", () => {
  const rules = { version: 2, since: LATER + 3, note: "Shares trade only while New York is open." };
  assert.equal(text(bookNotes({ rules, createdAt: LATER })), "Rules version 2. Shares trade only while New York is open.");
});

test("results under different rules are shown apart", () => {
  const history = [
    { version: 1, since: START, trades: 11, winRate: 0.4545, returnPct: -1.81 },
    { version: 2, since: LATER, trades: 1, winRate: 1, returnPct: 0.9 },
    { version: 3, since: LATER + 1, trades: 0, winRate: null, returnPct: 0 },
  ];
  const results = (history) => text(bookNotes({ rules: { version: 3, since: LATER, note: "", history }, createdAt: START }));
  assert.match(results(history), /Version 1: -1\.81% return, 11 closed trades, 45% won\. Version 2: \+0\.90% return, 1 closed trade, 100% won\. Version 3: \+0\.00% return, 0 closed trades\.$/);
  assert.doesNotMatch(results(history.slice(0, 1)), /return/, "one version has nothing to be kept apart from");
});

test("the autopilot's published backtest says what was tested, the result, and that it outranks the quick check", () => {
  const study = { risk: "high", from: "2025-10-15", to: "2026-12-24", stocks: 1486, groups: 200, beatSpy: 40, medianPct: -0.79, spyPct: 11.06 };
  assert.equal(text(autopilotStudyNote(study)),
    "Full test at high risk, 2025-10-15 to 2026-12-24: 1,486 stocks dealt at random into 200 groups. The middle group returned -0.79% and SPY returned +11.06%. 40 of the 200 groups beat SPY. Go by this result: the quick check uses far fewer stocks, and luck can put it on either side of SPY.");
  for (const missing of [null, undefined]) assert.equal(autopilotStudyNote(missing), "");
});

test("the momentum backtest says how much of its return was hindsight", () => {
  const study = { from: "2018-01-26", to: "2026-12-18", spyCagrPct: 11.02, spyWorstFallPct: 32.23, knownEarlyCagrPct: 39.57, fromJoiningCagrPct: 15.14, worstFallPct: 48.96 };
  assert.equal(text(momentumStudyNote(study)),
    "Backtest, 2018-01-26 to 2026-12-18: on today's S&P 500 the rule returned 39.6% a year, but many of those companies only joined the index after they had soared. Counting each one from the day it joined, it returned 15.1% a year with a worst fall of 49%. SPY returned 11.0% a year with a worst fall of 32%. Companies that were dropped from the index are missing, which still flatters the rule.");
  assert.equal(momentumStudyNote(null), "");
});

test("missing earnings dates are named beside the risk setting", () => {
  assert.match(earningsNote("unavailable"), /^Earnings dates unavailable/);
  assert.match(earningsNote("partial"), /do not buy them until the dates are known/);
  for (const fine of ["ok", undefined, null]) assert.equal(earningsNote(fine), "");
});

test("profit on a holding counts the cost of selling it", () => {
  assert.equal(holdingPnlPct({ qty: 10, lastPrice: 110, cost: 1000 }).toFixed(2), "9.89");
  assert.equal(holdingPnlPct({ qty: 10, lastPrice: null, cost: 1000 }), null);
});

test("pinned holdings get their own list, total and close buttons", () => {
  const held = { symbol: "HOLD.AX", name: "Example Index Fund", qty: 3, entryPrice: 75, lastPrice: 73, cost: 225.2, manual: true, reason: "long-term hold" };
  const engine = { symbol: "EXMP", name: "Example Corporation", qty: 1, entryPrice: 120, lastPrice: 128, cost: 120.1 };
  const pinned = { count: 1, cost: 225.2, value: 219, pnl: -6.2, pnlPct: -2.75 };
  const html = pinnedBlock({ positions: [engine, held], pinned });
  assert.match(text(html), /1 holding, cost \$225\.20, now worth \$219\.00 \(-2\.75%\)/);
  assert.match(html, /class="pill down">-2\.75%</, "the same figure in its own row");
  assert.match(html, /<button[^>]+data-close="HOLD\.AX"[^>]*>/);
  assert.doesNotMatch(html, /EXMP/);

  assert.equal(pinnedBlock({ positions: [engine], pinned: null }), "");
  const noTotals = text(pinnedBlock({ positions: [held] }));
  assert.match(noTotals, /HOLD\.AX/, "still listed when the server sends no totals");
  assert.doesNotMatch(noTotals, /not towards the total return/, "which only a server that sends them can promise");
});

test("the radar's scorecard says which rules its figures belong to, and counts the others apart", () => {
  const v1 = { version: 1, since: START, note: "Prices were checked at each run.", closedCount: 170, winRate: 17, medianReturnPct: -49.5 };
  const v2 = { version: 2, since: LATER, note: "Exits are read from candles.", closedCount: 3, winRate: 33, medianReturnPct: -40.2 };
  assert.equal(text(radarNotes({ rules: v1, byRules: [v2, v1] })),
    "These figures are for trades opened under version 1 of the rules. Prices were checked at each run. " +
    "Version 2 is counted apart, since 2026-12-21: 3 closed trades, 33% won, median -40.20%. Exits are read from candles.");
  const unused = { version: 2, since: null, note: "Exits are read from candles.", closedCount: 0, winRate: null, medianReturnPct: null };
  assert.match(text(radarNotes({ rules: v1, byRules: [unused, v1] })), /Version 2 is counted apart: 0 closed trades\. Exits are read from candles\.$/);
});

test("a radar trade whose recorded price was not real is shown apart, with the reason", () => {
  const excluded = [{ symbol: "UNREAL", netPct: 6581.4, why: "Its own pool never traded at that price." }];
  assert.equal(text(radarNotes({ rules: { stopPct: -40 }, excluded })), "Left out of the figures: UNREAL at +6581.40%. Its own pool never traded at that price.");
});

test("a radar feed that says less about its rules still gets a scorecard", () => {
  assert.equal(radarNotes({ rules: { stopPct: -40 } }), "");
  assert.equal(radarNotes({ rules: null, byRules: null, excluded: null }), "");
  assert.match(text(radarNotes({ byRules: [{ version: 1, closedCount: 2 }] })), /^Version 1 is counted apart: 2 closed trades\./);
});
