/* What the page says about its own data. */

// The server knows the exchange's hours. The feed's own market state does not
// help here: it reports an index as trading at any time of day.
export function marketLabel(market) {
  if (typeof market?.usOpen !== "boolean") return "—";
  return market.usOpen ? "US market open" : "US market closed";
}
