// v0.30 👗 造型衣橱: the model (js/core/wardrobe.js — sections, badges, seasonal availability, pin / auto-rotation,
// 新 = newest `since` and 「不想自动换到它」, both the Mac's rules), the controller's rotation pool, the thumbnail sheets in web/assets (manifest `outfitThumbs`, one per character, every outfit a cell, budget),
// that the pictures stay off the first screen (requested only when a wardrobe / 「看看样子」 grid is shown), and the
// wiring: 🍊 menu, 设置 →「我」, 群资料 / 一个人用 pickers, the Windows / Linux tray.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from '../js/core/wardrobe.js';
import * as O from '../js/core/outfits.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, '..', 'assets');
const read = (p) => readFileSync(join(HERE, '..', '..', p), 'utf8');
const manifestBytes = readFileSync(join(ASSETS, 'manifest.json'));
const manifest = JSON.parse(manifestBytes.toString('utf8'));
const KB = 1024;

const JULY = Date.UTC(2026, 6, 1, 12);
const DEC = Date.UTC(2026, 11, 11, 12);
const NEW_YEAR = Date.UTC(2027, 1, 6, 12);   // 2027 正月初一
const FIX = [
  { id: 'classic', label: '经典', season: null, trial: false },
  { id: 'bear', label: '小熊', season: null, trial: false, since: '0.9' },
  { id: 'xmastree', label: '圣诞树', season: 'christmas', trial: false, since: '0.28' },
  { id: 'xingshi', label: '醒狮新年', season: 'springFestival', trial: false, since: '0.28.0' },
  { id: 'frog', label: '青蛙帽', season: null, trial: true, since: '0.10' },
];
const model = (o = {}) => W.wardrobeModel({ outfits: FIX, current: 'classic', now: JULY, tz: 'UTC', ...o });
const card = (m, id) => m.sections.flatMap((s) => s.cards).find((c) => c.id === id);

test('model: sections 日常 / 节日限定 / 试玩, in manifest order; empty ones left out', () => {
  const m = model();
  assert.deepEqual(m.sections.map((s) => [s.title, s.cards.map((c) => c.id)]),
    [['日常', ['classic', 'bear']], ['节日限定', ['xmastree', 'xingshi']], ['试玩', ['frog']]]);
  const plain = W.wardrobeModel({ outfits: FIX.slice(0, 2), current: 'bear', now: JULY, tz: 'UTC' });
  assert.deepEqual(plain.sections.map((s) => s.id), ['daily']);
});

test('model: badges 当前 / 已固定 / 节日限定 / 新 and the accessible name', () => {
  let m = model({ current: 'bear', pinned: 'bear' });
  assert.deepEqual(W.badges(card(m, 'bear')).map((b) => b.text), ['当前', '已固定']);
  assert.deepEqual(W.badges(card(m, 'classic')), []);
  assert.deepEqual(W.badges(card(m, 'xmastree')).map((b) => b.kind), ['seasonal', 'new']);
  assert.deepEqual(W.badges(card(m, 'frog')).map((b) => b.kind), ['trial']);
  assert.equal(W.cardName(card(m, 'bear')), '小熊，当前，已固定');
  assert.equal(W.cardName(card(m, 'xmastree')), '圣诞树，节日限定，新，12 月可以穿，现在不能换');
  // 新 (Mac Wardrobe.newestSince): the newest `since` batch, by version — 0.28 = 0.28.0 > 0.10 > 0.9 (not as strings)
  assert.deepEqual(m.sections.flatMap((s) => s.cards).filter((c) => c.isNew).map((c) => c.id), ['xmastree', 'xingshi']);
  assert.equal(m.newCount, 2);
  assert.deepEqual(W.badges(card(m, 'xingshi')).map((b) => b.text), ['节日限定', '新']);
  assert.equal(model({ outfits: FIX.map(({ since, ...o }) => o) }).newCount, 0, 'no `since` anywhere → no 新');
  assert.deepEqual(model({ outfits: [FIX[0], { ...FIX[1], since: '0.10' }, { ...FIX[4], since: '0.9.5' }] })
    .sections.flatMap((s) => s.cards).filter((c) => c.isNew).map((c) => c.id), ['bear']);
  assert.deepEqual([W.parseVersion('0.28'), W.parseVersion('v1.2.3'), W.parseVersion('0.x'), W.parseVersion(''), W.parseVersion('1.2.3.4')],
    [[0, 28, 0], [1, 2, 3], null, null, null]);
  assert.deepEqual(W.newestSince(FIX), [0, 28, 0]);
});

