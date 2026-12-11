// Relay load (v0.25.1, docs/upgrade-compat.md §26–27): the web / Windows side of the Mac's RelayThrottle /
// RetryBackoff (Sources/LuluCore/RelayLoad.swift) — same numbers, so every client backs off alike. Pure; the
// per-server registry is net/firebase.js gateFor().
//
//   const gate = gateFor(databaseURL);
//   gate.blockedFor()                              → ms until requests may go out again (0 = now)
//   gate.onResponse(status, {retryAfter, body})    after every answer
//   gate.serverTrouble()                           → the server answered 429 / 5xx lately (loops cap at 5 min, not 1)
//
// Holds (no request leaves this page meanwhile): 429 → Retry-After or 30 s; Cloudflare's daily limit (429 / 503 whose
// page says 1027 / "daily limit") → Retry-After or 30 min, at least 10 min; 503 + Retry-After → that (≥ 5 s); every
// hold ≤ 1 h. Other errors only slow the loop that saw them: RetryBackoff, jittered in [d/2, d], doubling from its
// base, at most 1 min after network errors and 5 min after server errors.

import { classifyLink } from "./link.js";

export const RELAY_THROTTLE = Object.freeze({
  maxHoldMs: 3_600_000,
  dailyLimitHoldMs: 1_800_000,
  dailyLimitMinHoldMs: 600_000,
  rateLimitHoldMs: 30_000,
  serverCapMs: 300_000,
  networkCapMs: 60_000,
});
const T = RELAY_THROTTLE;

/** `Retry-After` (seconds or an HTTP date) → ms, or null. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

/** Cloudflare's daily-limit page (error 1027) or a relay saying so. */
export function isDailyLimit(body) {
  const s = String(body ?? "").slice(0, 16_384).toLowerCase();
  return s.includes("1027") || s.includes("daily limit") || s.includes("exceeded_daily") || s.includes("daily request limit");
}

/** How long every request to this server waits after this answer (ms), or null = no hold (= RelayThrottle.hold). */
export function holdFor(status, { retryAfterMs = null, body = "" } = {}) {
  const clamp = (t, lo) => Math.min(T.maxHoldMs, Math.max(lo, t));
  if (status === 429) {
    if (isDailyLimit(body)) return clamp(retryAfterMs ?? T.dailyLimitHoldMs, T.dailyLimitMinHoldMs);
    return clamp(retryAfterMs ?? T.rateLimitHoldMs, 1000);
  }
  if (status === 503) {
    if (isDailyLimit(body)) return clamp(retryAfterMs ?? T.dailyLimitHoldMs, T.dailyLimitMinHoldMs);
    return retryAfterMs == null ? null : clamp(retryAfterMs, 5000);
  }
  return null;
}

/** 429 / 5xx: the server answered "not now" (a loop's backoff may then grow to 5 min instead of 1). */
export const isServerTrouble = (status) => status === 429 || (status >= 500 && status <= 599);

/** A loop's own backoff (= RetryBackoff): the n-th failure waits a random time in [d/2, d], d = base · 2^(n−1) ≤ cap. */
export class RetryBackoff {
  constructor({ baseMs, capMs }) {
    this.baseMs = Math.max(10, baseMs);
    this.capMs = Math.max(this.baseMs, capMs);
    this.failures = 0;
  }
  get ceiling() { return this.failures > 0 ? Math.min(this.capMs, this.baseMs * 2 ** Math.min(this.failures - 1, 30)) : 0; }
  next(random = Math.random) {
    this.failures++;
    const d = this.ceiling;
    return d / 2 + (d / 2) * Math.min(1, Math.max(0, random()));
  }
  reset() { this.failures = 0; }
}

/**
 * A loop's wait after a failure (= RelayThrottle.retryDelay): its own backoff, capped at 1 min (network) or 5 min (the
 * server answered an error), but never before a hold is over (+ 1–5 s so a thousand clients do not return together).
 */
export function retryDelay(backoff, { serverAnswered = false, holdMs = 0, random = Math.random } = {}) {
  const own = Math.min(backoff.next(random), serverAnswered ? T.serverCapMs : T.networkCapMs);
  return Math.max(own, holdMs > 0 ? holdMs + 1000 + 4000 * random() : 0);
}

/** A random wait in [d/2, d] (the jitter of RetryBackoff), for loops that keep their own doubling `d`. */
export const jittered = (d, random = Math.random) => d / 2 + (d / 2) * Math.min(1, Math.max(0, random()));
/** Not before a hold is over: hold + 1–5 s (0 when there is none). */
export const afterHold = (holdMs, random = Math.random) => (holdMs > 0 ? holdMs + 1000 + 4000 * random() : 0);

export class RetryGate {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.until = 0;
    this.troubleAt = -Infinity;
    this.netFailures = 0;   // v0.26: network errors (no answer) in a row; any answer resets it (core/link.js)
    this.lastStatus = null; // the last answer's status
  }
  /** v0.26: a request got no answer at all (network error / timeout). */
  onNetworkError() { this.netFailures++; }
  /**
   * v0.26: why this server can't be reached right now ("offline" | "busy" | "unreachable", core/link.js classifyLink),
   * from what this gate saw: a hold, a recent 429 / 5xx, network errors in a row.
   */
  trouble({ hosted = false, online = true } = {}) {
    const busyStatus = this.serverTrouble() && isServerTrouble(this.lastStatus) ? this.lastStatus : null;
    return classifyLink({ kind: this.blockedFor() > 0 ? "throttled" : null, status: busyStatus, online, failures: this.netFailures, hosted });
  }
  blockedFor() { return Math.max(0, this.until - this.now()); }
  /** The server answered 429 / 5xx within the last 5 min. */
  serverTrouble() { return this.now() - this.troubleAt < T.serverCapMs; }
  /** After an answer: `retryAfter` = the header's raw value, `body` = (the start of) the body text. Returns the hold. */
  onResponse(status, { retryAfter = null, body = "" } = {}) {
    this.netFailures = 0;
    this.lastStatus = status;
    if (isServerTrouble(status)) this.troubleAt = this.now();
    const hold = holdFor(status, { retryAfterMs: parseRetryAfter(retryAfter, this.now()), body });
    if (hold != null) this.until = Math.max(this.until, this.now() + hold);
    return hold ?? 0;
  }
}
