import Foundation

// v0.25.1 relay load (2026-12-10): 噜噜中转 ran into the Cloudflare Free daily limits (100k Worker requests, 100k
// Durable Object requests, 100k rows written). A Mac wrote its presence every 20 s whether anything changed or not, and
// no loop slowed down when the relay answered 429 / 503. Pure rules here; PairChannel / GroupChannel / SealedRoom do
// the I/O (docs/upgrade-compat.md §「中转用量」).

/// Exponential backoff with jitter for every retry loop. The n-th consecutive failure waits a random time in
/// `[d/2, d]`, `d = min(cap, base · 2^(n−1))` ("equal jitter": never a tight loop, and many clients that failed at the
/// same moment do not come back in lockstep). `reset()` after a success.
public struct RetryBackoff: Equatable, Sendable {
    public let base: TimeInterval
    public let cap: TimeInterval
    public private(set) var failures = 0

    public init(base: TimeInterval, cap: TimeInterval) {
        self.base = max(0.01, base)
        self.cap = max(self.base, cap)
    }

    /// The ceiling of the next wait (no jitter), after `failures` failures.
    public var ceiling: TimeInterval {
        guard failures > 0 else { return 0 }
        return min(cap, base * pow(2, Double(min(failures - 1, 30))))
    }

    /// Records one more failure; returns how long to wait before the next try. `random` in 0...1 (tests pin it).
    public mutating func next(random: Double = .random(in: 0...1)) -> TimeInterval {
        failures += 1
        let d = ceiling
        return d / 2 + d / 2 * min(1, max(0, random))
    }

    public mutating func reset() { failures = 0 }
}

/// What a relay answer means for every request to that server (the daily limits are per account, not per pair).
public enum RelayThrottle {
    /// No hold is longer than this: a daily limit is retried hourly at most (a probe costs one request).
    public static let maxHold: TimeInterval = 3600
    /// A Cloudflare daily-limit answer without Retry-After (429 + error code 1027).
    public static let dailyLimitHold: TimeInterval = 1800
    /// …and never shorter than this, whatever Retry-After says (the limit resets at 00:00 UTC, not in seconds).
    public static let dailyLimitMinHold: TimeInterval = 600
    /// A plain 429 (the relay's own per-pair buckets refill within a minute) without Retry-After.
    public static let rateLimitHold: TimeInterval = 30
    /// Loops that hit a server answer (429 / 5xx) back off up to this; network errors (no answer) up to `networkCap`.
    public static let serverCap: TimeInterval = 300
    public static let networkCap: TimeInterval = 60

    /// Seconds every request to the server should wait after this answer, nil = not a throttle answer.
    /// 429: Retry-After when given (1 s … 1 h); a Cloudflare daily-limit page (error 1027) at least 10 min (30 min
    /// without Retry-After); otherwise 30 s. 503 with Retry-After (the Worker's answer when the Durable Object is over
    /// its limit): Retry-After (≥ 5 s). Other statuses (500 / 502 / 503 without Retry-After …): nil, the loop's own
    /// backoff handles them.
    public static func hold(status: Int, retryAfter: TimeInterval?, body: Data?) -> TimeInterval? {
        let clamp = { (t: TimeInterval, lo: TimeInterval) in min(maxHold, max(lo, t)) }
        switch status {
        case 429:
            if isDailyLimit(body) { return clamp(retryAfter ?? dailyLimitHold, dailyLimitMinHold) }
            return clamp(retryAfter ?? rateLimitHold, 1)
        case 503:
            if isDailyLimit(body) { return clamp(retryAfter ?? dailyLimitHold, dailyLimitMinHold) }
            return retryAfter.map { clamp($0, 5) }
        default:
            return nil
        }
    }

    /// Cloudflare's error page for a Workers / Durable Objects limit names error code 1027 (or says "daily limit").
    public static func isDailyLimit(_ body: Data?) -> Bool {
        guard let body, !body.isEmpty else { return false }
        let s = String(decoding: body.prefix(16_384), as: UTF8.self).lowercased()
        return s.contains("1027") || s.contains("daily limit") || s.contains("exceeded_daily") || s.contains("daily request limit")
    }

