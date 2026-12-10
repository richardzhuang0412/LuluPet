// Abuse limits (DESIGN §4.3). In-memory token buckets: per routing id in the Node server; in a Durable Object
// there is one object per routing id, so its buckets are per pair by construction.

/** Defaults sized for one pair: ≤ 4 devices per seat polling / heartbeating at today's rates, with ~5× headroom. */
export const DEFAULT_LIMITS = Object.freeze({
  requestsPerMin: 600,      // all requests of one pair (today a device makes ~15 / min)
  requestBurst: 300,
  writesPerMin: 240,        // PUT / PATCH / POST / DELETE
  writeBurst: 120,
  messagesPerMin: 60,       // message children written (a PATCH of deletions counts once)
  messageBurst: 60,
  maxStreams: 20,           // concurrent SSE streams of one pair (2 per hosted device: messages + presence; ≈ 4 devices per seat + slack)
  newPairsPerHourPerIp: 20, // pairs created (first write) from one client address (Node server only)
  maxPairBytes: 10 * 1024 * 1024,
  maxMessages: 20_000,
  idleTtlMs: 180 * 86_400_000,       // a pair nobody wrote to for 180 days is deleted
  messageRetentionMs: 365 * 86_400_000, // messages older than a year, once both seats have read them, are pruned
  keepAliveMs: 25_000,               // SSE keep-alive (clients reconnect after 90 s of silence)
});

/**
 * Groups (/groups/<id>/, docs/group-protocol.md §6): ≤ 8 members × a few devices, room positions at ≤ 2 Hz while a
 * pet is dragged, heartbeats every 45 s. Override with `limits.groups` (createRelay).
 */
export const GROUP_LIMITS = Object.freeze({
  requestsPerMin: 1800,
  requestBurst: 600,
  writesPerMin: 1200,       // 8 members dragging at 2 Hz at once = 960 / min
  writeBurst: 400,
  messagesPerMin: 120,
  messageBurst: 60,
  presencePerMinPerSlot: 240,   // presence/<slot> writes of one member (all devices): 2 Hz room + heartbeats + slack
  presenceBurstPerSlot: 60,
  maxStreams: 48,           // 8 members × 3 devices × 2 streams (messages + presence)
  maxPairBytes: 20 * 1024 * 1024,
  maxMessages: 40_000,
  idleTtlMs: 180 * 86_400_000,
  messageRetentionMs: 365 * 86_400_000,  // group messages older than a year are pruned (no read-cursor condition)
});

export class Buckets {
  constructor(now) {
    this.now = now;
    this.map = new Map();
  }
  /** Takes one token from bucket `key` (capacity `burst`, refilled at `perMin` per minute). false = limited. */
  take(key, perMin, burst) {
    const t = this.now();
    let b = this.map.get(key);
    if (!b) {
      b = { tokens: burst, at: t };
      this.map.set(key, b);
      if (this.map.size > 50_000) this.sweep(t);
    }
    b.tokens = Math.min(burst, b.tokens + ((t - b.at) * perMin) / 60_000);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  sweep(t) {
    for (const [k, b] of this.map) if (t - b.at > 3_600_000) this.map.delete(k);
  }
}