test('model: 「不想自动换到它」 — 不自动换 badge, never on 试玩, 随机换一套 only with another pickable outfit', () => {
  const m = model({ excluded: ['bear', 'frog', 'gone'] });
  assert.equal(card(m, 'bear').excluded, true);
  assert.equal(card(m, 'frog').excluded, false, '试玩 is never picked automatically anyway');
  assert.deepEqual([card(m, 'bear').canExclude, card(m, 'frog').canExclude], [true, false]);
  assert.deepEqual(W.badges(card(m, 'bear')).map((b) => [b.kind, b.text]), [['excluded', '不自动换']]);
  assert.equal(W.cardName(card(model({ current: 'bear', excluded: ['bear'] }), 'bear')), '小熊，当前，不自动换');
  assert.equal(card(m, 'bear').enabled, true, 'choosing it by hand still wears it');
  // July: the pool is classic + bear (seasonal out of season, frog is 试玩)
  assert.equal(model().canRandomize, true);
  assert.equal(model({ excluded: ['bear'] }).canRandomize, false, 'only classic left, and it is worn');
  assert.equal(model({ excluded: ['classic', 'bear', 'xmastree', 'xingshi'] }).canRandomize, true, 'all excluded = none excluded');
  assert.equal(model({ yielding: true }).canRandomize, false);
});

test('rotation pool and the stored exclusions (Mac OutfitRules.rotationPool / ConfigStore format)', () => {
  assert.deepEqual(O.rotationPool(['a', 'b', 'c'], ['b']), ['a', 'c']);
  assert.deepEqual(O.rotationPool(['a', 'b'], new Set(['a', 'b'])), ['a', 'b'], 'excluding everything = no preference');
  assert.deepEqual(O.rotationPool(['a', 'b'], []), ['a', 'b']);
  const opts = { ids: ['classic', 'bear', 'panda', 'frog'], trials: ['frog'] };
  let all = W.setExcluded({}, 'lulu', 'panda', true, opts);
  all = W.setExcluded(all, 'lulu', 'bear', true, opts);
  assert.deepEqual(all, { lulu: ['bear', 'panda'] }, 'sorted');
  assert.equal(W.setExcluded(all, 'lulu', 'bear', true, opts), null, 'already so');
  assert.equal(W.setExcluded(all, 'lulu', 'frog', true, opts), null, '试玩: no');
  assert.equal(W.setExcluded(all, 'lulu', 'nope', true, opts), null, 'unknown outfit: no');
  all = W.setExcluded({ ...all, lumei: ['lace'] }, 'lulu', 'bear', false, opts);
  assert.deepEqual(all, { lulu: ['panda'], lumei: ['lace'] });
  assert.deepEqual(W.setExcluded(all, 'lulu', 'panda', false, opts), { lumei: ['lace'] }, 'empty → the character entry goes');
});

test('model: seasonal availability — in season wearable, out of season not (unless pinned); 试玩 always', () => {
  let m = model();
  assert.equal(card(m, 'xmastree').enabled, false);
  assert.equal(card(m, 'xmastree').availability, '12 月可以穿');
  assert.equal(card(m, 'xingshi').availability, '春节前后半个月可以穿');
  assert.equal(card(m, 'frog').enabled, true);
  m = model({ now: DEC });
  assert.equal(card(m, 'xmastree').enabled, true);
  assert.equal(card(m, 'xmastree').inSeason, true);
  assert.equal(card(m, 'xmastree').availability, '圣诞期间 · 现在可以穿');
  assert.equal(card(m, 'xingshi').enabled, false);
  m = model({ now: NEW_YEAR });
  assert.equal(card(m, 'xingshi').enabled, true);
  assert.equal(card(m, 'xmastree').enabled, false);
  m = model({ current: 'xmastree', pinned: 'xmastree' });   // pinned in July: still worn and choosable
  assert.equal(card(m, 'xmastree').enabled, true);
  assert.equal(card(m, 'xmastree').current, true);
});

