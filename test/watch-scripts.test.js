// The scripts that the Watch workflow runs around the watchers, tried on a git
// repository on disk that stands in for GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPTS = fileURLToPath(new URL("../scripts", import.meta.url));
const MINUTE = 60_000;

/** A checkout as the workflow sees it: a repository, its origin and a state folder. */
function workflow(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-watch-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (...parts) => path.join(dir, ...parts);
  // Nothing from the machine's own git settings may change the result.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1", DJT_STATE_DIR: at("work", "state") };
  const run = (command, args, options = {}) => spawnSync(command, args, { cwd: at("work"), encoding: "utf8", env: { ...env, ...options.env } });
  const git = (...args) => {
    const r = run("git", args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  fs.mkdirSync(at("work", "state"), { recursive: true });
  git("init", "-q", "--bare", at("origin.git"));
  git("init", "-q", ".");
  git("remote", "add", "origin", at("origin.git"));

  return {
    at, git,
    script: (name, extra) => run(name.endsWith(".js") ? process.execPath : "bash", [path.join(SCRIPTS, name)], { env: extra }),
    write: (file, data) => fs.writeFileSync(at("work", "state", file), typeof data === "string" ? data : JSON.stringify(data)),
    files: () => fs.readdirSync(at("work", "state")).sort(),
    clear: () => { fs.rmSync(at("work", "state"), { recursive: true }); fs.mkdirSync(at("work", "state")); },
    commits: (branch) => Number(git(`--git-dir=${at("origin.git")}`, "rev-list", "--count", branch)),
    show: (branch, file) => git(`--git-dir=${at("origin.git")}`, "show", `${branch}:${file}`),
  };
}

const djt = (...ids) => ({ version: 1, seen: { ts_1: 1 }, alerts: ids.map((id) => ({ id, ts: 1, text: `post ${id}`, sent: true })) });
const meme = (closed = [], open = []) => ({ version: 1, lastRun: 1, book: { open, closed } });
const trade = (symbol, more) => ({ key: `solana:${symbol}`, symbol, openedAt: 1000, entryPrice: 2, ...more });

test("the published state comes back as it was", (t) => {
  const w = workflow(t);
  w.write("djt-state.json", djt("a"));
  w.write("meme-state.json", meme([trade("X")]));
  assert.equal(w.script("publish-state.js").status, 0);

  w.clear();
  const r = w.script("restore-state.sh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /restored djt-state\.json meme-state\.json/);
  assert.deepEqual(w.files(), ["djt-state.json", "meme-state.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(w.at("work", "state", "djt-state.json"), "utf8")), djt("a"));
  assert.equal(w.git("status", "--porcelain", "--untracked-files=no"), "", "the checkout itself is left alone");
});

test("a repository with no state yet is a first run", (t) => {
  const w = workflow(t);
  const r = w.script("restore-state.sh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /first run/);
  assert.deepEqual(w.files(), []);
});

test("a remote that cannot be read stops the run, and is not taken for a first run", (t) => {
  const w = workflow(t);
  w.git("remote", "set-url", "origin", w.at("gone.git"));
  const r = w.script("restore-state.sh");
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /first run/);
});

test("a damaged state file is not published, and stops a run that finds one", (t) => {
  const w = workflow(t);
  w.write("djt-state.json", djt("a"));
  assert.equal(w.script("publish-state.js").status, 0);
  w.write("djt-state.json", '{"alerts": [');
  assert.notEqual(w.script("publish-state.js").status, 0);
  assert.deepEqual(JSON.parse(w.show("djt-data", "djt-state.json")), djt("a"));

  // Put one on the branch by hand.
  w.git("--work-tree=state", "add", "-A");
  w.git("-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "-m", "damaged");
  w.git("push", "-q", "--force", "origin", "HEAD:refs/heads/djt-data");
  const r = w.script("restore-state.sh");
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /djt-state\.json is damaged/);
});

test("the radar is due by the time since its last run, not by the clock", (t) => {
  const w = workflow(t);
  const due = (env) => w.script("radar-due.sh", env).status === 0;
  const ranAgo = (minutes) => w.write("meme-state.json", { lastRun: Date.now() - minutes * MINUTE });

  assert.equal(due(), true, "it has never run");
  ranAgo(400);
  assert.equal(due(), true);
  ranAgo(15);
  assert.equal(due(), true);
  ranAgo(3);
  assert.equal(due(), false);
  assert.equal(due({ FORCE_RADAR: "true" }), true);
  assert.equal(due({ FORCE_RADAR: "false" }), false);
});

test("the state branch holds one commit, with the state files and nothing else", (t) => {
  const w = workflow(t);
  w.write("djt-state.json", djt("a"));
  w.write("djt-state.tmp.json", "half a fi");
  assert.equal(w.script("publish-state.js").status, 0);
  w.write("djt-state.json", djt("b", "a"));
  assert.equal(w.script("publish-state.js").status, 0);
  assert.equal(w.commits("djt-data"), 1);
  assert.deepEqual(JSON.parse(w.show("djt-data", "djt-state.json")), djt("b", "a"));
  assert.equal(w.git(`--git-dir=${w.at("origin.git")}`, "ls-tree", "--name-only", "djt-data"), "djt-state.json");
});

test("the history keeps every version, and gains a commit only when there is news", (t) => {
  const w = workflow(t);
  const lines = (at, file) => w.show(at, file).split("\n").map((line) => JSON.parse(line));
  const publish = () => { const r = w.script("publish-state.js"); assert.equal(r.status, 0, r.stderr); };

  w.write("djt-state.json", djt("a"));
  w.write("meme-state.json", meme([], [trade("X", { rules: 2, peakPrice: 2, lastPrice: 2 })]));
  publish();
  assert.deepEqual(lines("djt-history", "alerts.jsonl").map((a) => a.id), ["a"]);
  assert.deepEqual(lines("djt-history", "opened-trades.jsonl").map((p) => [p.symbol, p.rules, p.entryPrice, p.lastPrice]), [["X", 2, 2, undefined]]);

  publish();
  assert.equal(w.commits("djt-history"), 1, "nothing new, no commit");

  // The state forgets and changes its entries. The history does neither.
  w.write("djt-state.json", { ...djt("b", "a"), alerts: [{ id: "b", ts: 2, text: "post b" }, { id: "a", ts: 1, text: "edited" }] });
  w.write("meme-state.json", meme([trade("X", { closedAt: 2000, netPct: -43 })]));
  publish();
  assert.equal(w.commits("djt-history"), 2);
  assert.deepEqual(lines("djt-history", "alerts.jsonl").map((a) => a.text), ["post a", "post b"]);
  assert.deepEqual(lines("djt-history", "closed-trades.jsonl").map((p) => p.netPct), [-43]);
  assert.equal(lines("djt-history", "opened-trades.jsonl").length, 1);
  assert.deepEqual(lines("djt-history~1", "alerts.jsonl").map((a) => a.id), ["a"], "the first version can still be read");
});

test("a history push that loses a race is tried again on top of the winner", (t) => {
  const w = workflow(t);
  w.write("djt-state.json", djt("a"));
  w.script("publish-state.js");

  // As the next push starts, somebody else adds a commit to the branch.
  const hook = w.at("work", ".git", "hooks", "pre-push");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh
while read -r _ _ ref _; do
  [ "$ref" = refs/heads/djt-history ] || continue
  rm "$0"
  export GIT_DIR='${w.at("origin.git")}' GIT_AUTHOR_NAME=x GIT_AUTHOR_EMAIL=x@example.com GIT_COMMITTER_NAME=x GIT_COMMITTER_EMAIL=x@example.com
  git update-ref refs/heads/djt-history "$(git commit-tree -p djt-history -m other 'djt-history^{tree}')"
done
`, { mode: 0o755 });

  w.write("djt-state.json", djt("b", "a"));
  const r = w.script("publish-state.js");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(hook), false, "the race happened");
  assert.equal(w.commits("djt-history"), 3);
  assert.equal(w.show("djt-history", "alerts.jsonl").split("\n").length, 2);
});

test("a run that cannot save says so", (t) => {
  const w = workflow(t);
  w.write("djt-state.json", djt("a"));
  w.git("remote", "set-url", "origin", w.at("gone.git"));
  assert.notEqual(w.script("publish-state.js").status, 0);
});
