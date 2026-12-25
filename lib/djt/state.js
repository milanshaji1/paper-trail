// Watcher state: what we've already seen, what we alerted on, which alerts are
// still waiting for Telegram, and the date of the archive we last read.
//
// In GitHub Actions this file lives on the `djt-data` branch, which is also
// what the dashboard reads. The log holds every alert with `sent`, because an
// alert can be found and still not reach the phone.

import fs from "node:fs";
import path from "node:path";

const DIR = process.env.DJT_STATE_DIR || path.join(process.cwd(), "data");
const FILE = path.join(DIR, "djt-state.json");

const EMPTY = { version: 1, meta: {}, seen: {}, alerts: [], held: [], runs: [], lastRun: null, stats: {} };

export function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { ...EMPTY, ...raw };
  } catch {
    return structuredClone(EMPTY);
  }
}

export function save(state) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
  return FILE;
}

export const statePath = () => FILE;

/** First run has no history — treat everything as seen so we don't alert on a backlog. */
export const isBootstrap = (state) => Object.keys(state.seen).length === 0;

export function markSeen(state, posts) {
  for (const p of posts) state.seen[p.id] = p.ts;
}

export const isNew = (state, post) => !(post.id in state.seen);

export function recordAlert(state, entry) {
  // Newest post first. An alert that had to wait can be older than the last one logged.
  const at = state.alerts.findIndex((a) => a.ts <= entry.ts);
  state.alerts.splice(at < 0 ? state.alerts.length : at, 0, entry);
  state.alerts = state.alerts.slice(0, 300);
}

/** Remember when runs started, for up to 30 days, to measure how often they really come. */
export function recordRun(state, start) {
  state.runs = [...state.runs, start].filter((t) => t > start - 30 * 864e5).slice(-3000);
}

/** Keep the file bounded: 90 days of ids, 300 alerts. */
export function prune(state, days = 90) {
  const cutoff = Date.now() - days * 864e5;
  for (const [id, ts] of Object.entries(state.seen)) {
    if (ts < cutoff) delete state.seen[id];
  }
  state.alerts = state.alerts.filter((a) => a.ts >= cutoff);
  return state;
}
