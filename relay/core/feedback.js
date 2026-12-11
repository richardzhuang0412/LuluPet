// 「意见反馈」 inbox of the relay (docs/upgrade-compat.md §38, relay/README.md "Feedback"). Lives next to the statistics
// (same SQLite: the Node server's database, or the RelayStats Durable Object's), uses the same daily salt.
//
//   POST /_relay/feedback   {"v":1, "category":"bug"|"idea"|"praise"|"other", "text":"…" (1–2000 chars after trim),
//                            "contact":"…"|null (≤ 100), "app":{"platform":"mac"|…, "version":"x.y.z"}, "lang":"zh"}
//       201 {"ok":true} · 400 {"error":"bad request"} · 413 (body > 8 KB) · 429 {"error":"too many"} + Retry-After
//   GET  /_relay/feedback?since=<ts>&limit=N    (bearer STATS_TOKEN, else 404)  → {"v":1, "items":[…]} oldest first
//   DELETE /_relay/feedback/<id>                (bearer STATS_TOKEN, else 404)  → {"ok":true, "deleted":0|1}
//
// Stored per item: id, ts, category, text, contact, platform, version, country (cf.country). Never the IP address or the
// User-Agent. Rate limits: ≤ 5 per sender per clock hour, where the sender is HMAC(daily salt, SHA-256(IP)) kept only
// for the current and previous hour; ≤ 500 per Asia/Shanghai day in total. Items are deleted after 180 days.

import { dayOf, TZ_OFFSET_MS } from "./stats.js";

export const FEEDBACK_PATH = "/_relay/feedback";
export const FEEDBACK_LIMITS = Object.freeze({
  maxBody: 8192, maxText: 2000, maxContact: 100, perSenderPerHour: 5, perDay: 500, keepDays: 180, maxList: 500,
});
export const CATEGORIES = ["bug", "idea", "praise", "other"];
export const PLATFORMS = ["mac", "windows", "linux", "web", "android", "ios"];

