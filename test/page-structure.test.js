import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

// Browsers repair a misplaced closing tag without a word, by closing something
// else. That is how a whole panel once ended up behind the sidebar.
test("every closing tag in index.html closes the element that is open", () => {
  const NEVER_CLOSED = new Set(["meta", "link", "input", "br", "img", "hr"]);
  const open = [], problems = [];
  const page = html.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
  for (const tag of page.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi)) {
    const [, closing, name, rest] = tag;
    const line = page.slice(0, tag.index).split("\n").length;
    if (closing) {
      const last = open.pop();
      if (last?.name !== name) problems.push(`line ${line}: </${name}> closes <${last?.name}> from line ${last?.line}`);
    } else if (!rest.endsWith("/") && !NEVER_CLOSED.has(name)) {
      open.push({ name, line });
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(open, []);
});

test("the page carries the project's name, not its old one", () => {
  const words = html.replace(/<[^>]+>/g, "");
  assert.match(words, /PAPERTRAIL/);
  assert.doesNotMatch(words, /market\s*pulse/i);
});
