#!/usr/bin/env node
// Save the watchers' state on GitHub, on two branches.
//
// djt-data holds the state files that the next run and the dashboard read. Every
// run rewrites them, so the branch is replaced each time and stays at one commit.
//
// djt-history holds each alert and each simulated trade on a line of its own.
// The state files forget (alerts after 90 days, trades after 500) and this branch
// does not: lines are only ever added and it is never forced, so its commits show
// what was on record and when.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const STATE_DIR = process.env.DJT_STATE_DIR || "state";
const STATE_FILES = ["djt-state.json", "meme-state.json"];
const DATA = "refs/heads/djt-data";
const HISTORY = "refs/heads/djt-history";
const now = new Date().toISOString();

const HISTORY_README = `# Forward-test record

The Watch workflow writes this branch. Each line is added once, when the run
that produced it is saved, and never changed. The commits show when.

- \`alerts.jsonl\`: every alert about a post or an order, and whether it was delivered.
- \`opened-trades.jsonl\`: every simulated trade as it was opened, before its result was known.
  The memecoin radar opens one for each token it alerts on, unless it holds that token already.
- \`closed-trades.jsonl\`: every simulated trade with its result.

\`loggedAt\` is when a line was added here. The first commit copied in what the
state files held at the time, so for those entries it is later than the event.
Times without a date are milliseconds since 1970, UTC.

\`rules\` is the version of the trading rules a trade was opened under, and a trade
without it is version 1. Results under different versions should not be added
together. The best result on record, BASE on 23 August 2026, was saved with a
price that was not real. \`lib/meme/book.js\` on the main branch says why it does
not count.
`;

const tradeId = (p) => `${p.key} ${p.openedAt}`;
const LOGS = [
  { file: "alerts.jsonl", name: "alert", state: "djt-state.json", rows: (s) => s.alerts, id: (a) => a.id },
  {
    file: "opened-trades.jsonl", name: "opened trade", state: "meme-state.json", rows: (s) => s.book?.open, id: tradeId,
    // Only what was fixed at the start. The rest of an open position still moves.
    pick: ({ key, rules, mint, network, symbol, poolAddress, url, openedAt, entryPrice, score, band, safetyProvider }) =>
      ({ key, rules, mint, network, symbol, poolAddress, url, openedAt, entryPrice, score, band, safetyProvider }),
  },
  { file: "closed-trades.jsonl", name: "closed trade", state: "meme-state.json", rows: (s) => s.book?.closed, id: tradeId },
];

const bot = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email,
  GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email,
};
/** Run git and return what it prints. Throws if it fails, or takes over a minute. */
const git = (args, extra) =>
  execFileSync("git", args, { env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "inherit"] }).trim();

// Files are put together in a folder of their own, with an index of its own, so
// that the checkout is left alone.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-publish-"));
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));
const newFolder = () => fs.mkdtempSync(path.join(temp, "files-"));
const indexOf = (folder) => ({ GIT_INDEX_FILE: `${folder}.index` });

/** Make a commit of everything in `folder`. */
function commit(folder, message, parent) {
  git(["--work-tree", folder, "add", "--all", "--force", "."], indexOf(folder));
  const tree = git(["write-tree"], indexOf(folder));
  return git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message]);
}

function saveState() {
  const folder = newFolder();
  for (const name of STATE_FILES.filter((n) => fs.existsSync(path.join(STATE_DIR, n)))) {
    const text = fs.readFileSync(path.join(STATE_DIR, name), "utf8");
    JSON.parse(text); // a damaged file must not replace a good one
    fs.writeFileSync(path.join(folder, name), text);
  }
  if (!fs.readdirSync(folder).length) return false;
  git(["push", "--quiet", "--force", "origin", `${commit(folder, `state ${now}`)}:${DATA}`]);
  return true;
}

function addHistory() {
  const folder = newFolder();
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  let parent = null;
  if (git(["ls-remote", "origin", HISTORY])) {
    git(["fetch", "--quiet", "--depth=1", "origin", HISTORY]);
    parent = git(["rev-parse", "FETCH_HEAD"]);
    git(["--work-tree", folder, "checkout", parent, "--", "."], indexOf(folder));
  }

  const news = [];
  for (const { file, name, state, rows, id, pick = (row) => row } of LOGS) {
    const log = path.join(folder, file);
    const known = new Set(read(log).split("\n").filter(Boolean).map((line) => id(JSON.parse(line))));
    const added = (rows(JSON.parse(read(path.join(STATE_DIR, state)) || "{}")) || [])
      .filter((row) => !known.has(id(row)))
      .reverse(); // newest last
    if (!added.length) continue;
    fs.appendFileSync(log, added.map((row) => `${JSON.stringify({ loggedAt: now, ...pick(row) })}\n`).join(""));
    news.push(`${added.length} ${name}${added.length === 1 ? "" : "s"}`);
  }
  if (!news.length) return "nothing new";

  fs.writeFileSync(path.join(folder, "README.md"), HISTORY_README);
  git(["push", "--quiet", "origin", `${commit(folder, `Add ${news.join(", ")}`, parent)}:${HISTORY}`]);
  return `added ${news.join(", ")}`;
}

if (!saveState()) {
  console.log("no state to publish");
  process.exit(0);
}
console.log("djt-data: saved");

let result;
try {
  result = addHistory();
} catch {
  // The branch moved, or the connection dropped. Start again from the branch as
  // it is now. If this fails too, the next run adds whatever is missing.
  result = addHistory();
}
console.log(`djt-history: ${result}`);
