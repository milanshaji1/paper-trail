// The two backtest scripts and the results they saved in docs/results.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closedOn, holdAll, isBroken, yearly } from "../scripts/backtest-common.mjs";
import { momentumReport } from "../scripts/backtest-momentum.mjs";
import { breakoutReport } from "../scripts/backtest-breakout.mjs";
import { runMomentumBacktest } from "../lib/momentum.js";
import { PaperEngine } from "../lib/paper.js";
import { deal, median, seeded } from "../lib/sampling.js";

const DAY = 864e5;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.006, `${msg ?? ""} ${a} is not ${b}`);
const names = Array.from({ length: 24 }, (_, i) => `N${String(i).padStart(2, "0")}`);
// Each name gets its own growth and wobble.
function series(name, n, step) {
  const k = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);
  const start = Date.parse("2026-12-13T05:00:00Z") - (n - 1) * step;
  return Array.from({ length: n }, (_, i) => ({ t: start + i * step, c: (50 + (k % 90)) * Math.exp(((k % 13) - 4) * 0.0009 * i) + Math.sin(i / (3 + (k % 5))) * 3, v: 1e6 }));
}
const market = (n, step) => ({ noPrices: ["GONE"], spy: series("SPY", n, step), bars: new Map(names.map((s) => [s, series(s, n, step)])) });

// ---------- the parts ----------
test("dealing puts every name in one group, and depends only on the seed", () => {
  const groups = deal(names, 5, seeded(3));
  assert.deepEqual(groups.map((g) => g.length), [5, 5, 5, 5, 4]);
  assert.deepEqual(groups.flat().sort(), names);
  assert.deepEqual(deal([...names].reverse(), 5, seeded(3)), groups);
  assert.notDeepEqual(deal(names, 5, seeded(4)), groups);
});

test("a weekly bar closes on the last session of its week", () => {
  const sunday = (date) => Date.parse(`${date}T05:00:00Z`);
  assert.equal(closedOn.weekly(sunday("2026-12-13")), "2026-12-18");
  assert.equal(closedOn.weekly(sunday("2026-12-20")), "2026-12-24", "Friday was Christmas");
  assert.equal(closedOn.daily(sunday("2026-12-18")), "2026-12-18");
});

test("holding every stock buys equal amounts on the first day and pays its fees", () => {
  const bars = (closes) => closes.map((c, i) => (c == null ? null : { t: i * DAY, c })).filter(Boolean);
  const r = holdAll([bars([10, 20, 5]), bars([100, 100, null]), bars([null, 1, 50])], [0, DAY, 2 * DAY]);
  assert.equal(r.stocks, 2, "one was not there on the first day");
  near(r.returnPct, ((0.5 * 0.5 + 0.5) * 0.999 ** 2 - 1) * 100);
  near(r.maxDrawdownPct, 50, "from 1.5 to 0.75");
  near(yearly(21, 2), 10);
});

test("a price history that joins two companies is recognised", () => {
  const closes = (...c) => c.map((x, i) => ({ t: i * DAY, c: x }));
  assert.equal(isBroken(closes(0.02, 24.5, 25)), true);
  assert.equal(isBroken(closes(517.8, 53.17)), true);
  assert.equal(isBroken(closes(16.25, 81.25, 15.94)), false, "GameStop in January 2021 was real");
});

test("a price history that does not fit the 52-week range on the quote is recognised", () => {
  const now = Date.now();
  const closes = (...c) => c.map((x, i) => ({ t: now - (c.length - i) * 100 * DAY, c: x })); // the last three are from this year
  const quote = { fiftyTwoWeekLow: 150, fiftyTwoWeekHigh: 340 };
  assert.equal(isBroken(closes(160, 170, 162, 313), quote), false);
  assert.equal(isBroken(closes(40, 160, 162, 313), quote), false, "older than a year, and not impossible");
  assert.equal(isBroken(closes(160, 80, 81, 313), quote), true, "IES Holdings in December 2026");
  assert.equal(isBroken(closes(464, 464, 228, 234), { fiftyTwoWeekLow: 197, fiftyTwoWeekHigh: 260 }), true, "Honeywell, which split off a business");
  assert.equal(isBroken(closes(160, 145, 162, 350), quote), false, "a special dividend moves the range a little");
  assert.equal(isBroken(closes(160, 80, 81, 313), {}), false, "nothing to compare with");
});

