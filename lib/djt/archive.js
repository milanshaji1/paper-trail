// The whole Truth Social archive, for calibrating the scorer. The watcher never
// needs it: it reads only the newest posts (sources.js).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ARCHIVE_URL = "https://ix.cnn.io/data/truth-social/truth_archive.json";
const CACHE = path.join(os.tmpdir(), "paper-trail-truth-archive.json");

/** Was this file saved within the last `maxAgeHours`? */
export function isFresh(file, maxAgeHours = 24) {
  const saved = fs.statSync(file, { throwIfNoEntry: false });
  return Boolean(saved) && Date.now() - saved.mtimeMs < maxAgeHours * 3.6e6;
}

/** Every post, newest first. Downloads about 20 MB unless a copy from the last day is saved. */
export async function loadArchive({ refresh = false, cache = CACHE } = {}) {
  if (!refresh && isFresh(cache)) return JSON.parse(fs.readFileSync(cache, "utf8"));

  process.stderr.write("downloading the archive (about 20 MB)...\n");
  const res = await fetch(ARCHIVE_URL, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`truth archive HTTP ${res.status}`);
  const posts = await res.json();
  fs.writeFileSync(cache, JSON.stringify(posts));
  return posts;
}
