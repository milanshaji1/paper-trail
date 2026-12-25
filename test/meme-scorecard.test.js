import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/meme-scorecard.js", import.meta.url));

test("the scorecard prints each set of rules, and the trade it leaves out", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-scorecard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const trade = (netPct, more) => ({ key: "solana:X", symbol: "X", network: "solana", band: "high", openedAt: Date.UTC(2026, 7, 11), closedAt: Date.UTC(2026, 7, 12), netPct, mfePct: 0, win: netPct > 0, reason: "stop", ...more });
  const impossible = trade(6581.4, { key: "base:0xa342ddcd9348fcb57aaf4cc686989f8498183b07", symbol: "BASE", network: "base", openedAt: 1787497427276 });
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, JSON.stringify({ lastRun: Date.UTC(2026, 11, 24, 14, 49), book: { open: [], closed: [trade(-60), trade(20), impossible] } }));

  const r = spawnSync(process.execPath, [SCRIPT, `--state=${file}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2026-12-24 14:49 UTC/);
  assert.match(r.stdout, /Rules 2: no finished trades yet/);
  assert.match(r.stdout, /Rules 1, trades opened from 2026-08-11/);
  assert.match(r.stdout, /2 trades, 50% made money/);
  assert.match(r.stdout, /average -20\.0%/);
  assert.match(r.stdout, /Left out: BASE on base, opened 2026-08-23, saved as \+6581\.4%/);
  assert.match(r.stdout, /With it, the average would be \+2180\.5%/);
});
