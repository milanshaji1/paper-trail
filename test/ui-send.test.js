import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { send } from "../public/send.js";

test("asking the server for a change ends in its reply or in a plain reason", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/done") res.end('{"risk":"low"}');
    else if (req.url === "/refused") res.writeHead(403).end('{"error":"Not from this address."}');
    else res.writeHead(502).end("<h1>Bad gateway</h1>");
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const site = `http://127.0.0.1:${server.address().port}`;

  assert.deepEqual(await send(`${site}/done`), { risk: "low" });
  await assert.rejects(send(`${site}/refused`), { message: "Not from this address." });
  await assert.rejects(send(`${site}/broken`), { message: "The server answered with status 502." });

  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await assert.rejects(send(`${site}/done`), { message: "Could not reach the server." });
});
