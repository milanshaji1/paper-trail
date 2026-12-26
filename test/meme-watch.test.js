// The radar as it really runs: the script itself, with a stand-in network and
// its own state folder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fetchCandles } from "../lib/meme/sources.js";

const SCRIPT = fileURLToPath(new URL("../scripts/meme-watch.js", import.meta.url));
const MINUTE = 60_000, HOUR = 60 * MINUTE;

/** Runs inside the child process, before the radar loads. */
function fakeNetwork(fs) {
  const world = JSON.parse(fs.readFileSync(process.env.FAKE_WORLD, "utf8"));
  const pool = ({ network, address, mint, price, ...more }) => ({
    attributes: {
      address, name: "AAA / SOL", base_token_price_usd: String(price), reserve_in_usd: "900", fdv_usd: "1000",
      pool_created_at: new Date(Date.now() - 2 * 3.6e6).toISOString(),
      volume_usd: {}, price_change_percentage: {}, transactions: {}, ...more,
    },
    relationships: { base_token: { data: { id: `${network}_${mint}` } }, dex: { data: { id: "dex" } } },
  });
  globalThis.fetch = async (url) => {
    const { host, pathname } = new URL(url);
    const [, network, list, address] = pathname.match(/\/networks\/(\w+)\/(\w+)(?:\/(\w+))?/) || [];
    if (host !== "api.geckoterminal.com") return Response.json(host === "a.4cdn.org" ? [] : {});
    if (list === "trending_pools") return Response.json({ data: world.trending.filter((p) => p.network === network).map(pool) });
    if (address === "multi") {
      const asked = pathname.split("/").at(-1).split(",");
      return Response.json({ data: world.pools.filter((p) => asked.includes(p.address)).map(pool) });
    }
    if (pathname.includes("/ohlcv/")) {
      const rows = world.candles?.[address];
      return rows ? Response.json({ data: { attributes: { ohlcv_list: rows } } }) : new Response("", { status: 429 });
    }
    return Response.json({ data: [] });
  };
}

/** A radar that holds `position`. Returns what is left of it after one run. */
function runHolding(t, position, world) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-radar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name) => path.join(dir, name);
  const pos = { key: "base:0xtoken", mint: "0xtoken", network: "base", symbol: "AAA", poolAddress: "0xmine", entryPrice: 1, peakPrice: 1, lastPrice: 1, score: 75, band: "high", ...position };
  fs.writeFileSync(file("meme-state.json"), JSON.stringify({ version: 1, book: { version: 1, open: [pos], closed: [], startedAt: 1 } }));
  fs.writeFileSync(file("world.json"), JSON.stringify({ trending: [{ network: "base", address: "0xother", mint: "0xtoken", price: 71 }], pools: [], ...world }));
  fs.writeFileSync(file("network.mjs"), `import fs from "node:fs";\n(${fakeNetwork})(fs);\n`);
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(file("network.mjs")).href, SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, DJT_STATE_DIR: dir, FAKE_WORLD: file("world.json"), MEME_CANDLE_GAP_MS: "0", TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = JSON.parse(fs.readFileSync(file("meme-state.json"), "utf8"));
  return { open: s.book.open[0], closed: s.book.closed[0], stats: s.stats, summary: s.bookSummary };
}

const mine = (price) => ({ network: "base", address: "0xmine", mint: "0xtoken", price });
/** GeckoTerminal's rows, newest first, for a trade opened `ago` before now. */
const rows = (ago, ...prices) => prices
  .map(([open, high, low, close], i) => [Math.floor((Date.now() - ago) / 1000) + i * 300, open, high, low, close, 100])
  .reverse();

test("another pool of the same token cannot close a trade", (t) => {
  const { open, closed } = runHolding(t, { openedAt: Date.now() - HOUR }, { pools: [mine(1.012)] });
  assert.equal(closed, undefined);
  assert.equal(open.lastPrice, 1.012);
});

test("a trade under the present rules ends where its candles say it did", (t) => {
  const world = { pools: [mine(0.4)], candles: { "0xmine": rows(10 * HOUR, [1, 1, 1, 1], [1, 2.7, 1, 2.6], [2.6, 2.6, 0.4, 0.4]) } };
  const { closed, summary } = runHolding(t, { rules: 2, openedAt: Date.now() - 10 * HOUR }, world);
  assert.equal(closed.reason, "target");
  assert.equal(closed.exitMethod, "candles");
  assert.equal(summary.byRules[0].closedCount, 1);
});

test("a trade opened under the first rules still ends at the price of the run", (t) => {
  const world = { pools: [mine(0.4)], candles: { "0xmine": rows(10 * HOUR, [1, 1, 1, 1], [1, 2.7, 1, 2.6]) } };
  const { closed, summary } = runHolding(t, { openedAt: Date.now() - 10 * HOUR }, world);
  assert.equal(closed.reason, "stop");
  assert.equal(closed.grossPct, -60);
  assert.deepEqual(summary.byRules.map((r) => [r.version, r.closedCount]), [[2, 0], [1, 1]]);
});

test("without candles a trade waits a day before the price of the run is used", (t) => {
  for (const candles of [{}, { "0xmine": [] }]) {
    const world = { pools: [mine(0.4)], candles };
    const waiting = runHolding(t, { rules: 2, openedAt: Date.now() - 10 * HOUR }, world);
    assert.equal(waiting.open.lastPrice, 1);
    assert.equal(waiting.stats.unmarkedPositions, 1);

    const { closed } = runHolding(t, { rules: 2, openedAt: Date.now() - 30 * HOUR }, world);
    assert.equal(closed?.reason, "stop");
    assert.equal(closed.exitMethod, "spot");
  }
});

test("candles reach back to the entry, however long a trade may be held", async (t) => {
  const limit = 1000; // the most GeckoTerminal gives for one request
  t.mock.method(globalThis, "fetch", async (url) => {
    const q = new URL(url).searchParams;
    const size = q.get("aggregate") * 60, end = Number(q.get("before_timestamp"));
    const first = Math.floor(end / size) * size;
    return Response.json({ data: { attributes: { ohlcv_list: Array.from({ length: limit }, (_, i) => [first - i * size, 1, 1, 1, 1, 1]) } } });
  });
  const openedAt = Date.UTC(2026, 11, 1);
  for (const hours of [1, 48, 200]) {
    const candles = await fetchCandles({ network: "base", poolAddress: "0xmine", mint: "0xtoken", openedAt }, openedAt + hours * HOUR);
    assert.ok(candles[0].start <= openedAt, `${hours} h`);
    assert.ok(candles.at(-1).end >= openedAt + hours * HOUR, `${hours} h`);
    assert.equal(candles[1].start, candles[0].end, `${hours} h`);
  }
});
