import Foundation
import LuluCore
import LuluSync

// Hosted relay regression guard: a self-hosted (own Firebase) pair must look exactly the same on the wire as before the
// relay existed. `selfHostedWireTranscript` drives every write path of FirebaseClient / ToolsSync against the stub and
// prints method, URL and body of each request (message bodies byte for byte; JSON objects re-serialized with sorted
// keys because JSONSerialization's key order is not stable between runs; "now" timestamps masked).
// The golden file SelfHostedWire.golden was produced by this same function on the commit before the hosted relay
// (2dd6d0e + this file), and is compared here.

private func wireMask(_ v: Any) -> Any {
    if let d = v as? [String: Any] {
        return d.reduce(into: [String: Any]()) { out, kv in
            if ["lastSeen", "at"].contains(kv.key), let n = kv.value as? NSNumber, n.int64Value > 1_000_000_000_000 { out[kv.key] = "<now>" }
            else { out[kv.key] = wireMask(kv.value) }
        }
    }
    if let a = v as? [Any] { return a.map(wireMask) }
    return v
}

private func wireLine(_ r: (method: String, url: URL, body: Data?, accept: String?)) -> String {
    var line = "\(r.method) \(r.url.absoluteString)"
    if let a = r.accept { line += " [\(a)]" }
    guard let body = r.body, !body.isEmpty else { return line }
    if r.url.path.contains("/messages/") { return line + "\n  " + String(decoding: body, as: UTF8.self) }   // byte for byte
    guard let obj = try? JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed]),
          let norm = try? JSONSerialization.data(withJSONObject: wireMask(obj), options: [.sortedKeys, .fragmentsAllowed]) else {
        return line + "\n  " + String(decoding: body, as: UTF8.self)
    }
    return line + "\n  " + String(decoding: norm, as: UTF8.self)
}

func selfHostedWireTranscript() async -> String {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: config)
    let client = FirebaseClient(databaseURL: "https://stub.firebaseio.com/", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", session: session)
    StubProtocol.replies = [
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages/*": .init(status: 200, body: "{}"),
        "POST /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages.json": .init(status: 200, body: #"{"name":"-P"}"#),
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/read/lulu.json": .init(status: 200, body: "null"),
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/read/lulu.json": .init(status: 200, body: "{}"),
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/devices/lulu/*": .init(status: 200, body: "{}"),
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/tools/lulu/eyedrops/settings.json": .init(status: 200, body: "{}"),
        "PUT /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/tools/lulu/eyedrops/days/2026-12-08/*": .init(status: 200, body: "{}"),
        "GET /pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
    ]
    StubProtocol.requests = []
    func keyed(_ m: Message, _ id: String) -> Message { var x = m; x.id = id; return x }
    var reply = Message(from: .lulu, kind: .text, text: "回你", ts: 1_765_000_000_900, replyTo: "-Q", replyPreview: "在吗")
    reply.id = "-OdQ7AbCdEfGhIjKlMz9"
    let messages: [Message] = [
        keyed(.text("今晚吃火锅吗？🍲", from: .lulu, ts: 1_765_000_000_000), "-OdQ7AbCdEfGhIjKlMz1"),
        keyed(Message(from: .lulu, kind: .text, text: "带角色", ts: 1_765_000_000_050, outfit: "classic", trip: Message.tripDeliver, character: .lulu), "-OdQ7AbCdEfGhIjKlMz2"),
        keyed(.sticker("hug", from: .lulu, ts: 1_765_000_000_100), "-OdQ7AbCdEfGhIjKlMz3"),
        keyed(.poke(from: .lulu, ts: 1_765_000_000_200), "-OdQ7AbCdEfGhIjKlMz4"),
        keyed(Message(from: .lulu, kind: .visit, ts: 1_765_000_000_300), "-OdQ7AbCdEfGhIjKlMz5"),
        keyed(Message(from: .lulu, kind: .remind, ts: 1_765_000_000_400, remind: .water), "-OdQ7AbCdEfGhIjKlMz6"),
        keyed(RemindReply(kind: .stand, answer: .later).message(from: .lulu, ackOf: "-R", ts: 1_765_000_000_500), "-OdQ7AbCdEfGhIjKlMz7"),
        keyed(Message(from: .lulu, kind: .unknown("voice"), ts: 1_765_000_000_600, extra: ["future": .string("x")]), "-OdQ7AbCdEfGhIjKlMz8"),
        reply,
    ]
    for m in messages { try? await client.put(m) }
    _ = try? await client.post(.text("老路径", from: .lulu, ts: 1_765_000_001_000))
    let place = WeatherPlace(name: "上海", admin: nil, country: "中国", latitude: 31.2304, longitude: 121.4737, timezone: "Asia/Shanghai")
    try? await client.heartbeat(.lulu)
    try? await client.heartbeat(.lulu, dnd: DNDStatus(mood: "busy", untilMs: 0), focus: FocusStatus(json: ["phase": "focus", "until": 1_765_000_100_000]),
                                identity: PresenceIdentity(character: .lulu, mode: .couple, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF"),
                                app: "0.22.1", place: place, look: PresenceLook(outfit: "classic", pose: .idle))
    try? await client.markOffline(.lulu, identity: PresenceIdentity(character: .lulu, mode: .couple, device: "D"), app: "0.22.1", place: place,
                                  look: PresenceLook(outfit: "classic"))
    _ = try? await client.advanceReadCursor(.lulu, ts: 1_765_000_000_700, device: "D")
    try? await client.putDeviceActivity(.lulu, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF",
                                        record: DeviceActivityRecord(activeAt: 1_765_000_000_800, at: 1_765_000_000_810))
    let tools = ToolsSync(client: client, seat: .lulu, session: session)
    if let settings = EyeDropsSettings(json: ["times": ["08:00", "20:00"], "at": 1_765_000_000_000]) { try? await tools.putSettings(settings) }
    try? await tools.putDone(day: "2026-12-08", slot: "0800", device: "D", done: 1_765_000_000_000)
    var stream: [String] = []
    do { for try await ev in client.messageStream(since: 1_765_000_000_000) { stream.append("\(ev.event) \(ev.data)") } } catch {}
    return (StubProtocol.requests.map(wireLine) + ["stream events: " + stream.joined(separator: " | ")]).joined(separator: "\n") + "\n"
}

private let goldenURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("SelfHostedWire.golden")

func runSelfHostedWireRegression() async {
    let transcript = await selfHostedWireTranscript()
    if ProcessInfo.processInfo.environment["LULU_WRITE_WIRE_GOLDEN"] == "1" {
        try? transcript.write(to: goldenURL, atomically: true, encoding: .utf8)
        print("wrote \(goldenURL.path)")
    }
    guard let golden = try? String(contentsOf: goldenURL, encoding: .utf8) else {
        check(false, "self-hosted wire: no golden file at \(goldenURL.path)")
        return
    }
    let a = transcript.split(separator: "\n", omittingEmptySubsequences: false), b = golden.split(separator: "\n", omittingEmptySubsequences: false)
    let firstDiff = zip(a, b).enumerated().first { $0.element.0 != $0.element.1 }
    check(transcript == golden, "self-hosted wire output unchanged (\(a.count) vs \(b.count) lines; first diff: \(firstDiff.map { "line \($0.offset + 1): \($0.element.0) ≠ \($0.element.1)" } ?? "none"))")
    check(a.count > 20, "self-hosted wire transcript covers every write path (\(a.count) lines)")
}
