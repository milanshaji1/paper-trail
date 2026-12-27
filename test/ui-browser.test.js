// Checks that need a real page. They are skipped where Chrome cannot be started.

import assert from "node:assert/strict";
import { inChrome, server, send, openPage, inPage, until, click, textOf } from "../test-support/dashboard-page.mjs";

/* ---------- layout ---------- */
inChrome("every panel sits in the main column on a wide screen", async () => {
  for (const width of [1440, 1100]) {
    await openPage(width);
    const narrow = await inPage(() => {
      const main = document.querySelector("main").getBoundingClientRect();
      return [...document.querySelectorAll(".panel")]
        .filter((panel) => !panel.closest("main") || panel.getBoundingClientRect().width < main.width * 0.4)
        .map((panel) => `${panel.querySelector("h2").textContent}: ${Math.round(panel.getBoundingClientRect().width)}px`);
    });
    assert.deepEqual(narrow, [], `at ${width}px`);
  }
});

inChrome("the index line at the top reaches its newest price", async (t) => {
  const [index] = server.api["/api/dashboard"].stocks.indices, { spark } = index;
  t.after(() => { index.spark = spark; });
  index.spark = Array.from({ length: 30 }, (_, day) => 7000 + day); // a steady rise is stretched most by a wide screen
  await openPage();
  await until("the line has been drawn", () => inPage(() => document.querySelector("#pulse svg").getAnimations({ subtree: true }).length === 0));
  assert.equal(await inPage(() => {
    const line = document.querySelector("#pulse path[fill=none]");
    return line.isPointInStroke(line.getPointAtLength(line.getTotalLength()));
  }), true);
});

inChrome("the index line does not run through the figures beside it", async () => {
  await openPage(390, 740);
  const gap = await inPage(() => document.querySelector("#pulse svg").getBoundingClientRect().top - document.querySelector("#breadth").getBoundingClientRect().bottom);
  assert.ok(gap >= 0, `on a phone the line starts ${Math.round(-gap)}px above the end of the figures`);

  await openPage();
  const { mask, end } = await inPage(() => {
    const scope = document.querySelector("#pulse").getBoundingClientRect(), text = document.createRange();
    text.selectNodeContents(document.querySelector(".hero-readout"));
    return { mask: getComputedStyle(document.querySelector("#pulse svg")).maskImage, end: text.getBoundingClientRect().right - scope.left };
  });
  const dimmed = Number(mask.match(/rgba\(0, 0, 0, 0\.\d+\) (\d+)px/)?.[1]);
  assert.ok(dimmed >= end, `on a wide screen the line is dimmed for ${dimmed}px and the figures take ${Math.round(end)}px`);
});

inChrome("the rows of index cards do not touch the panel under them", async () => {
  await openPage();
  const gap = await inPage(() => document.querySelector("#opportunities").getBoundingClientRect().top - document.querySelector("#indices-strip").getBoundingClientRect().bottom);
  assert.ok(gap >= 16, `${gap}px apart`);
});

inChrome("the autopilot's tables show all of their columns on a wide screen", async () => {
  await openPage();
  const cutOff = await inPage(() =>
    [...document.querySelectorAll("#autopilot .table-wrap")].filter((wrap) => wrap.scrollWidth > wrap.clientWidth).map((wrap) => wrap.firstElementChild.id));
  assert.deepEqual(cutOff, []);
});

inChrome("every figure has a label and a value in the shared style", async () => {
  await openPage();
  const plain = await inPage(() =>
    [...document.querySelectorAll(".m-stat")].filter((tile) => !tile.querySelector(".k") || !tile.querySelector(".v")).map((tile) => tile.textContent));
  assert.deepEqual(plain, []);
});

for (const width of [390, 360, 320]) {
  inChrome(`a ${width}px phone does not scroll sideways`, async () => {
    const hidden = (selector) => inPage((selector) => {
      const box = document.querySelector(selector);
      return box.scrollWidth - box.clientWidth;
    }, selector);

    await openPage(width, 740);
    assert.equal(await inPage(() => innerWidth), width, "the page is laid out wider than the screen");
    assert.equal(await hidden("html"), 0, "pixels hidden to the right of the page");

    await click(".opp-card:not(.skel)");
    await until("the stock panel is drawn", () => inPage(() => !!document.querySelector(".modal .fallback-chart")));
    assert.equal(await hidden(".modal"), 0, "pixels hidden to the right of the stock panel");
    assert.equal(await hidden(".modal .an-chart"), 0, "pixels hidden to the right of its chart");
  });
}

inChrome("a phone shows the reason for a trade in a few lines, not one word a line", async () => {
  await openPage(390, 740);
  const lines = await inPage(() => {
    const words = document.createRange();
    words.selectNodeContents(document.querySelector("#paper-positions .paper-why"));
    return new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size;
  });
  assert.ok(lines > 0 && lines <= 3, `${lines} lines`);
});

