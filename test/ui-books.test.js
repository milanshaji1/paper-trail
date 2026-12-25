import { test } from "node:test";
import assert from "node:assert/strict";
import { benchmarkTile, bookNotes, earningsNote, holdingPnlPct, pinnedBlock } from "../public/books.js";
import { marketLabel } from "../public/status.js";

// The words a reader sees: inline tags vanish, other tags separate words.
const text = (html) => html.replace(/<\/?span[^>]*>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const START = Date.UTC(2026, 9, 24), LATER = Date.UTC(2026, 11, 21);

test("the header says whether the US market is open, and nothing when the server did not say", () => {
  assert.equal(marketLabel({ usOpen: true }), "US market open");
  assert.equal(marketLabel({ usOpen: false }), "US market closed");
  for (const missing of [undefined, null, {}]) assert.equal(marketLabel(missing), "—");
});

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
  assert.equal(text(bookNotes({ rules, createdAt: LATER + 1 })), "Rules version 2. A stock that was just sold is not bought again for 20 hours.");
  assert.equal(bookNotes({ rules: null, createdAt: START }), "");
});

test("missing earnings dates are named beside the risk setting", () => {
  assert.match(earningsNote("unavailable"), /^Earnings dates unavailable/);
  assert.match(earningsNote("partial"), /^Some earnings dates are missing/);
  for (const fine of ["ok", undefined, null]) assert.equal(earningsNote(fine), "");
});

test("profit on a holding counts the cost of selling it", () => {
  assert.equal(holdingPnlPct({ qty: 10, lastPrice: 110, cost: 1000 }).toFixed(2), "9.89");
  assert.equal(holdingPnlPct({ qty: 10, lastPrice: null, cost: 1000 }), null);
});

test("pinned holdings get their own list, total and close buttons", () => {
  const held = { symbol: "HOLD.AX", name: "Example Index Fund", qty: 3, entryPrice: 75, lastPrice: 73, cost: 225.2, manual: true, reason: "long-term hold" };
  const engine = { symbol: "EXMP", name: "Example Corporation", qty: 1, entryPrice: 120, lastPrice: 128, cost: 120.1 };
  const pinned = { count: 1, cost: 225.2, value: 218.8, pnl: -6.4, pnlPct: -2.84 };
  const html = pinnedBlock({ positions: [engine, held], pinned });
  assert.match(text(html), /1 holding, cost \$225\.20, now worth \$218\.80 \(-2\.84%\)/);
  assert.match(html, /<button[^>]+data-close="HOLD\.AX"[^>]*>/);
  assert.doesNotMatch(html, /EXMP/);

  assert.equal(pinnedBlock({ positions: [engine], pinned: null }), "");
  const noTotals = text(pinnedBlock({ positions: [held] }));
  assert.match(noTotals, /HOLD\.AX/, "still listed when the server sends no totals");
  assert.doesNotMatch(noTotals, /not towards the total return/, "which only a server that sends them can promise");
});
