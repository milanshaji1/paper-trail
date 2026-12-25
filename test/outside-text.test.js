// Headlines, coin names and company summaries are written by strangers, and the page is
// built from strings. None of them may carry markup or a link that runs code.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { world } from "../test-support/fake-upstreams.mjs";
import { plain, httpUrl } from "../lib/plain.js";
import { fetchNews, fetchSymbolNews } from "../lib/news.js";
import { fetchProfile } from "../lib/profile.js";
import { fetchTopCrypto, fetchTrendingCrypto } from "../lib/crypto.js";
import { fetchScanUniverse } from "../lib/sp500.js";

const RUNS = '<img src=x onerror="alert(1)">';
const isInert = (...texts) => { for (const t of texts) assert.doesNotMatch(String(t ?? ""), /[<>"]|javascript:/i); };
const newsIsInert = (n) => isInert(n.title, n.link, n.source, n.topic);
beforeEach(() => { delete process.env.COINGECKO_DEMO_KEY; world.calls.length = 0; });

test("plain text keeps its meaning and loses its markup", () => {
  assert.equal(plain('Fed: "rates < 4%"'), "Fed: “rates ‹ 4%”");
  assert.equal(plain(null), "");
  isInert(plain(RUNS));
});

test("only web addresses are links", () => {
  assert.equal(httpUrl("https://example.com/a?b=c&d=e"), "https://example.com/a?b=c&d=e");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "/relative", "", null]) assert.equal(httpUrl(bad), "");
  isInert(httpUrl('https://a.b/" onmouseover="alert(2)'));
});

const item = (title, link, source = "Example News") =>
  `<item><title>${title}</title><link>${link}</link><source url="https://example.com">${source}</source><pubDate>Thu, 24 Dec 2026 15:00:00 GMT</pubDate></item>`;

test("a crafted headline reaches the page as harmless text", async () => {
  world.rss = `<rss>${[
    item("Shares jump &lt;img src=x onerror=alert(1)&gt; today", "https://a.b/&quot; onmouseover=&quot;alert(2)", "&lt;b&gt;Evil&lt;/b&gt;"),
    item("Encoded twice &amp;lt;script&amp;gt;", "javascript:alert(3)"),
    item("<![CDATA[Raw <script>alert(4)</script>]]>", "https://example.com/ok"),
    item("By number &#60;script&#62; &#x3c;b&#x3e; &#99999999;", "https://example.com/n"),
    item("AT&amp;T&#8217;s profit &quot;doubles&quot; - Example News", "https://example.com/t?a=1&amp;b=2"),
  ].join("")}</rss>`;
  const news = await fetchNews();
  assert.equal(news.length, 5);
  news.forEach(newsIsInert);
  assert.equal(news[1].link, "");
  assert.equal(news[1].title, "Encoded twice &lt;script&gt;", "decoded once only");
  assert.deepEqual([news[4].title, news[4].link], ["AT&T’s profit “doubles”", "https://example.com/t?a=1&b=2"]);
  (await fetchSymbolNews("KO", "Coca-Cola")).forEach(newsIsInert);
});

test("crafted coin names, tickers and pictures do nothing", async () => {
  const evil = { id: "evil", symbol: 'x" onclick="alert(1)', name: RUNS, image: "javascript:alert(1)", thumb: '" onerror="alert(1)' };
  world.coins.push(evil);
  world.trending.push(evil);
  for (const coin of [(await fetchTopCrypto()).at(-1), (await fetchTrendingCrypto())[0]]) {
    isInert(coin.symbol, coin.name, coin.image, coin.thumb);
    assert.equal(coin.id, "evil");
  }
});

test("a crafted company name in an index list does nothing", async () => {
  world.names = { AAAQ: 'Evil" onmouseover="alert(1) &amp; Sons', ABAQ: RUNS };
  const { list } = await fetchScanUniverse();
  const names = list.slice(0, 2).map((x) => x.name);
  isInert(...names);
  assert.match(names[0], /^Evil.* & Sons$/);
});

test("a crafted company summary does nothing", async () => {
  world.summary = { title: "Coca-Cola", extract: `A drinks company. ${RUNS}`, content_urls: { desktop: { page: "javascript:alert(1)" } } };
  const profile = await fetchProfile("KO", "Coca-Cola");
  assert.match(profile.extract, /^A drinks company\./);
  isInert(profile.title, profile.extract, profile.url);
});

test("the CoinGecko key is sent when there is one", async () => {
  await fetchTopCrypto();
  process.env.COINGECKO_DEMO_KEY = "demo-key";
  await fetchTopCrypto();
  assert.deepEqual(world.calls.map((c) => c.headers["x-cg-demo-api-key"]), [undefined, "demo-key"]);
});
