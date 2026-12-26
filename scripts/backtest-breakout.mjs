// How the autopilot's rules would have done over the past fourteen months.
//
//   npm run backtest:breakout
//
// Writes docs/results/breakout.json. Read the notes in it before you quote a number.

import { WARMUP, runBacktest, withQuotes } from "../lib/backtest.js";
import { PaperEngine } from "../lib/paper.js";
import { NOTES, SEED, closedOn, holdAll, isMain, loadPrices, randomGroups, rounded, save, sortOut, summary, today } from "./backtest-common.mjs";

// The first is what the app runs unless told otherwise. `stop` is how the stop moves:
// "trail" follows the 50-day average, "buffer" stays 5% below it, "fixed" never moves.
const VERSIONS = [
  { risk: "high", stop: "trail" }, { risk: "high", stop: "buffer" }, { risk: "high", stop: "fixed" },
  { risk: "medium", stop: "trail" }, { risk: "low", stop: "trail" },
];

export function breakoutReport(prices, { seed = SEED, size = 30, count = 200 } = {}) {
  const { spy, bars } = prices;
  const { stocks, leftOut } = sortOut(prices);
  const dates = spy.slice(WARMUP).map((b) => b.t);
  const books = new Map(stocks.map((symbol) => [symbol, withQuotes({ symbol, name: symbol, bars: bars.get(symbol) })]));
  const run = (names, { risk, stop }) => {
    const { metrics: m } = runBacktest({ symbols: names.map((s) => books.get(s)), benchmarkBars: spy, risk, stopMode: stop });
    const winRatePct = m.winRate == null ? null : m.winRate * 100;
    return rounded({ returnPct: m.totalReturnPct, maxDrawdownPct: m.maxDrawdown * 100, winRatePct, profitFactor: m.profitFactor, tradesClosed: m.trades });
  };

  const { stocks: _, ...market } = rounded(holdAll([spy], dates));
  const groups = randomGroups(stocks, { size, count, seed }).flat();
  return {
    about: "The autopilot's rules in lib/paper.js. It buys stocks rated 4 or 5 out of 5, or only 5 at low risk, in an uptrend near their 52-week high. At high risk it also buys a rise above that high. It sells at a stop, or when the rating or the trend turns bad.",
    repeatWith: "npm run backtest:breakout",
    dateRun: today(),
    rulesVersion: new PaperEngine().summary().rules.version,
    seed,
    period: { from: closedOn.daily(dates[0]), to: closedOn.daily(dates.at(-1)), tradingDays: dates.length },
    notes: [
      "The stocks are today's members of the S&P 500, MidCap 400 and SmallCap 600. Companies that failed or were dropped are missing, which flatters every number here except SPY's.",
      "This is one stretch of about fourteen months. It says little about how the rules do in another market.",
      "The rating uses prices only. Past company figures, analyst ratings and report dates are not available, and today's would be hindsight. The live autopilot uses them.",
      "The rules run once a day, and trade at the closing price they decide on. The live autopilot looks every minute.",
      ...NOTES,
    ],
    spy: market,
    holdEveryStock: rounded(holdAll(stocks.map((s) => bars.get(s)), dates)),
    how: `The list is dealt at random into groups of about ${size}, again and again, and the rules run on each group alone. They also run once on the whole list, which is what the live autopilot chooses from. One run can be lucky or unlucky, so look at the groups first.`,
    rules: VERSIONS.map((version) => {
      const runs = groups.map((g) => run(g, version));
      return {
        ...version,
        groups: {
          count: runs.length,
          beatSpy: runs.filter((r) => r.returnPct > market.returnPct).length,
          returnPct: summary(runs.map((r) => r.returnPct)),
          maxDrawdownPct: summary(runs.map((r) => r.maxDrawdownPct)),
          winRatePct: summary(runs.map((r) => r.winRatePct)),
        },
        wholeList: run(stocks, version),
      };
    }),
    leftOut,
    stocks,
  };
}

if (isMain(import.meta.url)) {
  const r = breakoutReport(await loadPrices("daily"));
  console.log(`\nAutopilot rules, ${r.period.from} to ${r.period.to}:
  SPY                 ${r.spy.returnPct}%   (worst fall ${r.spy.maxDrawdownPct}%)
  Holding every stock ${r.holdEveryStock.returnPct}%   (worst fall ${r.holdEveryStock.maxDrawdownPct}%)`);
  for (const { risk, stop, groups: g, wholeList: w } of r.rules) {
    console.log(`  ${`${risk} risk, ${stop} stop`.padEnd(24)} groups: ${g.returnPct.median}% in the middle, ${g.returnPct.min}% to ${g.returnPct.max}%, ${g.beatSpy} of ${g.count} beat SPY | whole list: ${w.returnPct}%`);
  }
  console.log("");
  save("breakout", r);
}