/* ---------- the two simulated books ---------- */
inChrome("the header follows the server's clock, not the feed", async () => {
  assert.ok(server.api["/api/dashboard"].stocks.indices.every((index) => index.marketState === "REGULAR"), "the feed says every index is trading");
  await openPage();
  assert.match(await textOf("#market-state"), /^US market closed$/i);
});

inChrome("both books show SPY beside their own return, and the date their rules changed", async () => {
  await openPage();
  for (const book of ["paper", "momentum"]) {
    assert.match(await textOf(`#${book}-stats`), /SPY since \d{4}-\d\d-\d\d\s+\+2\.17%/i);
    assert.match(await textOf(`#${book}-notes`), /^The rules of this book changed on \d{4}-\d\d-\d\d/);
  }
  assert.match(await textOf("#paper-earnings"), /^Earnings dates could not be loaded for some stocks/);
});

inChrome("pinned holdings are listed apart from the engine's own positions", async () => {
  await openPage();
  const symbols = (table) => inPage((table) => [...document.querySelectorAll(`${table} .sym`)].map((cell) => cell.textContent), table);
  assert.deepEqual(await symbols("#paper-positions"), ["EXMP"]);
  assert.deepEqual(await symbols("#paper-pinned"), ["HOLD.AX"]);
});

inChrome("a pinned holding that was closed is marked in the trade history, which the trade count leaves it out of", async () => {
  await openPage();
  const symbols = await inPage(() => [...document.querySelectorAll("#paper-trades tbody td:first-child")].map((cell) => cell.innerText.split(/\s+/)));
  assert.deepEqual(symbols, [["SOLD"], ["PAST.AX", "pinned"]]);
});

/* ---------- asking the server to change something ---------- */
const answer = (yes) => inPage((yes) => { window.confirm = () => yes; }, yes);
const JSON_TYPE = "application/json";

inChrome("closing a pinned holding asks first, then tells the server", async () => {
  await openPage();
  server.posts.length = 0;
  await answer(false);
  await click("[data-close]");
  await answer(true);
  await click("[data-close]");
  await until("the server is told", () => server.posts.length > 0);
  assert.deepEqual(server.posts, [["/api/paper/position/close", JSON_TYPE, { symbol: "HOLD.AX" }]]);
  assert.equal(await inPage(() => document.querySelector("#modal").hidden), true, "the row under the button must not open");
});

for (const [button, line, request] of [
  ["#paper-reset", "#paper-error", ["/api/paper/reset", JSON_TYPE, { risk: "low" }]],
  ["#momentum-reset", "#momentum-error", ["/api/momentum/reset", JSON_TYPE, {}]],
  ["[data-close]", "#paper-error", ["/api/paper/position/close", JSON_TYPE, { symbol: "HOLD.AX" }]],
  ["#backtest-run", "#backtest-out", ["/api/backtest", JSON_TYPE, { risk: "low" }]],
]) {
  inChrome(`a refused ${request[0]} says why`, async (t) => {
    await openPage();
    await answer(true);
    server.posts.length = 0;
    server.refusal = "Only the computer that runs PaperTrail can change this.";
    t.after(() => { server.refusal = ""; });
    await click(button);
    await until("the reason is shown", async () => (await textOf(line)) === server.refusal);
    assert.deepEqual(server.posts, [request]);
  });
}

