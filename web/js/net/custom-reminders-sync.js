// 自定义提醒 between MY devices (docs/upgrade-compat.md §39; Mac twin: Sources/LuluSync/CustomRemindersSync.swift):
// /pairs/{code}/tools/{seat}/reminders — only my seat's devices read or write it (TA's app never does). Plain REST,
// no stream. Hosted relay: every leaf (`items/{id}`, `occ/{id}`) is sealed {n, c} to its own path by pair-db.
//
//   const s = createCustomRemindersSync({config, deviceId});
//   await s.getAll()               → {items: {id: leaf}, occ: {id: leaf}} as stored ({} parts when absent)
//   await s.putItem(id, leaf)      → PUT …/items/{id}
//   await s.deleteItem(id)         → DELETE …/items/{id} and …/occ/{id} (only for tombstones older than 30 days)
//   await s.getOcc(id, {timeoutMs}) → the occurrence leaf or null
//   await s.putOcc(id, leaf)       → PUT …/occ/{id}
// Every call rejects on failure (FirebaseError / timeout); the controller queues and retries.

import { createPairDb } from "./pair-db.js";
import { isId } from "../core/custom-reminders.js";

export const TIMEOUT_MS = 5_000;

export function createCustomRemindersSync({ config, fetch, timeoutMs = TIMEOUT_MS } = {}) {
  if (config?.seat !== "lulu" && config?.seat !== "lumei") throw new Error("config.seat must be lulu or lumei");
  const fb = createPairDb(config, { fetch });
  const base = `tools/${config.seat}/reminders`;
  const t = (opts) => ({ timeoutMs: opts?.timeoutMs ?? timeoutMs });
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const id = (x) => {
    if (!isId(x)) throw new TypeError(`bad reminder id: ${x}`);
    return x;
  };
  return {
    path: base,
    async getAll(opts) {
      const v = await fb.get(base, t(opts));
      return { items: isObj(v?.items) ? v.items : {}, occ: isObj(v?.occ) ? v.occ : {} };
    },
    async putItem(x, leaf, opts) { await fb.put(`${base}/items/${id(x)}`, leaf, t(opts)); },
    async deleteItem(x, opts) {
      await fb.del(`${base}/items/${id(x)}`, t(opts));
      await fb.del(`${base}/occ/${id(x)}`, t(opts));
    },
    async getOcc(x, opts) {
      const v = await fb.get(`${base}/occ/${id(x)}`, t(opts));
      return isObj(v) ? v : null;
    },
    async putOcc(x, leaf, opts) { await fb.put(`${base}/occ/${id(x)}`, leaf, t(opts)); },
  };
}
