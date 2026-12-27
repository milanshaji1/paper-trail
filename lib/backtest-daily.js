// The backtest behind the dashboard's button.
//
// Its stocks are drawn by lot from the whole scan, never from today's radar or movers.
// Those are today's leaders, and testing the rules on them would use something nobody
// knew at the time. The draw is seeded with the date of the last finished session, so
// it stays the same all day and its prices are fetched once.

import { WARMUP, runSamples } from "./backtest.js";
import { mapPool } from "./cnbc.js";
import { draw, seeded } from "./sampling.js";
import { lastFinishedSession, nyClock } from "./session.js";
import { displayName } from "./universe.js";

const POOL = 90;
const SAMPLE = 30;

const notReady = (message) => Object.assign(new Error(`${message} Try again in a minute.`), { status: 503 });

export class DailyBacktest {
  #day = { session: null };

  // names: () => the scan. fetchBars: symbol => about two years of daily bars.
  constructor({ names, fetchBars, minNames = 0, pauseMs = 120 }) {
    Object.assign(this, { names, fetchBars, minNames, pauseMs });
  }

  // Requests for the same risk level share one run, which is kept until a new session
  // has finished. A run that failed or had nothing to compare with is not kept.
  async run(risk, now = Date.now()) {
    const session = lastFinishedSession(now, 60);
    if (session !== this.#day.session) this.#day = { session, bars: new Map(), runs: new Map() };
    const { runs } = this.#day;
    const cached = runs.has(risk);
    if (!cached) runs.set(risk, this.#compute(risk, this.#day));
    try {
      const result = await runs.get(risk);
      if (result.warning) runs.delete(risk);
      return { ...result, cached, benchmarkSymbol: "SPY" };
    } catch (err) {
      runs.delete(risk);
      throw err;
    }
  }

  async #compute(risk, day) {
    const seed = Number(day.session.replaceAll("-", ""));
    if (!day.pool) {
      const names = this.names().filter((s) => s !== "SPY");
      if (names.length < this.minNames) throw notReady("The stock lists have not loaded yet.");
      day.pool = draw(names, POOL, seeded(seed));
    }
    await this.#load(day);
    if (!day.bars.has("SPY")) await this.#load(day);

    const books = day.pool
      .filter((s) => day.bars.get(s)?.length > WARMUP)
      .map((symbol) => ({ symbol, name: displayName(symbol), bars: day.bars.get(symbol) }));
    if (books.length < 2 * SAMPLE) throw notReady("Not enough price history came back.");
    return runSamples({ books, benchmarkBars: day.bars.get("SPY"), risk, seed, size: SAMPLE });
  }

  // Fetches whatever the day still lacks, one load at a time, so that two risk levels
  // asked for together do not fetch everything twice.
  #load(day) {
    day.loading = Promise.resolve(day.loading).then(() => {
      const missing = ["SPY", ...day.pool].filter((s) => !day.bars.has(s));
      return mapPool(missing, 4, async (symbol) => {
        const bars = [...(await this.fetchBars(symbol))];
        while (bars.length && nyClock(bars.at(-1).t).date > day.session) bars.pop(); // unfinished day
        if (bars.length) day.bars.set(symbol, bars);
      }, this.pauseMs);
    });
    return day.loading;
  }
}
