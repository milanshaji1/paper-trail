import test from "node:test";
import assert from "node:assert/strict";
import { fetchTruthSocial } from "../lib/djt/sources.js";

/** A stand-in for the archive: newest first, served by byte range like the real one. */
function archive(t, { count, ranges = true }) {
  const posts = Array.from({ length: count }, (_, i) => ({
    id: String(count - i), created_at: new Date(Date.UTC(2026, 10, 3) - i * 60_000).toISOString(), content: "word ".repeat(100), url: "",
  }));
  const body = Buffer.from(JSON.stringify(posts));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, { method, headers }) => {
    if (method === "HEAD") return new Response(null, { headers: { "last-modified": "today" } });
    const end = Number(headers.Range.match(/bytes=0-(\d+)/)[1]);
    requests.push(end + 1);
    return ranges ? new Response(body.subarray(0, end + 1), { status: 206 }) : new Response(body);
  });
  return requests;
}
/** Everything up to this post was fetched by an earlier run. */
const seenUpTo = (id) => (post) => Number(post.id.slice(3)) <= id;

test("a busy day is read back to the last post seen", async (t) => {
  const requests = archive(t, { count: 1000 });
  const { posts, complete } = await fetchTruthSocial({}, { isSeen: seenUpTo(880) });
  const fresh = posts.filter((p) => !seenUpTo(880)(p));
  assert.equal(fresh.length, 120);
  assert.equal(complete, true);
  assert.equal(requests.length, 2);
});

test("a quiet day, and a first run, cost one small request", async (t) => {
  const requests = archive(t, { count: 1000 });
  await fetchTruthSocial({}, { isSeen: seenUpTo(995) });
  await fetchTruthSocial({});
  assert.deepEqual(requests, [24576, 24576]);
});

test("it stops at a limit, and says that posts are missing", async (t) => {
  const requests = archive(t, { count: 1000 });
  const { posts, complete } = await fetchTruthSocial({}, { isSeen: seenUpTo(0), maxBytes: 98304 });
  assert.equal(complete, false);
  assert.deepEqual(requests, [24576, 98304]);
  assert.ok(posts.length > 100);
});

test("a reply with no posts in it is an error, not a quiet day", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Back soon</html>", { status: 206 }));
  await assert.rejects(fetchTruthSocial({}), /no posts/);
});

test("a server that ignores the range cannot flood the state with the whole archive", async (t) => {
  archive(t, { count: 1000, ranges: false });
  const { posts, complete } = await fetchTruthSocial({}, { isSeen: seenUpTo(880) });
  assert.equal(posts.length, 80);
  assert.equal(posts[0].id, "ts_1000");
  assert.equal(complete, false);
});
