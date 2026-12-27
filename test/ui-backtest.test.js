import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { backtestHtml } from "../public/backtest.js";

const reply = JSON.parse(fs.readFileSync(new URL("./fixtures/api.json", import.meta.url), "utf8"))["/api/backtest"];
const NO_SPY = { benchmark: null, vsBenchmarkPct: null, warning: "SPY history unavailable, so no comparison was made. Try again." };
const COMPARISON = /beat|lost|ahead|behind|level with/i;

// The words a reader sees: inline tags vanish, other tags separate words.
const read = (r) => backtestHtml(r, "").replace(/<\/?(span|strong)[^>]*>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();

test("the result leads with the median and the range over the samples", () => {
  assert.match(read(reply), /^Quick check: the median of 12 samples finished 6\.6 points behind SPY/);
  assert.match(read(reply), /They ran from 27\.6 points behind SPY to 46\.3 points ahead of SPY, and 4 of 12 beat it\./);
});

test("the result says how the samples were drawn", () => {
  assert.match(read(reply), /Each sample is 30 stocks drawn at random from a pool of 90 \(seed 20261223\)\. The samples share stocks, so the real spread is wider, and another day's pool can give the opposite answer\./);
  assert.match(read(reply), /300 trading days, low risk\./);
});

test("the detailed figures are marked as one sample out of many", () => {
  assert.match(read(reply), /One of the 12 samples in detail.*Strategy return \+3\.60%/);
});

test("without SPY data there is a warning and no comparison", () => {
  const samples = { ...reply.samples, beat: null, medianVsSpyPct: null, minVsSpyPct: null, maxVsSpyPct: null };
  for (const r of [{ ...reply, ...NO_SPY, samples }, { ...reply, ...NO_SPY, samples: null }]) {
    assert.ok(read(r).startsWith(NO_SPY.warning), read(r));
    assert.doesNotMatch(read(r), COMPARISON);
    assert.match(read(r), /return.*\+3\.60%/i, "the return itself is still shown");
  }
});

test("a small sample is not coloured as if it had settled the question", () => {
  for (const medianVsSpyPct of [12, -12]) {
    assert.doesNotMatch(backtestHtml({ ...reply, samples: { ...reply.samples, medianVsSpyPct } }, ""), /bt-verdict\s+(good|bad)/);
  }
});

test("a single run is called a single sample", () => {
  assert.match(read({ ...reply, samples: null }), /^Quick check: 6\.6 points behind SPY This is one sample of 30 stocks\. Another 30 could give a different answer\./);
});

test("a difference that rounds to nothing is neither ahead nor behind", () => {
  assert.match(read({ ...reply, samples: null, vsBenchmarkPct: -0.04 }), /^Quick check: level with SPY/);
});

test("when nothing could be replayed only the warning is shown", () => {
  const warning = "Not enough history to backtest.";
  const nothing = { days: 0, metrics: { totalReturnPct: 0, trades: 0 }, benchmark: { returnPct: 0 }, vsBenchmarkPct: 0, equityHistory: [], trades: [], warning };
  assert.equal(read(nothing), warning);
});
