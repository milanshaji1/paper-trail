// The dashboard writes its panels with innerHTML, and most of what it shows was
// written by strangers: headlines, coin names, company summaries, links. This
// test puts a hostile string into one value at a time, draws the page, and
// checks that the string was never written as HTML.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const api = JSON.parse(fs.readFileSync(new URL("./fixtures/api.json", import.meta.url), "utf8"));

// Hostile wherever it lands: as an address, inside an attribute, or as text.
const HOSTILE = `javascript:alert(1)//"'><img src=x onerror=alert(1)>`;
const LEAKS = [/(href|src)="javascript:/, /"'/, /<img src=x/];

/* ---------- just enough of a browser to run app.js ---------- */
let written = [];
function fakeElement() {
  const listeners = {};
  return {
    style: {}, dataset: {}, value: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    set innerHTML(html) { written.push(String(html)); },
    querySelector: fakeElement, querySelectorAll: () => [],
    appendChild() {}, setAttribute() {}, focus() {}, blur() {},
    addEventListener: (type, listener) => { listeners[type] = listener; },
    fire: (type, target) => listeners[type]({ target, preventDefault() {} }),
  };
}
const elements = new Map();
const $ = (selector) => elements.get(selector) ?? elements.set(selector, fakeElement()).get(selector);
const store = { mp_watchlist: '["EXMP"]' };

Object.assign(globalThis, {
  window: globalThis,
  location: { origin: "http://localhost" },
  document: { querySelector: $, querySelectorAll: () => [], createElement: fakeElement, addEventListener() {} },
  localStorage: { getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = value; } },
  IntersectionObserver: class { observe() {} },
  CSS: { escape: String },
  TradingView: { widget: class {} },
  requestAnimationFrame() {},
  setInterval: () => 0,
  fetch: async (url) => {
    const reply = api[url.split("?")[0]];
    return { ok: !!reply, status: reply ? 200 : 404, json: async () => structuredClone(reply) };
  },
});
await import("../public/app.js");

/* ---------- drawing the page from each reply ---------- */
const settled = () => new Promise(setImmediate);
const press = (selector, dataset) => $(selector).fire("click", { closest: () => ({ ...fakeElement(), dataset }) });

const draw = {
  "/api/dashboard": async () => {
    press("#refresh-now");
    await settled();
    for (const tab of ["losers", "mostActive", "gainers"]) press("#mover-tabs", { tab });
  },
  "/api/quote/EXMP": async () => {
    press("#refresh-now");
    await settled();
  },
  "/api/analysis/EXMP": async () => {
    $("#search-input").value = "EXMP";
    $("#search-form").fire("submit");
    await settled();
    for (const h of ["1W", "1M", "5Y", "10Y"]) press("#horizon-strip", { h });
  },
  "/api/backtest": async () => {
    press("#backtest-run");
    await settled();
  },
};

async function drawnWith(url, reply) {
  const original = api[url];
  api[url] = reply;
  written = [];
  try {
    await draw[url]();
  } catch {
    // A value of the wrong type may stop a panel. What matters is what was written.
  } finally {
    api[url] = original;
  }
  return written.join("\n");
}

function* leaves(value, path = []) {
  if (value === null || typeof value !== "object") yield path;
  else for (const key of Object.keys(value)) yield* leaves(value[key], [...path, key]);
}
function withHostile(reply, path) {
  const copy = structuredClone(reply);
  path.slice(0, -1).reduce((node, key) => node[key], copy)[path.at(-1)] = HOSTILE;
  return copy;
}

test("ordinary replies are drawn in full", async () => {
  const expected = {
    "/api/dashboard": [
      "Example 500", "Example Corporation", "Loss Leaders Inc", "Busy Traders Group", "Samplecoin Classic", "Fed Funds Rate",
      "Example tariff announced", "stocks rise &amp; traders wait", "HOLD.AX", "SOLD", "Momentum Example plc",
      "5 of the 200 groups beat SPY", "it returned 15.1% a year", "Example post about interest rates", "EXDOG", "EXCAT", "LONGNAMECOIN",
    ],
    "/api/quote/EXMP": ["Example Corporation"],
    "/api/analysis/EXMP": ["Example Corporation makes examples.", "Moderate Buy", "ships an example", "Example reasoning for 10 year."],
    "/api/backtest": ["the median of 12 samples finished 6.6 points behind SPY"],
  };
  for (const [url, texts] of Object.entries(expected)) {
    const html = await drawnWith(url, api[url]);
    assert.deepEqual(texts.filter((text) => !html.includes(text)), [], url);
  }
});

for (const url of Object.keys(draw)) {
  test(`${url}: no value is written as HTML`, async () => {
    const leaked = [];
    for (const path of leaves(api[url])) {
      const html = await drawnWith(url, withHostile(api[url], path));
      if (LEAKS.some((leak) => leak.test(html))) leaked.push(path.join("."));
    }
    assert.deepEqual(leaked, []);
  });
}
