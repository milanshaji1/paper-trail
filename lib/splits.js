// Stock splits. A 10-for-1 split cuts the price to a tenth and gives each holder
// ten times the shares. A book that only looks at prices books a 90% loss.
//
// CNBC restates its past closes for a split before New York opens on the day. So
// each holding remembers one dated close, and compares it with what CNBC now says
// the same day closed at. If that number has changed, the stock has split.

// Gaps inside this band are ordinary daily moves or rounding, never a split.
const ordinary = (gap) => gap > 0.85 && gap < 1.18;

// Ratios are almost always a whole number or one over it, so 2.998 means 3.
function tidy(gap) {
  const whole = gap >= 1 ? Math.round(gap) : 1 / Math.round(1 / gap);
  return Math.abs(gap / whole - 1) < 0.02 ? whole : gap;
}

// New shares for each old one: 1 when there was no split, and null when only a
// price chart can tell. `saved` and `now` are { date, close }. `bars` is a list of
// [date, close] pairs, on either the old or the new price scale.
export function splitRatio(saved, now, bars = []) {
  const gap = saved.close / now.close;
  if (ordinary(gap)) return 1;

  if (!saved.date || !now.date) {
    // Two undated prices. Only a clean ratio from 2 to 50, or one over it, counts.
    const ratio = tidy(gap);
    const whole = Math.round(Math.max(ratio, 1 / ratio));
    return whole <= 50 && Math.abs(Math.max(ratio, 1 / ratio) - whole) < 1e-9 ? ratio : 1;
  }
  if (saved.date === now.date) return tidy(gap);

  // Different days, so the gap may be a real move. The chart holds both days on one
  // scale: take its move out, and whatever is left is the split.
  const closes = new Map(bars);
  const then = closes.get(saved.date), latest = closes.get(now.date);
  if (!then || !latest) return null;
  const left = gap * (latest / then);
  return ordinary(left) ? 1 : tidy(left);
}

function ratioFor(pos, quote, bars) {
  if (pos.seen && quote.lastClose) return splitRatio(pos.seen, quote.lastClose, bars);
  // No dates on one side. If the price has not jumped there is nothing to explain.
  const last = pos.localPrice ?? pos.lastPrice;
  if (!(last > 0) || !(quote.prevClose > 0) || ordinary(last / quote.price)) return 1;
  return splitRatio({ close: last }, { close: quote.prevClose });
}

// Brings a holding up to date with any split since it was last priced. Returns the
// ratio, or null when the holding must be left alone until a chart settles it.
export function settleSplit(pos, quote, bars) {
  const ratio = ratioFor(pos, quote, bars);
  if (ratio == null) return null;
  if (ratio !== 1) {
    pos.qty *= ratio;
    for (const field of ["entryPrice", "lastPrice", "localPrice", "stop"]) {
      if (pos[field] != null) pos[field] /= ratio;
    }
  }
  if (quote.lastClose) pos.seen = quote.lastClose;
  return ratio;
}

// True for a holding that needs its price chart before it can be priced again.
export const isDoubtful = (pos, quote) => quote?.price != null && ratioFor(pos, quote) == null;
