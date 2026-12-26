// The page quotes the published backtests, so its figures must be the files' own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { autopilotStudy, momentumStudy } from "../lib/studies.js";
import { RISK_PROFILES } from "../lib/paper.js";

const results = (name) => JSON.parse(fs.readFileSync(new URL(`../docs/results/${name}.json`, import.meta.url), "utf8"));

test("the autopilot's study is the published one, for every risk setting", () => {
  const file = results("breakout");
  for (const risk of Object.keys(RISK_PROFILES)) {
    const { groups } = file.rules.find((rule) => rule.risk === risk && rule.stop === "trail");
    assert.deepEqual(autopilotStudy(risk, "trail"), {
      risk, from: file.period.from, to: file.period.to, stocks: file.stocks.length,
      groups: groups.count, beatSpy: groups.beatSpy, medianPct: groups.returnPct.median, spyPct: file.spy.returnPct,
    });
  }
});

test("a setting that was never studied has no figures", () => {
  assert.equal(autopilotStudy("low", "fixed"), null);
  assert.equal(autopilotStudy("reckless", "trail"), null);
});

test("the momentum study shows the result with and without knowing the index's members early", () => {
  const file = results("momentum");
  const [knownEarly, fromJoining] = ["Today's S&P 500", "Today's S&P 500, each stock only from the day it joined"]
    .map((about) => file.tests.find((t) => t.about === about).wholeList);
  assert.deepEqual(momentumStudy(), {
    from: file.period.from, to: file.period.to, spyCagrPct: file.spy.cagrPct, spyWorstFallPct: file.spy.maxDrawdownPct,
    knownEarlyCagrPct: knownEarly.cagrPct.median, fromJoiningCagrPct: fromJoining.cagrPct.median, worstFallPct: fromJoining.maxDrawdownPct.median,
  });
});
