// server.js used to start listening as soon as it was imported, so nothing could
// test it. These tests cover the seam: importing it is quiet, running it works.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const fakes = pathToFileURL(path.join(root, "test-support", "fake-upstreams.mjs")).href;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-"));
const env = { ...process.env, PAPERTRAIL_DATA_DIR: dataDir, DJT_STATE_DIR: dataDir, FINNHUB_API_KEY: "", FRED_API_KEY: "" };

// Runs a node process to the end, or until `until` appears in its output. A
// process that does neither is stopped after ten seconds and has no exit code.
function run(args, extraEnv, until) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", fakes, ...args], { cwd: root, env: { ...env, ...extraEnv } });
    const stop = setTimeout(() => child.kill(), 10_000);
    let out = "";
    const onData = (d) => {
      out += d;
      if (until?.test(out)) { clearTimeout(stop); resolve({ out, child }); }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => { clearTimeout(stop); resolve({ out, code }); });
  });
}

test("importing server.js hands over the app without opening a port", async () => {
  const { out, code } = await run(
    ["--input-type=module", "-e", `const m = await import(${JSON.stringify(pathToFileURL(path.join(root, "server.js")).href)}); console.log("app:", typeof m.app);`],
    { PORT: "0" }
  );
  assert.equal(code, 0, `the process should end by itself:\n${out}`);
  assert.match(out, /app: function/);
  assert.doesNotMatch(out, /is live/);
});

test("node server.js starts the app and answers", async () => {
  const port = 20_000 + (process.pid % 20_000);
  const { out, child } = await run(["server.js"], { PORT: String(port) }, /Scan universe:.*\n/);
  try {
    assert.match(out, /PAPERTRAIL is live/);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  } finally {
    child?.kill();
  }
});
