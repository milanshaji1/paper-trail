/* Which alerts a refresh sets off.

   The server stops publishing a breakout trigger or a dip zone as soon as the
   price gets there, because the advice changes at that moment. So the last
   level published for each stock is kept, and new prices are compared with
   that one, whatever the advice has become. */

import { fmtPrice } from "./format.js";

const KEEP_FOR = 7 * 864e5; // the averages behind a level have moved on after about a week

const dollars = (price) => `$${fmtPrice(price)}`;
const zone = ([low, high]) => `${dollars(low)} to ${dollars(high)}`;

// levels: { "EXMP|BREAKOUT": { level: 100, at: ms }, "EXMP|DIP": { level: [90, 95], at: ms } }
export function findAlerts(quotes, levels, now = Date.now()) {
  const kept = new Map(Object.entries(levels).filter(([, { at }]) => now - at < KEEP_FOR));
  const due = [];

  for (const { symbol, name, price, entry, earnings } of quotes) {
    if (price == null || !entry) continue;
    const breakoutKey = `${symbol}|BREAKOUT`, dipKey = `${symbol}|DIP`;
    const { breakoutTrigger, addZone, buyZone } = entry.levels ?? {};
    const announce = (kind, title, body) => due.push({ symbol, kind, title: `${symbol} ${title}`, body: `${name} ${body}` });

    const trigger = kept.get(breakoutKey)?.level;
    if (price >= trigger) {
      announce("BREAKOUT", "crossed its breakout trigger", `at ${dollars(price)}, trigger ${dollars(trigger)}. Watch for a daily close above it on volume.`);
      kept.delete(breakoutKey);
    }
    const dip = kept.get(dipKey)?.level;
    if (dip && price <= dip[1]) {
      announce("DIP", price < dip[0] ? "fell through its dip zone" : "pulled back into its dip zone",
        `at ${dollars(price)}, dip zone ${zone(dip)}. The advice is now: ${entry.action}.`);
      kept.delete(dipKey);
    }
    if (entry.verdict === "BUY_NOW" && buyZone) {
      announce("BUY", "is in its buy zone", `at ${dollars(price)}, buy zone ${zone(buyZone)}. ${entry.reason ?? ""}`);
    }
    if (earnings?.daysAway === 1) {
      announce("EARNINGS", "reports earnings tomorrow", `reports ${earnings.date}. Expect volatility: results can gap the price.`);
    }

    if (entry.verdict === "AVOID") {
      kept.delete(breakoutKey);
      kept.delete(dipKey);
    }
    if (breakoutTrigger) kept.set(breakoutKey, { level: breakoutTrigger, at: now });
    if (addZone) kept.set(dipKey, { level: addZone, at: now });
  }
  return { due, levels: Object.fromEntries(kept) };
}

// Each kind of alert keeps its switch in the browser's storage, as "1" under a
// name such as mp_alerts.
export const alertsOn = (stored) =>
  Object.entries(stored).some(([name, value]) => /^mp_(\w+_)?alerts$/.test(name) && value === "1");
