// The words beside each rating. They must agree with the numbers they are shown with,
// and describe the rule that the autopilot really follows.
import { test } from "node:test";
import assert from "node:assert/strict";

import { computeConviction, computeEntry } from "../lib/conviction.js";
import { computeOutlook } from "../lib/outlook.js";
import { RISK_PROFILES } from "../lib/paper.js";

const stock = ({ price, high = null, ...rest }) => ({
  price, fiftyTwoWeekHigh: high, pctFrom52wHigh: high && (price / high - 1) * 100, sma20: null, sma50: null, sma200: null, rsi: null, ...rest,
});
const textOf = (e) => [e.headline, e.zone, e.reason, e.detail].join(" ");

// Disney on 24 December 2026.
const DISNEY = stock({ price: 134.94, high: 135.6, sma20: 128.1, sma50: 121.27, sma200: 106.77, rsi: 68.1 });

test("a stock far above its 50-day average is not told to win it back", () => {
  const e = computeEntry(DISNEY);
  assert.doesNotMatch(textOf(e), /reclaim/i);
  assert.equal(e.verdict, "WAIT_PULLBACK");
  assert.deepEqual(e.levels.addZone, [121.27, 128.1]);
});

test("a recovering stock is told what is still missing", () => {
  const recovery = stock({ price: 99, high: 100, sma20: 92, sma50: 88, sma200: 94, rsi: 60 });
  assert.match(computeEntry(recovery).zone, /50-day average \(\$88\.00\) to rise above the 200-day \(\$94\.00\)/);
  assert.match(computeEntry({ ...recovery, rsi: 74 }).zone, /RSI to fall below 68/);
  assert.match(computeEntry(stock({ price: 30 })).zone, /more price history/);
});

test("only a stock near its high is called coiled", () => {
  const at = (price) => computeEntry(stock({ price, high: 100, sma20: price * 0.99, sma50: price * 0.97, sma200: price * 0.9, rsi: 55 }));
  assert.match(at(95).headline, /Coiled/);
  assert.match(at(74).headline, /Well below its high/);
  assert.match(at(74).reason, /26% below its 52-week high/);
  assert.doesNotMatch(at(74).detail, /partial position/);
  for (const price of [95, 74]) assert.equal(at(price).levels.breakoutTrigger, 100);
});

test("the buy zone it names is the one the rule uses", () => {
  const at = (price) => computeEntry(stock({ price, high: 100, sma20: 97, sma50: 92, sma200: 80, rsi: 58 }));
  const e = at(98.5);
  assert.equal(e.verdict, "BUY_NOW");
  assert.deepEqual(e.levels.buyZone, [97, 100]);
  assert.match(e.reason, /1\.5% below its 52-week high/);
  assert.doesNotMatch(textOf(e), /holding above support/);
  assert.equal(at(97.1).verdict, "BUY_NOW");
  assert.notEqual(at(96.9).verdict, "BUY_NOW");
});

test("a stock whose 52-week high is not known is not said to be at it", () => {
  const unknown = stock({ price: 98.5, sma20: 97, sma50: 92, sma200: 80, rsi: 58 });
  const e = computeEntry(unknown);
  assert.equal(e.verdict, "BUY_NOW");
  assert.doesNotMatch(textOf(e), /high/i);
});

test("no combination of numbers gets advice that contradicts them", () => {
  const seen = new Set();
  for (const price of [70, 85, 92, 96, 98, 100]) for (const sma20 of [null, 80, 95, 99]) for (const sma50 of [null, 75, 90, 97])
    for (const sma200 of [null, 78, 94]) for (const rsi of [null, 30, 45, 60, 69, 71, 80]) {
      const c = stock({ price, high: 100, sma20, sma50, sma200, rsi });
      const e = computeEntry(c);
      const say = `${JSON.stringify(c)} -> ${textOf(e)}`;
      seen.add(e.verdict);
      if (/reclaim of the 50-day/.test(e.zone)) assert.ok(price < sma50, say);
      if (/reclaims/.test(e.zone)) assert.ok(price < sma200, say);
      if (/RSI to fall/.test(e.zone)) assert.ok(rsi > 68, say);
      if (/rise above the 200-day/.test(e.zone)) assert.ok(sma50 < sma200, say);
      if (/RSI to recover/.test(e.zone)) assert.ok(rsi < 40, say);
      if (/more price history/.test(e.zone)) assert.ok(sma50 == null || rsi == null, say);
      if (e.levels.addZone) assert.ok(e.levels.addZone[0] <= e.levels.addZone[1] && e.levels.addZone[1] <= price, say);
      if (e.levels.buyZone) assert.ok(e.levels.buyZone[0] <= price && price <= e.levels.buyZone[1], say);
      if (e.levels.confirmAbove) assert.ok(e.levels.confirmAbove > price, say);
      assert.doesNotMatch(textOf(e), /\$\?|NaN|undefined|null/, say);
    }
  assert.equal(seen.size, 5, [...seen].join());
});

// ---------- coins ----------
test("a dollar-pegged coin is not something to accumulate", () => {
  const e = computeEntry({ isCrypto: true, price: 0.9992, change7d: 0.01, change24h: 0 });
  assert.equal(e.verdict, "WAIT_CONFIRM");
  assert.match(e.headline, /Stablecoin/);
  assert.doesNotMatch(textOf(e) + e.timing, /dips|volatile/);
  assert.equal(computeEntry({ isCrypto: true, price: 1.004, change7d: 6, change24h: 1 }).verdict, "BUY_NOW");
});

test("low risk, which needs 5 out of 5, does not promise coins it can never buy", () => {
  let best = 0;
  for (let change7d = -40; change7d <= 80; change7d += 2) for (let change24h = -20; change24h <= 30; change24h += 2) {
    best = Math.max(best, computeConviction({ isCrypto: true, price: 10, change7d, change24h }).rating);
  }
  assert.ok(best < RISK_PROFILES.low.minRating);
  assert.equal(RISK_PROFILES.low.maxCrypto, 0);
});

// ---------- outlook ----------
test("the outlook does not describe averages that do not exist", () => {
  const young = computeOutlook({ price: 50, sma20: 48, sma50: 45, sma200: null });
  assert.doesNotMatch(young["1Y"].rationale, /bull structure|bear structure/);
  assert.match(young["1Y"].rationale, /not enough price history for a 200-day average/);
  assert.match(young["1M"].rationale, /20-day above 50-day/);

  const empty = computeOutlook({});
  assert.match(empty["1W"].rationale, /not enough price history for a 20-day average/);
  assert.match(empty["1M"].rationale, /not enough price history for a 50-day average/);
  for (const h of ["1W", "1M", "1Y"]) assert.doesNotMatch(empty[h].rationale, /above|below|under/);
});
