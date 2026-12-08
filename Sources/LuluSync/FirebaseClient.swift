import Foundation
import LuluCore

public enum FirebaseError: Error, Equatable {
    case http(Int)
    /// Stream closed by the server via `cancel` / `auth_revoked` (rules deny access).
    case cancelled
    case badURL
}

/// Thin wrapper over the Firebase Realtime Database REST API for one pair.
/// Paths: `/pairs/<code>/messages/<pushId>` and `/pairs/<code>/presence/<role>`.
public final class FirebaseClient: Sendable {
    public let databaseURL: String
    public let pairCode: String
    private let session: URLSession

    public init(databaseURL: String, pairCode: String, session: URLSession = .shared) {
        self.databaseURL = databaseURL
        self.pairCode = pairCode
        self.session = session
    }

    // MARK: URL building

    /// `<normalized databaseURL>/pairs/<code>/<path>.json?<query>`. `query` must already be percent-encoded.
    public static func url(databaseURL: String, pairCode: String, path: String, query: String? = nil) throws -> URL {
        var base = databaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        let code = pairCode.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? pairCode
        var s = "\(base)/pairs/\(code)/\(path).json"
        if let query, !query.isEmpty { s += "?" + query }
        guard base.hasPrefix("https://") || base.hasPrefix("http://"),
              let url = URL(string: s), url.host != nil else { throw FirebaseError.badURL }
        return url
    }

    /// Streaming URL for messages newer than `ts`: `orderBy="ts"&startAt=<ts+1>` (numbers are unquoted).
    public static func messageStreamURL(databaseURL: String, pairCode: String, since ts: Int64) throws -> URL {
        try url(databaseURL: databaseURL, pairCode: pairCode, path: "messages",
                query: "orderBy=%22ts%22&startAt=\(ts + 1)")
    }

    // MARK: Requests

