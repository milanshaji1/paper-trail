// How the momentum book's rule would have done over the past nine years, and how much of
// that is hindsight.
//
//   npm run backtest:momentum
//
// Writes docs/results/momentum.json. Read the notes in it before you quote a number.

import { LOOKBACK, SKIP, runMomentumBacktest } from "../lib/momentum.js";
import { NOTES, SEED, closedOn, holdAll, isMain, loadPrices, randomGroups, round, rounded, save, sortOut, summary, today, yearly } from "./backtest-common.mjs";

const WEEKS = [0, 1, 2, 3]; // the four-week cycle can start in any of them

export function momentumReport(prices, { seed = SEED, topN = 15, size = 125, count = 96 } = {}) {
  const { spy, bars, joined } = prices;
  const { stocks, leftOut } = sortOut(prices);
  const market = spy.slice(1); // some charts begin a week after SPY's
  const dates = market.slice(LOOKBACK + SKIP).map((b) => b.t);
  const years = (dates.at(-1) - dates[0]) / 864e5 / 365.25;
  const measure = ({ returnPct, ...rest }) => rounded({ cagrPct: yearly(returnPct, years), returnPct, ...rest });
  const { stocks: _, ...spyResult } = measure(holdAll([market], dates));

  // Runs the rule on a list of stocks, and on random groups of it, because one list gives
  // one lucky or unlucky number. Simply holding the same stocks is the control.
  const test = (about, names, joinedAt = new Map()) => {
    const run = (list, firstRebalance) => {
      const books = list.map((symbol) => ({ symbol, name: symbol, bars: bars.get(symbol), joinedAt: joinedAt.get(symbol) }));
      const { metrics: m } = runMomentumBacktest({ books, benchmarkBars: market, topN, firstRebalance });
      return measure({ returnPct: m.totalReturnPct, maxDrawdownPct: m.maxDrawdown * 100, winRatePct: m.winRate * 100 });
    };
    const results = (runs) => ({
      beatSpy: runs.filter((r) => r.cagrPct > spyResult.cagrPct).length,
      ...Object.fromEntries(["cagrPct", "maxDrawdownPct", "winRatePct"].map((key) => [key, summary(runs.map((r) => r[key]))])),
    });
    const hold = (list) => measure(holdAll(list.filter((s) => !(joinedAt.get(s) > dates[0])).map((s) => bars.get(s)), dates));

    const groups = randomGroups(names, { size, count, seed }).flatMap((deal, i) =>
      deal.map((list) => ({ ...run(list, WEEKS[i % 4]), held: hold(list).cagrPct })));
    return {
      about,
      stocks: names.length,
      holdThemAll: hold(names),
      wholeList: results(WEEKS.map((week) => run(names, week))),
      groups: {
        count: groups.length,
        ...results(groups),
        beatHoldingTheGroup: groups.filter((r) => r.cagrPct > r.held).length,
        holdingTheGroupCagrPct: summary(groups.map((r) => r.held)),
      },
    };
  };

  const sp500 = stocks.filter((s) => joined.has(s));
  if (!sp500.length) throw new Error("Wikipedia's page did not say when each stock joined the S&P 500.");
  return {
    about: `The momentum book's rule: every four weeks, hold equal amounts of the ${topN} stocks that rose most over twelve months, not counting the last month.`,
    repeatWith: "npm run backtest:momentum",
    dateRun: today(),
    seed,
    period: { from: closedOn.weekly(dates[0]), to: closedOn.weekly(dates.at(-1)), years: round(years) },
    notes: [
      "The stocks are today's members of the S&P 500, MidCap 400 and SmallCap 600. Nobody could have known this list at the start, so the first two tests use hindsight. Many of these stocks joined an index after they had soared, and a rule that buys what has soared gains most from knowing them early. Companies that failed or were dropped are missing.",
      "Wikipedia gives the day each stock joined the S&P 500, so the third test counts a stock only from that day. The gap between the second and the third test shows how much of the result was hindsight. The third is still too kind, because companies that were dropped are missing from it too.",
      "Prices are weekly closes, so a fall within a week is not seen.",
      ...NOTES,
    ],
    how: `The rule runs on each whole list four times, because its four-week cycle can start in any of four weeks. Then the list is dealt at random into groups of about ${size}, again and again, and the rule runs on each group alone. Each new deal starts in another week.`,
    spy: spyResult,
    tests: [
      test("All of today's members of the three indexes", stocks),
      test("Today's S&P 500", sp500),
      test("Today's S&P 500, each stock only from the day it joined", sp500, new Map(sp500.map((s) => [s, Date.parse(joined.get(s))]))),
    ],
    leftOut,
    stocks,
  };
}

if (isMain(import.meta.url)) {
  const r = momentumReport(await loadPrices("weekly"));
  console.log(`\nMomentum, ${r.period.from} to ${r.period.to}, return per year. SPY: ${r.spy.cagrPct}%, with a worst fall of ${r.spy.maxDrawdownPct}%.\n`);
  for (const { about, holdThemAll, wholeList, groups: g } of r.tests) {
    console.log(`${about}
  held, not traded  ${holdThemAll.cagrPct}%
  whole list        ${wholeList.cagrPct.median}% in the middle, from ${wholeList.cagrPct.min}% to ${wholeList.cagrPct.max}%, by the week it starts
  ${`${g.count} groups`.padEnd(18)}${g.cagrPct.median}% in the middle, from ${g.cagrPct.min}% to ${g.cagrPct.max}%, ${g.beatSpy} of ${g.count} beat SPY\n`);
  }
  save("momentum", r);
}
