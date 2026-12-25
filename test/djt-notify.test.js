import test from "node:test";
import assert from "node:assert/strict";
import { scorePost, marketSession } from "../lib/djt/impact.js";
import { detectLaunch } from "../lib/djt/launch.js";
import { formatAlert, formatLaunchAlert } from "../lib/djt/notify.js";

const NOW = Date.parse("2026-12-10T18:00:00Z");
const HOUR = 3.6e6;
const post = (over = {}) => ({
  id: "ts_1", source: "truth_social", sourceLabel: "Truth Social", url: "https://truthsocial.com/x",
  ts: NOW - 12 * 60_000, text: "I am imposing a 25% Tariff on all STEEL coming into the United States.", ...over,
});
const alert = (p) => formatAlert({ post: p, scored: scorePost(p), session: p.dateOnly ? null : marketSession(p.ts), now: NOW });
const firstLine = (message) => message.split("\n")[0];

test("an alert says how old the post is", () => {
  assert.match(firstLine(alert(post())), /posted 12 min ago/);
  assert.doesNotMatch(alert(post()), /Late/);
});

test("an alert that is over an hour late says so before anything else", () => {
  const line = firstLine(alert(post({ ts: NOW - 9 * HOUR })));
  assert.match(line, /Late: posted 9\.0 h ago/);
  assert.ok(line.indexOf("Late") < line.indexOf("IMPACT"), line);
});

test("a launch alert gives its own measured delay, not a fixed one", () => {
  const p = post({ ts: NOW - 9 * HOUR, text: "My Official Coin is HERE! Buy $TRUMP now." });
  const m = formatLaunchAlert({ post: p, launch: detectLaunch(p.text), session: "overnight", market: { live: false }, now: NOW });
  assert.match(firstLine(m), /Late: posted 9\.0 h ago/);
  assert.match(m, /9\.0 h behind the post/);
  assert.doesNotMatch(m, /5.20 min/);
});

test("a Federal Register item shows its date, and no time of day it does not have", () => {
  // The register publishes a date only. 14:00 UTC is ours, for sorting.
  const m = alert(post({ source: "federal_register", sourceLabel: "Federal Register", dateOnly: true, ts: Date.parse("2026-12-03T14:00:00Z") }));
  assert.match(m, /published 3 December/);
  assert.doesNotMatch(m, /pre-market|market hours|after-hours|overnight| ago|Late|null/);
});

test("an unclear post shows neither a helped nor a hurt side", () => {
  const m = alert(post({ text: "The tariff situation with steel, cars and China is complicated and has many angles." }));
  assert.match(m, /unclear/);
  assert.doesNotMatch(m, /Helps:|Hurts:|tailwind|headwind/);
});

test("a direction with no company names says who it is about", () => {
  const m = alert(post({ text: "Oil prices have dropped to $50 a barrel, effective immediately!" }));
  assert.match(m, /Oil price · bearish for oil producers/);
});
