// Reads the watchers' state for the dashboard.
//
// There can be two copies: a local one, if you have run the watchers on this
// machine, and the one that the GitHub workflow publishes on the `djt-data`
// branch. The one from the later run is used, and `origin` says which it is.

import fs from "node:fs";
import path from "node:path";
import { summary } from "../meme/book.js";

const REPO = process.env.DJT_FEED_REPO || "milanshaji1/paper-trail";
const BRANCH = process.env.DJT_FEED_BRANCH || "djt-data";
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}`;
const LOCAL_DIR = process.env.DJT_STATE_DIR || path.join(process.cwd(), "data");

function readLocal(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(LOCAL_DIR, file), "utf8"));
  } catch {
    return null; // missing or damaged
  }
}

async function readPublished(file) {
  const res = await fetch(`${RAW}/${file}`, {
    headers: { "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  return res.json();
}

async function readOne(file) {
  const local = readLocal(file);
  const published = await readPublished(file).catch((err) => {
    if (!local) throw err;
    return null;
  });
  if (local && !(published?.lastRun > (local.lastRun ?? 0))) return { data: local, origin: "local" };
  return { data: published, origin: published ? "github" : "absent" };
}

export async function fetchDjtFeed() {
  const { data, origin } = await readOne("djt-state.json");
  return {
    updatedAt: data?.lastRun ?? null,
    origin,
    alerts: data?.alerts ?? [],
    stats: data?.stats ?? {},
  };
}

export async function fetchMemeFeed() {
  const { data, origin } = await readOne("meme-state.json");
  return {
    updatedAt: data?.lastRun ?? null,
    origin,
    candidates: data?.candidates ?? [],
    rejected: data?.rejected ?? [],
    stats: data?.stats ?? {},
    // Worked out here, so that a file saved by an older version of the watcher
    // still gets today's rules for what counts.
    book: data?.book ? summary(data.book) : null,
  };
}
