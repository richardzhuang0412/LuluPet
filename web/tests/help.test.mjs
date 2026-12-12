// The help page (web/help.html): shipped by both web deploys and the Windows client, self-contained (no external
// scripts or styles, its own CSP), the Firebase rules on it are exactly the ones in docs/firebase-setup.md, no real
// database host in it, and the app's 「帮助」 buttons open it the right way per platform.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePairCode } from "../js/help-page.js";
import { HELP_URL, helpTarget } from "../js/ui/help.js";
import { isValid, PAIR_CODE_ALPHABET } from "../js/core/paircode.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(join(repo, p), "utf8");
const html = read("web/help.html");
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

test("help: included in the staged site (public build, own Firebase Hosting) with its css and script", () => {
  const dir = mkdtempSync(join(tmpdir(), "lulupet-help-"));
  try {
    execFileSync("bash", ["-c", 'source scripts/lib/web_build.sh && web_stage "$1/public" 0.0.0', "_", dir], { cwd: repo, stdio: "pipe" });
    for (const f of ["help.html", "css/help.css", "js/help-page.js", "js/ui/help.js", "js/core/paircode.js"]) {
      assert.ok(existsSync(join(dir, "public", f)), `${f} staged`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The Windows installers copy all of web/ minus tests and dev harnesses.
  assert.match(read("scripts/windows_installers.sh"), /copy_tree web "\$STAGE\/extra\/web" \.\/tests \.DS_Store \.\/js\/ui\/dev/);
});

test("help: no external or inline scripts / styles; a strict CSP of its own", () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1);
  for (const [, attrs, body] of scripts) {
    const src = /\bsrc="([^"]+)"/.exec(attrs)?.[1];
    assert.ok(src, "every script has a src (no inline code)");
    assert.equal(body.trim(), "");
    assert.doesNotMatch(src, /^(https?:)?\/\//, `local script: ${src}`);
    assert.ok(existsSync(join(repo, "web", src)), `${src} exists`);
  }
  for (const [, href] of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g)) {
    assert.doesNotMatch(href, /^(https?:)?\/\//, `local link: ${href}`);
    assert.ok(existsSync(join(repo, "web", href)), `${href} exists`);
  }
  assert.doesNotMatch(html, /<style\b|\sstyle="|\son[a-z]+="|<iframe\b|<img\b[^>]*src="https?:/i);
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";
  for (const d of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(csp.includes(d), `CSP has ${d}`);
  }
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(html, /<meta name="viewport" content="width=device-width/);
});

test("help: links go only to the app, Firebase's console and the release downloads (no GitHub pages)", () => {
  const links = [...html.matchAll(/\bhref="([^"]+)"/g)].map((m) => m[1]).filter((u) => /^(https?:)?\/\//.test(u));
  assert.ok(links.length >= 4);
  const ok = /^https:\/\/(console\.firebase\.google\.com|github\.com\/richardzhuang0412\/LuluConnect\/releases\/latest\/download\/LuluPet(\.zip|-Windows-Setup-(x64|arm64)\.exe|-Linux-(x64|arm64)\.(deb|rpm|AppImage)|-Android\.apk))$/;
  assert.deepEqual(links.filter((u) => !ok.test(u)), []);
  // Same download files as the README's 下载安装 table.
  const readme = read("README.md");
  for (const u of links.filter((x) => x.includes("/download/"))) assert.ok(readme.includes(u), `README has ${u}`);
});

test("help: the rules block is exactly docs/firebase-setup.md's pairs + groups rules", () => {
  const doc = read("docs/firebase-setup.md");
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1].trimEnd());
  const full = blocks.find((b) => b.includes('"groups"'));
  assert.ok(full);
  assert.ok(full.includes(blocks[0].match(/".validate": ".*"/)[0]), "the full rules keep the pairs rules word for word");
  const shown = unescape(/<pre class="code" id="rules"[^>]*>([\s\S]*?)<\/pre>/.exec(html)[1]);
  assert.equal(shown, full);
  assert.doesNotThrow(() => JSON.parse(shown));
  assert.match(html, /data-copy="rules"/);
});

test("help: no real database host, pair code or e-mail (same checks as the Windows privacy scan)", () => {
  for (const f of ["web/help.html", "web/js/help-page.js", "web/js/ui/help.js", "web/css/help.css"]) {
    const s = read(f);
    assert.doesNotMatch(s, /[A-Za-z0-9-]+\.(firebaseio\.com|firebasedatabase\.app)/, f);
    assert.doesNotMatch(s, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, f);
    assert.doesNotMatch(s, /\bR1-[A-Z2-9]{6}-|\b[A-HJ-NP-Z2-9]{24}\b|G1-[A-Za-z0-9]{8}/, f);
  }
});

test("help: every section the app and the docs point at exists", () => {
  for (const id of ["firebase", "firebase-code", "firebase-group", "faq", "install", "relay", "relay-full", "update", "uninstall", "windows-blocked", "android-online", "solo"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.match(html, new RegExp(`id="${id}"`), `#${id}`);
  assert.equal(HELP_URL, "https://app.richzlulupet.com/help");
  assert.match(read("docs/firebase-setup.md"), /https:\/\/app\.richzlulupet\.com\/help/);
});

test("help: the generator makes valid 24-character pair codes from random bytes", () => {
  const seen = new Set();
  for (let i = 0; i < 50; i++) { const c = generatePairCode(); assert.ok(isValid(c), c); seen.add(c); }
  assert.equal(seen.size, 50);
  assert.equal(generatePairCode((n) => new Uint8Array(n).fill(255)), PAIR_CODE_ALPHABET[31].repeat(24));
  assert.equal(generatePairCode((n) => Uint8Array.from({ length: n }, (_, i) => i)), PAIR_CODE_ALPHABET.slice(0, 24));
});

test("help: 「帮助」 opens the page next to the app in a browser, the public page in the system browser on Windows", () => {
  assert.deepEqual(helpTarget("", { base: "https://app.richzlulupet.com/" }), ["tab", "https://app.richzlulupet.com/help.html"]);
  assert.deepEqual(helpTarget("firebase", { base: "https://x.web.app/?setup=solo" }), ["tab", "https://x.web.app/help.html#firebase"]);
  const desktop = { isDesktop: true, openExternal() {} };
  assert.deepEqual(helpTarget("relay-full", { desktop, base: "http://127.0.0.1:18760/?window=pet" }), ["external", "https://app.richzlulupet.com/help#relay-full"]);
  // Entry points: settings (full and 极简模式 share the settings tab's 「更多」), the first-run page, the Firebase panel.
  assert.match(read("web/js/ui/settings-tab.js"), /helpButton\("帮助 \/ 常见问题"\)/);
  assert.match(read("web/js/app.js"), /setChildren\(view\.setup, pick, pair\.el, solo\.el, foot\)/);
  assert.match(read("web/js/ui/setup.js"), /helpButton\([^)]*"firebase"/);
  // Windows keeps its guards: new windows to the app's own origin are denied, http(s) elsewhere goes to openExternal.
  const main = read("windows/main.js");
  assert.match(main, /if \(isWebURL\(url\) && !isAppURL\(url\)\) shell\.openExternal\(url\);\s*return \{ action: "deny" \};/);
  assert.match(main, /ipcMain\.on\("desktop:openExternal", \(event, url\) => \{\s*if \(fromApp\(event\) && isWebURL\(url\)\) shell\.openExternal\(url\);/);
});
