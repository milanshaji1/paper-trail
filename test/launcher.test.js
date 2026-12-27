// "Start PaperTrail.command" stops an earlier copy of the app before it starts a new one.
// It must not touch a browser that happens to be connected to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";

const launcher = fs.readFileSync(new URL("../Start PaperTrail.command", import.meta.url), "utf8");
const serverText = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");

const hasLsof = () => {
  try { execFileSync("lsof", ["-v"], { stdio: "ignore" }); return true; } catch { return false; }
};

test("the launcher finds only the server on the port", { skip: !hasLsof() && "lsof is not installed" }, async () => {
  const child = spawn(process.execPath, ["-e", 'const s = require("net").createServer(() => {}).listen(0, "127.0.0.1", () => console.log(s.address().port))']);
  try {
    const port = Number(await new Promise((resolve) => child.stdout.once("data", resolve)));
    const client = net.connect(port, "127.0.0.1");
    await new Promise((resolve) => client.once("connect", resolve));
    for (const [text, name] of [[launcher, "launcher"], [serverText, "message in server.js"]]) {
      const [command] = text.match(/lsof -ti tcp:(4000|\$\{PORT\})[^|)`]*?(?= 2>| \||\))/) ?? [];
      const out = execFileSync("sh", ["-c", command.replace(/tcp:\S+/, `tcp:${port}`)], { encoding: "utf8" });
      assert.deepEqual(out.trim().split("\n").map(Number), [child.pid], name);
    }
    client.destroy();
  } finally {
    child.kill();
  }
});

test("the launcher asks the server to stop, and does not force it", () => {
  assert.doesNotMatch(launcher, /kill -9/);
  assert.match(launcher, /xargs kill/);
});
