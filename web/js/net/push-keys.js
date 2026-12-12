// 噜噜中转 pushes carry the message sealed (v0.30, docs/upgrade-compat.md §40): the service worker (sw.js
// openSealedPush) opens it with the pair key. A service worker cannot read localStorage, so while push is on this
// page keeps {routingId, key} in IndexedDB "lulupet-push" / "keys" / "pair". `key` is the same non-extractable
// AES-GCM CryptoKey the page uses (HKDF deriveKey, js/core/e2e.js): IndexedDB stores the key object, its bytes can
// never be read back out of it. Removed when push is turned off or the pair changes.

import { parseHostedCode, derive } from "../core/e2e.js";

export const PUSH_DB = "lulupet-push";
const STORE = "keys";
const ID = "pair";

function withStore(idb, mode, fn) {
  return new Promise((resolve, reject) => {
    const req = idb.open(PUSH_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB"));
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction(STORE, mode);
        const out = fn(tx.objectStore(STORE));
        tx.oncomplete = () => { db.close(); resolve(out?.result); };
        tx.onerror = () => { db.close(); reject(tx.error ?? new Error("IndexedDB")); };
      } catch (e) {
        db.close();
        reject(e);
      }
    };
  });
}

/** Stores the pair key of a hosted config for the service worker. false = not hosted / no IndexedDB. */
export async function savePairKey(config, idb = globalThis.indexedDB) {
  const secret = config?.server === "hosted" ? parseHostedCode(config.pairCode) : null;
  if (!secret || !idb) return false;
  const { routingId, key } = await derive(secret);
  await withStore(idb, "readwrite", (s) => s.put({ routingId, key }, ID));
  return true;
}

export async function clearPairKey(idb = globalThis.indexedDB) {
  if (!idb) return;
  await withStore(idb, "readwrite", (s) => s.delete(ID)).catch(() => {});
}

/** Tests / diagnostics: the stored record or null. */
export async function readPairKey(idb = globalThis.indexedDB) {
  if (!idb) return null;
  return (await withStore(idb, "readonly", (s) => s.get(ID))) ?? null;
}