test('model: pin / auto-rotation state; my Mac holding the seat makes it read-only', () => {
  assert.deepEqual([model().pinned, model().auto, model().canChoose], [false, true, true]);
  const p = model({ pinned: 'classic' });
  assert.deepEqual([p.pinned, p.auto], [true, false]);
  const y = model({ yielding: true });
  assert.equal(y.canChoose, false);
  assert.equal(y.auto, false, 'no rotation here while the Mac decides');
  assert.ok(y.sections.flatMap((s) => s.cards).every((c) => !c.enabled));
  assert.equal(W.AUTO_MINUTES, 30);
  assert.match(read('web/js/ui/outfits.js'), /const AUTO_EVERY_MS = 30 \* 60_000;/, 'the switch text matches the rotation');
});

test('thumbnail geometry: background cell for the still, drawImage box for the hover animation', () => {
  const t = { w: 120, h: 160, cols: 8, count: 29 };
  assert.deepEqual(W.thumbStyle(t, 0, 60), { width: 60, height: 80, size: [480, 320], pos: [-0, -0] });
  assert.deepEqual(W.thumbStyle(t, 9, 120), { width: 120, height: 160, size: [960, 640], pos: [-120, -160] });
  const clip = { cols: 8, w: 151, h: 240, src: [211, 335], cells: 20 };
  const d = W.spriteDraw(clip, [-28, -10, 266, 354], 133, 9);
  assert.deepEqual([d.sx, d.sy, d.sw, d.sh], [151, 240, 151, 240]);
  assert.deepEqual([d.dx, d.dy, d.dw, d.dh], [14, 5, 105.5, 167.5]);
});

test('assets: one thumbnail sheet per character, every outfit a distinct cell, crops in cell aspect, ≤ 256 KB', () => {
  assert.deepEqual(Object.keys(manifest.outfitThumbs).sort(), ['lulu', 'lumei']);
  for (const [c, t] of Object.entries(manifest.outfitThumbs)) {
    const ch = manifest.characters[c];
    assert.match(t.file, new RegExp(`^outfits/${c}-thumbs\\.[0-9a-f]{10}\\.webp$`));
    const data = readFileSync(join(ASSETS, t.file));
    assert.equal(createHash('sha256').update(data).digest('hex').slice(0, 10), t.file.match(/\.([0-9a-f]{10})\.webp$/)[1]);
    assert.ok(data.length <= 256 * KB, `${c} ${data.length} B`);
    assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    assert.ok(data.toString('ascii', 12, 16) === 'VP8X', 'has alpha');
    assert.deepEqual([1 + data.readUIntLE(24, 3), 1 + data.readUIntLE(27, 3)], [t.cols * t.w, Math.ceil(t.count / t.cols) * t.h]);
    assert.deepEqual([t.w, t.h], [120, 160]);
    assert.equal(t.count, ch.order.length, `${c}: a cell for every outfit`);
    const cells = ch.order.map((o) => ch.outfits[o].thumb);
    assert.deepEqual([...cells].sort((a, b) => a - b), ch.order.map((_, i) => i), `${c}: distinct cells 0…n-1`);
    for (const o of ch.order) {
      const crop = ch.outfits[o].thumbCrop;
      assert.ok(Array.isArray(crop) && crop.length === 4 && crop.every(Number.isInteger), `${c}/${o} thumbCrop`);
      assert.ok(Math.abs(crop[2] / crop[3] - 120 / 160) < 0.01, `${c}/${o} crop in cell aspect`);
    }
  }
  assert.equal(manifest.characters.lulu.order.length, 29);
  assert.equal(manifest.characters.lumei.order.length, 16);
  // no stray files; totalBytes counts them (like every referenced asset)
  const names = new Set(Object.values(manifest.outfitThumbs).map((t) => t.file));
  for (const f of readdirSync(join(ASSETS, 'outfits'))) assert.ok(names.has(`outfits/${f}`), `stray outfits/${f}`);
  const referenced = new Set([...Object.values(manifest.clips).map((x) => x.file), ...manifest.stickers.map((s) => s.file), manifest.thumbs.file, ...names]);
  assert.equal(manifest.totalBytes, [...referenced].reduce((n, f) => n + readFileSync(join(ASSETS, f)).length, 0));
});

