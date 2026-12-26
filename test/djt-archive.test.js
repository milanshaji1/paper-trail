import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isFresh, loadArchive } from "../lib/djt/archive.js";

const HOUR = 3.6e6;

function savedCopy(t, posts, hoursOld) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "djt-archive-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "archive.json");
  fs.writeFileSync(file, JSON.stringify(posts));
  const at = new Date(Date.now() - hoursOld * HOUR);
  fs.utimesSync(file, at, at);
  return file;
}

test("a saved archive is fresh for a day", (t) => {
  assert.equal(isFresh(savedCopy(t, [], 2)), true);
  assert.equal(isFresh(savedCopy(t, [], 48)), false);
  assert.equal(isFresh(savedCopy(t, [], 48), 72), true);
  assert.equal(isFresh(path.join(os.tmpdir(), "no-such-archive.json")), false);
});

test("an old copy is downloaded again, and a fresh one only on request", async (t) => {
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async () => { downloads++; return Response.json([{ id: "new" }]); });

  const old = savedCopy(t, [{ id: "old" }], 48);
  assert.deepEqual(await loadArchive({ cache: old }), [{ id: "new" }]);
  assert.deepEqual(await loadArchive({ cache: old }), [{ id: "new" }], "the download replaced the saved copy");
  assert.equal(downloads, 1);

  await loadArchive({ cache: old, refresh: true });
  assert.equal(downloads, 2);
});

test("an error page is reported and never saved", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("busy", { status: 503 }));
  const cache = savedCopy(t, [{ id: "old" }], 48);
  await assert.rejects(loadArchive({ cache }), /503/);
  assert.equal(fs.readFileSync(cache, "utf8"), '[{"id":"old"}]');
});
