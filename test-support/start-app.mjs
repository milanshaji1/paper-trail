// Loads the real server with fake upstreams, an empty data folder and no API keys.
// Tests run its refresh jobs by hand, in the order they need.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import "./fake-upstreams.mjs";

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-"));
process.env.PAPERTRAIL_DATA_DIR = dataDir;
process.env.DJT_STATE_DIR = dataDir;

export const server = await import("../server.js");
// server.js loads a .env file if there is one. Tests must not depend on it.
for (const key of ["FINNHUB_API_KEY", "FRED_API_KEY", "COINGECKO_DEMO_KEY"]) delete process.env[key];

const listener = server.app.listen(0, "127.0.0.1");
await new Promise((resolve) => listener.once("listening", resolve));
listener.unref();
export const origin = `http://localhost:${listener.address().port}`;

export async function get(route) {
  const res = await fetch(origin + route);
  return { status: res.status, body: await res.json() };
}

export async function post(route, body = {}, headers = {}) {
  const res = await fetch(origin + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
