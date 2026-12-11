import Foundation
import LuluCore
import LuluSync

// v0.25.1 relay load (Cloudflare Free daily limits): presence write policy, retry backoff, the per-server throttle hold.

@MainActor
func runRelayLoadTests() async {
    // MARK: RetryBackoff
    do {
        var b = RetryBackoff(base: 5, cap: 300)
        let tops = (0..<8).map { _ in b.next(random: 1) }
        check(tops == [5, 10, 20, 40, 80, 160, 300, 300], "backoff: doubles from the base, capped \(tops)")
        b.reset()
        check(b.next(random: 0) == 2.5 && b.next(random: 0.5) == 7.5, "backoff: equal jitter, the wait is in [d/2, d]")
        var c = RetryBackoff(base: 1, cap: 60)
        for _ in 0..<100 { _ = c.next() }
        let w = c.next()
        check(w >= 30 && w <= 60 && w.isFinite, "backoff: stays finite and capped after many failures (\(w))")
    }

    // MARK: RelayThrottle
    do {
        let cf = Data("<title>Worker exceeded resource limits | example | Cloudflare</title> Error code: 1027".utf8)
        check(RelayThrottle.hold(status: 429, retryAfter: 120, body: nil) == 120, "throttle: 429 honours Retry-After")
        check(RelayThrottle.hold(status: 429, retryAfter: nil, body: Data(#"{"error":"Too many requests"}"#.utf8)) == 30, "throttle: plain 429 → 30 s")
        check(RelayThrottle.hold(status: 429, retryAfter: nil, body: cf) == 1800, "throttle: Cloudflare 1027 without Retry-After → 30 min")
        check(RelayThrottle.hold(status: 429, retryAfter: 60, body: cf) == 600, "throttle: daily limit is at least 10 min")
        check(RelayThrottle.hold(status: 429, retryAfter: 86_400, body: nil) == 3600, "throttle: no hold over an hour")
        check(RelayThrottle.hold(status: 503, retryAfter: 90, body: nil) == 90, "throttle: 503 + Retry-After (Durable Object over limit)")
        check(RelayThrottle.hold(status: 503, retryAfter: nil, body: nil) == nil && RelayThrottle.hold(status: 500, retryAfter: 10, body: nil) == nil
              && RelayThrottle.hold(status: 404, retryAfter: nil, body: cf) == nil, "throttle: other errors are the loops' own backoff")
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        check(RelayThrottle.parseRetryAfter("120", now: now) == 120 && RelayThrottle.parseRetryAfter(" 0 ", now: now) == 0, "Retry-After: seconds")
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "GMT"); f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        check(RelayThrottle.parseRetryAfter(f.string(from: now.addingTimeInterval(300)), now: now) == 300, "Retry-After: HTTP date")
        check(RelayThrottle.parseRetryAfter("-5", now: now) == nil && RelayThrottle.parseRetryAfter("soon", now: now) == nil
              && RelayThrottle.parseRetryAfter(nil, now: now) == nil, "Retry-After: junk is ignored")
        var b = RetryBackoff(base: 10, cap: 10_000)
        for _ in 0..<10 { _ = b.next(random: 1) }
        check(RelayThrottle.retryDelay(backoff: &b, serverAnswered: true, hold: 0, random: 1) == 300, "loops: server errors back off up to 5 min")
        check(RelayThrottle.retryDelay(backoff: &b, serverAnswered: false, hold: 0, random: 1) == 60, "loops: network errors up to 1 min")
        var b2 = RetryBackoff(base: 1, cap: 300)
        let d = RelayThrottle.retryDelay(backoff: &b2, serverAnswered: true, hold: 1800, random: 0.5)
        check(d > 1800 && d < 1806, "loops: never before the hold is over (\(d))")
    }

    // MARK: Keep-alive intervals vs every receiver's online threshold
    do {
        let worst = Presence.heartbeatInterval + Presence.tolerance(for: Presence.heartbeatInterval) + FirebaseClient.presenceTimeout
        check(Presence.heartbeatInterval == 55 && Int64(worst * 1000) < Presence.thresholdMs,
              "pair keep-alive 55 s: a late tick + a write that takes the whole timeout still lands inside the 75 s threshold (\(worst) s)")
        check(PowerProfile.ac.heartbeat == 55 && PowerProfile.battery.heartbeat == 55, "pair keep-alive is the same on AC and battery")
        let groupWorst = GroupPresence.heartbeatInterval * GroupPresence.idleKeepAliveFactor + 5 + GroupClient.timeout
        check(Int64(groupWorst * 1000) < GroupPresence.onlineMs, "group idle keep-alive 90 s + 5 s loop + slow write < 120 s (\(groupWorst) s)")
        check(Double(GroupSeat.inUseMs) / 1000 > GroupPresence.heartbeatInterval + 5, "group: an in-use device still refreshes activeAt inside the 60 s in-use window")
    }

    // MARK: PresenceWritePolicy
    do {
        var p = PresenceWritePolicy(keepAlive: 55, minGap: 0.25, lookGap: 30)
        check(p.keepAliveDue(now: 0), "policy: the first keep-alive is due at once")
        p.wrote(at: 0)
        check(!p.keepAliveDue(now: 54) && p.keepAliveDue(now: 55) && p.keepAliveDue(now: 50, window: 5), "policy: keep-alive every 55 s (early window)")
        check(p.keepAliveDelay(now: 20) == 35, "policy: keep-alive delay")
        check(p.change(now: 10, urgent: true) == 0, "policy: 勿扰 / 专注 changes are written at once")
        check(p.change(now: 10, urgent: true) == nil && p.change(now: 10, urgent: false) == nil, "policy: a burst is one write")
        p.wrote(at: 10)
        check(p.change(now: 10.1, urgent: true).map { abs($0 - 0.15) < 1e-9 } == true, "policy: two change writes at least minGap apart")
        p.wrote(at: 10.25)
        check(p.change(now: 11, urgent: false).map { abs($0 - 29.25) < 1e-9 } == true, "policy: a look change waits until 30 s after the last write")
        check(p.change(now: 12, urgent: false) == nil, "policy: more pose changes fold into the pending write")
        check(p.change(now: 13, urgent: true) == 0, "policy: an urgent change overtakes a pending look write")
        p.wrote(at: 13)
        check(p.pendingAt == nil && !p.keepAliveDue(now: 60) && p.keepAliveDue(now: 68), "policy: a change write pushes the keep-alive out")
        check(p.change(now: 100, urgent: false) == 0, "policy: a look change long after the last write goes at once")
        p.wrote(at: 100)
        p.failed(at: 100.5, retryIn: 10)
        check(abs(p.keepAliveDelay(now: 100.5) - 10) < 1e-9, "policy: a failed write retries sooner than the keep-alive")
        p.failed(at: 101, retryIn: 3600)
        check(abs(p.keepAliveDelay(now: 101) - 9.5) < 1e-9, "policy: …and a later failure never pushes it out")
        var fast = PresenceWritePolicy(keepAlive: 0.1)
        fast.wrote(at: 0)
        check(fast.change(now: 0.01, urgent: false).map { abs($0 - 0.09) < 1e-9 } == true, "policy: gaps never exceed the keep-alive (test timings)")
    }

    // MARK: RelayGate + SealedRoom over the stub
    let cfg = URLSessionConfiguration.ephemeral
    cfg.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: cfg)
    do {
        let gate = RelayGate()
        let room = SealedRoom(databaseURL: "https://gate.test", section: SealedRoom.pairs, id: "PAIR", sealer: nil, session: session, gate: gate)
        let other = SealedRoom(databaseURL: "https://other.test", section: SealedRoom.pairs, id: "PAIR", sealer: nil, session: session, gate: gate)
        StubProtocol.replies = [
            "PUT /pairs/PAIR/presence/lulu.json": .init(status: 429, body: "{}", headers: ["Retry-After": "120"]),
            "GET /pairs/PAIR/read/lulu.json": .init(status: 200, body: "null"),
            "GET /pairs/PAIR/presence.json sse": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
        ]
        StubProtocol.requests = []
        var first: Error?
        do { try await room.request("PUT", "presence/lulu", json: ["lastSeen": 1]) } catch { first = error }
        check((first as? FirebaseError) == .http(429), "gate: the 429 itself is reported as http(429)")
        let left = gate.remaining(try! room.url("x"))
        check(left > 115 && left <= 120, "gate: Retry-After 120 holds the server (\(left))")
        var second: Error?
        do { try await room.request("GET", "read/lulu") } catch { second = error }
        if case .throttled(let t)? = second as? FirebaseError { check(t > 115, "gate: while held, requests fail at once (\(t) s left)") }
        else { check(false, "gate: while held, requests fail at once (\(String(describing: second)))") }
        let (_, sseError) = await collect(room.eventStream("presence"))
        if case .throttled? = sseError as? FirebaseError { check(true, "gate: …streams too") } else { check(false, "gate: …streams too (\(String(describing: sseError)))") }
        check(StubProtocol.requests.count == 1, "gate: nothing reached the server while held (\(StubProtocol.requests.count) requests)")
        let otherOK = (try? await other.request("GET", "read/lulu")) != nil
        check(otherOK, "gate: other servers are not held")
        gate.reset()
        let againOK = (try? await room.request("GET", "read/lulu")) != nil
        check(againOK && gate.remaining(try! room.url("x")) == 0, "gate: after the hold, requests go out again")
        let cfBody = "<!DOCTYPE html><title>Cloudflare</title> error code: 1027"
        StubProtocol.replies["GET /pairs/PAIR/messages.json sse"] = .init(status: 429, body: cfBody, contentType: "text/html")
        let (_, cfError) = await collect(room.eventStream("messages"))
        let held = gate.remaining(try! room.url("x"))
        check((cfError as? FirebaseError) == .http(429) && held > 1790, "gate: a Cloudflare 1027 page on a stream holds 30 min (\(held))")
        StubProtocol.replies = [:]
    }

    // MARK: PairChannel: idle writes = keep-alives only; a burst of changes = one write; 429 → quiet
    do {
        RelayGate.shared.reset()
        let fb = FirebaseClient(databaseURL: "https://load.test", pairCode: "PAIR", session: session)
        StubProtocol.replies = [
            "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
            "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "{\"lastSeen\":\(nowMs())}"),
            "GET /pairs/PAIR/read/lulu.json": .init(status: 200, body: "null"),
            "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
        ]
        StubProtocol.requests = []
        let ch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://load.test"),
                             store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
        ch.heartbeatInterval = 1
        ch.presencePollInterval = 0.5   // PresenceSchedule's floor
        ch.start()
        try? await Task.sleep(nanoseconds: 2_200_000_000)
        let puts = { StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path.hasSuffix("presence/lulu.json") }.count }
        let idle = puts()
        check(idle >= 2 && idle <= 3, "pair: idle = one keep-alive per interval, not one per poll (\(idle) writes in 2.2 s at 1 s)")
        let polls = StubProtocol.requests.filter { $0.method == "GET" && $0.url.path.hasSuffix("presence/lumei.json") }.count
        check(polls >= 4, "pair: the partner poll keeps its own (faster) pace (\(polls))")
        ch.heartbeatInterval = 30   // no keep-alive in the way of the burst count
        try? await Task.sleep(nanoseconds: 600_000_000)
        let before = puts()
        ch.dnd = DNDStatus(mood: "busy", untilMs: 0)
        ch.setFocus(FocusStatus(phase: "focus", until: nowMs() + 600_000))
        ch.setPlace(nil)
        ch.dnd = nil
        try? await Task.sleep(nanoseconds: 150_000_000)
        check(puts() == before + 1, "pair: four changes in one go = one write (\(puts() - before))")
        ch.stop()

        // A 429 with Retry-After: the channel stops writing and reconnecting until the hold is over.
        StubProtocol.replies["PUT /pairs/PAIR/presence/lulu.json"] = .init(status: 429, body: "{}", headers: ["Retry-After": "3600"])
        StubProtocol.replies["GET /pairs/PAIR/messages.json"] = .init(status: 429, body: "{}", headers: ["Retry-After": "3600"])
        StubProtocol.requests = []
        let ch2 = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://load.test"),
                              store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
        ch2.heartbeatInterval = 0.1
        ch2.presencePollInterval = 0.1
        nonisolated(unsafe) var failedTrouble: [LinkTrouble?] = []
        nonisolated(unsafe) var conn: [PairChannel.ConnectionState] = []
        ch2.onSendFailed = { _, t in failedTrouble.append(t) }
        ch2.onConnection = { conn.append($0) }
        ch2.start()
        ch2.send(Message(from: .lulu, kind: .text, text: "hi", ts: nowMs()))
        try? await Task.sleep(nanoseconds: 500_000_000)
        let n0 = StubProtocol.requests.count
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        let n = StubProtocol.requests.count
        check(n0 <= 6 && n == n0, "pair: after a 429 + Retry-After nothing more reaches the server (\(n0) requests in flight at once, then \(n - n0) in 2 s)")
        // v0.26: no silent delivery later — the message is 「没发出去」 at once (the hold means "too full now").
        check(ch2.outbox.isEmpty && ch2.failedIds.count == 1 && failedTrouble == [.unreachable], "v0.26 pair: a held relay fails the message at once, never queued for later (\(failedTrouble))")
        check(conn.contains(.offline(.unreachable)) && !conn.contains(.offline(.offline)), "v0.26 pair: own Firebase + 429 is 「连不上数据库」, never 「网络断开」 (\(conn))")
        ch2.stop()
        RelayGate.shared.reset()
        StubProtocol.replies = [:]
    }
}
