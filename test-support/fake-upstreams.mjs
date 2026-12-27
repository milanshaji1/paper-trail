// Stand-ins for every outside service the server talks to, so tests run offline
// and give the same answer every time.
//
// `world` is plain data. A test changes it between calls to move a price, break a
// chart or take a provider down. Loading this file replaces the global fetch;
// requests to this machine still go through, so tests can call the app itself.

import net from "node:net";
import { isUsMarketOpen, lastFinishedSession, nyClock, previousSession } from "../lib/session.js";

const realFetch = globalThis.fetch;
const realNow = Date.now;

const BITCOIN = {
  id: "bitcoin", symbol: "btc", name: "Bitcoin", current_price: 80_000, market_cap_rank: 1,
  price_change_percentage_24h_in_currency: 1, price_change_percentage_7d_in_currency: 1,
};

export const world = {
  members: { 500: 503, 400: 400, 600: 601 }, // size of each index list
  names: {},              // symbol -> company name in those lists
  down: new Set(),        // "quotes", "charts", "coins", "wikipedia", "news", "earnings"
  noQuote: new Set(),     // symbols CNBC leaves out of its answer
  noChart: new Set(),     // symbols whose chart request fails
  quote: {},              // symbol -> fields that replace the default CNBC quote
  drift: {},              // symbol -> daily growth used to draw its chart
  chart: {},              // symbol -> closes, oldest first, used instead of a drawn chart
  coins: [BITCOIN],
  trending: [],           // CoinGecko's trending items
  rss: "<rss></rss>",
  summary: null,          // Wikipedia's page summary, for any company
  earnings: {},           // symbol -> report date
  calls: [],              // every upstream request, newest last
};

// The app pauses between requests to be polite to real services. Skip that here, but
// not in Node's own code: fetch counts its connection timeout in short timers.
const realTimeout = globalThis.setTimeout;
const askedByNode = () => new Error().stack.split("\n")[3]?.includes("node:internal");
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms < 2000 && !askedByNode() ? 0 : ms, ...args);

// Tests that depend on the time of day set the clock; null gives the real one back.
export function setClock(t) {
  Date.now = t == null ? realNow : () => t;
}

// The app listens on every network address. In tests it stays on this machine.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  return listen.apply(this, args.map((a) => (a === "0.0.0.0" ? "127.0.0.1" : a)));
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hash = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const basePrice = (s) => 20 + (hash(s) % 300);
const closeOf = (s) => Number(world.quote[s]?.previous_day_closing ?? basePrice(s));

// While New York trades, last_time is a full timestamp and the previous close is the
// session before. When it is shut, last_time is only the date of the last session.
function cnbcQuote(s) {
  const price = Number(world.quote[s]?.last ?? closeOf(s));
  const now = Date.now();
  return {
    symbol: s, code: 0, name: `${s} Inc`, last: String(price), previous_day_closing: String(closeOf(s)),
    change_pct: `${((hash(s) % 400) - 200) / 100}%`, volume: String(1e6 + (hash(s) % 9e6)),
    tendayavgvol: "5M", pcttendayvol: "1", yrhiprice: String(price * 1.3), yrloprice: String(price * 0.7),
    currencyCode: "USD", exchange: "NYSE", curmktstatus: "REG_MKT",
    last_time: isUsMarketOpen(now) ? new Date(now).toISOString() : lastFinishedSession(now),
    ...world.quote[s],
  };
}

// The last 2,610 sessions, oldest first: enough for ten years of weekly bars.
let sessions = [];
function sessionDates() {
  const last = lastFinishedSession(Date.now());
  if (sessions.at(-1) !== last) {
    sessions = [last];
    while (sessions.length < 2610) sessions.push(previousSession(sessions.at(-1)));
    sessions.reverse();
  }
  return sessions;
}

