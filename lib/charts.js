// What each stock's daily chart says: averages, RSI, returns and a sparkline. A stock
// cannot be rated without it.
//
// A finished day's bar does not change, so every scanned stock is charted once after
// each close, and its live price is added to that chart until the next one. The charts
// are kept in a file, so a restart does not ask for about 1,500 of them again.

import { datedCloses, fetchChart, mapPool } from "./cnbc.js";
import { macd, returnPct, rsi, sma } from "./indicators.js";
import { readJson, writeJson } from "./json-file.js";
import { lastFinishedSession, nyClock, previousSession } from "./session.js";
import { splitRatio } from "./splits.js";

// The day's bar is first looked for an hour after the close.
const newestSession = () => lastFinishedSession(Date.now(), 60);
const GIVE_UP_AFTER = 8; // failures in a row

// What daily closes say, oldest first.
export function technicals(closes) {
  const spark = closes.slice(-44);
  if (closes.length < 20) return { spark };
  return {
    rsi: rsi(closes, 14),
    sma20: sma(closes, 20),
    sma50: sma(closes, 50),
    sma200: sma(closes, 200),
    macdHist: macd(closes)?.hist ?? null,
    ret1m: returnPct(closes, 21),
    ret3m: returnPct(closes, 63),
    ret6m: returnPct(closes, 126),
    spark,
  };
}

// False when a chart and a quote are on different price scales, which happens for a
// day when a stock splits. Averages from such a chart must not be used.
function isSameScale(chart, quote) {
  if (!quote.lastClose) return true;
  const bar = chart.recent.find(([date]) => date === quote.lastClose.date) ?? chart.recent.at(-1);
  return splitRatio({ date: bar[0], close: bar[1] }, quote.lastClose) === 1;
}

export class ChartStore {
  #charts; // symbol -> { closes, recent: the last five as [date, close], session: the newest finished one }
  #failed = new Map(); // symbol -> when its last request failed

  constructor({ file, fetch = fetchChart, pauseMs = 120 }) {
    Object.assign(this, { file, fetch, pauseMs });
    this.#charts = new Map(Object.entries(readJson(file) ?? {}));
  }

  // What the chart says at the quote's price. Null without a chart, and for one that is
  // more than one session old or on another price scale.
  read(quote) {
    const chart = this.#charts.get(quote.symbol);
    if (!chart || chart.session < previousSession(newestSession()) || !isSameScale(chart, quote)) return null;
    const lastBar = chart.recent.at(-1)[0];
    const day = quote.tradedToday ? nyClock().date : quote.lastClose?.date;
    if (day > lastBar) return technicals([...chart.closes, quote.price]);
    return technicals(day === lastBar ? [...chart.closes.slice(0, -1), quote.price] : chart.closes);
  }

  needs(quote) {
    const chart = this.#charts.get(quote.symbol);
    return !chart || chart.session < newestSession() || !isSameScale(chart, quote);
  }

  async load(symbol) {
    const newest = newestSession();
    const { points } = await this.fetch(symbol);
    if (!points.length) throw new Error(`no chart for ${symbol}`);
    const recent = datedCloses(points.slice(-5));
    const lastBar = recent.at(-1)[0];
    const chart = { closes: points.map((p) => p.c), recent, session: lastBar < newest ? lastBar : newest };
    this.#charts.set(symbol, chart);
    return chart;
  }

  // Charts every one of these stocks that needs it. Returns { wanted, done }, or null
  // when none does.
  async update(quotes) {
    // Failures go last, so that a few stocks without a chart cannot hold up the others.
    const failedAt = (q) => this.#failed.get(q.symbol) ?? 0;
    const wanted = quotes.filter((q) => this.needs(q)).sort((a, b) => failedAt(a) - failedAt(b));
    if (!wanted.length) return null;
    // SPY shows whether the source has the finished day yet.
    const probe = await this.load("SPY").catch(() => null);
    if (!probe || probe.session < newestSession()) return { wanted: wanted.length, done: 0 };

    let done = 0, failures = 0;
    await mapPool(wanted, 3, async ({ symbol }) => {
      if (failures >= GIVE_UP_AFTER) return;
      try {
        await this.load(symbol);
        failures = 0;
        if (++done % 200 === 0) this.#save();
      } catch {
        failures++;
        this.#failed.set(symbol, Date.now());
      }
    }, this.pauseMs);
    this.#save();
    return { wanted: wanted.length, done };
  }

  // Charts too old to use are left out of the file.
  #save() {
    const oldest = previousSession(newestSession());
    writeJson(this.file, Object.fromEntries([...this.#charts].filter(([, chart]) => chart.session >= oldest)));
  }
}
