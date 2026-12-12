import Foundation
import LuluCore
import LuluSync

// v0.27 「连接方式升级」: the room socket on 噜噜中转 (RelaySocketFrames in LuluCore, RoomSocket in LuluSync) against
// relay/spec/ws-frames.json, plus a round trip through the real Node relay (relay/node/server.mjs): over the socket,
// and falling back to REST + SSE when the relay refuses sockets (--no-ws).

private let socketRepoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func jsonObject(_ s: String) -> Any? { try? JSONSerialization.jsonObject(with: Data(s.utf8), options: [.fragmentsAllowed]) }
private func sameJSON(_ a: Any?, _ b: Any?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case (let x as NSObject, let y as NSObject): return x.isEqual(y)
    default: return false
    }
}

func runRoomSocketTests() async {
    // MARK: URLs and routes
    check(RelaySocketFrames.socketURL(databaseURL: "https://relay.example/", section: "pairs", id: "abc")?.absoluteString == "wss://relay.example/pairs/abc/ws",
          "socket: https → wss, /pairs/<id>/ws")
    check(RelaySocketFrames.socketURL(databaseURL: "http://127.0.0.1:8787", section: "groups", id: "abc")?.absoluteString == "ws://127.0.0.1:8787/groups/abc/ws",
          "socket: http → ws, groups")
    check(RelaySocketFrames.socketURL(databaseURL: "relay.example", section: "pairs", id: "abc") == nil, "socket: not an http(s) URL → none")

    // §38 (v0.29.1): the Mac names platform + version to 噜噜中转, nothing else
    check(RelayClientTag.value(version: "0.29.1") == "mac/0.29.1", "client tag: mac/<version>")
    check(RelayClientTag.value(version: nil) == nil && RelayClientTag.value(version: "dev") == nil && RelayClientTag.value(version: "0.29") == nil
          && RelayClientTag.value(version: "0.29.1 (500)") == nil, "client tag: only x.y.z")
    let savedVersion = RelayClientTag.version
    RelayClientTag.version = "0.29.1"
    let up = RelayClientTag.request(URL(string: "wss://relay.example/pairs/abc/ws")!)
    check(up.value(forHTTPHeaderField: "X-LuluPet-Client") == "mac/0.29.1" && up.url?.query == nil, "client tag: on the socket upgrade as a header")
    RelayClientTag.version = "dev"
    check(RelayClientTag.request(URL(string: "wss://relay.example/pairs/abc/ws")!).value(forHTTPHeaderField: "X-LuluPet-Client") == nil, "client tag: none without a version")
    RelayClientTag.version = savedVersion
    let base = "http://127.0.0.1:8787/"
    func route(_ s: String) -> (String, String?)? {
        RelaySocketFrames.route(URL(string: s)!, databaseURL: base, section: "pairs", id: "rid").map { ($0.path, $0.query) }
    }
    check(route("http://127.0.0.1:8787/pairs/rid/messages.json?orderBy=%22ts%22&startAt=5").map { $0.0 == "messages" && $0.1 == "orderBy=%22ts%22&startAt=5" } == true,
          "route: path + query (query kept percent-encoded)")
    check(route("http://127.0.0.1:8787/pairs/rid/devices/lulu/mac%3A1.json").map { $0.0 == "devices/lulu/mac:1" && $0.1 == nil } == true, "route: segments decoded")
    check(route("http://127.0.0.1:8787/pairs/rid.json").map { $0.0 == "" } == true, "route: the room itself = \"\"")
    check(route("http://127.0.0.1:8787/pairs/other/messages.json") == nil && route("http://127.0.0.1:8787/groups/rid/x.json") == nil,
          "route: another room → nil")

    // MARK: Refusals and the fallback decision
    check(RelaySocketFrames.refusal(closeCode: 4429, reason: #"{"retryAfter":30}"#).map { $0.status == 429 && $0.retryAfter == 30 } == true, "refusal: 4429 + retryAfter")
    check(RelaySocketFrames.refusal(closeCode: 4404, reason: "").map { $0.status == 404 && $0.retryAfter == nil } == true, "refusal: 4404")
    check(RelaySocketFrames.refusal(closeCode: 1000, reason: nil) == nil && RelaySocketFrames.refusal(closeCode: 1006, reason: nil) == nil, "refusal: ordinary closes are not")
    typealias V = RelaySocketFrames.OpenVerdict
    let table: [(Int?, Bool?, Int, V, Int)] = [
        (404, nil, 1, .noSockets, 0), (426, nil, 0, .noSockets, 0), (403, nil, 0, .noSockets, 0),
        (429, nil, 1, .busy, 1), (503, nil, 0, .busy, 0),
        (nil, true, 0, .retryLater, 1), (nil, true, 1, .blocked, 2), (nil, false, 1, .retryLater, 1), (nil, nil, 0, .retryLater, 0),
    ]
    for (status, probe, n, verdict, after) in table {
        let r = RelaySocketFrames.afterFailedOpen(status: status, probeUp: probe, failedWhileUp: n)
        check(r.0 == verdict && r.1 == after, "fallback: status \(status.map(String.init) ?? "none"), probe \(probe.map(String.init) ?? "-"), \(n) before → \(verdict)")
    }

    // MARK: Goldens (relay/spec/ws-frames.json)
    let gfile = socketRepoRoot.appendingPathComponent("relay/spec/ws-frames.json")
    guard let gdata = try? Data(contentsOf: gfile), let golden = (try? JSONSerialization.jsonObject(with: gdata)) as? [String: Any],
          let rooms = golden["rooms"] as? [String: String], let sessions = golden["sessions"] as? [[String: Any]] else {
        check(false, "ws-frames.json readable")
        return
    }
    var encoded = 0, decoded = 0
    for s in sessions {
        let section = s["room"] as? String == "group" ? SealedRoom.groups : SealedRoom.pairs
        let id = rooms[s["room"] as? String ?? ""] ?? ""
        for step in s["steps"] as? [[String: Any]] ?? [] {
            if let send = step["send"] as? [String: Any], let op = send["op"] as? String, let fid = send["id"] as? Int {
                var frame: Data?
                if op == "sub" || op == "unsub" {
                    frame = try? RelaySocketFrames.frame(op: op, id: fid, path: send["path"] as? String, query: send["query"] as? String, sub: send["sub"] as? Int)
                } else if ["get", "put", "patch", "post", "delete"].contains(op) {
                    let path = send["path"] as? String ?? ""
                    let url = path.isEmpty
                        ? (try? SealedRoom.rootURL(databaseURL: base, section: section, id: id)).flatMap { u in
                            (send["query"] as? String).flatMap { URL(string: u.absoluteString + "?" + $0) } ?? u }
                        : try? SealedRoom.url(databaseURL: base, section: section, id: id, path: path, query: send["query"] as? String)
                    var req = URLRequest(url: url!)
                    req.httpMethod = op.uppercased()
                    if send.keys.contains("body") { req.httpBody = try? JSONSerialization.data(withJSONObject: send["body"]!, options: [.fragmentsAllowed]) }
                    if let im = send["ifMatch"] as? String { req.setValue(im, forHTTPHeaderField: "if-match") }
                    if send["etag"] as? Bool == true { req.setValue("true", forHTTPHeaderField: "X-Firebase-ETag") }
                    frame = try? RelaySocketFrames.frame(for: req, id: fid, databaseURL: base, section: section, id: id)
                } else { continue }   // ops a client never sends (the golden's error case)
                let mine = frame.flatMap { try? JSONSerialization.jsonObject(with: $0) }
                check(sameJSON(mine, send), "golden encode: \(op) #\(fid) → \(frame.map { String(decoding: $0, as: UTF8.self) } ?? "nil")")
                encoded += 1
            }
            for text in step["receive"] as? [String] ?? [] {
                guard let want = jsonObject(text) as? [String: Any] else { continue }
                switch RelaySocketFrames.parse(text) {
                case .ack(let id, let status, let body, let etag, let retryAfter)?:
                    check(id == want["id"] as? Int && status == want["status"] as? Int && sameJSON(jsonObject(body), want["body"])
                          && etag == want["etag"] as? String && retryAfter == want["retryAfter"] as? Int, "golden decode: ack \(id)")
                case .event(let sub, let ev, let data)?:
                    check(sub == want["sub"] as? Int && ev == want["ev"] as? String && sameJSON(jsonObject(data), want["data"])
                          && text.contains(data), "golden decode: event of sub \(sub) (the data's own bytes)")
                case .pong?:
                    check(want["op"] as? String == "pong", "golden decode: pong")
                case nil:
                    check(false, "golden decode: \(text.prefix(80))")
                }
                decoded += 1
            }
        }
    }
    check(encoded >= 15 && decoded >= 20, "goldens: \(encoded) frames encoded, \(decoded) decoded")

    await runRoomSocketIntegration()
}

// MARK: Through the real relay

/// The Node relay in a child process (port picked by the OS), with its counters (HTTP requests, upgrades, frames).
private final class NodeRelay {
    let process = Process()
    let url: String
    let countersFile: URL
    let dir: URL

    init?(ws: Bool) {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("lulu-socket-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        countersFile = dir.appendingPathComponent("counters.json")
        let script = dir.appendingPathComponent("relay.mjs")
        let server = socketRepoRoot.appendingPathComponent("relay/node/server.mjs").path
        let js = """
        import { writeFileSync } from "node:fs";
        const { startRelay } = await import(\(String(decoding: try! JSONSerialization.data(withJSONObject: server, options: .fragmentsAllowed), as: UTF8.self)));
        const r = await startRelay({ port: 0, ws: \(ws), log: () => {} });
        const out = process.argv[2];
        setInterval(() => writeFileSync(out, JSON.stringify(r.counters)), 50);
        for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
        console.log("ready " + r.url);
        """
        try? js.write(to: script, atomically: true, encoding: .utf8)
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", "--disable-warning=ExperimentalWarning", script.path, countersFile.path]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        var line = ""
        let deadline = Date().addingTimeInterval(15)
        while !line.contains("\n"), Date() < deadline {
            let d = out.fileHandleForReading.availableData
            if d.isEmpty { break }
            line += String(decoding: d, as: UTF8.self)
        }
        guard let r = line.split(separator: "\n").first, r.hasPrefix("ready ") else { process.terminate(); return nil }
        url = String(r.dropFirst("ready ".count))
    }

    /// The relay writes its counters file shortly after each request; on a busy machine that can take a while,
    /// so poll (up to ~8 s) until a parsable, non-empty file is there.
    func counters() async -> [String: Int] {
        var last: [String: Int] = [:]
        for _ in 0..<40 {
            try? await Task.sleep(nanoseconds: 200_000_000)
            if let d = try? Data(contentsOf: countersFile),
               let c = (try? JSONSerialization.jsonObject(with: d)) as? [String: Int], !c.isEmpty {
                if c == last { return c }   // stable across two reads
                last = c
            }
        }
        return last
    }

    func stop() {
        process.terminate()
        process.waitUntilExit()
        try? FileManager.default.removeItem(at: dir)
    }
}

/// The first event of `stream` that `match`es within `timeout` (nil = none).
private func firstEvent(_ stream: AsyncThrowingStream<SSEEvent, Error>, timeout: TimeInterval, _ match: @escaping @Sendable (SSEEvent) -> Bool) async -> SSEEvent? {
    await withTaskGroup(of: SSEEvent?.self) { group in
        group.addTask {
            do { for try await ev in stream where match(ev) { return ev } } catch {}
            return nil
        }
        group.addTask {
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1e9))
            return nil
        }
        let first = await group.next() ?? nil
        group.cancelAll()
        return first
    }
}

private func runRoomSocketIntegration() async {
    for ws in [true, false] {
        let mode = ws ? "socket" : "fallback (--no-ws)"
        guard let relay = NodeRelay(ws: ws) else {
            print("SKIP room socket integration (\(mode)): node relay did not start")
            continue
        }
        defer { relay.stop() }
        let keys = PairKeys(secret: "SAMPLETESTABCDEFGHJKLMNP")
        let poolA = RoomSocketPool(session: URLSession(configuration: .ephemeral))
        let poolB = RoomSocketPool(session: URLSession(configuration: .ephemeral))
        let a = FirebaseClient(databaseURL: relay.url, pairCode: keys.routingId, session: .shared, sealer: Sealer(keys: keys), sockets: poolA)
        let b = FirebaseClient(databaseURL: relay.url, pairCode: keys.routingId, session: .shared, sealer: Sealer(keys: keys), sockets: poolB)

        // Presence: written by A, read by B.
        do {
            try await a.heartbeat(.lulu, identity: PresenceIdentity(character: .lulu, mode: .couple, device: "mac-sock"))
        } catch {
            // In fallback mode the first request may go over REST after the refused open: it must not fail.
            check(false, "\(mode): heartbeat \(error)")
        }
        let seen = try? await b.presence(.lulu)
        check(seen?.lastSeen ?? 0 > 0, "\(mode): B reads A's presence (\(String(describing: seen?.lastSeen)))")

        // A message: B's stream (snapshot first), A writes, B gets it opened.
        let stream = b.messageStream(since: 0)
        var m = Message.text("走 socket 吗", from: .lulu, ts: Int64(Date().timeIntervalSince1970 * 1000))
        m.id = PushKey.generate(at: m.ts)
        let id = m.id
        let writer = Task {
            try? await Task.sleep(nanoseconds: 600_000_000)
            try? await a.put(m)
        }
        let got = await firstEvent(stream, timeout: 10) { ev in FirebaseDecode.messages(from: ev).contains { $0.id == id } }
        _ = await writer.value
        check(got != nil, "\(mode): B's stream delivers A's message")
        check(FirebaseDecode.messages(from: got ?? SSEEvent(event: "", data: "")).first?.text == "走 socket 吗", "\(mode): …opened")

        // Conditional write (group slot claim style) over whatever transport: 200, then 412 with the holder.
        let room = a.room
        let first = try? await room.send("PUT", "read/lumei", json: ["ts": 1], headers: ["if-match": "null_etag"])
        let second = try? await room.send("PUT", "read/lumei", json: ["ts": 2], headers: ["if-match": "null_etag"])
        check(first?.status == 200 && second?.status == 412 && second?.etag != nil, "\(mode): if-match null_etag → 200, then 412 + ETag")

        // v0.29.1: the eye-drop tool sync goes through the room too (over the socket when there is one: the HTTP
        // check below stays at 0), sealed as before.
        let tools = ToolsSync(client: a, seat: .lulu)
        if let s = EyeDropsSettings(json: ["enabled": true, "times": ["08:00"], "at": 1_765_000_000_000, "device": "D"]) {
            do { try await tools.putSettings(s) } catch { check(false, "\(mode): tools put \(error)") }
        }
        let back = try? await tools.getSettings()
        check(back?.times == ["08:00"], "\(mode): tools settings round trip (\(String(describing: back?.times)))")

        let c = await relay.counters()
        if ws {
            check(c["http"] == 0 && (c["upgrades"] ?? 0) >= 2 && (c["frames"] ?? 0) >= 6,
                  "socket: everything over the two sockets, no HTTP request (\(c))")
            // A room the relay refuses: the socket is closed with 4404 → the request gets 404, as over REST.
            let bad = SealedRoom(databaseURL: relay.url, section: SealedRoom.pairs, id: "NOT-A-ROUTING-ID", sealer: nil, sockets: poolA)
            // The relay closes right after accepting the upgrade, so the request's frame can fail to go out before the
            // close code arrives: the client must still answer with the relay's status (no retry here, on purpose).
            let r = try? await bad.send("GET", "presence/lulu")
            check(r?.status == 404, "socket: a refused socket (4404) answers 404 (\(String(describing: r?.status)))")
        } else {
            check((c["http"] ?? 0) >= 4 && c["upgrades"] == 0, "fallback: REST + SSE (\(c))")
            let server = "\(URL(string: relay.url)!.scheme!)://\(URL(string: relay.url)!.host!):\(URL(string: relay.url)!.port!)"
            check(poolA.isFallback(server: server) && poolB.isFallback(server: server), "fallback: remembered for the run")
        }
        await poolA.reset()
        await poolB.reset()
    }

    // v0.27.1: the socket goes down and comes back → the pair channel writes its presence at once (not at the next
    // keep-alive), exactly once; in steady state nothing extra.
    if let relay = NodeRelay(ws: true) {
        defer { relay.stop() }
        let code = "R1-RECNNE-CTQRST-UVWXYZ-234568"
        let keys = PairKeys(code: code)!
        let pool = RoomSocketPool(session: URLSession(configuration: .ephemeral))
        let other = RoomSocketPool(session: URLSession(configuration: .ephemeral))
        let client = FirebaseClient(databaseURL: relay.url, pairCode: keys.routingId, session: .shared, sealer: Sealer(keys: keys), sockets: pool)
        let wiper = FirebaseClient(databaseURL: relay.url, pairCode: keys.routingId, session: .shared, sealer: Sealer(keys: keys), sockets: other)
        let store = ConfigStore(profile: "test-reconnect-\(UUID().uuidString)")
        let ch = await MainActor.run { () -> PairChannel in
            let c = PairChannel(config: AppConfig(role: .lulu, pairCode: code, databaseURL: relay.url, server: .hosted), store: store, client: client)
            c.heartbeatInterval = 600   // no keep-alive during the test: every write here is the start or the announce
            c.setIdentity(character: .lulu, mode: .couple, device: "mac-reconnect")
            c.start()
            return c
        }
        func writes() async -> (Int, Int) { await MainActor.run { (ch.presenceWrites, ch.reconnectAnnounces) } }
        var deadline = Date().addingTimeInterval(8)
        while await writes().0 < 1, Date() < deadline { try? await Task.sleep(nanoseconds: 100_000_000) }
        try? await Task.sleep(nanoseconds: 1_500_000_000)
        let start = await writes()
        check(start == (1, 0), "reconnect: one presence write at start, no announce while the socket stays up (\(start))")
        // Deleting the room over another socket closes every socket of the room (relay/core/socket.js); the channel's
        // streams reconnect, the socket opens again → presence at once (it also recreates the node the delete removed).
        try? await wiper.deletePair()
        deadline = Date().addingTimeInterval(15)
        while await writes().0 < 2, Date() < deadline { try? await Task.sleep(nanoseconds: 100_000_000) }
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        let after = await writes()
        check(after == (2, 1), "reconnect: exactly one presence write right after the socket came back (\(after))")
        let seen = try? await wiper.presence(.lulu)
        check((seen?.lastSeen ?? 0) > 0, "reconnect: my presence is on the relay again (\(String(describing: seen?.lastSeen)))")
        await MainActor.run { ch.stop() }
        await pool.reset()
        await other.reset()
        store.wipe()
    }

    // Groups: a hosted GroupClient on the shared session gets the shared pool → claims over the socket.
    if let relay = NodeRelay(ws: true) {
        defer { relay.stop() }
        let keys = GroupKeys(code: "G1-SAMPLE-TQRSTU-VWXYZ2-345678")!
        let one = GroupClient(databaseURL: relay.url, keys: keys, server: .hosted)
        let two = GroupClient(databaseURL: relay.url, keys: keys, server: .hosted)
        let profile = GroupProfile(nick: "小王", character: .lulu, color: 3, outfit: "classic")
        let m1 = try? await one.claimSlot(profile: profile, k: "a2b3c4d5e6f7g2h3", joinedAt: 1_765_000_000_000, app: "0.27.0")
        let m2 = try? await two.claimSlot(profile: profile, k: "q7x2kd5atm4ne3wb", joinedAt: 1_765_000_000_001, app: "0.27.0")
        check(m1?.slot == "m1" && m2?.slot == "m2", "group over the socket: two claims → m1, m2 (\(m1?.slot ?? "nil"), \(m2?.slot ?? "nil"))")
        let members = try? await two.members()
        check(members?.keys.sorted() == ["m1", "m2"], "group over the socket: members read back")
        let c = await relay.counters()
        check(c["http"] == 0 && c["upgrades"] == 1, "group: one shared socket, no HTTP (\(c))")
        await RoomSocketPool.shared.reset()
    }
}
