// The documents quote results, rules and file names. These tests fail when a quote
// no longer matches the results file or the code it was taken from.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RISK_PROFILES } from "../lib/paper.js";
import { RULES } from "../lib/meme/book.js";
import { BANDS } from "../lib/meme/momentum.js";
import { LIMITS } from "../lib/meme/safety.js";
import { scorePost } from "../lib/djt/impact.js";
import { explain } from "../lib/djt/explain.js";

const at = (file) => new URL(`../${file}`, import.meta.url);
const read = (file) => fs.readFileSync(at(file), "utf8").replace(/\s+/g, " ");
const results = (name) => JSON.parse(fs.readFileSync(at(`docs/results/${name}.json`), "utf8"));
const contains = (text, ...parts) => {
  for (const part of parts) assert.ok(text.includes(part), `not in the text: ${part}`);
};

const plain = (n) => `${n.toFixed(1)}%`;
const signed = (n) => (n < 0 ? "-" : "+") + plain(Math.abs(n));
const day = (iso) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const DOCS = ["README.md", "docs/autopilot.md", "docs/watchers.md"];

test("the README's autopilot results are the ones in docs/results/breakout.json", () => {
  const { rules, spy, stocks, period } = results("breakout");
  const readme = read("README.md");
  for (const { risk, groups, wholeList } of rules.filter((r) => r.stop === "trail")) {
    const name = risk[0].toUpperCase() + risk.slice(1);
    contains(readme, `| ${name} | ${signed(groups.returnPct.median)} | ${plain(groups.maxDrawdownPct.median)} | ${groups.beatSpy} of ${groups.count} | ${signed(wholeList.returnPct)} |`);
    contains(readme, `into ${groups.count} groups`);
  }
  const high = rules.find((r) => r.risk === "high" && r.stop === "trail").groups;
  contains(readme, `${high.beatSpy} of ${high.count} random groups beat SPY`);
  contains(readme, `| SPY, bought and held | ${signed(spy.returnPct)} | ${plain(spy.maxDrawdownPct)} |`);
  contains(readme, `${stocks.length.toLocaleString("en-US")} stocks`, `from ${day(period.from)} to ${day(period.to)}`);
});

test("the README's momentum results are the ones in docs/results/momentum.json", () => {
  const { tests, spy, period } = results("momentum");
  const readme = read("README.md");
  const [, knownEarly, fromJoining] = tests;
  const row = ({ cagrPct, maxDrawdownPct }) => `| ${plain(cagrPct)} | ${Math.round(maxDrawdownPct)}% |`;
  const middle = ({ wholeList: w }) => ({ cagrPct: w.cagrPct.median, maxDrawdownPct: w.maxDrawdownPct.median });
  contains(readme, `as if known in 2018 ${row(middle(knownEarly))}`, `from the day it joined the index ${row(middle(fromJoining))}`, `| SPY, bought and held ${row(spy)}`);
  contains(readme, `from ${day(period.from)} to ${day(period.to)}`);
  const { count, beatSpy, cagrPct } = fromJoining.groups;
  contains(readme, `${count} random groups`, `${plain(cagrPct.median)} a year`, `${beatSpy} of them beat SPY`);
});

test("the autopilot's rules are described as the code has them", () => {
  const doc = read("docs/autopilot.md");
  const row = (label, show) => contains(doc, `| ${label} | ${["low", "medium", "high"].map((r) => show(RISK_PROFILES[r])).join(" | ")} |`);
  row("Lowest rating it buys", (p) => p.minRating);
  row("Size of a position", (p) => `${Math.round(p.pct * 100)}%`);
  row("Most positions", (p) => p.maxPositions);
  row("Most coins", (p) => p.maxCrypto);
  row("Skips a stock that reports within", (p) => (p.skipEarningsDays ? `${p.skipEarningsDays} days` : "never"));
});

test("the radar's rules are described as the code has them", () => {
  const doc = read("docs/watchers.md");
  contains(doc, `${BANDS.medium} points`, `${BANDS.high} points`);
  contains(doc, `falls ${-RULES.stopPct}%`, `rises ${RULES.targetPct}%`, `after ${RULES.maxHoldHours} hours`, `${RULES.costPctPerSide}% on each side`);
  contains(doc, `$${LIMITS.minLiquidityUsd.toLocaleString("en-US")}`, `${LIMITS.minHolders} holders`, `${LIMITS.maxTop10Pct}%`);
});

test("the example alert is what the watcher says about that post", () => {
  const doc = read("docs/watchers.md").replaceAll("> ", "");
  const [, text, says] = doc.match(/A post that says "([^"]+)" reads: (.+?) When the wording/);
  const post = { text, source: "truth_social", sourceLabel: "Truth Social" };
  assert.equal(says, explain(post, scorePost(post)));
});

test("every file, command and setting the documents name exists", () => {
  const { scripts, version, engines } = JSON.parse(fs.readFileSync(at("package.json"), "utf8"));
  const code = ["server.js", "lib/config.js", "lib/finnhub.js", "lib/fred.js", "lib/crypto.js"].map(read).join(" ");
  for (const doc of DOCS) {
    const text = read(doc);
    const folder = doc.includes("/") ? doc.slice(0, doc.lastIndexOf("/") + 1) : "";
    for (const [, target] of text.matchAll(/\]\((?!https?:|#)([^)#]+)/g)) assert.ok(fs.existsSync(new URL(target, at(folder || "./"))), `${doc} links to ${target}`);
    for (const [, path] of text.matchAll(/`((?:lib|scripts|docs|public|test)\/[\w./-]*)`/g)) assert.ok(fs.existsSync(at(path)), `${doc} names ${path}`);
    for (const [, path] of text.matchAll(/node (scripts\/[\w.-]+)/g)) assert.ok(fs.existsSync(at(path)), `${doc} runs ${path}`);
    for (const [, name] of text.matchAll(/npm run ([\w:]+)/g)) assert.ok(scripts[name], `${doc} runs npm run ${name}`);
  }
  const example = read(".env.example");
  for (const [, setting] of read("README.md").matchAll(/\| `([A-Z_]+)` \|/g)) {
    assert.ok(code.includes(`process.env.${setting}`), `nothing reads ${setting}`);
    assert.ok(example.includes(`${setting}=`), `${setting} is not in .env.example`);
  }
  contains(read("README.md"), `${engines.node.replace(/\D/g, "")} or later`);
  contains(read("CHANGELOG.md"), `## ${version} `);
});
