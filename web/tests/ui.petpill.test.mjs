// v0.27.1: the 桌宠 window's connection pill must never cover 💬 / 📌 / 🍊 (Windows VM test v0.27: the red
// 「噜噜中转现在太挤了，正在等它空出来」 sat on top of the buttons and 🍊 could not be clicked).
// CSS geometry is pinned here (the pill's top is computed from the same variables as the button row); the real layout
// at every pet size is checked headless in design/v0271-fixes (scripts/shot.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.location ??= new URL("http://127.0.0.1/");
const css = readFileSync(new URL("../css/app.css", import.meta.url), "utf8");
const { connectionLine, connChildren } = await import("../js/ui/status.js");
const { linkShort, LINK_TEXT } = await import("../js/core/link.js");
const { petWindowSize } = await import("../js/ui/petwindow-math.js");

const rule = (sel) => {
  const i = css.indexOf(sel + " {");
  assert.ok(i >= 0, `rule ${sel}`);
  return css.slice(i, css.indexOf("}", i));
};
const px = (decls, name) => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(decls)?.[1]);

test("pet mode: the status pill sits below the 💬 / 🍊 row, never on it", () => {
  const body = rule("body.pet-mode");
  const top = px(body, "--pet-tools-top"), size = px(body, "--pet-tool");
  assert.ok(top >= 0 && size > 0);
  assert.match(rule("body.pet-mode .world-tools"), /top:\s*var\(--pet-tools-top\)/);
  assert.match(rule("body.pet-mode .world-btn"), /width:\s*var\(--pet-tool\);\s*height:\s*var\(--pet-tool\)/);
  const bar = rule("body.pet-mode .titlebar");
  const m = /top:\s*calc\(var\(--pet-tools-top\)\s*\+\s*var\(--pet-tool\)\s*\+\s*(\d+)px\)/.exec(bar);
  assert.ok(m && Number(m[1]) >= 2, "the pill's top = below the buttons + a gap");
  assert.match(bar, /left:\s*4px/, "bounded by the window on both sides");
  assert.match(rule("body.pet-mode .titlebar .conn:not(:empty), body.pet-mode .titlebar .update:not([hidden])"), /max-width:\s*100%/);
});

test("pet mode: the pill shows the short form; the sentence on a tap", () => {
  assert.match(css, /\.conn-short \{ display: none; \}/);
  assert.match(css, /body\.pet-mode \.conn \.conn-full \{ display: none; \}/);
  assert.match(css, /body\.pet-mode \.conn\.open \.conn-full \{ display: inline; \}/);
  assert.match(css, /body\.pet-mode \.titlebar \.conn\.open:not\(:empty\) \{ white-space: normal;/);
});

test("short status words fit the smallest pet window", () => {
  const smallest = petWindowSize(0.6).width;   // 180 px
  const widthPx = (s) => [...s].reduce((a, c) => a + (c === "\uFE0F" ? 0 : /[\x20-\x7e]/.test(c) ? 6.5 : 12), 0) + 16;   // 11 px font + padding
  const lines = [
    connectionLine("offline", null, { trouble: "busy", hosted: true }),
    connectionLine("offline", null, { trouble: "unreachable", hosted: true }),
    connectionLine("offline", null, { trouble: "unreachable", hosted: false }),
    connectionLine("offline", null, { trouble: "offline", hosted: true }),
    connectionLine("offline"), connectionLine("connecting"), connectionLine("polling"), connectionLine("misconfigured", 404),
  ];
  for (const l of lines) {
    assert.ok(l.short && l.text, JSON.stringify(l));
    assert.ok(widthPx(l.short) <= (smallest - 8) * 0.7, `${l.short}: one short line even in the smallest window`);
  }
  assert.equal(lines[0].text, LINK_TEXT.busy, "the sentence is unchanged");
  assert.equal(lines[0].short, "⚠️ 中转太挤");
  assert.equal(linkShort("busy", false), "⚠️ 连不上数据库", "own database: never 「中转」");
});

test("connChildren: both forms, nothing when connected", () => {
  const make = (sel, text) => ({ sel, text });
  assert.deepEqual(connChildren(null, make), []);
  assert.deepEqual(connChildren({ text: "连接中…", short: "连接中…" }, make), [{ sel: "span.conn-full", text: "连接中…" }, { sel: "span.conn-short", text: "连接中…" }]);
  assert.deepEqual(connChildren({ text: "x" }, make)[1], { sel: "span.conn-short", text: "x" });
});
