// js/ui/dom.js h() / append(): a node made in another window (the panel popup, the PiP, the Android app's panel
// window — the 客厅 view draws its canvases with that window's document) is appended as a node, not as the text
// "[object HTMLCanvasElement]" (found on Android: the 客厅 tab in the floating pet's panel showed that text).

import { test } from "node:test";
import assert from "node:assert/strict";

class Node {}
class Text extends Node { constructor(t) { super(); this.data = String(t); } }
class El extends Node {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.childNodes = []; this.classList = { add() {} }; }
  setAttribute() {}
  addEventListener() {}
  append(...n) { this.childNodes.push(...n); }
}
globalThis.Node = Node;
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text(t) };
const { h, append } = await import("../js/ui/dom.js");

/** A canvas from another window: a real DOM node there, but not an instance of this window's Node. */
const foreign = () => ({ nodeType: 1, nodeName: "CANVAS", toString: () => "[object HTMLCanvasElement]" });

test("h() keeps a node from another window as a node", () => {
  const c = foreign();
  const el = h("div.lw", c, "名字");
  assert.equal(el.childNodes[0], c);
  assert.ok(el.childNodes[1] instanceof Text);
  assert.equal(el.childNodes[1].data, "名字");
});

test("a node from another window in the attrs position is a child, not attributes", () => {
  const c = foreign();
  const el = h("div", c);
  assert.deepEqual(el.childNodes, [c]);
});

test("plain values still become text; objects that only look a bit like nodes too", () => {
  const el = append(new El("div"), [1, "a", { nodeType: "1" }, null, false]);
  assert.deepEqual(el.childNodes.map((n) => n.data), ["1", "a", "[object Object]"]);
});
