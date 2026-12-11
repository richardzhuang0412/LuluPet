import Foundation

// v0.26 「噜噜中转太挤了」 (owner, 2026-12-10): when the server can't be reached the person sees the real reason —
// 「网络断开」 only when this Mac really has no network; 「噜噜中转现在太挤了」 when the hosted relay said "wait"
// (429 / 503 / 5xx / Cloudflare's daily limit / a hold) or keeps failing while the network is fine; otherwise 「连不上…」.
// A message that doesn't go out within a few quick tries is marked 「没发出去 · 重发」 and is never delivered later by
// itself (TA expects it now). Same wording as web/js/core/link.js. Pure.

/// Why the pair / group server can't be reached right now.
public enum LinkTrouble: String, Equatable, Sendable {
    /// This Mac has no network.
    case offline
    /// 噜噜中转 is too full (a hold, 429 / 5xx, or many network errors in a row while the network is up).
    case busy
    /// Anything else (and every trouble of an own Firebase that is not `offline`).
    case unreachable

    /// This many network errors in a row to the relay while the Mac is online read as `busy`.
    public static let busyAfterFailures = 3

    /// What the failed request looked like.
    public enum ErrorKind: Equatable, Sendable {
        /// No request left: the relay holds us (`FirebaseError.throttled`).
        case throttled
        /// The server answered with this HTTP status.
        case http(Int)
        /// The device has no network (URLError.notConnectedToInternet & co.).
        case noNetwork
        /// Timeout, connection refused / lost, DNS, TLS …
        case network
    }

    public static func classify(_ kind: ErrorKind?, failures: Int, hosted: Bool) -> LinkTrouble {
        if kind == .noNetwork { return .offline }
        guard hosted else { return .unreachable }
        switch kind {
        case .throttled?: return .busy
        case .http(let s)? where s == 429 || (500...599).contains(s): return .busy
        default: return failures >= busyAfterFailures ? .busy : .unreachable
        }
    }

    /// The status line (menu, pet notice) while the pair / group can't reach its server.
    public func statusLine(hosted: Bool) -> String {
        switch self {
        case .offline: return "未连接：网络断开，正在重试"
        case .busy where hosted: return "噜噜中转现在太挤了，正在等它空出来"
        default: return hosted ? "连不上噜噜中转，正在重试" : "连不上数据库，正在重试"
        }
    }

    /// TA's badge (compose card) while we can't reach the server, instead of a stale 🟢 在线.
    public func badge(hosted: Bool) -> PartnerBadge.Badge {
        self == .offline ? .init(dot: "⚠️", text: "网络断开") : .init(dot: "⚠️", text: hosted ? "连不上中转" : "连不上数据库")
    }

    /// The 客厅's short note after 「N 人在 · 」.
    public var loungeNote: String {
        switch self {
        case .offline: return "断网了，重连中"
        case .busy: return "中转太挤了，等它空出来"
        case .unreachable: return "连不上服务器，重连中"
        }
    }
}

/// 「没发出去 · 重发」 and the one-line helper next to it.
public enum UnsentHelp {
    public static let retry = "没发出去 · 重发"
    public static let busy = "噜噜中转现在太挤了，这条没发出去。可以过一会儿点重发；想一直稳定，可以 10 分钟建一个自己的免费数据库 → "
    public static let busyLink = "怎么建"
    public static let offline = "网络断开了，这条没发出去。连上网后点重发"
    public static let own = "连不上数据库，这条没发出去。过一会儿点重发"
    public static let refused = "这条没发出去（服务器不收），可以改一改再发"
    /// Help page section 「噜噜中转现在太挤了」.
    public static let helpURL = URL(string: "https://app.richzlulupet.com/help#relay-full")!

    /// The helper: text, and whether 「怎么建」 (→ `helpURL`) follows. trouble nil = the server refused this message.
    public static func line(_ trouble: LinkTrouble?, hosted: Bool) -> (text: String, link: Bool) {
        guard let trouble else { return (refused, false) }
        if trouble == .offline { return (offline, false) }
        return hosted ? (busy, true) : (own, false)
    }
}

/// The helper is shown once per app session (pair and group share it).
public final class OnceGate: @unchecked Sendable {
    public static let unsentHelper = OnceGate()
    private let lock = NSLock()
    private var used = false
    public init() {}
    /// True the first time only.
    public func take() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if used { return false }
        used = true
        return true
    }
    public func reset() { lock.lock(); used = false; lock.unlock() }
}

/// v0.26 the quick tries of a message: at once, then after 2, 4, 8 s (≈ 14 s); a relay hold fails at once. Then
/// 「没发出去」. (Was: retried for ever with a backoff up to 5 min, and delivered whenever the relay came back.)
public enum SendRetry {
    public static let tries = 4
    public static let base: TimeInterval = 2

    /// The wait after the `failedTries`-th failed try (1-based), nil = give up (「没发出去」).
    public static func delay(afterFailedTries n: Int, throttled: Bool, base: TimeInterval = base) -> TimeInterval? {
        if throttled || n >= tries { return nil }
        return base * pow(2, Double(max(0, n - 1)))
    }
}
