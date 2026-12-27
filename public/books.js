/* What the simulated books show beside their own figures: the index over the
   same period, the results under older and newer rules, trades that are left
   out, and holdings that the engine did not choose. A field the server leaves
   out shows as a dash, or not at all. */

import { cls, fmtDate, fmtNum, fmtPct, fmtPrice } from "./format.js";
import { escHtml, num } from "./safe.js";

const MINUTE = 6e4, DAY = 864e5;
const FEE_RATE = 0.001; // the books charge 0.1% a side

const paragraphs = (notes) => notes.map((note) => `<p class="cat-note">${note}</p>`).join("");
const closedTrades = (count) => `${num(count)} closed trade${count === 1 ? "" : "s"}`;

export function benchmarkTile(benchmark) {
  const label = benchmark ? `SPY since ${fmtDate(benchmark.since)}` : "SPY buy &amp; hold";
  return `<div class="m-stat"><div class="k">${label}</div><div class="v ${cls(benchmark?.returnPct)}">${fmtPct(benchmark?.returnPct)}</div></div>`;
}

// What a book did under one version of its rules.
const resultUnder = ({ version, returnPct, trades, winRate }) =>
  `Version ${num(version)}: ${fmtPct(returnPct)} return, ${closedTrades(trades)}${winRate == null ? "" : `, ${num(Math.round(winRate * 100))}% won`}.`;

export function bookNotes({ rules, benchmark, createdAt }) {
  const notes = [];
  if (benchmark && benchmark.since - createdAt > DAY) {
    notes.push(`SPY is only recorded from ${fmtDate(benchmark.since)}, and this book started on ${fmtDate(createdAt)}. The two returns cover different periods.`);
  }
  if (rules && rules.since - createdAt > MINUTE) { // a new book notes its first rules a moment after it starts
    notes.push(`The rules of this book changed on ${fmtDate(rules.since)} (version ${num(rules.version)}). ${escHtml(rules.note)} Trades before that date followed the old rules.`);
  } else if (rules) {
    notes.push(`Rules version ${num(rules.version)}. ${escHtml(rules.note)}`);
  }
  if (rules?.history?.length > 1) notes.push(rules.history.map(resultUnder).join(" "));
  return paragraphs(notes);
}

// The radar's scorecard covers one version of its rules, and leaves out trades
// whose recorded price was not real.
export function radarNotes({ rules, byRules, excluded }) {
  const notes = [];
  if (rules?.version) notes.push(`These figures are for trades opened under version ${num(rules.version)} of the rules. ${escHtml(rules.note)}`);
  for (const other of (byRules || []).filter(({ version }) => version !== rules?.version)) {
    const results = other.winRate == null ? "" : `, ${num(other.winRate)}% won, median ${fmtPct(other.medianReturnPct)}`;
    notes.push(`Version ${num(other.version)} is counted apart${other.since ? `, since ${fmtDate(other.since)}` : ""}: ${closedTrades(other.closedCount)}${results}. ${escHtml(other.note)}`);
  }
  for (const { symbol, netPct, why } of excluded || []) {
    notes.push(`Left out of the figures: ${escHtml(symbol)} at ${fmtPct(netPct)}. ${escHtml(why)}`);
  }
  return paragraphs(notes);
}

// The published backtests (docs/results), which cover far more stocks than the
// quick one that the page can run.
export const autopilotStudyNote = (s) => (s
  ? `<p class="paper-note">Full test at ${escHtml(s.risk)} risk, ${escHtml(s.from)} to ${escHtml(s.to)}: ${fmtNum(s.stocks, 0)} stocks dealt at random into ${num(s.groups)} groups. The middle group returned ${fmtPct(s.medianPct)} and SPY returned ${fmtPct(s.spyPct)}. ${num(s.beatSpy)} of the ${num(s.groups)} groups beat SPY. Go by this result: the quick check uses far fewer stocks, and luck can put it on either side of SPY.</p>`
  : "");

export const momentumStudyNote = (s) => (s
  ? `<p class="paper-note">Backtest, ${escHtml(s.from)} to ${escHtml(s.to)}: on today's S&amp;P 500 the rule returned ${fmtNum(s.knownEarlyCagrPct, 1)}% a year, but many of those companies only joined the index after they had soared. Counting each one from the day it joined, it returned ${fmtNum(s.fromJoiningCagrPct, 1)}% a year with a worst fall of ${fmtNum(s.worstFallPct, 0)}%. SPY returned ${fmtNum(s.spyCagrPct, 1)}% a year with a worst fall of ${fmtNum(s.spyWorstFallPct, 0)}%. Companies that were dropped from the index are missing, which still flatters the rule.</p>`
  : "");

export function earningsNote(earnings) {
  if (earnings === "unavailable") return "Earnings dates unavailable, so the low and medium settings cannot check for upcoming reports.";
  if (earnings === "partial") return "Earnings dates could not be loaded for some stocks. The low and medium settings do not buy them until the dates are known.";
  return "";
}

// Profit so far, after the cost of selling.
export const holdingPnlPct = (holding) =>
  holding.lastPrice == null ? null : ((holding.qty * holding.lastPrice * (1 - FEE_RATE) - holding.cost) / holding.cost) * 100;

export function pinnedBlock({ positions, pinned }) {
  const held = (positions || []).filter((holding) => holding.manual);
  if (!held.length) return "";
  const total = pinned
    ? `<p class="paper-note">${num(pinned.count)} holding${pinned.count === 1 ? "" : "s"}, cost $${fmtNum(pinned.cost)}, now worth $${fmtNum(pinned.value)} (<span class="${cls(pinned.pnl)}">${fmtPct(pinned.pnlPct)}</span>). They count towards equity and cash, but not towards the total return, win rate or drawdown above.</p>`
    : "";
  return `
    <div class="an-section-label">Pinned holdings <span class="hint">: chosen by hand, not by the autopilot</span></div>
    ${total}
    <div class="table-wrap"><table class="ticker-table">
      <thead><tr><th class="left">Symbol</th><th>Entry</th><th>Now</th><th>P&amp;L</th><th class="left">Why</th><th></th></tr></thead>
      <tbody>${held.map((x) => {
        const pnlPct = x.lastPrice == null ? null : (x.qty * x.lastPrice / x.cost - 1) * 100; // like the total above
        return `<tr data-sym="${escHtml(x.symbol)}">
        <td class="left"><div class="sym-cell"><span class="sym">${escHtml(x.symbol)}</span><span class="nm">${escHtml(x.name)}</span></div></td>
        <td class="num">$${fmtPrice(x.entryPrice)}</td>
        <td class="num">$${fmtPrice(x.lastPrice)}</td>
        <td class="num"><span class="pill ${cls(pnlPct)}">${fmtPct(pnlPct)}</span></td>
        <td class="left paper-why">${escHtml(x.reason)}</td>
        <td><button class="danger-btn close-btn" data-close="${escHtml(x.symbol)}" aria-label="Close ${escHtml(x.symbol)}">Close</button></td>
      </tr>`;
      }).join("")}</tbody>
    </table></div>`;
}