test("a script knows that it was started, also through a linked folder", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "script-"));
  const common = new URL("../scripts/backtest-common.mjs", import.meta.url).href;
  fs.writeFileSync(path.join(folder, "run.mjs"), `import { isMain } from ${JSON.stringify(common)}; console.log(isMain(import.meta.url));`);
  fs.symlinkSync(folder, `${folder}-link`);
  for (const place of [folder, `${folder}-link`]) {
    assert.equal(String(execFileSync(process.execPath, [path.join(place, "run.mjs")])).trim(), "true", place);
  }
});

// ---------- the reports ----------
const isSummary = ({ all, median: mid, min, max }) => {
  near(mid, median(all)); near(min, Math.min(...all)); near(max, Math.max(...all));
};

test("the momentum report adds up, and leaves out a broken history", () => {
  const input = market(120, 7 * DAY);
  input.bars.set("SPLICED", series("SPLICED", 120, 7 * DAY).map((b, i) => (i < 60 ? { ...b, c: b.c / 100 } : b)));
  input.joined = new Map(names.slice(0, 12).map((s, i) => [s, i < 6 ? "2001-01-01" : "2026-06-01"]));
  const options = { seed: 5, topN: 2, size: 8, count: 6 };
  const r = momentumReport(input, options);
  assert.deepEqual(r.leftOut, { noPrices: ["GONE"], brokenHistory: ["SPLICED"] });
  assert.deepEqual(r.stocks, names);
  assert.deepEqual([r.period.from, r.period.to], ["2025-10-10", "2026-12-18"]);
  assert.deepEqual(r.tests.map((x) => [x.stocks, x.holdThemAll.stocks, x.groups.count]), [[24, 24, 6], [12, 12, 6], [12, 6, 6]]);
  for (const { groups, wholeList } of r.tests) {
    assert.equal(wholeList.cagrPct.all.length, 4, "one for each week the cycle can start in");
    for (const key of ["cagrPct", "maxDrawdownPct", "winRatePct"]) { isSummary(groups[key]); isSummary(wholeList[key]); }
    assert.equal(groups.beatSpy, groups.cagrPct.all.filter((x) => x > r.spy.cagrPct).length);
  }
  assert.notDeepEqual(r.tests[2].wholeList, r.tests[1].wholeList, "the day a stock joined matters");

  const books = names.map((symbol) => ({ symbol, bars: input.bars.get(symbol) }));
  const whole = runMomentumBacktest({ books, benchmarkBars: input.spy.slice(1), topN: 2 });
  near(r.spy.returnPct, whole.benchmark.returnPct, "SPY");
  near(r.tests[0].wholeList.cagrPct.all[0], yearly(whole.metrics.totalReturnPct, (whole.to - whole.from) / DAY / 365.25), "whole list");
  assert.deepEqual(momentumReport(input, options), r);
});

test("the breakout report adds up for every version of the rules", () => {
  const r = breakoutReport(market(230, DAY), { seed: 5, size: 8, count: 3 });
  assert.deepEqual(r.rules.map((x) => `${x.risk} ${x.stop}`), ["high trail", "high buffer", "high fixed", "medium trail", "low trail"]);
  for (const { groups } of r.rules) {
    assert.equal(groups.returnPct.all.length, 3);
    isSummary(groups.returnPct);
    assert.equal(groups.beatSpy, groups.returnPct.all.filter((x) => x > r.spy.returnPct).length);
  }
  assert.equal(r.period.tradingDays, 30);
});

// ---------- the saved results ----------
const saved = (name) => JSON.parse(fs.readFileSync(new URL(`../docs/results/${name}.json`, import.meta.url), "utf8"));

for (const name of ["momentum", "breakout"]) {
  test(`docs/results/${name}.json agrees with itself and says what it leaves out`, () => {
    const r = saved(name);
    assert.match(r.dateRun, /^\d{4}-\d\d-\d\d$/);
    assert.match(r.notes.join(" "), /today's .*members/i);
    assert.match(r.notes.join(" "), /dividends are left out/i);
    assert.equal(new Set(r.stocks).size, r.stocks.length);
    assert.ok(r.stocks.length > 1000);
    assert.ok(JSON.stringify(r).length < 60_000, "results only, no prices");
    const key = name === "momentum" ? "cagrPct" : "returnPct";
    for (const { groups } of r.tests ?? r.rules) {
      isSummary(groups[key]);
      isSummary(groups.maxDrawdownPct);
      assert.equal(groups.beatSpy, groups[key].all.filter((x) => x > r.spy[key]).length);
    }
  });
}

test("the saved breakout result is for the rules the app runs today", () => {
  assert.equal(saved("breakout").rulesVersion, new PaperEngine().summary().rules.version, "the rules changed: run npm run backtest:breakout again");
});