test('lazy: the pictures are not on the first screen — requested only by an open wardrobe / 「看看样子」 grid', () => {
  const ui = readdirSync(join(HERE, '..', 'js', 'ui'), { recursive: true }).filter((f) => f.endsWith('.js'));
  const users = ui.filter((f) => /outfitThumbs/.test(read(`web/js/ui/${f}`))).sort();
  assert.deepEqual(users, ['prefetch.js', 'wardrobe.js'], 'only the wardrobe and 「下载全部素材」 read them');
  assert.match(read('web/js/ui/prefetch.js'), /\.\.\.\(full \? \[[^\]]*\.\.\.files\(m\.outfitThumbs\)/, 'background prefetch: only with full');
  const app = read('web/js/app.js');
  assert.doesNotMatch(app, /outfitThumbs|outfitThumb\(/);
  for (const f of ['web/index.html', 'web/sw.js']) assert.doesNotMatch(read(f), /outfits\/|outfitThumbs/, f);
  const w = read('web/js/ui/wardrobe.js');
  // a 「看看样子」 grid draws nothing while closed
  assert.match(w, /function update\(\) \{\n\s+if \(grid\.hidden\) return;/);
  // the build's first-screen budget stays manifest + idles + sticker thumbs
  const build = read('tools/build_web_assets.py');
  assert.match(build, /first = worst_mine \+ worst_partner \+ len\(mdata\) \+ _written\[thumbs\['file'\]\]\n/);
  assert.match(build, /BUDGET_OUTFIT_THUMBS = 256 \* KB/);
});

test('wiring: 🍊 menu, 设置 →「我」, the tray, 群资料 / 一个人用 「看看样子」', () => {
  const app = read('web/js/app.js');
  assert.match(app, /\{ label: "造型衣橱 👗…", hint: outfits\.label\(\), onClick: \(\) => wardrobe\(\) \},\n\s+\{ label: "换个造型"/);
  assert.match(app, /label: "选择造型", disabled: outfits\.yielding\(\), submenu: v2\.outfits\.outfitMenu/, 'the text submenu (and 试玩造型) stays');
  assert.match(app, /window\.__luluOpenWardrobe = \(\) => \{ showPanel\("settings"\); openWardrobe\(\{ outfits \}\); \};/);
  assert.match(app, /refreshWardrobe\(\);/, 'an open wardrobe follows outfit changes');
  assert.match(app, /outfitLabel: \(\) => outfits\.label\(\), openWardrobe: \(\) => wardrobe\(\),/);
  const settings = read('web/js/ui/settings-tab.js');
  assert.match(settings, /"👗 造型衣橱…"/);
  assert.equal([...settings.matchAll(/outfitRow\(\),/g)].length, 2, '一个人用 and paired 「我」');
  const early = read('windows/renderer/desktop-early.js');
  assert.match(early, /payload\.sheet === "wardrobe" && typeof window\.__luluOpenWardrobe === "function"/);
  assert.match(read('web/js/ui/lounge/group-feature.js'), /h\("span\.set-right", outfit, look_\.button\)\) : null,\n\s+look \? look_\.grid : null\);/);
  assert.match(read('web/js/ui/solo-setup.js'), /h\("div\.wd-select-row", outfitSelect, lookPick\.button\), lookPick\.grid\)/);
  const w = read('web/js/ui/wardrobe.js');
  // tap = the 选择造型 path (partner sync, history, pin follow); 固定 / 自动 / 随机 = the controller's own
  assert.match(w, /onclick: \(\) => \{ if \(card\.dataset\.longPressed\) \{ delete card\.dataset\.longPressed; return; \} if \(!c\.current && c\.enabled\) outfits\.choose\(c\.id\); \}/);
  assert.match(w, /disabled: !m\.canRandomize, onclick: \(\) => outfits\.change\(\) \}, "🎲 随机换一套"\)/);
  // 「⋯」 / right-click / long-press →「不想自动换到它」; read-only while my Mac holds the seat; no 「⋯」 on 试玩 cards
  assert.match(w, /\{ label: "不想自动换到它", checked: c\.excluded,\n\s+onClick: \(\) => \{ if \(outfits\.setExcluded\(c\.id, !c\.excluded\)\) render\(\); \} \}/);
  assert.match(w, /if \(!c\.canExclude\) return card;/);
  assert.match(w, /disabled: !m\.canChoose, dataset: \{ outfit: c\.id \},\s*onclick: \(\) => cardMenu\(/);
  assert.match(w, /if \(m\.canChoose\) menuGestures\(card,/);
  assert.match(w, /excluded: outfits\.excluded\(\), now: Date\.now\(\), tz: TZ \}\);/);
  assert.doesNotMatch(w, /outfitSeen|markSeen|store\./, 'no per-device 「新」 list any more');
  assert.match(w, /onclick: \(\) => outfits\.togglePin\(\) \}, m\.pinned \? "📌 已固定（点一下取消）" : "📌 固定这套"\)/);
  assert.match(w, /`自动换装（每 \$\{AUTO_MINUTES\} 分钟）`/);
  assert.match(w, /if \(e\.pointerType !== "mouse" \|\| reduceMotion\(\) \|\| stop\) return;/, 'hover animation: mouse only, not with reduced motion');
});

