// The list of stocks to scan, and what each one is priced in.
import "../test-support/fake-upstreams.mjs";
import { world } from "../test-support/fake-upstreams.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { normalizeSymbol, currencyOf, NAMES } from "../lib/universe.js";
import { fetchScanUniverse } from "../lib/sp500.js";
import { fetchQuotes } from "../lib/cnbc.js";

const cacheFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "universe-")), "universe.json");
beforeEach(() => { world.down.clear(); world.calls.length = 0; });

test("a ticker that is not text is still handled as text", () => {
  assert.equal(normalizeSymbol(7203), "7203");
  assert.equal(normalizeSymbol(["aapl"]), "AAPL");
  assert.equal(normalizeSymbol(null), "");
  assert.equal(normalizeSymbol(" brk-b "), "BRK.B");
});

test("Block is scanned under its current ticker", () => {
  assert.equal(NAMES.XYZ, "Block");
  assert.equal(NAMES.SQ, undefined, "SQ is now a stock in Thailand");
});

test("the currency comes from the quote, not from a list", async () => {
  world.quote["CBA.AX"] = { last: "161.10", currencyCode: "AUD" };
  const [q] = await fetchQuotes(["CBA.AX"]);
  assert.equal(q.currency, "AUD");
  assert.equal(currencyOf("CBA.AX"), "AUD");
});

test("index lists are saved, and used when Wikipedia cannot be reached", async () => {
  const file = cacheFile();
  const live = await fetchScanUniverse({ cacheFile: file });
  assert.equal(live.list.length, 1504);
  assert.equal(live.complete, true);
  assert.deepEqual([live.list[0].joined, live.list[503].joined], ["1999-01-04", undefined], "known for the S&P 500 only");

  world.down.add("wikipedia");
  const saved = await fetchScanUniverse({ cacheFile: file });
  assert.deepEqual(saved.list, live.list);
  assert.equal(saved.complete, true);
});

test("each page is tried three times before it counts as failed", async () => {
  world.down.add("wikipedia");
  const { list, complete } = await fetchScanUniverse({ cacheFile: cacheFile() });
  assert.equal(list.length, 0);
  assert.equal(complete, false);
  assert.equal(world.calls.filter((c) => c.host === "en.wikipedia.org").length, 9);
});

test("a damaged saved list is ignored", async () => {
  const file = cacheFile();
  fs.writeFileSync(file, '{"sp500":');
  world.down.add("wikipedia");
  assert.equal((await fetchScanUniverse({ cacheFile: file })).complete, false);
});
