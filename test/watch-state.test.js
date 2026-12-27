import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Both modules read the folder's name when they are loaded.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-state-"));
process.env.DJT_STATE_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Loaded before the first test: Node 22 runs after() while a later import is still loading.
const watchers = { djt: await import("../lib/djt/state.js"), meme: await import("../lib/meme/state.js") };

for (const [watcher, state] of Object.entries(watchers)) {
  const file = path.join(dir, `${watcher}-state.json`);

  test(`${watcher}: a missing state file is a fresh start, a damaged one is an error`, () => {
    assert.equal(state.load().lastRun, null);
    fs.writeFileSync(file, '{"lastRun": 5, "alerts": [');
    assert.throws(() => state.load(), new RegExp(`${watcher}-state\\.json is damaged`));
  });

  test(`${watcher}: a save that is cut short leaves the old file as it was`, (t) => {
    fs.rmSync(file, { force: true });
    state.save({ ...state.load(), lastRun: 5 });
    const write = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", (target, text) => { write(target, text.slice(0, 20)); throw new Error("killed"); });
    assert.throws(() => state.save({ ...state.load(), lastRun: 6 }), /killed/);
    assert.equal(state.load().lastRun, 5);
  });
}
