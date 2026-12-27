// The pretend services skip the app's pauses. That must not hurry Node itself.
import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import http from "node:http";
import "../test-support/fake-upstreams.mjs";

test("the app's pauses are skipped, but a slow connection to it still gets its time", async (t) => {
  const started = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.ok(performance.now() - started < 1000, "a pause was not skipped");

  const server = http.createServer((req, res) => res.end("here"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { lookup } = dns;
  t.after(() => { dns.lookup = lookup; });
  dns.lookup = (...args) => { // as on a busy machine
    const until = performance.now() + 150;
    const wait = () => (performance.now() < until ? setImmediate(wait) : lookup(...args));
    wait();
  };
  const reply = await fetch(`http://localhost:${server.address().port}/`);
  assert.equal(await reply.text(), "here");
});
