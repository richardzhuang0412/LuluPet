// 「复制邀请」 / 「复制配对码」 (Windows VM run 2: 「没复制上，稍后再试」 every time). On Windows the Electron pages have no
// clipboard permission at all: the main process writes it (desktop bridge copyText). In a browser, copy with the
// clipboard of the window the person is in: in 桌宠模式 the panel is its own window, the main page is not focused then
// and its navigator.clipboard refuses the write.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function fakeDoc(name, focused, log) {
  return {
    hasFocus: () => focused.has(name),
    defaultView: { navigator: { clipboard: { writeText: async (t) => { if (!focused.has(name)) throw new Error("Document is not focused"); log.push([name, t]); } } } },
  };
}

test("copyText writes through the focused window: the panel's own window while it has one, else the main page", async () => {
  const focused = new Set(["panel"]), log = [];
  const main = fakeDoc("main", focused, log), panel = fakeDoc("panel", focused, log);
  globalThis.document = main;
  try {
    const { copyText, setToastDoc } = await import("../js/ui/dom.js");
    setToastDoc(panel);
    await copyText("G1-INVITE");
    assert.deepEqual(log, [["panel", "G1-INVITE"]], "panel window focused → its clipboard");
    focused.clear(); focused.add("main");
    await copyText("R1-CODE");
    assert.deepEqual(log.at(-1), ["main", "R1-CODE"], "main page focused → the main clipboard");
    setToastDoc(null);
    await copyText("again");
    assert.deepEqual(log.at(-1), ["main", "again"], "no panel window → the main page");
  } finally {
    delete globalThis.document;
  }
});

test("copyText on Windows goes through the desktop bridge (main process), and a refusal is an error", async () => {
  const calls = [];
  globalThis.luluDesktop = { copyText: async (t) => { calls.push(t); return t !== "no"; } };
  try {
    const { copyText } = await import("../js/ui/dom.js");
    await copyText("G1-INVITE");
    assert.deepEqual(calls, ["G1-INVITE"]);
    await assert.rejects(copyText("no"));
  } finally {
    delete globalThis.luluDesktop;
  }
});

test("the UI copies only through copyText (no navigator.clipboard elsewhere in web/js)", () => {
  const root = join(HERE, "../js");
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".js")) files.push(p); } };
  walk(root);
  const users = files.filter((p) => !p.endsWith(join("ui", "dom.js")) && readFileSync(p, "utf8").includes("navigator.clipboard"));
  assert.deepEqual(users, []);
});
