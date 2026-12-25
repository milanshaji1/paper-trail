// Fetches live index constituent lists (symbol + company name) from Wikipedia
// at startup, so the scan universe tracks the real indices instead of a
// hardcoded snapshot. Covers the S&P 1500: large caps (500), mid caps (400)
// and small caps (600). The last good copy of each list is saved, and used when
// Wikipedia cannot be reached. With no saved copy, the short built-in list in
// universe.js is all there is.

import fs from "node:fs";
import path from "node:path";

const UA = "Mozilla/5.0 (compatible; PaperTrailDashboard/1.0)";

const PAGES = [
  { key: "sp500", label: "S&P 500", page: "List_of_S%26P_500_companies" },
  { key: "sp400", label: "MidCap 400", page: "List_of_S%26P_400_companies" },
  { key: "sp600", label: "SmallCap 600", page: "List_of_S%26P_600_companies" },
];

async function fetchConstituents(page) {
  const res = await fetch(`https://en.wikipedia.org/wiki/${page}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const table = html.match(/<table[^>]*id="constituents"[\s\S]*?<\/table>/)?.[0];
  if (!table) throw new Error("constituents table not found");
  const out = [];
  for (const row of table.split("<tr").slice(2)) {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
      .map((c) => c[1].replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim());
    const sym = cells[0];
    if (sym && /^[A-Z]{1,5}(\.[A-Z])?$/.test(sym) && cells[1]) {
      out.push({ symbol: sym, name: cells[1] });
    }
  }
  if (out.length < 300) throw new Error(`only parsed ${out.length} rows — layout changed?`);
  return out;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithRetry(page, tries = 3) {
  for (let left = tries - 1; ; left--) {
    try {
      return await fetchConstituents(page);
    } catch (err) {
      if (!left) throw err;
      await pause(1000);
    }
  }
}

function readSaved(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch {
    return {}; // nothing saved yet, or a damaged file
  }
}

// Returns { list, breakdown, complete }: the merged lists, a count for each index
// for the startup banner, and whether every index is covered.
export async function fetchScanUniverse({ cacheFile } = {}) {
  const saved = cacheFile ? readSaved(cacheFile) : {};
  const results = await Promise.allSettled(PAGES.map((p) => fetchWithRetry(p.page)));
  const list = [];
  const breakdown = [];
  let complete = true;
  results.forEach((r, i) => {
    const { key, label } = PAGES[i];
    if (r.status === "fulfilled") {
      saved[key] = r.value;
      list.push(...r.value);
      breakdown.push(`${label}: ${r.value.length}`);
    } else if (Array.isArray(saved[key])) {
      list.push(...saved[key]);
      breakdown.push(`${label}: ${saved[key].length} from the saved list`);
    } else {
      complete = false;
      breakdown.push(`${label}: failed`);
    }
  });
  if (cacheFile && results.some((r) => r.status === "fulfilled")) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(saved));
    } catch { /* the lists still work for this run */ }
  }
  return { list, breakdown, complete };
}

// Kept for compatibility: just the S&P 500.
export async function fetchSP500() {
  return fetchConstituents(PAGES[0].page);
}
