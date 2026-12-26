import { test } from "node:test";
import assert from "node:assert/strict";
import { escHtml, num, cssToken, safeUrl, outLink } from "../public/safe.js";
import { fmtNum, fmtPrice, fmtPct, fmtCompact, fmtDate, cls, ago } from "../public/format.js";

test("a value that is not a number is shown as a dash, never as itself", () => {
  for (const bad of [null, undefined, "", "<b>12</b>", NaN, Infinity, {}]) {
    for (const format of [num, fmtNum, fmtPrice, fmtPct, fmtCompact, fmtDate, ago]) assert.equal(format(bad), "—", `${format.name}(${bad})`);
    assert.equal(cls(bad), "");
  }
});

test("numbers keep the format the page has always used", () => {
  assert.equal(fmtNum(1234.5), "1,234.50");
  assert.equal(fmtNum(61.4, 0), "61");
  assert.deepEqual([1210.55, 12, 0.8412, 0.00001234].map(fmtPrice), ["1,210.55", "12.00", "0.8412", "0.000012"]);
  assert.deepEqual([1.234, 0, -5].map(fmtPct), ["+1.23%", "+0.00%", "-5.00%"]);
  assert.deepEqual([1.8e12, 4.12e9, 2.5e6, 41900, 12].map(fmtCompact), ["1.80T", "4.12B", "2.50M", "41.9K", "12"]);
  assert.deepEqual([1, 0, -1].map(cls), ["up", "up", "down"]);
  assert.deepEqual([20e3, 32 * 6e4, 3 * 36e5].map((age) => ago(Date.now() - age)), ["20s ago", "32m ago", "3h ago"]);
});

test("a date is kept on one line", () => {
  assert.equal(fmtDate(Date.UTC(2026, 9, 24, 23, 59)), `<span class="date">2026-10-24</span>`);
});

test("text is escaped for use between tags and inside quoted attributes", () => {
  assert.equal(escHtml(`<b title="x">Tom & 'Jerry'</b>`), "&lt;b title=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/b&gt;");
  assert.equal(escHtml(null), "");
  assert.equal(escHtml(undefined), "");
});

test("a class name is one plain word", () => {
  assert.equal(cssToken("up-chip"), "up-chip");
  assert.equal(cssToken(`good" onclick="x`), "unknown");
  assert.equal(cssToken(null), "unknown");
});

test("only whole http and https addresses are used as links", () => {
  assert.equal(safeUrl("https://news.example/a?b=1&c=2"), "https://news.example/a?b=1&amp;c=2");
  assert.equal(safeUrl(`https://news.example/" onmouseover="x`), "https://news.example/%22%20onmouseover=%22x");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "/relative", "", null, undefined]) assert.equal(safeUrl(bad), "", String(bad));
});

test("a headline without a usable link is still shown, as plain text", () => {
  assert.equal(outLink("https://news.example/1", "Up & away"), `<a href="https://news.example/1" target="_blank" rel="noopener">Up &amp; away</a>`);
  assert.equal(outLink("javascript:alert(1)", "Up & away"), "<a>Up &amp; away</a>");
});
