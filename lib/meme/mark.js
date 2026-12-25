// Bring the paper book up to date, once per radar run.

import * as book from "./book.js";
import { fetchCandles, fetchQuotes } from "./sources.js";

const HOUR = 3.6e6;
// GeckoTerminal's free tier starts to refuse requests that come any faster.
const GAP_MS = Number(process.env.MEME_CANDLE_GAP_MS || 7500);
// New positions wait for this, so it must stay a matter of minutes. Whatever is
// left over goes first next time, and can still read the same candles.
const MAX_READS = 20;

/**
 * Follow every open position and close the ones that hit a rule.
 *
 * Every price comes from the pool the position was opened in. Anybody can open
 * another pool for the same token, at any price they like.
 * @returns {Promise<{exits: {pos: object, reason: string}[], unmarked: number}>}
 */
export async function markBook(b, now = Date.now()) {
  const candles = new Map();
  const byCandles = b.open.filter(book.usesCandles).sort((x, y) => x.lastMarkedAt - y.lastMarkedAt);
  let failures = 0;
  for (const pos of byCandles.slice(0, MAX_READS)) {
    await new Promise((r) => setTimeout(r, GAP_MS));
    try {
      const list = await fetchCandles(pos, Math.min(now, pos.openedAt + book.RULES.maxHoldHours * HOUR));
      // The pool had trades before the entry, so an empty list is a failed read.
      if (list.length) candles.set(pos.key, list);
    } catch {
      if (++failures === 3) break; // it is refusing us, so asking more only makes that worse
    }
  }
  const exits = book.followCandles(b, candles, now);

  // The price at the time of the run is for trades opened under the first rules,
  // which always used it, and for those whose candles cannot be read for a day.
  const unread = b.open.filter((p) => !candles.has(p.key));
  const bySpot = unread.filter((p) => !book.usesCandles(p) || now - (p.followedAt ?? p.openedAt) > 24 * HOUR);
  const { prices, unmarked } = await fetchQuotes(bySpot);
  exits.push(...book.markToMarket(b, prices, now, bySpot));

  return { exits, unmarked: unread.length - bySpot.length + unmarked };
}
