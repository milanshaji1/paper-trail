// What the two paper books share: their file, their equity history, their worst fall,
// the rules they ran under and the comparison with SPY. The forward record takes
// months to build, so nothing here may lose it.

import fs from "node:fs";
import path from "node:path";
import { lastFinishedSession } from "./session.js";

const HOUR = 36e5, DAY = 864e5;

// paper.json -> paper.backup-2026-12-28T16-00-03-123Z.json, in the same folder.
function besides(file, word) {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}.${word}-${new Date().toISOString().replace(/[:.]/g, "-")}${ext}`);
}

// Reads a saved book, or returns null to start a new one. A damaged file is set
// aside and never overwritten, because its record may still be rescued by hand.
export function loadBook(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    const whole = Number.isFinite(state?.cash) && ["positions", "closed", "equityHistory"].every((k) => Array.isArray(state[k]));
    if (!whole) throw new Error("parts of the book are missing");
    return state;
  } catch (err) {
    const aside = besides(file, "corrupt");
    fs.renameSync(file, aside);
    console.error(`${path.basename(file)} is damaged (${err.message}). It was kept as ${path.basename(aside)}, and a new book was started.`);
    return null;
  }
}

export function saveBook(file, state) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error(`${path.basename(file)} could not be saved: ${err.message}`);
  }
}

// Called before a reset. It throws if no copy can be made, so the reset stops.
export function backUpBook(file, state) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(besides(file, "backup"), JSON.stringify(state));
}

// The highest equity so far and the worst fall from it, as a share of that peak. They
// are kept as running values because the history below is thinned as it ages.
export function trackDrawdown(state, equity) {
  if (state.peak == null) {
    // A new book, or one saved before the peak was kept: start from its history.
    state.peak = state.startingCash;
    state.maxDrawdown = 0;
    for (const p of state.equityHistory) trackDrawdown(state, p.equity);
    // That history counts pinned holdings, and the equity tracked from here does not.
    if (state.positions.some((p) => p.manual)) state.peak = state.startingCash;
  }
  state.peak = Math.max(state.peak, equity);
  state.maxDrawdown = Math.max(state.maxDrawdown, (state.peak - equity) / state.peak);
}

// Follows SPY's price, to show whether the book beats simply holding an index fund. A
// new book starts at the first price it sees. An older one has to be given SPY's past
// closes, because today's price is not where it began.
const isNew = (state, now) => now - state.createdAt < HOUR;
export function trackSpy(state, price, now) {
  if (!(price > 0)) return;
  state.spy ??= {};
  if (state.spy.start == null && isNew(state, now)) Object.assign(state.spy, { start: price, since: now });
  state.spy.last = price;
}
export const needsSpyStart = (state, now = Date.now()) => state.spy?.start == null && !isNew(state, now);

// `closes` are SPY's [date, close] pairs. The start is its last close before the book began.
export function startSpy(state, closes) {
  const day = lastFinishedSession(state.createdAt);
  const start = closes.filter(([date]) => date <= day).at(-1)?.[1];
  if (start > 0) state.spy = { ...state.spy, start, since: state.createdAt };
}

// Neither side counts dividends.
export function benchmarkOf({ spy }) {
  if (!spy?.start || !spy.last) return null;
  return { symbol: "SPY", returnPct: (spy.last / spy.start - 1) * 100, since: spy.since };
}

// Notes when a new version of the rules takes over, and the equity it starts with. A
// book or trade saved without a version was made under version 1.
export function noteRules(state, version, equity) {
  state.rules ??= [{ version: 1, since: state.createdAt, equity: state.startingCash }];
  if (state.rules.at(-1)?.version !== version) state.rules.push({ version, since: Date.now(), equity });
}

// Results under different rules answer different questions, so they are never added
// together. A trade belongs to the rules that opened it.
export function rulesReport(state, note, closed, equity) {
  const history = state.rules.map(({ version, since, equity: start }, i) => {
    const trades = closed.filter((t) => (t.rules ?? 1) === version);
    return {
      version, since, trades: trades.length,
      winRate: trades.length ? trades.filter((t) => t.pnl > 0).length / trades.length : null,
      returnPct: ((state.rules[i + 1]?.equity ?? equity) / start - 1) * 100,
    };
  });
  const { version, since } = state.rules.at(-1);
  return { version, since, note, history };
}

// Adds a point when `gap` has passed since the last one, or equity moved by more than
// the share `jump`. A long history is thinned to one point an hour after a day, and
// one point a day after a week.
export function recordEquity(state, equity, now, { gap, jump }) {
  const last = state.equityHistory.at(-1);
  if (last && now - last.t < gap && Math.abs(equity - last.equity) / (last.equity || 1) <= jump) return;
  state.equityHistory.push({ t: now, equity });
  if (state.equityHistory.length <= 2000) return;
  state.equityHistory = lastOfEach(state.equityHistory, ({ t }) => {
    if (now - t < DAY) return t;
    return now - t < 7 * DAY ? `hour ${Math.floor(t / HOUR)}` : `day ${Math.floor(t / DAY)}`;
  });
}

// At most `max` points, spread evenly over time. The first and the last always stay.
export function chartPoints(history, max = 300) {
  if (history.length <= max) return history;
  const [first] = history;
  const step = (history.at(-1).t - first.t) / (max - 2);
  return [first, ...lastOfEach(history.slice(1), ({ t }) => Math.floor((t - first.t) / step))];
}

function lastOfEach(points, bucket) {
  const kept = new Map();
  for (const p of points) kept.set(bucket(p), p);
  return [...kept.values()];
}
