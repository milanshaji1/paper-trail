import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsOn, findAlerts } from "../public/alerts.js";

const MINUTE = 6e4, DAY = 864e5;
const quote = (price, verdict, levels = {}, more = {}) => ({ symbol: "EXMP", name: "Example Corporation", price, entry: { verdict, action: verdict, levels }, ...more });
const breakoutAt = (trigger, price) => quote(price, "WAIT_BREAKOUT", { breakoutTrigger: trigger });
const dipZone = (low, high, price) => quote(price, "WAIT_PULLBACK", { addZone: [low, high] });

// Show the page one refresh after another, a minute apart unless a step says otherwise.
function refreshes(...steps) {
  let levels = {}, now = Date.UTC(2026, 11, 21, 15), due;
  const kinds = [];
  for (const step of steps) {
    if (typeof step === "number") { now += step; continue; }
    ({ due, levels } = findAlerts(step ? [step] : [], levels, (now += MINUTE)));
    kinds.push(due.map((alert) => alert.kind));
  }
  return { kinds, last: due, levels };
}

test("a breakout is announced once the price passes the last published trigger", () => {
  const { kinds, last } = refreshes(breakoutAt(100, 95), quote(101, "BUY_NOW"));
  assert.deepEqual(kinds, [[], ["BREAKOUT"]]);
  assert.equal(last[0].title, "EXMP crossed its breakout trigger");
  assert.match(last[0].body, /Example Corporation at \$101\.00, trigger \$100\.00/);
});

test("a dip is announced once the price falls into the last published zone", () => {
  const { kinds, last } = refreshes(dipZone(90, 95, 110), quote(94, "BUY_NOW"));
  assert.deepEqual(kinds, [[], ["DIP"]]);
  assert.equal(last[0].title, "EXMP pulled back into its dip zone");
  assert.match(last[0].body, /Example Corporation at \$94\.00, dip zone \$90\.00 to \$95\.00/);
});

test("a fall through the zone is called that, with the advice that now applies", () => {
  const { last } = refreshes(dipZone(90, 95, 110), quote(80, "AVOID"));
  assert.equal(last[0].title, "EXMP fell through its dip zone");
  assert.match(last[0].body, /at \$80\.00, dip zone \$90\.00 to \$95\.00\. The advice is now: AVOID\./);
});

test("a level is announced once and then forgotten", () => {
  assert.deepEqual(refreshes(breakoutAt(100, 95), quote(101, "BUY_NOW"), quote(99, "WAIT_CONFIRM"), quote(102, "BUY_NOW")).kinds, [[], ["BREAKOUT"], [], []]);
});

test("a level outlives a change of advice, a missing quote and a night without the page", () => {
  assert.deepEqual(refreshes(breakoutAt(100, 95), quote(97, "WAIT_CONFIRM"), null, 12 * 60 * MINUTE, quote(101, "BUY_NOW")).kinds.at(-1), ["BREAKOUT"]);
});

test("a newer level replaces the old one", () => {
  assert.deepEqual(refreshes(breakoutAt(100, 95), breakoutAt(105, 98), quote(101, "WAIT_CONFIRM"), quote(106, "BUY_NOW")).kinds, [[], [], [], ["BREAKOUT"]]);
});

test("a level is dropped when the stock becomes one to avoid, or after a week without being published", () => {
  assert.deepEqual(refreshes(breakoutAt(100, 95), quote(70, "AVOID"), quote(101, "BUY_NOW")).kinds.flat(), []);
  const old = refreshes(breakoutAt(100, 95), 7 * DAY, null);
  assert.deepEqual(old.levels, {}, "and no longer stored");
  assert.deepEqual(refreshes(breakoutAt(100, 95), 7 * DAY, quote(101, "BUY_NOW")).kinds.flat(), []);
});

test("the buy zone and tomorrow's earnings are announced as before", () => {
  const { last } = refreshes(quote(98, "BUY_NOW", { buyZone: [95, 98] }, { earnings: { date: "2026-12-22", daysAway: 1 } }));
  assert.deepEqual(last.map((alert) => [alert.kind, alert.title]), [["BUY", "EXMP is in its buy zone"], ["EARNINGS", "EXMP reports earnings tomorrow"]]);
});

test("a quote without a price or advice is skipped", () => {
  assert.deepEqual(refreshes(quote(null, "BUY_NOW", { buyZone: [95, 98] }), { symbol: "EXMP", price: 98, entry: null }).kinds.flat(), []);
});

test("alerts are on when any kind of them is switched on in the browser's storage", () => {
  for (const stored of [{ mp_alerts: "1" }, { mp_alerts: "0", mp_index_dip_alerts: "1" }]) assert.equal(alertsOn(stored), true);
  for (const stored of [{}, { mp_alerts: "0" }, { mp_alert_log: "1", mp_watchlist: "1" }]) assert.equal(alertsOn(stored), false);
});
