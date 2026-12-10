import Foundation
import LuluCore
import LuluSync

// Hosted-pair regression guard (groups P1: the SealedRoom transport was factored out of FirebaseClient). Every write
// path of a hosted pair (FirebaseClient + ToolsSync with a sealer) against the stub: method, URL, the plaintext outer
// fields and the OPENED inner JSON of every envelope (nonces are random, so the ciphertext itself cannot be golden;
// what is sealed and where is). HostedWire.golden was written by this function on the commit before the refactor.

private func mask(_ v: Any) -> Any {
    if let d = v as? [String: Any] {
        return d.reduce(into: [String: Any]()) { out, kv in
            if ["lastSeen", "at"].contains(kv.key), let n = kv.value as? NSNumber, n.int64Value > 1_000_000_000_000 { out[kv.key] = "<now>" }
            else { out[kv.key] = mask(kv.value) }
        }
    }
    if let a = v as? [Any] { return a.map(mask) }
    return v
}

private func sorted(_ v: Any) -> String {
    (try? JSONSerialization.data(withJSONObject: mask(v), options: [.sortedKeys, .fragmentsAllowed])).map { String(decoding: $0, as: UTF8.self) } ?? "?"
}

/// Replaces every `{…, n, c}` envelope (at any depth) by `{outer…, "inner": <opened>}`; `path` is relative to the room.
private func opened(_ v: Any, path: String, sealer: Sealer) -> Any {
    guard let d = v as? [String: Any] else { return v }
    if d["n"] is String, d["c"] is String {
        var out = d
        out["n"] = nil
        out["c"] = nil
        out["inner"] = (try? sealer.open(path: path, envelope: d)) ?? "<does not open>"
        return out
    }
    return d.reduce(into: [String: Any]()) { $0[$1.key] = opened($1.value, path: path + "/" + $1.key, sealer: sealer) }
}

func hostedWireTranscript() async -> String {
    let keys = PairKeys(code: "R1-TESTVE-CTQRST-UVWXYZ-234567")!
    let sealer = Sealer(keys: keys)
    let rid = keys.routingId
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: config)
    let client = FirebaseClient(databaseURL: "http://127.0.0.1:8787/", pairCode: rid, session: session, sealer: sealer)
    let base = "/pairs/\(rid)"
    StubProtocol.replies = [
        "PUT \(base)/messages/*": .init(status: 200, body: "{}"),
        "PUT \(base)/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET \(base)/read/lulu.json": .init(status: 200, body: "null"),
        "PUT \(base)/read/lulu.json": .init(status: 200, body: "{}"),
        "PUT \(base)/devices/lulu/*": .init(status: 200, body: "{}"),
        "PUT \(base)/tools/lulu/eyedrops/settings.json": .init(status: 200, body: "{}"),
        "PUT \(base)/tools/lulu/eyedrops/days/2026-12-08/*": .init(status: 200, body: "{}"),
        "DELETE \(base).json": .init(status: 200, body: "null"),
        "GET \(base)/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
        "GET \(base)/presence.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
    ]
    StubProtocol.requests = []
    func keyed(_ m: Message, _ id: String) -> Message { var x = m; x.id = id; return x }
    let messages: [Message] = [
        keyed(.text("今晚吃火锅吗？🍲", from: .lulu, ts: 1_765_000_000_000), "-OdQ7AbCdEfGhIjKlMz1"),
        keyed(.sticker("hug", from: .lulu, ts: 1_765_000_000_100), "-OdQ7AbCdEfGhIjKlMz3"),
        keyed(.poke(from: .lulu, ts: 1_765_000_000_200), "-OdQ7AbCdEfGhIjKlMz4"),
        keyed(Message(from: .lulu, kind: .remind, ts: 1_765_000_000_400, remind: .water), "-OdQ7AbCdEfGhIjKlMz6"),
        keyed(RemindReply(kind: .stand, answer: .later).message(from: .lulu, ackOf: "-R", ts: 1_765_000_000_500), "-OdQ7AbCdEfGhIjKlMz7"),
    ]
    for m in messages { try? await client.put(m) }
    try? await client.heartbeat(.lulu, dnd: DNDStatus(mood: "busy", untilMs: 0), focus: FocusStatus(json: ["phase": "focus", "until": 1_765_000_100_000]),
                                identity: PresenceIdentity(character: .lulu, mode: .couple, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF"),
                                app: "0.23.0", look: PresenceLook(outfit: "classic", pose: .idle))
    try? await client.markOffline(.lulu, identity: PresenceIdentity(character: .lulu, mode: .couple, device: "D"), app: "0.23.0",
                                  look: PresenceLook(outfit: "classic"))
    _ = try? await client.advanceReadCursor(.lulu, ts: 1_765_000_000_700, device: "D")
    try? await client.putDeviceActivity(.lulu, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF",
                                        record: DeviceActivityRecord(activeAt: 1_765_000_000_800, at: 1_765_000_000_810))
    let tools = ToolsSync(client: client, seat: .lulu, session: session)
    if let settings = EyeDropsSettings(json: ["times": ["08:00", "20:00"], "at": 1_765_000_000_000]) { try? await tools.putSettings(settings) }
    try? await tools.putDone(day: "2026-12-08", slot: "0800", device: "D", done: 1_765_000_000_000)
    var stream: [String] = []
    do { for try await ev in client.messageStream(since: 1_765_000_000_000) { stream.append("\(ev.event) \(ev.data)") } } catch {}
    do { for try await ev in client.presenceStream() { stream.append("presence \(ev.event) \(ev.data)") } } catch {}
    try? await client.deletePair()
    let lines = StubProtocol.requests.map { r -> String in
        var line = "\(r.method) \(r.url.absoluteString.replacingOccurrences(of: rid, with: "<rid>"))"
        if let a = r.accept { line += " [\(a)]" }
        guard let body = r.body, !body.isEmpty, let obj = try? JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed]) else { return line }
        var rel = r.url.path.replacingOccurrences(of: "\(base)/", with: "")
        if rel.hasSuffix(".json") { rel.removeLast(5) }
        return line + "\n  " + sorted(opened(obj, path: rel, sealer: sealer))
    }
    return (lines + ["stream events: " + stream.joined(separator: " | ")]).joined(separator: "\n") + "\n"
}

private let hostedGoldenURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("HostedWire.golden")

func runHostedWireRegression() async {
    let transcript = await hostedWireTranscript()
    if ProcessInfo.processInfo.environment["LULU_WRITE_HOSTED_GOLDEN"] == "1" {
        try? transcript.write(to: hostedGoldenURL, atomically: true, encoding: .utf8)
        print("wrote \(hostedGoldenURL.path)")
    }
    guard let golden = try? String(contentsOf: hostedGoldenURL, encoding: .utf8) else {
        check(false, "hosted wire: no golden file at \(hostedGoldenURL.path)")
        return
    }
    let a = transcript.split(separator: "\n", omittingEmptySubsequences: false), b = golden.split(separator: "\n", omittingEmptySubsequences: false)
    let firstDiff = zip(a, b).enumerated().first { $0.element.0 != $0.element.1 }
    check(transcript == golden, "hosted wire output unchanged (\(a.count) vs \(b.count) lines; first diff: \(firstDiff.map { "line \($0.offset + 1): \($0.element.0) ≠ \($0.element.1)" } ?? "none"))")
    check(!transcript.contains("<does not open>") && transcript.contains("今晚吃火锅吗"), "hosted wire: every envelope opens")
    check(a.count > 15, "hosted wire transcript covers the write paths (\(a.count) lines)")
}
