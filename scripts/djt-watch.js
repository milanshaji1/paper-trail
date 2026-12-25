#!/usr/bin/env node
// The watcher. Fetch → dedupe → score → alert → persist.
//
//   node scripts/djt-watch.js --dry-run   # fetch and score, send nothing
//   node scripts/djt-watch.js --verbose   # show every post considered
//   node scripts/djt-watch.js             # live
//
// Designed to be run from a schedule, with hours between runs if need be. Exits
// non-zero only on a total failure — a single dead source is logged, not fatal.

// Load .env before anything reads process.env. Without this the watcher
// runs fine but silently never sends: GitHub Actions injects secrets as real
// environment variables, so the gap only ever shows up locally.
import "../lib/config.js";
import { fetchAll } from "../lib/djt/sources.js";
import { scorePost, marketSession, BAND_MEDIUM } from "../lib/djt/impact.js";
import { detectLaunch, confirmMarket } from "../lib/djt/launch.js";
import { repeatCheck, LOGGED_CHARS } from "../lib/djt/repeat.js";
import { cadence } from "../lib/djt/cadence.js";
import * as state from "../lib/djt/state.js";
import * as notify from "../lib/djt/notify.js";

const flags = new Set(process.argv.slice(2));
const DRY = flags.has("--dry-run");
const VERBOSE = flags.has("--verbose");

const log = (m) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);

const s = state.load();
state.recordRun(s, Date.now());
const bootstrap = state.isBootstrap(s);
log(`telegram: ${notify.configured() ? "configured" : "NOT configured — alerts will not be delivered"}`);

// Read the archive back to the last post an earlier run saw, if there is one.
const isSeen = (post) => !state.isNew(s, post);
const lastSeen = Math.max(...Object.entries(s.seen).filter(([id]) => id.startsWith("ts_")).map(([, ts]) => ts));
const { posts, meta, errors, unchanged, complete } = await fetchAll(s.meta, lastSeen > 0 ? { isSeen } : {});
s.meta = meta;

for (const e of errors) log(`⚠ ${e}`);
const oldest = Math.min(...posts.filter((p) => p.source === "truth_social").map((p) => p.ts));
if (!complete && oldest > lastSeen) {
  log(`⚠ posts are missing: ${((oldest - lastSeen) / 3.6e6).toFixed(1)} h before the oldest one fetched are not covered`);
}
if (!posts.length && !errors.length) {
  log(unchanged ? "the archive has not changed since the last run" : "no posts returned");
}

// The RSS feeds carry a rolling window that can span weeks. Without an age
// guard, any loss of state would fire a burst of three-week-old proclamations
// as if they had just happened.
const MAX_AGE_MS = Number(process.env.DJT_MAX_AGE_H || 48) * 3.6e6;

const unseen = posts.filter((p) => !isSeen(p));
const fresh = unseen.filter((p) => Date.now() - p.ts <= MAX_AGE_MS);
const stale = unseen.length - fresh.length;
log(
  `${posts.length} fetched · ${fresh.length} new` +
  `${stale ? ` · ${stale} skipped as stale (>${MAX_AGE_MS / 3.6e6}h)` : ""}` +
  `${unchanged ? " · archive unchanged" : ""}`
);

// First ever run: adopt the current window as history rather than firing a
// notification for every post in the backlog.
if (bootstrap) {
  state.markSeen(s, posts);
  s.recentTexts = posts.slice(0, 60).map((p) => p.text);
  s.lastRun = Date.now();
  if (!DRY) log(`bootstrapped with ${posts.length} posts — no alerts sent on first run`);
  state.prune(s);
  if (!DRY) state.save(s);
  process.exit(0);
}

const recentTexts = [...(s.recentTexts || [])];
const launches = [];
const alerts = [];

const logged = (a) => ({ ts: a.post.ts, text: a.post.text.slice(0, LOGGED_CHARS) });
const isRepeat = repeatCheck([...s.alerts, ...s.held.map(logged)]);
const start = (post) => post.text.replace(/\s+/g, " ").slice(0, 90);

