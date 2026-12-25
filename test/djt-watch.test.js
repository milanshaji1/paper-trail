import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The watcher is a script, so these tests run it the way the workflow does: as
// its own process, once per simulated run. The function below stands in for the
// network there. It answers from a JSON file and refuses anything else.
const SCRIPT = fileURLToPath(new URL("../scripts/djt-watch.js", import.meta.url));

function fakeNetwork(fs) {
  const world = JSON.parse(fs.readFileSync(process.env.FAKE_WORLD, "utf8"));
  globalThis.fetch = async (url, options = {}) => {
    const { host, pathname } = new URL(url);
    if (host === "ix.cnn.io") {
      if (options.method === "HEAD") return new Response(null, { headers: { "last-modified": world.lastModified, etag: "x" } });
      return Response.json(world.posts, { status: 206 });
    }
    if (host === "www.whitehouse.gov") return new Response(world.whitehouse);
    if (host === "www.federalregister.gov") return Response.json({ results: world.register });
    if (host === "api.telegram.org" && pathname.endsWith("/sendMessage")) {
      fs.appendFileSync(process.env.FAKE_PHONE, `${JSON.stringify(JSON.parse(options.body).text)}\n`);
      return Response.json({ ok: true });
    }
    throw new Error(`unexpected request to ${host}`);
  };
}
const preload = `data:text/javascript,${encodeURIComponent(`import fs from "node:fs"; (${fakeNetwork})(fs);`)}`;

/** A watcher that has run before, with its own state folder and its own phone. */
function watcher(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "djt-watch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name) => path.join(dir, name);
  const HOUR = 3.6e6;
  let changes = 0;

  fs.writeFileSync(file("djt-state.json"), JSON.stringify({ version: 1, seen: { ts_0: Date.now() - 72 * HOUR } }));
  fs.writeFileSync(file("phone"), "");

  return {
    state: () => JSON.parse(fs.readFileSync(file("djt-state.json"), "utf8")),
    phone: () => fs.readFileSync(file("phone"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    run({ posts = [], whitehouse = [], register = [] }) {
      const ago = (hours) => new Date(Date.now() - hours * HOUR);
      const world = {
        lastModified: `change ${changes++}`,
        posts: posts.map((p) => ({ id: p.id, created_at: ago(p.hoursAgo).toISOString(), content: p.text, url: `https://truthsocial.com/${p.id}` })),
        whitehouse: whitehouse.map((d) =>
          `<item><title>${d.title}</title><link>https://www.whitehouse.gov/${d.id}/</link><pubDate>${ago(d.hoursAgo).toUTCString()}</pubDate></item>`).join(""),
        register: register.map((d) => ({ document_number: d.id, title: d.title, publication_date: ago(0).toISOString().slice(0, 10), html_url: "https://www.federalregister.gov/x" })),
      };
      fs.writeFileSync(file("world.json"), JSON.stringify(world));
      const r = spawnSync(process.execPath, ["--import", preload, SCRIPT], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH, DJT_STATE_DIR: dir, FAKE_WORLD: file("world.json"), FAKE_PHONE: file("phone"),
          TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "test",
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
