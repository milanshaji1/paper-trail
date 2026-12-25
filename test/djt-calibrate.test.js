// The script behind the alert rates in the README, run on an archive of four posts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/djt-calibrate.js", import.meta.url));

test("the calibration counts alerts, repeats and token launches", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-calibrate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const steel = "I am imposing a 25% Tariff on all STEEL coming into the United States, effective August 1. Thank you for your attention to this matter!";
  const posts = [steel, "My Official Coin is HERE! Buy $TRUMP now.", steel, "Happy Birthday to a great Patriot!"]
    .map((content, i) => ({ id: String(9 - i), created_at: new Date(Date.UTC(2026, 6, 20 - i)).toISOString(), content, url: "" }));
  const file = path.join(dir, "archive.json");
  fs.writeFileSync(file, JSON.stringify(posts));

  const r = spawnSync(process.execPath, [SCRIPT, `--archive=${file}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const [whole] = r.stdout.split("last 90 days");
  const count = (label) => Number(whole.match(new RegExp(`${label}\\s*: (\\d+)`))?.[1]);
  assert.deepEqual([count("ALERTS \\(medium\\+\\)"), count("repeats, not sent"), count("token launches")], [1, 1, 1]);
});
