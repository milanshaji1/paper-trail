// Answers the dashboard relies on, beyond the paper books.
import { test, before } from "node:test";
import assert from "node:assert/strict";

import { server, origin, get } from "../test-support/start-app.mjs";
import { world, setClock } from "../test-support/fake-upstreams.mjs";
import { autopilotStudy, momentumStudy } from "../lib/studies.js";

before(async () => {
  setClock(Date.parse("2026-12-28T11:00:00-05:00"));
  await server.refreshStocks();
  await server.refreshCrypto();
});

test("US Bancorp is a company and US10Y is not", async () => {
  process.env.FINNHUB_API_KEY = "test";
  world.earnings.USB = "2027-01-14";
  const analysis = async (symbol) => (await get(`/api/analysis/${symbol}`)).body;
  const bank = await analysis("USB");
  assert.equal(bank.tradingViewSymbol, "NYSE:USB");
  assert.equal(bank.earnings.date, "2027-01-14");
  assert.equal((await analysis("US10Y")).tradingViewSymbol, "TVC:US10Y");
  world.calls.length = 0;
  assert.equal((await analysis("US2Y")).tradingViewSymbol, null);
  assert.equal(world.calls.some((c) => c.host === "finnhub.io"), false);
  delete process.env.FINNHUB_API_KEY;
});

test("a watchlist row uses the last scan, and asks CNBC only about other symbols", async () => {
  await server.refreshCharts();
  const asked = async (symbol) => {
    world.calls.length = 0;
    const { status, body } = await get(`/api/quote/${symbol}`);
    assert.equal(status, 200);
    assert.equal(body.symbol, symbol);
    assert.ok(body.conviction, "it is rated");
    return world.calls.filter((c) => c.host === "quote.cnbc.com").length;
  };
  assert.equal(await asked("KO"), 0);
  assert.equal(await asked("TLT"), 1);
});

test("each book comes with its published backtest, and the autopilot's follows its risk setting", async () => {
  const { paper, momentum } = (await get("/api/dashboard")).body;
  assert.deepEqual(paper.study, autopilotStudy(paper.risk, "trail"));
  assert.deepEqual(momentum.study, momentumStudy());
  assert.deepEqual((await get("/api/paper")).body.study, paper.study);
  assert.deepEqual((await get("/api/momentum")).body.study, momentum.study);
});

test("a dashboard that has not changed is not sent again", async () => {
  // The Cache-Control header is what a browser sends when it checks its own copy.
  const poll = (etag) => fetch(`${origin}/api/dashboard`, { headers: etag ? { "If-None-Match": etag, "Cache-Control": "max-age=0" } : {} });
  setClock(Date.now() + 30_000);
  const first = await poll();
  assert.equal(first.status, 200);
  const etag = first.headers.get("etag");

  setClock(Date.now() + 30_000);
  assert.equal((await poll(etag)).status, 304);

  world.quote.KO = { last: "12.34" };
  await server.refreshStocks();
  assert.equal((await poll(etag)).status, 200);
});