// Bars run up to the last finished session, one a day (or one a week for "5Y"). While
// New York trades, a daily chart ends with today's bar at the live price.
function cnbcChart(s, range) {
  const step = range === "5Y" ? 5 : 1;
  const size = world.chart[s]?.length ?? { "5Y": 522, "3M": 500 }[range] ?? 251;
  const drift = world.drift[s] ?? 0.001;
  const close = (i) => closeOf(s) * Math.exp(-drift * (size - 1 - i)) * (1 + 0.004 * Math.sin(size - 1 - i));
  const dates = sessionDates();
  const priceBars = Array.from({ length: size }, (_, i) => ({
    close: String(world.chart[s]?.[i] ?? close(i)), volume: 1e6,
    tradeTimeinMills: String(Date.parse(`${dates[dates.length - 1 - (size - 1 - i) * step]}T05:00:00Z`)),
  }));
  if (step === 1 && isUsMarketOpen()) {
    const { last } = cnbcQuote(s);
    priceBars.push({ close: last, volume: 1e5, tradeTimeinMills: String(Date.parse(`${nyClock().date}T05:00:00Z`)) });
  }
  return { barData: { priceBars } };
}

function wikipediaTable(page) {
  const [key, size] = Object.entries(world.members).find(([k]) => page.includes(k)) ?? ["500", 503];
  const prefix = { 500: "A", 400: "B", 600: "C" }[key];
  const letter = (n) => String.fromCharCode(65 + (n % 26));
  const rows = Array.from({ length: size }, (_, i) => {
    const sym = prefix + letter(i) + letter(Math.floor(i / 26)) + "Q";
    const joined = key === "500" ? "<td>1999-01-04</td>" : ""; // only this page has the date
    return `<tr><td>${sym}</td><td>${world.names[sym] ?? `${sym} Corp`}</td>${joined}</tr>`;
  });
  return `<table id="constituents"><tr><th>Symbol</th></tr>${rows.join("")}</table>`;
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return realFetch(input, init);
  world.calls.push({ host: url.host, path: url.pathname, query: url.searchParams, headers: init.headers ?? {} });
  const fail = (name) => { if (world.down.has(name)) throw new Error(`${name} unavailable`); };

  switch (url.host) {
    case "quote.cnbc.com": {
      fail("quotes");
      const symbols = url.searchParams.get("symbols").split("|").filter((s) => !world.noQuote.has(s));
      return json({ FormattedQuoteResult: { FormattedQuote: symbols.map(cnbcQuote) } });
    }
    case "ts-api.cnbc.com": {
      fail("charts");
      const symbol = url.searchParams.get("symbol");
      if (world.noChart.has(symbol)) throw new Error("timeout");
      return json(cnbcChart(symbol, url.pathname.split("/").pop().replace(".json", "")));
    }
    case "api.coingecko.com": {
      if (world.down.has("coins")) return json({}, 429);
      if (url.pathname.endsWith("/coins/markets")) {
        const wanted = (key) => url.searchParams.get(key)?.split(",");
        const size = Number(url.searchParams.get("per_page") ?? 100);
        if (wanted("ids")) return json(world.coins.filter((c) => wanted("ids").includes(c.id)));
        if (wanted("symbols")) return json(world.coins.filter((c) => wanted("symbols").includes(c.symbol)));
        return json(world.coins.slice(0, size));
      }
      if (url.pathname.endsWith("/global")) return json({ data: { total_market_cap: { usd: 3e12 } } });
      return json({ coins: world.trending.map((item) => ({ item })) });
    }
    case "en.wikipedia.org": {
      fail("wikipedia");
      if (url.pathname.startsWith("/wiki/")) return new Response(wikipediaTable(url.pathname));
      return world.summary && url.pathname.includes("/summary/") ? json(world.summary) : json({}, 404);
    }
    case "news.google.com": {
      fail("news");
      return new Response(world.rss);
    }
    case "finnhub.io": {
      if (world.down.has("earnings")) return json({}, 429);
      const symbol = url.searchParams.get("symbol");
      if (!url.pathname.includes("earnings")) return json([]);
      const date = world.earnings[symbol];
      return json({ earningsCalendar: date ? [{ symbol, date }] : [] });
    }
    default:
      return json({}, 404);
  }
};
