// The group record (群记录) kept in this browser: its own IndexedDB database `lulupet-group` (never the pair's
// `lulupet` database, so neither can drop the other on an upgrade / downgrade), store `messages` (key = message
// key, index `ts` on [ts, id]) holding opened group messages, store `meta` = {routingId}. Another group → cleared.
//
//   const log = await openGroupLog(routingId, {backend});
//   await log.put([msg, …]); await log.recent(100); await log.maxTs(); await log.clear();

export const GROUP_DB_NAME = "lulupet-group";
export const GROUP_DB_VERSION = 1;
const META_KEY = "meta";
const byTsId = (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export async function openGroupLog(routingId, { backend } = {}) {
  const db = backend ?? (globalThis.indexedDB ? createGroupIDB(globalThis.indexedDB) : createGroupMemory());
  await db.open();
  const meta = await db.getMeta();
  if (!meta || meta.routingId !== routingId) {
    await db.clear();
    await db.setMeta({ routingId });
  }
  return {
    async put(msgs) {
      const recs = (msgs ?? []).filter((m) => m && typeof m.id === "string" && Number.isSafeInteger(m.ts));
      if (recs.length) await db.putMany(recs);
    },
    async recent(limit = 200) { return (await db.all()).sort(byTsId).slice(-limit); },
    async maxTs() { return (await db.all()).reduce((a, m) => Math.max(a, m.ts), 0); },
    clear: () => db.clear(),
    close: () => db.close?.(),
  };
}

/** Removes the whole group record database (「退出」/「删除群数据」). */
export function deleteGroupLog(idb = globalThis.indexedDB) {
  if (!idb) return Promise.resolve();
  return new Promise((resolve) => {
    const r = idb.deleteDatabase(GROUP_DB_NAME);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

export function createGroupMemory(shared = { rows: new Map(), meta: null }) {
  return {
    async open() {},
    async getMeta() { return shared.meta; },
    async setMeta(m) { shared.meta = m; },
    async putMany(recs) { for (const r of recs) shared.rows.set(r.id, r); },
    async all() { return [...shared.rows.values()]; },
    async clear() { shared.rows.clear(); shared.meta = null; },
  };
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const done = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });

export function createGroupIDB(idb) {
  let db = null;
  const tx = (stores, mode) => db.transaction(stores, mode);
  return {
    async open() {
      if (db) return;
      const r = idb.open(GROUP_DB_NAME, GROUP_DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains("messages")) d.createObjectStore("messages", { keyPath: "id" }).createIndex("ts", ["ts", "id"]);
        if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
      };
      db = await req(r);
      db.onversionchange = () => { db.close(); db = null; };
    },
    close() { db?.close(); db = null; },
    async getMeta() { return (await req(tx("meta", "readonly").objectStore("meta").get(META_KEY))) ?? null; },
    async setMeta(m) { const t = tx("meta", "readwrite"); t.objectStore("meta").put(m, META_KEY); await done(t); },
    async putMany(recs) { const t = tx("messages", "readwrite"); const s = t.objectStore("messages"); for (const r of recs) s.put(r); await done(t); },
    async all() { return req(tx("messages", "readonly").objectStore("messages").getAll()); },
    async clear() {
      const t = tx(["messages", "meta"], "readwrite");
      t.objectStore("messages").clear();
      t.objectStore("meta").clear();
      await done(t);
    },
  };
}
