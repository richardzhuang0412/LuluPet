// 💬 意见反馈 (v0.29): what the in-app feedback form sends to the author's relay and how it reads the answer. Pure (no
// DOM): the sheet in js/ui/feedback.js renders `createFeedbackForm`'s state; the Mac has the same rules in
// Sources/LuluCore/Feedback.swift.
//
// Contract (relay): POST <relay>/_relay/feedback, JSON
//   {"v":1,"category":"bug"|"idea"|"praise"|"other","text":"1–2000 chars","contact":null|"≤100 chars",
//    "app":{"platform":"mac"|"windows"|"linux"|"web"|"android"|"ios","version":"x.y.z"},"lang":"zh"}
// → 201 {"ok":true}; 400 bad request; 413 too large; 429 {"error":"too many"} + Retry-After.
// Always the author's relay (the same host as 噜噜中转), also for pairs on their own Firebase. Nothing else is sent:
// no chat, no pair code, no device id, no logs. Nothing is sent unless the person presses 发送.

export const FEEDBACK_PATH = "/_relay/feedback";
export const MAX_TEXT = 2000;
export const MAX_CONTACT = 100;

export const CATEGORIES = [
  { value: "bug", label: "🐞 有 bug", placeholder: "哪里不对劲？在做什么的时候出现的？比如：点了「去找 TA」以后，噜噜卡在屏幕边上不动了。" },
  { value: "idea", label: "💡 想要的功能", placeholder: "想让噜噜多会点什么？随便说说，越具体越好。" },
  { value: "praise", label: "🥰 夸夸", placeholder: "哪里让你开心了？作者会很高兴看到的～" },
  { value: "other", label: "💬 其他", placeholder: "想说什么都可以。" },
];
const CATEGORY_SET = new Set(CATEGORIES.map((c) => c.value));
export const PLATFORMS = ["mac", "windows", "linux", "web", "android", "ios"];
const PLATFORM_NAMES = { mac: "Mac", windows: "Windows", linux: "Linux", web: "网页版", android: "Android", ios: "iOS" };

export const MESSAGES = {
  sending: "正在发送…",
  sent: "谢谢！已经收到啦",
  offline: "没连上网，稍后再试",
  tooMany: "发得有点多啦，过一会儿再试",
  tooLarge: "写得太长啦，删掉一点再发",
  error: "没发出去，稍后再试",
  empty: "先写点什么吧",
  tooLong: `最多 ${MAX_TEXT} 个字`,
  contactTooLong: `联系方式最多 ${MAX_CONTACT} 个字`,
};

/** The privacy line under the form: exactly what goes along with the text. */
export const sentAlongLine = (platform, version) =>
  `会一起发送：平台和版本（${platformName(platform)}${version ? ` ${version}` : ""}）。不会发送聊天记录、配对码或其他任何内容。`;

export const platformName = (p) => PLATFORM_NAMES[p] ?? "网页版";

/** The platform for `app.platform`: the app's bridge (window.luluDesktop) says windows / linux / android / ios; a
 * plain browser is "web". */
export function feedbackPlatform(desktop) {
  const p = desktop?.isDesktop ? desktop.platform : null;
  if (p === "linux" || p === "android" || p === "ios") return p;
  if (desktop?.isDesktop) return "windows";
  return "web";
}

/** "x.y.z" for `app.version` (anything else → "0.0.0", e.g. a web page that has not read version.json yet). */
export function feedbackVersion(v) {
  const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})/.exec(String(v ?? "").trim().replace(/^v/i, ""));
  return m ? `${m[1]}.${m[2]}.${m[3]}` : "0.0.0";
}

/** Length as the counter shows it and the limits count it (UTF-16 units, the same as the relay's JS `.length`). */
export const textLength = (s) => String(s ?? "").trim().length;

/** → null when sendable, else the reason (a MESSAGES key). */
export function validateFeedback({ category, text, contact }) {
  if (!CATEGORY_SET.has(category)) return "error";
  const n = textLength(text);
  if (n === 0) return "empty";
  if (n > MAX_TEXT) return "tooLong";
  if (textLength(contact) > MAX_CONTACT) return "contactTooLong";
  return null;
}

