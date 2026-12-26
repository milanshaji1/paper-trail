#!/usr/bin/env node
// How often GitHub really starts the Watch workflow, from its public run history.
//
//   node scripts/watch-cadence.js                    # the last 30 days
//   node scripts/watch-cadence.js --since=2026-08-01 # month by month from then
//   node scripts/watch-cadence.js --runs=FILE        # from a list saved earlier
//
// Needs no key. GitHub allows 60 requests an hour, and each one covers 100 runs.

import fs from "node:fs";
import { cadence } from "../lib/djt/cadence.js";

const REPO = process.env.DJT_FEED_REPO || "milanshaji1/paper-trail";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const since = args.since ? Date.parse(args.since) : Date.now() - 30 * 864e5;
if (Number.isNaN(since)) throw new Error("--since must be a date, such as 2026-12-01");

async function fetchRuns() {
  const runs = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/watch.yml/runs?per_page=100&page=${page}`, {
      headers: { "User-Agent": "paper-trail" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    const { workflow_runs: newest } = await res.json();
    runs.push(...newest);
    if (newest.length < 100 || Date.parse(newest.at(-1).run_started_at) < since) return runs;
  }
}

const times = (args.runs ? JSON.parse(fs.readFileSync(args.runs, "utf8")) : await fetchRuns())
  .filter((r) => r.conclusion === "success")
  .map((r) => Date.parse(r.run_started_at))
  .filter((t) => t >= since)
  .sort((a, b) => a - b);

const hours = (minutes) => `${(minutes / 60).toFixed(1)} h`;
const row = (...cells) => console.log(cells.map((c, i) => String(c)[i ? "padStart" : "padEnd"](i ? 12 : 26)).join(""));
const report = (label, list) => {
  const c = cadence(list);
  if (c) row(label, c.runs, c.perDay, hours(c.medianGapMin), hours(c.longestGapMin));
};

if (!cadence(times)) {
  console.log("fewer than two finished runs in that period");
  process.exit(0);
}
const date = (t) => new Date(t).toISOString().slice(0, 10);
row("finished runs", "runs", "a day", "median gap", "longest gap");
const months = [...new Set(times.map((t) => date(t).slice(0, 7)))];
if (months.length > 1) for (const m of months) report(m, times.filter((t) => date(t).startsWith(m)));
report(`${date(times[0])} to ${date(times.at(-1))}`, times);
