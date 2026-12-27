/* Numbers and times as the page shows them. A value that is not a number comes
   out as a dash, never as itself, so the result is safe to write as HTML. */

const toNumber = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function fmtNum(v, d = 2) {
  const n = toNumber(v);
  return n === null ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtPrice(v) {
  const abs = Math.abs(toNumber(v) ?? 0);
  return fmtNum(v, abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6);
}

export function fmtPct(v) {
  const n = toNumber(v);
  return n === null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

export function fmtCompact(v) {
  const n = toNumber(v);
  if (n === null) return "—";
  const a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(2) + "T";
  if (a >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}

export function fmtDate(ms) {
  const n = toNumber(ms);
  return n === null ? "—" : `<span class="date">${new Date(n).toISOString().slice(0, 10)}</span>`;
}

export function cls(v) {
  const n = toNumber(v);
  return n === null ? "" : n >= 0 ? "up" : "down";
}

export function ago(ts) {
  if (!toNumber(ts)) return "—";
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
