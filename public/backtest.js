/* The backtest panel. A handful of stocks can land far above or far below SPY
   by luck, so the median and the range over many samples come first and the
   figures of a single sample come after them. */

import { cls, fmtDate, fmtPct } from "./format.js";
import { escHtml, num } from "./safe.js";

const known = (value) => typeof value === "number";
const tile = (label, value, attrs = 'class="v"') => `<div class="m-stat"><div class="k">${label}</div><div ${attrs}>${value}</div></div>`;

// The difference between two returns is counted in percentage points.
function gap(points) {
  const size = Math.abs(points).toFixed(1);
  if (size === "0.0") return "level with SPY";
  return `${size} points ${points > 0 ? "ahead of" : "behind"} SPY`;
}

function headline({ samples, metrics }, vsSpy) {
  const result = known(vsSpy) ? gap(vsSpy) : `${fmtPct(samples ? samples.medianReturnPct : metrics.totalReturnPct)} return`;
  if (!samples) return `Quick check: ${result}`;
  return `Quick check: the median of ${num(samples.count)} samples ${known(vsSpy) ? `finished ${result}` : `was a ${result}`}`;
}

function range(samples) {
  if (!known(samples?.minVsSpyPct) || !known(samples.maxVsSpyPct)) return "";
  return `They ran from ${gap(samples.minVsSpyPct)} to ${gap(samples.maxVsSpyPct)}, and ${num(samples.beat)} of ${num(samples.count)} beat it.`;
}

function sampling({ samples, universe }) {
  return samples
    ? `Each sample is ${num(samples.size)} stocks drawn at random from a pool of ${num(samples.pool)} (seed ${num(samples.seed)}). The samples share stocks, so the real spread is wider, and another day's pool can give the opposite answer.`
    : `This is one sample of ${num(universe)} stocks. Another ${num(universe)} could give a different answer.`;
}

export function backtestHtml(r, chart) {
  const warning = r.warning ? `<p class="bt-warn">${escHtml(r.warning)}</p>` : "";
  if (!r.days) return warning;

  const m = r.metrics;
  const vsSpy = r.samples ? r.samples.medianVsSpyPct : r.vsBenchmarkPct;
  const share = (value, digits) => (known(value) ? `${(value * 100).toFixed(digits)}%` : "—");
  const average = (value) => (known(value) ? `${value > 0 ? "+" : ""}${value.toFixed(1)}%` : "—");
  return `${warning}
    <div class="bt-verdict">
      ${headline(r, vsSpy)}
      <span class="hint">${range(r.samples)}</span>
      <span class="hint">${sampling(r)} ${num(r.days)} trading days, ${escHtml(r.risk)} risk${r.cached ? ", cached" : ""}.</span>
    </div>
    ${r.samples ? `<div class="an-section-label">One of the ${num(r.samples.count)} samples in detail</div>` : ""}
    <div class="m-stats" style="margin-top:12px">
      ${tile("Strategy return", fmtPct(m.totalReturnPct), `class="v ${cls(m.totalReturnPct)}"`)}
      ${tile("SPY buy &amp; hold", fmtPct(r.benchmark?.returnPct), `class="v ${cls(r.benchmark?.returnPct)}"`)}
      ${tile("Trades", num(m.trades))}
      ${tile("Win rate", share(m.winRate, 0))}
      ${tile("Avg win / loss", `<span class="up">${average(m.avgWinPct)}</span> / <span class="down">${average(m.avgLossPct)}</span>`, 'class="v" style="font-size:12px"')}
      ${tile("Profit factor", known(m.profitFactor) ? m.profitFactor.toFixed(2) : "—")}
      ${tile("Max drawdown", m.maxDrawdown ? `-${share(m.maxDrawdown, 1)}` : "—", 'class="v down"')}
      ${tile("Period", `${fmtDate(r.from)} → ${fmtDate(r.to)}`, 'class="v" style="font-size:11px"')}
    </div>
    ${chart ? `<div class="paper-chart" style="margin-top:12px">${chart}</div>` : ""}
    <p class="cat-note">Survivorship bias applies: the stocks come from today's scan list, so companies that failed and were delisted are missing. That flatters the result.</p>`;
}