/** The JSON body, exactly the contract's shape (key order included). Throws on an invalid draft. */
export function buildFeedbackPayload({ category, text, contact, platform, version }) {
  const bad = validateFeedback({ category, text, contact });
  if (bad) throw new Error(`feedback: ${bad}`);
  const c = String(contact ?? "").trim();
  return {
    v: 1,
    category,
    text: String(text).trim(),
    contact: c ? c : null,
    app: { platform: PLATFORMS.includes(platform) ? platform : "web", version: feedbackVersion(version) },
    lang: "zh",
  };
}

/** <relay base>/_relay/feedback (base: hosted.RELAY_URL or the dev override, never a pair's own database). */
export const feedbackURL = (base) => String(base).replace(/\/+$/, "") + FEEDBACK_PATH;

/** HTTP status → "sent" | "tooMany" | "tooLarge" | "error". */
export function classifyStatus(status) {
  if (status === 201 || status === 200) return "sent";
  if (status === 429) return "tooMany";
  if (status === 413) return "tooLarge";
  return "error";
}

/**
 * Sends one payload. → "sent" | "offline" | "tooMany" | "tooLarge" | "error"; never throws.
 * `fetchFn` = the platform fetch (passed in: core has no network of its own); `online` = navigator.onLine (false → "offline" without trying).
 */
export async function sendFeedback(payload, { base, fetchFn, online = true, timeoutMs = 15_000 } = {}) {
  if (online === false) return "offline";
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const r = await fetchFn(feedbackURL(base), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctl?.signal,
      credentials: "omit",
      cache: "no-store",
    });
    return classifyStatus(r.status);
  } catch {
    return "offline";   // network error / DNS / timeout: from here it looks the same as no network
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The form's state and actions, DOM-free. `storage` = {get(key, fallback), set(key, value), remove(key)} (the UI's
 * store); the draft (category, text, contact) is kept under DRAFT_KEY on every edit and removed only after a
 * successful send. `send(payload)` → a sendFeedback result. `onChange(state)` after every change.
 */
export const DRAFT_KEY = "feedbackDraft";

export function createFeedbackForm({ storage, platform, version, send, onChange = () => {} }) {
  const saved = storage.get(DRAFT_KEY, null);
  const s = {
    category: CATEGORY_SET.has(saved?.category) ? saved.category : "bug",
    text: typeof saved?.text === "string" ? saved.text.slice(0, MAX_TEXT) : "",
    contact: typeof saved?.contact === "string" ? saved.contact.slice(0, MAX_CONTACT) : "",
    status: "idle",   // idle | sending | sent | offline | tooMany | tooLarge | error | empty | tooLong | contactTooLong
  };
  const keep = () => storage.set(DRAFT_KEY, { category: s.category, text: s.text, contact: s.contact });
  const changed = () => onChange(state());
  const edit = (patch) => {
    Object.assign(s, patch);
    if (s.status !== "sending") s.status = "idle";
    keep();
    changed();
  };
  function state() {
    const n = textLength(s.text);
    return {
      category: s.category, text: s.text, contact: s.contact, status: s.status,
      count: n, max: MAX_TEXT,
      placeholder: CATEGORIES.find((c) => c.value === s.category).placeholder,
      canSend: s.status !== "sending" && validateFeedback(s) === null,
      message: MESSAGES[s.status] ?? null,
      sentAlong: sentAlongLine(platform, feedbackVersion(typeof version === "function" ? version() : version)),
    };
  }
  async function submit() {
    if (s.status === "sending") return s.status;
    const bad = validateFeedback(s);
    if (bad) { s.status = bad; changed(); return s.status; }
    const payload = buildFeedbackPayload({ ...s, platform, version: typeof version === "function" ? version() : version });
    s.status = "sending";
    changed();
    let result;
    try { result = await send(payload); } catch { result = "error"; }
    s.status = result === "sent" ? "sent" : (MESSAGES[result] ? result : "error");
    if (s.status === "sent") {
      storage.remove(DRAFT_KEY);
      s.text = ""; s.contact = "";   // the category stays (a second note is often the same kind)
    }
    changed();
    return s.status;
  }
  return {
    state,
    setCategory: (category) => { if (CATEGORY_SET.has(category)) edit({ category }); },
    setText: (text) => edit({ text: String(text ?? "").slice(0, MAX_TEXT) }),
    setContact: (contact) => edit({ contact: String(contact ?? "").slice(0, MAX_CONTACT) }),
    /** After 「谢谢」: back to an empty form. */
    again: () => { s.status = "idle"; changed(); },
    submit,
  };
}
