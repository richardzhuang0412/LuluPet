import Foundation
import LuluCore

/// The transport of one room on a Firebase-REST-compatible server (噜噜中转 or a self-hosted Firebase Realtime
/// Database): `<databaseURL>/<section>/<id>/<path>.json`, REST requests and SSE streams. A pair is the section
/// `pairs` (id = pair code or routing id), a group `groups` (id = routing id). Sealing is the caller's job (`sealer`
/// is carried for it); this type only moves bytes, so the pair wire format stays exactly what FirebaseClient wrote
/// before it was factored out (SelfHostedWire.golden, HostedWire.golden).
public struct SealedRoom: Sendable {
    public static let pairs = "pairs"
    public static let groups = "groups"

    public let databaseURL: String
    public let section: String
    public let id: String
    /// The room's sealer (hosted pairs, every group); nil = a self-hosted pair (plaintext wire format).
    public let sealer: Sealer?
    let session: URLSession
    /// v0.25.1: the server's throttle hold (429 / 503 + Retry-After / daily limit), shared by every room.
    public let gate: RelayGate
    /// v0.27: rooms on 噜噜中转 carry their requests and streams over one WebSocket (`RoomSocket`); nil = REST + SSE
    /// only (self-hosted Firebase, custom sessions).
    public let sockets: RoomSocketPool?

    public init(databaseURL: String, section: String, id: String, sealer: Sealer?, session: URLSession = .shared, gate: RelayGate = .shared,
                sockets: RoomSocketPool? = nil) {
        self.databaseURL = databaseURL
        self.section = section
        self.id = id
        self.sealer = sealer
        self.session = session
        self.gate = gate
        self.sockets = sockets
    }

    /// The answer to a request whose status the caller wants to see (conditional writes: 412).
    public struct Response: Sendable {
        public var status: Int
        public var body: Data
        public var etag: String?
    }

    // MARK: URLs

    /// `<normalized databaseURL>/<section>/<id>/<path>.json?<query>`. `query` must already be percent-encoded.
    public static func url(databaseURL: String, section: String, id: String, path: String, query: String? = nil) throws -> URL {
        var base = databaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        let code = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        var s = "\(base)/\(section)/\(code)/\(path).json"
        if let query, !query.isEmpty { s += "?" + query }
        guard base.hasPrefix("https://") || base.hasPrefix("http://"),
              let url = URL(string: s), url.host != nil else { throw FirebaseError.badURL }
        return url
    }

    public func url(_ path: String, query: String? = nil) throws -> URL {
        try Self.url(databaseURL: databaseURL, section: section, id: id, path: path, query: query)
    }

    /// The whole room, `<databaseURL>/<section>/<id>.json` (DELETE = everything of the room).
    public static func rootURL(databaseURL: String, section: String, id: String) throws -> URL {
        let u = try url(databaseURL: databaseURL, section: section, id: id, path: "x")
        guard let root = URL(string: String(u.absoluteString.dropLast("/x.json".count)) + ".json") else { throw FirebaseError.badURL }
        return root
    }

    public func rootURL() throws -> URL { try Self.rootURL(databaseURL: databaseURL, section: section, id: id) }

    // MARK: Requests

    /// Sends `req`; a non-2xx answer throws `FirebaseError.http(status)`.
    public func data(for req: URLRequest) async throws -> Data {
        let (body, response) = try await exchange(req)
        try Self.checkStatus(response)
        return body
    }

    /// Every request of a room goes through here: refused at once while the server is held (`RelayGate`), and a
    /// throttle answer starts a hold.
    func exchange(_ req: URLRequest) async throws -> (Data, URLResponse) {
        if let url = req.url { try gate.check(url) }
        if let socket = sockets?.socket(for: self) {
            do {
                let (body, response) = try await socket.exchange(req)
                gate.note(response, body: body)
                return (body, response)
            } catch RoomSocketUnavailable.useREST {
                // no socket now: this one goes over REST
            }
        }
        var req = req
        if sockets != nil { RelayClientTag.apply(&req) }   // §38: on 噜噜中转, say which app version this is
        let (body, response) = try await session.data(for: req)
        gate.note(response, body: body)
        return (body, response)
    }

