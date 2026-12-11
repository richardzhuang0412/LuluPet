// Storage of the relay behind a tiny SQL adapter, so the same code runs on node:sqlite (Node server) and on a
// SQLite-backed Durable Object (`ctx.storage.sql`, one database per pair there):
//
//   adapter = { all(sql, ...args) → rows[], run(sql, ...args), tx(fn) → fn() in one transaction }
//
// Layout: one row per message child (`messages`), one row per `section/seat` node (`nodes`, e.g. "presence/lulu"),
// and one bookkeeping row per pair (`pairs`: created / last write / bytes, for caps and idle clean-up).
// Values are stored as the JSON text the client sent. Nothing here interprets message content.

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pairs (rid TEXT PRIMARY KEY, created INTEGER NOT NULL, last_write INTEGER NOT NULL,
     bytes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS nodes (rid TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (rid, name))`,
  `CREATE TABLE IF NOT EXISTS messages (rid TEXT NOT NULL, key TEXT NOT NULL, ts REAL, value TEXT NOT NULL,
     PRIMARY KEY (rid, key))`,
  `CREATE INDEX IF NOT EXISTS messages_by_ts ON messages (rid, ts, key)`,
  `CREATE INDEX IF NOT EXISTS pairs_by_write ON pairs (last_write)`,
];

const parse = (s) => (s == null ? null : JSON.parse(s));
const len = (s) => (s == null ? 0 : new TextEncoder().encode(s).length);

export class SqlStore {
  constructor(adapter) {
    // v0.25.1: write statements are counted (≈ rows written: each one changes one row, plus an index entry when
    // `pairs.last_write` moves) for the Node server's per-minute metrics line.
    this.writeStatements = 0;
    this.db = { ...adapter, run: (sql, ...args) => {
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) this.writeStatements++;
      return adapter.run(sql, ...args);
    } };
    for (const s of SCHEMA) this.db.run(s);
  }

  tx(fn) { return this.db.tx(fn); }

  // ---- pairs ----
  pair(rid) {
    const r = this.db.all("SELECT created, last_write, bytes FROM pairs WHERE rid = ?", rid)[0];
    return r ? { created: Number(r.created), lastWrite: Number(r.last_write), bytes: Number(r.bytes) } : null;
  }
  /** Creates the pair row if needed and adds `delta` bytes. */
  touch(rid, now, delta) {
    this.db.run(
      `INSERT INTO pairs (rid, created, last_write, bytes) VALUES (?, ?, ?, MAX(0, ?))
       ON CONFLICT (rid) DO UPDATE SET last_write = excluded.last_write, bytes = MAX(0, bytes + ?)`,
      rid, now, now, delta, delta);
  }
  /** v0.25.1: the byte count only (`last_write` and its index untouched). */
  addBytes(rid, delta) {
    this.db.run("UPDATE pairs SET bytes = MAX(0, bytes + ?) WHERE rid = ?", delta, rid);
  }
  deletePair(rid) {
    this.db.run("DELETE FROM messages WHERE rid = ?", rid);
    this.db.run("DELETE FROM nodes WHERE rid = ?", rid);
    this.db.run("DELETE FROM pairs WHERE rid = ?", rid);
  }
  idlePairs(before, limit = 500) {
    return this.db.all("SELECT rid FROM pairs WHERE last_write < ? LIMIT ?", before, limit).map((r) => r.rid);
  }
  allPairs(limit = 100_000) {
    return this.db.all("SELECT rid FROM pairs LIMIT ?", limit).map((r) => r.rid);
  }
  totals() {
    // `pairs` counts every room; `groups` the group rooms among them (store keys "g:<id>", relay.js).
    const r = this.db.all("SELECT COUNT(*) AS pairs, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(rid LIKE 'g:%'), 0) AS groups FROM pairs")[0];
    return { pairs: Number(r.pairs), groups: Number(r.groups), bytes: Number(r.bytes), writeStatements: this.writeStatements };
  }

  // ---- section/seat nodes ----
  node(rid, name) {
    return parse(this.db.all("SELECT value FROM nodes WHERE rid = ? AND name = ?", rid, name)[0]?.value);
  }
  nodes(rid, prefix) {
    return this.db.all("SELECT name, value FROM nodes WHERE rid = ? AND name >= ? AND name < ?", rid, prefix + "/", prefix + "0")
      .map((r) => [r.name.slice(prefix.length + 1), parse(r.value)]);
  }
  /** Returns the byte delta. */
  setNode(rid, name, value) {
    const old = this.db.all("SELECT value FROM nodes WHERE rid = ? AND name = ?", rid, name)[0]?.value;
    if (value === null) {
      this.db.run("DELETE FROM nodes WHERE rid = ? AND name = ?", rid, name);
      return -len(old);
    }
    const s = JSON.stringify(value);
    this.db.run("INSERT INTO nodes (rid, name, value) VALUES (?, ?, ?) ON CONFLICT (rid, name) DO UPDATE SET value = excluded.value",
      rid, name, s);
    return len(s) - len(old);
  }

  // ---- messages ----
  message(rid, key) {
    return parse(this.db.all("SELECT value FROM messages WHERE rid = ? AND key = ?", rid, key)[0]?.value);
  }
  setMessage(rid, key, value) {
    const old = this.db.all("SELECT value FROM messages WHERE rid = ? AND key = ?", rid, key)[0]?.value;
    if (value === null) {
      this.db.run("DELETE FROM messages WHERE rid = ? AND key = ?", rid, key);
      return -len(old);
    }
    const s = JSON.stringify(value);
    const ts = typeof value?.ts === "number" ? value.ts : null;
    this.db.run(`INSERT INTO messages (rid, key, ts, value) VALUES (?, ?, ?, ?)
                 ON CONFLICT (rid, key) DO UPDATE SET ts = excluded.ts, value = excluded.value`, rid, key, ts, s);
    return len(s) - len(old);
  }
  messageCount(rid) {
    return Number(this.db.all("SELECT COUNT(*) AS n FROM messages WHERE rid = ?", rid)[0].n);
  }
  /**
   * Firebase `orderBy="ts"` semantics: startAt / endAt inclusive, limitToFirst / limitToLast after sorting by
   * (ts, key). Without a ts bound and without a limit every child is returned (also those without a numeric ts).
   * Returns [[key, value], …] in (ts, key) order.
   */
  queryMessages(rid, { startAt = null, endAt = null, first = null, last = null } = {}) {
    const where = ["rid = ?"];
    const args = [rid];
    const ordered = startAt !== null || endAt !== null || first !== null || last !== null;
    if (ordered) where.push("ts IS NOT NULL");
    if (startAt !== null) { where.push("ts >= ?"); args.push(startAt); }
    if (endAt !== null) { where.push("ts <= ?"); args.push(endAt); }
    let sql = `SELECT key, value FROM messages WHERE ${where.join(" AND ")}`;
    if (last !== null) sql += " ORDER BY ts DESC, key DESC LIMIT ?";
    else sql += " ORDER BY ts, key" + (first !== null ? " LIMIT ?" : "");
    if (first !== null) args.push(first);
    if (last !== null) args.push(last);
    const rows = this.db.all(sql, ...args).map((r) => [r.key, parse(r.value)]);
    return last !== null ? rows.reverse() : rows;
  }
  messageKeys(rid) {
    return this.db.all("SELECT key FROM messages WHERE rid = ?", rid).map((r) => r.key);
  }
  /** Deletes messages with ts < before; returns the keys. */
  pruneMessages(rid, before, limit = 5000) {
    const rows = this.db.all("SELECT key, value FROM messages WHERE rid = ? AND ts < ? ORDER BY ts LIMIT ?", rid, before, limit);
    let freed = 0;
    for (const r of rows) {
      this.db.run("DELETE FROM messages WHERE rid = ? AND key = ?", rid, r.key);
      freed += len(r.value);
    }
    return { keys: rows.map((r) => r.key), freed };
  }
}
