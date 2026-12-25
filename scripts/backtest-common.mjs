// What the two backtest scripts share: their prices, the portfolios they are compared
// with, and the file each result goes to.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchChart, fetchQuotes, fitsYearRange, mapPool } from "../lib/cnbc.js";
import { readJson, writeJson } from "../lib/json-file.js";
import { FEE_RATE } from "../lib/paper.js";
import { deal, median, seeded } from "../lib/sampling.js";
import { lastFinishedSession, nyClock, previousSession } from "../lib/session.js";
import { fetchScanUniverse } from "../lib/sp500.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const DATA_DIR = process.env.PAPERTRAIL_DATA_DIR || path.join(root, "data");
const DAY = 864e5;

// Chosen before the first run. Trying seeds until one looks good would defeat the test.
export const SEED = 2026;

// True of both results.
export const NOTES = [
  "Dividends are left out for the stocks and for SPY. Shares from a spin-off are left out too.",
  "Every trade costs 0.1%. Nothing is added for the gap between buying and selling prices, or for tax.",
  "Prices come from CNBC. Stocks without prices, and histories that join two companies or two price scales, are listed under leftOut. Smaller faults may remain.",
];

// The session whose close a bar holds. A daily bar is stamped with its own date. A weekly
// one is stamped with the Sunday before, and holds the last close of that week.
export const closedOn = {
  daily: (t) => nyClock(t).date,
  weekly: (t) => previousSession(nyClock(t + 6 * DAY).date),
};
const CNBC_RANGE = { daily: "3M", weekly: "5Y" }; // CNBC's names for about 2 and 10 years

// Asks for whatever is missing, up to three times: CNBC sometimes answers with nothing.
async function collect(names, found, ask) {
  for (let round = 1; round <= 3; round++) {
    const missing = names.filter((s) => !found[s]);
    if (missing.length) await ask(missing);
  }
}

// Prices of every stock in today's S&P 1500 and of SPY. `kind` is "daily" or "weekly".
//
// They come from CNBC's public charts, four requests at a time, which takes about five
// minutes. They are kept in data/, which git ignores. So a second run before the next
// session has finished downloads nothing, and one that was stopped carries on.
export async function loadPrices(kind) {
  const { list, complete } = await fetchScanUniverse({ cacheFile: path.join(DATA_DIR, "universe.json") });
  if (!complete) throw new Error("The index lists could not be read from Wikipedia. Try again later.");
  const names = [...new Set(list.map((x) => x.symbol))].sort();

  const file = path.join(DATA_DIR, `backtest-${kind}.json`);
  const session = lastFinishedSession(Date.now(), 60);
  let saved = readJson(file);
  if (saved?.session !== session) saved = { session, quotes: {}, bars: {} };
  await collect(names, saved.quotes, async (missing) => {
    for (const { symbol, currency, fiftyTwoWeekLow, fiftyTwoWeekHigh } of await fetchQuotes(missing)) {
      saved.quotes[symbol] = { currency, fiftyTwoWeekLow, fiftyTwoWeekHigh };
    }
  });

  // CNBC fills in the newest week late for some stocks, so that one is not used.
  const last = kind === "daily" ? session : nyClock(Date.parse(`${session}T17:00:00Z`) - 6 * DAY).date;
  const inDollars = names.filter((s) => saved.quotes[s]?.currency === "USD");
  await collect(["SPY", ...inDollars], saved.bars, async (missing) => {
    console.log(`Downloading ${missing.length} ${kind} price charts…`);
    let done = 0;
    await mapPool(missing, 4, async (symbol) => {
      const { points } = await fetchChart(symbol, CNBC_RANGE[kind]);
      const bars = points.filter((p) => closedOn[kind](p.t) <= last);
      if (bars.length) saved.bars[symbol] = bars.map((p) => [p.t, p.c, p.v]);
      if (++done % 200 === 0) { writeJson(file, saved); console.log(`  ${done} of ${missing.length}`); }
    });
    writeJson(file, saved);
  });
  const bars = new Map(Object.entries(saved.bars).map(([s, b]) => [s, b.map(([t, c, v]) => ({ t, c, v }))]));
  const spy = bars.get("SPY");
  if (!spy) throw new Error("SPY's prices did not load, so there is nothing to compare with. Try again later.");
  bars.delete("SPY");
  const joined = new Map(list.filter((x) => x.joined).map((x) => [x.symbol, x.joined])); // S&P 500 only
  return { spy, bars, quotes: saved.quotes, joined, noPrices: names.filter((s) => !bars.has(s)) };
}

