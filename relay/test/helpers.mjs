// Test helpers: an in-process relay (no network) and an SSE reader over a Response body.
import { createRelay, SqlStore } from "../core/relay.js";
import { sqliteAdapter } from "../node/server.mjs";

export const RID = "a".repeat(32);   // a well-formed hosted routing id (tests only)
export const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => "abcdefghijklmnopqrstuvwxyz234567"[b & 31]).join("");

/** {relay, call(method, path, body?, {ip, accept}), clock} with a controllable clock. */
export function local({ mode = "hosted", limits = {}, start = 1_765_000_000_000 } = {}) {
  const clock = { t: start };
  const relay = createRelay({ store: new SqlStore(sqliteAdapter()), mode, limits, now: () => clock.t });
  const call = (method, path, body, { ip = "192.0.2.1", accept } = {}) => relay.fetch(new Request(`http://relay.test${path}`, {
    method,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    headers: accept ? { Accept: accept } : {},
  }), { ip });
  return { relay, call, clock };
}

/** Reads SSE events from a Response: `await next()` → {event, data} (data parsed). */
export function sse(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const queue = [];
  async function next(timeout = 2000) {
    const end = Date.now() + timeout;
    for (;;) {
      if (queue.length) return queue.shift();
      const left = end - Date.now();
      if (left <= 0) throw new Error("no SSE event");
      const r = await Promise.race([reader.read(), new Promise((res_) => setTimeout(() => res_({ timeout: true }), left))]);
      if (r.timeout) continue;
      if (r.done) throw new Error("stream ended");
      buf += dec.decode(r.value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        queue.push({ event: ev, data: data === undefined ? undefined : JSON.parse(data) });
      }
    }
  }
  return { next, close: () => reader.cancel() };
}

/** A sealed-looking envelope (format only; the relay cannot tell real ciphertext from random bytes). */
export const fakeSealed = (from, ts, extra = {}) => ({
  from, ts, kind: "sealed", v: 2, p: "m", n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64), ...extra,
});
