/* What the page says about its own data. */
import { ago } from "./format.js";

// The server knows the exchange's hours. The feed's own market state does not
// help here: it reports an index as trading at any time of day.
export function marketLabel(market) {
  if (typeof market?.usOpen !== "boolean") return "—";
  return market.usOpen ? "US market open" : "US market closed";
}

// The line beside a watcher's title. The server keeps the last data it loaded,
// so a failing refresh can sit next to figures that are still worth reading.
export function feedLine({ updatedAt, origin }, status, watcher) {
  if (updatedAt) {
    return `updated ${ago(updatedAt)} · ${origin === "github" ? "cloud watcher" : origin}${status === "error" ? " · refresh failing" : ""}`;
  }
  if (status === "error") return "could not be loaded";
  if (status === "pending") return "loading…";
  return `${watcher} has not run yet`;
}

// A feed that never loaded says nothing about what the watcher found, so its
// empty lists need another explanation than "nothing found".
export function notLoaded({ updatedAt }, status) {
  if (updatedAt) return "";
  if (status === "error") return "Could not load this feed. The server will try again.";
  return status === "pending" ? "Loading…" : "";
}
