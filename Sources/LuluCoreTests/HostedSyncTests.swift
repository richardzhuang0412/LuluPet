import Foundation
import LuluCore
import LuluSync

// 噜噜中转 in LuluSync: FirebaseClient / ToolsSync / PairChannel in hosted mode against the stub (every write sealed,
// every read opened, junk dropped and counted, presence from the stream).

private func body(_ r: (method: String, url: URL, body: Data?, accept: String?)?) -> [String: Any]? {
    r?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
}

private func json(_ v: Any) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: v), as: UTF8.self) }

func runHostedSyncTests() async {
    let code = "R1-TESTVE-CTQRST-UVWXYZ-234567"
    let keys = PairKeys(code: code)!
    let rid = keys.routingId
    let sealer = Sealer(keys: keys)
    let cfg = URLSessionConfiguration.ephemeral
    cfg.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: cfg)
    let hostedConfig = AppConfig(role: .lulu, pairCode: code, databaseURL: "", server: .hosted)

    // MARK: forConfig
    let suite = "lulupet.test-hosted-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.set("http://127.0.0.1:8787", forKey: HostedRelay.defaultsKey)
    let client = FirebaseClient.forConfig(hostedConfig, defaults: defaults, session: session)
    check(client.isHosted && client.pairCode == rid && client.databaseURL == "http://127.0.0.1:8787", "hosted client: relay URL + routing id")
    check(!client.pairCode.contains("TESTVE") && !client.databaseURL.contains("TESTVE"), "hosted client: the code never goes on the wire")
    let own = FirebaseClient.forConfig(AppConfig(role: .lulu, pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", databaseURL: "https://x.firebaseio.com"),
                                       defaults: defaults, session: session)
    check(!own.isHosted && own.pairCode == "ABCDEFGHJKLMNPQRSTUVWXYZ" && own.databaseURL == "https://x.firebaseio.com",
          "self-hosted client: unchanged (own URL, code as path, no sealer)")
    defaults.removePersistentDomain(forName: suite)
    check((try? FirebaseClient.pairURL(databaseURL: "http://127.0.0.1:8787/", pairCode: rid).absoluteString) == "http://127.0.0.1:8787/pairs/\(rid).json",
          "hosted: pair URL")

    let base = "/pairs/\(rid)"
    // MARK: put / post sealed
    StubProtocol.replies = ["PUT \(base)/messages/*": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    var m = Message.text("今晚吃火锅吗？", from: .lulu, ts: 1_765_000_000_000)
    m.id = PushKey.generate(at: m.ts)
    try? await client.put(m)
    let put = StubProtocol.requests.last
    let env = body(put) ?? [:]
    check(put?.url.path == "\(base)/messages/\(m.id).json" && Set(env.keys) == ["from", "ts", "kind", "v", "p", "n", "c"]
          && env["kind"] as? String == "sealed" && env["p"] as? String == "m", "hosted put: sealed envelope at messages/<key>")
    check(sealer.openMessage(key: m.id, value: env).flatMap { Message.decode(firebaseKey: m.id, value: $0) } == m, "hosted put: opens to the message")
    let posted = try? await client.post(.poke(from: .lulu, ts: 1_765_000_000_001))
    check(StubProtocol.requests.last?.method == "PUT" && posted.map(PushKey.isValid) == true
          && StubProtocol.requests.last?.url.path == "\(base)/messages/\(posted ?? "").json", "hosted post: becomes a PUT under a client key")

    // MARK: allMessages: opened; plaintext / tampered / another pair's dropped and counted
    func sealedChild(_ m: Message) -> [String: Any] { (try? JSONSerialization.jsonObject(with: sealer.sealMessage(m))) as? [String: Any] ?? [:] }
    var a = Message.sticker("hug", from: .lumei, ts: 1_765_000_000_010); a.id = "-A0000000000000000001"
    var b = Message.text("在吗", from: .lumei, ts: 1_765_000_000_020); b.id = "-A0000000000000000002"
    let other = Sealer(keys: PairKeys(secret: "ZZZZZZZZZZZZZZZZZZZZZZZZ"))
    let foreign = (try? JSONSerialization.jsonObject(with: other.sealMessage(b))) as? [String: Any] ?? [:]
    var moved = sealedChild(a)
    let snapshot: [String: Any] = [
        a.id: sealedChild(a), b.id: sealedChild(b),
        "-PLAIN": ["from": "lumei", "kind": "text", "text": "明文", "ts": 1_765_000_000_030],
        "-FOREIGN": foreign,
        "-MOVED": moved,
        "-JUNK": "junk",
    ]
    moved["ts"] = 1
    StubProtocol.replies = ["GET \(base)/messages.json": .init(status: 200, body: json(snapshot))]
    let before = client.droppedEnvelopes.total
    let all = (try? await client.allMessages()) ?? []
    check(all.map(\.id) == [a.id, b.id] && all[1].text == "在吗", "hosted backfill: only envelopes that open → \(all.map(\.id))")
    check(client.droppedEnvelopes.total - before == 4, "hosted backfill: 4 dropped and counted (\(client.droppedEnvelopes.total - before))")

    // MARK: message stream: snapshot + live child opened; a bad child becomes a keep-alive
    var c = Message(from: .lumei, kind: .remind, ts: 1_765_000_000_040, remind: .water); c.id = "-A0000000000000000003"
    let sse = "event: put\ndata: \(json(["path": "/", "data": [a.id: sealedChild(a), "-PLAIN": snapshot["-PLAIN"]!]]))\n\n"
        + "event: put\ndata: \(json(["path": "/\(c.id)", "data": sealedChild(c)]))\n\n"
        + "event: put\ndata: \(json(["path": "/-BAD", "data": foreign]))\n\n"
    StubProtocol.replies = ["GET \(base)/messages.json sse": .init(status: 200, body: sse, contentType: "text/event-stream")]
    let (events, err) = await collect(client.messageStream(since: 0))
    check(err == nil && events.map(\.event) == ["put", "put", "keep-alive"], "hosted stream: events \(events.map(\.event))")
    check(events.flatMap(FirebaseDecode.messages(from:)).map(\.id) == [a.id, c.id], "hosted stream: opened messages only")
    check(events.first.map(FirebaseDecode.isBacklog) == true && events.dropFirst().first.map(FirebaseDecode.isBacklog) == false,
          "hosted stream: backlog / live distinction kept")
    check(events.allSatisfy { !$0.data.contains("明文") }, "hosted stream: plaintext child never reaches the app")

    // MARK: presence: heartbeat sealed, GET opened, sign-off sealed
    StubProtocol.replies = ["PUT \(base)/presence/lulu.json": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    let place = WeatherPlace(name: "上海", admin: nil, country: "中国", latitude: 31.2304, longitude: 121.4737, timezone: "Asia/Shanghai")
    try? await client.heartbeat(.lulu, dnd: DNDStatus(mood: "busy", untilMs: 0), identity: PresenceIdentity(character: .lulu, mode: .couple, device: "DEV-1"),
                                app: "0.23.0", place: place)
    let hb = body(StubProtocol.requests.last) ?? [:]
    check(Set(hb.keys) == ["lastSeen", "device", "q", "n", "c"] && hb["device"] as? String == "DEV-1" && hb["q"] as? Int == 0,
          "hosted heartbeat: lastSeen / device / q plain, the rest sealed")
    try? await client.markOffline(.lulu, identity: PresenceIdentity(character: .lulu, mode: .couple, device: "DEV-1"), place: place)
    let off = body(StubProtocol.requests.last) ?? [:]
    check(off["lastSeen"] as? Int == 0 && off["c"] != nil && !json(off).contains("上海"), "hosted sign-off: lastSeen 0, city sealed")
    StubProtocol.replies = ["GET \(base)/presence/lulu.json": .init(status: 200, body: json(hb)),
                            "GET \(base)/presence/lumei.json": .init(status: 200, body: json(["lastSeen": 5, "n": hb["n"]!, "c": hb["c"]!]))]
    let mine = try? await client.presence(.lulu)
    check(mine?.app == "0.23.0" && mine?.place?.name == "上海" && mine?.device == "DEV-1" && mine?.dnd?.mood == "busy",
          "hosted presence GET: opened")
    let moved2 = try? await client.presence(.lumei)
    check(moved2?.lastSeen == 5 && moved2?.app == nil && moved2?.place == nil, "hosted presence: another seat's envelope → lastSeen only")

    // MARK: delete our data, push check
    StubProtocol.replies = ["DELETE \(base).json": .init(status: 200, body: "null"),
                            "GET \(base)/push/lulu.json": .init(status: 200, body: #"{"sub1":true}"#)]
    StubProtocol.requests = []
    do { try await client.deletePair(); check(StubProtocol.requests.last?.method == "DELETE" && StubProtocol.requests.last?.url.path == "\(base).json", "hosted delete: DELETE /pairs/<id>.json") }
    catch { check(false, "hosted delete \(error)") }
    let hasPush = try? await client.hasPushSubscriptions(.lulu)
    check(hasPush == true && StubProtocol.requests.last?.url.query == "shallow=true", "hosted push check")

    // MARK: 设置 → 存储: a hosted pair is measured against the relay's limits, not Firebase's 1 GB
    StubProtocol.replies = ["GET \(base)/messages.json": .init(status: 200, body: #"{"-a":true,"-b":true}"#)]
    let stats = try? await client.fetchStorageStats()
    check(stats?.hosted == true && stats?.messageCount == 2 && stats?.quotaBytes == 10 * 1024 * 1024
          && StubProtocol.requests.last?.url.query == "shallow=true", "hosted storage stats: relay limits")
    let full = FirebaseClient.CloudStorageStats.hosted(messageCount: 10_000)
    check(abs(full.usedFraction - 0.5) < 0.001, "hosted storage: 10,000 of 20,000 messages = 50% (\(full.usedFraction))")
    let fb = FirebaseClient.CloudStorageStats(messageCount: 10_000)
    check(!fb.hosted && fb.quotaBytes == 1_073_741_824 && fb.usedFraction < 0.01, "self-hosted storage: still 1 GB")

    // MARK: ToolsSync: leaves sealed, bound to their path
    let tools = ToolsSync(client: client, seat: .lulu, session: session)
    StubProtocol.replies = ["PUT \(base)/tools/lulu/eyedrops/settings.json": .init(status: 200, body: "{}"),
                            "PUT \(base)/tools/lulu/eyedrops/days/2026-12-08/*": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    if let s = EyeDropsSettings(json: ["times": ["08:00", "20:00"], "at": 1_765_000_000_000]) { try? await tools.putSettings(s) }
    let settingsEnv = body(StubProtocol.requests.last) ?? [:]
    check(Set(settingsEnv.keys) == ["n", "c"], "hosted tools: settings PUT is {n, c}")
    try? await tools.putDone(day: "2026-12-08", slot: "0800", device: "D", done: 1_765_000_000_000)
    let leafEnv = body(StubProtocol.requests.last) ?? [:]
    check(Set(leafEnv.keys) == ["n", "c"], "hosted tools: check-in PUT is {n, c}")
    StubProtocol.replies = ["GET \(base)/tools/lulu/eyedrops/settings.json": .init(status: 200, body: json(settingsEnv)),
                            "GET \(base)/tools/lulu/eyedrops/days/2026-12-08.json": .init(status: 200, body: json(["0800": leafEnv, "2000": leafEnv])),
                            "GET \(base)/tools/lulu/eyedrops/days/2026-12-09.json": .init(status: 200, body: json(["0800": leafEnv]))]
    let gotSettings = try? await tools.getSettings()
    check(gotSettings?.times.count == 2, "hosted tools: settings opened")
    let day = (try? await tools.getDay("2026-12-08")) ?? [:]
    check(day.keys.sorted() == ["0800"], "hosted tools: a leaf moved to another slot does not open → \(day.keys.sorted())")
    let day9 = (try? await tools.getDay("2026-12-09")) ?? ["x": EyeDropsMark(done: 1, device: "x")]
    check(day9.isEmpty, "hosted tools: a leaf moved to another day does not open")

    // MARK: PairChannel in hosted mode: presence from the stream, sealed sends, opened delivery
    let other2 = nowMs()
    let partnerPayload = PresenceInfo.payload(lastSeen: other2, dnd: nil, character: .lumei, mode: .couple, device: "P-1", app: "0.30.0")
    let partnerEnv = (try? JSONSerialization.jsonObject(with: sealer.sealPresence(seat: .lumei, payload: partnerPayload, nowMs: other2))) as? [String: Any] ?? [:]
    var d0 = Message.text("从中转来", from: .lumei, ts: other2 - 10); d0.id = PushKey.generate(at: d0.ts)
    let d = d0
    let presenceSSE = "event: put\ndata: \(json(["path": "/", "data": ["lumei": partnerEnv]]))\n\nevent: keep-alive\ndata: null\n\n"
    let msgSSE = "event: put\ndata: \(json(["path": "/", "data": [d.id: sealedChild(d), "-PLAIN": snapshot["-PLAIN"]!]]))\n\n"
    StubProtocol.replies = [
        "PUT \(base)/presence/lulu.json": .init(status: 200, body: "{}"),
        "PUT \(base)/messages/*": .init(status: 200, body: "{}"),
        "GET \(base)/presence.json sse": .init(status: 200, body: presenceSSE, contentType: "text/event-stream"),
        "GET \(base)/messages.json sse": .init(status: 200, body: msgSSE, contentType: "text/event-stream"),
        "GET \(base)/messages.json": .init(status: 200, body: json([d.id: sealedChild(d)])),
        "GET \(base)/read/lulu.json": .init(status: 200, body: "null"),
        "PUT \(base)/read/lulu.json": .init(status: 200, body: "{}"),
        "GET \(base)/push/lulu.json": .init(status: 200, body: "null"),
    ]
    StubProtocol.requests = []
    let store = ConfigStore(profile: "test-hosted-\(UUID().uuidString)")
    let ch = await MainActor.run { PairChannel(config: hostedConfig, store: store, client: client) }
    nonisolated(unsafe) var got: [Message] = []
    await MainActor.run {
        ch.onMessage = { m, _ in got.append(m) }
        ch.idleSeconds = { 0 }
        ch.setIdentity(character: .lulu, mode: .couple, device: "ME-1")
        ch.start()
        ch.send(.text("回一句", from: .lulu, ts: nowMs()))
    }
    try? await Task.sleep(nanoseconds: 700_000_000)
    await MainActor.run {
        check(ch.isHosted && ch.partnerPresence?.app == "0.30.0" && ch.partnerOnline == true, "hosted channel: partner presence from the stream (opened)")
        check(got.map(\.id) == [d.id] && got.first?.text == "从中转来", "hosted channel: sealed message delivered, plaintext dropped")
        check(ch.droppedEnvelopes >= 1, "hosted channel: drops counted (\(ch.droppedEnvelopes))")
        ch.stop()
    }
    let reqs = StubProtocol.requests
    check(reqs.contains { $0.method == "GET" && $0.url.path == "\(base)/presence.json" && $0.accept == "text/event-stream" }, "hosted channel: presence stream opened")
    let sent = reqs.filter { $0.method == "PUT" && $0.url.path.hasPrefix("\(base)/messages/") }
    check(!sent.isEmpty && sent.allSatisfy { body($0)?["kind"] as? String == "sealed" && body($0)?["text"] == nil }, "hosted channel: sends are sealed")
    let beats = reqs.filter { $0.method == "PUT" && $0.url.path == "\(base)/presence/lulu.json" }
    check(!beats.isEmpty && beats.allSatisfy { Set(body($0)?.keys.map { $0 } ?? []).isSubset(of: ["lastSeen", "device", "q", "n", "c"]) },
          "hosted channel: heartbeats are sealed")
    check(!reqs.contains { $0.method == "PUT" && $0.url.path.contains("/devices/") }, "hosted channel: no device activity without a push subscription")
    check(!reqs.contains { String(decoding: $0.body ?? Data(), as: UTF8.self).contains("回一句") }, "hosted channel: no plaintext in any request body")
    store.wipe()
}
