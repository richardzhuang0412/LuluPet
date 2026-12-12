import Foundation
import LuluCore

/// v0.27 「连接方式升级」: one WebSocket per room on 噜噜中转 (`<relay>/<pairs|groups>/<id>/ws`, relay/core/socket.js)
/// carrying the room's requests and streams. It sits below `SealedRoom.exchange` / `SealedRoom.eventStream`: a request
/// becomes a frame and its ack becomes an `HTTPURLResponse` with the same status / ETag / Retry-After, a stream becomes a
/// subscription whose events are the SSE events — so `RelayGate`, the loops' back-off, `LinkTrouble` and every caller
/// behave exactly as over REST + SSE. Self-hosted Firebase rooms never get a socket (`SealedRoom.sockets` is nil).
///
/// Falls back to REST + SSE by itself: for the rest of the run when the relay has no sockets (an older relay answers the
/// upgrade 404 / 426) or a proxy blocks them (the open fails twice while `GET /_relay/health` works); for a while (1 s
/// … 60 s, jittered) after any other failed open. A request that cannot use the socket goes over REST.
public final class RoomSocketPool: @unchecked Sendable {
    /// The app's pool (`URLSession.shared`).
    public static let shared = RoomSocketPool(session: .shared)

    /// The pool for rooms using `session`: only the app's shared session gets sockets. A custom session (tests with
    /// URLProtocol stubs, which cannot carry WebSockets) stays on REST + SSE.
    /// Hidden launch argument `--no-relay-socket` (tests: an instance that talks like a pre-v0.27 Mac, REST + SSE).
    public static func forSession(_ session: URLSession) -> RoomSocketPool? {
        guard session === URLSession.shared, !disabledByArgument else { return nil }
        return shared
    }
    static let disabledByArgument = ProcessInfo.processInfo.arguments.contains("--no-relay-socket")

    let session: URLSession
    private let lock = NSLock()
    private var sockets: [String: RoomSocket] = [:]
    private var noSockets: Set<String> = []
    private var failedWhileUp: [String: Int] = [:]
    /// v0.27.1: who wants to know that a room's socket is back (socket URL → token → callback).
    private var watchers: [String: [UUID: @Sendable (Date) -> Void]] = [:]

    public init(session: URLSession) { self.session = session }

    /// The socket of `room`, or nil when its server is on REST + SSE for this run.
    func socket(for room: SealedRoom) -> RoomSocket? {
        guard let ws = RelaySocketFrames.socketURL(databaseURL: room.databaseURL, section: room.section, id: room.id),
              let rest = try? room.rootURL() else { return nil }
        let server = RelayGate.key(rest)
        lock.lock(); defer { lock.unlock() }
        if noSockets.contains(server) { return nil }
        if let s = sockets[ws.absoluteString] { return s }
        let s = RoomSocket(pool: self, room: room, url: ws, restRoot: rest, server: server)
        sockets[ws.absoluteString] = s
        return s
    }

    /// Whether `server` is on REST + SSE for the rest of this run.
    public func isFallback(server: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return noSockets.contains(server)
    }

    func opened(server: String) {
        lock.lock(); failedWhileUp[server] = 0; lock.unlock()
    }

    /// v0.27.1: `back(downSince)` runs when `room`'s socket opens again after it went down (a relay / Durable Object
    /// restart, a network drop, a refusal that ended) and when the room switches to REST + SSE after its socket had
    /// been up: the channels write their presence right away (what the socket held in the relay's memory may be lost).
    /// Not for the first open. Returns the token for `stopWatching`; nil when the room has no socket address.
    public func watchReconnects(of room: SealedRoom, _ back: @escaping @Sendable (_ downSince: Date) -> Void) -> UUID? {
        guard let ws = RelaySocketFrames.socketURL(databaseURL: room.databaseURL, section: room.section, id: room.id) else { return nil }
        let token = UUID()
        lock.lock(); watchers[ws.absoluteString, default: [:]][token] = back; lock.unlock()
        return token
    }

