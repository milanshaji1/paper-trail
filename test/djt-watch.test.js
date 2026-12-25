import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// The watcher is a script, so these tests run it the way the workflow does: as
// its own process, once per simulated run. The function below stands in for the
// network there. It answers from a JSON file and refuses anything else.
const SCRIPT = fileURLToPath(new URL("../scripts/djt-watch.js", import.meta.url));

function fakeNetwork(fs) {
  const world = JSON.parse(fs.readFileSync(process.env.FAKE_WORLD, "utf8"));
  const record = (line) => fs.appendFileSync(process.env.FAKE_PHONE, `${JSON.stringify(line)}\n`);
  globalThis.fetch = async (url, options = {}) => {
    const { host, pathname } = new URL(url);
    if (host === "ix.cnn.io") {
      if (options.method === "HEAD") return new Response(null, { headers: { "last-modified": world.lastModified, etag: "x" } });
      return Response.json(world.posts, { status: 206 });
    }
    if (host === "www.whitehouse.gov") return new Response(world.whitehouse);
    if (host === "www.federalregister.gov") return Response.json({ results: world.register });
    if (host === "api.geckoterminal.com") return Response.json({ data: [] });
    if (host === "api.telegram.org" && pathname.endsWith("/sendMessage")) {
      const { text } = JSON.parse(options.body);
      const status = world.telegram.length > 1 ? world.telegram.shift() : world.telegram[0];
      record({ status, text });
      if (status === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return new Response("{}", { status });
    }
    throw new Error(`unexpected request to ${host}`);
  };
}

const HOUR = 3.6e6;

/**
 * A watcher that has run before, with its own state folder and its own phone.
 * `telegram` in run() is the answer to each message in turn; the last one repeats.
 */
function watcher(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "djt-watch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name) => path.join(dir, name);
  let changes = 0;

  const state = () => JSON.parse(fs.readFileSync(file("djt-state.json"), "utf8"));
  const save = (s) => fs.writeFileSync(file("djt-state.json"), JSON.stringify(s));
  const attempts = () => fs.readFileSync(file("phone"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  save({ version: 1, seen: { ts_0: Date.now() - 72 * HOUR } });
  fs.writeFileSync(file("phone"), "");
  fs.writeFileSync(file("network.mjs"), `import fs from "node:fs";\n(${fakeNetwork})(fs);\n`);

  return {
    state,
    save,
    attempts,
    phone: () => attempts().filter((a) => a.status === 200).map((a) => a.text),
    run({ posts, whitehouse = [], register = [], telegram = [200], env = {} } = {}) {
      const ago = (hours) => new Date(Date.now() - hours * HOUR);
      const world = {
        telegram,
        // No posts given: the archive has not changed since the last run.
        lastModified: `change ${posts ? ++changes : changes}`,
        posts: [...(posts || []), { id: "0", hoursAgo: 72, text: "seen before" }]
          .map((p) => ({ id: p.id, created_at: ago(p.hoursAgo).toISOString(), content: p.text, url: `https://truthsocial.com/${p.id}` })),
        whitehouse: whitehouse.map((d) =>
          `<item><title>${d.title}</title><link>https://www.whitehouse.gov/${d.id}/</link><pubDate>${ago(d.hoursAgo).toUTCString()}</pubDate></item>`).join(""),
        register: register.map((d) => ({ document_number: d.id, title: d.title, publication_date: ago(0).toISOString().slice(0, 10), html_url: "https://www.federalregister.gov/x" })),
      };
      fs.writeFileSync(file("world.json"), JSON.stringify(world));
      const r = spawnSync(process.execPath, ["--import", pathToFileURL(file("network.mjs")).href, SCRIPT], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH, DJT_STATE_DIR: dir, FAKE_WORLD: file("world.json"), FAKE_PHONE: file("phone"),
          TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "test", ...env,
        },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    },
  };
}

const NOTICE = "Imposing Duties on Imports of Copper from Canada and Mexico to Address the Threat to the National Security of the United States";
const COPPER = "I am imposing a 50% TARIFF on Copper, effective August 1, after receiving a robust NATIONAL SECURITY ASSESSMENT.";

test("a post and its repost in the same run make one alert", (t) => {
  const w = watcher(t);
  const log = w.run({
    posts: [
      { id: "2", hoursAgo: 1, text: `RT @realDonaldTrump${COPPER}` },
      { id: "1", hoursAgo: 3, text: COPPER },
    ],
  });
  assert.equal(w.phone().length, 1);
  assert.deepEqual(w.state().alerts.map((a) => a.id), ["ts_1"]);
  assert.match(log, /already alerted on this: RT @realDonaldTrump/);
});

test("a White House document printed later by the Federal Register is not alerted on again", (t) => {
  const w = watcher(t);
  w.run({ whitehouse: [{ id: "copper", hoursAgo: 5, title: NOTICE }] });
  w.run({ register: [{ id: "2026-1", title: NOTICE }] });
  assert.equal(w.phone().length, 1);
  assert.deepEqual(w.state().alerts.map((a) => a.id), ["wh_copper"]);
});

test("the log says when an alert was found, and gives a dated document no time of day", (t) => {
  const w = watcher(t);
  const before = Date.now();
  w.run({
    posts: [{ id: "1", hoursAgo: 3, text: COPPER }],
    register: [{ id: "2026-1", title: NOTICE }],
  });
  const logged = (id) => w.state().alerts.find((a) => a.id === id);
  const post = logged("ts_1"), document = logged("fr_2026-1");
  assert.ok(post.detectedAt >= before && post.detectedAt <= Date.now());
  assert.equal(typeof post.session, "string");
  assert.equal(document.dateOnly, true);
  assert.equal(document.session, null);
});

test("the same announcement with a new rate is alerted on, in the order it was posted", (t) => {
  const w = watcher(t);
  w.run({
    posts: [
      { id: "2", hoursAgo: 1, text: COPPER.replace("50%", "75%") },
      { id: "1", hoursAgo: 3, text: COPPER },
    ],
  });
  const [first, second] = w.phone();
  assert.match(first, /50% TARIFF/);
  assert.match(second, /75% TARIFF/);
});

const STEEL = "I will be imposing a 25% Tariff on all STEEL coming into the United States.";
const ids = (w) => w.state().alerts.map((a) => a.id);

test("a Telegram timeout holds the alert, and the next run delivers it", (t) => {
  const w = watcher(t);
  const posts = [{ id: "2", hoursAgo: 1, text: STEEL }, { id: "1", hoursAgo: 3, text: COPPER }];

  w.run({ posts, telegram: ["timeout", 200] });
  assert.equal(w.phone().length, 1);
  assert.deepEqual(ids(w), ["ts_2"], "a held alert is not in the log yet");
  assert.equal(w.state().stats.held, 1);

  w.run(); // the archive has not changed, so the post itself is not fetched again
  assert.equal(w.phone().length, 2);
  assert.match(w.phone()[1], /50% TARIFF on Copper/);
  assert.deepEqual(ids(w), ["ts_2", "ts_1"], "the log is in the order he posted");
  assert.ok(w.state().alerts.every((a) => a.sent === true));

  w.run({ posts });
  assert.equal(w.phone().length, 2, "nothing is sent twice");
});

test("a held alert keeps its score and is logged once", (t) => {
  // Just over the bar of 40. Scored a second time, the post would lose 10 points
  // for repeating itself and never be sent.
  const text = "Crypto is a very big business for our Country, and everybody knows it!";
  const w = watcher(t);
  for (let i = 0; i < 3; i++) w.run({ posts: i ? undefined : [{ id: "1", hoursAgo: 1, text }], telegram: [429] });
  assert.deepEqual(ids(w), []);
  w.run();
  assert.equal(w.phone().length, 1);
  assert.deepEqual(w.state().alerts.map((a) => [a.id, a.score]), [["ts_1", 48]]);
});

test("a held launch alert is logged once", (t) => {
  const text = "My NEW Official Trump Meme is HERE! CA: 6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
  const w = watcher(t);
  w.run({ posts: [{ id: "1", hoursAgo: 1, text }], telegram: [429] });
  assert.deepEqual(ids(w), []);
  w.run();
  assert.equal(w.phone().length, 1);
  assert.deepEqual(w.state().alerts.map((a) => [a.id, a.kind, a.sent]), [["ts_1", "launch", true]]);
});

test("a repost that arrives while the original is held adds no second alert", (t) => {
  const w = watcher(t);
  w.run({ posts: [{ id: "1", hoursAgo: 2, text: COPPER }], telegram: ["timeout"] });
  w.run({ posts: [{ id: "2", hoursAgo: 1, text: `RT @realDonaldTrump${COPPER}` }] });
  assert.equal(w.phone().length, 1);
  assert.deepEqual(ids(w), ["ts_1"]);
});

test("when Telegram is down, the run stops trying after three messages and keeps the rest", (t) => {
  const w = watcher(t);
  const goods = ["Copper", "Steel", "Lumber", "Aluminum", "Beef"];
  const posts = goods.map((g, i) => ({ id: String(i + 1), hoursAgo: 5 - i, text: `I am imposing a 50% TARIFF on ${g}, effective August 1.` })).reverse();
  w.run({ posts, telegram: ["timeout"] });
  assert.equal(w.attempts().length, 3);
  assert.equal(w.state().stats.held, 5);

  w.run();
  assert.deepEqual(w.phone().map((m) => m.match(/TARIFF on (\w+)/)[1]), goods, "delivered in the order he posted them");
});

test("an alert that never got through is logged as not sent", (t) => {
  const w = watcher(t);
  w.run({ posts: [{ id: "1", hoursAgo: 1, text: COPPER }], telegram: [400] });
  assert.equal(w.state().alerts[0].sent, false, "refused by Telegram");

  w.run({ posts: [{ id: "2", hoursAgo: 1, text: STEEL }], telegram: ["timeout"] });
  const s = w.state();
  s.held[0].post.ts -= 48 * HOUR;
  w.save(s);
  w.run({ telegram: ["timeout"] });
  assert.equal(w.state().alerts.find((a) => a.id === "ts_2").sent, false, "given up after two days");
  assert.equal(w.state().stats.held, 0);
});

test("without a Telegram bot, alerts are logged as not sent and nothing waits", (t) => {
  const w = watcher(t);
  w.run({ posts: [{ id: "1", hoursAgo: 1, text: COPPER }], env: { TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" } });
  assert.equal(w.attempts().length, 0);
  assert.equal(w.state().alerts[0].sent, false);
  assert.equal(w.state().stats.held, 0);
});

test("posts the run could not read back to are reported", (t) => {
  const w = watcher(t);
  assert.doesNotMatch(w.run({ posts: [] }), /not covered/);
  w.save({ ...w.state(), seen: { ts_older: Date.now() - 100 * HOUR } });
  assert.match(w.run({ posts: [] }), /28\.0 h before the oldest one fetched are not covered/);
});

test("runs are remembered for 30 days, so the log can say how often the watcher really ran", (t) => {
  const w = watcher(t);
  w.save({ ...w.state(), runs: [Date.now() - 40 * 24 * HOUR, Date.now() - 6 * HOUR] });
  w.run();
  assert.equal(w.state().runs.length, 2);
  assert.equal(w.state().stats.cadence.medianGapMin, 360);
});
