#!/usr/bin/env node
// Do the companies an alert can name still trade?
//
//   node scripts/check-tickers.js
//
// Asks CNBC for a quote for every ticker in the scorer's groups and lists any
// that has none. Companies get bought and delisted, so run it every few months.
// It needs the network, so it is not part of npm test.

import { fetchQuotes } from "../lib/cnbc.js";
import { GROUP_SYMBOLS } from "../lib/djt/impact.js";

const symbols = [...new Set(Object.values(GROUP_SYMBOLS).flat())];

const withoutQuote = async (list, options) => {
  const quoted = new Set((await fetchQuotes(list, options)).filter((q) => q.price > 0).map((q) => q.symbol));
  return list.filter((symbol) => !quoted.has(symbol));
};

let missing = await withoutQuote(symbols);
if (missing.length === symbols.length) {
  console.error("CNBC returned no quotes at all. Try again later.");
  process.exit(1);
}
// One failed request loses a batch of 40, so ask for those again, one by one.
if (missing.length) missing = await withoutQuote(missing, { chunk: 1 });

console.log(`${symbols.length - missing.length} of ${symbols.length} tickers have a quote`);
if (missing.length) {
  console.log(`no quote: ${missing.join(", ")}. Replace or remove them in lib/djt/impact.js.`);
  process.exit(1);
}