    public func stopWatching(_ token: UUID?) {
        guard let token else { return }
        lock.lock()
        for key in Array(watchers.keys) { watchers[key]?[token] = nil }
        lock.unlock()
    }

    func reconnected(url: URL, downSince: Date) {
        lock.lock(); let all = Array((watchers[url.absoluteString] ?? [:]).values); lock.unlock()
        for back in all { back(downSince) }
    }

    @discardableResult
    func failedOpen(server: String, status: Int?, probeUp: Bool?) -> RelaySocketFrames.OpenVerdict {
        lock.lock(); defer { lock.unlock() }
        let (verdict, n) = RelaySocketFrames.afterFailedOpen(status: status, probeUp: probeUp, failedWhileUp: failedWhileUp[server] ?? 0)
        failedWhileUp[server] = n
        if verdict == .noSockets || verdict == .blocked {
            noSockets.insert(server)
            NSLog("[lulu] relay socket: %@ → REST + SSE for this run", verdict == .noSockets ? "the relay has no sockets" : "sockets are blocked on the way")
            // v0.27.1: every room of this server whose socket had been up writes its presence over REST at once.
            for s in sockets.values where s.server == server { Task { await s.fellBack() } }
        }
        return verdict
    }

    /// Open sockets (tests).
    public var openCount: Int {
        lock.lock(); let all = Array(sockets.values); lock.unlock()
        return all.count
    }

    /// Tests: close every socket and forget every decision.
    public func reset() async {
        lock.lock(); let all = Array(sockets.values); sockets = [:]; noSockets = []; failedWhileUp = [:]; lock.unlock()
        for s in all { await s.shutdown() }
    }
}

/// "Use REST for this one" (no socket now).
enum RoomSocketUnavailable: Error { case useREST }

/// Settles once: the socket opened, or not (failed / timed out). Also keeps the close code and reason.
final class RoomSocketDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var waiter: CheckedContinuation<Bool, Never>?
    private var result: Bool?
    private var code: Int?
    private var reason: String?

    var close: (code: Int, reason: String?)? {
        lock.lock(); defer { lock.unlock() }
        return code.map { ($0, reason) }
    }

    func waitOpen(timeout: TimeInterval) async -> Bool {
        await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            lock.lock()
            if let r = result { lock.unlock(); c.resume(returning: r); return }
            waiter = c
            lock.unlock()
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0.1, timeout) * 1e9))
                self?.settle(false)
            }
        }
    }

    private func settle(_ ok: Bool) {
        lock.lock()
        guard result == nil else { lock.unlock(); return }
        result = ok
        let w = waiter
        waiter = nil
        lock.unlock()
        w?.resume(returning: ok)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        settle(true)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        lock.lock()
        code = closeCode.rawValue
        self.reason = reason.map { String(decoding: $0, as: UTF8.self) }
        lock.unlock()
        settle(false)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        settle(false)
    }
}

