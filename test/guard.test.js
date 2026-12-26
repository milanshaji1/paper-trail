// Who may change a book: only a page or a tool on the computer that runs the app.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";

import { server, dataDir, origin, post } from "../test-support/start-app.mjs";
import { localWritesOnly } from "../lib/guard.js";

const { paper, momentum } = server;
const writes = ["/api/paper/reset", "/api/momentum/reset", "/api/paper/position", "/api/paper/position/close"];

beforeEach(() => {
  paper.reset("high");
  momentum.reset();
  paper.openManual({ symbol: "KO", price: 60, notional: 1000 });
});

test("another website cannot change either book", async () => {
  const started = momentum.state.createdAt;
  for (const route of writes) {
    for (const from of ["https://evil.example", "http://localhost:9999", "null"]) {
      const { status, body } = await post(route, {}, { Origin: from });
      assert.equal(status, 403, `${route} from ${from}`);
      assert.equal(typeof body.error, "string");
    }
  }
  assert.equal(paper.state.positions.length, 1);
  assert.equal(momentum.state.createdAt, started);
});

test("a body that is not JSON is refused", async () => {
  for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
    const { status, body } = await post("/api/paper/reset", "risk=low", { "Content-Type": type });
    assert.equal(status, 415, type);
    assert.equal(typeof body.error, "string");
  }
  assert.equal(paper.state.positions.length, 1);
});

test("a name that only points at this computer is refused", async () => {
  // DNS rebinding: evil.example resolves to 127.0.0.1, so Origin and Host agree.
  const { port } = new URL(origin);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ port, method: "POST", path: "/api/paper/reset", headers: { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}`, "Content-Type": "application/json" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end("{}");
  });
  assert.equal(status, 403);
  assert.equal(paper.state.positions.length, 1);
});

test("another device on the network is refused", () => {
  const ask = (remoteAddress) => {
    let status = 200;
    const res = { status(s) { status = s; return this; }, json() {} };
    localWritesOnly({ socket: { remoteAddress }, headers: { host: "localhost:4000" } }, res, () => {});
    return status;
  };
  assert.equal(ask("192.168.1.20"), 403);
  assert.equal(ask("::ffff:10.0.0.7"), 403);
  for (const own of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(ask(own), 200, own);
});

test("the dashboard's own page and a command on this computer still work", async () => {
  assert.equal((await post("/api/paper/reset", { risk: "low" }, { Origin: origin })).status, 200);
  assert.equal(paper.state.risk, "low");
  assert.equal((await post("/api/paper/reset", { risk: "high" })).status, 200);
  // The reset button on the momentum card sends no body and no content type.
  assert.equal((await fetch(`${origin}/api/momentum/reset`, { method: "POST" })).status, 200);
});

test("a reset leaves a dated copy of the old book", async () => {
  const copies = () => fs.readdirSync(dataDir).filter((f) => f.startsWith("paper.backup-"));
  const before = copies();
  await post("/api/paper/reset", { risk: "high" }, { Origin: origin });
  const [copy, ...others] = copies().filter((f) => !before.includes(f));
  assert.equal(others.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(`${dataDir}/${copy}`)).positions[0].symbol, "KO");
});
