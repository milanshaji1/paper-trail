// The parts of the Watch workflow that can lose the record if they are changed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const yaml = fs.readFileSync(new URL("../.github/workflows/watch.yml", import.meta.url), "utf8");
const steps = yaml.slice(yaml.indexOf("steps:")).split(/\n\s+- (?=name:|uses:)/);
const step = (command) => steps.find((s) => s.includes(command)) || "";

test("state is saved after a failed watcher, never after a failed restore or a stopped run", () => {
  assert.match(step("scripts/restore-state.sh"), /id: restore/);
  const condition = step("scripts/publish-state.js").match(/if: (.*)/)?.[1];
  assert.ok(condition, "the step that saves has a condition");
  for (const part of ["!cancelled()", "steps.restore.outcome == 'success'", "!inputs.dry_run"]) assert.ok(condition.includes(part), part);
});

test("a run started by hand keeps the radar's limit unless it asks not to", () => {
  const radar = step("scripts/meme-watch.js");
  assert.match(radar, /scripts\/radar-due\.sh/);
  assert.match(radar, /FORCE_RADAR: \$\{\{ inputs\.force_radar \}\}/);
  assert.doesNotMatch(radar, /event_name/);
});

test("every script the workflow names exists", () => {
  const names = yaml.match(/scripts\/[\w-]+\.(js|sh)/g);
  assert.ok(names.length >= 5);
  for (const name of names) assert.ok(fs.existsSync(new URL(`../${name}`, import.meta.url)), name);
});