// Oldest first. Runs can be hours apart, so a post and its repost often arrive
// together, and the later one has to be compared with the earlier one.
for (const post of [...fresh].reverse()) {
  const scored = scorePost(post, { recentTexts });
  const found = { post, session: post.dateOnly ? null : marketSession(post.ts), detectedAt: Date.now() };
  recentTexts.unshift(post.text);

  // A contract address or launchpad link in a presidential post is
  // categorically alert-worthy — it bypasses the scoring bands entirely, since
  // "My NEW Official Trump Meme is HERE" scores near zero on policy mechanisms.
  const launch = detectLaunch(post.text);
  if (launch.found) {
    log(`  [LAUNCH] ${launch.confidence} — ${launch.reasons.join(" | ")}`);
    if (isRepeat(post)) log(`  already alerted on this: ${start(post)}`);
    else launches.push({ ...found, launch });
    continue;
  }

  if (VERBOSE || scored.score >= BAND_MEDIUM) {
    log(`  [${String(scored.score).padStart(3)}] ${scored.band.padEnd(6)} ${post.sourceLabel} — ${start(post)}`);
  }
  if (scored.score < BAND_MEDIUM) continue;
  if (isRepeat(post)) log(`  already alerted on this: ${start(post)}`);
  else alerts.push({ ...found, scored });
}

/** The log entry for an alert, once it has been delivered or given up on. */
const entry = ({ post, session, detectedAt, launch, market, scored }, sent) => ({
  id: post.id, ts: post.ts, source: post.source, sourceLabel: post.sourceLabel, url: post.url,
  text: post.text.slice(0, LOGGED_CHARS), session, dateOnly: post.dateOnly, detectedAt, sent,
  ...(launch
    ? {
        score: 100, band: "high", kind: "launch",
        launch: { confidence: launch.confidence, addresses: launch.addresses, cashtags: launch.cashtags },
        market, why: launch.reasons,
        components: {}, named: [], bullish: [], bearish: [], mechanisms: [], direction: "n/a",
      }
    : {
        score: scored.score, band: scored.band, components: scored.components, named: scored.named,
        bullish: scored.bullish, bearish: scored.bearish, mechanisms: scored.mechanisms,
        direction: scored.direction, why: scored.why,
      }),
});

// Launches first, then in the order he posted, starting with whatever the last
// run could not deliver. Held alerts are kept whole in the state: the post may
// have dropped out of the part of the archive this run read, and scoring it a
// second time would count it as a repeat of itself.
const queue = [...s.held, ...launches, ...alerts]
  .sort((a, b) => Boolean(b.launch) - Boolean(a.launch) || a.post.ts - b.post.ts);
const held = [];
let sent = 0;
let failures = 0;

for (const a of queue) {
  if (a.launch) {
    // Best-effort market confirmation; never blocks or gates the alert.
    a.market = a.launch.addresses.length
      ? await confirmMarket(a.launch.addresses[0]).catch(() => ({ live: false }))
      : { live: false };
  }
  if (DRY) {
    process.stdout.write(`\n--- would send ---\n${a.launch ? notify.formatLaunchAlert(a) : notify.formatAlert(a)}\n`);
    continue;
  }

  // Three failures mean Telegram is down. Waiting for a timeout on each of the
  // others could use up the whole run.
  const r = failures < 3
    ? await (a.launch ? notify.sendLaunchAlert(a) : notify.sendAlert(a))
    : { sent: false, reason: "not tried, Telegram is down", retryable: true };
  if (r.sent) sent++;
  else log(`⚠ send failed: ${r.reason}`);
  if (r.retryable) {
    failures++;
    // A brief outage must not cost us the alert, and a long one must not leave
    // it waiting for ever.
    if (Date.now() - a.post.ts <= MAX_AGE_MS) { held.push(a); continue; }
  }
  state.recordAlert(s, entry(a, r.sent));
}

log(
  `${launches.length} launch · ${alerts.length} alert-worthy · ${DRY ? "0 sent (dry run)" : `${sent} sent`}` +
  `${held.length ? ` · ${held.length} held for the next run` : ""}`
);

if (!DRY) {
  state.markSeen(s, posts);
  s.held = held;
  s.recentTexts = recentTexts.filter(Boolean).slice(0, 60);
  s.lastRun = Date.now();
  s.stats = {
    lastFetched: posts.length,
    lastNew: fresh.length,
    lastAlerts: alerts.length,
    lastLaunches: launches.length,
    held: held.length,
    cadence: cadence(s.runs),
    errors,
    telegram: notify.configured() ? "configured" : "not configured",
  };
  state.prune(s);
  log(`state → ${state.save(s)}`);
}

// Every source down is a real failure worth a red run in Actions.
if (errors.length === 3) process.exit(1);
