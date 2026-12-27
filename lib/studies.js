// The published backtests in docs/results, cut down to what the page shows beside
// each book. "npm run backtest:breakout" and "npm run backtest:momentum" make them.

import fs from "node:fs";

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../docs/results/${name}.json`, import.meta.url), "utf8"));
const breakout = read("breakout");
const momentum = read("momentum");

// How the autopilot's rules did at one risk setting, over many random groups of stocks.
export function autopilotStudy(risk, stop) {
  const rule = breakout.rules.find((r) => r.risk === risk && r.stop === stop);
  if (!rule) return null;
  const { count, beatSpy, returnPct } = rule.groups;
  return {
    risk, from: breakout.period.from, to: breakout.period.to, stocks: breakout.stocks.length,
    groups: count, beatSpy, medianPct: returnPct.median, spyPct: breakout.spy.returnPct,
  };
}

// The momentum rule on today's S&P 500. "Known early" buys companies years before
// they joined the index, which nobody could have done.
export function momentumStudy() {
  const wholeList = (about) => momentum.tests.find((t) => t.about === about).wholeList;
  const fromJoining = wholeList("Today's S&P 500, each stock only from the day it joined");
  return {
    from: momentum.period.from, to: momentum.period.to,
    spyCagrPct: momentum.spy.cagrPct, spyWorstFallPct: momentum.spy.maxDrawdownPct,
    knownEarlyCagrPct: wholeList("Today's S&P 500").cagrPct.median,
    fromJoiningCagrPct: fromJoining.cagrPct.median, worstFallPct: fromJoining.maxDrawdownPct.median,
  };
}