inChrome("the risk setting goes back when a change is cancelled or refused", async (t) => {
  await openPage();
  t.after(() => { server.refusal = ""; });
  const choose = () => inPage(() => {
    const select = document.querySelector("#paper-risk");
    select.focus();
    select.value = "high";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const goneBack = () => until("the setting is low again", () => inPage(() => document.querySelector("#paper-risk").value === "low"));

  await answer(false);
  await choose();
  await goneBack();

  server.refusal = "Not from this address.";
  await answer(true);
  await choose();
  await goneBack();
  assert.equal(await textOf("#paper-error"), server.refusal);
});

/* ---------- the watcher feeds ---------- */
inChrome("a document that carries a date but no time is not given an age in hours", async () => {
  await openPage();
  const [post, order] = await inPage(() => [...document.querySelectorAll("#djt-list .djt-when")].map((when) => when.textContent));
  assert.match(post, / ago$/);
  assert.match(order, /^\d{4}-\d\d-\d\d$/);
});

inChrome("a long alert history starts short and opens on request", async (t) => {
  const { alerts } = server.api["/api/dashboard"].djt;
  t.after(() => { server.api["/api/dashboard"].djt.alerts = alerts; });
  server.api["/api/dashboard"].djt.alerts = Array.from({ length: 25 }, (_, i) => ({ ...alerts[0], id: `a${i}` }));
  await openPage();
  const shown = () => inPage(() => document.querySelectorAll("#djt-list > li").length);
  assert.equal(await shown(), 8);
  assert.equal(await textOf("#djt-more"), "Show 17 older alerts");
  await click("#djt-more");
  assert.equal(await shown(), 25);
  assert.equal(await inPage(() => document.querySelector("#djt-more").hidden), true);
});

inChrome("a short alert history has no button for more", async () => {
  await openPage();
  assert.equal(await inPage(() => document.querySelector("#djt-more").hidden), true);
});

inChrome("the radar's scorecard explains which trades its figures leave out", async () => {
  await openPage();
  const notes = await textOf("#book-notes");
  assert.match(notes, /under version 1 of the rules/);
  assert.match(notes, /Version 2 is counted apart/);
  assert.match(notes, /Left out of the figures: UNREAL/);
});

const watchers = (t, change) => {
  const page = server.api["/api/dashboard"];
  t.after(() => { server.api["/api/dashboard"] = page; });
  server.api["/api/dashboard"] = { ...page, ...change, status: { ...page.status, djt: "error", meme: "error" } };
};

inChrome("a watcher feed that could not be loaded does not look like a quiet day", async (t) => {
  const nothing = { updatedAt: null, origin: null, stats: {} };
  watchers(t, { djt: { ...nothing, alerts: [] }, meme: { ...nothing, candidates: [], rejected: [] } });
  await openPage();
  for (const list of ["#djt-empty", "#meme-empty", "#book-note"]) assert.match(await textOf(list), /^Could not load this feed/, list);
  for (const line of ["#djt-updated", "#meme-updated"]) assert.equal(await textOf(line), "could not be loaded", line);
  const figures = await inPage(() => [...document.querySelectorAll("#djt-stats .v, #meme-stats .v")].map((figure) => figure.textContent));
  assert.deepEqual(new Set(figures), new Set(["—"]));
});

inChrome("older watcher data stays on show while its refresh fails", async (t) => {
  watchers(t, {});
  await openPage();
  for (const line of ["#djt-updated", "#meme-updated"]) assert.match(await textOf(line), /^updated .* refresh failing$/, line);
  assert.ok(await inPage(() => document.querySelectorAll("#djt-list li").length > 0 && document.querySelectorAll("#meme-list li").length > 0));
});

/* ---------- refreshing ---------- */
// Take over the page's timers, so that the test decides when they go off, and
// count how often each step asks for the dashboard.
const withTimers = async (t) => {
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.timers = new Map();
    window.setInterval = (run, ms) => (timers.set(ms, run), ms);
    window.clearInterval = (ms) => timers.delete(ms);
    let asked = 0;
    const reallyFetch = window.fetch;
    window.fetch = (url) => { if (url === "/api/dashboard") asked++; return reallyFetch(url); };
    window.during = (step) => { const before = asked; step(); return asked - before; };` });
  t.after(async () => {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await inPage(() => localStorage.clear());
  });
  return {
    timer: () => inPage(() => during(() => timers.get(30000)())),
    hidden: (hidden) => inPage((hidden) => during(() => {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }), hidden),
  };
};

inChrome("a hidden tab does not refresh, and catches up when it is shown", async (t) => {
  const { timer, hidden } = await withTimers(t);
  await openPage();
  assert.equal(await timer(), 1, "on show");
  assert.equal(await hidden(true), 0);
  assert.equal(await timer(), 0, "hidden");
  assert.equal(await hidden(false), 1, "shown again");
  assert.equal(await timer(), 1, "on show again");
  assert.equal(await hidden(true) + await hidden(false), 0, "nothing was missed");
});

inChrome("a hidden tab keeps refreshing while alerts are on", async (t) => {
  const { timer, hidden } = await withTimers(t);
  await openPage();
  await inPage(() => localStorage.setItem("mp_alerts", "1"));
  await hidden(true);
  assert.equal(await timer(), 1);
});

/* ---------- alerts ---------- */
inChrome("a watchlist stock that passes its breakout trigger is announced once", async (t) => {
  const quote = server.api["/api/quote/EXMP"];
  const priced = (price, verdict, levels = {}) => {
    server.api["/api/quote/EXMP"] = { ...quote, price, earnings: null, entry: { ...quote.entry, verdict, levels } };
  };
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    localStorage.setItem("mp_watchlist", '["EXMP"]');
    localStorage.setItem("mp_alerts", "1");
    window.shown = [];
    window.Notification = class { static permission = "granted"; constructor(title) { shown.push(title); } };` });
  t.after(async () => {
    server.api["/api/quote/EXMP"] = quote;
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await inPage(() => localStorage.clear());
  });
  const onScreen = (price) => until(`${price} is on the watchlist`, () => inPage((price) => document.querySelector("#watchlist-table").textContent.includes(price), price));

  priced(95, "WAIT_BREAKOUT", { breakoutTrigger: 100 });
  await openPage();
  await onScreen("$95.00");
  for (const price of [101, 102]) {
    priced(price, "BUY_NOW");
    await click("#refresh-now");
    await onScreen(`$${price}.00`);
  }
  assert.deepEqual(await inPage(() => window.shown), ["EXMP crossed its breakout trigger"]);
});
