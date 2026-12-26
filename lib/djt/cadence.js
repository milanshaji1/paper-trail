// How often the watcher really runs. The schedule is only a request.

const MINUTE = 60_000;
const DAY = 864e5;

/**
 * @param {number[]} times the start of each run in milliseconds, in any order
 * @returns the rate and the gaps, or null when there are fewer than two runs
 */
export function cadence(times) {
  if (times.length < 2) return null;
  const t = [...times].sort((a, b) => a - b);
  const since = t[0], until = t.at(-1);
  const gaps = t.slice(1).map((time, i) => time - t[i]).sort((a, b) => a - b);
  const half = gaps.length / 2;
  const median = (gaps[Math.ceil(half) - 1] + gaps[Math.floor(half)]) / 2;
  return {
    since, until,
    runs: t.length,
    perDay: Math.round((gaps.length / ((until - since) / DAY)) * 10) / 10,
    medianGapMin: Math.round(median / MINUTE),
    longestGapMin: Math.round(gaps.at(-1) / MINUTE),
  };
}
