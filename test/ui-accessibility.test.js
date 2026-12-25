// The dashboard without a mouse. These need a real page, so they are skipped
// where Chrome cannot be started.

import assert from "node:assert/strict";
import { inChrome, server, send, openPage, inPage, until, click, press } from "../test-support/dashboard-page.mjs";

/* ---------- the stock panel ---------- */
const focus = (selector) => inPage((selector) => document.querySelector(selector).focus(), selector);
const focused = () => inPage(() => {
  const { activeElement: e } = document;
  return e === document.body ? "nothing" : (e.querySelector(".opp-sym, .idx-name") ?? e).textContent.trim() || `#${e.id}`;
});
const panelIs = (state) => until(`the panel is ${state}`, () => inPage((open) => document.querySelector("#modal").hidden !== open, state === "open"));
const refresh = async (selector = ".opp-card") => {
  await inPage((selector) => { window.before = document.querySelector(selector); }, selector);
  await click("#refresh-now");
  await until(`${selector} is drawn again`, () => inPage(() => !window.before.isConnected));
};
const search = async (ticker) => {
  await focus("#search-input");
  await inPage((ticker) => { document.querySelector("#search-input").value = ticker; }, ticker);
  await press("Enter");
  await panelIs("open");
};

for (const [what, selector] of [
  ["an index card", ".idx-card"],
  ["an opportunity card", ".opp-card"],
  ["a mover", "#movers-table .sym"],
  ["a momentum holding", "#momentum-positions .sym"],
  ["an open position", "#paper-positions .sym"],
  ["a pinned holding", "#paper-pinned .sym"],
  ["a closed trade", "#paper-trades .sym"],
]) {
  inChrome(`${what} opens from the keyboard, and has the focus again after Escape`, async () => {
    await openPage();
    await focus(selector);
    const name = await focused();
    assert.notEqual(name, "nothing", "it cannot take the focus");
    for (const key of ["Enter", "Space"]) {
      await press(key);
      await panelIs("open");
      await press("Escape");
      await panelIs("closed");
      assert.equal(await focused(), name, key);
    }
  });
}

inChrome("a row that opens nothing is not offered as a button", async () => {
  await openPage();
  assert.equal(await inPage(() => document.querySelectorAll("#crypto-table .sym").length > 0), true);
  assert.equal(await inPage(() => document.querySelectorAll("#crypto-table [tabindex], #crypto-table [role]").length), 0);
});

inChrome("the stock panel is a named dialog, and Tab stays inside it", async () => {
  await openPage();
  await click(".opp-card");
  await until("the panel is drawn", () => inPage(() => !!document.querySelector(".modal .fallback-chart")));
  assert.deepEqual(await inPage(() => ["role", "aria-modal", "aria-label"].map((name) => document.querySelector(".modal").getAttribute(name))), ["dialog", "true", "Stock analysis"]);
  assert.equal(await inPage(() => document.activeElement.id), "modal-close");
  const outside = [];
  for (let i = 0; i < 30; i++) {
    await press("Tab");
    outside.push(...await inPage(() => (document.activeElement.closest(".app") ? [document.activeElement.textContent.trim()] : [])));
  }
  assert.deepEqual(outside, []);
});

inChrome("a refresh does not take the focus away, even when the order changes", async (t) => {
  const { stocks } = server.api["/api/dashboard"];
  const order = stocks.opportunities;
  t.after(() => { stocks.opportunities = order; });
  await openPage();
  for (const selector of [".opp-card", ".idx-card:last-child", "#movers-table tr:last-child .sym", "#news-list li:last-child a", "#macro-list li:last-child a", "#djt-list a", "#paper-pinned button"]) {
    await focus(selector);
    const before = await focused();
    assert.notEqual(before, "nothing", selector);
    stocks.opportunities = [...stocks.opportunities].reverse();
    await refresh(selector);
    assert.equal(await focused(), before, selector);
  }
});

inChrome("a refresh keeps the focus on the same one of several buttons that look alike", async (t) => {
  await openPage();
  t.after(() => inPage(() => localStorage.clear()));
  for (const ticker of ["EXMP", "NONE"]) {
    await inPage((ticker) => {
      document.querySelector("#add-input").value = ticker;
      document.querySelector("#add-form").requestSubmit();
    }, ticker);
    await until(`${ticker} is on the watchlist`, () => inPage((ticker) => !!document.querySelector(`[data-sym=${ticker}].remove-btn`), ticker));
  }
  await focus(".remove-btn[data-sym=NONE]");
  await refresh(".remove-btn");
  assert.equal(await inPage(() => document.activeElement.dataset.sym), "NONE");
});

inChrome("a refresh keeps the focus on the same row when a stock is listed more than once", async (t) => {
  const { paper } = server.api["/api/dashboard"];
  const { closed } = paper;
  t.after(() => { paper.closed = closed; });
  paper.closed = [closed[0], closed[0], closed[0]];
  await openPage();
  await focus("#paper-trades tr:nth-child(2) .sym");
  await refresh("#paper-trades .sym");
  assert.equal(await inPage(() => [...document.querySelectorAll("#paper-trades .sym")].indexOf(document.activeElement)), 1);
});

inChrome("closing a panel that was open during a refresh goes back to the same stock", async () => {
  await openPage();
  await focus(".opp-card");
  await press("Enter");
  await panelIs("open");
  await refresh();
  await press("Escape");
  await panelIs("closed");
  assert.equal(await focused(), "EXMP");
});

inChrome("closing a panel opened from the search box goes back to the search box", async () => {
  await openPage();
  await search("exmp");
  await press("Escape");
  await panelIs("closed");
  assert.equal(await focused(), "#search-input");
});

inChrome("on a touch screen it does not, because that would bring the keyboard up", async (t) => {
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  t.after(() => send("Emulation.setTouchEmulationEnabled", { enabled: false }));
  await openPage(390, 740);
  assert.ok(await inPage(() => matchMedia("(pointer: coarse)").matches), "this is not a touch screen");
  await search("exmp");
  await click("#modal-close");
  await panelIs("closed");
  await refresh();
  assert.notEqual(await focused(), "#search-input");
});

inChrome("a refresh leaves the focus alone after a click on empty space", async () => {
  await openPage();
  await focus("#news-list a");
  await inPage(() => document.activeElement.blur());
  await refresh();
  assert.equal(await focused(), "nothing");
});
