import test from "node:test";
import assert from "node:assert/strict";
import { send } from "../lib/telegram.js";

/** Pretend a bot is set up, and answer its one request with `reply`. */
function bot(t, reply) {
  for (const [key, value] of [["TELEGRAM_BOT_TOKEN", "123:secret"], ["TELEGRAM_CHAT_ID", "1"]]) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  t.mock.method(globalThis, "fetch", reply);
}

test("a timeout is reported and worth retrying, not thrown", async (t) => {
  bot(t, async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
  const r = await send("x");
  assert.equal(r.sent, false);
  assert.equal(r.retryable, true);
  assert.match(r.reason, /TimeoutError/);
});

test("the reason for a failure never contains the bot token", async (t) => {
  bot(t, async (url) => { throw new TypeError(`Failed to parse URL from ${url}`); });
  assert.doesNotMatch((await send("x")).reason, /secret/);
});

test("a busy Telegram is worth retrying and a refused message is not", async (t) => {
  let status = 429;
  bot(t, async () => new Response("{}", { status }));
  assert.equal((await send("x")).retryable, true);
  status = 502;
  assert.equal((await send("x")).retryable, true);
  status = 400;
  assert.equal((await send("x")).retryable, false);
});