    /// `Retry-After`: delta seconds or an HTTP date (RFC 9110 §10.2.3); nil when absent / unreadable / negative.
    public static func parseRetryAfter(_ value: String?, now: Date = Date()) -> TimeInterval? {
        guard let v = value?.trimmingCharacters(in: .whitespaces), !v.isEmpty else { return nil }
        if let s = Double(v) { return s >= 0 && s.isFinite ? s : nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        guard let d = f.date(from: v) else { return nil }
        return max(0, d.timeIntervalSince(now))
    }

    /// The wait before a loop's next try: its own backoff (server answers back off further than network errors),
    /// and never before the server's hold is over.
    public static func retryDelay(backoff: inout RetryBackoff, serverAnswered: Bool, hold: TimeInterval, random: Double = .random(in: 0...1)) -> TimeInterval {
        let own = min(backoff.next(random: random), serverAnswered ? serverCap : networkCap)
        return max(own, hold > 0 ? hold + 1 + 4 * random : 0)
    }
}

/// When the presence of a pair seat / group slot is written (v0.25.1). Before: every 20 s (pair; 30 s on battery)
/// or 45 s (group), changed or not. Now: a change that people see (勿扰, 专注, identity, place, app version) is
/// written at once (several changes in one go are one write; writes at least `minGap` apart); a look change (outfit /
/// pose) waits until `lookGap` after the previous write; otherwise one keep-alive every `keepAlive` seconds, short
/// enough for every receiver's 75 s online threshold (Mac, web, Windows, all versions). PairChannel uses it; the group
/// channel has its own simpler rule (GroupChannel.currentInterval).
/// Clock: any monotonic seconds (the caller's).
public struct PresenceWritePolicy: Equatable, Sendable {
    public var keepAlive: TimeInterval
    public var minGap: TimeInterval
    public var lookGap: TimeInterval
    /// When the last write went out (nil = none yet this run).
    public private(set) var lastWrite: TimeInterval?
    /// A change waits to be written at this time.
    public private(set) var pendingAt: TimeInterval?

    public init(keepAlive: TimeInterval, minGap: TimeInterval = 0.25, lookGap: TimeInterval = 30) {
        self.keepAlive = keepAlive
        self.minGap = minGap
        self.lookGap = lookGap
    }

    /// Something changed at `now` (`urgent` = 勿扰 / 专注 / identity …; false = only the look). Returns the delay of
    /// the write that will carry it when a (re)scheduled timer is needed, nil when an already pending write covers it.
    public mutating func change(now: TimeInterval, urgent: Bool) -> TimeInterval? {
        let gap = min(urgent ? minGap : lookGap, keepAlive)   // tests run with sub-second keep-alives
        let at = max(now, (lastWrite ?? -.infinity) + gap)
        if let p = pendingAt, p <= at { return nil }
        pendingAt = at
        return at - now
    }

    /// A write (keep-alive or change) went out at `now`; it carries the whole current state, so nothing is pending.
    public mutating func wrote(at now: TimeInterval) {
        lastWrite = now
        pendingAt = nil
    }

    /// A write failed: the next keep-alive is `retryIn` from now (sooner than a full interval; never later).
    public mutating func failed(at now: TimeInterval, retryIn: TimeInterval) {
        let wanted = now + max(1, retryIn) - keepAlive
        lastWrite = min(lastWrite ?? wanted, wanted)
    }

    /// Whether the keep-alive is due at `now` (`window`: due this soon counts, so one wake-up can carry it).
    public func keepAliveDue(now: TimeInterval, window: TimeInterval = 0) -> Bool {
        guard let lastWrite else { return true }
        return now - lastWrite >= keepAlive - window
    }

    /// Seconds until the keep-alive is due (0 = now).
    public func keepAliveDelay(now: TimeInterval) -> TimeInterval {
        guard let lastWrite else { return 0 }
        return max(0, lastWrite + keepAlive - now)
    }
}

extension Presence {
    /// After a failed presence write the next try comes sooner than the keep-alive (then backs off, never later).
    public static let retryAfterFailure: TimeInterval = 10
}
