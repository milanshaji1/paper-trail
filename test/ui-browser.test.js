// Checks that need a real page. The dashboard is opened in headless Chrome and
// fed the made-up replies in fixtures/api.json. Nothing outside this machine is
// contacted. Skipped where there is no Chrome; CHROME_PATH can point to one.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const CHROME = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((file) => file && fs.existsSync(file));

/* ---------- the dashboard, with canned replies ---------- */
const PUBLIC = new URL("../public/", import.meta.url);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const fixture = fs.readFileSync(new URL("./fixtures/api.json", import.meta.url), "utf8");
const age = Date.now() - JSON.parse(fixture).madeAt;
const api = JSON.parse(fixture, (key, value) => (typeof value === "number" && value > 1.7e12 ? value + age : value));

const posts = []; // what the page asked the server to change
let refusal = ""; // set this and every such request is turned down with this reason

const site = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const file = new URL(pathname === "/" ? "index.html" : `.${pathname}`, PUBLIC);
  if (req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    posts.push([pathname, req.headers["content-type"], JSON.parse(body || "null")]);
  }
  if (req.method === "POST" && refusal) res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: refusal }));
  else if (api[pathname]) res.setHeader("Content-Type", "application/json").end(JSON.stringify(api[pathname]));
  else if (fs.existsSync(file)) res.setHeader("Content-Type", TYPES[path.extname(pathname) || ".html"] ?? "text/plain").end(fs.readFileSync(file));
  else res.writeHead(404).end();
});

/* ---------- Chrome, driven over a pipe with its own debugging protocol ---------- */
let chrome, profile, session, lastId = 0;
const waiting = new Map();

function send(method, params = {}) {
  const id = ++lastId;
  chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + "\0");
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}
function receive(message) {
  const { resolve, reject } = waiting.get(message.id) ?? {};
  if (message.error) reject?.(new Error(message.error.message));
  else resolve?.(message.result);
}

// Run a function inside the page and return its result.
async function inPage(fn, ...args) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
async function until(what, check) {
  for (const end = Date.now() + 10e3; Date.now() < end; await new Promise((done) => setTimeout(done, 30))) {
    if (await check()) return;
  }
  throw new Error(`gave up waiting until ${what}`);
}
async function openPage(width, height = 900) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  await send("Page.navigate", { url: `http://127.0.0.1:${site.address().port}/` });
  await until("the page is drawn", () => inPage(() => /^updated/.test(document.querySelector("#last-updated")?.textContent)));
}

before(async () => {
  if (!CHROME) return;
  await once(site.listen(0, "127.0.0.1"), "listening");
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-chrome-"));
  chrome = spawn(CHROME, [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  let buffer = "";
  chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    const messages = (buffer + chunk).split("\0");
    buffer = messages.pop();
    messages.forEach((message) => receive(JSON.parse(message)));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  ({ sessionId: session } = await send("Target.attachToTarget", { targetId, flatten: true }));
});

after(async () => {
  if (!CHROME) return;
  site.close();
  site.closeAllConnections();
  chrome.kill();
  await once(chrome, "exit");
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const inChrome = (name, fn) => test(name, { skip: CHROME ? false : "no Chrome here" }, fn);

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

inChrome("the autopilot's tables show all of their columns on a wide screen", async () => {
  await openPage(1440);
  const cutOff = await inPage(() =>
    [...document.querySelectorAll("#autopilot .table-wrap")].filter((wrap) => wrap.scrollWidth > wrap.clientWidth).map((wrap) => wrap.firstElementChild.id));
  assert.deepEqual(cutOff, []);
});

inChrome("every figure has a label and a value in the shared style", async () => {
  await openPage(1440);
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

    await inPage(() => document.querySelector(".opp-card:not(.skel)").click());
    await until("the stock panel is drawn", () => inPage(() => !!document.querySelector(".modal .fallback-chart")));
    assert.equal(await hidden(".modal"), 0, "pixels hidden to the right of the stock panel");
    assert.equal(await hidden(".modal .an-chart"), 0, "pixels hidden to the right of its chart");
  });
}

/* ---------- the two simulated books ---------- */
const textOf = (selector) => inPage((selector) => document.querySelector(selector).innerText, selector);

inChrome("the header follows the server's clock, not the feed", async () => {
  assert.ok(api["/api/dashboard"].stocks.indices.every((index) => index.marketState === "REGULAR"), "the feed says every index is trading");
  await openPage(1440);
  assert.match(await textOf("#market-state"), /^US market closed$/i);
});

inChrome("both books show SPY beside their own return, and the date their rules changed", async () => {
  await openPage(1440);
  for (const book of ["paper", "momentum"]) {
    assert.match(await textOf(`#${book}-stats`), /SPY since \d{4}-\d\d-\d\d\s+\+2\.17%/i);
    assert.match(await textOf(`#${book}-notes`), /^The rules of this book changed on \d{4}-\d\d-\d\d/);
  }
  assert.match(await textOf("#paper-earnings"), /^Some earnings dates are missing/);
});

inChrome("pinned holdings are listed apart from the engine's own positions", async () => {
  await openPage(1440);
  const symbols = (table) => inPage((table) => [...document.querySelectorAll(`${table} .sym`)].map((cell) => cell.textContent), table);
  assert.deepEqual(await symbols("#paper-positions"), ["EXMP"]);
  assert.deepEqual(await symbols("#paper-pinned"), ["HOLD.AX"]);
});

/* ---------- asking the server to change something ---------- */
const answer = (yes) => inPage((yes) => { window.confirm = () => yes; }, yes);
const click = (selector) => inPage((selector) => document.querySelector(selector).click(), selector);
const JSON_TYPE = "application/json";

inChrome("closing a pinned holding asks first, then tells the server", async () => {
  await openPage(1440);
  posts.length = 0;
  await answer(false);
  await click("[data-close]");
  await answer(true);
  await click("[data-close]");
  await until("the server is told", () => posts.length > 0);
  assert.deepEqual(posts, [["/api/paper/position/close", JSON_TYPE, { symbol: "HOLD.AX" }]]);
  assert.equal(await inPage(() => document.querySelector("#modal").hidden), true, "the row under the button must not open");
});

for (const [button, line, request] of [
  ["#paper-reset", "#paper-error", ["/api/paper/reset", JSON_TYPE, { risk: "low" }]],
  ["#momentum-reset", "#momentum-error", ["/api/momentum/reset", JSON_TYPE, {}]],
  ["[data-close]", "#paper-error", ["/api/paper/position/close", JSON_TYPE, { symbol: "HOLD.AX" }]],
  ["#backtest-run", "#backtest-out", ["/api/backtest", JSON_TYPE, { risk: "low" }]],
]) {
  inChrome(`a refused ${request[0]} says why`, async (t) => {
    await openPage(1440);
    await answer(true);
    posts.length = 0;
    refusal = "Only the computer that runs PaperTrail can change this.";
    t.after(() => { refusal = ""; });
    await click(button);
    await until("the reason is shown", async () => (await textOf(line)) === refusal);
    assert.deepEqual(posts, [request]);
  });
}

inChrome("the risk setting goes back when a change is cancelled or refused", async (t) => {
  await openPage(1440);
  t.after(() => { refusal = ""; });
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

  refusal = "Not from this address.";
  await answer(true);
  await choose();
  await goneBack();
  assert.equal(await textOf("#paper-error"), refusal);
});