test('manifest: every outfit carries outfits.json `since`; 新 = the newest batch', () => {
  for (const c of ['lulu', 'lumei']) {
    const src = JSON.parse(read(`Resources/Sprites/${c}/outfits.json`));
    for (const o of manifest.characters[c].order) {
      const want = typeof src[o]?.since === 'string' && src[o].since ? src[o].since : undefined;
      assert.equal(manifest.characters[c].outfits[o].since, want, `${c}/${o}`);
    }
    const ch = manifest.characters[c];
    const outs = ch.order.map((id) => ({ id, ...ch.outfits[id] }));
    const m = W.wardrobeModel({ outfits: outs, current: ch.order[0], now: JULY, tz: 'UTC' });
    const newest = W.newestSince(outs);
    assert.ok(newest && m.newCount > 0, c);
    assert.equal(m.newCount, outs.filter((o) => String(W.parseVersion(o.since)) === String(newest)).length, c);
  }
});

test('controller: the rotation, 随机换一套 and the launch choice skip 「不想自动换到它」; choose still wears it; outfitSeen goes', async () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  globalThis.location ??= { search: '' };
  globalThis.document ??= { hidden: false, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => manifest });
  const A = await import('../js/ui/assets.js');
  await A.loadManifest();
  globalThis.fetch = realFetch;
  const { createOutfits } = await import('../js/ui/outfits.js');
  const lulu = manifest.characters.lulu;
  const regular = lulu.order.filter((o) => !lulu.outfits[o].trial);
  const keep = regular.filter((o) => !lulu.outfits[o].season)[1];
  // every regular outfit but `keep` excluded
  mem.set('lulupet.outfitRotationExclude', JSON.stringify({ lulu: regular.filter((o) => o !== keep), lumei: ['lace'] }));
  mem.set('lulupet.outfitSeen', JSON.stringify({ lulu: ['classic'] }));
  const scheduler = { setTimeout: () => 1, clearTimeout() {} };
  const realNow = Date.now;
  Date.now = () => JULY;
  try {
    const o = createOutfits({ scheduler, onChange() {} });
    assert.equal(mem.has('lulupet.outfitSeen'), false, 'the old per-device 「新」 list is cleaned up');
    o.setSeat({ character: 'lulu', yielding: false, outfit: null });
    assert.equal(o.current(), keep, 'launch choice: from the pool');
    o.choose(lulu.order[0]);
    assert.equal(o.current(), lulu.order[0], 'an excluded outfit can still be chosen by hand');
    o.change();
    assert.equal(o.current(), keep, '随机换一套 / rotation: only the pool');
    assert.equal(o.setExcluded(keep, true), true);
    assert.deepEqual(JSON.parse(mem.get('lulupet.outfitRotationExclude')).lulu, [...regular].sort());
    const seen = new Set();
    for (let i = 0; i < 30; i++) { o.change(); assert.ok(regular.includes(o.current())); seen.add(o.current()); }
    assert.ok(seen.size > 2, 'all excluded = none excluded');
    assert.equal(o.setExcluded(lulu.order.find((x) => lulu.outfits[x].trial), true), false, '试玩: no');
    for (const x of regular) o.setExcluded(x, false);
    assert.deepEqual(JSON.parse(mem.get('lulupet.outfitRotationExclude')), { lumei: ['lace'] }, 'the other character is kept');
    o.setSeat({ character: 'lulu', yielding: true, outfit: 'classic' });
    assert.equal(o.setExcluded(keep, true), false, 'read-only while my Mac holds the seat');
  } finally {
    Date.now = realNow;
  }
});