    /// A JSON request at `path` (nil = the whole room) that hands back any status (no throw on 4xx / 5xx).
    public func send(_ method: String, _ path: String?, query: String? = nil, json: Any? = nil, headers: [String: String] = [:],
                     timeout: TimeInterval = 20) async throws -> Response {
        var req = URLRequest(url: try path.map { try url($0, query: query) } ?? rootURL())
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys, .fragmentsAllowed])
        }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        let (body, response) = try await exchange(req)
        let http = response as? HTTPURLResponse
        return Response(status: http?.statusCode ?? 200, body: body, etag: http?.value(forHTTPHeaderField: "ETag"))
    }

    /// Like `send`, but a non-2xx answer throws `FirebaseError.http(status)`; returns the decoded JSON (NSNull for null).
    @discardableResult
    public func request(_ method: String, _ path: String?, query: String? = nil, json: Any? = nil, headers: [String: String] = [:],
                        timeout: TimeInterval = 20) async throws -> Any {
        let r = try await send(method, path, query: query, json: json, headers: headers, timeout: timeout)
        guard (200..<300).contains(r.status) else { throw FirebaseError.http(r.status) }
        return (try? JSONSerialization.jsonObject(with: r.body, options: [.fragmentsAllowed])) ?? NSNull()
    }

    static func checkStatus(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard (200..<300).contains(http.statusCode) else { throw FirebaseError.http(http.statusCode) }
    }

    // MARK: Streams

    /// Server-Sent Events from `url()`: every event (keep-alives too, so callers can detect a silent connection),
    /// passed through `open` when given. Ends with `.cancelled` on `cancel` / `auth_revoked`.
    public func eventStream(open: (@Sendable (SSEEvent) -> SSEEvent)? = nil, url makeURL: @escaping @Sendable () throws -> URL) -> AsyncThrowingStream<SSEEvent, Error> {
        let session = session, gate = gate, room = self
        return AsyncThrowingStream { continuation in
            let subscription = SocketSubscription()
            let task = Task {
                // v0.27: a subscription on the room's socket when there is one (the same events, keep-alives included).
                if let pool = room.sockets, let socket = pool.socket(for: room) {
                    do {
                        let url = try makeURL()
                        try gate.check(url)
                        if let r = RelaySocketFrames.route(url, databaseURL: room.databaseURL, section: room.section, id: room.id) {
                            let id = try await socket.subscribe(path: r.path, query: r.query,
                                                                yield: { ev in continuation.yield(open?(ev) ?? ev) },
                                                                finish: { error in continuation.finish(throwing: error) })
                            subscription.set(socket, id)
                            return
                        }
                    } catch RoomSocketUnavailable.useREST {
                        // Not decided yet (or the socket is backing off): fail like a dropped stream; the caller's
                        // back-off retries. Once the relay is known to have no sockets, SSE below.
                        guard let rest = try? room.rootURL(), pool.isFallback(server: RelayGate.key(rest)) else {
                            continuation.finish(throwing: URLError(.networkConnectionLost))
                            return
                        }
                    } catch {
                        continuation.finish(throwing: error)
                        return
                    }
                }
                do {
                    var req = URLRequest(url: try makeURL())
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    if room.sockets != nil { RelayClientTag.apply(&req) }   // §38
                    req.timeoutInterval = 120
                    if let url = req.url { try gate.check(url) }
                    let (bytes, response) = try await session.bytes(for: req)
                    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                        // A throttle page (Cloudflare 1027) is small: read a little of it to recognise it.
                        var head = Data()
                        for try await byte in bytes { head.append(byte); if head.count >= 4096 { break } }
                        gate.note(response, body: head)
                    }
                    try Self.checkStatus(response)
                    var parser = SSEParser()
                    var splitter = SSELineSplitter()   // prelaunch-A: `bytes.lines` would also split on U+2028 / U+2029 / U+0085
                    for try await byte in bytes {
                        guard let line = splitter.feed(byte), let ev = parser.feed(line: line) else { continue }
                        if FirebaseDecode.isAuthRevoked(ev) { throw FirebaseError.cancelled }
                        continuation.yield(open?(ev) ?? ev)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in
                task.cancel()
                subscription.cancel()
            }
        }
    }

    /// A stream of `path` (`query` percent-encoded).
    public func eventStream(_ path: String, query: String? = nil, open: (@Sendable (SSEEvent) -> SSEEvent)? = nil) -> AsyncThrowingStream<SSEEvent, Error> {
        let room = self
        return eventStream(open: open) { try room.url(path, query: query) }
    }
}
