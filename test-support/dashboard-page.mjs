// The dashboard in a real page, for tests. It runs in headless Chrome and gets
// the made-up replies in test/fixtures/api.json from a small local server, so
// nothing outside this machine is contacted. CHROME_PATH can name the browser.
// Importing this file starts both. The tests are skipped if Chrome cannot start.

import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, after } from "node:test";

/* ---------- the server ---------- */
const PUBLIC = new URL("../public/", import.meta.url);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

const fixture = fs.readFileSync(new URL("../test/fixtures/api.json", import.meta.url), "utf8");
const age = Date.now() - JSON.parse(fixture).madeAt;

export const server = {
  // What it answers, with every time in it moved up to now.
  api: JSON.parse(fixture, (key, value) => (typeof value === "number" && value > 1.7e12 ? value + age : value)),
  asked: [], // the paths it was asked for
  posts: [], // what it was asked to change: [path, content type, body]
  refusal: "", // when set, every request for a change is turned down with this reason
};

const listener = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const file = new URL(pathname === "/" ? "index.html" : `.${pathname}`, PUBLIC);
  const json = (status, reply) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  server.asked.push(pathname);
  if (req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    server.posts.push([pathname, req.headers["content-type"], JSON.parse(body || "null")]);
    if (server.refusal) return json(403, { error: server.refusal });
  }
  if (server.api[pathname]) return json(200, server.api[pathname]);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file.pathname)] ?? "text/plain" }).end(fs.readFileSync(file));
});

/* ---------- Chrome, over a pipe, in its own debugging protocol ---------- */
let chrome, profile, session, lastId = 0;
const waiting = new Map();

export function send(method, params = {}) {
  const id = ++lastId;
  chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + "\0");
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

function receive({ id, error, result }) {
  const { resolve, reject } = waiting.get(id) ?? {};
  waiting.delete(id);
  if (error) reject?.(new Error(error.message));
  else resolve?.(result);
}

async function start() {
  const program = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((file) => file && fs.existsSync(file));
  if (!program) throw new Error("Chrome was not found");

  await once(listener.listen(0, "127.0.0.1"), "listening");
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-chrome-"));
  chrome = spawn(program, [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  chrome.stdio[3].on("error", () => {}); // a write to a browser that has gone; the race below reports it

  let buffer = "";
  chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    const messages = (buffer + chunk).split("\0");
    buffer = messages.pop();
    messages.forEach((message) => receive(JSON.parse(message)));
  });

  const giveUp = new Promise((resolve, reject) => setTimeout(reject, 20e3, new Error("Chrome did not start in 20 seconds")).unref());
  const gone = once(chrome, "exit").then(() => { throw new Error("Chrome stopped as soon as it started"); });
  await Promise.race([gone, giveUp, attach()]);
}

async function attach() {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  ({ sessionId: session } = await send("Target.attachToTarget", { targetId, flatten: true }));
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
}

async function stop() {
  listener.close();
  listener.closeAllConnections();
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill();
    await once(chrome, "exit");
  }
  // Chrome's helpers can still write here just after Chrome has gone. On Node 22, rmSync lists
  // a folder only once, so its retries would never remove what they add.
  if (profile) await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const skip = await start().then(() => false, (err) => err.message);
after(stop);
export const inChrome = (name, fn) => test(name, { skip, timeout: 60e3 }, fn);

/* ---------- the page ---------- */
export async function openPage(width = 1440, height = 900) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  await send("Page.navigate", { url: `http://127.0.0.1:${listener.address().port}/` });
  await until("the page is drawn", async () => {
    const line = await inPage(() => document.querySelector("#last-updated")?.textContent ?? "");
    if (line.includes("error")) throw new Error(`the page could not draw its data: ${line}`);
    return line.startsWith("updated");
  });
}

// Run a function inside the page and return its result.
export async function inPage(fn, ...args) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

export async function until(what, check) {
  for (const end = Date.now() + 10e3; Date.now() < end; await new Promise((done) => setTimeout(done, 30))) {
    if (await check()) return;
  }
  throw new Error(`gave up waiting until ${what}`);
}

const KEYS = { Tab: ["Tab", 9], Enter: ["Enter", 13, "\r"], Escape: ["Escape", 27], Space: [" ", 32, " "] };
export async function press(code) {
  const [key, windowsVirtualKeyCode, text] = KEYS[code];
  await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
}

export const click = (selector) => inPage((selector) => document.querySelector(selector).click(), selector);
export const textOf = (selector) => inPage((selector) => document.querySelector(selector).innerText, selector);