/// One room's socket. All state is actor-isolated; URLSession callbacks hop in.
actor RoomSocket {
    private let pool: RoomSocketPool
    private let room: SealedRoom
    private let url: URL
    private let restRoot: URL
    nonisolated let server: String

    private var task: URLSessionWebSocketTask?
    private var delegate: RoomSocketDelegate?
    private var opening: Task<Bool, Never>?
    private var openedAt: Date?
    /// v0.27.1: when the socket went down unexpectedly (nil = up, never opened, or closed on purpose).
    private var downSince: Date?
    private var generation = 0
    private var notBefore = Date.distantPast
    private var backoff = RetryBackoff(base: 1, cap: 60)
    private var nextId = 1
    private var pending: [Int: CheckedContinuation<RelaySocketFrames.ServerFrame, Error>] = [:]
    private var subs: [Int: Sub] = [:]
    private var lastHeard = Date()
    private var lastUsed = Date()
    private var pingSentAt: Date?

    struct Sub {
        let yield: @Sendable (SSEEvent) -> Void
        let finish: @Sendable (Error?) -> Void
        var lastKeepAlive: Date
    }

    init(pool: RoomSocketPool, room: SealedRoom, url: URL, restRoot: URL, server: String) {
        self.pool = pool
        self.room = room
        self.url = url
        self.restRoot = restRoot
        self.server = server
    }

    // MARK: Requests

    /// A REST request of the room over the socket. Throws `RoomSocketUnavailable.useREST` when it has to go over REST.
    func exchange(_ req: URLRequest) async throws -> (Data, URLResponse) {
        guard let reqURL = req.url,
              RelaySocketFrames.route(reqURL, databaseURL: room.databaseURL, section: room.section, id: room.id) != nil
        else { throw RoomSocketUnavailable.useREST }
        let timeout = req.timeoutInterval > 0 ? req.timeoutInterval : 60
        try await ensureOpen(timeout: min(timeout, 10), waitAtMost: RelaySocketFrames.restAfter)
        let id = takeId()
        guard let frame = try RelaySocketFrames.frame(for: req, id: id, databaseURL: room.databaseURL, section: room.section, id: room.id)
        else { throw RoomSocketUnavailable.useREST }
        lastUsed = Date()
        let answer = try await send(frame, id: id, timeout: timeout)
        guard case .ack(_, let status, let body, let etag, let retryAfter) = answer else { throw URLError(.badServerResponse) }
        var headers = ["Content-Type": "application/json; charset=utf-8"]
        if let etag { headers["ETag"] = etag }
        if let retryAfter { headers["Retry-After"] = String(retryAfter) }
        guard let response = HTTPURLResponse(url: reqURL, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else {
            throw URLError(.badServerResponse)
        }
        return (Data(body.utf8), response)
    }

    // MARK: Streams

    /// Subscribes to `path` (`query` percent-encoded). Events go to `yield` (the snapshot `put` first); when the socket
    /// goes, `finish` gets the error. Returns the subscription id (for `unsubscribe`). Throws `useREST` when there is no
    /// socket now, `FirebaseError.http` when the relay refused the subscription.
    func subscribe(path: String, query: String?, yield: @escaping @Sendable (SSEEvent) -> Void,
                   finish: @escaping @Sendable (Error?) -> Void) async throws -> Int {
        try await ensureOpen(timeout: 10)
        let id = takeId()
        let frame = try RelaySocketFrames.frame(op: "sub", id: id, path: path, query: query)
        subs[id] = Sub(yield: yield, finish: finish, lastKeepAlive: Date())
        lastUsed = Date()
        do {
            let answer = try await send(frame, id: id, timeout: 20)
            guard case .ack(_, let status, let body, _, let retryAfter) = answer else { throw URLError(.badServerResponse) }
            if status != 200 {
                subs.removeValue(forKey: id)
                noteStatus(status, retryAfter: retryAfter, body: body)
                throw FirebaseError.http(status)
            }
            return id
        } catch {
            subs.removeValue(forKey: id)
            throw error
        }
    }

    func unsubscribe(_ id: Int) {
        guard subs.removeValue(forKey: id) != nil, let task, openedAt != nil else { return }
        lastUsed = Date()
        if let f = try? RelaySocketFrames.frame(op: "unsub", id: takeId(), sub: id) {
            task.send(.string(String(decoding: f, as: UTF8.self))) { _ in }
        }
    }

    // MARK: Socket

    private func takeId() -> Int {
        defer { nextId = nextId == Int.max ? 1 : nextId + 1 }
        return nextId
    }

    /// `waitAtMost` (requests): a socket that is slow to open (a proxy holding the upgrade) must not hold a request up —
    /// after that long it goes over REST while the open goes on for the next one.
    private func ensureOpen(timeout: TimeInterval, waitAtMost: TimeInterval? = nil) async throws {
        if task != nil, openedAt != nil { return }
        if opening == nil {
            if Date() < notBefore || pool.isFallback(server: server) { throw RoomSocketUnavailable.useREST }
            // A held server: the request fails at once over REST too (RelayGate), nothing goes out.
            if room.gate.remaining(restRoot) > 0 { throw RoomSocketUnavailable.useREST }
            opening = Task {
                let ok = await self.open(timeout: timeout)
                self.opening = nil
                return ok
            }
        }
        guard let o = opening else { throw RoomSocketUnavailable.useREST }
        guard await Self.value(of: o, atMost: waitAtMost) == true else { throw RoomSocketUnavailable.useREST }
    }

    /// The open's result, or nil when it takes longer than `atMost` (the open itself goes on).
    private static func value(of t: Task<Bool, Never>, atMost: TimeInterval?) async -> Bool? {
        guard let atMost else { return await t.value }
        return await withTaskGroup(of: Bool?.self) { g in
            g.addTask { await t.value }
            g.addTask { try? await Task.sleep(nanoseconds: UInt64(atMost * 1e9)); return nil }
            let first = await g.next() ?? nil
            g.cancelAll()
            return first
        }
    }

    private func open(timeout: TimeInterval) async -> Bool {
        let d = RoomSocketDelegate()
        let t = pool.session.webSocketTask(with: RelayClientTag.request(url))   // §38: X-LuluPet-Client
        t.delegate = d
        t.maximumMessageSize = 1 << 20
        t.resume()
        if await d.waitOpen(timeout: timeout) {
            generation += 1
            task = t
            delegate = d
            openedAt = Date()
            lastHeard = Date()
            lastUsed = Date()
            pingSentAt = nil
            pool.opened(server: server)
            receive(t, generation)
            watch(generation)
            if let was = downSince {
                downSince = nil
                pool.reconnected(url: url, downSince: was)
            }
            return true
        }
        t.cancel()
        let http = t.response as? HTTPURLResponse
        let status = http?.statusCode
        if let status, let held = HTTPURLResponse(url: restRoot, statusCode: status, httpVersion: "HTTP/1.1",
                                                    headerFields: http?.allHeaderFields as? [String: String]) {
            room.gate.note(held)   // 429 / 503 + Retry-After: the server's hold, as over REST
        }
        var probeUp: Bool?
        if status == nil || (200..<400).contains(status!) { probeUp = await probe() }
        let refusedWith = status.flatMap { (200..<400).contains($0) ? nil : $0 }   // a 2xx / 3xx page: a proxy, not the relay
        let verdict = pool.failedOpen(server: server, status: refusedWith, probeUp: probeUp)
        if verdict != .noSockets && verdict != .blocked {
            notBefore = Date().addingTimeInterval(backoff.next())
        }
        return false
    }

    /// `GET <relay>/_relay/health`: the Worker answers it without the Durable Object (one Worker request).
    private func probe() async -> Bool {
        guard let base = URL(string: room.databaseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/_relay/health") else { return false }
        var req = URLRequest(url: base)
        req.timeoutInterval = 5
        guard let (_, r) = try? await pool.session.data(for: req) else { return false }
        return (r as? HTTPURLResponse)?.statusCode == 200
    }

    private func send(_ frame: Data, id: Int, timeout: TimeInterval) async throws -> RelaySocketFrames.ServerFrame {
        guard let task, openedAt != nil else { throw URLError(.networkConnectionLost) }
        let gen = generation
        return try await withCheckedThrowingContinuation { (c: CheckedContinuation<RelaySocketFrames.ServerFrame, Error>) in
            pending[id] = c
            task.send(.string(String(decoding: frame, as: UTF8.self))) { error in
                guard let error else { return }
                // The frame did not go out: the socket is closed or closing. A relay that refuses a room accepts the
                // upgrade and closes at once, so this can beat the close code — the request must wait for it (the
                // refusal answers it, as REST would have) instead of failing here.
                Task { await self.closed(task, gen, error: error) }
            }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(max(0.5, timeout) * 1e9))
                await self.timedOut(id, gen: gen, after: timeout)
            }
        }
    }

    private func fail(_ id: Int, _ error: Error) {
        pending.removeValue(forKey: id)?.resume(throwing: error)
    }

    private func timedOut(_ id: Int, gen: Int, after timeout: TimeInterval) {
        guard pending[id] != nil else { return }
        fail(id, URLError(.timedOut))
        // Nothing heard for as long as the request waited: the socket is gone (a half-open TCP connection).
        if gen == generation, Date().timeIntervalSince(lastHeard) >= timeout { died(gen, error: URLError(.timedOut)) }
    }

    private func receive(_ t: URLSessionWebSocketTask, _ gen: Int) {
        Task { [weak self] in
            while true {
                do {
                    let msg = try await t.receive()
                    guard let self else { return }
                    await self.heard(msg, gen)
                } catch {
                    await self?.closed(t, gen, error: error)
                    return
                }
            }
        }
    }

    private func heard(_ msg: URLSessionWebSocketTask.Message, _ gen: Int) {
        guard gen == generation else { return }
        let now = Date()
        lastHeard = now
        pingSentAt = nil
        var text: String?
        switch msg {
        case .string(let s): text = s
        case .data(let d): text = String(decoding: d, as: UTF8.self)
        @unknown default: text = nil
        }
        var evented: Int?
        if let text, let frame = RelaySocketFrames.parse(text) {
            switch frame {
            case .ack(let id, _, _, _, _):
                pending.removeValue(forKey: id)?.resume(returning: frame)
            case .event(let sub, let event, let data):
                if var s = subs[sub] {
                    s.yield(SSEEvent(event: event, data: data))
                    s.lastKeepAlive = now
                    subs[sub] = s
                    evented = sub
                }
            case .pong:
                break
            }
        }
        keepAlives(now, except: evented)
    }

    /// The socket is heard: subscriptions get a `keep-alive` (≤ every 20 s), as the SSE streams did.
    private func keepAlives(_ now: Date, except: Int? = nil) {
        for (id, var s) in subs where id != except && now.timeIntervalSince(s.lastKeepAlive) >= RelaySocketFrames.keepAliveEvery {
            s.yield(SSEEvent(event: "keep-alive", data: "null"))
            s.lastKeepAlive = now
            subs[id] = s
        }
    }

    /// Liveness and idle close, every 5 s while this socket generation lives.
    private func watch(_ gen: Int) {
        Task { [weak self] in
            while true {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                guard let self, await self.tick(gen) else { return }
            }
        }
    }

    private func tick(_ gen: Int) -> Bool {
        guard gen == generation, let task, openedAt != nil else { return false }
        let now = Date()
        if subs.isEmpty, pending.isEmpty, now.timeIntervalSince(lastUsed) >= RelaySocketFrames.idleClose {
            task.cancel(with: .normalClosure, reason: nil)
            died(gen, error: nil)
            downSince = nil   // closed on purpose: nothing to announce when it opens again
            return false
        }
        if let sent = pingSentAt {
            if now.timeIntervalSince(sent) >= RelaySocketFrames.pongTimeout {
                task.cancel(with: .goingAway, reason: nil)
                died(gen, error: URLError(.timedOut))
                return false
            }
        } else if now.timeIntervalSince(lastHeard) >= RelaySocketFrames.pingAfterSilence {
            // A protocol ping: answered by the relay's runtime, never wakes (or bills) the Durable Object.
            pingSentAt = now
            task.sendPing { [weak self] error in
                guard error == nil, let self else { return }
                Task { await self.pong(gen) }
            }
        }
        return true
    }

    private func pong(_ gen: Int) {
        guard gen == generation else { return }
        lastHeard = Date()
        pingSentAt = nil
        keepAlives(lastHeard)
    }

    /// The socket `t` (generation `gen`) failed to send or receive: it is closed or closing. Waits for its close code
    /// — the relay's refusal (4404 unknown room, 4429 / 4503 busy, …) arrives in the delegate separately from, and
    /// possibly after, the I/O error, by more than 100 ms on a busy machine — then `died` answers everyone waiting.
    /// Whichever of the receive loop and a failed send gets here first settles it; the other is a no-op.
    private func closed(_ t: URLSessionWebSocketTask, _ gen: Int, error: Error?) async {
        for _ in 0..<15 {
            if gen != generation { return }   // already settled
            if t.closeCode.rawValue != 0 || delegate?.close != nil { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        died(gen, error: error)
    }

    /// The socket is gone (closed, failed, refused). Waiting requests and subscriptions learn why.
    private func died(_ gen: Int, error: Error?) {
        guard gen == generation, task != nil else { return }
        let lived = openedAt.map { Date().timeIntervalSince($0) } ?? 0
        let close = delegate?.close ?? task.flatMap { $0.closeCode.rawValue != 0 ? ($0.closeCode.rawValue, $0.closeReason.map { String(decoding: $0, as: UTF8.self) }) : nil }
        task = nil
        delegate = nil
        openedAt = nil
        downSince = Date()
        generation += 1
        if lived >= 30 { backoff.reset() }
        let refused = close.flatMap { RelaySocketFrames.refusal(closeCode: $0.code, reason: $0.reason) }
        let waiting = pending
        pending = [:]
        let streams = subs
        subs = [:]
        if let refused {
            // The relay refused the socket: everyone gets its answer, as REST would have.
            noteStatus(refused.status, retryAfter: refused.retryAfter, body: nil)
            notBefore = Date().addingTimeInterval(backoff.next())
            let body = #"{"error":"socket refused"}"#
            for (id, c) in waiting {
                c.resume(returning: .ack(id: id, status: refused.status, body: body, etag: nil, retryAfter: refused.retryAfter))
            }
            for s in streams.values { s.finish(FirebaseError.http(refused.status)) }
            return
        }
        if lived < 30 { notBefore = Date().addingTimeInterval(backoff.next()) }
        let lost = URLError(.networkConnectionLost)
        for c in waiting.values { c.resume(throwing: lost) }
        for s in streams.values { s.finish(lost) }
        _ = error
    }

    /// A status the relay gave over the socket, for `RelayGate` (429 / 503 + Retry-After holds the server).
    private func noteStatus(_ status: Int, retryAfter: Int?, body: String?) {
        var headers: [String: String] = [:]
        if let retryAfter { headers["Retry-After"] = String(retryAfter) }
        if let r = HTTPURLResponse(url: restRoot, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
            room.gate.note(r, body: body.map { Data($0.utf8) })
        }
    }

    /// v0.27.1: the server went to REST + SSE for this run: if this socket had been up, its channels write presence now.
    func fellBack() {
        guard let was = downSince else { return }
        downSince = nil
        pool.reconnected(url: url, downSince: was)
    }

    func shutdown() {
        task?.cancel(with: .normalClosure, reason: nil)
        died(generation, error: nil)
        downSince = nil
    }
}

/// A stream's subscription on a socket, so ending the stream unsubscribes (also when it ends before the subscription
/// was made).
final class SocketSubscription: @unchecked Sendable {
    private let lock = NSLock()
    private var socket: RoomSocket?
    private var id: Int?
    private var cancelled = false

    func set(_ socket: RoomSocket, _ id: Int) {
        lock.lock()
        let late = cancelled
        if !late { self.socket = socket; self.id = id }
        lock.unlock()
        if late { Task { await socket.unsubscribe(id) } }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let s = socket, i = id
        socket = nil
        lock.unlock()
        if let s, let i { Task { await s.unsubscribe(i) } }
    }
}