    /// Appends the message; returns the push id the server assigned (`{"name": "-N..."}`), if any.
    @discardableResult
    public func post(_ m: Message) async throws -> String? {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = m.firebasePayload()
        req.timeoutInterval = Self.sendTimeout
        let body = try await data(for: req)
        return (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["name"] as? String
    }

    /// prelaunch-A: idempotent send. Writes the message under its own (client-generated, push-style) key, so a retry
    /// after a timeout can never create a duplicate: the second PUT just rewrites the same child. Clients that read
    /// `orderBy="ts"` see exactly what a POST would have produced.
    public func put(_ m: Message) async throws {
        let key = m.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? m.id
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages/\(key)"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = Self.sendTimeout
        req.httpBody = m.firebasePayload()
        _ = try await data(for: req)
    }

    /// Full message history of the pair (plain JSON GET, not a stream), sorted by ts.
    public func allMessages() async throws -> [Message] {
        let req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages"))
        return FirebaseDecode.messages(fromSnapshot: try await data(for: req))
    }

    /// 设置 → 存储: a rough idea of this pair's cloud footprint against the Spark plan's 1 GB. Only the message
    /// count is measured (a `?shallow=true` read of `messages`: keys only, no message bodies are downloaded); the
    /// bytes are an estimate (count × `bytesPerMessageEstimate`) and the UI labels them 估算.
    public struct CloudStorageStats: Sendable, Equatable {
        public static let sparkQuotaBytes: Int64 = 1_073_741_824   // 1 GiB
        /// A typical message child (key + `{character, from, kind, outfit, text, trip, ts, v}`) is 150–250 bytes.
        public static let bytesPerMessageEstimate: Int64 = 200
        public let messageCount: Int
        public let quotaBytes: Int64

        public var estimatedBytes: Int64 { Int64(messageCount) * Self.bytesPerMessageEstimate }
        public var usedFraction: Double { quotaBytes > 0 ? min(1, Double(estimatedBytes) / Double(quotaBytes)) : 0 }

        public init(messageCount: Int, quotaBytes: Int64 = Self.sparkQuotaBytes) {
            self.messageCount = messageCount
            self.quotaBytes = quotaBytes
        }
    }

    /// `GET /pairs/<code>/messages.json?shallow=true` → number of message children.
    public func fetchStorageStats() async throws -> CloudStorageStats {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages", query: "shallow=true"))
        req.timeoutInterval = Self.sendTimeout
        let body = try await data(for: req)
        let keys = (try? JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed])) as? [String: Any]
        return CloudStorageStats(messageCount: keys?.count ?? 0)
    }

    /// Receipt cleanup (设置 → 存储, owner's decision on PR #3: 「云端清理改成只清回执」).
    public struct ReceiptPruneResult: Sendable, Equatable {
        /// Children removed from `messages`.
        public var deleted: Int
        /// A seat has no shared read cursor (`read/<seat>`, e.g. one side has never run ≥ 0.17): nothing was removed.
        public var cursorMissing: Bool
    }

    /// The only messages the cleanup may remove: reminder receipts — `kind: "remind"` with a non-empty string
    /// `ackOf` (「TA 喝啦」/「TA 说等会儿」/「终于做到了」, RemindReply). Everything else (text, sticker, poke,
    /// visit, the reminders themselves, kinds this version does not know) is content and is never touched.
    public static func isPrunableReceipt(_ value: Any) -> Bool {
        guard let d = value as? [String: Any], d["kind"] as? String == "remind",
              let ack = d["ackOf"] as? String, !ack.isEmpty else { return false }
        return true
    }

    /// Keys of `snapshot` (a GET of `messages`, keys as the server sent them) that are receipts older than `cutoffMs`
    /// AND that both seats' shared read cursors have passed. A missing cursor = nothing. Keys that are not plain
    /// Firebase keys are skipped (the PATCH must only ever address direct children of `messages`).
    public static func receiptKeysToPrune(_ snapshot: [String: Any], cutoffMs: Int64, luluRead: Int64?, lumeiRead: Int64?) -> [String] {
        guard let luluRead, let lumeiRead else { return [] }
        let forbidden = CharacterSet(charactersIn: "/.#$[]")
        return snapshot.compactMap { key, value in
            guard !key.isEmpty, key.count <= 768, key.rangeOfCharacter(from: forbidden) == nil,
                  isPrunableReceipt(value), let d = value as? [String: Any],
                  let n = d["ts"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let ts = n.int64Value
            guard ts < cutoffMs, luluRead >= ts, lumeiRead >= ts else { return nil }
            return key
        }.sorted()
    }

    /// Removes reminder receipts older than `cutoffMs` that both seats have read (`receiptKeysToPrune`). Reads only
    /// the messages older than the cut-off (`orderBy="ts"&endAt=`), then PATCHes those keys to null in batches of 200.
    public func pruneReceipts(olderThan cutoffMs: Int64) async throws -> ReceiptPruneResult {
        let lulu = try await readCursor(.lulu)?.ts
        let lumei = try await readCursor(.lumei)?.ts
        guard lulu != nil, lumei != nil else { return ReceiptPruneResult(deleted: 0, cursorMissing: true) }
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages",
                                               query: "orderBy=%22ts%22&endAt=\(cutoffMs - 1)"))
        req.timeoutInterval = Self.sendTimeout
        let body = try await data(for: req)
        let snapshot = ((try? JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed])) as? [String: Any]) ?? [:]
        let keys = Self.receiptKeysToPrune(snapshot, cutoffMs: cutoffMs, luluRead: lulu, lumeiRead: lumei)
        let url = try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "messages")
        var done = 0
        for start in stride(from: 0, to: keys.count, by: 200) {
            let chunk = keys[start..<min(start + 200, keys.count)]
            var patch = URLRequest(url: url)
            patch.httpMethod = "PATCH"
            patch.setValue("application/json", forHTTPHeaderField: "Content-Type")
            patch.timeoutInterval = Self.sendTimeout
            patch.httpBody = try JSONSerialization.data(withJSONObject: Dictionary(uniqueKeysWithValues: chunk.map { ($0, NSNull()) }))
            _ = try await data(for: patch)
            done += chunk.count
        }
        return ReceiptPruneResult(deleted: done, cursorMissing: false)
    }

    /// v0.8: `{"lastSeen": ms, "dnd": {"mood", "until"}}` (`dnd` only while 勿扰 is on; old clients read
    /// only `presence/<role>/lastSeen`).
    /// v0.10: plus `"focus": {"phase", "until"}` while a pomodoro focus round runs (older clients ignore it).
    /// v0.11: plus optional `character` / `mode` / `device` (`PresenceIdentity`); older clients ignore them.
    /// v0.11.2: plus optional `app` (my app version string).
    /// v0.14.2: plus optional `outfit` / `pose` (`PresenceLook`: what my pet looks like on my desk; the sign-off keeps only the outfit).
    /// v0.12: plus optional `place` (my city, coordinates at two decimals); the sign-off keeps it too, so TA still sees my weather.
    public func heartbeat(_ role: Role, dnd: DNDStatus? = nil, focus: FocusStatus? = nil, identity: PresenceIdentity? = nil, app: String? = nil, place: WeatherPlace? = nil, look: PresenceLook? = nil) async throws {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "presence/\(role.rawValue)"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = Self.presenceTimeout
        req.httpBody = try JSONSerialization.data(withJSONObject: PresenceInfo.payload(lastSeen: nowMs(), dnd: dnd, focus: focus,
                                                                                 character: identity?.character, mode: identity?.mode, device: identity?.device, app: app, place: place, look: look))
        _ = try await data(for: req)
    }

    /// Clean sign-off (quit / sleep): lastSeen = 0 reads as offline on every client version.
    public func markOffline(_ role: Role, dnd: DNDStatus? = nil, identity: PresenceIdentity? = nil, app: String? = nil, place: WeatherPlace? = nil, look: PresenceLook? = nil) async throws {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "presence/\(role.rawValue)"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 2
        req.httpBody = try JSONSerialization.data(withJSONObject: PresenceInfo.payload(lastSeen: 0, dnd: dnd, character: identity?.character, mode: identity?.mode, device: identity?.device, app: app, place: place, look: look))
        _ = try await data(for: req)
    }

    public func lastSeen(_ role: Role) async throws -> Int64? {
        let req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "presence/\(role.rawValue)/lastSeen"))
        let body = try await data(for: req)
        let obj = try JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed])
        return (obj as? NSNumber)?.int64Value
    }

    /// v0.8: the whole `presence/<role>` object (lastSeen + optional dnd); nil = never written.
    public func presence(_ role: Role) async throws -> PresenceInfo? {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "presence/\(role.rawValue)"))
        req.timeoutInterval = Self.presenceTimeout
        return PresenceInfo.decode(try await data(for: req))
    }

    /// v0.17: the read cursor shared by my seat's devices (`read/<role>`); nil = never written / unreadable.
    public func readCursor(_ role: Role, timeout: TimeInterval = FirebaseClient.presenceTimeout) async throws -> SharedReadCursor? {
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "read/\(role.rawValue)"))
        req.timeoutInterval = timeout
        return SharedReadCursor.decode(try await data(for: req))
    }

    /// v0.17: read-modify-write of `read/<role>`: PUTs `{ts, device, at}` only when `ts` is ahead of what the server
    /// holds (never moves it backwards). Returns the ts the server holds afterwards (as far as this client knows).
    @discardableResult
    public func advanceReadCursor(_ role: Role, ts: Int64, device: String?, timeout: TimeInterval = FirebaseClient.presenceTimeout) async throws -> Int64 {
        let remote = try await readCursor(role, timeout: timeout)?.ts
        guard SharedRead.shouldPut(mine: ts, remote: remote) else { return remote ?? 0 }
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "read/\(role.rawValue)"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = timeout
        req.httpBody = try JSONSerialization.data(withJSONObject: SharedReadCursor(ts: ts, device: device, at: nowMs()).payload)
        _ = try await data(for: req)
        return ts
    }

    /// v0.19: PUT `devices/<role>/<device>` = `{kind, activeAt, at}` (`DeviceActivityRecord`), read by the push function.
    public func putDeviceActivity(_ role: Role, device: String, record: DeviceActivityRecord, timeout: TimeInterval = FirebaseClient.presenceTimeout) async throws {
        let key = device.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? device
        var req = URLRequest(url: try Self.url(databaseURL: databaseURL, pairCode: pairCode, path: "devices/\(role.rawValue)/\(key)"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = timeout
        req.httpBody = try JSONSerialization.data(withJSONObject: record.payload)
        _ = try await data(for: req)
    }

    /// Server-Sent Events for messages with `ts > since`. The first `put` (path "/") holds the matching
    /// backlog; later `put`s are single children. Keep-alive events are yielded too, so callers can
    /// detect a silent connection. Ends with `.cancelled` on `cancel` / `auth_revoked`.
    public func messageStream(since ts: Int64) -> AsyncThrowingStream<SSEEvent, Error> {
        let session = session
        let databaseURL = databaseURL
        let pairCode = pairCode
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var req = URLRequest(url: try Self.messageStreamURL(databaseURL: databaseURL, pairCode: pairCode, since: ts))
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    req.timeoutInterval = 120
                    let (bytes, response) = try await session.bytes(for: req)
                    try Self.checkStatus(response)
                    var parser = SSEParser()
                    var splitter = SSELineSplitter()   // prelaunch-A: `bytes.lines` would also split on U+2028 / U+2029 / U+0085
                    for try await byte in bytes {
                        guard let line = splitter.feed(byte), let ev = parser.feed(line: line) else { continue }
                        if FirebaseDecode.isAuthRevoked(ev) { throw FirebaseError.cancelled }
                        continuation.yield(ev)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: Helpers

    /// v0.8.1: heartbeat / presence reads share one loop, so a stalled request must not hold it for the
    /// 60 s URLSession default (it would delay the next heartbeat past the 75 s offline threshold).
    public static let presenceTimeout: TimeInterval = 10
    /// prelaunch-A: a message write that hangs is abandoned and retried (the PUT is idempotent).
    static let sendTimeout: TimeInterval = 20

    private func data(for req: URLRequest) async throws -> Data {
        let (body, response) = try await session.data(for: req)
        try Self.checkStatus(response)
        return body
    }

    private static func checkStatus(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard (200..<300).contains(http.statusCode) else { throw FirebaseError.http(http.statusCode) }
    }
}