export const FEEDBACK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, category TEXT NOT NULL, text TEXT NOT NULL,
     contact TEXT, platform TEXT NOT NULL, version TEXT NOT NULL, country TEXT)`,
  `CREATE INDEX IF NOT EXISTS feedback_by_ts ON feedback (ts)`,
  // senders of the current and the previous clock hour (HMAC of the day's salt; nothing else)
  `CREATE TABLE IF NOT EXISTS feedback_rate (hour INTEGER NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL,
     PRIMARY KEY (hour, k)) WITHOUT ROWID`,
];

// Control characters other than tab / newline are dropped; CRLF becomes LF.
const tidy = (s) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
const chars = (s) => [...s].length;

/** A POSTed body (parsed JSON) → the item to store, or null when it is not a valid feedback. */
export function validateFeedback(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || v.v !== 1) return null;
  if (!CATEGORIES.includes(v.category)) return null;
  if (typeof v.text !== "string") return null;
  const text = tidy(v.text);
  if (!text || chars(text) > FEEDBACK_LIMITS.maxText) return null;
  let contact = null;
  if (v.contact !== undefined && v.contact !== null) {
    if (typeof v.contact !== "string") return null;
    contact = tidy(v.contact).replace(/\n/g, " ") || null;
    if (contact && chars(contact) > FEEDBACK_LIMITS.maxContact) return null;
  }
  const app = v.app;
  if (!app || typeof app !== "object" || !PLATFORMS.includes(app.platform)) return null;
  if (typeof app.version !== "string" || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(app.version)) return null;
  if (v.lang !== undefined && (typeof v.lang !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(v.lang))) return null;
  return { category: v.category, text, contact, platform: app.platform, version: app.version };
}

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** The answer of a POST: {status, body, headers}. */
const answer = (status, body, headers = {}) => ({ status, body, headers });
export const BAD = () => answer(400, { error: "bad request" });
export const TOO_BIG = () => answer(413, { error: "too large" });

export class FeedbackStore {
  /** @param keyOf  (day) → HMAC CryptoKey of that day's salt (StatsStore.keyOf) */
  constructor(adapter, { now = () => Date.now(), keyOf }) {
    this.db = adapter;
    this.now = now;
    this.keyOf = keyOf;
    for (const s of FEEDBACK_SCHEMA) this.db.run(s);
  }

  /**
   * A POST body (text) from a sender (`sender` = prehash of its IP address, core/stats.js prehash("ip", ip); null when
   * unknown) → {status, body, headers}.
   */
  async submit(bodyText, { sender = null, country = null, now = this.now() } = {}) {
    if (typeof bodyText !== "string") return BAD();
    if (new TextEncoder().encode(bodyText).length > FEEDBACK_LIMITS.maxBody) return TOO_BIG();
    let v;
    try { v = JSON.parse(bodyText); } catch { return BAD(); }
    const item = validateFeedback(v);
    if (!item) return BAD();

    const hour = Math.floor(now / 3_600_000);
    const day = dayOf(now);
    let k = null;
    if (sender) {
      const key = await this.keyOf(day);
      k = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`feedback:${hour}:${sender}`))).slice(0, 16);
    }
    const dayStart = Date.parse(`${day}T00:00:00Z`) - TZ_OFFSET_MS;
    return this.db.tx(() => {
      this.db.run("DELETE FROM feedback_rate WHERE hour < ?", hour - 1);
      const today = Number(this.db.all("SELECT COUNT(*) AS n FROM feedback WHERE ts >= ?", dayStart)[0].n);
      if (today >= FEEDBACK_LIMITS.perDay) {
        return answer(429, { error: "too many" }, { "Retry-After": String(Math.ceil((dayStart + 86_400_000 - now) / 1000)) });
      }
      if (k) {
        const n = Number(this.db.all("SELECT n FROM feedback_rate WHERE hour = ? AND k = ?", hour, k)[0]?.n ?? 0);
        if (n >= FEEDBACK_LIMITS.perSenderPerHour) {
          return answer(429, { error: "too many" }, { "Retry-After": String(Math.ceil(((hour + 1) * 3_600_000 - now) / 1000)) });
        }
        this.db.run(`INSERT INTO feedback_rate (hour, k, n) VALUES (?, ?, 1)
          ON CONFLICT (hour, k) DO UPDATE SET n = n + 1`, hour, k);
      }
      const id = hex(crypto.getRandomValues(new Uint8Array(8)));
      this.db.run(`INSERT INTO feedback (id, ts, category, text, contact, platform, version, country)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, now, item.category, item.text, item.contact, item.platform, item.version,
        country && /^[A-Z]{2}$/.test(country) ? country : null);
      return answer(201, { ok: true });
    });
  }

  /** GET ?since=<ts, exclusive>&limit=N → {status, body}. */
  list(params) {
    const since = Number(params.get("since") ?? 0);
    const limit = Number(params.get("limit") ?? 100);
    if (!Number.isFinite(since) || !Number.isInteger(limit) || limit < 1 || limit > FEEDBACK_LIMITS.maxList) return { status: 400, body: { error: "bad request" } };
    const items = this.db.all(`SELECT id, ts, category, text, contact, platform, version, country FROM feedback
      WHERE ts > ? ORDER BY ts, id LIMIT ?`, since, limit).map((r) => ({ ...r, ts: Number(r.ts) }));
    return { status: 200, body: { v: 1, items } };
  }

  /** DELETE <id> → {status, body}. */
  remove(id) {
    if (!/^[0-9a-f]{16}$/.test(String(id))) return { status: 400, body: { error: "bad request" } };
    const had = this.db.all("SELECT COUNT(*) AS n FROM feedback WHERE id = ?", id)[0].n > 0;
    if (had) this.db.run("DELETE FROM feedback WHERE id = ?", id);
    return { status: 200, body: { ok: true, deleted: had ? 1 : 0 } };
  }

  /** Items older than keepDays go; rate rows older than the previous hour go. */
  purge(now = this.now()) {
    this.db.run("DELETE FROM feedback WHERE ts < ?", now - FEEDBACK_LIMITS.keepDays * 86_400_000);
    this.db.run("DELETE FROM feedback_rate WHERE hour < ?", Math.floor(now / 3_600_000) - 1);
  }
  pending() {
    return this.db.all("SELECT COUNT(*) AS n FROM feedback")[0].n > 0;
  }
}

/** "/_relay/feedback/<id>" → id, "/_relay/feedback" → "", else null. */
export function feedbackRoute(pathname) {
  if (pathname === FEEDBACK_PATH) return "";
  const m = /^\/_relay\/feedback\/([^/]+)$/.exec(pathname);
  return m ? m[1] : null;
}

/** Shared by the Node server and the Worker: CORS of the POST answer (any origin, no credentials). */
export const FEEDBACK_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Expose-Headers": "Retry-After",
};
