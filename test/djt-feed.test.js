// The dashboard can read the watchers' state from this computer or from GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-feed-"));
process.env.DJT_STATE_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { fetchDjtFeed, fetchMemeFeed } = await import("../lib/djt/feed.js");

const DAY = 864e5, today = Date.UTC(2026, 11, 25);
const state = (from, lastRun) => ({ lastRun, alerts: [{ id: from }], candidates: [{ symbol: from }] });
/** What each place holds. `github` is a state, or a function that answers the request. */
function given(t, { local, github }) {
  for (const file of ["djt-state.json", "meme-state.json"]) {
    fs.rmSync(path.join(dir, file), { force: true });
    if (local) fs.writeFileSync(path.join(dir, file), typeof local === "string" ? local : JSON.stringify(local));
  }
  t.mock.method(globalThis, "fetch", async () => (typeof github === "function" ? github() : Response.json(github)));
}
const offline = () => { throw new TypeError("fetch failed"); };
const nothing = () => new Response("", { status: 404 });

test("the copy from the later run is shown, wherever it is", async (t) => {
  given(t, { local: state("mac", today - 7 * DAY), github: state("github", today) });
  assert.deepEqual([(await fetchDjtFeed()).alerts[0].id, (await fetchDjtFeed()).origin], ["github", "github"]);
  assert.deepEqual([(await fetchMemeFeed()).candidates[0].symbol, (await fetchMemeFeed()).origin], ["github", "github"]);

  given(t, { local: state("mac", today), github: state("github", today - DAY) });
  const feed = await fetchDjtFeed();
  assert.deepEqual([feed.alerts[0].id, feed.origin, feed.updatedAt], ["mac", "local", today]);
});

test("one copy is enough when the other cannot be read", async (t) => {
  for (const github of [offline, nothing, () => new Response("", { status: 500 })]) {
    given(t, { local: state("mac", today), github });
    assert.equal((await fetchDjtFeed()).origin, "local");
  }
  for (const local of [undefined, "{ half a fi"]) {
    given(t, { local, github: state("github", today) });
    assert.equal((await fetchDjtFeed()).origin, "github");
  }
});

test("no copy yet is not the same as no answer", async (t) => {
  given(t, { github: nothing });
  const feed = await fetchDjtFeed();
  assert.deepEqual([feed.origin, feed.updatedAt, feed.alerts], ["absent", null, []]);

  given(t, { github: offline });
  await assert.rejects(fetchDjtFeed(), /fetch failed/);
});

test("the radar's results are worked out from its trades, not copied from an old summary", async (t) => {
  const trade = { key: "solana:X", symbol: "X", network: "solana", band: "high", openedAt: 1, closedAt: 2, netPct: -50, mfePct: 0, win: false, reason: "stop" };
  given(t, { github: { ...state("github", today), book: { open: [], closed: [trade], startedAt: 1 }, bookSummary: { closedCount: 1, meanReturnPct: 6.8 } } });
  assert.equal((await fetchMemeFeed()).book.meanReturnPct, -50);
  given(t, { github: state("github", today) });
  assert.equal((await fetchMemeFeed()).book, null);
});
