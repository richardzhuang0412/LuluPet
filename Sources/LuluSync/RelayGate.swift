import Foundation
import LuluCore

/// v0.25.1: one hold per server (`scheme://host:port`), shared by every pair / group / tools request of this process.
/// A 429 / 503 + Retry-After / Cloudflare daily-limit answer (`RelayThrottle.hold`) holds the server for a while; until
/// then every request to it fails at once with `FirebaseError.throttled` without touching the network, so no loop —
/// whatever its own timing — can keep hammering a server that said "stop" (2026-12: 209k 429s in a day).
public final class RelayGate: @unchecked Sendable {
    public static let shared = RelayGate()

    private let lock = NSLock()
    private var until: [String: Date] = [:]
    private let now: @Sendable () -> Date

    public init(now: @escaping @Sendable () -> Date = { Date() }) { self.now = now }

    static func key(_ url: URL) -> String {
        "\(url.scheme ?? "")://\(url.host ?? "")\(url.port.map { ":\($0)" } ?? "")"
    }

    /// Seconds left on the hold of `url`'s server (0 = none).
    public func remaining(_ url: URL) -> TimeInterval {
        lock.lock(); defer { lock.unlock() }
        return max(0, (until[Self.key(url)] ?? .distantPast).timeIntervalSince(now()))
    }

    /// Throws `FirebaseError.throttled` while `url`'s server is held.
    public func check(_ url: URL) throws {
        let left = remaining(url)
        if left > 0 { throw FirebaseError.throttled(retryAfter: left) }
    }

    /// Looks at an answer from `url`'s server; a throttle answer starts (or extends) its hold. Returns the hold.
    @discardableResult
    public func note(_ response: URLResponse?, body: Data? = nil) -> TimeInterval? {
        guard let http = response as? HTTPURLResponse, let url = http.url else { return nil }
        let ra = RelayThrottle.parseRetryAfter(http.value(forHTTPHeaderField: "Retry-After"), now: now())
        guard let hold = RelayThrottle.hold(status: http.statusCode, retryAfter: ra, body: body) else { return nil }
        let end = now().addingTimeInterval(hold)
        lock.lock()
        if end > until[Self.key(url)] ?? .distantPast { until[Self.key(url)] = end }
        lock.unlock()
        NSLog("[lulu] relay: HTTP %ld → holding every request to this server for %.0f s", http.statusCode, hold)
        return hold
    }

    /// Tests: forget every hold.
    public func reset() {
        lock.lock(); until = [:]; lock.unlock()
    }

    /// The wait before a loop's next try after `error` (`RelayThrottle.retryDelay`): its own backoff, never before the
    /// server's hold (of `url`) is over.
    public func retryDelay(after error: Error?, url: URL?, backoff: inout RetryBackoff) -> TimeInterval {
        var serverAnswered = false
        switch error as? FirebaseError {
        case .http?, .throttled?: serverAnswered = true
        default: break
        }
        return RelayThrottle.retryDelay(backoff: &backoff, serverAnswered: serverAnswered, hold: url.map(remaining) ?? 0)
    }
}

extension LinkTrouble {
    /// v0.26: what a failed request's error was, for `LinkTrouble.classify` (nil = cancelled / not a request error).
    public static func errorKind(_ error: Error?) -> ErrorKind? {
        guard let error else { return nil }
        switch error as? FirebaseError {
        case .throttled?: return .throttled
        case .http(let s)?: return .http(s)
        case .cancelled?, .badURL?: return nil
        case nil: break
        }
        if error is CancellationError { return nil }
        if let u = error as? URLError {
            switch u.code {
            case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff, .callIsActive: return .noNetwork
            case .cancelled: return nil
            default: return .network
            }
        }
        return .network
    }

    /// The trouble behind `error`; `failures` = failed tries in a row; `held` = the relay holds this server now.
    public static func from(_ error: Error?, failures: Int, hosted: Bool, held: Bool = false) -> LinkTrouble {
        classify(held ? .throttled : errorKind(error), failures: failures, hosted: hosted)
    }
}