// True for a history that joins two different companies, or two price scales. GameStop's
// fivefold weeks in January 2021 were real. Nothing larger in this data is.
export const isBroken = (bars, quote = {}) =>
  bars.some(({ c }, i) => i > 0 && (c > 6 * bars[i - 1].c || c < bars[i - 1].c / 6)) || !fitsYearRange(bars, quote);

// Splits a price table into the stocks to test and the ones to leave out.
export function sortOut({ bars, quotes = {}, noPrices }) {
  const names = [...bars.keys()].sort();
  const brokenHistory = names.filter((s) => isBroken(bars.get(s), quotes[s]));
  return { stocks: names.filter((s) => !brokenHistory.includes(s)), leftOut: { noPrices, brokenHistory } };
}

// Deals the list into random groups of about `size`, again and again, until there are
// about `count` of them. No stock is in two groups of the same deal. Returns the deals.
export function randomGroups(names, { size, count, seed }) {
  const inEachDeal = Math.round(names.length / size);
  const random = seeded(seed);
  return Array.from({ length: Math.ceil(count / inEachDeal) }, () => deal(names, inEachDeal, random));
}

// Buys an equal amount of every stock that has a price on the first of these dates, and
// holds to the last. It pays the same fees as the rules it is compared with.
export function holdAll(histories, dates) {
  const held = histories.map((bars) => new Map(bars.map((b) => [b.t, b.c]))).filter((at) => at.has(dates[0]));
  const growth = held.map(() => 1);
  let peak = 1, value = 1, fall = 0;
  for (const t of dates) {
    held.forEach((at, i) => { if (at.has(t)) growth[i] = at.get(t) / at.get(dates[0]); });
    value = growth.reduce((a, g) => a + g, 0) / held.length;
    peak = Math.max(peak, value);
    fall = Math.max(fall, 1 - value / peak);
  }
  return { stocks: held.length, returnPct: (value * (1 - FEE_RATE) ** 2 - 1) * 100, maxDrawdownPct: fall * 100 };
}

// A total return as the same return every year.
export const yearly = (returnPct, years) => ((1 + returnPct / 100) ** (1 / years) - 1) * 100;

export const round = (x) => (x == null ? null : Math.round(x * 100) / 100);
export const rounded = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? round(v) : v]));

// The middle, the ends and every value. Null stands for a run without a closed trade.
export function summary(values) {
  const all = values.map(round);
  const known = all.filter((x) => x != null);
  return { median: round(median(known)), min: Math.min(...known), max: Math.max(...known), all };
}

// Where the script runs, as 2026-12-26.
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

export function save(name, result) {
  const file = path.join(root, "docs", "results", `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // One line for each plain list, or the tickers alone would take 1,500.
  const text = JSON.stringify(result, null, 2).replace(/\[[^[\]{}]*\]/g, (list) => list.replace(/\n\s*/g, " "));
  fs.writeFileSync(file, `${text}\n`);
  console.log(`Saved ${path.relative(process.cwd(), file)}`);
}

// True for "node scripts/this-file.mjs", false when a test imports the file.
export const isMain = (url) => process.argv[1] != null && fs.realpathSync(process.argv[1]) === fileURLToPath(url);
