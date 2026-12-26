// The small JSON files in data/.

import fs from "node:fs";
import path from "node:path";

// Null when the file is missing or damaged. The paper books have their own reader in
// lib/book.js, which never lets a damaged file go.
export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Writes a new file and swaps it in, so a crash cannot leave half a file behind. The app
// and a backtest script may save the same list at once, so each uses its own new file.
export function writeJson(file, value) {
  const draft = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(draft, JSON.stringify(value));
    fs.renameSync(draft, file);
  } catch (err) {
    console.error(`${path.basename(file)} could not be saved: ${err.message}`);
  }
}
