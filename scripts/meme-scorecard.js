#!/usr/bin/env node
// The radar's results so far. Every trade is simulated.
//
//   node scripts/meme-scorecard.js               # this machine's record or GitHub's, whichever is newer
//   node scripts/meme-scorecard.js --state=FILE  # a saved meme-state.json

import fs from "node:fs";
import { fetchMemeFeed } from "../lib/djt/feed.js";
import { summary } from "../lib/meme/book.js";

const file = process.argv.find((a) => a.startsWith("--state="))?.slice("--state=".length);
const fromFile = () => {
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  return { book: saved.book && summary(saved.book), updatedAt: saved.lastRun };
};
const { book, updatedAt } = file ? fromFile() : await fetchMemeFeed();
if (!book) {
  console.log("no record yet");
  process.exit(0);
}

const time = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const day = (ms) => time(ms).slice(0, 10);
const pct = (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;

console.log(`Memecoin radar, simulated trades. Record of ${time(updatedAt)} UTC, ${book.openCount} open.`);
for (const r of book.byRules) {
  if (!r.closedCount) {
    console.log(`\nRules ${r.version}: no finished trades yet\n  ${r.note}`);
    continue;
  }
  console.log(`\nRules ${r.version}, trades opened from ${day(r.since)}\n  ${r.note}`);
  console.log(`  ${r.closedCount} trades, ${r.winRate}% made money${r.significant ? "" : " (too few to mean anything)"}`);
  console.log(`  median ${pct(r.medianReturnPct)}, average ${pct(r.meanReturnPct)}, best ${pct(r.bestPct)}, worst ${pct(r.worstPct)}`);
  console.log(`  ended by ${Object.entries(r.exitReasons).map(([reason, n]) => `${reason} ${n}`).join(", ")}`);
  for (const [band, b] of Object.entries(r.byBand)) {
    if (b.n) console.log(`  ${band} band: ${b.n} trades, ${b.winRate}% made money, median ${pct(b.median)}`);
  }
}
for (const e of book.excluded) {
  console.log(`\nLeft out: ${e.symbol} on ${e.network}, opened ${day(e.openedAt)}, saved as ${pct(e.netPct)}`);
  console.log(`  ${e.why}\n  With it, the average would be ${pct(e.meanWithItPct)}.`);
}
