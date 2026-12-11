// The help page (help.html): 「复制」 buttons, the pair-code generator for one's own Firebase (the web and Windows
// clients have no 「生成」 for the 24-character code; the Mac's 「生成」 uses the same alphabet), and opening the FAQ item a
// link points at (help.html#relay-full). No network, no storage.

import { PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, isValid } from "./core/paircode.js";
import { copyText } from "./ui/dom.js";

/** A new 24-character pair code from crypto randomness (the alphabet has 32 letters: one byte & 31 each, no bias). */
export function generatePairCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = random(PAIR_CODE_LENGTH);
  let code = "";
  for (const b of bytes) code += PAIR_CODE_ALPHABET[b & 31];
  return code;
}

async function copy(text, node) {
  try {
    await copyText(text);
    return true;
  } catch {
    // No clipboard permission (an old browser, a non-secure origin): select it so ⌘C / Ctrl+C works.
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return false;
  }
}

function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  const target = id ? document.getElementById(id) : null;
  const details = target?.closest("details");
  if (details) { details.open = true; target.scrollIntoView({ block: "start" }); }
}

function init() {
  for (const btn of document.querySelectorAll("button[data-copy]")) {
    const label = btn.textContent;
    btn.addEventListener("click", async () => {
      const node = document.getElementById(btn.dataset.copy);
      if (!node || !node.textContent) return;
      const ok = await copy(node.textContent, node);
      btn.textContent = ok ? "复制好了 ✓" : "已选中，按 Ctrl+C / ⌘C 复制";
      btn.classList.toggle("done", ok);
      setTimeout(() => { btn.textContent = label; btn.classList.remove("done"); }, 2500);
    });
  }
  const gen = document.getElementById("gen-code");
  const out = document.getElementById("gen-out");
  const genCopy = document.getElementById("gen-copy");
  gen?.addEventListener("click", () => {
    const code = generatePairCode();
    if (!isValid(code)) return;
    out.textContent = code;
    genCopy.hidden = false;
    gen.textContent = "再生成一个";
  });
  addEventListener("hashchange", openFromHash);
  openFromHash();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}
