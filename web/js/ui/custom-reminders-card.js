// 小工具 tab → ⏰ 自定义提醒 card (like the Mac's 设置 → 小工具 → 自定义提醒 sheet): the list (title + summary, a pause
// switch, 编辑), 添加提醒, and an inline editor (名称 · 按间隔 / 每天定时 · 启用 · 删除 / 取消 / 保存). Same input rules
// as the Mac (js/core/custom-reminders.js): 40-char title, ≤ 20 reminders, 1–10080 minutes, ≤ 24 times a day.
// One persistent element; while the editor has focus the tools tab leaves it alone (no re-render under the caret).

import { h, setChildren } from "./dom.js";
import * as C from "../core/custom-reminders.js";

export function createCustomRemindersCard(ctl, { info, toggle, onChange = () => {} }) {
  const el = h("section.tool-card.custom-reminders");
  let draft = null;      // {id?, title, mode: "interval" | "daily", interval, times, enabled, error, confirmDelete}

  const infoText = () => ctl.synced
    ? "到点宠物冒气泡提醒你（开了通知也会弹系统通知），点「完成了」，或「等会儿」10 分钟后再提醒。和你在 Mac / Windows / 手机上的自定义提醒同步；同一次提醒只在你正在用的那台设备上出现，在哪台点了「完成了」「等会儿」，别的设备也跟着收起。错过超过 2 小时的就不补了。勿扰、专注时也照常提醒。"
    : "到点宠物冒气泡提醒你（开了通知也会弹系统通知），点「完成了」，或「等会儿」10 分钟后再提醒。一个人用：提醒只在这个浏览器里，不和别的设备同步。错过超过 2 小时的就不补了。";

  function startEdit(rem) {
    draft = rem ? {
      id: rem.id, title: rem.title, mode: rem.schedule.kind,
      interval: rem.schedule.kind === "interval" ? String(rem.schedule.minutes) : "60",
      times: rem.schedule.kind === "daily" ? rem.schedule.minutes.map(C.formatTime).join(", ") : "",
      enabled: rem.enabled, error: null, confirmDelete: false,
    } : { id: null, title: "", mode: "interval", interval: "60", times: "", enabled: true, error: null, confirmDelete: false };
    render();
    el.querySelector("input.cr-title")?.focus();
  }

  function schedule() {
    if (draft.mode === "interval") {
      const m = C.parseInterval(draft.interval);
      return m == null ? { error: `间隔填 1 到 ${C.INTERVAL_MAX} 之间的整数分钟` } : { schedule: { kind: "interval", minutes: m } };
    }
    const mins = C.parseDailyTimes(draft.times);
    return mins == null ? { error: `时间写成 10:00, 12:00, 16:00 这样（24 小时制，最多 ${C.MAX_DAILY_TIMES} 个）` } : { schedule: { kind: "daily", minutes: mins } };
  }

  function save() {
    const t = C.checkTitle(draft.title);
    const s = schedule();
    const error = t.error ?? s.error;
    if (error) { draft.error = error; render(); return; }
    const r = ctl.save({ id: draft.id ?? undefined, title: t.title, schedule: s.schedule, enabled: draft.enabled });
    if (r.error) { draft.error = r.error; render(); return; }
    draft = null;
    render();
    onChange();
  }

  function editor() {
    const d = draft;
    const field = (cls, attrs, key) => {
      const input = h("input." + cls, { ...attrs, value: d[key] });
      input.addEventListener("input", () => { d[key] = input.value; if (d.error) { d.error = null; errEl.hidden = true; } });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } if (e.key === "Escape") { draft = null; render(); } });
      return input;
    };
    const errEl = h("div.tool-note.cr-error", { role: "alert", hidden: !d.error }, d.error ?? "");
    const seg = (mode, label) => h(d.mode === mode ? "button.pill-btn.filled" : "button.pill-btn", { type: "button", "aria-pressed": String(d.mode === mode),
      onclick: () => { d.mode = mode; d.error = null; render(); } }, label);
    return [
      h("div.tool-head", h("span.tool-title", d.id ? "⏰ 编辑提醒" : "⏰ 添加提醒")),
      field("cr-title.cr-input", { type: "text", placeholder: "提醒名称，例如：休息一下", "aria-label": "提醒名称", maxlength: 80 }, "title"),
      h("div.pill-row", { role: "group", "aria-label": "提醒方式" }, seg("interval", "按间隔"), seg("daily", "每天定时")),
      d.mode === "interval"
        ? [h("div.tool-row", h("span.tool-label", "每隔"), field("cr-interval.cr-input", { type: "text", inputmode: "numeric", placeholder: "45", "aria-label": "间隔分钟数", size: 6 }, "interval"), h("span.tool-label", "分钟")),
          h("div.tool-note", `1 到 ${C.INTERVAL_MAX} 分钟，从开启或修改时算起。`)]
        : [field("cr-times.cr-input", { type: "text", placeholder: "10:00, 12:00, 16:00", "aria-label": "每天的提醒时间" }, "times"),
          h("div.tool-note", `按这台设备的时间、24 小时制；多个时间用逗号分隔（最多 ${C.MAX_DAILY_TIMES} 个）。`)],
      h("label.tool-row.check-row", toggle(d.enabled, "启用提醒", (v) => { d.enabled = v; }), h("span", "启用提醒")),
      errEl,
      h("div.pill-row.cr-actions",
        d.id ? h("button.pill-btn.cr-delete", { type: "button", onclick: () => {
          if (!d.confirmDelete) { d.confirmDelete = true; render(); return; }
          ctl.remove(d.id); draft = null; render(); onChange();
        } }, d.confirmDelete ? "确定删除？" : "删除…") : null,
        h("span.cr-spacer"),
        h("button.pill-btn", { type: "button", onclick: () => { draft = null; render(); } }, "取消"),
        h("button.pill-btn.filled", { type: "button", onclick: save }, "保存")),
    ];
  }

  function list() {
    const items = ctl.list();
    const full = items.length >= C.MAX_COUNT;
    const showing = new Set(ctl.showing());
    return [
      h("div.tool-head", h("span.tool-title", "⏰ 自定义提醒"), info(infoText())),
      h("div.muted.small.cr-sync", ctl.syncLine()),
      items.length ? h("ul.cr-list", items.map((r) => h("li.cr-item", { dataset: { id: r.id, showing: showing.has(r.id) ? "1" : "" } },
        h("div.cr-text", h("div.cr-name", (showing.has(r.id) ? "⏰ " : "") + (r.unknown ? (r.raw?.title ?? "新版本的提醒") : r.title)), h("div.cr-summary", C.summary(r))),
        r.unknown ? null : toggle(r.enabled, `${r.title}：启用`, (v) => { ctl.setEnabled(r.id, v); onChange(); }),
        h("button.link", { type: "button", "aria-label": `编辑${r.unknown ? "" : r.title}`, onclick: () => (r.unknown ? (ctl.remove(r.id), render()) : startEdit(r)) }, r.unknown ? "删除" : "编辑"))))
        : h("div.tool-note", "还没有自定义提醒。比如「每隔 45 分钟 · 起来走走」或「每天 10:00, 15:00 · 喝水吃药」。"),
      h("div.pill-row", h("button.pill-btn", { type: "button", disabled: full, onclick: () => startEdit(null) }, "＋ 添加提醒"),
        full ? h("span.tool-note", `最多 ${C.MAX_COUNT} 条`) : null),
    ];
  }

  function render() {
    setChildren(el, draft ? editor() : list());
    el.classList.toggle("editing", !!draft);
  }

  return {
    el,
    render,
    /** The editor is open and has the focus (the tools tab skips its periodic re-render then). */
    busy: () => !!draft && el.contains(el.ownerDocument.activeElement),
    editing: () => !!draft,
  };
}
