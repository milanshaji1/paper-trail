// The forward record takes months to build and cannot be made again. These tests
// cover the ways it could be lost: a damaged file, a reset, or simply getting old.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { PaperEngine } from "../lib/paper.js";
import { MomentumEngine } from "../lib/momentum.js";

const DAY = 864e5, HOUR = 36e5, MINUTE = 6e4;
const T0 = Date.UTC(2026, 0, 5);
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "book-"));
const quietly = (fn) => {
  const error = console.error;
  const said = [];
  console.error = (...args) => said.push(args.join(" "));
  try { return [fn(), said.join("\n")]; } finally { console.error = error; }
};

const books = {
  paper: (file) => new PaperEngine({ file }),
  momentum: (file) => new MomentumEngine({ file, topN: 2 }),
};
// One holding of 1,000 shares bought at 100, so the price sets the equity.
const holding = (symbol = "HELD") => ({ symbol, name: symbol, qty: 1000, entryPrice: 100, lastPrice: 100, cost: 100_000, stop: 1, openedAt: T0 });
const stepTo = {
  paper: (e, price, now) => e.evaluate({ stocks: [{ symbol: "HELD", price }], now }),
  momentum: (e, price, now) => e.mark({ HELD: price }, now),
};

for (const [name, open] of Object.entries(books)) {
  // ---------- damaged files ----------
  for (const [damage, text] of [["cut short", '{"cash":100000,"positions":[{"sym'], ["valid but incomplete", "{}"], ["empty", ""]]) {
    test(`${name}: a file that is ${damage} is set aside, not overwritten`, () => {
      const dir = folder(), file = path.join(dir, `${name}.json`);
      fs.writeFileSync(file, text);
      const [engine, said] = quietly(() => open(file));
      assert.equal(engine.equity(), 100_000, "a new book is started");
      assert.doesNotThrow(() => engine.summary());
      engine.reset();
      const aside = fs.readdirSync(dir).filter((f) => f.includes("corrupt"));
      assert.equal(aside.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, aside[0]), "utf8"), text);
      assert.match(said, new RegExp(aside[0].replaceAll(".", "\\.")), "and the log says where it went");
    });
  }

  // ---------- reset ----------
  test(`${name}: a reset keeps a dated copy of the old book`, () => {
    const dir = folder(), file = path.join(dir, `${name}.json`);
    const engine = open(file);
    engine.state.positions.push(holding());
    stepTo[name](engine, 110, T0);
    engine.reset();
    assert.equal(engine.state.positions.length, 0);
    const [copy] = fs.readdirSync(dir).filter((f) => f.includes("backup"));
    assert.match(copy, new RegExp(`^${name}\\.backup-\\d{4}-\\d\\d-\\d\\dT[\\d-]+Z\\.json$`));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, copy))).positions[0].symbol, "HELD");
  });

  test(`${name}: a reset that cannot keep a copy does not go ahead`, () => {
    const dir = folder(), file = path.join(dir, `${name}.json`);
    const engine = open(file);
    engine.state.positions.push(holding());
    stepTo[name](engine, 110, T0);
    fs.rmSync(dir, { recursive: true });
    fs.writeFileSync(dir, ""); // a file is in the way of the folder, so nothing can be saved
    assert.throws(() => engine.reset());
    assert.equal(engine.state.positions.length, 1);
  });

  test(`${name}: a book that was never saved can be reset`, () => {
    const engine = open(path.join(folder(), "data", `${name}.json`));
    assert.doesNotThrow(() => engine.reset());
  });

  // ---------- old books ----------
  test(`${name}: a book saved by an older version still loads, with its worst fall`, () => {
    const file = path.join(folder(), `${name}.json`);
    const old = {
      version: 1, createdAt: T0, startingCash: 100_000, cash: 90_000, risk: "high", positions: [], closed: [],
      equityHistory: [100_000, 120_000, 84_000, 90_000].map((equity, i) => ({ t: T0 + i * HOUR, equity })),
      lastEvalAt: T0, lastRebalanceAt: T0, rebalances: 1, topN: 2, rebalanceDays: 28, strategy: "12-1 momentum",
    };
    fs.writeFileSync(file, JSON.stringify(old));
    const { metrics, equity, createdAt } = open(file).summary();
    assert.equal(equity, 90_000);
    assert.equal(createdAt, T0);
    assert.ok(Math.abs(metrics.maxDrawdown - 0.3) < 1e-9, "120,000 to 84,000 is a fall of 30%");
  });

  // ---------- a long record ----------
  test(`${name}: the worst fall is remembered for as long as the book runs`, () => {
    const engine = open(null);
    engine.state.cash = 0;
    engine.state.positions.push(holding());
    stepTo[name](engine, 100, T0);
    stepTo[name](engine, 75, T0 + HOUR);
    for (let i = 1; i <= 2300; i++) stepTo[name](engine, 75, T0 + HOUR + i * HOUR);
    assert.equal(engine.equity(), 75_000);
    assert.ok(engine.summary().metrics.maxDrawdown > 0.24);
  });

  test(`${name}: a year of history keeps one point a day, and the chart gets at most 300`, () => {
    const engine = open(null);
    engine.state.cash = 0;
    engine.state.positions.push(holding());
    const year = 365 * DAY;
    for (let t = 0; t <= year; t += 5 * MINUTE) stepTo[name](engine, 100 + (t / year) * 10, T0 + t);
    const { equityHistory: saved } = engine.state;
    const days = new Set(saved.map((p) => Math.floor(p.t / DAY)));
    assert.equal(days.size, 366, "no day is missing");
    assert.ok(saved.length < 2500, `${saved.length} points saved`);
    assert.ok(saved.every((p, i) => !i || p.t > saved[i - 1].t), "in order");

    const chart = engine.summary().equityHistory;
    assert.ok(chart.length <= 300 && chart.length > 250, `${chart.length} points on the chart`);
    assert.deepEqual(chart[0], saved[0]);
    assert.deepEqual(chart.at(-1), saved.at(-1));
  });
}

// ---------- two programs at once ----------
test("the app and a script can save the same file at the same moment", async () => {
  const file = path.join(folder(), "universe.json");
  const save = `import { writeJson } from ${JSON.stringify(new URL("../lib/json-file.js", import.meta.url).href)};
    for (let i = 0; i < 400; i++) writeJson(${JSON.stringify(file)}, { i, fill: "x".repeat(1e4) });`;
  const run = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", save]);
  const done = await Promise.all([run(), run(), run()]);
  assert.deepEqual(done.map((r) => r.stderr), ["", "", ""]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).i, 399);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["universe.json"], "nothing is left behind");
});
