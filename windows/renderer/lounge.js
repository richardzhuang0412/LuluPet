// 噜噜客厅窗口（Windows，renderer/lounge.html）：web 版的客厅视图（web/js/ui/lounge/view.js），通过
// BroadcastChannel 接到主窗口渲染进程里的客厅控制器（web/js/ui/lounge/controller.js）。这个窗口自己不连中转 /
// Firebase：位置、消息、成员都从主窗口来，拖动 / 发言 / 集合回复也交给主窗口去发。主窗口没开群（或者还没连上）
// 时，这里显示提示，等它发来状态。

import { createLoungeView } from "/js/ui/lounge/view.js";
import { broadcastEndpoint } from "/js/ui/lounge/port.js";
import { loadManifest, url, stickerList, stickerById, thumbEl } from "/js/ui/assets.js";

const host = document.getElementById("lounge-host");

async function main() {
  const manifest = await loadManifest();
  const port = broadcastEndpoint("view");
  if (!port) { host.textContent = "这个窗口打不开客厅（缺少 BroadcastChannel）"; return; }
  const stickers = {
    list: () => stickerList().filter((s) => !s.intimate),
    byId: (id) => { const s = stickerById(id); return s && !s.intimate ? s : null; },
    thumb: (s, px, doc) => thumbEl(s, px, doc),
  };
  const view = createLoungeView({ doc: document, port, manifest, url, stickers, standalone: true, publicHelp: true });
  host.replaceChildren(view.el);
  // 主窗口还没回话（没建群 / 还在启动）：几秒后给个提示；它一发来状态，视图自己会刷新掉。
  let heard = false;
  const off = port.onMessage(() => { heard = true; off(); });
  setTimeout(() => {
    if (heard) return;
    const tip = document.createElement("div");
    tip.className = "lg-window-wait";
    tip.textContent = "还没连上群：在噜噜的「设置 → 群」里建一个群或加入朋友的群。";
    host.prepend(tip);
    const clear = port.onMessage(() => { tip.remove(); clear(); });
  }, 4000);
  addEventListener("pagehide", () => view.destroy(), { once: true });
}

main().catch((e) => { console.error("[lounge]", e); host.textContent = "客厅打开失败：" + (e?.message ?? e); });
