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
    if (!await inPage(() => !!document.activeElement.closest("#modal"))) outside.push(await focused());
  }
  // After the last item, Tab leaves the page for the browser's own buttons.
  assert.deepEqual(outside.filter((item) => item !== "nothing"), []);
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

/* ---------- names, states and announcements ---------- */
// What a screen reader is given.
const spokenPage = async () => (await send("Accessibility.getFullAXTree")).nodes
  .filter((node) => !node.ignored)
  .map((node) => ({ role: node.role.value, name: node.name?.value ?? "" }));

const unnamed = (nodes) => nodes.filter(({ role, name }) =>
  ["button", "link", "textbox", "searchbox", "combobox", "image"].includes(role) && !/\p{L}/u.test(name));

for (const [layout, width] of [["wide screen", 1440], ["narrow window", 1100], ["phone", 390]]) {
  inChrome(`on a ${layout}, every control and picture has a name in words, and the page has one main heading`, async () => {
    await openPage(width);
    const page = await spokenPage();
    assert.deepEqual(unnamed(page), []);
    assert.deepEqual(page.filter(({ role }) => role === "heading").at(0), { role: "heading", name: "PaperTrail dashboard" });
    assert.equal(await inPage(() => document.querySelectorAll("h1").length), 1);
  });
}

inChrome("everything in the stock panel has a name in words", async () => {
  await openPage();
  await click(".opp-card");
  await until("the panel is drawn", () => inPage(() => !!document.querySelector(".modal .fallback-chart")));
  assert.deepEqual(unnamed(await spokenPage()), []);
});

inChrome("text boxes have a label that stays when something is typed", async () => {
  await openPage();
  assert.deepEqual(await inPage(() => [...document.querySelectorAll("input")].filter((box) => !box.ariaLabel).map((box) => box.id)), []);
});

inChrome("the first Tab stop is a link past the menu", async () => {
  await openPage();
  await press("Tab");
  assert.equal(await focused(), "Skip to content");
  assert.ok(await inPage(() => document.activeElement.getBoundingClientRect().top >= 0), "it cannot be seen");
  await press("Enter");
  await press("Tab");
  assert.ok(await inPage(() => !!document.activeElement.closest("main")));
});

inChrome("buttons that stay on say whether they are on", async (t) => {
  const on = (selector) => inPage((selector) => [...document.querySelectorAll(selector)].map((button) => button.ariaPressed), selector);
  t.after(() => inPage(() => localStorage.clear()));
  await openPage();
  assert.deepEqual(await on("#mover-tabs button"), ["true", "false", "false"]);
  await click("#mover-tabs button:last-child");
  assert.deepEqual(await on("#mover-tabs button"), ["false", "false", "true"]);

  await click(".opp-card");
  await until("the panel is drawn", () => inPage(() => !!document.querySelector(".hz-pill")));
  assert.deepEqual(await on(".hz-pill"), ["false", "false", "true", "false", "false"]);
  await click(".hz-pill");
  assert.deepEqual(await on(".hz-pill"), ["true", "false", "false", "false", "false"]);

  assert.deepEqual(await on("#alerts-toggle"), ["false"]);
  await inPage(() => localStorage.setItem("mp_alerts", "1"));
  await openPage();
  assert.deepEqual(await on("#alerts-toggle"), ["true"]);
});

inChrome("a lost connection is announced, and so is its return, but not every refresh", async (t) => {
  const dashboard = server.api["/api/dashboard"];
  t.after(() => { server.api["/api/dashboard"] = dashboard; });
  await openPage();
  await inPage(() => {
    const line = document.querySelector("[role=status]");
    window.spoken = line.textContent ? [line.textContent] : [];
    new MutationObserver(() => window.spoken.push(line.textContent)).observe(line, { childList: true, characterData: true, subtree: true });
  });
  const answered = async (reply) => {
    server.api["/api/dashboard"] = reply;
    server.asked.length = 0;
    for (const times of [1, 2]) {
      await click("#refresh-now");
      await until("the server is asked", () => server.asked.filter((path) => path === "/api/dashboard").length === times);
      await until("the page has the answer", () => inPage((lost) => document.querySelector("#conn-dot").matches(".error") === lost, !reply));
    }
  };
  await answered(dashboard);
  await answered(undefined);
  await answered(dashboard);
  assert.deepEqual(await inPage(() => window.spoken), ["Connection lost. Trying again.", "Connected again."]);
});

/* ---------- reading it ---------- */
inChrome("all text has a contrast of at least 4.5 to 1", async (t) => {
  const lowScore = server.api["/api/dashboard"].stocks.opportunities[1].opportunity;
  const { tone } = lowScore;
  t.after(() => { lowScore.tone = tone; });
  lowScore.tone = "cool";
  await openPage();
  await click(".opp-card");
  await click("#backtest-run");
  await until("everything is drawn", () => inPage(() => !!document.querySelector(".modal .fallback-chart") && !!document.querySelector("#backtest-out .m-stat")));
  await until("nothing is still fading in", () => inPage(() => document.getAnimations().every((a) => a.effect.getTiming().iterations === Infinity)));
  const faint = await inPage(() => {
    const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    const paint = (colour, alpha = 1) => { pixel.globalAlpha = alpha; pixel.fillStyle = colour; pixel.fillRect(0, 0, 1, 1); };
    const luminance = () => [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (e) => {
      const styles = [];
      for (let box = e; box; box = box.parentElement) styles.unshift(getComputedStyle(box));
      styles.forEach((style) => paint(style.backgroundColor));
      const behind = luminance();
      paint(getComputedStyle(e).color, styles.reduce((alpha, style) => alpha * style.opacity, 1));
      const [dark, light] = [behind, luminance()].sort((a, b) => a - b);
      return (light + 0.05) / (dark + 0.05);
    };
    const found = new Set();
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const e = texts.currentNode.parentElement;
      if (!texts.currentNode.data.trim() || !e.checkVisibility() || e.closest("script, [aria-hidden=true]")) continue;
      if (contrast(e) < 4.5) found.add(`${e.className || e.tagName}: ${contrast(e).toFixed(2)}`);
    }
    return [...found];
  });
  assert.deepEqual(faint, []);
});

inChrome("the countdown fits inside the refresh button", async () => {
  await openPage();
  const [button, count] = await inPage(() => ["#refresh-now", "#countdown"].map((id) => document.querySelector(id).getBoundingClientRect().toJSON()));
  assert.ok(count.top >= button.top && count.bottom <= button.bottom, `the number ends ${count.bottom - button.bottom}px below the button`);
});
