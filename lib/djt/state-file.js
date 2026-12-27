// How both watchers keep their state on disk: one JSON file each.
//
// The folder is ./data on your own machine. In GitHub Actions it is a copy of
// the `djt-data` branch, which the dashboard reads too.

import fs from "node:fs";
import path from "node:path";

const DIR = process.env.DJT_STATE_DIR || path.join(process.cwd(), "data");

export const stateFile = (name) => path.join(DIR, name);

/**
 * The saved state, with `empty` filling in anything it lacks. No file is a fresh
 * start. A damaged file is an error: carrying on without it would replace the
 * record with an empty one at the next save.
 */
export function readState(file, empty) {
  if (!fs.existsSync(file)) return structuredClone(empty);
  const text = fs.readFileSync(file, "utf8");
  try {
    return { ...structuredClone(empty), ...JSON.parse(text) };
  } catch (err) {
    throw new Error(`${path.basename(file)} is damaged (${err.message}). Repair it, or move it away to start again: ${file}`);
  }
}

/** Written beside the old file and then swapped in, so a run that is killed leaves the old one. */
export function writeState(file, state) {
  const temp = file.replace(/\.json$/, ".tmp.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(state, null, 2));
  fs.renameSync(temp, file);
  return file;
}
