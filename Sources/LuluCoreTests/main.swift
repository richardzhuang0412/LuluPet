import CryptoKit
// Minimal test runner (no XCTest / swift-testing without Xcode).
// Run: swift run LuluCoreTests
import Foundation
import LuluCore
import LuluSync

var failures = 0
var passes = 0
func check(_ cond: @autoclosure () throws -> Bool, _ name: String, file: String = #fileID, line: Int = #line) {
    do {
        if try cond() { passes += 1; return }
        print("FAIL \(name) (\(file):\(line))")
    } catch {
        print("FAIL \(name) threw \(error) (\(file):\(line))")
    }
    failures += 1
}

// MARK: Role
check(Role.lulu.partner == .lumei && Role.lumei.partner == .lulu, "role partner")
check(Role.lulu.displayName == "噜噜" && Role.lumei.displayName == "噜妹", "role display name")

// MARK: Message
let m = Message.text("想你", from: .lulu, ts: 1)
check(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(m)) == m, "message roundtrip")
check(Message.text(String(repeating: "a", count: 600), from: .lulu, ts: 1).text!.count == 500, "text truncated to 500")
check(Message.sticker("hug", from: .lumei, ts: 2).stickerId == "hug", "sticker message")
check(Message.poke(from: .lulu, ts: 3).kind == .poke, "poke message")
do {
    let payload = try JSONSerialization.jsonObject(with: Message.poke(from: .lulu, ts: 3).firebasePayload()) as! [String: Any]
    check(payload["id"] == nil && payload["from"] as? String == "lulu" && payload["ts"] as? Int == 3, "firebase payload omits id")
}

// MARK: PairCode
let code = PairCode.generate()
check(code.count == 24 && PairCode.isValid(code), "pair code generate/valid")
check(!PairCode.isValid("short"), "pair code too short")
check(!PairCode.isValid(String(repeating: "0", count: 24)), "pair code bad alphabet")
check(PairCode.normalize(" abcd efgh ") == "ABCDEFGH", "pair code normalize")

// MARK: Presence
check(Presence.isOnline(lastSeen: 1_000, now: 70_000), "presence online")
check(!Presence.isOnline(lastSeen: 1_000, now: 80_000), "presence offline after 75 s")
check(!Presence.isOnline(lastSeen: 0, now: 5_000), "presence lastSeen 0 = signed off")
check(!Presence.isOnline(lastSeen: nil, now: 5), "presence nil offline")

// MARK: SSE parser
var p = SSEParser()
check(p.feed(line: "event: put") == nil, "sse no emit on event line")
let e = p.feed(line: #"data: {"path":"/-Na","data":{"from":"lumei","kind":"text","text":"hi","ts":5}}"#)
check(e?.event == "put", "sse event name")
let single = e.map(FirebaseDecode.messages(from:)) ?? []
check(single.count == 1 && single[0].id == "-Na" && single[0].text == "hi", "decode single message")
check(p.feed(line: "") == nil && p.feed(line: ": comment") == nil, "sse ignores blank/comment")
let snap = SSEEvent(event: "put", data: #"{"path":"/","data":{"-B":{"from":"lulu","kind":"poke","ts":9},"-A":{"from":"lumei","kind":"sticker","stickerId":"hug","ts":3}}}"#)
check(FirebaseDecode.messages(from: snap).map(\.id) == ["-A", "-B"], "decode snapshot sorted by ts")
check(FirebaseDecode.messages(from: SSEEvent(event: "put", data: #"{"path":"/","data":null}"#)).isEmpty, "decode null")
check(FirebaseDecode.messages(from: SSEEvent(event: "keep-alive", data: "null")).isEmpty, "decode keep-alive")
let patch = SSEEvent(event: "patch", data: #"{"path":"/","data":{"-C":{"from":"lulu","kind":"text","text":"yo","ts":11}}}"#)
check(FirebaseDecode.messages(from: patch).first?.id == "-C", "decode patch")
check(FirebaseDecode.messages(from: SSEEvent(event: "put", data: #"{"path":"/-D/text","data":"x"}"#)).isEmpty, "ignore nested field put")
check(FirebaseDecode.isAuthRevoked(SSEEvent(event: "auth_revoked", data: "null")) && FirebaseDecode.isAuthRevoked(SSEEvent(event: "cancel", data: "null")), "cancel/auth_revoked")

// MARK: SpriteCatalog
let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("lulutest-\(UUID().uuidString)")
func makeClip(_ path: String, frames: Int) throws {
    let dir = tmp.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    for i in 0..<frames { try Data([0]).write(to: dir.appendingPathComponent(String(format: "%03d.png", i))) }
    let meta = #"{"frames":\#(frames),"delays":\#(Array(repeating: 0.1, count: frames)),"width":100,"height":200}"#
    try meta.data(using: .utf8)!.write(to: dir.appendingPathComponent("meta.json"))
}
do {
    try makeClip("lumei/lace/idle", frames: 3)
    try makeClip("lumei/lace/happy", frames: 2)
    try makeClip("lumei/bow/idle", frames: 1)
    let cat = SpriteCatalog(root: tmp)
    check(cat.outfits(for: .lumei) == ["bow", "lace"], "catalog outfits sorted")
    check(cat.outfits(for: .lulu).isEmpty, "catalog missing character")
    check(cat.outfits(for: .lumei).contains(cat.randomOutfit(for: .lumei) ?? "-"), "catalog random outfit")
    let idle = cat.clip(.lumei, outfit: "lace", action: .idle)
    check(idle?.frames.count == 3 && idle?.delays.count == 3 && idle?.size == CGSize(width: 100, height: 200), "catalog clip")
    check(cat.clip(.lumei, outfit: "lace", action: .react)?.frames.count == 3, "catalog react falls back to idle")
    check(cat.clip(.lumei, outfit: "lace", action: .happy)?.frames.count == 2, "catalog happy")
    check(cat.clip(.lulu, outfit: "classic", action: .idle) == nil, "catalog nil for missing")
    check(cat.exactClip(.lumei, outfit: "lace", action: .run) == nil && cat.exactClip(.lumei, outfit: "lace", action: .happy)?.frames.count == 2,
          "catalog exactClip: optional run/wave don't fall back")
    check(cat.preferredOutfit(for: .lumei) == "bow", "catalog preferred = first sorted without order.json")
    check(cat.preferredOutfit(for: .lulu) == nil, "catalog preferred nil for missing")
    // order.json sets preference order; unknown names are skipped, unlisted outfits follow sorted.
    try makeClip("lumei/zebra/idle", frames: 1)
    try #"["lace","ghost","bow","lace"]"#.data(using: .utf8)!.write(to: tmp.appendingPathComponent("lumei/order.json"))
    check(cat.outfits(for: .lumei) == ["lace", "bow", "zebra"], "catalog outfits follow order.json")
    check(cat.preferredOutfit(for: .lumei) == "lace", "catalog preferred from order.json")
    try Data("not json".utf8).write(to: tmp.appendingPathComponent("lumei/order.json"))
    check(cat.outfits(for: .lumei) == ["bow", "lace", "zebra"], "catalog bad order.json falls back to sorted")
} catch { check(false, "catalog setup \(error)") }

// MARK: StickerCatalog
do {
    let sdir = tmp.appendingPathComponent("Stickers")
    try FileManager.default.createDirectory(at: sdir, withIntermediateDirectories: true)
    try #"[{"id":"hug","label":"抱抱","file":"hug.gif"}]"#.data(using: .utf8)!.write(to: sdir.appendingPathComponent("stickers.json"))
    let sc = StickerCatalog(root: sdir)
    check(sc.stickers.map(\.label) == ["抱抱"], "stickers load")
    check(sc.url(for: "hug")?.lastPathComponent == "hug.gif" && sc.url(for: "nope") == nil, "sticker url")
} catch { check(false, "sticker setup \(error)") }

// MARK: Config
let store = ConfigStore(profile: "test-\(UUID().uuidString)")
check(store.load() == nil, "config empty")
let cfg = AppConfig(role: .lumei, pairCode: code, databaseURL: "https://x-default-rtdb.firebaseio.com/")
store.save(cfg)
check(store.load() == cfg, "config roundtrip")
check(cfg.isComplete && !AppConfig(role: .lulu, pairCode: "x", databaseURL: "").isComplete, "config complete")
check(cfg.normalizedDatabaseURL == "https://x-default-rtdb.firebaseio.com", "config url normalized")
check(AppConfig(role: .lulu, pairCode: code, databaseURL: "http://127.0.0.1:8765").isComplete
      && AppConfig(role: .lulu, pairCode: code, databaseURL: "http://localhost:8765").isComplete
      && !AppConfig(role: .lulu, pairCode: code, databaseURL: "http://x-default-rtdb.firebaseio.com").isComplete
      && !AppConfig(role: .lulu, pairCode: code, databaseURL: "http://localhost.evil.com").isComplete,
      "config allows plain http only for localhost")
store.lastReadTs = 42
check(store.lastReadTs == 42, "lastReadTs persists")
store.wipe()

// MARK: FirebaseClient URL building
do {
    let u1 = try FirebaseClient.url(databaseURL: " https://x.firebaseio.com// ", pairCode: "ABC", path: "presence/lulu")
    check(u1.absoluteString == "https://x.firebaseio.com/pairs/ABC/presence/lulu.json", "fb url trims slashes")
    let u2 = try FirebaseClient.messageStreamURL(databaseURL: "https://x.firebaseio.com", pairCode: "ABC", since: 41)
    check(u2.absoluteString == "https://x.firebaseio.com/pairs/ABC/messages.json?orderBy=%22ts%22&startAt=42", "fb stream url query")
    check(URLComponents(url: u2, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "orderBy" }?.value == "\"ts\"", "fb orderBy decodes to quoted key")
} catch { check(false, "fb url \(error)") }
check((try? FirebaseClient.url(databaseURL: "not a url", pairCode: "ABC", path: "messages")) == nil, "fb bad url rejected")

// MARK: FirebaseClient over stubbed URLSession
final class StubProtocol: URLProtocol {
    struct Reply { var status: Int; var body: String; var contentType = "application/json"; var headers: [String: String] = [:]
        /// A stream that stays open after its body (like a live SSE connection) instead of ending at once.
        var keepOpen = false }
    nonisolated(unsafe) static var replies: [String: Reply] = [:]      // key: "METHOD path"
    nonisolated(unsafe) static var requests: [(method: String, url: URL, body: Data?, accept: String?)] = []
    /// `If-Match` of each request in `requests` (groups P1: conditional slot claims), nil when absent.
    nonisolated(unsafe) static var ifMatch: [String?] = []
    static let lock = NSLock()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody
        if body == nil, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var d = Data(); var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; d.append(buf, count: n) }
            body = d
        }
        let method = request.httpMethod ?? "GET"
        let url = request.url!
        Self.lock.lock()
        Self.requests.append((method, url, body, request.value(forHTTPHeaderField: "Accept")))
        Self.ifMatch.append(request.value(forHTTPHeaderField: "If-Match"))
        let accept = request.value(forHTTPHeaderField: "Accept")
        // "<METHOD> <path> sse" answers only streaming requests; plain "<METHOD> <path>" answers both.
        let sseReply = accept == "text/event-stream" ? Self.replies["\(method) \(url.path) sse"] : nil
        // prelaunch-A: "PUT /pairs/PAIR/messages/*" answers any PUT to a child of messages (client-generated keys).
        let wildcard = Self.replies["\(method) \((url.path as NSString).deletingLastPathComponent)/*"]
        let reply = sseReply ?? Self.replies["\(method) \(url.path)"] ?? wildcard ?? Reply(status: 404, body: "null")
        Self.lock.unlock()
        let resp = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers.merging(["Content-Type": reply.contentType]) { a, _ in a })!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        if !reply.keepOpen { client?.urlProtocolDidFinishLoading(self) }
    }
    override func stopLoading() {}
}

let stubConfig = URLSessionConfiguration.ephemeral
stubConfig.protocolClasses = [StubProtocol.self]
let stubSession = URLSession(configuration: stubConfig)
let fb = FirebaseClient(databaseURL: "https://stub.firebaseio.com/", pairCode: "PAIR", session: stubSession)
let sseBody = "event: put\ndata: {\"path\":\"/\",\"data\":{\"-A\":{\"from\":\"lumei\",\"kind\":\"text\",\"text\":\"hi\",\"ts\":5},\"-M\":{\"from\":\"lulu\",\"kind\":\"poke\",\"ts\":6}}}\n\nevent: keep-alive\ndata: null\n\nevent: put\ndata: {\"path\":\"/-B\",\"data\":{\"from\":\"lumei\",\"kind\":\"poke\",\"ts\":7}}\n\n"

func collect(_ stream: AsyncThrowingStream<SSEEvent, Error>) async -> (events: [SSEEvent], error: Error?) {
    var events: [SSEEvent] = []
    do { for try await ev in stream { events.append(ev) } } catch { return (events, error) }
    return (events, nil)
}

StubProtocol.replies = ["GET /pairs/PAIR/messages.json": .init(status: 200, body: sseBody, contentType: "text/event-stream")]
do {
    let (events, error) = await collect(fb.messageStream(since: 4))
    check(error == nil, "stream ends cleanly: \(String(describing: error))")
    check(events.map(\.event) == ["put", "keep-alive", "put"], "stream yields events")
    check(events.flatMap(FirebaseDecode.messages(from:)).map(\.id) == ["-A", "-M", "-B"], "stream events decode")
    let req = StubProtocol.requests.last
    check(req?.accept == "text/event-stream" && req?.url.query == "orderBy=%22ts%22&startAt=5", "stream request headers/query")
}
StubProtocol.replies = ["GET /pairs/PAIR/messages.json": .init(status: 401, body: #"{"error":"Permission denied"}"#)]
do {
    let (events, error) = await collect(fb.messageStream(since: 0))
    check(events.isEmpty && (error as? FirebaseError) == .http(401), "stream 401 throws http(401)")
}
StubProtocol.replies = ["GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: cancel\ndata: null\n\n", contentType: "text/event-stream")]
do {
    let (_, error) = await collect(fb.messageStream(since: 0))
    check((error as? FirebaseError) == .cancelled, "stream cancel throws cancelled")
}
StubProtocol.replies = [
    "POST /pairs/PAIR/messages.json": .init(status: 200, body: #"{"name":"-X"}"#),
    "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: #"{"lastSeen":1}"#),
    "GET /pairs/PAIR/presence/lumei/lastSeen.json": .init(status: 200, body: "1234"),
    "GET /pairs/PAIR/presence/lulu/lastSeen.json": .init(status: 200, body: "null"),
]
do {
    StubProtocol.requests = []
    try await fb.post(.text("想你", from: .lulu, ts: 9))
    let post = StubProtocol.requests.last
    let postBody = post?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check(post?.method == "POST" && postBody?["text"] as? String == "想你" && postBody?["ts"] as? Int == 9, "post sends payload")
    try await fb.heartbeat(.lulu)
    let hb = StubProtocol.requests.last
    let hbBody = hb?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check(hb?.method == "PUT" && (hbBody?["lastSeen"] as? NSNumber).map { abs($0.int64Value - nowMs()) < 5_000 } == true, "heartbeat puts lastSeen")
    let seenLumei = try await fb.lastSeen(.lumei)
    check(seenLumei == 1234, "lastSeen number")
    let seenLulu = try await fb.lastSeen(.lulu)
    check(seenLulu == nil, "lastSeen null → nil")
} catch { check(false, "fb requests \(error)") }
StubProtocol.replies = [:]
do {
    try await fb.post(.poke(from: .lulu, ts: 1))
    check(false, "post 404 should throw")
} catch { check((error as? FirebaseError) == .http(404), "post 404 throws http(404)") }

// MARK: Visits (v0.2)
do {
    let v = Message.visit(from: .lumei, ts: 1759000000010)
    let payload = try JSONSerialization.jsonObject(with: v.firebasePayload()) as! NSDictionary
    check(payload == ["from": "lumei", "kind": "visit", "ts": 1759000000010, "v": 1] as NSDictionary, "visit payload \(payload)")
    let back = FirebaseDecode.messages(fromSnapshot: Data(#"{"-V":{"from":"lumei","kind":"visit","ts":1759000000010,"v":1}}"#.utf8))
    check(back.count == 1 && back[0].kind == .visit && back[0].id == "-V" && back[0].extra.isEmpty, "visit decodes as first-class kind")
    check(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(v)) == v, "visit history roundtrip")
    check(Message.Kind(rawValue: "visit") == .visit && Message.Kind.visit.rawValue == "visit", "visit raw value")
} catch { check(false, "visit \(error)") }
check(FirebaseDecode.isBacklog(SSEEvent(event: "put", data: #"{"path":"/","data":{}}"#)), "sse root put is backlog")
check(!FirebaseDecode.isBacklog(SSEEvent(event: "put", data: #"{"path":"/-X","data":{"from":"lulu","kind":"poke","ts":1}}"#)), "sse child put is live")
check(Visits.coupleMove(for: .visit) == .hug, "couple: visit → hug")
check(Visits.coupleMove(for: .text, text: "好想你呀") == .hug && Visits.coupleMove(for: .sticker, label: "抱抱") == .hug, "couple: 想你/抱抱 → hug")
check(Visits.coupleMove(for: .sticker, label: "亲亲") == .kiss && Visits.coupleMove(for: .text, text: "亲亲你") == .kiss, "couple: 亲亲 → kiss")
check(Visits.coupleMove(for: .poke) == .nuzzle && Visits.coupleMove(for: .text, text: "吃饭了吗") == .nuzzle
      && Visits.coupleMove(for: .unknown("voice")) == .nuzzle, "couple: others → nuzzle")
check(Visits.resolveCouple(.kiss, available: ["kiss", "hug"]) == .kiss, "couple: preferred available")
check(Visits.resolveCouple(.nuzzle, available: ["hug"]) == .hug, "couple: missing → hug")
check(Visits.resolveCouple(.kiss, available: []) == nil && Visits.resolveCouple(.hug, available: ["kiss"]) == nil, "couple: none → fallback")
check(Visits.dwell(for: .poke) == 4 && Visits.dwell(for: .visit) == 6 && Visits.dwell(for: .text) == Visits.bubbleDwell, "visit dwell per kind")
do {
    let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    // Host (sprite 100 wide) near the right edge with room on its right → enters and stands right.
    let a = VisitGeometry.arrival(host: CGRect(x: 1000, y: 8, width: 100, height: 170), visitorWindowWidth: 150, visitorSpriteWidth: 110, screen: screen)
    check(a.entrySide == .right && a.standSide == .right && a.entryX == 1440 && a.standX + 20 == 1116, "arrival: nearer edge, stands on that side \(a)")
    // Host in the bottom-right corner: no room on the right → runs past and stands on the left.
    let b = VisitGeometry.arrival(host: CGRect(x: 1300, y: 8, width: 110, height: 170), visitorWindowWidth: 150, visitorSpriteWidth: 110, screen: screen)
    check(b.entrySide == .right && b.standSide == .left && b.standX + 20 + 110 == 1300 - 16, "arrival: no room → other side \(b)")
    let c = VisitGeometry.arrival(host: CGRect(x: 40, y: 8, width: 100, height: 170), visitorWindowWidth: 150, visitorSpriteWidth: 110, screen: screen)
    check(c.entrySide == .left && c.entryX == -150 && c.standSide == .right, "arrival: left edge \(c)")
    let g = VisitGeometry.go(window: CGRect(x: 1250, y: 8, width: 150, height: 214), spriteWidth: 110, screen: screen)
    check(g.side == .right && g.edgeX == 1440 - 150 + 20 && g.offscreenX == 1440, "go: right edge \(g)")
    let h = VisitGeometry.go(window: CGRect(x: 100, y: 8, width: 150, height: 214), spriteWidth: 110, screen: screen)
    check(h.side == .left && h.edgeX == -20 && h.offscreenX == -150, "go: left edge \(h)")
    check(abs(VisitGeometry.runDuration(440) - 2) < 1e-9, "run duration at 220 pt/s")
}
// prelaunch B (B16): "off screen" must not be a neighbouring display; a home origin on a vanished display is pulled back.
do {
    let main = CGRect(x: 0, y: 0, width: 1440, height: 900)
    let right = CGRect(x: 1440, y: -100, width: 1920, height: 1080)   // a monitor to the right
    let left = CGRect(x: -1280, y: 0, width: 1280, height: 800)       // and one to the left
    let all = [main, right, left]
    check(VisitGeometry.offscreenX(side: .right, windowWidth: 150, screen: main, others: []) == 1440, "offscreen: single display, right")
    check(VisitGeometry.offscreenX(side: .right, windowWidth: 150, screen: main, others: all) == 3360, "offscreen: past the right neighbour")
    check(VisitGeometry.offscreenX(side: .left, windowWidth: 150, screen: main, others: all) == -1430, "offscreen: past the left neighbour")
    check(VisitGeometry.offscreenX(side: .left, windowWidth: 150, screen: main, others: [main, right]) == -150, "offscreen: no left neighbour")
    let above = CGRect(x: 1440, y: 2000, width: 1000, height: 800)   // beside in x but nowhere near vertically
    check(VisitGeometry.offscreenX(side: .right, windowWidth: 150, screen: main, others: [main, above]) == 1440, "offscreen: a non-adjacent display is ignored")
    let g = VisitGeometry.go(window: CGRect(x: 1250, y: 8, width: 150, height: 214), spriteWidth: 110, screen: main, others: all)
    check(g.side == .right && g.offscreenX == 3360 && g.edgeX == 1440 - 150 + 20, "go: offscreen skips the neighbour, edge unchanged")
    let a = VisitGeometry.arrival(host: CGRect(x: 1000, y: 8, width: 100, height: 170), visitorWindowWidth: 150, visitorSpriteWidth: 110, screen: main, others: all)
    check(a.entryX == 3360, "arrival: enters from beyond the neighbour")
    let size = CGSize(width: 150, height: 214)
    check(VisitGeometry.clampHome(origin: CGPoint(x: 600, y: 8), size: size, screens: [main]) == CGPoint(x: 600, y: 8), "clampHome: on a display → unchanged")
    check(VisitGeometry.clampHome(origin: CGPoint(x: 2500, y: 8), size: size, screens: [main]) == CGPoint(x: 1290, y: 8), "clampHome: display unplugged → clamped to the nearest one")
    check(VisitGeometry.clampHome(origin: CGPoint(x: 500, y: 5000), size: size, screens: [main]) == CGPoint(x: 500, y: 686), "clampHome: far above → clamped down")
    check(VisitGeometry.clampHome(origin: CGPoint(x: 5, y: 5), size: size, screens: []) == CGPoint(x: 5, y: 5), "clampHome: no screens → unchanged")
    // B1: the end deadline of a timed 勿扰 exists even once `isOn` is false (the timer must still fire to close the span).
    var dst = DNDState()
    check(dst.endDeadline == nil, "dnd: off → no end deadline")
    dst.turnOn(.thirtyMinutes, now: 1_000_000)
    check(dst.endDeadline == 1_001_800 && dst.isOn(now: 1_001_799) && !dst.isOn(now: 1_001_800) && dst.endDeadline == 1_001_800, "dnd: end deadline stays after the end passes")
    dst.turnOn(.untilOff, now: 1_000_000)
    check(dst.endDeadline == nil, "dnd: until-off has no deadline")
}
do {
    let croot = tmp.appendingPathComponent("Couples")
    try makeClip("Couples/hug", frames: 2)
    try #"{"frames":2,"delays":[0.1,0.1],"width":100,"height":200,"facing":"lulu-right"}"#.data(using: .utf8)!
        .write(to: croot.appendingPathComponent("hug/meta.json"))
    try makeClip("Couples/kiss", frames: 1)
    let cc = CoupleCatalog(root: croot)
    check(cc.names == ["hug", "kiss"], "couple catalog names")
    check(cc.clip(named: "hug")?.luluOnLeft == false && cc.clip(named: "kiss")?.luluOnLeft == true, "couple facing (default lulu-left)")
    check(cc.clip(named: "hug")?.mirrored(luluIsLeft: true) == true && cc.clip(named: "kiss")?.mirrored(luluIsLeft: true) == false, "couple mirroring")
    check(cc.clip(named: "nuzzle") == nil && CoupleCatalog(root: tmp.appendingPathComponent("nope")).names.isEmpty, "couple missing")
} catch { check(false, "couple catalog \(error)") }

// MARK: v0.3 clip lists (fidgets / stay)
check(ClipIndex.parse(Data(#"[{"name":"wiggle","dir":"fidget_0"},"fidget_1",{"dir":"fidget_2"},{"name":"x"},{"dir":"../idle"},7]"#.utf8))
      == [.init(name: "wiggle", dir: "fidget_0"), .init(name: "fidget_1", dir: "fidget_1"), .init(name: "fidget_2", dir: "fidget_2")],
      "clip index: objects, bare dirs, defaults; bad entries skipped")
check(ClipIndex.parse(Data("nope".utf8)).isEmpty && ClipIndex.parse(Data("{}".utf8)).isEmpty, "clip index: bad json = empty")
do {
    try makeClip("lulu/classic/idle", frames: 2)
    try makeClip("lulu/classic/fidget_0", frames: 4)
    try makeClip("lulu/classic/fidget_1", frames: 5)
    try makeClip("lulu/classic/stay_0", frames: 6)
    try makeClip("lulu/classic/sleep", frames: 3)
    let cat = SpriteCatalog(root: tmp)
    check(cat.namedClips(.lulu, outfit: "classic", list: .fidgets).isEmpty, "fidgets: no index = none")
    try #"[{"name":"a","dir":"fidget_0"},{"name":"gone","dir":"fidget_9"},{"name":"b","dir":"fidget_1"}]"#.data(using: .utf8)!
        .write(to: tmp.appendingPathComponent("lulu/classic/fidgets.json"))
    try #"[{"name":"sit","dir":"stay_0"}]"#.data(using: .utf8)!.write(to: tmp.appendingPathComponent("lulu/classic/stay.json"))
    let f = cat.namedClips(.lulu, outfit: "classic", list: .fidgets)
    check(f.map(\.name) == ["a", "b"] && f.map(\.clip.frames.count) == [4, 5], "fidgets: index order, missing clip skipped")
    let st = cat.namedClips(.lulu, outfit: "classic", list: .stay)
    check(st.map(\.name) == ["sit"] && st.first?.clip.frames.count == 6, "stay clips")
    check(cat.exactClip(.lulu, outfit: "classic", action: .sleep)?.frames.count == 3
          && cat.exactClip(.lumei, outfit: "lace", action: .sleep) == nil, "sleep is an optional action")
} catch { check(false, "clip list setup \(error)") }

// MARK: content-addressed clip store (Clips/<id>/ shared by several uses)
do {
    let res = tmp.appendingPathComponent("store-res")
    func write(_ path: String, _ json: String) throws {
        let url = res.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json.utf8).write(to: url)
    }
    try write("Clips/abc123/meta.json", #"{"frames":3,"width":120,"height":250,"ext":"webp"}"#)
    try write("Sprites/lumei/lace/idle/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.1,0.2,0.3],"width":120,"height":250}"#)
    try write("Sprites/lumei/bow/idle/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.5,0.5],"width":120,"height":250}"#)
    try write("Sprites/lumei/bow/fidget_0/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.2,0.2,0.2],"width":120,"height":250}"#)
    try write("Sprites/lumei/bow/fidgets.json", #"[{"name":"spin","dir":"fidget_0"},{"name":"bad","dir":"fidget_1"}]"#)
    try write("Sprites/lumei/bow/fidget_1/meta.json", #"{"clip":"../abc123","delays":[0.1]}"#)
    try write("Sprites/lumei/bow/react/meta.json", #"{"clip":"missing","delays":[0.1]}"#)
    try write("Couples/hug/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.1,0.1,0.1],"width":120,"height":250,"facing":"lulu-right"}"#)
    let cat = SpriteCatalog(root: res.appendingPathComponent("Sprites"))
    let lace = cat.clip(.lumei, outfit: "lace", action: .idle), bow = cat.clip(.lumei, outfit: "bow", action: .idle)
    let frame0 = res.appendingPathComponent("Clips/abc123/000.webp")
    check(lace?.frames.count == 3 && lace?.frames.first?.standardizedFileURL == frame0.standardizedFileURL
          && lace?.frames.last?.lastPathComponent == "002.webp" && lace?.size == CGSize(width: 120, height: 250),
          "clip store: frames resolved in Clips/<id>/ with the stored extension")
    check(lace?.frames == bow?.frames && lace?.delays == [0.1, 0.2, 0.3] && bow?.delays == [0.5, 0.5, 0.1],
          "clip store: outfits share frames, delays are per use (missing ones default)")
    check(cat.namedClips(.lumei, outfit: "bow", list: .fidgets).map(\.name) == ["spin"], "clip store: unsafe clip id skipped")
    check(cat.exactClip(.lumei, outfit: "bow", action: .react) == nil && cat.clip(.lumei, outfit: "bow", action: .react)?.frames == bow?.frames,
          "clip store: missing stored clip = no clip (react falls back to idle)")
    check(cat.outfits(for: .lumei) == ["bow", "lace"], "clip store: outfits still found by idle/meta.json")
    let hug = CoupleCatalog(root: res.appendingPathComponent("Couples")).clip(named: "hug")
    check(hug?.clip.frames == lace?.frames && hug?.luluOnLeft == false, "clip store: couples read the same store")
    // v0.9: clip-bound sound + heightFactor in a couple's meta; sound in a clip index entry.
    check(hug?.sound == nil && hug?.heightFactor == 1, "couple meta: no sound / heightFactor = defaults")
    try write("Couples/sleep/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.1],"width":120,"height":250,"facing":"lulu-right","sound":"sleep_snore","heightFactor":0.7}"#)
    try write("Couples/crazy/meta.json", #"{"clip":"abc123","frames":3,"delays":[0.1],"width":120,"height":250,"sound":"","heightFactor":9}"#)
    let cc = CoupleCatalog(root: res.appendingPathComponent("Couples"))
    check(cc.clip(named: "sleep")?.sound == "sleep_snore" && cc.clip(named: "sleep")?.heightFactor == 0.7, "couple meta: sound + heightFactor read")
    check(cc.clip(named: "crazy")?.sound == nil && cc.clip(named: "crazy")?.heightFactor == 1.5, "couple meta: empty sound = none, heightFactor clamped")
    try write("Sprites/lulu/classic/clips.json", #"[{"name":"comein","dir":"clip_0","sound":"lulu_comein"},{"name":"plain","dir":"clip_1"}]"#)
    try write("Sprites/lulu/classic/clip_0/meta.json", #"{"clip":"abc123","delays":[0.1]}"#)
    try write("Sprites/lulu/classic/clip_1/meta.json", #"{"clip":"abc123","delays":[0.1]}"#)
    let extras = cat.namedClips(.lulu, outfit: "classic", list: .clips)
    check(extras.map(\.name) == ["comein", "plain"] && extras.map(\.sound) == ["lulu_comein", nil], "clip index: optional bound sound")
    check(ClipIndex.parse(#"[{"name":"a","dir":"clip_0"}, "stay_0"]"#.data(using: .utf8)!).allSatisfy { $0.sound == nil }, "clip index: old entries have no sound")
    // v0.25 prank reactions: "host" (per character) + "toast"; layered like the other fields; old entries unchanged.
    let pt = ReactionTable(entries: ReactionTable.parse(Data(#"""
        {"*": {"couple": ["hug"]}, "sticker": {"visitor": "happy"},
         "fart": {"couple": "none", "visitor": {"lulu": "f", "lumei": "s"}, "host": {"lumei": "s", "lulu": ["shy", "shy", ""]}, "toast": "放完就跑 💨"},
         "odd": {"host": "s", "toast": ""}, "t": {"toast": "x"}}
        """#.utf8)))
    let pr = pt.reaction(kind: .sticker, stickerId: "fart")
    check(pr?.isPrank == true && pr?.couples == ["none"] && pr?.toast == "放完就跑 💨" && pr?.hostClips(for: .lumei) == ["s"] && pr?.hostClips(for: .lulu) == ["shy"],
          "prank reaction: host pools per character + toast parsed")
    check(pt.reaction(kind: .sticker, stickerId: "hug")?.isPrank == false && pt.reaction(kind: .sticker, stickerId: "hug")?.toast == nil
          && pt.entries["odd"] == nil && pt.entries["t"]?.toast == "x" && pt.entries["t"]?.isPrank == false,
          "prank reaction: other messages are not pranks; host must be per character; empty toast = none")
    check(pt.returnToast(kind: .sticker, stickerId: "fart") == "放完就跑 💨" && pt.returnToast(kind: .sticker, stickerId: "hug") == nil
          && pt.returnToast(kind: .poke, stickerId: nil) == nil, "return toast: the sticker's own, else none (= 送到啦)")
    if let pr {
        let a = pr.prankClips(sender: .lulu, receiver: .lumei), b = pr.prankClips(sender: .lumei, receiver: .lulu)
        let c = pr.prankClips(sender: .lulu, receiver: .lulu), d = pr.prankClips(sender: .lumei, receiver: .lumei)
        check(a.actor == ["f"] && a.target == ["s"] && b.actor == ["s"] && b.target == ["shy"], "prank: 噜噜 farts → 噜妹 stomps; 噜妹 stomps → 噜噜 shy")
        check(c.actor == ["f"] && c.target == ["shy"] && d.actor == ["s"] && d.target == ["s"], "prank: same-character pairs (friend mode)")
    }
    check(Visits.prankReactionDelay > 0 && Visits.prankReactionDelay < 2 && Visits.prankTimeout > 6.5, "prank: the answer comes a beat later; the meeting ends by itself after the longest clip")
    // The answer is picked by the message (its ts), so a pair of screens / a re-render shows the same one.
    let answers = ["lulu_shy_02", "lulu_angry_01"]
    check(Reaction.prankPick(answers, seed: 1_765_000_000_000) == "lulu_shy_02" && Reaction.prankPick(answers, seed: 1_765_000_000_001) == "lulu_angry_01",
          "prank pick: ts mod pool size (even → shy, odd → angry)")
    check(Reaction.prankPick(answers, seed: -3) == "lulu_angry_01" && Reaction.prankPick([], seed: 5) == nil && Reaction.prankPick(["x"], seed: 12345) == "x",
          "prank pick: negative ts, empty pool (→ react), single clip")
    check((0..<200).allSatisfy { i in Reaction.prankPick(answers, seed: Int64(i)) == Reaction.prankPick(answers, seed: Int64(i)) }
          && Set((0..<200).compactMap { Reaction.prankPick(answers, seed: 1_765_000_000_000 + Int64($0 * 37)) }) == Set(answers),
          "prank pick: deterministic per message, and both answers happen")
    var prng = SeededRandom(seed: 7)
    check(Visits.coupleName(pool: pr?.couples ?? [], preferred: .nuzzle, available: ["hug", "nuzzle"], last: nil, using: &prng) == nil,
          "prank: couple none = no couple clip")
    let ct = ReactionTable(entries: ReactionTable.parse(#"{"click": {"visitor": {"lulu": ["fart"]}}}"#.data(using: .utf8)!))
    check(ct.clickClips(for: .lulu) == ["fart"] && ct.clickClips(for: .lumei).isEmpty && ReactionTable.clickChance > 0 && ReactionTable.clickChance < 1, "click clips pool")
} catch { check(false, "clip store setup \(error)") }

// MARK: v0.3 reactions
do {
    let table = ReactionTable(entries: ReactionTable.parse(Data(#"""
    {"kiss": {"couple": "smooch", "visitor": "twirl"},
     "flower": {"visitor": "happy"},
     "sticker": {"couple": "cuddle"},
     "poke": {"couple": "kiss"},
     "bad": 3, "empty": {"couple": ""}}
    """#.utf8)))
    check(Set(table.entries.keys) == ["kiss", "flower", "sticker", "poke"], "reactions: bad / empty entries ignored")
    check(table.reaction(kind: .sticker, stickerId: "kiss") == Reaction(couple: "smooch", visitor: "twirl"), "reactions: sticker id first")
    check(table.reaction(kind: .sticker, stickerId: "flower") == Reaction(couple: "cuddle", visitor: "happy"), "reactions: merged with kind entry")
    check(table.reaction(kind: .sticker, stickerId: "other") == Reaction(couple: "cuddle"), "reactions: kind entry")
    check(table.reaction(kind: .poke, stickerId: nil)?.couple == "kiss" && table.reaction(kind: .text, stickerId: nil) == nil, "reactions: by kind / none")
    check(ReactionTable(url: tmp.appendingPathComponent("missing.json")).entries.isEmpty, "reactions: missing file")
    let per = ReactionTable(entries: ReactionTable.parse(Data(#"""
    {"hug": {"couple": "none", "visitor": {"lumei": "shy", "lulu": null}},
     "sticker": {"visitor": "happy"}}
    """#.utf8)))
    let hug = per.reaction(kind: .sticker, stickerId: "hug")
    check(hug?.visitorClip(for: .lumei) == "shy" && hug?.visitorClip(for: .lulu) == "happy", "reactions: per-character visitor, falls back to kind's")
    check(per.reaction(kind: .sticker, stickerId: nil)?.visitorClip(for: .lulu) == "happy", "reactions: '*' visitor")
    check(Visits.coupleName(reaction: hug?.couple, preferred: .hug, available: ["hug", "none"]) == nil, "couple name: none = no couple clip")
    // Resolution order: reaction couple (if built) → built-in preferred → hug → none.
    check(Visits.coupleName(reaction: "smooch", preferred: .kiss, available: ["smooch", "kiss", "hug"]) == "smooch", "couple name: reaction first")
    check(Visits.coupleName(reaction: "smooch", preferred: .kiss, available: ["kiss", "hug"]) == "kiss", "couple name: missing reaction clip → preferred")
    check(Visits.coupleName(reaction: nil, preferred: .nuzzle, available: ["hug"]) == "hug", "couple name: → hug")
    check(Visits.coupleName(reaction: "smooch", preferred: .kiss, available: []) == nil, "couple name: none")
}

// MARK: v0.3.1 random meeting pools
do {
    // Old single-string format still reads the same.
    let old = ReactionTable(entries: ReactionTable.parse(Data(#"{"hug": {"couple": "hug", "visitor": "happy"}}"#.utf8)))
    check(old.entries["hug"] == Reaction(couple: "hug", visitor: "happy") && old.entries["hug"]?.couples == ["hug"], "pools: old string format")
    // Lists (couple, visitor, per-character visitor), bad items and duplicates dropped, "*" default.
    let t = ReactionTable(entries: ReactionTable.parse(Data(#"""
    {"*": {"couple": ["hug", "kiss", "nuzzle"]},
     "missyou": {"couple": ["hug", "nuzzle", 3, "", "hug"], "visitor": ["wave", "happy"]},
     "cry": {"visitor": {"lulu": ["think", "shy"], "lumei": "pout"}},
     "morning": {"couple": "none"},
     "poke": {"couple": []},
     "empty": {"couple": [], "visitor": []}}
    """#.utf8)))
    check(t.entries["missyou"]?.couples == ["hug", "nuzzle"] && t.entries["missyou"]?.visitorClips(for: .lulu) == ["wave", "happy"], "pools: lists parsed")
    check(t.entries["cry"]?.visitorClips(for: .lulu) == ["think", "shy"] && t.entries["cry"]?.visitorClips(for: .lumei) == ["pout"], "pools: per-character lists")
    check(t.entries["empty"] == nil && t.entries["poke"] == nil, "pools: empty lists ignored")
    check(t.reaction(kind: .sticker, stickerId: "cry")?.couples == ["hug", "kiss", "nuzzle"], "pools: no couple → '*' default")
    check(t.reaction(kind: .poke, stickerId: nil)?.couples == ["hug", "kiss", "nuzzle"]
          && t.reaction(kind: .text, stickerId: nil)?.couples == ["hug", "kiss", "nuzzle"], "pools: poke / text use the default")
    check(t.reaction(kind: .sticker, stickerId: "morning")?.couples == ["none"], "pools: specific 'none' wins over default")
    check(ReactionTable(entries: [:]).reaction(kind: .text, stickerId: nil) == nil, "pools: no table, no reaction")

    // Seeded picks: deterministic, only built clips, never the same one twice in a row.
    let pool = ["hug", "kiss", "nuzzle", "dance", "missing"]
    let available: Set<String> = ["hug", "kiss", "nuzzle", "dance"]
    func run(seed: UInt64, _ n: Int) -> [String?] {
        var rng = SeededRandom(seed: seed)
        var last: String?
        return (0..<n).map { _ in
            let p = Visits.coupleName(pool: pool, preferred: .hug, available: available, last: last, using: &rng)
            last = p
            return p
        }
    }
    let a = run(seed: 7, 60)
    check(a == run(seed: 7, 60), "pick: same seed, same picks")
    check(a != run(seed: 8, 60), "pick: other seed, other picks")
    check(zip(a, a.dropFirst()).allSatisfy { $0 != $1 }, "pick: no immediate repeat")
    check(a.allSatisfy { $0 != nil && available.contains($0!) }, "pick: only built clips")
    check(Set(a.compactMap { $0 }) == available, "pick: every pool member shows up")
    var rng = SeededRandom(seed: 1)
    check(Visits.coupleName(pool: ["hug"], preferred: .kiss, available: ["hug", "kiss"], last: "hug", using: &rng) == "hug", "pick: single-item pool may repeat")
    check(Visits.coupleName(pool: ["missing"], preferred: .kiss, available: ["hug", "kiss"], last: nil, using: &rng) == "kiss", "pick: unbuilt pool → built-in rule")
    check(Visits.coupleName(pool: [], preferred: .nuzzle, available: ["hug"], last: nil, using: &rng) == "hug", "pick: empty pool → built-in rule")
    check(Visits.coupleName(pool: ["none"], preferred: .hug, available: ["hug"], last: nil, using: &rng) == nil, "pick: none = no couple clip")
    check((0..<20).allSatisfy { _ in Visits.coupleName(pool: ["none", "hug"], preferred: .hug, available: ["hug"], last: "none", using: &rng) == "hug" }, "pick: 'none' counts for no-repeat")
    check(PoolPick.pick([], last: nil, using: &rng) == nil && PoolPick.pick(["a", "b"], last: "a", using: &rng) == "b", "pool pick basics")
    check(Visits.keywordCouples(text: "亲亲你") == ["kiss", "kiss_2", "kiss_sit"] && Visits.keywordCouples(text: "好想你") != nil
          && Visits.keywordCouples(text: "吃饭了吗") == nil, "keyword couple pools")
    check(Set(Visits.keywordCouples(text: "想你")!).isSuperset(of: ["comfort", "hug_bed"]) && Set(Visits.keywordCouples(text: "抱抱")!).isSuperset(of: ["comfort", "hug_bed"]),
          "v0.9 keyword pools: 想你 / 抱抱 include comfort + hug_bed")
    // The shipped reactions file parses and the hug-ish stickers really are pools.
    let shipped = ReactionTable(url: URL(fileURLWithPath: "assets/reactions.json"))
    if !shipped.entries.isEmpty {
        for id in ["missyou", "run", "night", "cry", "sleeptogether", "hug"] {
            check((shipped.entries[id]?.couples.count ?? 0) >= 2, "shipped reactions: \(id) has a couple pool")
        }
        check((shipped.entries["*"]?.couples.count ?? 0) >= 5, "shipped reactions: default pool")
        // v0.9 pools (human-reviewed clips)
        func has(_ id: String, _ names: [String]) -> Bool { Set(shipped.entries[id]?.couples ?? []).isSuperset(of: names) }
        check(shipped.entries["angry"]?.couples == ["angry"], "shipped reactions: angry pool (flawed coldwar / shout dropped)")
        check(has("cry", ["comfort"]) && has("hug", ["hug_bed", "comfort"]) && has("missyou", ["comfort", "cuddle_bed"]), "shipped reactions: cry / hug / missyou pools")
        check(has("nuzzle", ["cuddle_bed", "sniff", "lean"]) && has("goodgirl", ["cuddle_bed", "sniff", "lean"]), "shipped reactions: nuzzle / goodgirl pools")
        check(has("night", ["cuddle_bed", "lean"]) && has("sleeptogether", ["cuddle_bed", "lean"]), "shipped reactions: night / sleeptogether pools")
        check(has("*", ["sniff", "lean", "hug_bed"]), "shipped reactions: default pool has the new clips")
        // every couple a pool names exists in couples.json
        if let cdata = try? Data(contentsOf: URL(fileURLWithPath: "assets/couples.json")),
           let cobj = (try? JSONSerialization.jsonObject(with: cdata)) as? [String: Any] {
            let known = Set(cobj.keys).union(["none"])
            let used = shipped.entries.values.flatMap(\.couples)
            check(used.allSatisfy(known.contains), "shipped reactions: every pooled couple is in couples.json (\(Set(used).subtracting(known)))")
            for (name, v) in cobj {
                if let snd = (v as? [String: Any])?["sound"] as? String {
                    let sm = SoundManifest(url: URL(fileURLWithPath: "assets/sounds.json"))
                    check(!sm.files(for: snd).isEmpty, "shipped couples: \(name) sound \(snd) exists in sounds.json")
                }
            }
            func sound(_ n: String) -> String? { ((cobj[n] as? [String: Any])?["sound"]) as? String }
            check(sound("hug_sit") == "hug_missyou" && sound("hug") == nil && sound("hug_slow") == nil && sound("hug_soft") == nil, "shipped couples: only hug_sit says 我想你了")
            check(sound("angry") == "angry_hmph" && sound("comfort") == "comfort_missyou", "shipped couples: pair sounds")
            // The dance clip lost its own line in the 2026-12 sound review: it now plays its category sound, which must have a file.
            check(sound("dance") == nil && SoundEvent.meetingKeys(reaction: [], clipSound: sound("dance"), fallback: [], couple: "dance") == ["happy"]
                  && !SoundManifest(url: URL(fileURLWithPath: "assets/sounds.json")).files(for: "happy").isEmpty, "shipped couples: dance has no bound sound and plays the happy category")
        }
    }
}

// MARK: v0.3 idle (doze / fidgets)
do {
    var clock = DozeClock(threshold: 60, now: 1000)
    check(clock.check(now: 1030, blocked: false) == .wait(30), "doze: waits for the rest of the threshold")
    check(clock.check(now: 1060, blocked: true) == .wait(IdleRules.retry) && !clock.dozing, "doze: busy postpones")
    check(!DozeClock(threshold: 60, now: 0).isDue(now: 59) && clock.isDue(now: 1061), "doze: due after threshold")
    check(clock.check(now: 1061, blocked: false) == .doze && clock.dozing, "doze: dozes when due and idle")
    check(clock.check(now: 1100, blocked: false) == .none, "doze: already dozing")
    check(clock.activity(now: 1200) == true && !clock.dozing, "doze: activity wakes")
    check(clock.activity(now: 1210) == false && clock.check(now: 1240, blocked: false) == .wait(30), "doze: activity restarts the countdown")
    check(IdleRules.dozeAfter == 15 * 60 && IdleRules.fidgetInterval == 45...120, "idle defaults")
    check(IdleRules.fidgetDelay(fixed: nil, unit: 0) == 45 && IdleRules.fidgetDelay(fixed: nil, unit: 1) == 120
          && IdleRules.fidgetDelay(fixed: 5, unit: 0.3) == 5, "fidget delay range / fixed")
    check(IdleRules.pickFidget(count: 0, last: nil) { _ in 0 } == nil, "fidget: none")
    check(IdleRules.pickFidget(count: 1, last: 0) { _ in 0 } == 0, "fidget: single repeats")
    check(IdleRules.pickFidget(count: 3, last: 0) { _ in 0 } == 1 && IdleRules.pickFidget(count: 3, last: 2) { n in n - 1 } == 1,
          "fidget: never the last one")
    var seen = Set<Int>(), last: Int? = nil, repeats = 0
    for _ in 0..<200 {
        let i = IdleRules.pickFidget(count: 4, last: last) { Int.random(in: 0..<$0) }!
        if i == last { repeats += 1 }
        seen.insert(i); last = i
    }
    check(repeats == 0 && seen == [0, 1, 2, 3], "fidget: random picks cover all, no repeats")
}

// MARK: PairChannel over stubbed URLSession
let chHistoryDir = tmp.appendingPathComponent("channel-history")
let chHistory = HistoryStore(directory: chHistoryDir)
StubProtocol.replies = [
    "GET /pairs/PAIR/messages.json sse": .init(status: 200, body: sseBody, contentType: "text/event-stream"),
    // Plain GET = backfill: an old message only the server has, plus one the stream also delivers.
    "GET /pairs/PAIR/messages.json": .init(status: 200, body: #"{"-Z":{"from":"lumei","kind":"text","text":"old","ts":1},"-A":{"from":"lumei","kind":"text","text":"hi","ts":5}}"#),
    "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
    "GET /pairs/PAIR/presence/lumei/lastSeen.json": .init(status: 200, body: "\(nowMs())"),
    // v0.8 reads the whole presence object (an old client's shape: no dnd).
    "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "{\"lastSeen\":\(nowMs())}"),
    "PUT /pairs/PAIR/messages/*": .init(status: 200, body: "{}"),
]
StubProtocol.requests = []
let chStore = ConfigStore(profile: "test-\(UUID().uuidString)")
let channel = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"), store: chStore, client: fb, history: chHistory)
nonisolated(unsafe) var got: [Message] = []
nonisolated(unsafe) var gotLive: [Bool] = []
nonisolated(unsafe) var states: [PairChannel.ConnectionState] = []
nonisolated(unsafe) var online: [Bool] = []
await MainActor.run {
    channel.onMessage = { got.append($0); gotLive.append($1) }
    channel.onConnection = { states.append($0) }
    channel.onPartnerOnline = { online.append($0) }
    channel.start()
    channel.send(.text("a", from: .lulu, ts: 100))
    channel.send(.text("b", from: .lulu, ts: 101))
    let c = channel.send(.text("c", from: .lulu, ts: 101))
    check(c.ts == 102, "channel makes send timestamps strictly increasing")
}
try? await Task.sleep(nanoseconds: 1_500_000_000)   // stub stream ends at once → offline, reconnects after 1 s
await MainActor.run {
    check(got.map(\.id) == ["-A", "-B"], "channel delivers partner messages once, drops own echo: \(got.map(\.id))")
    check(gotLive == [false, true], "channel flags backlog vs live messages: \(gotLive)")
    check(states.first == .connecting && states.contains(.connected) && states.contains { if case .offline = $0 { return true }; return false }, "channel states \(states)")
    check(online == [true], "channel partner online reported once")
    check(channel.outbox.isEmpty, "channel outbox flushed")
    let posted = StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path.contains("/messages/") }.compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["text"] as? String }
    check(posted == ["a", "b", "c"], "channel sends in order")
    check(StubProtocol.requests.filter { $0.method == "GET" && $0.url.path.hasSuffix("messages.json") }.count >= 2, "channel reconnects")
    channel.markRead(got[1])   // -B (ts 7) read while -A (ts 5) is still shown
    check(chStore.lastReadTs == 4, "markRead stops before an unread message: \(chStore.lastReadTs)")
    channel.markRead(got[0])
    check(chStore.lastReadTs == 7, "markRead advances once earlier messages are read")
    channel.markRead(Message.poke(from: .lumei, ts: 3))
    check(chStore.lastReadTs == 7, "markRead keeps max ts")
    channel.stop()
    let h = chHistory.all()
    // -Z/-A from backfill, -A/-M/-B from the stream (own echo -M included), plus a, b, c written at send time
    // under their own client-generated push keys.
    check(h.count == 7 && Array(h.map(\.id).prefix(4)) == ["-Z", "-A", "-M", "-B"], "channel history records both directions + backfill once each: \(h.map(\.id))")
    check(h.suffix(3).map { $0.text } == ["a", "b", "c"] && h.suffix(3).allSatisfy { PushKey.isValid($0.id) }, "channel history stores sent messages at send time under push keys")
    check(StubProtocol.requests.filter { $0.method == "GET" && $0.accept != "text/event-stream" && $0.url.path.hasSuffix("messages.json") }.count == 1, "channel backfills once per launch")
    check(PairChannel.misconfigurationReason(FirebaseError.http(401)) == "数据库规则拒绝访问 (HTTP 401)" && PairChannel.misconfigurationReason(FirebaseError.http(503)) == nil, "misconfiguration reasons")
}
chStore.wipe()

// MARK: Upgrade compatibility — today's exact wire payloads (fixture)
let todayFixture = #"""
{"-O1text":{"from":"lulu","kind":"text","text":"想你","ts":1759000000001},
 "-O2stk":{"from":"lumei","kind":"sticker","stickerId":"hug","ts":1759000000002},
 "-O3poke":{"from":"lulu","kind":"poke","ts":1759000000003}}
"""#
do {
    let ms = FirebaseDecode.messages(fromSnapshot: Data(todayFixture.utf8))
    check(ms.map(\.id) == ["-O1text", "-O2stk", "-O3poke"] && ms.map(\.kind) == [.text, .sticker, .poke], "today's payloads decode")
    check(ms[0].text == "想你" && ms[1].stickerId == "hug" && ms.allSatisfy { $0.v == nil && $0.schemaVersion == 1 && $0.extra.isEmpty }, "today's payloads fields; absent v means 1")
    // Re-encoding an old message (no v) gives back exactly the stored object.
    let obj = try JSONSerialization.jsonObject(with: ms[1].firebasePayload()) as! NSDictionary
    check(obj == ["from": "lumei", "kind": "sticker", "stickerId": "hug", "ts": 1759000000002] as NSDictionary, "old payload re-encodes identically")
    // Newly sent messages carry v = 1 and otherwise the same field names as before.
    let sent = try JSONSerialization.jsonObject(with: Message.text("嗨", from: .lulu, ts: 7).firebasePayload()) as! [String: Any]
    check(Set(sent.keys) == ["from", "kind", "text", "ts", "v"] && sent["v"] as? Int == 1, "send writes v=1: \(sent.keys.sorted())")
    check(FirebaseDecode.messages(fromSnapshot: Data("null".utf8)).isEmpty, "snapshot null")
} catch { check(false, "fixture \(error)") }

// MARK: Upgrade compatibility — a future kind with extra fields
let futureJSON = #"{"from":"lumei","kind":"voice","ts":1759000000009,"v":2,"audioUrl":"https://x/y.m4a","durationSec":3.5,"meta":{"codec":"aac","tags":["a",1,true,null]}}"#
do {
    let ev = SSEEvent(event: "put", data: #"{"path":"/-Fut","data":"# + futureJSON + "}")
    let fut = FirebaseDecode.messages(from: ev)
    check(fut.count == 1 && fut[0].id == "-Fut" && fut[0].kind == .unknown("voice") && fut[0].kind.rawValue == "voice", "future kind kept, not dropped")
    check(fut.first?.schemaVersion == 2 && fut.first?.extra["audioUrl"] == .string("https://x/y.m4a"), "future fields preserved")
    let original = try JSONSerialization.jsonObject(with: Data(futureJSON.utf8)) as! NSDictionary
    let again = try JSONSerialization.jsonObject(with: fut[0].firebasePayload()) as! NSDictionary
    check(original == again, "future message round-trips to identical JSON")
    // Local (history) encoding round-trips too, keeping id and extras.
    let local = try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(fut[0]))
    check(local == fut[0], "future message local round-trip")
    check(Message.Kind(rawValue: "text") == .text && Message.unknownKindPlaceholder.contains("升级"), "kind raw values / placeholder")
} catch { check(false, "future \(error)") }

// MARK: HistoryStore
do {
    let hdir = tmp.appendingPathComponent("history-\(UUID().uuidString)")
    let hs = HistoryStore(directory: hdir)
    check(hs.count == 0 && hs.all().isEmpty, "history empty when missing")
    check(hs.append(Message(id: "-b", from: .lumei, kind: .text, text: "second", ts: 20)), "history append")
    check(hs.append(Message(id: "-a", from: .lulu, kind: .poke, ts: 10)), "history append 2")
    check(!hs.append(Message(id: "-a", from: .lulu, kind: .poke, ts: 10)), "history dedupes by id")
    check(hs.append(Message(id: "-c", from: .lulu, kind: .text, text: "mine", ts: 30, localId: "L1")), "history append sent")
    check(!hs.append(Message(id: "L1", from: .lulu, kind: .text, text: "mine", ts: 30)), "history dedupes by local id")
    check(hs.all().map(\.id) == ["-a", "-b", "-c"] && hs.count == 3, "history sorted by ts")
    let futureMsg = FirebaseDecode.messages(from: SSEEvent(event: "put", data: #"{"path":"/-f","data":"# + futureJSON + "}"))[0]
    hs.append(futureMsg)

    // Reload from disk (a relaunch / upgrade) and a second store on the same dir.
    let reloaded = HistoryStore(directory: hdir)
    check(reloaded.all() == hs.all() && reloaded.count == 4, "history reload from disk")
    check(reloaded.all().last == futureMsg, "history keeps future kind + extras across reload")
    let other = HistoryStore(directory: hdir)
    _ = other.count
    check(reloaded.append(Message(id: "-d", from: .lumei, kind: .text, text: "x", ts: 40)), "history append via second store")
    check(other.contains(id: "-d") && hs.contains(id: "-d"), "stores on the same dir see each other's appends")
    check(!other.append(Message(id: "-d", from: .lumei, kind: .text, text: "x", ts: 40)), "second store dedupes against first")

    // Crash mid-write: torn last line is ignored, and the next append seals it off.
    let fh = try FileHandle(forWritingTo: hs.fileURL)
    try fh.seekToEnd()
    try fh.write(contentsOf: Data(#"{"from":"lulu","id":"-torn","kind":"te"#.utf8))
    try fh.close()
    let afterCrash = HistoryStore(directory: hdir)
    check(afterCrash.count == 5 && !afterCrash.contains(id: "-torn"), "history tolerates truncated last line")
    check(afterCrash.append(Message(id: "-e", from: .lulu, kind: .poke, ts: 50)), "append after torn line")
    let fresh = HistoryStore(directory: hdir)
    check(fresh.count == 6 && fresh.contains(id: "-e"), "append after torn line readable: \(fresh.all().map(\.id))")
    let lines = try String(contentsOf: hs.fileURL, encoding: .utf8).split(separator: "\n")
    check(lines.count == 7, "file is append-only (6 records + 1 torn line): \(lines.count)")

    // Batch merge (backfill) dedupes against what is stored and within itself.
    let added = fresh.merge([Message(id: "-a", from: .lulu, kind: .poke, ts: 10), Message(id: "-g", from: .lumei, kind: .poke, ts: 5), Message(id: "-g", from: .lumei, kind: .poke, ts: 5)])
    check(added == 1 && fresh.all().first?.id == "-g", "history merge dedupes")
    check(HistoryStore.defaultDirectory(profile: nil).path.hasSuffix("Library/Application Support/LuluPet/default")
          && HistoryStore.defaultDirectory(profile: "A").lastPathComponent == "A", "history default directory")
} catch { check(false, "history \(error)") }

// MARK: Backfill via FirebaseClient (stubbed plain GET)
do {
    StubProtocol.replies = ["GET /pairs/PAIR/messages.json": .init(status: 200, body: todayFixture)]
    StubProtocol.requests = []
    let fetched = try await fb.allMessages()
    check(fetched.map(\.id) == ["-O1text", "-O2stk", "-O3poke"], "allMessages decodes snapshot")
    check(StubProtocol.requests.last?.accept == nil && StubProtocol.requests.last?.url.query == nil, "allMessages is a plain GET")
    let bdir = tmp.appendingPathComponent("backfill-\(UUID().uuidString)")
    let bs = HistoryStore(directory: bdir)
    bs.append(fetched[1])                                           // already stored locally
    bs.append(Message(id: "-local", from: .lulu, kind: .poke, ts: 1))
    check(bs.merge(fetched) == 2 && bs.count == 4, "backfill merge adds only missing")
    let refetched = try await fb.allMessages()
    check(bs.merge(refetched) == 0, "second backfill adds nothing")
    StubProtocol.replies = ["POST /pairs/PAIR/messages.json": .init(status: 200, body: #"{"name":"-P1"}"#)]
    let pushId = try await fb.post(.poke(from: .lulu, ts: 2))
    check(pushId == "-P1", "post returns push id")
} catch { check(false, "backfill \(error)") }

// MARK: Schema migrations
do {
    let ms = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ms.schemaVersion == 1 && ms.runMigrations().isEmpty, "schema defaults to 1, no shipped migrations")
    nonisolated(unsafe) var order: [Int] = []
    let steps = [
        ConfigStore.Migration(version: 3) { _ in order.append(3) },
        ConfigStore.Migration(version: 2) { s in order.append(2); s.lastReadTs = 99 },
    ]
    check(ms.runMigrations(steps) == [2, 3] && order == [2, 3] && ms.schemaVersion == 3 && ms.lastReadTs == 99, "migrations run in order")
    check(ms.runMigrations(steps).isEmpty && order == [2, 3], "migrations run once")
    ms.wipe()
}

// MARK: v0.4 shortcuts
do {
    check(Shortcut.defaultToggle.display == "⌃⌥L" && Shortcut.defaultCompose.display == "⌃⌥M", "default shortcut display")
    check(Shortcut(keyCode: 37, modifiers: [.command, .shift, .control, .option], key: "L").display == "⌃⌥⇧⌘L", "modifier order ⌃⌥⇧⌘")
    check(Shortcut(keyCode: 37, modifiers: [.shift], key: "L").problem(conflictingWith: nil) != nil, "shift-only rejected")
    check(Shortcut(keyCode: 37, modifiers: [], key: "L").problem(conflictingWith: nil) != nil, "no modifier rejected")
    check(Shortcut(keyCode: 37, modifiers: [.command], key: "L").problem(conflictingWith: nil) == nil, "⌘ alone ok")
    check(Shortcut.defaultToggle.problem(conflictingWith: .defaultCompose) == nil, "defaults don't conflict")
    check(Shortcut(keyCode: 46, modifiers: [.control, .option], key: "M").problem(conflictingWith: .defaultCompose) != nil, "duplicate rejected")
    check(Shortcut.keyName(keyCode: 49, characters: " ") == "Space" && Shortcut.keyName(keyCode: 96, characters: nil) == "F5"
          && Shortcut.keyName(keyCode: 37, characters: "l") == "L", "key names")
    check(Shortcut.defaultToggle.menuKeyEquivalent == "l" && Shortcut(keyCode: 49, modifiers: [.control], key: "Space").menuKeyEquivalent == nil, "menu key equivalent")
    let rt = try JSONDecoder().decode(Shortcut.self, from: JSONEncoder().encode(Shortcut.defaultCompose))
    check(rt == .defaultCompose, "shortcut JSON round trip")

    let ps = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ps.toggleShortcut == .defaultToggle && ps.composeShortcut == .defaultCompose && ps.autoHideInFullscreen, "v0.4 prefs default")
    let custom = Shortcut(keyCode: 3, modifiers: [.command, .option], key: "F")
    ps.toggleShortcut = custom
    ps.autoHideInFullscreen = false
    check(ps.toggleShortcut == custom && !ps.autoHideInFullscreen && ps.composeShortcut == .defaultCompose, "v0.4 prefs persist")
    check(ps.defaults.data(forKey: "hotkeyToggle") != nil && ps.defaults.object(forKey: "autoHideFullscreen") != nil
          && ps.defaults.object(forKey: "config") == nil, "v0.4 keys are new keys only")
    ps.wipe()
} catch { check(false, "shortcuts \(error)") }

// MARK: v0.4 hide state
do {
    var h = HideState()
    check(!h.isHidden, "hide: shown by default")
    h.hide(.fiveMinutes, now: 100)
    check(h.isHidden && h.remaining(now: 160) == 240, "hide 5 min")
    check(!h.expire(now: 399) && h.isHidden, "hide not yet expired")
    check(h.expire(now: 400) && !h.isHidden, "hide expires after 5 min")
    h.hide(.untilReopened, now: 0)
    check(!h.expire(now: 1e9) && h.isHidden && h.remaining(now: 5) == nil, "hide until reopened never expires")
    h.fullscreen = true
    h.showManually()
    check(h.isHidden, "fullscreen keeps it hidden after manual show")
    h.fullscreen = false
    check(!h.isHidden, "shown after leaving fullscreen")
    check(HideOption.allCases.map(\.title) == ["5 分钟", "30 分钟", "1 小时", "直到我再打开"]
          && HideOption.oneHour.duration == 3600 && HideOption.untilReopened.duration == nil, "hide options")
}

// MARK: v0.4 away summary
do {
    let label: (String) -> String? = { ["hug": "抱抱", "kiss": "亲亲"][$0] }
    check(AwaySummary.build([], stickerLabel: label) == nil, "away summary empty → nil")
    check(AwaySummary.build([.poke(from: .lulu, ts: 1)], me: .lulu, stickerLabel: label) == nil, "away summary ignores my own messages")
    let msgs: [Message] = [
        .text("在吗", from: .lumei, ts: 1), .poke(from: .lumei, ts: 2), .sticker("hug", from: .lumei, ts: 3),
        .visit(from: .lumei, ts: 4), .poke(from: .lumei, ts: 5), .text("想你啦", from: .lumei, ts: 6),
        Message(from: .lumei, kind: .unknown("voice"), ts: 7), .sticker("kiss", from: .lumei, ts: 8), .sticker("hug", from: .lumei, ts: 9),
    ]
    let s = AwaySummary.build(msgs, me: .lulu, stickerLabel: label)!
    check(s.total == 9 && s.pokes == 2 && s.texts == 2 && s.visits == 1 && s.unknown == 1, "away summary counts")
    check(s.stickers.map(\.id) == ["hug", "kiss"] && s.stickers[0].count == 2, "away summary stickers grouped in first-seen order")
    check(s.lines == ["❤️ 爱心 ×2", "🤗 抱抱 ×2", "😘 亲亲", "💬 2 条消息", "🏃 来找过你 1 次", "✨ 1 条新版本消息"], "away summary lines: \(s.lines)")
    check(s.latestText == "想你啦", "away summary latest text")
    check(AwaySummary.build([.poke(from: .lumei, ts: 1)], stickerLabel: label)!.lines == ["❤️ 爱心"], "single poke has no ×1")
    let many = ["a", "b", "c", "d", "d", "e"].enumerated().map { Message.sticker($1, from: .lumei, ts: Int64($0)) }
    let ms = AwaySummary.build(many, stickerLabel: { _ in nil })!
    check(ms.lines.count == 4 && ms.lines.last == "🧸 还有 3 个表情" && ms.lines[0] == "🧸 表情", "away summary collapses extra stickers: \(ms.lines)")
}

// MARK: v0.4 history timeline
do {
    let sorted = (0..<10).map { Message(id: String(format: "-%02d", $0), from: $0 % 2 == 0 ? .lulu : .lumei, kind: .text, text: "\($0)", ts: Int64($0 / 2)) }
    let p1 = HistoryTimeline.page(sorted, limit: 4)
    check(p1.messages.map(\.id) == ["-06", "-07", "-08", "-09"] && p1.hasMore, "history page: newest first page")
    let p2 = HistoryTimeline.page(sorted, limit: 4, before: p1.messages.first)
    check(p2.messages.map(\.id) == ["-02", "-03", "-04", "-05"] && p2.hasMore, "history page: older page (ts ties by id)")
    let p3 = HistoryTimeline.page(sorted, limit: 4, before: p2.messages.first)
    check(p3.messages.map(\.id) == ["-00", "-01"] && !p3.hasMore, "history page: last page")
    check(HistoryTimeline.page([], limit: 4).messages.isEmpty && !HistoryTimeline.page([], limit: 4).hasMore, "history page: empty")
    check(HistoryTimeline.page(sorted, limit: 200).messages.count == 10 && !HistoryTimeline.page(sorted, limit: 200).hasMore, "history page: all fits")

    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    let now = cal.date(from: DateComponents(year: 2026, month: 9, day: 28, hour: 10))!
    func at(_ d: Int, _ h: Int, y: Int = 2026, mo: Int = 9) -> Int64 {
        Int64(cal.date(from: DateComponents(year: y, month: mo, day: d, hour: h))!.timeIntervalSince1970 * 1000)
    }
    check(HistoryTimeline.dayLabel(Date(timeIntervalSince1970: Double(at(28, 1)) / 1000), now: now, calendar: cal) == "今天", "day label today")
    check(HistoryTimeline.dayLabel(Date(timeIntervalSince1970: Double(at(27, 23)) / 1000), now: now, calendar: cal) == "昨天", "day label yesterday")
    check(HistoryTimeline.dayLabel(Date(timeIntervalSince1970: Double(at(26, 9)) / 1000), now: now, calendar: cal) == "9月26日", "day label date")
    check(HistoryTimeline.dayLabel(Date(timeIntervalSince1970: Double(at(3, 9, y: 2025, mo: 12)) / 1000), now: now, calendar: cal) == "2025年12月3日", "day label other year")
    check(HistoryTimeline.timeLabel(at(26, 9) + 5 * 60_000, calendar: cal) == "09:05", "time label")
    let dayMsgs = [at(26, 9), at(26, 20), at(27, 8), at(28, 9), at(28, 9) + 1].enumerated().map {
        Message(id: "-d\($0)", from: .lulu, kind: .poke, ts: $1)
    }
    let rows = HistoryTimeline.rows(dayMsgs, now: now, calendar: cal)
    let shape = rows.map { r -> String in if case .day(let l, _) = r { return "[\(l)]" }; if case .message(let m) = r { return m.id }; return "?" }
    check(shape == ["[9月26日]", "-d0", "-d1", "[昨天]", "-d2", "[今天]", "-d3", "-d4"], "history rows with day separators: \(shape)")
    check(Set(rows.map(\.id)).count == rows.count, "history row ids unique")

    // HistoryStore.page reads from disk, and picks up appends made after the first read.
    let pdir = tmp.appendingPathComponent("page-\(UUID().uuidString)")
    let ph = HistoryStore(directory: pdir)
    ph.merge(sorted)
    let page = ph.page(limit: 3)
    check(page.messages.map(\.id) == ["-07", "-08", "-09"] && page.hasMore, "HistoryStore.page newest")
    ph.append(Message(id: "-10", from: .lumei, kind: .poke, ts: 99))
    check(HistoryStore(directory: pdir).page(limit: 2).messages.map(\.id) == ["-09", "-10"], "HistoryStore.page sees new appends")
    check(ph.page(limit: 2).messages.map(\.id) == ["-09", "-10"], "HistoryStore.page cache invalidated on append")
    check(ph.page(limit: 50, before: ph.page(limit: 2).messages.first).messages.count == 9, "HistoryStore.page older")
}

// MARK: v0.5 sounds
do {
    // Manifest: a string or a list per event; junk dropped; missing files left out.
    let json = #"{"poke": "p.m4a", "hug": ["h1.m4a", "h2.m4a", "h1.m4a", ""], "bgm": ["b.m4a"], "bad": 3, "empty": [], "kiss": ["gone.m4a"]}"#
    let man = SoundManifest(entries: SoundManifest.parse(json.data(using: .utf8)!))
    check(man.files(for: "poke") == ["p.m4a"], "sound manifest: string value")
    check(man.files(for: "hug") == ["h1.m4a", "h2.m4a"], "sound manifest: array, duplicates / empty dropped")
    check(man.entries["bad"] == nil && man.entries["empty"] == nil, "sound manifest: junk keys omitted")
    check(man.files(for: "click").isEmpty, "sound manifest: absent event = no files")
    check(SoundManifest.parse("not json".data(using: .utf8)!).isEmpty && SoundManifest.parse("[]".data(using: .utf8)!).isEmpty, "sound manifest: bad file = empty")
    check(SoundManifest(url: tmp.appendingPathComponent("nope/sounds.json")).entries.isEmpty, "sound manifest: missing file = empty")
    let r = man.resolved { $0 != "gone.m4a" && $0 != "h2.m4a" }
    check(r.manifest.files(for: "kiss").isEmpty && r.manifest.entries["kiss"] == nil, "sound manifest: all files missing → event skipped")
    check(r.manifest.files(for: "hug") == ["h1.m4a"], "sound manifest: missing file dropped from pool")
    check(r.missing == ["hug: h2.m4a", "kiss: gone.m4a"], "sound manifest: missing listed \(r.missing)")
    check(SoundEvent.allCases.count == 16 && SoundEvent(rawValue: "awaySummary") == .awaySummary && SoundEvent(rawValue: "notHome") == .notHome, "sound events")

    // Selection: random, no immediate repeat, per event.
    var picker = SoundPicker()
    var rng = SeededRandom(seed: 7)
    var prev: String?
    var seen = Set<String>()
    var repeated = false
    for _ in 0..<60 {
        let f = picker.pick("hug", from: ["a", "b", "c"], using: &rng)!
        if f == prev { repeated = true }
        prev = f
        seen.insert(f)
    }
    check(!repeated && seen == ["a", "b", "c"], "sound pick: no immediate repeat, all used")
    check((0..<5).allSatisfy { _ in picker.pick("poke", from: ["only"], using: &rng) == "only" }, "sound pick: single file repeats")
    check(picker.pick("click", from: [], using: &rng) == nil, "sound pick: empty pool")
    // Memory is per event: picking "kiss" doesn't change what "hug" avoids.
    var p2 = SoundPicker()
    _ = p2.pick("hug", from: ["a"], using: &rng)
    _ = p2.pick("kiss", from: ["b"], using: &rng)
    check((0..<20).allSatisfy { _ in var q = p2; return q.pick("hug", from: ["a", "b"], using: &rng) == "b" }, "sound pick: per-event memory")

    // Throttle: same event not within 0.3 s; other events independent.
    var g = SoundGate(enabled: true)
    check(g.decide("poke", now: 10) == .play, "gate: first play")
    check(g.decide("poke", now: 10.2) == .throttled, "gate: throttled within 0.3 s")
    check(g.decide("hug", now: 10.2) == .play, "gate: other event not throttled")
    check(g.decide("poke", now: 10.31) == .play, "gate: plays again after 0.3 s")
    check(g.decide("poke", now: 10.5) == .throttled, "gate: throttle measured from the last start")

    // Mute and hidden.
    g.enabled = false
    check(g.decide("click", now: 20) == .muted && !g.allowsBGM, "gate: muted")
    g.enabled = true
    g.hidden = true
    check(g.decide("click", now: 21) == .hidden && g.decide("awaySummary", now: 21) == .hidden && !g.allowsBGM, "gate: nothing while hidden")
    g.hidden = false
    check(g.decide("click", now: 22) == .play && g.allowsBGM, "gate: plays when shown again")
    // Shown again: only the away card's sound while the batch is replayed.
    g.beginAwayOnly(now: 30, duration: 10)
    check(g.decide("arrive", now: 30.1) == .awayOnly && g.decide("bubble", now: 30.2) == .awayOnly, "gate: away replay is quiet")
    check(g.decide("awaySummary", now: 30.5) == .play, "gate: away card sound plays")
    check(g.decide("hug", now: 41) == .play && g.awayOnlyUntil == nil, "gate: away-only expires")
    g.beginAwayOnly(now: 50, duration: 10)
    g.endAwayOnly()
    check(g.decide("bubble", now: 50.5) == .play, "gate: away-only ended early")
    check(SoundGate().enabled == SoundDefaults.enabled, "gate default = SoundDefaults.enabled")

    // Couple / sticker mapping.
    check(SoundEvent.forCouple("hug_sit") == .hug && SoundEvent.forCouple("kiss") == .kiss && SoundEvent.forCouple("nuzzle") == .nuzzle, "couple sound")
    check(SoundEvent.forCouple("angry") == .angry && SoundEvent.forCouple("dance_q") == .happy && SoundEvent.forCouple(nil) == .happy, "couple sound fallback")
    check(SoundEvent.forSticker("cry") == .cry && SoundEvent.forSticker("celebrate") == .happy && SoundEvent.forSticker("hug") == nil && SoundEvent.forSticker(nil) == nil, "sticker sound")
    check(SoundEvent.forCouple("sleep") == .doze && SoundEvent.forCouple("cuddle_bed") == .nuzzle && SoundEvent.forCouple("lean") == .nuzzle
          && SoundEvent.forCouple("sniff") == .nuzzle && SoundEvent.forCouple("comfort") == .hug && SoundEvent.forCouple("hug_bed") == .hug
          && SoundEvent.forCouple("coldwar") == .angry && SoundEvent.forCouple("shout") == .angry && SoundEvent.forCouple("bite") == .poke
          && SoundEvent.forCouple("makeup") == .happy, "v0.9 couple category sounds")
    // Clip-bound sound replaces the category sound; reaction sounds still win; sticker sound is after the clip's.
    check(SoundEvent.meetingKeys(reaction: [], clipSound: "hug_missyou", fallback: [], couple: "hug_sit") == ["hug_missyou", "hug"], "meeting keys: clip sound before category")
    check(SoundEvent.meetingKeys(reaction: ["x"], clipSound: "hug_missyou", fallback: ["cry"], couple: "comfort") == ["x", "hug_missyou", "cry", "hug"], "meeting keys: reaction, clip, sticker, category")
    check(SoundEvent.meetingKeys(reaction: [], clipSound: nil, fallback: [], couple: nil) == ["happy"], "meeting keys: no clip → happy")
    do {
        // first key with files wins: a clip sound whose files are missing falls through to the category sound
        let m = SoundManifest(entries: ["hug": ["h.m4a"], "hug_missyou": ["s06.m4a"]])
        let keys = SoundEvent.meetingKeys(reaction: [], clipSound: "hug_missyou", fallback: [], couple: "hug_sit")
        check(keys.first { !m.files(for: $0, visitor: .lumei).isEmpty } == "hug_missyou", "meeting keys: clip sound plays")
        let gone = m.resolved { $0 != "s06.m4a" }.manifest
        check(keys.first { !gone.files(for: $0, visitor: .lumei).isEmpty } == "hug", "meeting keys: missing clip sound → category")
    }
    // Character-specific voice lines (v0.9): {"file", "visitor"} entries.
    do {
        let j = #"{"arrive": ["a.m4a", {"file": "s01.m4a", "visitor": "lulu"}, {"file": "s02.m4a", "visitor": "lulu"}, {"file": "z.m4a", "visitor": "robot"}, {"visitor": "lulu"}, 5],"# +
                #" "goVisit": {"file": "s01.m4a", "visitor": "lulu"}, "plain": "p.m4a", "hug": ["h.m4a", {"file": "h.m4a", "visitor": "lumei"}]}"#
        let man = SoundManifest(url: { let u = tmp.appendingPathComponent("sf-\(UUID().uuidString).json"); try? j.data(using: .utf8)!.write(to: u); return u }())
        check(man.files(for: "arrive") == ["a.m4a", "s01.m4a", "s02.m4a", "z.m4a"], "voice filter: all files kept in entries (junk dropped)")
        check(man.files(for: "arrive", visitor: .lulu) == ["a.m4a", "s01.m4a", "s02.m4a", "z.m4a"], "voice filter: lulu gets the lulu lines")
        check(man.files(for: "arrive", visitor: .lumei) == ["a.m4a", "z.m4a"], "voice filter: lumei only gets neutral files (bad visitor value = neutral)")
        check(man.files(for: "arrive", visitor: nil) == ["a.m4a", "z.m4a"], "voice filter: unknown character = neutral only")
        check(man.files(for: "goVisit", visitor: .lumei).isEmpty && man.files(for: "goVisit", visitor: .lulu) == ["s01.m4a"], "voice filter: single object value; none for the other character")
        check(man.files(for: "plain", visitor: .lumei) == ["p.m4a"], "voice filter: plain string = neutral")
        check(man.files(for: "hug", visitor: .lumei) == ["h.m4a"], "voice filter: first mention of a file decides")
        // Old manifests (plain names only) parse exactly as before.
        let old = SoundManifest.parseFull(#"{"poke": "p.m4a", "hug": ["h1.m4a", "h2.m4a"]}"#.data(using: .utf8)!)
        check(old.only.isEmpty && old.entries == ["poke": ["p.m4a"], "hug": ["h1.m4a", "h2.m4a"]]
              && SoundManifest.parse(#"{"poke": "p.m4a"}"#.data(using: .utf8)!) == ["poke": ["p.m4a"]], "voice filter: old manifest unchanged")
        // Filters survive resolving; a filtered file whose file is missing is dropped with its filter.
        let r2 = man.resolved { $0 != "s02.m4a" }
        check(r2.manifest.files(for: "arrive", visitor: .lulu) == ["a.m4a", "s01.m4a", "z.m4a"] && r2.manifest.files(for: "arrive", visitor: .lumei) == ["a.m4a", "z.m4a"]
              && r2.missing.contains("arrive: s02.m4a"), "voice filter: kept through resolved()")
        // The shipped manifest: S01 / S02 are lulu-only, on arrive, and goVisit / goBack too.
        let shippedSounds = SoundManifest(url: URL(fileURLWithPath: "assets/sounds.json"))
        if !shippedSounds.entries.isEmpty {
            let arriveLumei = shippedSounds.files(for: "arrive", visitor: .lumei)
            let arriveLulu = shippedSounds.files(for: "arrive", visitor: .lulu)
            check(arriveLulu.contains("v4/S01.m4a") && arriveLulu.contains("v4/S02.m4a") && !arriveLumei.contains("v4/S01.m4a") && !arriveLumei.contains("v4/S02.m4a") && !arriveLumei.isEmpty,
                  "shipped sounds: arrive S01 / S02 only for a lulu visitor")
            check(shippedSounds.files(for: "goVisit", visitor: .lulu) == ["v4/S01.m4a", "v6/govisit_V11.m4a", "v6/govisit_V12.m4a"] && shippedSounds.files(for: "goVisit", visitor: .lumei) == ["v6/govisit_V17.m4a"]
                  && shippedSounds.files(for: "goBack", visitor: .lulu).isEmpty && shippedSounds.files(for: "goBack", visitor: .lumei).isEmpty,
                  "shipped sounds: goVisit lines per character (噜噜 3, 噜妹 1); no goBack line (老公你回来啦 is 噜妹 greeting a visiting 噜噜, not my pet coming home)")
            check(shippedSounds.files(for: "poke").contains("v4/S03.m4a") && shippedSounds.files(for: "hug").contains("v4/S06.m4a") && shippedSounds.files(for: "cry").contains("v4/S08.m4a")
                  && shippedSounds.files(for: "angry").contains("v4/S10.m4a") && shippedSounds.files(for: "doze").contains("v4/S38.m4a") && shippedSounds.files(for: "doze").contains("v4/S39.m4a"),
                  "shipped sounds: category additions")
            check(shippedSounds.files(for: "angry_hmph") == ["v4/S10.m4a"]
                  && shippedSounds.files(for: "hug_missyou") == ["v4/S06.m4a"] && shippedSounds.files(for: "comfort_missyou") == ["v4/S06.m4a"], "shipped sounds: pair sounds")
            let all = shippedSounds.entries.values.flatMap { $0 }
            check(all.allSatisfy { FileManager.default.fileExists(atPath: "assets/sounds/" + $0) }, "shipped sounds: every file exists")
        }
    }
    check(SoundDefaults.presetIndex(for: 0.25) == 0 && SoundDefaults.presetIndex(for: 0.55) == 1 && SoundDefaults.presetIndex(for: 1) == 2, "volume preset index")

    // reactions.json "sound" (additive; layered sticker → kind → *).
    let rt = ReactionTable(entries: ReactionTable.parse(#"{"*": {"couple": "hug", "sound": "happy"}, "cry": {"sound": ["cry", "sob"]}, "angry": {"couple": "angry"}}"#.data(using: .utf8)!))
    check(rt.reaction(kind: .sticker, stickerId: "cry")?.sounds == ["cry", "sob"], "reaction sound pool")
    check(rt.reaction(kind: .sticker, stickerId: "cry")?.couples == ["hug"], "reaction sound-only entry keeps default couple")
    check(rt.reaction(kind: .sticker, stickerId: "angry")?.sounds == ["happy"], "reaction sound falls back to *")
    check(ReactionTable(entries: ReactionTable.parse(#"{"x": {"couple": "hug"}}"#.data(using: .utf8)!)).reaction(kind: .text, stickerId: nil) == nil
          && Reaction(couple: "hug").sounds.isEmpty, "reaction without sound")

    // Settings keys: defaults, round trip, clamping.
    let ss = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ss.soundEnabled == SoundDefaults.enabled && ss.soundVolume == 0.25 && !ss.bgmEnabled, "sound prefs defaults (on, 小, no bgm)")
    ss.soundEnabled = false
    ss.soundVolume = 0.8
    ss.bgmEnabled = true
    check(!ss.soundEnabled && abs(ss.soundVolume - 0.8) < 0.0001 && ss.bgmEnabled, "sound prefs round trip")
    ss.soundVolume = 3
    check(ss.soundVolume == 1, "sound volume clamped")
    ss.wipe()
}

// MARK: v0.5 message field `outfit` (optional, additive)
do {
    let sent = Message(from: .lulu, kind: .text, text: "嗨", ts: 8, outfit: "bear")
    let wire = try JSONSerialization.jsonObject(with: sent.firebasePayload()) as! [String: Any]
    check(Set(wire.keys) == ["from", "kind", "text", "ts", "v", "outfit"] && wire["outfit"] as? String == "bear", "outfit sent on the wire")
    let back = Message.decode(firebaseKey: "-Out", value: wire)
    check(back?.outfit == "bear" && back?.extra.isEmpty == true, "outfit decodes into its field, not extra")
    let local = try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(sent))
    check(local == sent && local.outfit == "bear", "outfit local (history) round-trip")
    let old = Message.decode(firebaseKey: "-Old", value: ["from": "lumei", "kind": "poke", "ts": 9] as [String: Any])
    check(old != nil && old?.outfit == nil, "missing outfit = nil (older sender)")
    let odd = Message.decode(firebaseKey: "-Odd", value: ["from": "lumei", "kind": "poke", "ts": 9, "outfit": 42] as [String: Any])
    check(odd != nil && odd?.outfit == nil, "non-string outfit tolerated")
    // Receiver: the sender's outfit if we have it, else the partner's preferred outfit.
    let have = ["lace", "maid", "angel"]
    check(OutfitRules.visitorOutfit(requested: "maid", available: have, fallback: "lace") == "maid", "visitor wears the sender's outfit")
    check(OutfitRules.visitorOutfit(requested: "bow", available: have, fallback: "lace") == "lace", "unknown sender outfit falls back to preferred")
    check(OutfitRules.visitorOutfit(requested: nil, available: have, fallback: "lace") == "lace", "no sender outfit: preferred")
} catch { check(false, "outfit field \(error)") }

// MARK: v0.6 送信串门: message field `trip` + PetLocation
do {
    let sent = Message(from: .lulu, kind: .poke, ts: 5, trip: Message.tripDeliver)
    let wire = try JSONSerialization.jsonObject(with: sent.firebasePayload()) as! [String: Any]
    check(wire["trip"] as? String == "deliver", "trip sent on the wire")
    let back = Message.decode(firebaseKey: "-T", value: wire)
    check(back?.trip == "deliver" && back?.extra.isEmpty == true && back?.isDeliveryTrip == true, "trip decodes into its field")
    check(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(sent)) == sent, "trip history round-trip")
    let old = Message.decode(firebaseKey: "-O", value: ["from": "lumei", "kind": "text", "text": "x", "ts": 9] as [String: Any])
    check(old?.trip == nil && old?.isDeliveryTrip == true, "missing trip (older sender) = deliver")
    check(Message(from: .lumei, kind: .text, ts: 1, trip: "local").isDeliveryTrip == false
          && Message(from: .lumei, kind: .text, ts: 1, trip: "teleport").isDeliveryTrip == true, "local / unknown trip values")
    let plain = try JSONSerialization.jsonObject(with: Message.poke(from: .lulu, ts: 3).firebasePayload()) as! [String: Any]
    check(plain["trip"] == nil, "no trip field unless set")
} catch { check(false, "trip field \(error)") }
check(Visits.deliveryAway(for: .poke) == 10 && Visits.deliveryAway(for: .text) == 12 && Visits.deliveryAway(for: .sticker) == 12
      && Visits.deliveryAway(for: .visit) == 10, "delivery away times")
check(Visits.resolveCollision(partnerTs: 100, myTs: 100, partner: .lulu) == .partner
      && Visits.resolveCollision(partnerTs: 100, myTs: 100, partner: .lumei) == .me, "collision: same ms, 噜噜 goes first")
check(Visits.resolveCollision(partnerTs: 99, myTs: 100, partner: .lumei) == .partner
      && Visits.resolveCollision(partnerTs: 101, myTs: 100, partner: .lulu) == .me, "collision: earlier ts goes first")
do {
    // Plain delivery: home → leaving → away → returning → home.
    var p = PetLocation()
    check(p.planSend(kind: .sticker, now: 0, visitorHere: false, reachable: true) == .deliver(away: 12) && p.place == .leaving, "send: deliver")
    p.sent(ts: 1000)
    check(p.tripTs == 1000, "send: trip ts recorded")
    p.reachedAway(now: 2)
    check(p.place == .away && p.awayRemaining(now: 2) == 12, "away for 12 s")
    // Rule 3: rapid sends while away extend to max(remaining, new).
    check(p.planSend(kind: .poke, now: 5, visitorHere: false, reachable: true) == .extendAway(away: 10) && p.awayRemaining(now: 5) == 10,
          "send while away: extend to max(9 left, 10)")
    check(p.planSend(kind: .poke, now: 5.5, visitorHere: false, reachable: true) == .extendAway(away: 10) && p.awayRemaining(now: 5.5) == 10, "again")
    check(p.planSend(kind: .text, now: 6, visitorHere: false, reachable: false) == .extendAway(away: 12) && p.awayRemaining(now: 6) == 12,
          "send while away: longer text extends (presence ignored)")
    p.sent(ts: 2000)
    check(p.tripTs == 1000, "later sends don't change the trip's ts")
    // Partner message while away: queued for the card (their later trip loses; local never collides).
    check(p.incoming(Message(from: .lumei, kind: .text, ts: 1500)) == .collision, "incoming delivery (old client, no trip) while away → collision")
    check(p.incoming(Message(from: .lumei, kind: .text, ts: 500, trip: "local")) == .queueForCard, "incoming local while away → card, no collision")
    check(p.incoming(Message(from: .lumei, kind: .text, ts: 500, trip: "deliver")) == .collision, "explicit deliver → collision")
    var dancing = p
    dancing.beginCollision(.me)
    check(dancing.incoming(Message(from: .lumei, kind: .text, ts: 1)) == .queueForCard
          && dancing.planSend(kind: .poke, now: 5, visitorHere: false, reachable: true) == .sendOnly, "during a dance: incoming → card, sends only send")
    dancing.setReturn(at: 50)
    check(dancing.awayRemaining(now: 20) == 30, "dance sets the return time while away")
    dancing.endCollision()
    check(dancing.collision == nil && dancing.incoming(Message(from: .lumei, kind: .text, ts: 1)) == .collision, "dance ended")
    p.startReturn()
    check(p.place == .returning && p.incoming(Message(from: .lumei, kind: .text, ts: 1, trip: "local")) == .queueForCard
          && p.incoming(Message(from: .lumei, kind: .text, ts: 1)) == .holdUntilHome, "returning: local → card, delivery → visitor at home")
    p.arrivedHome()
    check(p.place == .home && p.tripTs == nil && p.incoming(Message(from: .lumei, kind: .poke, ts: 1)) == .showVisitor,
          "after coming home: no collision, normal visitor")
}
do {
    // Leaving (not yet off screen): extensions raise awayFor, then count from the moment it's off screen.
    var p = PetLocation()
    _ = p.planSend(kind: .poke, now: 0, visitorHere: false, reachable: true)
    check(p.planSend(kind: .sticker, now: 0.5, visitorHere: false, reachable: true) == .extendAway(away: 12), "send while leaving: extend")
    p.reachedAway(now: 2)
    check(p.awayRemaining(now: 2) == 12, "leaving extension applies once away")
    // Winner's dance while still leaving: the fixed return time applies once off screen.
    var w = PetLocation()
    _ = w.planSend(kind: .poke, now: 0, visitorHere: false, reachable: true)
    w.sent(ts: 10)
    w.beginCollision(.me)
    w.setReturn(at: 13)
    w.reachedAway(now: 1.5)
    check(w.awayRemaining(now: 1.5) == 11.5, "winner: back 12 s after the collision, not awayFor after leaving")
    // Loser's dance: home, then off again together with the visitor.
    var l = PetLocation()
    _ = l.planSend(kind: .text, now: 0, visitorHere: false, reachable: true)
    l.sent(ts: 20)
    l.beginCollision(.partner)
    l.startReturn()
    l.arrivedHome()
    check(l.collision == .partner && l.place == .home, "loser: home again, dance still on")
    l.leaveAgain(away: Visits.collisionLoserAway)
    l.reachedAway(now: 10)
    check(l.place == .away && l.awayRemaining(now: 10) == 12, "loser: away 12 s at the winner's")
}
do {
    // Rule 4 / rule 2 / cooldown.
    var p = PetLocation()
    check(p.planSend(kind: .text, now: 0, visitorHere: true, reachable: true) == .localMeeting && p.place == .home, "visitor here: local meeting, stays home")
    check(p.planSend(kind: .visit, now: 1, visitorHere: true, reachable: true) == .localMeeting, "去找TA with visitor here: local meeting")
    check(p.planSend(kind: .visit, now: 5, visitorHere: false, reachable: true) == .coolingDown(remaining: 6), "去找TA cooldown")
    check(p.planSend(kind: .poke, now: 5, visitorHere: false, reachable: false) == .bounce(send: false) && p.bouncing, "offline poke: bounce, not sent")
    check(p.planSend(kind: .sticker, now: 5.2, visitorHere: false, reachable: false) == .bounce(send: true) && p.place == .leaving,
          "offline sticker during the bounce: sent, no new run")
    check(p.incoming(Message(from: .lumei, kind: .poke, ts: 1)) == .holdUntilHome, "incoming during a bounce: meet at home")
    p.reachedAway(now: 6)
    check(p.place == .leaving, "a bounce never goes away")
    p.startReturn()
    p.arrivedHome()
    check(p.planSend(kind: .text, now: 7, visitorHere: false, reachable: false) == .bounce(send: true), "offline text: bounce, sent")
    p.arrivedHome()
    check(p.planSend(kind: .poke, now: 8, visitorHere: false, reachable: true) == .deliver(away: 10), "pokes never cool down")
    p.arrivedHome()
    check(p.planSend(kind: .poke, now: 8.1, visitorHere: false, reachable: true) == .deliver(away: 10), "…even twice")
    p.arrivedHome()
    check(p.planSend(kind: .visit, now: 11.5, visitorHere: false, reachable: true) == .deliver(away: 10), "去找TA after the cooldown")
    p.startReturn()
    check(p.planSend(kind: .poke, now: 12, visitorHere: false, reachable: true) == .deliver(away: 10) && p.place == .leaving,
          "send while returning: turn around and deliver")
}
do {
    // Both sides at once: 噜噜 (A) and 噜妹 (B) each start a delivery; each receives the other's while out,
    // and each builds its plan from the same two messages.
    func simulate(aTs: Int64, bTs: Int64) -> (Visits.CollisionPlan?, Visits.CollisionPlan?) {
        var a = PetLocation(), b = PetLocation()
        let ma = Message(id: "A", from: .lulu, kind: .sticker, stickerId: "hug", ts: aTs, trip: "deliver")
        let mb = Message(id: "B", from: .lumei, kind: .poke, ts: bTs, trip: "deliver")
        _ = a.planSend(kind: .sticker, now: 0, visitorHere: false, reachable: true); a.sent(ts: aTs)
        _ = b.planSend(kind: .poke, now: 0, visitorHere: false, reachable: true); b.sent(ts: bTs)
        let pa = a.incoming(mb) == .collision ? Visits.collisionPlan(mine: ma, theirs: mb, me: .lulu) : nil
        let pb = b.incoming(ma) == .collision ? Visits.collisionPlan(mine: mb, theirs: ma, me: .lumei) : nil
        return (pa, pb)
    }
    let ma = Message(id: "A", from: .lulu, kind: .sticker, stickerId: "hug", ts: 500, trip: "deliver")
    let loserSteps: (Message) -> [Visits.CollisionStep] = { theirs in
        [.turnBack, .hostVisitor(theirs), .dwell(4), .leaveTogether, .stayAway(12), .comeHome, .showPinned(theirs)]
    }
    let same = simulate(aTs: 500, bTs: 500)
    check(same.0?.winner == .me && same.1?.winner == .partner, "same ms: 噜噜 goes first on both sides")
    check(same.0?.steps == [.stayAwayFor(12), .comeHomeWithVisitor(Message(id: "B", from: .lumei, kind: .poke, ts: 500, trip: "deliver"))],
          "winner plan: stay away, come home with the loser's pet (meeting #2)")
    check(same.1?.steps == loserSteps(ma), "loser plan: turn back, meeting #1, dwell 4 s, leave together, away 12 s, home, pinned")
    let bFirst = simulate(aTs: 501, bTs: 500)
    check(bFirst.0?.winner == .partner && bFirst.1?.winner == .me, "噜妹 earlier: 噜妹 wins on both sides")
    check(bFirst.0?.steps.first == .turnBack && bFirst.1?.steps.first == .stayAwayFor(12), "噜妹 earlier: 噜噜 turns back")
    let aFirst = simulate(aTs: 500, bTs: 900)
    check(aFirst.0?.winner == .me && aFirst.1?.winner == .partner, "噜噜 earlier: 噜噜 wins")
    // Exactly one side loses in every case: never two absent hosts, never two visitors.
    for (x, y) in [(1, 1), (1, 2), (2, 1), (7, 3)] as [(Int64, Int64)] {
        let r = simulate(aTs: x, bTs: y)
        check(r.0 != nil && r.1 != nil && (r.0!.winner == .me) != (r.1!.winner == .me), "exactly one winner (\(x), \(y))")
    }
    // Plans don't depend on which message is called "mine": 噜妹's view of the tie.
    check(Visits.collisionPlan(mine: Message(from: .lumei, kind: .text, ts: 7), theirs: Message(from: .lulu, kind: .text, ts: 7), me: .lumei).winner == .partner
          && Visits.collisionPlan(mine: Message(from: .lulu, kind: .text, ts: 7), theirs: Message(from: .lumei, kind: .text, ts: 7), me: .lulu).winner == .me,
          "tie from both roles' points of view")
}

// MARK: v0.5 seasonal outfits
do {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    func day(_ y: Int, _ m: Int, _ d: Int, hour: Int = 12) -> Date { cal.date(from: DateComponents(year: y, month: m, day: d, hour: hour))! }
    let sf = OutfitSeason.springFestival, xmas = OutfitSeason.christmas
    // 2026 春节 = Feb 17: Feb 2 … Mar 4 inclusive.
    check(sf.contains(day(2026, 2, 17), calendar: cal) && sf.contains(day(2026, 2, 2, hour: 0), calendar: cal) && sf.contains(day(2026, 3, 4, hour: 23), calendar: cal),
          "spring festival window 2026 (inside)")
    check(!sf.contains(day(2026, 2, 1, hour: 23), calendar: cal) && !sf.contains(day(2026, 3, 5, hour: 0), calendar: cal), "spring festival window 2026 (edges)")
    // 2028 春节 = Jan 26: Jan 11 … Feb 10.
    check(sf.contains(day(2028, 1, 11), calendar: cal) && !sf.contains(day(2028, 1, 10), calendar: cal) && sf.contains(day(2028, 2, 10), calendar: cal)
          && !sf.contains(day(2028, 2, 11), calendar: cal), "spring festival window 2028")
    check(sf.contains(day(2035, 2, 8), calendar: cal) && !sf.contains(day(2036, 1, 28), calendar: cal) && !sf.contains(day(2026, 9, 28), calendar: cal),
          "spring festival: table years only, not in autumn")
    check(OutfitSeason.chineseNewYear.count == 10 && (2026...2035).allSatisfy { OutfitSeason.chineseNewYear[$0] != nil }, "CNY table 2026-2035")
    check(xmas.contains(day(2026, 12, 1, hour: 0), calendar: cal) && xmas.contains(day(2026, 12, 31, hour: 23), calendar: cal)
          && !xmas.contains(day(2026, 11, 30, hour: 23), calendar: cal) && !xmas.contains(day(2027, 1, 1, hour: 0), calendar: cal), "christmas = December")

    let lulu = ["classic", "bear", "xingshi", "xmastree", "dog"]
    let seasons = ["xingshi": "springFestival", "xmastree": "christmas", "dog": "someday"]
    let autumn = day(2026, 9, 28), cny = day(2027, 2, 6), dec = day(2026, 12, 24)
    check(OutfitRules.eligible(lulu, seasons: seasons, on: autumn, calendar: cal) == ["classic", "bear"], "out of season (and unknown season) not eligible")
    check(OutfitRules.eligible(lulu, seasons: seasons, on: cny, calendar: cal) == ["classic", "bear", "xingshi"], "xingshi eligible at 春节")
    check(OutfitRules.eligible(lulu, seasons: seasons, on: dec, calendar: cal) == ["classic", "bear", "xmastree"], "xmastree eligible in December")
    check(OutfitRules.launchOutfit(lulu, seasons: seasons, on: autumn, calendar: cal) == "classic", "launch: preferred out of season")
    check(OutfitRules.launchOutfit(lulu, seasons: seasons, on: cny, calendar: cal) == "xingshi", "launch: in-season outfit first")
    check(OutfitRules.launchOutfit(lulu, seasons: seasons, on: dec, calendar: cal) == "xmastree", "launch: xmastree in December")
    check(OutfitRules.launchOutfit(["xingshi", "bear"], seasons: seasons, on: autumn, calendar: cal) == "bear", "launch skips an out-of-season first outfit")
    // Pins: kept even out of season; a pin to a removed outfit falls back to the preferred one.
    check(OutfitRules.resolvePin("xingshi", outfits: lulu, seasons: seasons, on: autumn, calendar: cal) == "xingshi", "pinned seasonal outfit kept out of season")
    check(OutfitRules.resolvePin("bow", outfits: ["lace", "maid"], seasons: [:], on: autumn, calendar: cal) == "lace", "pin to removed bow falls back to lace")
    check(OutfitRules.resolvePin(nil, outfits: lulu, seasons: seasons, on: autumn, calendar: cal) == nil, "no pin")
    // Rotation: never the current outfit, never out of season; in-season outfits weigh more.
    var rng = SeededRandom(seed: 7)
    var counts: [String: Int] = [:]
    for _ in 0..<3000 {
        let o = OutfitRules.next(after: "classic", outfits: lulu, seasons: seasons, on: cny, calendar: cal, using: &rng)
        counts[o ?? "nil", default: 0] += 1
    }
    check(Set(counts.keys) == ["bear", "xingshi"], "rotation: eligible others only (\(counts))")
    check((counts["xingshi"] ?? 0) > 3 * (counts["bear"] ?? 0) - 300, "rotation: in-season outfit weighted \(OutfitRules.seasonalWeight)x (\(counts))")
    var autumnPicks = Set<String>()
    for _ in 0..<200 { autumnPicks.insert(OutfitRules.next(after: "bear", outfits: lulu, seasons: seasons, on: autumn, calendar: cal, using: &rng) ?? "nil") }
    check(autumnPicks == ["classic"], "rotation out of season: \(autumnPicks)")
    check(OutfitRules.next(after: "lace", outfits: ["lace"], seasons: [:], on: autumn, calendar: cal, using: &rng) == nil, "rotation: nothing else to wear")
    // A pinned out-of-season outfit being worn: rotation (if unpinned) moves to an eligible one.
    check(OutfitRules.next(after: "xingshi", outfits: lulu, seasons: seasons, on: autumn, calendar: cal, using: &rng).map { ["classic", "bear"].contains($0) } == true,
          "rotation from an out-of-season outfit")
    // outfits.json parsing (tolerant).
    let idx = Data(#"{"xingshi":{"season":"springFestival","label":"醒狮新年"},"bear":{"label":"小熊"},"bad":3,"odd":{"season":5}}"#.utf8)
    check(OutfitIndex.seasons(idx) == ["xingshi": "springFestival"] && OutfitIndex.labels(idx) == ["xingshi": "醒狮新年", "bear": "小熊"], "outfits.json parse")
    check(OutfitIndex.seasons(Data("nope".utf8)).isEmpty && OutfitIndex.seasons(nil).isEmpty, "outfits.json bad / missing")
}

// MARK: v0.5 shipped outfits (Resources/Sprites, from assets/sprites.json)
do {
    let res = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("Resources/Sprites")
    let cat = SpriteCatalog(root: res)
    let lumei = cat.outfits(for: .lumei), lulu = cat.outfits(for: .lulu)
    // v0.28: the trial outfits ("trial": true in outfits.json) of the review batches were promoted to regular outfits
    // (星际宝贝 stitch / 牛仔 cowboy dropped): none is left, and the 「试玩造型」 code (tested on a fixture below) shows nothing.
    func trialOutfits(_ ch: Role) -> Set<String> {
        let data = try? Data(contentsOf: res.appendingPathComponent(ch.rawValue).appendingPathComponent("outfits.json"))
        let obj = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] } ?? [:]
        return Set(obj.compactMap { k, v in (v as? [String: Any])?["trial"] as? Bool == true ? k : nil })
    }
    check(trialOutfits(.lulu).isEmpty && trialOutfits(.lumei).isEmpty && cat.trials(for: .lulu).isEmpty && cat.trials(for: .lumei).isEmpty,
          "no trial outfits left (\(trialOutfits(.lulu).sorted()) \(trialOutfits(.lumei).sorted()))")
    check(lumei.first == "lace" && lulu.first == "classic", "shipped preferred outfits: lace / classic")
    check(lumei.count == 16 && lulu.count == 29 && lumei.count + lulu.count == 45 && !lumei.contains("bow"),
          "shipped outfits: 16 噜妹 (no bow) + 29 噜噜 (\(lumei.count) + \(lulu.count))")
    check(Array(lulu.prefix(11)) == ["classic", "bear", "panda", "bee", "cherry", "xingshi", "pajama", "caishen", "xmastree", "dog", "yellowhat"]
          && Array(lumei.prefix(11)) == ["lace", "xiaoxiang", "maid", "bluedress", "lion", "bonnet", "angel", "pinkbow", "pinkhood", "strawberry", "lilac"],
          "the new outfits come after the existing ones (\(lulu) \(lumei))")
    // Dropped before release (owner's review): 星际宝贝连体衣 (licensed-character look) and 牛仔 (incomplete). Never reuse the ids.
    let fmDropped = FileManager.default
    check(!lulu.contains("stitch") && !lulu.contains("cowboy") && cat.labels(for: .lulu)["stitch"] == nil && cat.labels(for: .lulu)["cowboy"] == nil
          && !fmDropped.fileExists(atPath: res.appendingPathComponent("lulu/stitch").path)
          && !fmDropped.fileExists(atPath: res.appendingPathComponent("lulu/cowboy").path), "stitch / cowboy are not shipped")
    check(cat.seasons(for: .lulu) == ["xingshi": "springFestival", "xmastree": "christmas", "santa": "christmas"]
          && cat.seasons(for: .lumei).isEmpty, "shipped seasons")
    // New outfits batch A (were trial A): every role of each new outfit resolves inside that outfit (missing ones → its own idle), and every
    // clip it can play is drawn in that look — its own costume_<character>_<outfit>_* sources or the listed source GIFs.
    // The one accepted exception, like in every 噜噜 outfit, is the 放个屁 prank clip.
    let trialA: [(Role, String, Set<String>)] = [
        (.lumei, "dotdress", []), (.lumei, "pinkbear", ["lumei_dance_03", "lumei_dance_04"]), (.lumei, "knitset", []),
        (.lumei, "tutu", []), (.lumei, "sunhat", []), (.lulu, "knitset", [])]
    for (ch, o, sources) in trialA {
        let tag = "\(ch.rawValue)/\(o)"
        check((ch == .lumei ? lumei : lulu).contains(o), "batch A: \(tag) is shipped")
        let ownIdle = cat.exactClip(ch, outfit: o, action: .idle)?.frames
        check(ownIdle != nil && Action.base.allSatisfy { cat.exactClip(ch, outfit: o, action: $0) != nil }
              && cat.exactClip(ch, outfit: o, action: .quiet)?.frames.count == 1, "batch A: \(tag) has its own idle / react / happy / quiet")
        for a in Action.allCases {
            let c = cat.clip(ch, outfit: o, action: a)?.frames
            check(c != nil && (cat.exactClip(ch, outfit: o, action: a) != nil || c == ownIdle), "batch A: \(tag) \(a.rawValue) → own clip or own idle")
        }
        check(!cat.namedClips(ch, outfit: o, list: .stay).isEmpty, "batch A: \(tag) has a stay pose of its own")
        let named = ClipList.allCases.flatMap { cat.namedClips(ch, outfit: o, list: $0).map(\.name) }
        let foreign = named.filter { !$0.hasPrefix("costume_\(ch.rawValue)_\(o)_") && !sources.contains($0) && $0 != "lulu_fart_01" }
        check(foreign.isEmpty, "batch A: \(tag) plays no clip drawn in another look (\(foreign))")
    }
    // Trial batch B (噜噜): every role resolves to a clip of the outfit itself — base actions, the missing ones
    // (sleep / run / wave → its own idle), fidgets, stay poses and reaction clips — never another outfit's clip.
    let trialB = ["frogcap", "ninja", "redcoat", "leafhood", "nightcap", "crayfish", "bunnyhat"]
    check(Set(lulu).isSuperset(of: trialB), "batch B outfits built (\(lulu))")
    let clipID = { (c: SpriteClip?) -> String? in c?.frames.first?.deletingLastPathComponent().lastPathComponent }
    for o in trialB {
        let own = Set(["idle", "react", "happy", "quiet", "sleep"].compactMap { a in
            (try? Data(contentsOf: res.appendingPathComponent("lulu/\(o)/\(a)/meta.json")))
                .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["clip"] as? String }
            + ClipList.allCases.flatMap { l in cat.namedClips(.lulu, outfit: o, list: l).compactMap { clipID($0.clip) } })
        let idle = clipID(cat.clip(.lulu, outfit: o, action: .idle))
        check(idle != nil && Action.allCases.allSatisfy { a in clipID(cat.clip(.lulu, outfit: o, action: a)).map(own.contains) == true },
              "\(o): every action resolves to the outfit's own clips")
        check(cat.exactClip(.lulu, outfit: o, action: .react) != nil && cat.exactClip(.lulu, outfit: o, action: .happy) != nil,
              "\(o): react / happy built")
        let foreign = Set(ClipList.allCases.flatMap { l in cat.namedClips(.lulu, outfit: o, list: l).map(\.name) })
            .filter { !$0.hasPrefix("costume_lulu_\(o)_") && $0 != "lulu_fart_01" }
        check(foreign.isEmpty, "\(o): fidgets / stay / reaction clips are its own (only the 放个屁 prank clip is shared) (\(foreign.sorted()))")
    }
    // Every outfit added in v0.28 is role-checked by one of the batch checks (A / B / C, or the strawberry / lilac test below).
    let checkedNew: Set<String> = Set(trialA.map { "\($0.0.rawValue)/\($0.1)" } + trialB.map { "lulu/\($0)" }
        + ["bearwings", "snowscarf", "dino", "hula", "watermelon", "fairy", "robe", "crocbox", "army", "santa"].map { "lulu/\($0)" }
        + ["lumei/strawberry", "lumei/lilac"])
    check(cat.regularOutfits(for: .lulu) == lulu && cat.regularOutfits(for: .lumei) == lumei,
          "SpriteCatalog.regularOutfits (the app's rotation pool) = every outfit")
    let newOutfits = Set(lumei.dropFirst(9).map { "lumei/\($0)" } + lulu.dropFirst(11).map { "lulu/\($0)" })
    check(newOutfits == checkedNew && newOutfits.count == 7 + 18,
          "v0.28 outfits: 7 噜妹 + 18 噜噜, each role-checked (unchecked: \(newOutfits.subtracting(checkedNew).sorted()), missing: \(checkedNew.subtracting(newOutfits).sorted()))")
    check(Set(cat.seasons(for: .lulu).values).allSatisfy { OutfitSeason(rawValue: $0) != nil }, "shipped seasons are known")
    let fm = FileManager.default
    var missing: [String] = []
    for (ch, list) in [(Role.lumei, lumei), (Role.lulu, lulu)] {
        for o in list {
            let clips = Action.allCases.compactMap { cat.clip(ch, outfit: o, action: $0) }
                + ClipList.allCases.flatMap { cat.namedClips(ch, outfit: o, list: $0).map(\.clip) }
            for c in clips { for f in c.frames where !fm.fileExists(atPath: f.path) { missing.append("\(ch.rawValue)/\(o): \(f.lastPathComponent)") } }
        }
    }
    check(missing.isEmpty, "every shipped clip's frames exist (\(missing.prefix(3)))")
    // Partial set: missing actions use the outfit's OWN idle; empty fidgets / stay.
    let own = cat.clip(.lumei, outfit: "pinkhood", action: .idle)?.frames
    check(own != nil && cat.clip(.lumei, outfit: "pinkhood", action: .sleep)?.frames == own && cat.clip(.lumei, outfit: "pinkhood", action: .wave)?.frames == own,
          "partial set falls back to its own idle")
    check(cat.namedClips(.lumei, outfit: "pinkhood", list: .fidgets).isEmpty && cat.namedClips(.lumei, outfit: "pinkhood", list: .stay).isEmpty
          && cat.namedClips(.lumei, outfit: "pinkbow", list: .fidgets).isEmpty, "partial sets: empty fidgets / stay")
    // Trial batch C (噜噜, design/outfits-v2/trial-C): every role resolves inside the outfit itself — the base actions it
    // has, the ones it lacks (sleep / run / wave fall back to its own idle), its fidgets / stay poses / reaction clips — and
    // none of those clips is another outfit's (tasks/lessons.md 2026-12-01: no change of clothes mid-scene). The one
    // allowed exception is the 「放个屁」 clip every 噜噜 outfit carries (allOutfits, like a couple clip).
    let batchC = ["bearwings", "snowscarf", "dino", "hula", "watermelon", "fairy", "robe", "crocbox", "army", "santa"]
    check(Set(batchC).isSubset(of: Set(lulu)), "batch C: all 10 built (\(lulu))")
    check(cat.labels(for: .lulu)["bearwings"] == "小熊翅膀帽" && cat.seasons(for: .lulu)["santa"] == "christmas", "batch C: labels, 圣诞老人 is a christmas outfit")
    func clipIDs(_ c: SpriteClip?) -> Set<String> { Set((c?.frames ?? []).map { $0.deletingLastPathComponent().lastPathComponent }) }
    let everyOutfit: Set<String> = ["lulu_fart_01"]
    func outfitClipIDs(_ ch: Role, _ o: String) -> Set<String> {
        var ids = Set<String>()
        for a in Action.allCases { ids.formUnion(clipIDs(cat.clip(ch, outfit: o, action: a))) }
        ids.formUnion(clipIDs(cat.exactClip(ch, outfit: o, action: .quiet)))
        for l in ClipList.allCases { for n in cat.namedClips(ch, outfit: o, list: l) where !everyOutfit.contains(n.name) { ids.formUnion(clipIDs(n.clip)) } }
        return ids
    }
    for o in batchC {
        let idle = cat.exactClip(.lulu, outfit: o, action: .idle)
        check(idle != nil && cat.exactClip(.lulu, outfit: o, action: .react) != nil && cat.exactClip(.lulu, outfit: o, action: .happy) != nil
              && cat.exactClip(.lulu, outfit: o, action: .quiet)?.frames.count == 1, "\(o): idle / react / happy / quiet built")
        for a in [Action.sleep, .run, .wave] where cat.exactClip(.lulu, outfit: o, action: a) == nil {
            check(cat.clip(.lulu, outfit: o, action: a)?.frames == idle?.frames, "\(o): missing \(a.rawValue) falls back to its own idle")
        }
        check(!cat.namedClips(.lulu, outfit: o, list: .stay).isEmpty, "\(o): has a stay pose of its own")
        let names = ClipList.allCases.flatMap { cat.namedClips(.lulu, outfit: o, list: $0).map(\.name) }
        let foreign = names.filter { !$0.hasPrefix("costume_lulu_\(o)_") && !everyOutfit.contains($0) && !(o == "bearwings" && $0 == "lulu_web_05") }
        check(foreign.isEmpty, "\(o): every named clip is its own (\(foreign))")
        let mine = outfitClipIDs(.lulu, o)
        var shared: [String] = []
        for (ch, list) in [(Role.lulu, lulu), (Role.lumei, lumei)] {
            for other in list where !(ch == .lulu && other == o) && !mine.isDisjoint(with: outfitClipIDs(ch, other)) { shared.append("\(ch.rawValue)/\(other)") }
        }
        check(!mine.isEmpty && shared.isEmpty, "\(o): no clip shared with another outfit (\(shared))")
    }
    // Reaction clips (the default costume's) only go to lace / classic, or to outfits made of those GIFs.
    // v0.25: the one exception is the 「放个屁」 clip, built into every 噜噜 outfit (like a couple clip).
    check(!cat.namedClips(.lumei, outfit: "lace", list: .clips).isEmpty && cat.namedClips(.lulu, outfit: "bear", list: .clips).map(\.name) == ["lulu_fart_01"]
          && cat.namedClips(.lumei, outfit: "pinkhood", list: .clips).isEmpty, "reaction clips stay with their costume (only 噜噜's 放个屁 clip goes everywhere)")
    check(!cat.namedClips(.lumei, outfit: "lace", list: .fidgets).map(\.name).contains("lumei_idle_03"), "lace fidgets without the maid clip")
    // A default outfit never changes clothes (tasks/lessons.md 2026-12-01): none of the clips known to be drawn in
    // another look is among its fidgets / stay poses / reaction clips, nor named by a tool pool. Weather clips excepted.
    let otherLook: [(Role, String, Set<String>)] = [
        (.lumei, "lace", ["lumei_more_07", "lumei_more_08", "lumei_dance_01", "lumei_dance_02", "lumei_pout_01", "lumei_clap_01", "lumei_idle_02", "tool_W09"]),
        (.lulu, "classic", ["baidu_019", "tool_W05", "lulu_walk_02", "lulu_walk_03", "tool_S07", "lulu_fart_01"])]
    // v0.25 the one accepted exception (like the couple clips): lulu_fart_01 (blue shorts) is built as a named reaction
    // clip, and ONLY the 「放个屁」 sticker may reach it — never a fidget / stay pose, the click pool, the heart (poke)
    // reaction, a tool pool or any other message.
    let prankOnly: [Role: Set<String>] = [.lulu: ["lulu_fart_01"]]
    for (ch, o, bad) in otherLook {
        let allowed = prankOnly[ch] ?? []
        let names = Set(ClipList.allCases.flatMap { list in cat.namedClips(ch, outfit: o, list: list).map(\.name).filter { list != .clips || !allowed.contains($0) } })
        check(!names.isEmpty && names.isDisjoint(with: bad), "default outfit \(o): no clip drawn in other clothes (\(names.intersection(bad).sorted()))")
        let tools = Set(ToolClips.Kind.allCases.flatMap { ToolClips.pool($0, for: ch) })
        check(tools.isDisjoint(with: bad), "tool pools of \(ch.rawValue): no clip drawn in other clothes (\(tools.intersection(bad).sorted()))")
    }
    check(cat.namedClips(.lumei, outfit: "lace", list: .stay).map(\.name) == ["lumei_more_01"], "lace stay pose = her idle clip (the other two were another dress / a paler drawing)")
    let shippedReactions = ReactionTable(url: URL(fileURLWithPath: "Resources/reactions.json"))
    let fartUsers = shippedReactions.entries.filter { _, r in (Array(r.visitor.values) + Array(r.host.values)).contains { $0.contains("lulu_fart_01") } }.keys.sorted()
    check(fartUsers == ["fart"], "off-look exception: lulu_fart_01 is named only by the 放个屁 sticker, not click / poke / any other entry (\(fartUsers))")
    let fart = shippedReactions.entries["fart"]
    check(fart?.host.values.allSatisfy { $0.allSatisfy { !["lulu_fart_01"].contains($0) } } == true
          && fart?.visitorClips(for: .lumei) == ["lumei_stomp_3s"] && fart?.hostClips(for: .lumei) == ["lumei_stomp_3s"],
          "放个屁: the fart clip is only the sender 噜噜's; 噜妹 stomps (the 3 s cut) whether she sends or is farted at")
    check(fart?.hostClips(for: .lulu) == ["lulu_shy_02", "lulu_angry_01"], "放个屁: the farted-at 噜噜 hides his face or folds his arms (owner's pick)")
    for o in cat.outfits(for: .lulu) {
        let e = cat.namedClips(.lulu, outfit: o, list: .clips).first { $0.name == "lulu_fart_01" }
        check(e?.sound == "fart", "放个屁: every 噜噜 outfit (\(o)) has the prank clip with its bound sound (he wears the shorts for 3 s, like a couple clip)")
        let fartDur = e?.clip.delays.reduce(0, +) ?? 0
        check(fartDur > 2.8 && fartDur < 3.6, "放个屁: the fart lasts about 3 s in \(o) (\(fartDur))")
    }
    // 噜妹's stomp: the full 6.3 s clip stays for 生气; 放个屁 uses its first 3 s (the bubble comes after them).
    let laceClips = cat.namedClips(.lumei, outfit: "lace", list: .clips)
    let stomp3 = laceClips.first { $0.name == "lumei_stomp_3s" }?.clip.delays.reduce(0, +) ?? 0
    let stompFull = laceClips.first { $0.name == "lumei_stomp_01" }?.clip.delays.reduce(0, +) ?? 0
    check(stomp3 > 2.9 && stomp3 < 3.1 && stompFull > 6, "放个屁: 噜妹's stomp cut to the first 3 s (\(stomp3) s; 生气 keeps \(stompFull) s)")
    // The answers are drawn in the default looks only: an outfit without them answers with its own react (no outfit change).
    let classicNames = Set(cat.namedClips(.lulu, outfit: "classic", list: .clips).map(\.name))
    check(classicNames.isSuperset(of: ["lulu_shy_02", "lulu_angry_01"]), "放个屁: classic has both answers")
    for o in cat.outfits(for: .lulu) where o != "classic" {
        let n = Set(cat.namedClips(.lulu, outfit: o, list: .clips).map(\.name))
        check(n.isDisjoint(with: ["lulu_shy_02", "lulu_angry_01"]), "放个屁: \(o) has no classic answer clip → its own react (\(n.sorted()))")
    }
    for o in cat.outfits(for: .lumei) where o != "lace" {
        let n = Set(cat.namedClips(.lumei, outfit: o, list: .clips).map(\.name))
        check(!n.contains("lumei_stomp_3s") || n.contains("lumei_stomp_01"), "放个屁: 噜妹 \(o) stomps only where the stomp is drawn in its look")
    }
    // The fart clip (and the 3 s stomp) are never a click / poke / fidget / stay / tool clip, nor any other message's.
    let prankNames: Set<String> = ["lulu_fart_01", "lumei_stomp_3s"]
    let otherUsers = shippedReactions.entries.filter { k, r in k != "fart" && (Array(r.visitor.values) + Array(r.host.values)).contains { !Set($0).isDisjoint(with: prankNames) } }.keys.sorted()
    check(otherUsers.isEmpty, "放个屁: no other reactions entry (click, poke, stickers, remind_*) names its clips (\(otherUsers))")
    check(Set(shippedReactions.clickClips(for: .lulu) + shippedReactions.clickClips(for: .lumei)).isDisjoint(with: prankNames), "放个屁: never a click clip")
    for (ch, list) in [(Role.lumei, lumei), (Role.lulu, lulu)] {
        for o in list {
            let idle = Set([ClipList.fidgets, .stay].flatMap { l in cat.namedClips(ch, outfit: o, list: l).map(\.name) })
            check(idle.isDisjoint(with: prankNames), "放个屁: \(ch.rawValue)/\(o) never fidgets / stays with the prank clips")
        }
        check(Set(ToolClips.Kind.allCases.flatMap { ToolClips.pool($0, for: ch) }).isDisjoint(with: prankNames), "放个屁: no tool pool names the prank clips")
    }
    // Sound: the owner's pick fart_02 「噗～」, the only candidate shipped (nobody has heard it in the app yet).
    let soundsJSON = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "Resources/Sounds/sounds.json")))) as? [String: Any]
    check(soundsJSON?["fart"] as? String == "v7/fart_02.m4a" && fm.fileExists(atPath: "Resources/Sounds/v7/fart_02.m4a")
          && !fm.fileExists(atPath: "Resources/Sounds/v7/fart_01.m4a") && !fm.fileExists(atPath: "Resources/Sounds/v7/fart_03.m4a"),
          "放个屁: sound fart = v7/fart_02.m4a, the unpicked candidates are not shipped")
    // v0.25 gas puff: tied to the fart clip's bound sound, so it comes exactly with 「噗～」 — the sender 噜噜's clip in
    // every outfit lets it out, 噜妹's stomp (no bound sound) never does; no other clip anywhere is bound to that sound.
    check(GasPuff.emits(boundSound: "fart") && !GasPuff.emits(boundSound: nil) && !GasPuff.emits(boundSound: "lulu_comein") && !GasPuff.emits(boundSound: ""),
          "gas puff: only with the fart sound")
    if let fart {
        for o in cat.outfits(for: .lulu) {
            let sounds = fart.visitorClips(for: .lulu).map { n in cat.namedClips(.lulu, outfit: o, list: .clips).first { $0.name == n }?.sound }
            check(!sounds.isEmpty && sounds.allSatisfy { GasPuff.emits(boundSound: $0) }, "gas puff: 噜噜 sending 放个屁 in \(o) lets out gas with his clip")
        }
        for o in cat.outfits(for: .lumei) {
            let pool = fart.visitorClips(for: .lumei) + fart.hostClips(for: .lumei)
            let sounds = pool.compactMap { n in cat.namedClips(.lumei, outfit: o, list: .clips).first { $0.name == n } }.map(\.sound)
            check(!sounds.contains { GasPuff.emits(boundSound: $0) }, "gas puff: 噜妹 (\(o)) stomping — sending or farted at — has no gas")
        }
        let answers = fart.hostClips(for: .lulu).compactMap { n in cat.namedClips(.lulu, outfit: "classic", list: .clips).first { $0.name == n } }
        check(answers.count == 2 && !answers.contains { GasPuff.emits(boundSound: $0.sound) }, "gas puff: the farted-at 噜噜 (shy / angry) has no gas")
    }
    // No clip but the fart is bound to a gas sound: a click / poke / fidget / stay / tool / weather clip can never let out gas.
    var gassy: [String] = []
    for (ch, list) in [(Role.lumei, lumei), (Role.lulu, lulu)] {
        for o in list {
            for l in ClipList.allCases {
                for c in cat.namedClips(ch, outfit: o, list: l) where GasPuff.emits(boundSound: c.sound) && c.name != "lulu_fart_01" { gassy.append("\(o)/\(c.name)") }
            }
        }
    }
    check(gassy.isEmpty, "gas puff: only lulu_fart_01 is bound to a gas sound (\(gassy))")
    // Only the prank meeting asks for it, from the fart clip's `started` (where its sound plays): VisitController is the
    // only caller, inside playPrank; the 客厅 (LoungeWindow / GroupController), clicks and pokes (AppDelegate) never do.
    let lulupet = "Sources/LuluPet"
    let callers = ((try? fm.contentsOfDirectory(atPath: lulupet)) ?? []).filter { f in
        f.hasSuffix(".swift") && f != "GasPuffWindow.swift" && f != "PetWindow.swift"
            && ((try? String(contentsOfFile: "\(lulupet)/\(f)", encoding: .utf8))?.contains("showGas(") ?? false)
    }
    check(callers == ["VisitController.swift"], "gas puff: shown only by VisitController (\(callers))")
    if let vc = try? String(contentsOfFile: "\(lulupet)/VisitController.swift", encoding: .utf8),
       let prank = vc.range(of: "private func playPrank("), let next = vc.range(of: "private func bothHappy(") {
        let body = vc[prank.lowerBound..<next.lowerBound]
        check(vc.components(separatedBy: "showGas(").count == 2 && body.contains("showGas(") && body.contains("alsoAtStart: gas"),
              "gas puff: asked for once, in playPrank, at the clip's start (with its sound)")
    } else { check(false, "gas puff: playPrank found") }
}

// MARK: v0.25 gas puff geometry
do {
    let sprite = CGRect(x: 100, y: 20, width: 200, height: 250)
    let r = GasPuff.anchor(sprite: sprite, towardRight: true), l = GasPuff.anchor(sprite: sprite, towardRight: false)
    check(abs(r.x - 268) < 0.001 && abs(l.x - 132) < 0.001 && abs(r.y - 47.5) < 0.001 && r.y == l.y,
          "gas puff anchor: at his seat (11 % up), 34 % of his width out on the other pet's side")
    check(r.y < sprite.minY + sprite.height * 0.2 && r.x > sprite.midX && l.x < sprite.midX && r.x < sprite.maxX && l.x > sprite.minX,
          "gas puff anchor: low, behind him, inside his outline (comes out from behind)")
    let small = GasPuff.anchor(sprite: CGRect(x: 0, y: 0, width: 100, height: 125), towardRight: true)
    check(abs(small.x - 84) < 0.001 && abs(small.y - 13.75) < 0.001, "gas puff anchor: scales with the clip as displayed (pet size)")
    let pr = GasPuff.puffs(height: 200, towardRight: true), pl = GasPuff.puffs(height: 200, towardRight: false)
    check(pr.count >= 3 && pr.count == pl.count && zip(pr, pl).allSatisfy { $0.end.x == -$1.end.x && $0.end.y == $1.end.y && $0.wobble == -$1.wobble },
          "gas puffs: mirrored by side")
    check(pr.allSatisfy { $0.end.x > 0 && $0.end.y > $0.start.y && $0.endSize > $0.startSize }, "gas puffs: grow and drift up towards the other pet")
    check(pr.first?.delay == 0 && pr.allSatisfy { $0.delay < 0.55 }, "gas puffs: the first one with the sound, all out while 「噗～」 lasts (~0.55 s)")
    check(pr.allSatisfy { $0.duration >= 1.2 && $0.duration <= 1.8 } && GasPuff.total < 2.2, "gas puffs: each fades out over 1.2–1.8 s")
    check(GasPuff.opacityValues.first == 0 && GasPuff.opacityValues.last == 0 && GasPuff.opacityValues.allSatisfy { $0 < 0.95 }
          && (GasPuff.opacityValues.max() ?? 0) >= 0.9 && GasPuff.opacityTimes[1] <= 0.1, "gas puffs: solid-ish at once, still a bit translucent")
    check(abs((GasPuff.puffs(height: 100, towardRight: true).first?.endSize ?? 0) - 55) < 0.001 && abs((pr.first?.endSize ?? 0) - 110) < 0.001, "gas puffs: sized by the pet (1.45× v1)")
    check(pr.allSatisfy { $0.startSize >= 0.15 * 200 } && (pr.first?.startSize ?? 0) >= 0.2 * 200, "gas puffs: visible from the first frame, not a dot")
    // the 💨: with the first puff, at his rear on the other pet's side, grows fast, drifts with the gas, fades with it
    let dr = GasPuff.dash(height: 200, towardRight: true), dl = GasPuff.dash(height: 200, towardRight: false)
    check(dr.delay == 0 && dr.start.x > 0 && dl.start.x == -dr.start.x && dr.end.x > dr.start.x && dl.end.x < dl.start.x && dr.end.y > dr.start.y
          && dr.endSize > dr.startSize && dr.duration >= 1.2 && dr.duration <= 1.8 && dr.duration <= GasPuff.total,
          "gas 💨: out with the first puff, at the rear on the other pet's side, drifting with the gas")
    let ds = GasPuff.dashScale(grow: dr.startSize / dr.endSize)
    check(ds.values.first! < 0.5 && ds.values[1] == 1 && ds.times[1] <= 0.2 && GasPuff.dashOpacityValues.first == 0 && GasPuff.dashOpacityValues.last == 0,
          "gas 💨: grows to full size quickly, fades out with the gas")
    check(!GasPuff.mirrorDash(towardRight: true) && GasPuff.mirrorDash(towardRight: false) && GasPuff.mirrorDash(towardRight: true, glyphPointsRight: false),
          "gas 💨: Apple's glyph blows right — mirrored when he farts to the left, so it always points away from him")
    check(GasPuff.stinkLines(height: 200, towardRight: true).count == 2, "gas puff: two little stink lines")
}

// MARK: v0.7 quit shortcut (three actions)
do {
    check(Shortcut.defaultQuit.display == "⌃⌥Q" && Shortcut.defaultQuit.keyCode == 12 && Shortcut.defaultQuit.menuKeyEquivalent == "q",
          "default quit shortcut ⌃⌥Q")
    check(ShortcutAction.allCases.map(\.rawValue) == [1, 2, 3] && ShortcutAction.allCases.map(\.name) == ["toggle", "compose", "quit"],
          "shortcut actions keep their hotkey ids")
    check(ShortcutAction.allCases.map(\.defaultShortcut) == [.defaultToggle, .defaultCompose, .defaultQuit], "action defaults")
    var set = ShortcutSet()
    check(ShortcutAction.allCases.allSatisfy { set.problem(set[$0], for: $0) == nil }, "defaults of all three don't conflict")
    // Anything already used by one of the OTHER two actions is rejected, whichever action records it.
    check(set.problem(.defaultQuit, for: .toggle) != nil && set.problem(.defaultQuit, for: .compose) != nil, "quit's keys rejected for toggle / compose")
    check(set.problem(.defaultToggle, for: .quit) != nil && set.problem(.defaultCompose, for: .quit) != nil, "toggle / compose keys rejected for quit")
    let ctrlOptX = Shortcut(keyCode: 7, modifiers: [.control, .option], key: "X")
    check(set.problem(ctrlOptX, for: .quit) == nil, "a free combination is fine")
    check(set.problem(Shortcut(keyCode: 12, modifiers: [.shift], key: "Q"), for: .quit) != nil, "quit also needs ⌃ / ⌥ / ⌘")
    // Same key, different modifiers: no conflict; display name doesn't matter.
    check(set.problem(Shortcut(keyCode: 12, modifiers: [.control, .option, .command], key: "Q"), for: .toggle) == nil, "modifiers distinguish")
    check(set.problem(Shortcut(keyCode: 12, modifiers: [.control, .option], key: "q?"), for: .compose) != nil, "same keys, other label: conflict")
    set[.quit] = ctrlOptX
    check(set.quit == ctrlOptX && set.problem(.defaultQuit, for: .toggle) == nil && set.problem(ctrlOptX, for: .compose) != nil,
          "after moving quit, its old keys are free and the new ones taken")
    check(Shortcut.defaultQuit.problem(conflictingWith: [Shortcut.defaultToggle, .defaultCompose]) == nil
          && Shortcut.defaultQuit.problem(conflictingWith: nil) == nil, "array / optional overloads")

    let ps = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ps.quitShortcut == .defaultQuit && ps.defaults.object(forKey: "hotkeyQuit") == nil, "hotkeyQuit absent = ⌃⌥Q")
    ps.quitShortcut = ctrlOptX
    check(ps.quitShortcut == ctrlOptX && ps.toggleShortcut == .defaultToggle && ps.composeShortcut == .defaultCompose, "hotkeyQuit persists")
    ps.defaults.set(Data("junk".utf8), forKey: "hotkeyQuit")
    check(ps.quitShortcut == .defaultQuit, "bad hotkeyQuit data = default")
    ps.wipe()
}

// MARK: v0.7 pet size
do {
    check(PetScale.min == 0.6 && PetScale.max >= 1.4 && PetScale.standard == 1.0, "scale limits")
    check(PetScale.clamp(0.2) == PetScale.min && PetScale.clamp(9) == PetScale.max && PetScale.clamp(1.2) == 1.2
          && PetScale.clamp(.nan) == 1.0 && PetScale.clamp(.infinity) == 1.0, "scale clamp")
    check(PetScale.normalized(1.2999999) == 1.3 && PetScale.normalized(0.1) == PetScale.min && PetScale.normalized(3) == PetScale.max,
          "scale normalized (rounded, clamped)")
    // Rubber band: identity inside, never more than the overshoot past a limit, still increasing.
    check(PetScale.rubberBand(1.1) == 1.1 && PetScale.rubberBand(PetScale.max) == PetScale.max, "rubber band inside")
    let far = PetScale.rubberBand(PetScale.max + 5), near = PetScale.rubberBand(PetScale.max + 0.02)
    check(far > PetScale.max && far < PetScale.max + 0.04 && near < far && near > PetScale.max, "rubber band above max")
    let low = PetScale.rubberBand(0.1)
    check(low < PetScale.min && low > PetScale.min - 0.04, "rubber band below min")
    // Presets 小 / 标准 / 大; checkmark only when exact.
    check(PetScale.presets.map(\.title) == ["小", "标准", "大"] && PetScale.presets.map(\.scale) == [0.75, 1.0, 1.3], "size presets")
    check(PetScale.presetIndex(for: 0.75) == 0 && PetScale.presetIndex(for: 1.0) == 1 && PetScale.presetIndex(for: 1.3) == 2
          && PetScale.presetIndex(for: 1.2999999) == 2 && PetScale.presetIndex(for: 1.12) == nil, "preset checkmark only when exact")
    check(PetScale.presets.allSatisfy { PetScale.clamp($0.scale) == $0.scale }, "presets inside the limits")
    // Drag: right / up grows, left / down shrinks, along the sprite's diagonal.
    let sprite = CGSize(width: 120, height: 170)
    check(PetScale.dragged(start: 1, delta: .zero, sprite: sprite) == 1, "no movement, no change")
    let d2 = Double(120 * 120 + 170 * 170)
    check(abs(PetScale.dragged(start: 1, delta: CGVector(dx: 120, dy: 170), sprite: sprite) - 2) < 1e-9, "dragging one diagonal doubles")
    check(abs(PetScale.dragged(start: 1.5, delta: CGVector(dx: 100, dy: 0), sprite: sprite) - 1.5 * (1 + 12000 / d2)) < 1e-9, "right grows (relative)")
    check(PetScale.dragged(start: 1, delta: CGVector(dx: 0, dy: 50), sprite: sprite) > 1
          && PetScale.dragged(start: 1, delta: CGVector(dx: -40, dy: -40), sprite: sprite) < 1, "up grows, down-left shrinks")
    check(PetScale.dragged(start: 1, delta: CGVector(dx: 50, dy: 50), sprite: .zero) == 1, "degenerate sprite")
    // Anchor: the sprite's bottom-left stays put.
    let old = CGRect(x: 1000, y: 8, width: 150, height: 214)   // sprite 110 wide, centred → left edge 1020
    let o = PetScale.anchoredOrigin(oldFrame: old, oldSpriteWidth: 110, newSpriteWidth: 165, newWindowWidth: 225)
    check(o.y == 8 && abs((o.x + 225 / 2 - 165 / 2) - 1020) < 1e-9, "sprite bottom-left anchored")
    let same = PetScale.anchoredOrigin(oldFrame: old, oldSpriteWidth: 110, newSpriteWidth: 110, newWindowWidth: 150)
    check(same == old.origin, "same size, same origin")
    let screenRect = CGRect(x: 0, y: 0, width: 1440, height: 900)
    check(PetScale.keepOnScreen(CGPoint(x: 1400, y: 8), size: CGSize(width: 200, height: 300), screen: screenRect) == CGPoint(x: 1240, y: 8)
          && PetScale.keepOnScreen(CGPoint(x: -30, y: 8), size: CGSize(width: 200, height: 300), screen: screenRect) == CGPoint(x: 0, y: 8)
          && PetScale.keepOnScreen(CGPoint(x: 500, y: 8), size: CGSize(width: 200, height: 300), screen: screenRect) == CGPoint(x: 500, y: 8),
          "keep on screen")
    // Visit geometry at another size: the standing gap scales with the pets.
    let host = CGRect(x: 1000, y: 8, width: 100 * 1.4, height: 170 * 1.4)
    let a = VisitGeometry.arrival(host: host, visitorWindowWidth: 150 * 1.4, visitorSpriteWidth: 110 * 1.4, screen: screenRect,
                                  gap: Visits.standGap * 1.4)
    let inset = (150 * 1.4 - 110 * 1.4) / 2
    check(a.standSide == .right && abs((a.standX + inset) - (host.maxX + Visits.standGap * 1.4)) < 1e-9, "scaled standing gap")

    // Persistence: absent = 1.0; stored clamped + rounded; out-of-range stored values read clamped.
    let ps = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ps.petScale == 1.0 && ps.defaults.object(forKey: "petScale") == nil, "petScale absent = 1.0")
    ps.petScale = 1.2999999
    check(ps.petScale == 1.3 && (ps.defaults.object(forKey: "petScale") as? NSNumber)?.doubleValue == 1.3, "petScale persists (Double)")
    ps.petScale = 7
    check(ps.petScale == PetScale.max, "petScale saved clamped")
    ps.defaults.set(0.01, forKey: "petScale")
    check(ps.petScale == PetScale.min, "out-of-range petScale read clamped")
    ps.defaults.set("big", forKey: "petScale")
    check(ps.petScale == 1.0, "non-number petScale = 1.0")
    check(ps.defaults.object(forKey: "config") == nil && ps.defaults.object(forKey: "petOrigin") == nil, "petScale touches no other key")
    ps.wipe()
}

// MARK: v0.7.4 收到 ❤️ + visitor time limit
do {
    check(Visits.visitorMaxStay == 45, "visitor max stay is 45 s")
    // Clock: starts once, restarts on a new live message, stops on leave.
    var clock = VisitorStayClock(limit: 45)
    check(!clock.isRunning && !clock.expired(now: 1_000), "clock idle never expires")
    clock.start(now: 100)
    clock.start(now: 130)   // staying again (e.g. after a merge clip) does not move the start
    check(clock.deadline == 145, "clock starts once")
    check(!clock.expired(now: 144.5) && clock.expired(now: 145), "clock expires at start + limit")
    clock.restart(now: 140)   // a new live message during the visit (meetAgain)
    check(clock.deadline == 185 && !clock.expired(now: 150) && clock.remaining(now: 150) == 35, "new live message resets the clock")
    clock.stop()
    check(!clock.isRunning && !clock.expired(now: 10_000), "stopped clock never expires")

    // Decision: min dwell, waiting bubbles, time limit.
    var c = VisitorStayClock(limit: 45); c.start(now: 0)
    check(Visits.stayDecision(now: 1, stayUntil: 2, bubblesWaiting: false, clock: c) == .wait, "dwell not over: wait")
    check(Visits.stayDecision(now: 3, stayUntil: 2, bubblesWaiting: false, clock: c) == .leave, "all acknowledged + dwell over: leave")
    check(Visits.stayDecision(now: 30, stayUntil: 2, bubblesWaiting: true, clock: c) == .wait, "bubbles waiting, time left: wait")
    check(Visits.stayDecision(now: 45, stayUntil: 2, bubblesWaiting: true, clock: c) == .leaveLeavingBubbles, "time up with bubbles: leave, bubbles stay")
    check(Visits.stayDecision(now: 45, stayUntil: 50, bubblesWaiting: false, clock: c) == .leave, "time up wins over the dwell")
    c.restart(now: 40)
    check(Visits.stayDecision(now: 60, stayUntil: 2, bubblesWaiting: true, clock: c) == .wait, "reset clock: still waiting at 60 s")
    check(Visits.stayDecision(now: 85, stayUntil: 2, bubblesWaiting: true, clock: c) == .leaveLeavingBubbles, "reset clock: time up 45 s after the new message")

    // Queue: read only on acknowledge; time up keeps every item (in order, unread).
    struct B: Equatable { var header: String; var ts: Int64 }
    var q = AckQueue<B>()
    var read: [Int64] = []
    check(q.enqueue(B(header: "噜噜说：", ts: 1)) && !q.enqueue(B(header: "噜噜说：", ts: 2)), "first item becomes current")
    q.enqueue(B(header: "噜噜说：", ts: 3))
    check(q.count == 3 && q.all.map(\.ts) == [1, 2, 3], "queue keeps order")
    if let done = q.acknowledge() { read.append(done.ts) }
    check(read == [1] && q.current?.ts == 2 && q.count == 2, "acknowledge returns the current item and shows the next")
    q.leaveAll { $0.header = Visits.pinnedHeader }
    check(read == [1], "time up marks nothing read")
    check(q.count == 2 && q.all.map(\.ts) == [2, 3], "time up drops nothing")
    check(q.all.allSatisfy { $0.header == Visits.pinnedHeader }, "left bubbles become \"TA 留下的话\"")
    while let done = q.acknowledge() { read.append(done.ts) }
    check(read == [1, 2, 3] && q.isEmpty, "left bubbles acknowledged later, each read once")
    check(q.acknowledge() == nil, "acknowledge on an empty queue is a no-op")
    var e = AckQueue<B>()
    e.leaveAll { $0.header = "x" }
    check(e.isEmpty, "time up with nothing waiting")
}


// MARK: v0.8 勿扰模式 + 省电
do {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    // 2026-09-28 14:05:00 +08:00
    let t0 = cal.date(from: DateComponents(year: 2026, month: 9, day: 28, hour: 14, minute: 5))!.timeIntervalSince1970
    check(DNDDuration.thirtyMinutes.until(now: t0) == t0 + 1800 && DNDDuration.oneHour.until(now: t0) == t0 + 3600, "dnd 30 min / 1 h")
    check(DNDDuration.untilOff.until(now: t0) == 0, "dnd until off = 0")
    let midnight = cal.date(from: DateComponents(year: 2026, month: 9, day: 29))!.timeIntervalSince1970
    check(DNDDuration.today.until(now: t0, calendar: cal) == midnight, "dnd today ends at the next local midnight")
    let late = cal.date(from: DateComponents(year: 2026, month: 9, day: 28, hour: 23, minute: 59, second: 30))!.timeIntervalSince1970
    check(DNDDuration.today.until(now: late, calendar: cal) == midnight, "dnd today at 23:59:30 still ends at midnight")

    var st = DNDState()
    check(!st.isOn(now: t0) && st.mood == .unsaid && st.status(now: t0) == nil, "dnd off by default, mood 不说原因")
    st.mood = .angry
    st.turnOn(.oneHour, now: t0, calendar: cal)
    check(st.isOn(now: t0 + 3599) && !st.isOn(now: t0 + 3600), "dnd on until its end")
    check(st.status(now: t0) == DNDStatus(mood: "angry", untilMs: Int64((t0 + 3600) * 1000)), "dnd presence status")
    check(st.offTitle(calendar: cal) == "关闭勿扰（15:05 结束）", "dnd off item title: \(st.offTitle(calendar: cal))")
    check(st.statusLine(calendar: cal) == "🔕 我勿扰中（😤 生气中 · 15:05 结束）", "dnd status line")
    st.turnOn(.thirtyMinutes, now: t0 + 600, calendar: cal)
    check(st.since == t0 && st.until == t0 + 2400, "re-setting the time keeps the start")
    check(st.expire(now: t0 + 2399) == nil && st.isOn(now: t0 + 2399), "not expired before the end")
    let span = st.expire(now: t0 + 9999)
    check(span == DNDSpan(startMs: Int64(t0 * 1000), endMs: Int64((t0 + 2400) * 1000), mood: "angry"), "expired span ends at the end time (Mac slept through it)")
    check(!st.isOn(now: t0 + 9999) && st.until == nil && st.mood == .angry, "expired: off, mood kept")
    check(span?.label(calendar: cal) == "😤 勿扰中 14:05–14:45", "span label: \(span?.label(calendar: cal) ?? "-")")
    st.turnOn(.untilOff, now: t0, calendar: cal)
    check(st.isOn(now: t0 + 1e7) && st.expire(now: t0 + 1e7) == nil, "until off never expires")
    check(st.offTitle(calendar: cal) == "关闭勿扰（手动关闭）", "until off menu title")
    check(st.status(now: t0)?.untilMs == 0, "until off → presence until 0")
    let s2 = st.turnOff(now: t0 + 60)
    check(s2?.endMs == Int64((t0 + 60) * 1000) && st.turnOff(now: t0 + 70) == nil, "turn off by hand once")
    st.mood = .unsaid
    st.turnOn(.today, now: t0, calendar: cal)
    check(st.offTitle(calendar: cal) == "关闭勿扰（24:00 结束）", "today ends at 24:00: \(st.offTitle(calendar: cal))")
    check(DNDSpan(startMs: 0, endMs: 60_000, mood: "unsaid").label(calendar: cal).hasPrefix("🔕 勿扰中 ") && DNDSpan(startMs: 0, endMs: 0, mood: "future").label(calendar: cal).hasPrefix("🔕"), "no reason → 🔕")
    check(DNDMood.unsaid.sign == "🔕 勿扰中" && DNDMood.busy.sign == "💼 忙碌中" && DNDMood.resting.sign == "😴 休息中" && DNDMood.angry.sign == "😤 生气中", "mood signs")

    // Persistence (new keys) and restart.
    let dstore = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(dstore.dnd == DNDState() && dstore.dndLog.isEmpty, "no dnd keys = off")
    var on = DNDState(mood: .busy)
    on.turnOn(.oneHour, now: t0)
    dstore.dnd = on
    check(dstore.dnd == on && (dstore.defaults.object(forKey: "dndUntil") as? NSNumber)?.doubleValue == t0 + 3600 && dstore.defaults.string(forKey: "dndMood") == "busy", "dnd persists (dndUntil / dndMood / dndSince)")
    var back = dstore.dnd
    _ = back.turnOff(now: t0 + 10)
    dstore.dnd = back
    check(dstore.defaults.object(forKey: "dndUntil") == nil && dstore.dnd.mood == .busy && !dstore.dnd.isOn(now: t0), "off removes dndUntil, keeps the mood")
    dstore.defaults.set("sulking", forKey: "dndMood")
    check(dstore.dnd.mood == .unsaid, "unknown mood reads as 不说原因")
    dstore.dndLog = [DNDSpan(startMs: 1, endMs: 2, mood: "angry")]
    check(dstore.dndLog == [DNDSpan(startMs: 1, endMs: 2, mood: "angry")], "dndLog roundtrip")
    let logJSON = (try? JSONSerialization.jsonObject(with: dstore.defaults.data(forKey: "dndLog")!)) as? [[String: Any]]
    check(logJSON?.first?["start"] as? Int == 1 && logJSON?.first?["end"] as? Int == 2, "dndLog wire keys start / end / mood")
    check(DNDSpan.appending(DNDSpan(startMs: 9, endMs: 9, mood: ""), to: Array(repeating: DNDSpan(startMs: 0, endMs: 0, mood: ""), count: DNDSpan.maxLog)).count == DNDSpan.maxLog, "dndLog capped")
    dstore.wipe()

    // Presence encode / decode, with and without dnd.
    let p1 = PresenceInfo.payload(lastSeen: 5, dnd: nil)
    check(p1.count == 1 && p1["lastSeen"] as? Int64 == 5, "presence payload without dnd = old shape")
    let p2 = PresenceInfo.payload(lastSeen: 5, dnd: DNDStatus(mood: "angry", untilMs: 99))
    let p2data = try! JSONSerialization.data(withJSONObject: p2)
    check(PresenceInfo.decode(p2data) == PresenceInfo(lastSeen: 5, dnd: DNDStatus(mood: "angry", untilMs: 99)), "presence roundtrip with dnd")
    check(PresenceInfo.decode(Data(#"{"lastSeen":1234}"#.utf8)) == PresenceInfo(lastSeen: 1234), "old presence (lastSeen only)")
    check(PresenceInfo.decode(Data("null".utf8)) == nil, "never written presence")
    check(PresenceInfo.decode(Data("1234".utf8)) == PresenceInfo(lastSeen: 1234), "bare number tolerated")
    check(PresenceInfo.decode(Data(#"{"lastSeen":0,"dnd":{"until":0}}"#.utf8))?.dnd == DNDStatus(mood: "", untilMs: 0), "dnd without mood")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"dnd":"x","extra":1}"#.utf8)) == PresenceInfo(lastSeen: 7), "malformed dnd ignored")
    check(DNDStatus(mood: "future", untilMs: 0).reason == nil && DND.partnerStatusLine(DNDStatus(mood: "future", untilMs: 0)) == "TA 勿扰中", "unknown mood → no reason")
    check(DND.partnerStatusLine(DNDStatus(mood: "angry", untilMs: 0)) == "TA 勿扰中（😤 生气中）", "partner status line")
    check(DND.bounceLine(DNDStatus(mood: "angry", untilMs: 0)) == "TA 开了勿扰（😤 生气中），先放在 TA 那儿啦", "bounce line with mood")
    check(DND.bounceLine(DNDStatus(mood: "unsaid", untilMs: 0)) == "TA 开了勿扰，先放在 TA 那儿啦" && DND.bounceLine(nil) == "TA 开了勿扰，先放在 TA 那儿啦", "bounce line without mood")

    // Partner-send decision.
    let now: Int64 = 1_000_000
    let angry = DNDStatus(mood: "angry", untilMs: 0)
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: now - 1000), nowMs: now) == .online, "reach online")
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: now - 1000, dnd: angry), nowMs: now) == .dnd(angry), "reach dnd")
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: 0, dnd: angry), nowMs: now) == .dnd(angry), "dnd wins over offline (still on when TA is back)")
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: now - 1000, dnd: DNDStatus(mood: "busy", untilMs: now - 1)), nowMs: now) == .online, "expired dnd ignored")
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: now - 100_000), nowMs: now) == .offline, "reach offline")
    check(Presence.reach(connected: true, info: nil, nowMs: now) == .notPaired && Presence.reach(connected: true, info: PresenceInfo(lastSeen: nil), nowMs: now) == .notPaired, "reach not paired")
    check(Presence.reach(connected: false, info: PresenceInfo(lastSeen: now, dnd: angry), nowMs: now) == .offline, "not connected → offline")
    check(PartnerReach.online.isReachable && !PartnerReach.dnd(angry).isReachable, "only online is reachable")

    // A partner in 勿扰: the pet bounces and EVERYTHING is sent (pokes / visits too).
    for kind in [Message.Kind.poke, .visit, .text, .sticker] {
        var loc = PetLocation()
        check(loc.planSend(kind: kind, now: 100, visitorHere: false, reachable: false, partnerDND: true) == .bounce(send: true), "dnd bounce sends \(kind.rawValue)")
        check(loc.planSend(kind: .poke, now: 101, visitorHere: false, reachable: false, partnerDND: true) == .bounce(send: true), "second send during a dnd bounce still sent")
    }
    var offl = PetLocation()
    check(offl.planSend(kind: .poke, now: 100, visitorHere: false, reachable: false) == .bounce(send: false), "offline poke still not sent")

    // 诚意清单 counts.
    let from = Role.lumei
    let batch: [Message] = [.poke(from: from), .poke(from: from), .poke(from: from), .visit(from: from), .visit(from: from),
                            .text("a", from: from), .text("b", from: from), .text("c", from: from), .text("d", from: from),
                            .sticker("hug", from: from), .poke(from: .lulu)]
    let sum = AwaySummary.build(batch, me: .lulu, stickerLabel: { $0 == "hug" ? "抱抱" : nil })!
    check(sum.sincerityLines == ["❤️ 爱心 ×3", "🏃 来找你 ×2", "💬 4 条消息", "🤗 抱抱 ×1"], "诚意清单 lines: \(sum.sincerityLines)")
    check(sum.total == 10 && DND.cardTitle(count: sum.total) == "你勿扰的时候，TA 来找过你 10 次～", "诚意清单 title")
    check(AwaySummary.build([.poke(from: from)], me: .lulu, stickerLabel: { _ in nil })!.sincerityLines == ["❤️ 爱心 ×1"], "single heart spelled ×1")

    // History divider rows.
    let base = Int64(t0 * 1000)
    let msgs = [Message(id: "a", from: .lumei, kind: .text, text: "x", ts: base - 60_000),
                Message(id: "b", from: .lumei, kind: .poke, ts: base + 60_000),
                Message(id: "c", from: .lulu, kind: .text, text: "y", ts: base + 3_000_000)]
    let dspan = DNDSpan(startMs: base, endMs: base + 2_400_000, mood: "angry")
    let rows = HistoryTimeline.rows(msgs, dndSpans: [dspan], complete: true, now: Date(timeIntervalSince1970: t0), calendar: cal)
    check(rows.map(\.id) == ["day-2026-9-28", "a", "dnd-\(base)", "b", "c"], "dnd divider placed where it began: \(rows.map(\.id))")
    if case .dnd(let label, _) = rows[2] { check(label == "😤 勿扰中 14:05–14:45", "divider label") } else { check(false, "divider row") }
    let older = HistoryTimeline.rows(Array(msgs.dropFirst()), dndSpans: [DNDSpan(startMs: base - 999_999, endMs: base - 900_000, mood: "busy")], complete: false, calendar: cal)
    check(!older.contains { if case .dnd = $0 { return true }; return false }, "a span older than the loaded page waits for its page")
    check(HistoryTimeline.rows(msgs, dndSpans: [], complete: true, now: Date(timeIntervalSince1970: t0), calendar: cal) == HistoryTimeline.rows(msgs, now: Date(timeIntervalSince1970: t0), calendar: cal), "no spans = v0.4 rows")
    let tail = HistoryTimeline.rows(msgs, dndSpans: [DNDSpan(startMs: base + 9_000_000, endMs: base + 9_100_000, mood: "angry")], complete: true, now: Date(timeIntervalSince1970: t0), calendar: cal)
    check(tail.last?.id == "dnd-\(base + 9_000_000)", "span after the last message goes last")

    // 省电: rest pose and quiet clock; battery timings.
    check(IdleRules.quietAfter == 120, "quiet mode after 2 minutes")
    check(RestPose.pick(dozing: false, quiet: false, dnd: false) == .idle && RestPose.idle.allowsFidgets, "idle animates, fidgets")
    check(RestPose.pick(dozing: false, quiet: true, dnd: false) == .quiet && !RestPose.quiet.allowsFidgets, "quiet: still, no fidgets")
    check(RestPose.pick(dozing: false, quiet: false, dnd: true) == .quiet, "dnd is always quiet")
    check(RestPose.pick(dozing: true, quiet: true, dnd: true) == .doze && !RestPose.doze.allowsFidgets, "doze wins")
    var qc = DozeClock(threshold: IdleRules.quietAfter, now: 0)
    check(qc.check(now: 60, blocked: false) == .wait(60), "quiet not yet")
    check(qc.check(now: 120, blocked: true) == .wait(IdleRules.retry), "quiet waits while a visit / bubble is on")
    check(qc.check(now: 125, blocked: false) == .doze && qc.activity(now: 130), "quiet after 2 min; activity wakes")
    check(PowerProfile.current(onBattery: true) == PowerProfile(heartbeat: 55, presencePoll: 30, hoverInterval: 0.25, fullscreenPoll: 8), "battery timings (v0.25.1: 55 s keep-alive)")
    check(PowerProfile.current(onBattery: false) == PowerProfile(heartbeat: 55, presencePoll: 15, hoverInterval: 0.1, fullscreenPoll: 3), "AC timings (v0.25.1: 55 s keep-alive)")
    check(Presence.thresholdMs > Int64((PowerProfile.battery.heartbeat + Presence.tolerance(for: PowerProfile.battery.heartbeat)) * 1000) + 15_000, "presence threshold outlasts one late keep-alive by ≥ 15 s (v0.25.1)")
    check(abs(PowerProfile.tolerance(for: 0.1) - 0.01) < 1e-9 && PowerProfile.tolerance(for: 30) == 1, "timer tolerance 10 %, ≤ 1 s")
}

// MARK: v0.28 噜妹 草莓蛋糕裙 (strawberry) + 香芋紫背带裙 (lilac): drawn only in their own clothes
do {
    let cat = SpriteCatalog(root: URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("Resources/Sprites"))
    let lumei = cat.outfits(for: .lumei)
    check(Array(lumei[8..<11]) == ["pinkhood", "strawberry", "lilac"], "new 噜妹 outfits listed after pinkhood (\(lumei))")
    let labels = cat.labels(for: .lumei)
    check(labels["strawberry"] == "草莓蛋糕裙" && labels["lilac"] == "香芋紫背带裙", "new outfit labels (\(labels))")
    check(cat.seasons(for: .lumei)["strawberry"] == nil && cat.seasons(for: .lumei)["lilac"] == nil, "new outfits are not seasonal")
    // The clips each new outfit may show: its own source GIFs only (docs/upgrade-compat.md §31).
    let ownGifs: [String: (String) -> Bool] = [
        "strawberry": { $0.hasPrefix("costume_lumei_strawberry_") },
        "lilac": { ["lumei_clap_01", "lumei_dance_01", "lumei_dance_02"].contains($0) },
    ]
    func clipID(_ c: SpriteClip?) -> String? { c?.frames.first?.deletingLastPathComponent().lastPathComponent }
    var otherIDs = Set<String>()
    for o in lumei where ownGifs[o] == nil {
        for a in Action.allCases { if let id = clipID(cat.exactClip(.lumei, outfit: o, action: a)) { otherIDs.insert(id) } }
        for l in ClipList.allCases { for c in cat.namedClips(.lumei, outfit: o, list: l) { if let id = clipID(c.clip) { otherIDs.insert(id) } } }
    }
    for (o, isOwn) in ownGifs.sorted(by: { $0.key < $1.key }) {
        let idle = cat.exactClip(.lumei, outfit: o, action: .idle)
        for a in [Action.idle, .react, .happy, .quiet, .sleep] {
            check(cat.exactClip(.lumei, outfit: o, action: a) != nil, "\(o) has its own \(a.rawValue)")
        }
        check(cat.exactClip(.lumei, outfit: o, action: .quiet)?.frames.count == 1, "\(o) quiet is one still frame")
        // run / wave are optional: they fall back to the outfit's OWN idle (callers then bob / play happy), never another outfit.
        for a in [Action.run, .wave] {
            check(cat.exactClip(.lumei, outfit: o, action: a) == nil && cat.clip(.lumei, outfit: o, action: a)?.frames == idle?.frames,
                  "\(o) \(a.rawValue) falls back to its own idle")
        }
        let fidgets = cat.namedClips(.lumei, outfit: o, list: .fidgets), stay = cat.namedClips(.lumei, outfit: o, list: .stay)
        let clips = cat.namedClips(.lumei, outfit: o, list: .clips)
        check(fidgets.count == 2 && stay.count == 1, "\(o): 2 fidgets + 1 stay pose (\(fidgets.count), \(stay.count))")
        check(stay.first?.clip.frames == idle?.frames, "\(o) stay pose = its idle")
        check(clips.isEmpty, "\(o): no reaction clips (none is drawn in this look; stickers use its own react / happy)")
        let names = (fidgets + stay + clips).map(\.name)
        check(names.allSatisfy(isOwn), "\(o): every named clip is its own (\(names))")
        // No clip of another outfit appears here, and none of these appears in another outfit (no mid-scene outfit change).
        var ids = Set<String>()
        for a in Action.allCases { if let id = clipID(cat.exactClip(.lumei, outfit: o, action: a)) { ids.insert(id) } }
        for c in fidgets + stay + clips { if let id = clipID(c.clip) { ids.insert(id) } }
        check(!ids.isEmpty && ids.isDisjoint(with: otherIDs), "\(o): no frames shared with another 噜妹 outfit")
        // Tools: none of the tool pools names a clip this outfit has, so every reminder / pomodoro keeps her outfit
        // (water / stand / break → happy, focus → the quiet still, as for the other partial outfits).
        var rng = SystemRandomNumberGenerator()
        let has = Set(names)
        for k in ToolClips.Kind.allCases {
            check(ToolClips.pick(k, for: .lumei, last: nil, has: { has.contains($0) }, using: &rng) == nil, "\(o): tool \(k.rawValue) plays no other-look clip")
        }
    }
    // The menu (选择造型) lists both, enabled all year.
    let choices = OutfitChoice.list(outfits: lumei, labels: labels, seasons: cat.seasons(for: .lumei), current: "strawberry", pinned: nil, on: Date())
    check(choices.contains { $0.name == "strawberry" && $0.title == "草莓蛋糕裙" && $0.enabled && $0.current }
          && choices.contains { $0.name == "lilac" && $0.title == "香芋紫背带裙" && $0.enabled && !$0.current }, "选择造型 lists the new outfits")
    // A partner on an old version names an outfit we don't have: the visitor wears the preferred outfit (and so do we
    // when an old partner gets ours) — docs/upgrade-compat.md §31.
    check(OutfitRules.visitorOutfit(requested: "strawberry", available: lumei, fallback: "lace") == "strawberry", "visitor in 草莓蛋糕裙")
    check(OutfitRules.visitorOutfit(requested: "strawberry", available: Array(lumei.prefix(9)), fallback: "lace") == "lace", "old client: unknown new outfit → lace")
    check(OutfitRules.resolvePin("lilac", outfits: Array(lumei.prefix(9)), seasons: [:], on: Date()) == "lace", "old client: pin to a new outfit → lace")
}

// MARK: v0.8 shipped quiet frames (Resources/Sprites)
do {
    let cat = SpriteCatalog(root: URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("Resources/Sprites"))
    for ch in [Role.lulu, .lumei] {
        for o in cat.outfits(for: ch) {
            let q = cat.exactClip(ch, outfit: o, action: .quiet)
            check(q?.frames.count == 1 && q.map { FileManager.default.fileExists(atPath: $0.frames[0].path) } == true, "quiet frame for \(ch.rawValue)/\(o)")
        }
    }
}

// MARK: v0.8 FirebaseClient presence with dnd (stubbed)
StubProtocol.replies = [
    "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
    "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: #"{"lastSeen":42,"dnd":{"mood":"busy","until":0}}"#),
]
do {
    StubProtocol.requests = []
    try await fb.heartbeat(.lulu, dnd: DNDStatus(mood: "angry", untilMs: 77))
    let body = StubProtocol.requests.last?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    let d = body?["dnd"] as? [String: Any]
    check(body?["lastSeen"] != nil && d?["mood"] as? String == "angry" && d?["until"] as? Int == 77, "heartbeat publishes dnd")
    try await fb.heartbeat(.lulu)
    let plain = StubProtocol.requests.last?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check(plain?.keys.sorted() == ["lastSeen"], "heartbeat without dnd = v0.7 body")
    try await fb.markOffline(.lulu, dnd: DNDStatus(mood: "angry", untilMs: 0))
    let off = StubProtocol.requests.last?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check((off?["lastSeen"] as? Int) == 0 && off?["dnd"] != nil, "sign-off keeps dnd")
    let info = try await fb.presence(.lumei)
    check(info == PresenceInfo(lastSeen: 42, dnd: DNDStatus(mood: "busy", untilMs: 0)), "presence reads the whole object")
} catch { check(false, "presence dnd requests \(error)") }


// MARK: v0.8 outfit memory (换回上一个 / 选择造型)
do {
    var h = OutfitHistory()
    let all = ["classic", "bear", "panda", "bee", "xingshi"]
    check(!h.canGoBack(valid: all, current: "classic") && h.pop(valid: all, current: "classic") == nil, "empty history: nothing to go back to")
    h.push("classic"); h.push("bear")
    check(h.stack == ["bear", "classic"], "most recent first")
    h.push("classic")
    check(h.stack == ["classic", "bear"], "no outfit listed twice")
    for i in 0..<15 { h.push("o\(i)") }
    check(h.stack.count == OutfitHistory.maxCount && h.stack.first == "o14", "capped at 10, newest kept")
    var w = OutfitHistory(["gone", "panda", "bear", "classic"])
    check(w.pop(valid: all, current: "bee") == "panda" && w.stack == ["bear", "classic"], "unknown / removed outfits skipped")
    check(w.pop(valid: all, current: "bear") == "classic", "the current outfit is skipped")
    check(w.pop(valid: all, current: "classic") == nil && w.stack.isEmpty, "walked back to the end")
    // Walking back through several changes.
    var walk = OutfitHistory()
    var cur = "classic"
    for next in ["bear", "panda", "bee"] { walk.push(cur); cur = next }
    var seen: [String] = []
    while let o = walk.pop(valid: all, current: cur) { seen.append(o); cur = o }
    check(seen == ["panda", "bear", "classic"], "repeated 换回上一个 walks back: \(seen)")
    check(OutfitHistory(Array(repeating: "x", count: 30)).stack.count == 10, "loaded stack capped")

    let hs = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(hs.outfitHistory(for: .lulu).stack.isEmpty, "no outfitHistory key = empty")
    hs.setOutfitHistory(OutfitHistory(["bear", "classic"]), for: .lulu)
    hs.setOutfitHistory(OutfitHistory(["lace"]), for: .lumei)
    check(hs.outfitHistory(for: .lulu).stack == ["bear", "classic"] && hs.outfitHistory(for: .lumei).stack == ["lace"], "outfitHistory per character")
    check((hs.defaults.dictionary(forKey: "outfitHistory") as? [String: [String]])?["lulu"] == ["bear", "classic"], "outfitHistory wire shape {role: [outfit]}")
    hs.wipe()

    let seasons = ["xingshi": "springFestival"]
    let labels = ["classic": "经典", "bear": "小熊", "xingshi": "醒狮新年"]
    var ocal = Calendar(identifier: .gregorian)
    ocal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    let sept = ocal.date(from: DateComponents(year: 2026, month: 9, day: 28, hour: 12))!
    let rows = OutfitChoice.list(outfits: ["classic", "bear", "xingshi", "nolabel"], labels: labels, seasons: seasons, current: "bear", pinned: nil, on: sept, calendar: ocal)
    check(rows.map(\.title) == ["经典", "小熊", "醒狮新年（节日限定）", "nolabel"], "choice titles: \(rows.map(\.title))")
    check(rows.map(\.current) == [false, true, false, false], "current outfit checked")
    check(rows.map(\.enabled) == [true, true, false, true], "out-of-season outfit disabled")
    let pinnedRows = OutfitChoice.list(outfits: ["xingshi"], labels: labels, seasons: seasons, current: "xingshi", pinned: "xingshi", on: sept, calendar: ocal)
    check(pinnedRows.first?.enabled == true, "pinned seasonal outfit stays enabled")

    // v0.28 trial outfits: listed after the regular ones (flagged → 「试玩造型」 submenu), always choosable (even a
    // seasonal one out of season), and never in the launch choice / rotation pool.
    let trialIdx = Data(#"{"frog":{"label":"青蛙帽","trial":true},"santa":{"label":"圣诞老人","trial":true,"season":"christmas"},"bear":{"label":"小熊"},"odd":{"trial":"yes"}}"#.utf8)
    let trials = OutfitIndex.trials(trialIdx)
    check(trials == ["frog", "santa"] && OutfitIndex.trials(nil).isEmpty && OutfitIndex.trials(Data("x".utf8)).isEmpty, "outfits.json trial parse: \(trials)")
    let tAll = ["classic", "frog", "bear", "santa", "xingshi"]
    let tSeasons = ["santa": "christmas", "xingshi": "springFestival"]
    let regular = OutfitIndex.regular(tAll, trials: trials)
    check(regular == ["classic", "bear", "xingshi"] && OutfitIndex.regular(["frog"], trials: trials) == ["frog"], "regular outfits: \(regular)")
    let tRows = OutfitChoice.list(outfits: tAll, labels: ["classic": "经典", "frog": "青蛙帽", "bear": "小熊", "santa": "圣诞老人", "xingshi": "醒狮新年"],
                                  seasons: tSeasons, current: "frog", pinned: nil, on: sept, calendar: ocal, trials: trials)
    check(tRows.map(\.name) == ["classic", "bear", "xingshi", "frog", "santa"] && tRows.map(\.trial) == [false, false, false, true, true],
          "trial rows last: \(tRows.map(\.name))")
    check(tRows.map(\.title) == ["经典", "小熊", "醒狮新年（节日限定）", "青蛙帽", "圣诞老人"] && tRows.map(\.enabled) == [true, true, false, true, true]
          && tRows.first { $0.current }?.name == "frog", "trial rows: plain titles, always enabled, current checked")
    let dec = ocal.date(from: DateComponents(year: 2026, month: 12, day: 10, hour: 12))!
    var trng = SystemRandomNumberGenerator()
    var picked = Set<String>()
    for _ in 0..<300 {
        picked.insert(OutfitRules.next(after: "frog", outfits: regular, seasons: tSeasons, on: dec, calendar: ocal, using: &trng) ?? "nil")
        picked.insert(OutfitRules.next(after: "classic", outfits: regular, seasons: tSeasons, on: dec, calendar: ocal, using: &trng) ?? "nil")
    }
    check(picked == ["classic", "bear"], "rotation from / around trial outfits never picks one (in-season trial santa skipped): \(picked)")
    check(OutfitRules.launchOutfit(regular, seasons: tSeasons, on: dec, calendar: ocal) == "classic", "launch never picks a trial outfit (santa in December)")
    check(OutfitRules.resolvePin("frog", outfits: tAll, seasons: tSeasons, on: dec, calendar: ocal) == "frog", "a pinned trial outfit is kept")
}

// v0.8.1 event-driven hover watch geometry
do {
    let win = CGRect(x: 100, y: 100, width: 150, height: 214)
    check(HoverWatch.needsCheck(pointer: CGPoint(x: 120, y: 120), window: win, handleShown: false, pointerOver: false), "hover: move inside window checks")
    check(HoverWatch.needsCheck(pointer: CGPoint(x: 100 - 20, y: 150), window: win, handleShown: false, pointerOver: false), "hover: move just outside (margin) checks")
    check(!HoverWatch.needsCheck(pointer: CGPoint(x: 900, y: 900), window: win, handleShown: false, pointerOver: false), "hover: far move skipped")
    check(HoverWatch.needsCheck(pointer: CGPoint(x: 900, y: 900), window: win, handleShown: true, pointerOver: false), "hover: far move checks while handle shown (to hide it)")
    check(HoverWatch.needsCheck(pointer: CGPoint(x: 900, y: 900), window: win, handleShown: false, pointerOver: true), "hover: far move checks after being over (exit)")
    let sprite = CGRect(x: 120, y: 100, width: 100, height: 170)
    let handle = CGRect(x: 110, y: 256, width: 22, height: 22)
    let over = HoverWatch.state(pointer: CGPoint(x: 170, y: 180), sprite: sprite, handle: handle)
    check(over.over && over.show, "hover: over sprite = over + show")
    let onHandle = HoverWatch.state(pointer: CGPoint(x: 112, y: 276), sprite: sprite, handle: handle)
    check(!onHandle.over && onHandle.show, "hover: on handle (outside sprite) = show, not over")
    let slack = HoverWatch.state(pointer: CGPoint(x: 106, y: 280), sprite: sprite, handle: handle)
    check(slack.show, "hover: handle slack")
    let away = HoverWatch.state(pointer: CGPoint(x: 300, y: 100), sprite: sprite, handle: handle)
    check(!away.over && !away.show, "hover: away = hidden")
    check(HoverWatch.fallbackPoll >= 1, "hover: fallback poll at most 1 Hz")
}

// MARK: v0.8.1 energy: coalesced presence schedule, stream watchdog, fullscreen fallback
do {
    check(Presence.pollInterval == 15 && Presence.heartbeatInterval == 55 && Presence.thresholdMs == 75_000, "v0.8.1 AC presence timings (v0.25.1: 55 s keep-alive)")
    check(PowerProfile.battery.heartbeat == 55 && PowerProfile.battery.presencePoll == 30, "battery presence timings")
    check(Presence.tolerance(for: 15) == 1.5 && Presence.tolerance(for: 90) == 3 && Presence.tolerance(for: -1) == 0, "presence tolerance 10 %, ≤ 3 s")
    check(Int64((PowerProfile.battery.heartbeat + Presence.tolerance(for: 55) + Presence.retryAfterFailure) * 1000) < Presence.thresholdMs, "a late keep-alive whose first try failed (retried 10 s later) stays online (v0.25.1)")

    // Simulates the loop: returns (wake times, heartbeat times, poll times) up to `until`.
    func run(_ hb: TimeInterval, _ poll: TimeInterval, until: TimeInterval, late: TimeInterval = 0) -> ([TimeInterval], [TimeInterval], [TimeInterval]) {
        var s = PresenceSchedule(start: 0)
        var now: TimeInterval = 0, wakes: [TimeInterval] = [], beats: [TimeInterval] = [], polls: [TimeInterval] = []
        while now < until {
            let due = s.fire(now: now, heartbeat: hb, poll: poll)
            wakes.append(now)
            if due.heartbeat { beats.append(now) }
            if due.poll { polls.append(now) }
            let d = s.delay(now: now)
            check(d > 0, "schedule never busy-loops (\(hb)/\(poll) at \(now))")
            if d <= 0 { break }
            now += d + late
        }
        return (wakes, beats, polls)
    }
    let ac = run(20, 15, until: 120)
    check(ac.0 == [0, 15, 30, 45, 60, 75, 90, 105], "AC: one wake-up every 15 s: \(ac.0)")
    check(ac.1 == ac.0 && ac.2 == ac.0, "AC: heartbeat and poll share every wake-up")
    let bat = run(30, 30, until: 120)
    check(bat.0 == [0, 30, 60, 90] && bat.1 == bat.0 && bat.2 == bat.0, "battery: one shared wake-up every 30 s")
    let lateAC = run(20, 15, until: 300, late: 1.5)
    check(zip(lateAC.1, lateAC.1.dropFirst()).allSatisfy { $1 - $0 <= 20 + 1.5 }, "late wake-ups never stretch the heartbeat past interval + tolerance")
    let apart = run(60, 10, until: 61)
    check(apart.1 == [0, 60] && apart.2.count == 7, "far-apart intervals: heartbeat not pulled early: \(apart.1)")
    let fast = run(2, 2, until: 10)
    check(fast.0 == [0, 2, 4, 6, 8] && fast.1 == fast.0, "--presence-fast 2 s / 2 s")
    // Battery → AC: the shorter interval applies at the next wake-up, not after the old one.
    var sw = PresenceSchedule(start: 0)
    _ = sw.fire(now: 0, heartbeat: 30, poll: 30)
    check(sw.delay(now: 1) == 29, "battery schedule")
    let d1 = sw.fire(now: 1, heartbeat: 20, poll: 15)
    check(d1 == .init(heartbeat: false, poll: false) && sw.nextPoll == 16 && sw.nextHeartbeat == 21, "switch to AC shortens the wait: \(sw)")

    // Stream idle watchdog: sleeps until the 90 s deadline, never less than 1 s.
    check(StreamWatchdog.sleep(idle: 0, timeout: 90) == 90, "fresh stream: sleep 90 s")
    check(StreamWatchdog.sleep(idle: 30, timeout: 90) == 60, "keep-alive 30 s ago: sleep 60 s")
    check(StreamWatchdog.sleep(idle: 89.8, timeout: 90) == 1, "sleep at least 1 s")
    check(StreamWatchdog.sleep(idle: 90, timeout: 90) == nil && StreamWatchdog.sleep(idle: 200, timeout: 90) == nil, "silent 90 s → reconnect")

    // Fullscreen: no poll normally, slow poll while fullscreen.
    check(FullscreenFallback.pollInterval(isFullscreen: false) == 10, "10 s safety poll when not fullscreen")
    check(FullscreenFallback.pollInterval(isFullscreen: true) == 15, "15 s fallback poll while fullscreen")
    check(FullscreenFallback.settleDelays.allSatisfy { $0 > 0 && $0 <= 8 } && FullscreenFallback.settleDelays.max() == 8, "settle re-checks up to 8 s")
}

// MARK: Housekeeping (v0.8.1: one timer for every deadline)
do {
    let up: TimeInterval = 1_000, wall: TimeInterval = 1_790_000_000
    check(Housekeeping.plan(HousekeepingDeadlines(), uptime: up, wall: wall) == nil, "housekeeping: nothing armed = no timer")

    // Earliest deadline wins across both clocks; the tolerance never lets it run past another task's window.
    let mixed = HousekeepingDeadlines(quiet: up + 120, fidget: up + 60, dndEnd: wall + 30)
    let p1 = Housekeeping.plan(mixed, uptime: up, wall: wall)
    check(p1?.delay == 30 && p1?.tolerance == 1 && p1?.tasks == [.dndEnd], "housekeeping: earliest (勿扰 end) first: \(String(describing: p1))")

    // Deadlines inside the window coalesce into one wake-up.
    let close = HousekeepingDeadlines(quiet: up + 120, fidget: up + 115)
    let p2 = Housekeeping.plan(close, uptime: up, wall: wall)
    check(p2?.delay == 115 && abs((p2?.tolerance ?? 0) - 11.5) < 1e-9 && p2?.tasks == [.quiet, .fidget], "housekeeping: quiet + fidget coalesce: \(String(describing: p2))")
    check(Housekeeping.due(close, uptime: up + 115, wall: wall + 115) == [.fidget], "housekeeping: only the due one runs")
    check(Housekeeping.due(close, uptime: up + 121, wall: wall + 121) == [.quiet, .fidget], "housekeeping: run order")
    check(Housekeeping.due(HousekeepingDeadlines(doze: up, hideEnd: wall - 5), uptime: up, wall: wall) == [.hideEnd, .doze], "housekeeping: wall-clock ends run first")
    check(Housekeeping.plan(HousekeepingDeadlines(rotation: up - 10), uptime: up, wall: wall)?.delay == 0, "housekeeping: overdue fires at once")

    // Tolerance: ≥ 1 s, 10 %, capped at a minute; wall-clock ends 1 s.
    check(Housekeeping.tolerance(for: .fidget, delay: 5) == 1 && Housekeeping.tolerance(for: .quiet, delay: 120) == 12
          && Housekeeping.tolerance(for: .rotation, delay: 1800) == 60 && Housekeeping.tolerance(for: .dndEnd, delay: 3600) == 1,
          "housekeeping: tolerances")

    // Re-arm after an interaction: quiet / doze restart a full threshold from the interaction.
    var qc = DozeClock(threshold: IdleRules.quietAfter, now: up)
    var d = HousekeepingDeadlines(quiet: up + IdleRules.quietAfter, doze: up + IdleRules.dozeAfter)
    let later = up + 100
    qc.activity(now: later)
    d.quiet = later + qc.threshold
    d.doze = later + IdleRules.dozeAfter
    let p3 = Housekeeping.plan(d, uptime: later, wall: wall + 100)
    check(p3?.delay == IdleRules.quietAfter && p3?.tasks == [.quiet], "housekeeping: interaction pushes quiet a full 120 s out")
    check(qc.check(now: later + 119, blocked: false) == .wait(1) && qc.check(now: later + 120, blocked: false) == .doze, "housekeeping: quiet clock agrees")

    // 勿扰「今天之内」ends at local midnight, even when the Mac slept through it (uptime barely moved).
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    let evening = cal.date(from: DateComponents(year: 2026, month: 9, day: 29, hour: 23, minute: 30))!.timeIntervalSince1970
    var dnd = DNDState()
    dnd.turnOn(.today, now: evening, calendar: cal)
    let midnight = cal.date(from: DateComponents(year: 2026, month: 9, day: 30))!.timeIntervalSince1970
    let dd = HousekeepingDeadlines(fidget: nil, dndEnd: dnd.until)
    check(dnd.until == midnight && Housekeeping.plan(dd, uptime: up, wall: evening)?.delay == 30 * 60, "housekeeping: 勿扰 today → timer to midnight")
    check(Housekeeping.due(dd, uptime: up + 60, wall: midnight + 7 * 3600).contains(.dndEnd) && !dnd.isOn(now: midnight), "housekeeping: 勿扰 over after sleeping past midnight")

    // A 5-minute hide whose time passed while the Mac slept: due on wake (re-arm), and it expires.
    var hs = HideState()
    hs.hide(.fiveMinutes, now: wall)
    let hd = HousekeepingDeadlines(hideEnd: hs.until)
    check(Housekeeping.plan(hd, uptime: up, wall: wall)?.delay == 300, "housekeeping: hide end in 5 min")
    check(Housekeeping.due(hd, uptime: up + 2, wall: wall + 600) == [.hideEnd] && hs.expire(now: wall + 600) && !hs.isHidden, "housekeeping: hide ends after sleep")

    // Fidgets are only scheduled while animating and visible; a fresh wait when they come back.
    check(Housekeeping.fidgetsArmed(pose: .idle, hidden: false, paused: false), "fidgets armed when idle")
    check(!Housekeeping.fidgetsArmed(pose: .quiet, hidden: false, paused: false) && !Housekeeping.fidgetsArmed(pose: .doze, hidden: false, paused: false)
          && !Housekeeping.fidgetsArmed(pose: .idle, hidden: true, paused: false) && !Housekeeping.fidgetsArmed(pose: .idle, hidden: false, paused: true),
          "no fidget timer in quiet / doze / hidden / paused")
    check(Housekeeping.fidgetDeadline(current: 50, armed: true, now: 10, delay: 99) == 50, "fidget deadline kept")
    check(Housekeeping.fidgetDeadline(current: nil, armed: true, now: 10, delay: 60) == 70, "fidget deadline drawn")
    check(Housekeeping.fidgetDeadline(current: 50, armed: false, now: 10, delay: 60) == nil, "fidget deadline dropped")

    // Busy: 5 s like v0.8, then backing off to 30 s.
    check((1...6).map { Housekeeping.blockedRetry(attempt: $0) } == [5, 5, 10, 20, 30, 30], "blocked retry backoff")
}

// MARK: v0.10 personal tools
do {
    let cfg = PomodoroConfig()
    check(cfg.focus == 1500 && cfg.shortBreak == 300 && cfg.longBreak == 900 && cfg.roundsPerLong == 4, "pomodoro defaults")
    var p = PomodoroState.idle
    check(p.phase == .idle && p.remaining(now: 0) == nil && !p.isPaused && p.focusStatus == nil, "pomodoro idle")
    p.start(now: 1000, config: cfg)
    check(p.phase == .focus && p.remaining(now: 1000) == 1500 && p.remaining(now: 1100) == 1400 && p.remaining(now: 9999) == 0, "pomodoro start: 1500 s remaining")
    check(p.advance(now: 2000, config: cfg) == nil, "pomodoro not due → nil")
    check(p.focusStatus == FocusStatus(phase: "focus", until: 2_500_000), "pomodoro focus status in ms")
    var now = 1000.0
    var events: [PomodoroEvent] = []
    for round in 1...4 {
        if round > 1 { p.start(now: now, config: cfg) }
        now = p.until!
        events.append(p.advance(now: now, config: cfg)!)
        check(p.focusStatus == nil, "no focus status during a break (round \(round))")
        now = p.until!
        check(p.advance(now: now, config: cfg) == .breakDone && p.phase == .idle && p.until == nil, "break ends → idle (round \(round))")
    }
    check(events == [.focusDone(next: .shortBreak), .focusDone(next: .shortBreak), .focusDone(next: .shortBreak), .focusDone(next: .longBreak)], "4th focus → long break: \(events)")
    check(p.completedFocus == 0, "long break over → round count restarts")
    var q = PomodoroState.idle
    q.start(now: 0, config: cfg); _ = q.advance(now: 1500, config: cfg)
    check(q.phase == .shortBreak && q.until == 1800 && q.completedFocus == 1, "short break lasts 300 s from the end")
    q.skipBreak()
    check(q.phase == .idle && q.until == nil && q.completedFocus == 1, "skipBreak → idle, keeps rounds")
    q.start(now: 0, config: cfg); q.skipBreak()
    check(q.phase == .focus, "skipBreak ignored during focus")
    var r = PomodoroState.idle
    r.start(now: 0, config: cfg)
    r.pause(now: 600)
    check(r.isPaused && r.until == nil && r.pausedRemaining == 900 && r.remaining(now: 5000) == 900 && r.focusStatus == nil, "pause keeps remaining, no focus status")
    check(r.advance(now: 99999, config: cfg) == nil, "paused never advances")
    r.pause(now: 700)
    check(r.pausedRemaining == 900, "second pause is a no-op")
    r.resume(now: 5000)
    check(!r.isPaused && r.until == 5900 && r.remaining(now: 5000) == 900 && r.pausedRemaining == nil, "resume continues with the saved time")
    r.stop()
    check(r == .idle && r.completedFocus == 0, "stop → idle, rounds cleared")
    var s = PomodoroState.idle
    s.start(now: 0, config: cfg)
    check(s.advance(now: 100_000, config: cfg) == .focusDone(next: .shortBreak) && s.until == 100_300 && s.phase == .shortBreak, "sleep: one step, next phase from now")
    check(s.advance(now: 100_000, config: cfg) == nil, "…and no second step in the same call")
    var j = PomodoroState.idle
    j.start(now: 123.5, config: cfg); j.pause(now: 200); j.completedFocus = 2
    check(try JSONDecoder().decode(PomodoroState.self, from: JSONEncoder().encode(j)) == j, "pomodoro state JSON roundtrip")
    check(try JSONDecoder().decode(PomodoroState.self, from: Data("{}".utf8)) == .idle, "pomodoro state: empty JSON = idle")
    check(try JSONDecoder().decode(PomodoroConfig.self, from: Data(#"{"focus":60}"#.utf8)).focus == 60, "pomodoro config: missing keys default")
}

do {
    let f = FocusStatus(phase: "focus", until: 10 * 60_000)
    check(f.minutesLeft(nowMs: 0) == 10 && f.minutesLeft(nowMs: 1) == 10 && f.minutesLeft(nowMs: 540_001) == 1 && f.minutesLeft(nowMs: 539_000) == 2, "focus minutes round up")
    check(f.minutesLeft(nowMs: 600_000) == 1 && f.minutesLeft(nowMs: 700_000) == 1, "focus minutes at least 1")
    check(f.isActive(nowMs: 599_999) && !f.isActive(nowMs: 600_000), "focus isActive")
    check(try JSONDecoder().decode(FocusStatus.self, from: JSONEncoder().encode(f)) == f, "focus JSON roundtrip")
}

do {
    var r = ActiveTimeReminder(interval: 3600)
    check(!r.tick(now: 1000, idleSeconds: 0, blocked: false) && r.activeSeconds == 0, "first tick only records the time")
    check(!r.tick(now: 1060, idleSeconds: 3, blocked: false) && r.activeSeconds == 60, "active time accumulates")
    check(!r.tick(now: 1120, idleSeconds: 299, blocked: false) && r.activeSeconds == 120, "idle < 300 still counts as active")
    check(!r.tick(now: 1180, idleSeconds: 300, blocked: false) && r.activeSeconds == 0, "away ≥ 300 s resets")
    var c = ActiveTimeReminder(interval: 3600)
    _ = c.tick(now: 0, idleSeconds: 0, blocked: false)
    _ = c.tick(now: 36_000, idleSeconds: 0, blocked: false)
    check(c.activeSeconds == 0, "B2: a 10 h gap is sleep, not work (starts over): \(c.activeSeconds)")
    var gap = ActiveTimeReminder(interval: 3600)
    _ = gap.tick(now: 0, idleSeconds: 0, blocked: false)
    _ = gap.tick(now: 420, idleSeconds: 0, blocked: false)
    check(gap.activeSeconds == 420, "B2: a gap of awayThreshold + 120 still counts as work: \(gap.activeSeconds)")
    _ = gap.tick(now: 841, idleSeconds: 0, blocked: false)
    check(gap.activeSeconds == 0 && gap.lastTick == 841, "B2: one second more → away (reset, nothing added)")
    var short = ActiveTimeReminder(interval: 60)
    _ = short.tick(now: 0, idleSeconds: 0, blocked: false)
    _ = short.tick(now: 400, idleSeconds: 0, blocked: false)
    check(short.activeSeconds == 120, "dt cap floor is 120 s: \(short.activeSeconds)")
    var d = ActiveTimeReminder(interval: 300)
    _ = d.tick(now: 0, idleSeconds: 0, blocked: false)
    check(!d.tick(now: 100, idleSeconds: 0, blocked: false) && !d.tick(now: 200, idleSeconds: 0, blocked: false), "not due yet")
    check(d.tick(now: 300, idleSeconds: 0, blocked: false) && d.showing, "due → true, showing")
    check(!d.tick(now: 360, idleSeconds: 0, blocked: false) && !d.tick(now: 420, idleSeconds: 0, blocked: false), "showing → no repeat")
    d.done(now: 430)
    check(!d.showing && d.activeSeconds == 0 && d.snoozeUntil == nil, "done resets")
    check(!d.tick(now: 490, idleSeconds: 0, blocked: false) && d.activeSeconds == 60, "counts again after done")
    var b = ActiveTimeReminder(interval: 120)
    _ = b.tick(now: 0, idleSeconds: 0, blocked: true)
    check(!b.tick(now: 100, idleSeconds: 0, blocked: true) && !b.tick(now: 200, idleSeconds: 0, blocked: true) && !b.showing, "blocked → not shown")
    check(b.activeSeconds >= 120, "blocked keeps the pending state")
    check(b.tick(now: 260, idleSeconds: 0, blocked: false) && b.showing, "unblocked → fires")
    var z = ActiveTimeReminder(interval: 120)
    _ = z.tick(now: 0, idleSeconds: 0, blocked: false)
    check(z.tick(now: 120, idleSeconds: 0, blocked: false), "due")
    z.snooze(now: 130)
    check(!z.showing && z.snoozeUntil == 730 && z.activeSeconds == 120, "snooze: 600 s, active time stays")
    check(!z.tick(now: 190, idleSeconds: 0, blocked: false) && !z.tick(now: 400, idleSeconds: 0, blocked: false) && !z.tick(now: 600, idleSeconds: 0, blocked: false), "snoozed → quiet")
    check(z.tick(now: 730, idleSeconds: 0, blocked: false) && z.showing, "snooze over → fires again")
    check(!z.tick(now: 790, idleSeconds: 0, blocked: false), "…once")
    z.done(now: 800)
    check(z.snoozeUntil == nil, "done clears snooze")
    var aw = ActiveTimeReminder(interval: 120)
    _ = aw.tick(now: 0, idleSeconds: 0, blocked: false); _ = aw.tick(now: 120, idleSeconds: 0, blocked: false)
    aw.snooze(now: 121)
    _ = aw.tick(now: 200, idleSeconds: 400, blocked: false)
    check(aw.activeSeconds == 0 && aw.snoozeUntil == nil, "away also clears snooze")
    check(ActiveTimeReminder(interval: 3600).secondsUntilNextCheck() == 3600, "next check: full interval when fresh")
    var n = ActiveTimeReminder(interval: 3600); n.activeSeconds = 3590
    check(n.secondsUntilNextCheck() == 60, "next check: at least 60 s")
    n.activeSeconds = 1800
    check(n.secondsUntilNextCheck() == 1800, "next check: remaining time")
    n.activeSeconds = 4000
    check(n.secondsUntilNextCheck() == 60, "next check: overdue → 60 s")
    check(ActiveTimeReminder(interval: 30).secondsUntilNextCheck() == 60, "next check floor beats a tiny interval")
    check(try JSONDecoder().decode(ActiveTimeReminder.self, from: JSONEncoder().encode(z)) == z, "reminder JSON roundtrip")
    check(ActiveTimeReminder.awayThreshold == 300 && ActiveTimeReminder.snoozeDelay == 600, "reminder constants")
}

// MARK: Custom reminders
// v0.30: synced between my own devices, so the schedule is a fixed grid from the anchor (the moment it was switched on
// or its schedule changed): interval = anchor + k·N, daily = the times after the anchor. v0.29 restarted an interval
// from the moment its bubble showed; with several devices that moment differs per device, and every device must
// compute the same instants to agree on "this occurrence" (its record `occ/{id}`). The rules themselves are checked
// against the shared vectors (CustomReminderVectors.swift); these are hand-checked cases + the Mac's local keys.
do {
    typealias R = CustomReminderRules
    let sh = TimeZone(identifier: "Asia/Shanghai")!
    func at(_ day: Int, _ h: Int, _ m: Int = 0) -> Int64 { LocalClock.localToMs(year: 2026, month: 12, day: day, hour: h, minute: m, tz: sh) }

    let times = CustomReminder.Schedule.parseDailyTimes("16:00，10:00, 12:00, 10:00")
    check(times == [600, 720, 960] && CustomReminder.Schedule.parseDailyTimes("10:00, 24:00") == nil,
          "custom reminder: validates, sorts and deduplicates fixed times")
    check(CustomReminder.Schedule.parseDailyTimes("9:30、12：00；16:00, ") == [570, 720, 960]
          && CustomReminder.Schedule.parseDailyTimes("１０:００") == nil, "custom reminder: lenient separators, ASCII digits only")
    check(CustomReminder.titleLimit == 40 && CustomReminder.maxCount == 20 && CustomReminder.catchUp == 7_200,
          "custom reminder: limits")

    let id = "0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a"
    let daily = R.Reminder(id: id, title: "休息", schedule: .daily(minutes: [600, 960]), enabled: true, anchor: at(11, 9), updatedAt: at(11, 9), device: "mac")
    check(R.due(daily, run: nil, now: at(11, 10), tz: sh) == .show(occ: at(11, 10), snoozed: false), "custom reminder: daily 10:00 fires")
    check(R.due(daily, run: .init(handled: at(11, 10)), now: at(11, 10, 1), tz: sh) == .wait(wake: at(11, 16)),
          "custom reminder: handled → waits for 16:00")
    check(R.due(daily, run: .init(handled: at(11, 10)), now: at(12, 9), tz: sh) == .skip(occ: at(11, 16)),
          "custom reminder: yesterday's 16:00 is skipped at 09:00")
    check(R.due(daily, run: .init(handled: at(11, 10), snooze: .init(occ: at(11, 10), until: at(11, 10, 10))), now: at(11, 10, 10), tz: sh)
          == .show(occ: at(11, 10), snoozed: true), "custom reminder: 等会儿 asks again after 10 minutes")
    let interval = R.Reminder(id: id, title: "走一走", schedule: .interval(minutes: 45), enabled: true, anchor: at(11, 9), updatedAt: 0, device: "")
    check(R.due(interval, run: nil, now: at(11, 10, 30), tz: sh) == .show(occ: at(11, 10, 30), snoozed: false)
          && R.nextOccurrence(interval, after: at(11, 10, 40), tz: sh) == at(11, 11, 15),
          "custom reminder: interval on a fixed grid (a late show does not move the next one)")

    // edited(): keeps the anchor only when it stays on with the same schedule.
    let t0 = Date(timeIntervalSince1970: 1_765_440_000), t1 = t0.addingTimeInterval(600)
    let r0 = CustomReminder(title: "喝药", schedule: .interval(minutes: 30), anchor: t0)
    check(r0.edited(title: "改名", schedule: .interval(minutes: 30), enabled: true, at: t1, device: "mac").anchor == t0, "custom reminder: rename keeps the anchor")
    check(r0.edited(title: "喝药", schedule: .interval(minutes: 40), enabled: true, at: t1).anchor == t1, "custom reminder: new schedule restarts the anchor")
    check(r0.edited(title: "喝药", schedule: .interval(minutes: 30), enabled: false, at: t1).anchor == nil, "custom reminder: pause clears the anchor")
    check(r0.edited(title: "x", schedule: .interval(minutes: 30), enabled: true, at: t1, device: "mac").updatedAt == t1, "custom reminder: edit stamps updatedAt")

    // The local key: v0.29's shape still decodes (snoozeUntil kept), and the new shape decodes with the old field set.
    let old = #"[{"id":"0B0E6C4E-8F37-4D0A-9A7B-1F2E3D4C5B6A","title":"吃药","schedule":{"daily":{"minutes":[600,960]}},"anchor":787000000,"snoozeUntil":787000600}]"#
    let decoded = try? JSONDecoder().decode([CustomReminder].self, from: Data(old.utf8))
    check(decoded?.first?.wireId == id && decoded?.first?.snoozeUntil != nil && decoded?.first?.updatedAt == nil
          && decoded?.first?.anchor == Date(timeIntervalSinceReferenceDate: 787_000_000), "custom reminder: v0.29 local key decodes")
    struct OldShape: Codable { let id: UUID; let title: String; let schedule: CustomReminder.Schedule; var anchor: Date?; var snoozeUntil: Date? }
    var stamped = decoded!.first!
    stamped.updatedAt = t1
    stamped.device = "mac"
    let back = try? JSONDecoder().decode([OldShape].self, from: JSONEncoder().encode([stamped]))
    check(back?.first?.title == "吃药" && back?.first?.anchor == stamped.anchor, "custom reminder: v0.29 decoder reads the v0.30 local key")

    // Wire ↔ cache: ms on the wire, Date locally; ids lower-case.
    let wire = R.item(stamped)
    let leaf = R.encodeItem(wire)
    check(leaf["anchor"] as? Int64 == R.ms(stamped.anchor!) && leaf["updatedAt"] as? Int64 == R.ms(t1)
          && (leaf["schedule"] as? [String: Any])?["times"] as? [String] == ["10:00", "16:00"], "custom reminder: wire leaf in ms with HH:mm times")
    var noSnooze = stamped
    noSnooze.snoozeUntil = nil
    check(R.decodeItem(key: id, value: leaf) == wire && wire.reminder.flatMap(R.cache) == noSnooze,
          "custom reminder: leaf → item → cache round trip")

    // Migration + merge: a v0.29 reminder (stamped) is uploaded; a newer remote tombstone deletes the other one.
    let other = "1c1f7d5f-9048-4e1b-8b8c-2031425364a7"
    var local = CustomRemindersSyncState().items([stamped])
    local[other] = .reminder(R.Reminder(id: other, title: "本地", schedule: .interval(minutes: 30), enabled: true, anchor: 1, updatedAt: 100, device: "mac"))
    let remote: [String: R.Item] = [other: .tombstone(id: other, updatedAt: 200, device: "web-1")]
    let m = R.mergeItems(local: local, remote: remote)
    check(m.upload == [id] && m.changed == [other] && m.items[other]?.isTombstone == true, "custom reminder: migration uploads, newer tombstone deletes")

    // Run + sync state persist; bad data reads as empty.
    let key = "lulu-custom-reminder-test-\(UUID())"
    let defaults = UserDefaults(suiteName: key)!
    defer { defaults.removePersistentDomain(forName: key) }
    let store = PersonalToolsStore(defaults: defaults)
    check(store.customReminders.isEmpty && store.customRemindersRun.isEmpty && store.customRemindersSync == CustomRemindersSyncState(),
          "custom reminder: fresh profile is empty")
    store.customReminders = [stamped]
    store.customRemindersRun = [id: .init(handled: 5, snooze: .init(occ: 5, until: 6))]
    var sync = CustomRemindersSyncState(target: "hosted|R1X|lulu")
    sync.tombstones[other] = .init(updatedAt: 200, device: "web-1")
    sync.pendingOcc[id] = R.jsonValue(R.occLeaf(.init(occ: 5, state: .done, device: "mac", at: 7)))
    store.customRemindersSync = sync
    let again = PersonalToolsStore(defaults: defaults)
    check(again.customReminders == [stamped] && again.customRemindersRun[id]?.snooze?.until == 6 && again.customRemindersSync == sync,
          "custom reminder: cache, run and sync state persist")
    check(R.decodeOcc(R.anyValue(again.customRemindersSync.pendingOcc[id]!))?.state == .done, "custom reminder: pending occ leaf survives")
    defaults.set(Data("{bad".utf8), forKey: "customRemindersRun")
    defaults.set(Data("[1]".utf8), forKey: "customRemindersSync")
    check(again.customRemindersRun.isEmpty && again.customRemindersSync == CustomRemindersSyncState(), "custom reminder: bad local data = empty")
    check(sync.items([]).count == 1 && R.prunable(sync.items([])[other]!, now: 200 + R.tombstoneKeepMs + 1), "custom reminder: old tombstones are pruned")

    let nextDue = Date(timeIntervalSince1970: 1_765_440_000).timeIntervalSince1970
    check(Housekeeping.due(HousekeepingDeadlines(customReminders: nextDue), uptime: 1, wall: nextDue) == [.customReminders],
          "custom reminder: the housekeeping timer uses the wall clock")
}

do {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    let day1 = cal.date(from: DateComponents(year: 2026, month: 10, day: 4, hour: 23, minute: 30))!
    let day1b = cal.date(from: DateComponents(year: 2026, month: 10, day: 4, hour: 8))!
    let day2 = cal.date(from: DateComponents(year: 2026, month: 10, day: 5, hour: 0, minute: 5))!
    var w = WaterLog()
    check(w.cups(on: day1, calendar: cal) == 0, "empty water log")
    w.add(now: day1b, calendar: cal); w.add(now: day1, calendar: cal)
    check(w.day == "2026-10-04" && w.cups == 2 && w.cups(on: day1, calendar: cal) == 2, "water adds up within a day")
    check(w.cups(on: day2, calendar: cal) == 0, "next day reads 0")
    w.add(now: day2, calendar: cal)
    check(w.day == "2026-10-05" && w.cups == 1, "adding on a new day restarts at 1")
    check(try JSONDecoder().decode(WaterLog.self, from: JSONEncoder().encode(w)) == w, "water log JSON roundtrip")
}

do {
    let s = ToolsSettings()
    check(!s.waterEnabled && !s.standEnabled && s.waterInterval == 3600 && s.standInterval == 2700 && s.pomodoro == PomodoroConfig(), "tools settings defaults (reminders off)")
    check(try JSONDecoder().decode(ToolsSettings.self, from: Data("{}".utf8)) == s, "tools settings: empty JSON = defaults")
    check(try JSONDecoder().decode(ToolsSettings.self, from: Data(#"{"waterEnabled":true,"future":1}"#.utf8)).waterEnabled, "tools settings: unknown keys ignored")
    let suite = "lulupet.test-tools-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    let store = PersonalToolsStore(defaults: defaults)
    check(store.settings == ToolsSettings() && store.pomodoro == .idle && store.waterLog == WaterLog() && store.reminder(.water) == nil && store.reminder(.stand) == nil, "store: empty defaults")
    var ns = ToolsSettings(); ns.waterEnabled = true; ns.pomodoro.focus = 60; ns.standInterval = 1200
    store.settings = ns
    var ps = PomodoroState.idle; ps.start(now: 5, config: ns.pomodoro)
    store.pomodoro = ps
    store.waterLog = WaterLog(day: "2026-10-04", cups: 3)
    var rem = ActiveTimeReminder(interval: 600); rem.activeSeconds = 42; rem.showing = true
    store.setReminder(rem, for: .water)
    let again = PersonalToolsStore(defaults: UserDefaults(suiteName: suite)!)
    check(again.settings == ns && again.pomodoro == ps && again.waterLog.cups == 3 && again.reminder(.water) == rem && again.reminder(.stand) == nil, "store roundtrips through a second instance")
    check(defaults.data(forKey: "toolsSettings") != nil && defaults.data(forKey: "pomodoroState") != nil && defaults.data(forKey: "waterLog") != nil && defaults.data(forKey: "reminder.water") != nil, "store key names")
    store.setReminder(nil, for: .water)
    check(store.reminder(.water) == nil, "setReminder(nil) clears")
    defaults.set(Data("garbage".utf8), forKey: "toolsSettings")
    check(store.settings == ToolsSettings(), "store: garbage = defaults")
    defaults.removePersistentDomain(forName: suite)
    let cs = ConfigStore(profile: "test-\(UUID().uuidString)")
    PersonalToolsStore(defaults: cs.defaults).waterLog = WaterLog(day: "x", cups: 1)
    check(cs.defaults.data(forKey: "waterLog") != nil && cs.defaults.data(forKey: "config") == nil, "store writes into the profile's defaults, leaves config alone")
}

do {
    let f = FocusStatus(phase: "focus", until: 99_000)
    let dn = DNDStatus(mood: "busy", untilMs: 0)
    let pay = PresenceInfo.payload(lastSeen: 5, dnd: nil, focus: f)
    check(Set(pay.keys) == ["lastSeen", "focus"], "presence payload carries focus")
    check(Set(PresenceInfo.payload(lastSeen: 5, dnd: nil).keys) == ["lastSeen"], "presence payload without focus = old shape")
    for info in [PresenceInfo(lastSeen: 5, dnd: nil, focus: f), PresenceInfo(lastSeen: 5, dnd: dn, focus: f), PresenceInfo(lastSeen: 5, dnd: dn), PresenceInfo(lastSeen: 5)] {
        let data = try JSONSerialization.data(withJSONObject: PresenceInfo.payload(lastSeen: 5, dnd: info.dnd, focus: info.focus))
        check(PresenceInfo.decode(data) == info, "presence roundtrip focus=\(info.focus != nil) dnd=\(info.dnd != nil)")
    }
    check(PresenceInfo.decode(Data(#"{"lastSeen":1234}"#.utf8)) == PresenceInfo(lastSeen: 1234), "old presence (lastSeen only) still decodes")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"dnd":{"mood":"busy","until":0}}"#.utf8)) == PresenceInfo(lastSeen: 7, dnd: dn), "old presence (dnd only) still decodes")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"focus":"x"}"#.utf8)) == PresenceInfo(lastSeen: 7), "malformed focus ignored")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"focus":{"until":5}}"#.utf8))?.focus == FocusStatus(phase: "focus", until: 5), "focus without phase")
    let now = nowMs()
    check(Presence.reach(connected: true, info: PresenceInfo(lastSeen: now - 1000, focus: f), nowMs: now) == .online, "focus doesn't change reach")
}

do {
    let m = Message.remind(.water, from: .lulu, ts: 5)
    check(m.kind == .remind && m.kind.rawValue == "remind" && m.remind == .water && m.ackOf == nil && m.from == .lulu, "remind factory")
    check(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(m)) == m, "remind roundtrip (local)")
    let pay = try JSONSerialization.jsonObject(with: m.firebasePayload()) as! [String: Any]
    check(pay["kind"] as? String == "remind" && pay["remind"] as? String == "water" && pay["ackOf"] == nil && pay["id"] == nil, "remind firebase payload")
    let ack = Message.remind(.stand, from: .lumei, ackOf: "-Abc", ts: 6)
    let ackPay = try JSONSerialization.jsonObject(with: ack.firebasePayload()) as! [String: Any]
    check(ack.ackOf == "-Abc" && ackPay["ackOf"] as? String == "-Abc" && ackPay["remind"] as? String == "stand", "remind receipt ackOf")
    let dec = Message.decode(firebaseKey: "-K", value: ackPay)
    check(dec?.kind == .remind && dec?.remind == .stand && dec?.ackOf == "-Abc" && dec?.extra.isEmpty == true, "remind decodes from firebase, nothing leaks into extra")
    let future = Message.decode(firebaseKey: "-F", value: ["from": "lulu", "kind": "remind", "remind": "sleep", "ts": 9])
    check(future?.kind == .remind && future?.remind == nil, "unknown remind value → nil")
    let futurePay = try JSONSerialization.jsonObject(with: future!.firebasePayload()) as! [String: Any]
    check(futurePay["remind"] as? String == "sleep", "unknown remind value survives a re-encode")
    check(Message.decode(firebaseKey: "-T", value: ["from": "lulu", "kind": "text", "text": "hi", "ts": 1]) == Message(id: "-T", from: .lulu, kind: .text, text: "hi", ts: 1, v: nil), "plain text payload unchanged by v0.10 fields")
    check(Visits.deliveryAway(for: .remind) > 0, "remind has a delivery stay")
}

do {
    check(HousekeepingTask.pomodoro.isWallClock && !HousekeepingTask.water.isWallClock && !HousekeepingTask.stand.isWallClock, "pomodoro wall clock, water / stand monotonic")
    var d = HousekeepingDeadlines()
    check(d[.pomodoro] == nil && d[.water] == nil && d[.stand] == nil, "new deadlines default to nil")
    d.pomodoro = 1000; d.water = 50; d.stand = 70
    check(d[.pomodoro] == 1000 && d.delay(.pomodoro, uptime: 0, wall: 990) == 10, "pomodoro delay uses wall clock")
    check(d.delay(.water, uptime: 30, wall: 99999) == 20 && d.delay(.stand, uptime: 30, wall: 99999) == 40, "water / stand delays use uptime")
    check(Housekeeping.due(d, uptime: 60, wall: 990) == [.water], "only the due one runs")
    check(Housekeeping.due(d, uptime: 80, wall: 1000) == [.pomodoro, .water, .stand], "run order: pomodoro, water, stand")
    check(Housekeeping.plan(d, uptime: 0, wall: 995)?.tasks.first == .pomodoro, "plan picks the wall-clock pomodoro when earliest")
    check(HousekeepingDeadlines(quiet: 1, doze: 2, rotation: 3, fidget: 4, dndEnd: 5, hideEnd: 6).pomodoro == nil, "old initializer call still compiles")
}

// MARK: v0.10 PairChannel.setFocus → heartbeat carries focus
StubProtocol.replies = [
    "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
    "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "{\"lastSeen\":\(nowMs()),\"focus\":{\"phase\":\"focus\",\"until\":\(nowMs() + 600_000)}}"),
    "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
]
StubProtocol.requests = []
do {
    let fch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                          store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    nonisolated(unsafe) var seen: [FocusStatus?] = []
    await MainActor.run {
        fch.onPartnerFocus = { seen.append($0) }
        fch.start()
    }
    try? await Task.sleep(nanoseconds: 400_000_000)
    func heartbeatBodies() -> [[String: Any]] {
        StubProtocol.requests.filter { $0.method == "PUT" }.compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
    }
    check(!heartbeatBodies().isEmpty && heartbeatBodies().allSatisfy { $0["focus"] == nil }, "heartbeat has no focus before setFocus")
    let until = nowMs() + 300_000
    let before = heartbeatBodies().count
    await MainActor.run { fch.setFocus(FocusStatus(phase: "focus", until: until)) }
    try? await Task.sleep(nanoseconds: 300_000_000)
    let after = heartbeatBodies()
    let fo = after.last?["focus"] as? [String: Any]
    check(after.count == before + 1 && fo?["phase"] as? String == "focus" && (fo?["until"] as? NSNumber)?.int64Value == until, "setFocus sends a heartbeat at once, with focus")
    await MainActor.run { fch.setFocus(FocusStatus(phase: "focus", until: until)) }
    try? await Task.sleep(nanoseconds: 200_000_000)
    check(heartbeatBodies().count == after.count, "setFocus with the same value sends nothing")
    await MainActor.run { fch.setFocus(nil) }
    try? await Task.sleep(nanoseconds: 300_000_000)
    check(heartbeatBodies().last?["focus"] == nil && heartbeatBodies().count == after.count + 1, "setFocus(nil) clears it")
    await MainActor.run { fch.setFocus(FocusStatus(phase: "focus", until: nowMs() - 1)) }
    try? await Task.sleep(nanoseconds: 300_000_000)
    check(heartbeatBodies().last?["focus"] == nil, "an expired focus is never published")
    await MainActor.run {
        check(fch.partnerPresence?.focus?.phase == "focus" && fch.partnerFocus != nil, "partner presence carries focus")
        check(seen.count == 1 && seen[0]?.phase == "focus", "onPartnerFocus fired once")
        fch.stop()
    }
}
StubProtocol.replies = [:]

// MARK: v0.11 PairChannel identity: heartbeat carries it, partner identity + seat clash are exposed
do {
    let other = nowMs()
    StubProtocol.replies = [
        "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "{\"lastSeen\":\(other),\"character\":\"lulu\",\"mode\":\"friend\",\"device\":\"P-1\"}"),
        "GET /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{\"lastSeen\":\(other),\"device\":\"SOMEONE-ELSE\"}"),
        "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
    ]
    StubProtocol.requests = []
    let ich = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                          store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    nonisolated(unsafe) var ids: [PartnerIdentity] = []
    nonisolated(unsafe) var clashes: [Bool] = []
    nonisolated(unsafe) var presences = 0
    await MainActor.run {
        check(ich.partnerIdentity == PartnerIdentity(character: .lumei, mode: .couple) && !ich.seatClash && ich.identity == nil, "v0.11 channel: defaults before any read")
        ich.onPartnerIdentity = { ids.append($0) }
        ich.onSeatClash = { clashes.append($0) }
        ich.onPartnerPresence = { _ in presences += 1 }
        ich.start()
    }
    try? await Task.sleep(nanoseconds: 400_000_000)
    func puts() -> [[String: Any]] {
        StubProtocol.requests.filter { $0.method == "PUT" }.compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
    }
    func getsOfMySeat() -> Int { StubProtocol.requests.filter { $0.method == "GET" && $0.url.path.hasSuffix("/presence/lulu.json") }.count }
    check(!puts().isEmpty && puts().allSatisfy { $0["character"] == nil && $0["mode"] == nil && $0["device"] == nil }, "v0.11 channel: heartbeat has no identity before setIdentity (as before)")
    check(getsOfMySeat() == 0 && !ich.seatClash, "v0.11 channel: my seat is not polled before setIdentity")
    check(ids.count == 1 && ids[0] == PartnerIdentity(character: .lulu, mode: .friend) && presences >= 1, "v0.11 channel: partner presence → identity (character lulu, friend)")
    let before = puts().count
    await MainActor.run { ich.setIdentity(character: .lumei, mode: .friend, device: "ME") }
    try? await Task.sleep(nanoseconds: 300_000_000)
    let last = puts().last
    check(puts().count == before + 1 && last?["character"] as? String == "lumei" && last?["mode"] as? String == "friend" && last?["device"] as? String == "ME" && last?["lastSeen"] != nil, "v0.11 channel: setIdentity heartbeats at once with identity")
    await MainActor.run { ich.setIdentity(character: .lumei, mode: .friend, device: "ME") }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(puts().count == before + 1, "v0.11 channel: same identity → no extra heartbeat")
    // v0.12 place
    check(puts().allSatisfy { $0["place"] == nil }, "v0.12 channel: heartbeat has no place before setPlace (as before)")
    let wplace = WeatherPlace(name: "洛杉矶", admin: nil, country: "美国", latitude: 34.0522, longitude: -118.2437, timezone: "America/Los_Angeles")
    await MainActor.run { ich.setPlace(wplace) }
    try? await Task.sleep(nanoseconds: 300_000_000)
    let pl = puts().last?["place"] as? [String: Any]
    check(puts().count == before + 2 && pl?["name"] as? String == "洛杉矶" && pl?["latitude"] as? Double == 34.05 && puts().last?["character"] as? String == "lumei", "v0.12 channel: setPlace heartbeats at once with place (rounded), identity kept")
    await MainActor.run { ich.setPlace(wplace) }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(puts().count == before + 2, "v0.12 channel: same place → no extra heartbeat")
    await MainActor.run { ich.setPlace(nil) }
    try? await Task.sleep(nanoseconds: 300_000_000)
    check(puts().count == before + 3 && puts().last?["place"] == nil, "v0.12 channel: clearing the place heartbeats without it")
    await MainActor.run {
        check(ich.partnerPresence?.device == "P-1" && ich.partnerPresence?.mode == .friend, "v0.11 channel: partnerPresence exposes the whole PresenceInfo")
        ich.stop()
    }
    // seat clash is read on the next poll once identity is set: restart the loop
    // checks every 0.3 s here (default ~3 min); the clash needs two consecutive positive reads
    StubProtocol.requests = []
    await MainActor.run {
        ich.heartbeatInterval = 0.1; ich.presencePollInterval = 0.1; ich.seatCheckInterval = 0.3
        ich.start()
    }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(!ich.seatClash && clashes.isEmpty && getsOfMySeat() == 1, "v0.11 channel: one positive read is not yet a clash (read once at start)")
    try? await Task.sleep(nanoseconds: 1_100_000_000)
    await MainActor.run {
        check(ich.seatClash && clashes == [true] && ich.mySeatPresence?.device == "SOMEONE-ELSE", "v0.11 channel: two consecutive positive reads → seatClash")
        // my seat is read BEFORE the heartbeat PUT of the same iteration, and only every seatCheckInterval
        let first = StubProtocol.requests.first { $0.url.path.hasSuffix("/presence/lulu.json") }
        check(first?.method == "GET", "v0.11 channel: my seat is read before the first heartbeat PUT")
        check(getsOfMySeat() <= 5, "v0.11 channel: my seat is read once per seatCheckInterval, not on every poll (\(getsOfMySeat()) reads)")
        ich.stop()
    }
}
StubProtocol.replies = [:]
do {
    // the newest partner message's character is the fallback when presence has none
    let msg = "event: put\ndata: {\"path\":\"/-Z\",\"data\":{\"from\":\"lumei\",\"kind\":\"text\",\"text\":\"hi\",\"ts\":99,\"character\":\"lulu\"}}\n\n"
    StubProtocol.replies = [
        "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "{\"lastSeen\":\(nowMs())}"),
        "GET /pairs/PAIR/messages.json": .init(status: 200, body: msg, contentType: "text/event-stream"),
    ]
    let mch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                          store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    await MainActor.run { mch.start() }
    try? await Task.sleep(nanoseconds: 500_000_000)
    await MainActor.run {
        check(mch.partnerIdentity == PartnerIdentity(character: .lulu, mode: .couple), "v0.11 channel: partner message character is the fallback")
        mch.stop()
    }
}
StubProtocol.replies = [:]

// v0.10 partner: focus hold + remind water / stand
do {
    var focusing = PomodoroState.idle
    focusing.start(now: 1000, config: PomodoroConfig())
    check(Visits.isHoldingForFocus(state: focusing, now: 1100), "own focus running → holding visits")
    check(!Visits.isHoldingForFocus(state: focusing, now: 1000 + 1500), "own focus ended exactly → not holding")
    check(!Visits.isHoldingForFocus(state: .idle, now: 1100), "idle → not holding")
    var paused = focusing
    paused.pause(now: 1100)
    check(!Visits.isHoldingForFocus(state: paused, now: 1200), "paused focus → not holding")
    var brk = focusing
    _ = brk.advance(now: 3000, config: PomodoroConfig())
    check(brk.phase == .shortBreak && !Visits.isHoldingForFocus(state: brk, now: 3001), "break → not holding")

    let f = FocusStatus(phase: "focus", until: 10_000_000)
    check(Visits.partnerFocusHolds(f, partnerOnline: true, nowMs: 9_000_000), "partner online + focus → holds")
    check(!Visits.partnerFocusHolds(f, partnerOnline: false, nowMs: 9_000_000), "partner offline (stale focus) → no hold")
    check(!Visits.partnerFocusHolds(f, partnerOnline: true, nowMs: 10_000_000), "expired focus → no hold")
    check(!Visits.partnerFocusHolds(nil, partnerOnline: true, nowMs: 1), "no focus → no hold")
    check(Visits.partnerFocusLine(name: "噜妹", focus: f, nowMs: 10_000_000 - 12 * 60_000 + 5_000) == "噜妹正在专注 🍅 还剩 12 分钟", "partner focus line (rounded up)")
    check(Visits.partnerFocusLine(name: "噜噜", focus: f, nowMs: 10_000_000 - 100) == "噜噜正在专注 🍅 还剩 1 分钟", "partner focus line minimum 1 min")
    check(Visits.focusBounceLine == "TA 在专注，先放在 TA 那儿啦", "focus bounce line")

    let w = Visits.remindBubble(kind: .water, sender: "噜噜")
    check(w.line == "噜噜叫你喝水啦 💧" && w.comply == "喝了 ✓" && w.snooze == "等会儿", "water remind bubble")
    let st = Visits.remindBubble(kind: .stand, sender: "噜妹")
    check(st.line == "噜妹叫你起来动动 🧍" && st.comply == "好的 ✓" && st.snooze == "等会儿", "stand remind bubble")
    check(Visits.remindAckLine(.water) == "TA 喝啦 💧" && Visits.remindAckLine(.stand) == "TA 站起来啦", "ack lines")
    check(Visits.remindReactionKey(.water) == "remind_water" && Visits.remindReactionKey(.stand) == "remind_stand", "remind reaction keys")

    let call = Message.remind(.water, from: .lulu, ts: 5)
    let ack = Message.remind(.water, from: .lumei, ackOf: call.id, ts: 6)
    check(!Visits.isRemindAck(call) && Visits.isRemindAck(ack), "isRemindAck")
    check(Visits.remindHistoryLine(call, fromMe: true) == "💧 叫 TA 喝水" && Visits.remindHistoryLine(call, fromMe: false) == "💧 TA 叫你喝水", "history: water call")
    check(Visits.remindHistoryLine(ack, fromMe: false) == "💧 TA 喝啦" && Visits.remindHistoryLine(ack, fromMe: true) == "💧 你喝啦", "history: water ack")
    let sc = Message.remind(.stand, from: .lulu, ts: 7)
    check(Visits.remindHistoryLine(sc, fromMe: true) == "🧍 叫 TA 起来动动" && Visits.remindHistoryLine(Message.remind(.stand, from: .lumei, ackOf: sc.id, ts: 8), fromMe: false) == "🧍 TA 站起来啦", "history: stand")
    var unknownRemind = call
    unknownRemind.remindRaw = "dance"
    check(Visits.remindHistoryLine(unknownRemind, fromMe: false) == nil, "history: unknown remind value → nil (placeholder)")

    let label: (String) -> String? = { _ in nil }
    let away = AwaySummary.build([call, call, sc, ack, unknownRemind], stickerLabel: label)!
    check(away.waterCalls == 2 && away.standCalls == 1 && away.acks == 1 && away.unknown == 1 && away.total == 5, "away summary counts reminds")
    check(away.lines == ["💧 叫你喝水 ×2", "🧍 叫你起来动动", "✅ TA 回应了提醒", "✨ 1 条新版本消息"], "away summary remind lines")
    check(AwaySummary.build([sc], stickerLabel: label)!.sincerityLines == ["🧍 叫你起来动动"], "sincerity list has remind lines")
}

// MARK: v0.11 modes (docs/superpowers/specs/2026-10-05-modes-design.md)
do {
    // Today's exact config JSON (written by every version before v0.11): no mode / character.
    let todayConfig = #"{"role":"lumei","pairCode":"ABCDEFGHJKLMNPQRSTUVWXYZ","databaseURL":"https://x-default-rtdb.firebaseio.com"}"#
    let old = try JSONDecoder().decode(AppConfig.self, from: Data(todayConfig.utf8))
    check(old.mode == nil && old.character == nil && old.effectiveMode == .couple && old.myCharacter == .lumei, "v0.11: today's config loads as couple / seat character")
    check(old.isComplete == AppConfig(role: .lumei, pairCode: old.pairCode, databaseURL: old.databaseURL).isComplete && old.isComplete, "v0.11: today's config isComplete unchanged")
    let reenc = String(data: try JSONEncoder().encode(old), encoding: .utf8)!
    check(!reenc.contains("mode") && !reenc.contains("character"), "v0.11: nil mode / character are not written")
    let ms = ConfigStore(profile: "test-\(UUID().uuidString)")
    ms.defaults.set(Data(todayConfig.utf8), forKey: "config")
    check(ms.load() == old, "v0.11: store loads today's config")
    // new fields round-trip; unknown values never make the whole config unreadable
    let fr = AppConfig(role: .lulu, pairCode: old.pairCode, databaseURL: old.databaseURL, mode: .friend, character: .lumei)
    check(try JSONDecoder().decode(AppConfig.self, from: JSONEncoder().encode(fr)) == fr && fr.effectiveMode == .friend && fr.myCharacter == .lumei, "v0.11: mode / character roundtrip")
    let future = try JSONDecoder().decode(AppConfig.self, from: Data(#"{"role":"lulu","pairCode":"x","databaseURL":"","mode":"triangle","character":"bob"}"#.utf8))
    check(future.mode == nil && future.character == nil && future.effectiveMode == .couple, "v0.11: unknown mode / character decode as nil")
    // solo: only a role is needed; code / URL are kept
    let solo = AppConfig(role: .lulu, pairCode: "", databaseURL: "", mode: .solo)
    check(solo.isComplete && !AppConfig(role: .lulu, pairCode: "", databaseURL: "", mode: .couple).isComplete && !AppConfig(role: .lulu, pairCode: "", databaseURL: "", mode: .friend).isComplete, "v0.11: solo isComplete without code / URL")
    check(AppConfig(role: .lulu, pairCode: code, databaseURL: "https://x.firebaseio.com", mode: .solo).pairCode == code, "v0.11: solo keeps pair code")
    // enums
    check(PetCharacter.lulu.displayName == "噜噜" && PetCharacter.lumei.displayName == "噜妹" && PetCharacter.lulu.other == .lumei && PetCharacter.lumei.other == .lulu, "v0.11: PetCharacter names / other")
    check(PetCharacter(.lulu) == .lulu && PetCharacter(.lumei) == .lumei && PetCharacter.allCases.map(\.rawValue) == Role.allCases.map(\.rawValue), "v0.11: PetCharacter(seat)")
    check(PairMode.allCases == [.solo, .couple, .friend] && !PairMode.solo.isPaired && PairMode.couple.isPaired && PairMode.friend.isPaired, "v0.11: PairMode.isPaired")
    // deviceId persists
    let d1 = ms.deviceId
    check(!d1.isEmpty && ms.deviceId == d1, "v0.11: deviceId stable within a store")
    check(ms.defaults.string(forKey: "deviceId") == d1, "v0.11: deviceId persisted under `deviceId`")
    check({ let o = ConfigStore(profile: "test-other-\(UUID().uuidString)"); defer { o.wipe() }; return o.deviceId != d1 }(), "v0.11: deviceId differs per profile")
    ms.wipe()
}

do {
    // presence: old (no new fields) and new payloads
    let oldP = PresenceInfo.decode(Data(#"{"lastSeen":1000,"dnd":{"mood":"busy","until":0}}"#.utf8))!
    check(oldP.character == nil && oldP.mode == nil && oldP.device == nil && oldP.lastSeen == 1000 && oldP.dnd?.mood == "busy", "v0.11: old presence decodes with nil identity")
    let newP = PresenceInfo.decode(Data(#"{"lastSeen":2000,"character":"lumei","mode":"friend","device":"D-1"}"#.utf8))!
    check(newP.character == .lumei && newP.mode == .friend && newP.device == "D-1", "v0.11: new presence fields decode")
    let oddP = PresenceInfo.decode(Data(#"{"lastSeen":3,"character":"bob","mode":7,"device":5}"#.utf8))!
    check(oddP.character == nil && oddP.mode == nil && oddP.device == nil, "v0.11: unknown presence identity values → nil")
    let plain = PresenceInfo.payload(lastSeen: 5, dnd: nil)
    check(Set(plain.keys) == ["lastSeen"], "v0.11: payload without identity is byte-compatible")
    let full = PresenceInfo.payload(lastSeen: 5, dnd: nil, character: .lulu, mode: .solo, device: "X")
    check(full["character"] as? String == "lulu" && full["mode"] as? String == "solo" && full["device"] as? String == "X" && full["lastSeen"] as? Int64 == 5, "v0.11: payload carries identity")
    let rt = PresenceInfo.decode(try JSONSerialization.data(withJSONObject: full))!
    check(rt.character == .lulu && rt.mode == .solo && rt.device == "X", "v0.11: presence identity roundtrip")
    check(PresenceInfo(lastSeen: 1) == PresenceInfo(lastSeen: 1, dnd: nil, focus: nil), "v0.11: PresenceInfo old init still works")

    // messages
    let withC = Message(from: .lulu, kind: .text, text: "hi", ts: 9, character: .lumei)
    check(withC.character == .lumei, "v0.11: message init takes character")
    let wire = try JSONSerialization.jsonObject(with: withC.firebasePayload()) as! [String: Any]
    check(wire["character"] as? String == "lumei", "v0.11: message wire carries character")
    check(try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(withC)) == withC, "v0.11: message with character roundtrips")
    let noC = Message.decode(firebaseKey: "-K", value: ["from": "lulu", "kind": "text", "text": "x", "ts": 1])!
    check(noC.character == nil && noC.extra.isEmpty, "v0.11: message without character")
    let wireNoC = try JSONSerialization.jsonObject(with: Message.text("a", from: .lulu, ts: 1).firebasePayload()) as! [String: Any]
    check(wireNoC["character"] == nil, "v0.11: no character key when nil")
    let weird = Message.decode(firebaseKey: "-K", value: ["from": "lulu", "kind": "text", "ts": 1, "character": "bob"])!
    check(weird.character == nil && weird.extra["character"] == .string("bob"), "v0.11: unknown character → nil, raw kept in extra")
    let weirdWire = try JSONSerialization.jsonObject(with: weird.firebasePayload()) as! [String: Any]
    check(weirdWire["character"] as? String == "bob", "v0.11: unknown character re-encoded unchanged")

    // PartnerIdentity inference order
    var pi = PartnerIdentity.resolve(partnerSeat: .lumei, presence: PresenceInfo(lastSeen: 1, character: .lulu, mode: .friend), lastMessageCharacter: .lumei)
    check(pi.character == .lulu && pi.mode == .friend, "v0.11: partner identity: presence wins")
    pi = PartnerIdentity.resolve(partnerSeat: .lumei, presence: PresenceInfo(lastSeen: 1), lastMessageCharacter: .lulu)
    check(pi.character == .lulu && pi.mode == .couple, "v0.11: partner identity: then last message, mode defaults to couple")
    pi = PartnerIdentity.resolve(partnerSeat: .lumei, presence: nil, lastMessageCharacter: nil)
    check(pi == PartnerIdentity(character: .lumei, mode: .couple), "v0.11: partner identity: then seat default")
    pi = PartnerIdentity.resolve(partnerSeat: .lulu, presence: nil, lastMessageCharacter: nil)
    check(pi.character == .lulu, "v0.11: partner identity: seat lulu")

    // SeatClashMonitor
    do {
        var m = SeatClashMonitor(interval: 180)
        check(m.isDue(now: 0), "v0.11 monitor: due at start")
        check(m.record(read: true, now: 0) == nil && !m.clash, "v0.11 monitor: one positive read → not yet")
        check(m.isDue(now: 15), "v0.11 monitor: …its confirmation is due at the next poll")
        check(m.record(read: true, now: 15) == true && m.clash && !m.isDue(now: 16) && m.isDue(now: 195), "v0.11 monitor: 2 consecutive positives → clash; then every ~3 min")
        m = SeatClashMonitor(interval: 180)
        check(m.record(read: false, now: 0) == nil && !m.isDue(now: 100) && !m.isDue(now: 179) && m.isDue(now: 180), "v0.11 monitor: next check ~3 min later")
        check(m.record(read: true, now: 180) == nil && m.record(read: false, now: 195) == nil && !m.isDue(now: 200), "v0.11 monitor: a negative resets the streak (no clash)")
        check(m.record(read: true, now: 360) == nil && m.record(read: true, now: 375) == true && m.clash, "v0.11 monitor: 2 consecutive positives → clash")
        check(m.record(read: true, now: 555) == nil, "v0.11 monitor: still clashing, no repeat report")
        check(m.record(read: false, now: 735) == nil && m.clash && m.isDue(now: 750), "v0.11 monitor: one negative keeps the clash (confirmation due)")
        check(m.record(read: true, now: 750) == nil && m.clash && !m.isDue(now: 751), "v0.11 monitor: a positive in between resets the negative streak")
        check(m.record(read: false, now: 930) == nil && m.record(read: false, now: 945) == false && !m.clash, "v0.11 monitor: 2 consecutive negatives → resolved")
        check(m.record(read: false, now: 1125) == nil, "v0.11 monitor: no repeat report")
    }
    // SeatClash
    let now: Int64 = 1_000_000
    check(SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now - 1000, device: "OTHER"), myDevice: "ME", nowMs: now), "v0.11: clash: online + other device")
    check(!SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now - 1000, device: "ME"), myDevice: "ME", nowMs: now), "v0.11: no clash: my own device")
    check(!SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now - 1000), myDevice: "ME", nowMs: now), "v0.11: no clash: old client (no device)")
    check(!SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now - Presence.thresholdMs - 1, device: "OTHER"), myDevice: "ME", nowMs: now), "v0.11: no clash: other device is stale")
    check(!SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: 0, device: "OTHER"), myDevice: "ME", nowMs: now), "v0.11: no clash: signed off")
    check(!SeatClash.detect(mySeatPresence: nil, myDevice: "ME", nowMs: now), "v0.11: no clash: no presence")
}

do {
    // intimate tags in the built manifests
    let sdir = tmp.appendingPathComponent("Stickers11")
    try FileManager.default.createDirectory(at: sdir, withIntermediateDirectories: true)
    try #"[{"id":"kiss","label":"亲亲","file":"kiss.gif","intimate":true},{"id":"hi","label":"你好呀","file":"hi.gif"}]"#.data(using: .utf8)!.write(to: sdir.appendingPathComponent("stickers.json"))
    let sc = StickerCatalog(root: sdir)
    check(sc.stickers.map(\.intimate) == [true, false], "v0.11: sticker intimate parses (absent = false)")
    check(StickerCatalog(root: tmp.appendingPathComponent("Stickers")).stickers.allSatisfy { !$0.intimate }, "v0.11: old sticker json → not intimate")

    let croot = tmp.appendingPathComponent("Couples11")
    for (name, intimate) in [("kiss", true), ("dance", false), ("lone", false)] {
        try makeClip("Couples11/\(name)", frames: 1)
        let extra = intimate ? #","intimate":true"# : ""
        try #"{"frames":1,"delays":[0.1],"width":100,"height":200,"facing":"lulu-left"\#(extra)}"#.data(using: .utf8)!
            .write(to: croot.appendingPathComponent("\(name)/meta.json"))
    }
    let cat = CoupleCatalog(root: croot)
    check(cat.clip(named: "kiss")?.intimate == true && cat.clip(named: "dance")?.intimate == false, "v0.11: couple intimate parses (absent = false)")

    // ContentPolicy truth table
    let kiss = cat.clip(named: "kiss")!, dance = cat.clip(named: "dance")!
    let couple = ContentPolicy.couple
    check(couple.mode == .couple && couple.me == .lulu && couple.partner == .lumei && couple.allowsIntimate && couple.allowsCoupleClips, "v0.11: policy couple basics")
    check(couple.allowsCouple(kiss) && couple.allowsCouple(dance) && couple.allowsSticker(intimate: true) && couple.allowsSticker(intimate: false), "v0.11: couple allows everything")
    check(couple.allowsCouple(named: "kiss", catalog: cat) && !couple.allowsCouple(named: "nope", catalog: cat), "v0.11: allowsCouple(named:) — unknown name not allowed")
    check(couple.filterCouplePool(["kiss", "dance", "nope", "none"], catalog: cat) == ["kiss", "dance", "none"], "v0.11: couple pool keeps known + none")

    let friendDiff = ContentPolicy(myMode: .friend, partnerMode: .friend, me: .lulu, partner: .lumei)
    check(friendDiff.mode == .friend && friendDiff.allowsIntimate && !friendDiff.allowsIntimateAutomatically && friendDiff.prefersFriendActions
          && friendDiff.allowsCoupleClips, "v0.26: friend / different characters basics (intimate allowed, not automatically)")
    check(!friendDiff.allowsCouple(kiss) && friendDiff.allowsCouple(kiss, explicit: true) && friendDiff.allowsCouple(dance)
          && friendDiff.allowsSticker(intimate: true) && friendDiff.allowsSticker(intimate: false), "v0.26: friend: intimate stickers ok, intimate clips only when explicit")
    check(friendDiff.filterCouplePool(["kiss", "dance", "none"], catalog: cat) == ["dance", "none"]
          && friendDiff.filterCouplePool(["kiss", "dance", "none"], catalog: cat, explicit: true) == ["kiss", "dance", "none"], "v0.26: friend pool filtered unless explicit")
    check(couple.allowsIntimateAutomatically && !couple.prefersFriendActions, "v0.26: couple: intimate automatically, no friend-first")

    let friendSame = ContentPolicy(myMode: .friend, partnerMode: .friend, me: .lulu, partner: .lulu)
    check(!friendSame.allowsCoupleClips && !friendSame.allowsCouple(dance) && !friendSame.allowsCouple(kiss) && !friendSame.allowsCouple(kiss, explicit: true)
          && friendSame.filterCouplePool(["kiss", "dance", "none"], catalog: cat, explicit: true) == ["none"], "v0.11 / v0.26: friend same character: no couple clips, even explicit")

    let coupleSame = ContentPolicy(myMode: .couple, partnerMode: .couple, me: .lulu, partner: .lulu)
    check(coupleSame.allowsIntimate && !coupleSame.allowsCoupleClips, "v0.11: same character never gets two-person clips")

    let mixed = ContentPolicy(myMode: .couple, partnerMode: .friend, me: .lulu, partner: .lumei)
    check(mixed.mode == .friend && mixed.allowsIntimate && !mixed.allowsIntimateAutomatically && mixed.prefersFriendActions, "v0.11 / v0.26: either side friend → friend (friend first)")
    check(ContentPolicy(myMode: .friend, partnerMode: nil, me: .lulu, partner: .lumei).mode == .friend && ContentPolicy(myMode: .couple, partnerMode: nil, me: .lulu, partner: .lumei).mode == .couple, "v0.11: unknown partner mode follows mine")

    let solo = ContentPolicy(myMode: .solo, partnerMode: nil, me: .lumei, partner: nil)
    check(solo.mode == .solo && solo.partner == nil && !solo.allowsIntimate && !solo.allowsIntimateAutomatically && !solo.prefersFriendActions && !solo.allowsCoupleClips && !solo.allowsCouple(dance) && solo.filterCouplePool(["dance", "none"], catalog: cat) == ["none"], "v0.11: solo: nothing two-person")
    check(!ContentPolicy(myMode: .couple, partnerMode: .couple, me: .lulu, partner: nil).allowsCoupleClips, "v0.11: paired but partner unknown: no couple clips")

    // sounds
    let snd = SoundManifest.parseFull(Data(#"{"arrive":["a.m4a",{"file":"v4/S02.m4a","visitor":"lulu","intimate":true}],"hug_missyou":[{"file":"v4/S06.m4a","intimate":true}],"hug":["h.m4a",{"file":"v4/S06.m4a","intimate":true}]}"#.utf8))
    let sm = SoundManifest(entries: snd.entries, only: snd.only, intimate: snd.intimate)
    check(sm.files(for: "arrive", visitor: .lulu) == ["a.m4a", "v4/S02.m4a"] && sm.files(for: "arrive", visitor: .lulu, allowIntimate: false) == ["a.m4a"], "v0.11: intimate sound file skipped when not allowed")
    check(sm.files(for: "hug_missyou", visitor: nil, allowIntimate: false).isEmpty && sm.files(for: "hug_missyou", visitor: nil) == ["v4/S06.m4a"], "v0.11: all-intimate event is empty when not allowed")
    check(sm.files(for: "hug", visitor: nil, allowIntimate: false) == ["h.m4a"], "v0.11: category loses only its intimate file")
    check(sm.files(for: "arrive", visitor: .lumei, allowIntimate: false) == ["a.m4a"] && sm.files(for: "arrive", visitor: .lumei) == ["a.m4a"], "v0.11: visitor filter still applies")
    check(SoundManifest.parse(Data(#"{"x":[{"file":"f.m4a","intimate":true}]}"#.utf8))["x"] == ["f.m4a"], "v0.11: parse() unchanged shape")
    let kept = sm.resolved(exists: { $0 != "h.m4a" }).manifest
    check(kept.files(for: "hug", visitor: nil, allowIntimate: false).isEmpty && kept.files(for: "hug", visitor: nil) == ["v4/S06.m4a"], "v0.11: resolved keeps intimate flags")
    check(SoundManifest(entries: ["a": ["f"]]).files(for: "a", visitor: nil, allowIntimate: false) == ["f"], "v0.11: old manifest: nothing intimate")

    // v0.11 friends: clip choice under a policy (Visits.meetingCouple), fixtures kiss (intimate) / dance / lone
    var mrng = SystemRandomNumberGenerator()
    let coupleP = ContentPolicy.couple
    let friendP = friendDiff
    func pick(_ pool: [String], _ p: ContentPolicy, preferred: Visits.CoupleMove = .hug, last: String? = nil, explicit: Bool = false) -> String? {
        Visits.meetingCouple(pool: pool, preferred: preferred, catalog: cat, policy: p, last: last, explicitIntimate: explicit, using: &mrng)
    }
    check((0..<30).allSatisfy { _ in pick(["kiss"], coupleP) == "kiss" }, "v0.11 visits: couple keeps intimate clips")
    check((0..<30).allSatisfy { _ in pick(["kiss", "dance", "lone"], coupleP) != nil }, "v0.11 visits: couple: any pool clip")
    check((0..<30).allSatisfy { _ in pick(["kiss", "dance"], friendP) == "dance" }, "v0.11 visits: friend drops the intimate clip from the pool")
    check(pick(["kiss"], friendP) == nil, "v0.11 visits: friend + only intimate in pool → bothHappy (nil)")
    check(pick([], friendP, preferred: .kiss) == nil && pick([], friendP, preferred: .hug) == nil, "v0.11 visits: friend + built-in hug/kiss rule → nil (kiss/hug missing from allowed)")
    check(pick(["none", "kiss"], friendP) == nil && pick(["none"], coupleP) == nil, "v0.11 visits: 'none' stays a no-clip choice")
    check(pick(["dance", "nope"], friendP) == "dance", "v0.11 visits: unknown clip name is never picked under a filter")
    check((0..<10).allSatisfy { _ in pick(["kiss", "dance"], friendSame) == nil && pick(["kiss"], coupleSame) == nil }, "v0.11 visits: same character → never a couple clip")
    check(pick(["dance"], solo) == nil, "v0.11 visits: solo → no couple clip")
    check(pick(["dance"], mixed) == "dance" && pick(["kiss"], mixed) == nil, "v0.11 visits: one-sided friend filters intimate")
    // v0.26 「朋友动作优先」: an intimate sticker the user sent unlocks the intimate clips in friend mode; nothing else does
    check((0..<30).allSatisfy { _ in pick(["kiss"], friendP, explicit: true) == "kiss" && pick(["kiss"], mixed, explicit: true) == "kiss" },
          "v0.26 visits: friend + explicit intimate sticker → its intimate clip")
    check(pick([], friendP, preferred: .kiss, explicit: true) == "kiss", "v0.26 visits: friend + explicit → built-in kiss rule too")
    check((0..<30).allSatisfy { _ in pick(["kiss", "dance"], friendP) == "dance" }, "v0.26 visits: friend automatic choice stays friendly")
    check((0..<10).allSatisfy { _ in pick(["kiss"], friendSame, explicit: true) == nil }, "v0.26 visits: two of the same character + explicit → no couple clip (each pet its own happy + hearts)")
    check(pick(["kiss"], solo, explicit: true) == nil, "v0.26 visits: solo + explicit → nothing")
    check((0..<20).allSatisfy { _ in
        pick(["dance", "lone"], friendP, last: "dance") == "lone"
    }, "v0.11 visits: filtered pool still avoids repeating the last clip")
    // Couple default is the old chooser, bit for bit (same seed, same pick)
    check((0..<40).allSatisfy { seed in
        var ra = SeededRandom(seed: UInt64(seed)), rb = SeededRandom(seed: UInt64(seed))
        return Visits.meetingCouple(pool: ["kiss", "dance", "lone", "zzz"], preferred: .nuzzle, catalog: cat, policy: coupleP, last: "dance", using: &ra)
            == Visits.coupleName(pool: ["kiss", "dance", "lone", "zzz"], preferred: .nuzzle, available: cat.names, last: "dance", using: &rb)
    }, "v0.11 visits: couple default = the old chooser, same seed same pick")
    check(Visits.meetingCouple(pool: [], preferred: .kiss, catalog: cat, policy: coupleP, last: nil, using: &mrng) == "kiss", "v0.11 visits: couple built-in rule unchanged")
    // Mirroring: 噜噜 on the left in the source frames; each pet lands on its own side; same character → nil
    if let k = cat.clip(named: "kiss") {
        check(Visits.coupleMirrored(clip: k, host: .lulu, visitor: .lumei, hostIsLeft: true) == false, "v0.11 visits: lulu host on the left → as drawn")
        check(Visits.coupleMirrored(clip: k, host: .lulu, visitor: .lumei, hostIsLeft: false) == true, "v0.11 visits: lulu host on the right → mirrored")
        check(Visits.coupleMirrored(clip: k, host: .lumei, visitor: .lulu, hostIsLeft: true) == true, "v0.11 visits: lumei host on the left → mirrored")
        check(Visits.coupleMirrored(clip: k, host: .lumei, visitor: .lulu, hostIsLeft: false) == false, "v0.11 visits: lumei host on the right → as drawn")
        check(Visits.coupleMirrored(clip: k, host: .lulu, visitor: .lulu, hostIsLeft: true) == nil, "v0.11 visits: same character → no mirroring")
    } else { check(false, "v0.11 visits: kiss fixture") }

    // The shipped Resources carry the tags
    let res = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("Resources")
    if FileManager.default.fileExists(atPath: res.appendingPathComponent("Couples").path) {
        let real = CoupleCatalog(root: res.appendingPathComponent("Couples"))
        let intimateSet: Set<String> = ["hug", "kiss", "kiss_2", "nuzzle", "hug_slow", "hug_soft", "kiss_sit", "hug_sit", "hug_stand", "hug_kneel", "cuddle_bed", "comfort", "hug_bed", "sniff", "lean"]
        let tagged = Set(real.names.filter { real.clip(named: $0)?.intimate == true })
        check(tagged == intimateSet.intersection(real.names) && tagged.count == intimateSet.count, "v0.11: shipped couples: intimate tags match the spec (\(tagged.sorted()))")
        check(["dance", "happy", "bench", "walk", "wink", "flowers", "angry"].allSatisfy { real.clip(named: $0)?.intimate == false }, "v0.11: shipped couples: non-intimate stay untagged")
        let realSounds = SoundManifest(url: res.appendingPathComponent("Sounds/sounds.json"))
        check(realSounds.files(for: "hug_missyou", visitor: nil, allowIntimate: false).isEmpty && realSounds.files(for: "comfort_missyou", visitor: nil, allowIntimate: false).isEmpty, "v0.11: shipped sounds: missyou events are intimate")
        check(!realSounds.files(for: "arrive", visitor: .lulu, allowIntimate: false).contains("v4/S02.m4a") && realSounds.files(for: "arrive", visitor: .lulu).contains("v4/S02.m4a"), "v0.11: shipped sounds: S02 intimate")
        check(!realSounds.files(for: "hug", visitor: nil, allowIntimate: false).contains("v4/S06.m4a") && realSounds.files(for: "hug", visitor: nil).contains("v4/S06.m4a"), "v0.11: shipped sounds: S06 intimate")
        // friend lulu+lumei with the shipped clips: no kiss / hug ever, built-in rule falls to bothHappy
        let reactions = ReactionTable(url: res.appendingPathComponent("reactions.json"))
        var rr = SystemRandomNumberGenerator()
        let intimateNames = intimateSet.intersection(real.names)
        var leaked = false, played = 0
        for key in ["hug", "kiss", "nuzzle", "happy"] {
            let pool = reactions.reaction(kind: .sticker, stickerId: key)?.couples ?? []
            for _ in 0..<20 {
                if let n = Visits.meetingCouple(pool: pool, preferred: .hug, catalog: real, policy: friendP, last: nil, using: &rr) {
                    played += 1
                    if intimateNames.contains(n) { leaked = true }
                }
            }
        }
        check(!leaked, "v0.11 visits: shipped pools under friend policy never yield an intimate clip by themselves (\(played) non-intimate picks)")
        // v0.26: an explicit 抱抱 / 亲亲 sticker in friend mode (噜噜 + 噜妹) plays one of its own intimate clips
        for key in ["hug", "kiss", "mwah"] {
            let pool = reactions.reaction(kind: .sticker, stickerId: key)?.couples ?? []
            let picks = (0..<20).compactMap { _ in Visits.meetingCouple(pool: pool, preferred: .hug, catalog: real, policy: friendP, last: nil,
                                                                        explicitIntimate: true, using: &rr) }
            check(picks.count == 20 && picks.allSatisfy { pool.contains($0) && intimateNames.contains($0) }, "v0.26 visits: friend + explicit \(key) sticker → its intimate pool (\(Set(picks).sorted()))")
        }
        let realStickers = StickerCatalog(root: res.appendingPathComponent("Stickers"))
        check(realStickers.stickers.filter(\.intimate).map(\.id).sorted() == ["hug", "holdhands", "kiss", "nuzzle", "sleeptogether", "wink", "mwah", "mwah2", "anwei"].sorted(), "v0.11 / v0.15: shipped stickers: intimate set")
    }
} catch { check(false, "v0.11 manifests \(error)") }

// MARK: v0.11.2 app version + upgrade nudge
do {
    check(AppVersion("0.11.2") == AppVersion(0, 11, 2), "v0.11.2: AppVersion parses 0.11.2")
    check(AppVersion("v1.2") == AppVersion(1, 2, 0), "v0.11.2: AppVersion tolerates v prefix / short form")
    for bad in ["", "abc", "1.2.3.4", "1..2", "-1.0.0", "1.x", " ", "0.11.2-beta"] { check(AppVersion(bad) == nil, "v0.11.2: AppVersion garbage '\(bad)' = nil") }
    check(AppVersion(nil) == nil, "v0.11.2: AppVersion nil")
    check(AppVersion("0.9.0")! < AppVersion("0.11.0")! && AppVersion("0.11.2")! < AppVersion("0.12.0")! && AppVersion("0.11.1")! < AppVersion("0.11.2")!, "v0.11.2: AppVersion ordering (numeric, not lexical)")
    check(AppVersion("0.11.2")!.description == "0.11.2", "v0.11.2: AppVersion description")
    check(UpgradeNudge.evaluate(mine: "0.11.1", partner: "0.12.0", lastNudged: nil) == .partnerNewer(version: "0.12.0", shouldBubble: true), "v0.11.2: nudge: partner newer, first time")
    check(UpgradeNudge.evaluate(mine: "0.11.1", partner: "0.12.0", lastNudged: "0.12.0") == .partnerNewer(version: "0.12.0", shouldBubble: false), "v0.11.2: nudge: already bubbled")
    check(UpgradeNudge.evaluate(mine: "0.11.1", partner: "0.12.1", lastNudged: "0.12.0") == .partnerNewer(version: "0.12.1", shouldBubble: true), "v0.11.2: nudge: newer still bubbles again")
    check(UpgradeNudge.evaluate(mine: "0.11.1", partner: "0.12.0", lastNudged: "garbage") == .partnerNewer(version: "0.12.0", shouldBubble: true), "v0.11.2: nudge: garbage last = none")
    check(UpgradeNudge.evaluate(mine: "0.12.0", partner: "0.11.1", lastNudged: nil) == .partnerOlder(version: "0.11.1"), "v0.11.2: nudge: partner older")
    check(UpgradeNudge.evaluate(mine: "0.12.0", partner: "0.12.0", lastNudged: nil) == .none, "v0.11.2: nudge: same")
    check(UpgradeNudge.evaluate(mine: "0.12.0", partner: nil, lastNudged: nil) == .none, "v0.11.2: nudge: partner unknown")
    check(UpgradeNudge.evaluate(mine: nil, partner: "0.12.0", lastNudged: nil) == .none, "v0.11.2: nudge: mine unknown")
    check(UpgradeNudge.evaluate(mine: "0.12.0", partner: "junk", lastNudged: nil) == .none, "v0.11.2: nudge: partner garbage")
    // presence field "app"
    let withApp = PresenceInfo.payload(lastSeen: 5, dnd: nil, app: "0.11.2")
    check(withApp["app"] as? String == "0.11.2", "v0.11.2: payload carries app")
    check(Set(PresenceInfo.payload(lastSeen: 5, dnd: nil).keys) == ["lastSeen"], "v0.11.2: payload without app = old shape")
    check(PresenceInfo.decode(try JSONSerialization.data(withJSONObject: withApp))?.app == "0.11.2", "v0.11.2: app roundtrips")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7}"#.utf8))?.app == nil, "v0.11.2: old presence has no app")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"app":5}"#.utf8))?.app == nil, "v0.11.2: non-string app ignored")
    let ncs = ConfigStore(profile: "test-nudge-\(UUID().uuidString)")
    check(ncs.upgradeNudgedFor == nil, "v0.11.2: upgradeNudgedFor default nil")
    ncs.upgradeNudgedFor = "0.12.0"
    check(ncs.upgradeNudgedFor == "0.12.0", "v0.11.2: upgradeNudgedFor persists")
}

// v0.11.3 shared 小工具 wording
do {
    check(ToolsCopy.menuTitle(.water, interval: 3600) == "喝水提醒 💧（每用电脑 60 分钟）", "tools copy: water menu title shows the live interval")
    check(ToolsCopy.menuTitle(.stand, interval: 2700) == "站立提醒 🧍（每用电脑 45 分钟）", "tools copy: stand menu title")
    let ex = ToolsCopy.explanation(.water, interval: 1800)
    check(ex.contains("累计满 30 分钟") && ex.contains("5 分钟以上") && ex.contains("勿扰"), "tools copy: explanation carries interval and rules")
    check(ToolsCopy.pomodoroDurations(PomodoroConfig()) == "25 分钟专注 / 5 分钟休息", "tools copy: pomodoro durations")
    var ps = PomodoroState.idle
    check(ToolsCopy.pomodoroState(ps, now: 0) == "没在专注", "tools copy: idle line")
    ps.start(now: 1000, config: PomodoroConfig())
    check(ToolsCopy.pomodoroState(ps, now: 1000) == "专注中 还剩 25 分钟", "tools copy: focus line")
    ps.pause(now: 1000)
    check(ToolsCopy.pomodoroState(ps, now: 1000).hasPrefix("已暂停"), "tools copy: paused line")
}

// MARK: v0.12 weather (docs/superpowers/specs/2026-10-06-weather-design.md)
do {
    // WMO mapping
    check(WeatherCondition(wmo: 0) == .clear && WeatherCondition(wmo: 1) == .clear, "weather: wmo 0/1 clear")
    check(WeatherCondition(wmo: 2) == .partlyCloudy && WeatherCondition(wmo: 3) == .cloudy, "weather: wmo 2 partly, 3 cloudy")
    check(WeatherCondition(wmo: 45) == .fog && WeatherCondition(wmo: 48) == .fog, "weather: wmo fog")
    check([51, 53, 55, 56, 57].allSatisfy { WeatherCondition(wmo: $0) == .drizzle }, "weather: wmo drizzle")
    check([61, 63, 65, 66, 67, 80, 81, 82].allSatisfy { WeatherCondition(wmo: $0) == .rain }, "weather: wmo rain + showers")
    check([71, 73, 75, 77, 85, 86].allSatisfy { WeatherCondition(wmo: $0) == .snow }, "weather: wmo snow")
    check([95, 96, 99].allSatisfy { WeatherCondition(wmo: $0) == .thunder }, "weather: wmo thunder")
    check(WeatherCondition(wmo: 1234) == .cloudy && WeatherCondition(wmo: -1) == .cloudy, "weather: unknown wmo = cloudy")
    check(WeatherCondition.clear.emoji(isDay: true) == "☀️" && WeatherCondition.clear.emoji(isDay: false) == "🌙", "weather: clear emoji day / night")
    check(WeatherCondition.rain.emoji(isDay: true) == "🌧" && WeatherCondition.thunder.emoji(isDay: false) == "⛈", "weather: rain / thunder emoji")
    check(WeatherCondition.allCases.map(\.label) == ["晴", "多云", "阴", "雾", "毛毛雨", "雨", "雪", "雷雨"], "weather: Chinese labels")

    // place: two decimals, subtitle, codable
    let la = WeatherPlace(name: "洛杉矶", admin: "加利福尼亚", country: "美国", latitude: 34.052235, longitude: -118.243683, timezone: "America/Los_Angeles")
    check(la.latitude == 34.05 && la.longitude == -118.24, "weather: place rounds to two decimals")
    check(la.subtitle == "加利福尼亚 · 美国", "weather: place subtitle")
    check(WeatherPlace(name: "上海", admin: "上海", country: "中国", latitude: 31.2, longitude: 121.4, timezone: "Asia/Shanghai").subtitle == "中国", "weather: subtitle drops admin equal to name")
    check(WeatherPlace(name: "X", admin: nil, country: nil, latitude: 0, longitude: 0, timezone: "UTC").subtitle == "", "weather: empty subtitle")
    let laData = try JSONEncoder().encode(la)
    check(try JSONDecoder().decode(WeatherPlace.self, from: laData) == la, "weather: place codable roundtrip")
    let raw = try JSONDecoder().decode(WeatherPlace.self, from: Data(#"{"name":"A","latitude":1.23456,"longitude":-9.87654,"timezone":"UTC"}"#.utf8))
    check(raw.latitude == 1.23 && raw.longitude == -9.88 && raw.admin == nil && raw.country == nil, "weather: decoding also rounds; admin / country optional")

    // forecast JSON
    let forecast = #"{"latitude":34.05,"longitude":-118.24,"timezone":"America/Los_Angeles","current":{"time":"2026-10-06T15:00","interval":900,"temperature_2m":23.6,"weather_code":2,"wind_speed_10m":11.5,"is_day":1},"daily":{"time":["2026-10-06"],"temperature_2m_max":[27.1],"temperature_2m_min":[15.9]}}"#
    let snap = try WeatherParse.snapshot(Data(forecast.utf8), now: 1000)
    check(snap == WeatherSnapshot(condition: .partlyCloudy, temperature: 23.6, high: 27.1, low: 15.9, windSpeed: 11.5, isDay: true, fetchedAt: 1000), "weather: parse forecast")
    let night = try WeatherParse.snapshot(Data(#"{"current":{"temperature_2m":-3,"weather_code":73,"is_day":0}}"#.utf8), now: 5)
    check(night.condition == .snow && night.temperature == -3 && night.high == nil && night.low == nil && night.windSpeed == nil && !night.isDay, "weather: parse minimal forecast (no daily, no wind)")
    check((try? WeatherParse.snapshot(Data(#"{"current":{"weather_code":1}}"#.utf8), now: 0)) == nil, "weather: forecast without temperature throws")
    check((try? WeatherParse.snapshot(Data("nope".utf8), now: 0)) == nil, "weather: bad forecast json throws")
    check((try? WeatherParse.snapshot(Data(#"{"error":true,"reason":"x"}"#.utf8), now: 0)) == nil, "weather: error body throws")

    // city search JSON
    let search = #"{"results":[{"id":5368361,"name":"洛杉矶","latitude":34.05223,"longitude":-118.24368,"country":"美国","admin1":"加利福尼亚","timezone":"America/Los_Angeles"},{"name":"洛杉矶","latitude":34.0522,"longitude":-118.2437,"country":"美国","admin1":"加利福尼亚","timezone":"America/Los_Angeles"},{"name":"No tz","latitude":1,"longitude":2},{"name":"洛杉矶","latitude":14.5,"longitude":-90.1,"country_code":"GT","timezone":"America/Guatemala"}],"generationtime_ms":0.5}"#
    let found = WeatherParse.places(Data(search.utf8))
    check(found.count == 2 && found[0] == la && found[1].timezone == "America/Guatemala" && found[1].country == nil, "weather: parse search (rounded, duplicates and no-timezone dropped)")
    check(WeatherParse.places(Data(#"{"generationtime_ms":0.2}"#.utf8)).isEmpty && WeatherParse.places(Data("x".utf8)).isEmpty, "weather: search without results / bad json = empty")

    // look thresholds + priority
    func s(_ c: WeatherCondition, _ t: Double, wind: Double? = nil) -> WeatherSnapshot {
        WeatherSnapshot(condition: c, temperature: t, high: nil, low: nil, windSpeed: wind, isDay: true, fetchedAt: 0)
    }
    check(WeatherLook.of(s(.clear, 20)) == nil, "look: mild clear = none")
    check(WeatherLook.of(s(.rain, 20)) == .rain && WeatherLook.of(s(.drizzle, 20)) == .rain && WeatherLook.of(s(.thunder, 20)) == .rain, "look: rain / drizzle / thunder = rain")
    check(WeatherLook.of(s(.snow, 0)) == .snow, "look: snow")
    check(WeatherLook.of(s(.clear, 30)) == .hot && WeatherLook.of(s(.clear, 29.9)) == nil, "look: hot at 30")
    check(WeatherLook.of(s(.cloudy, 5)) == .cold && WeatherLook.of(s(.clear, 5.1)) == nil, "look: cold at 5")
    check(WeatherLook.of(s(.clear, 20, wind: 30)) == .windy && WeatherLook.of(s(.clear, 20, wind: 29.9)) == nil, "look: windy at 30 km/h")
    check(WeatherLook.of(s(.rain, 35, wind: 50)) == .rain && WeatherLook.of(s(.snow, 35)) == .snow, "look: rain / snow beat hot")
    check(WeatherLook.of(s(.clear, 31, wind: 50)) == .hot && WeatherLook.of(s(.clear, 0, wind: 50)) == .cold, "look: hot / cold beat windy")
    check(WeatherLook.allCases.map(\.rawValue) == ["rain", "snow", "hot", "cold", "windy", "cloudy"], "look: raw values")
    check(WeatherLook.of(s(.cloudy, 20)) == .cloudy && WeatherLook.of(s(.fog, 12)) == .cloudy, "look: cloudy / fog = cloudy")
    check(WeatherLook.of(s(.partlyCloudy, 20)) == nil && WeatherLook.of(s(.clear, 20)) == nil && WeatherLook.of(s(.drizzle, 20)) == .rain, "look: partly cloudy / clear = none")
    check(WeatherLook.of(s(.cloudy, 31)) == .hot && WeatherLook.of(s(.fog, 2)) == .cold && WeatherLook.of(s(.cloudy, 20, wind: 40)) == .windy, "look: cloudy is the lowest priority")
    check(WeatherLook.snow.clipLooks == [.snow, .cold] && WeatherLook.rain.clipLooks == [.rain] && WeatherLook.cloudy.clipLooks == [.cloudy], "look: snow falls back to cold clips")

    // refresh rules
    check(WeatherRefresh.interval == 1800 && WeatherRefresh.staleAfter == 10800, "refresh: constants")
    check(WeatherRefresh.isDue(last: nil, now: 100), "refresh: never fetched = due")
    check(!WeatherRefresh.isDue(last: 1000, now: 1000 + 1799) && WeatherRefresh.isDue(last: 1000, now: 1000 + 1800), "refresh: due after 30 minutes")
    check(WeatherRefresh.isDue(last: 1000, now: 1000 + 20_000), "refresh: after sleep, overdue = due")
    check(WeatherRefresh.isDue(last: 5000, now: 1000), "refresh: clock moved back = due")
    check(WeatherRefresh.nextDeadline(last: nil, now: 100) == 100, "refresh: deadline now when never fetched")
    check(WeatherRefresh.nextDeadline(last: 1000, now: 1100) == 2800, "refresh: deadline = last + 30 min")
    check(WeatherRefresh.nextDeadline(last: 1000, now: 9000) == 9000, "refresh: overdue deadline = now")
    check(WeatherRefresh.nextDeadline(last: 5000, now: 1000) == 1000, "refresh: clock moved back, deadline = now")
    check(WeatherRefresh.ageLabel(fetchedAt: 0, now: 44 * 60) == nil, "age: under 45 min = nil")
    check(WeatherRefresh.ageLabel(fetchedAt: 0, now: 45 * 60) == "45 分钟前" && WeatherRefresh.ageLabel(fetchedAt: 0, now: 59 * 60) == "59 分钟前", "age: minutes")
    check(WeatherRefresh.ageLabel(fetchedAt: 0, now: 3600) == "1 小时前" && WeatherRefresh.ageLabel(fetchedAt: 0, now: 2.5 * 3600) == "2 小时前", "age: hours")
    check(WeatherRefresh.ageLabel(fetchedAt: 100, now: 50) == nil, "age: future fetch time = nil")
    check(!WeatherRefresh.isStale(fetchedAt: 0, now: 10800) && WeatherRefresh.isStale(fetchedAt: 0, now: 10801), "stale: over 3 hours")
    // failed refresh keeps old data: the store only changes on success
    let failDefaults = UserDefaults(suiteName: "lulupet.test-weather-\(UUID().uuidString)")!
    let failStore = WeatherStore(defaults: failDefaults)
    failStore.setCached(snap, for: la)
    check(failStore.cached(for: la) == snap && WeatherRefresh.ageLabel(fetchedAt: snap.fetchedAt, now: snap.fetchedAt + 3000) == "50 分钟前", "refresh: failure leaves the cached snapshot, shown with its age")

    // local time across time zones: 2026-10-06 22:20 UTC (PDT = UTC-7, CST = UTC+8)
    let utc = Date(timeIntervalSince1970: 1_791_325_200)   // 2026-10-06 22:20:00 UTC
    check(WeatherText.localTime(timezone: "America/Los_Angeles", now: utc) == "下午 3:20", "local time: Los Angeles 下午 3:20")
    check(WeatherText.localTime(timezone: "Asia/Shanghai", now: utc) == "上午 6:20", "local time: Shanghai 上午 6:20 (next day)")
    check(WeatherText.localTime(timezone: "UTC", now: utc) == "晚上 10:20", "local time: UTC 晚上 10:20")
    check(LocalTime.format(timezone: "Asia/Tokyo", now: utc) == "上午 7:20", "local time: Tokyo via LocalTime.format")
    check(WeatherText.localTime(timezone: "UTC", now: Date(timeIntervalSince1970: 1_791_244_800)) == "凌晨 12:00", "local time: midnight = 凌晨 12:00")
    check(WeatherText.localTime(timezone: "UTC", now: Date(timeIntervalSince1970: 1_791_244_800 + 12 * 3600 + 5 * 60)) == "下午 12:05", "local time: 12:05 = 下午 12:05")
    check(WeatherText.localTime(timezone: "Not/AZone", now: utc).isEmpty == false, "local time: bad timezone doesn't crash")

    // panel line
    let la1 = WeatherSnapshot(condition: .clear, temperature: 24.2, high: 27, low: 16, windSpeed: 5, isDay: true, fetchedAt: utc.timeIntervalSince1970 - 60)
    check(WeatherText.line(name: "噜妹", place: la, snapshot: la1, now: utc) == "噜妹那边：洛杉矶 ☀️ 24° · 下午 3:20", "line: fresh data")
    let old = WeatherSnapshot(condition: .rain, temperature: 18.6, high: nil, low: nil, windSpeed: nil, isDay: true, fetchedAt: utc.timeIntervalSince1970 - 50 * 60)
    check(WeatherText.line(name: "噜噜", place: la, snapshot: old, now: utc) == "噜噜那边：洛杉矶 🌧 19° · 下午 3:20 · 50 分钟前", "line: older data carries its age")
    let stale = WeatherSnapshot(condition: .rain, temperature: 18.6, high: nil, low: nil, windSpeed: nil, isDay: true, fetchedAt: utc.timeIntervalSince1970 - 4 * 3600)
    check(WeatherText.line(name: "噜噜", place: la, snapshot: stale, now: utc) == "噜噜那边：洛杉矶 暂时拿不到天气 · 下午 3:20", "line: over 3 hours = 暂时拿不到天气")
    check(WeatherText.line(name: "噜噜", place: la, snapshot: nil, now: utc) == "噜噜那边：洛杉矶 暂时拿不到天气 · 下午 3:20", "line: no data = 暂时拿不到天气")
    check(WeatherText.line(name: "噜噜", place: la, snapshot: WeatherSnapshot(condition: .snow, temperature: -2.4, high: nil, low: nil, windSpeed: nil, isDay: false, fetchedAt: utc.timeIntervalSince1970), now: utc).contains("-2°"), "line: negative temperature")

    // store
    let wd = UserDefaults(suiteName: "lulupet.test-weather-\(UUID().uuidString)")!
    let ws = WeatherStore(defaults: wd)
    check(ws.myPlace == nil && !ws.widgetEnabled && ws.widgetOrigin == nil && ws.cached(for: la) == nil, "store: defaults")
    ws.myPlace = la
    ws.widgetEnabled = true
    ws.widgetOrigin = CGPoint(x: 120.5, y: 300)
    ws.setCached(snap, for: la)
    let ws2 = WeatherStore(defaults: wd)
    check(ws2.myPlace == la && ws2.widgetEnabled && ws2.widgetOrigin == CGPoint(x: 120.5, y: 300) && ws2.cached(for: la) == snap, "store: persists across instances")
    ws2.widgetEnabled = false
    check(!WeatherStore(defaults: wd).widgetEnabled && WeatherStore(defaults: wd).widgetOrigin == CGPoint(x: 120.5, y: 300), "store: disabling keeps the position")
    let sh = WeatherPlace(name: "上海", admin: nil, country: "中国", latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai")
    check(ws2.cached(for: sh) == nil, "store: cache is per place")
    ws2.setCached(old, for: sh)
    check(ws2.cached(for: sh) == old && ws2.cached(for: la) == snap, "store: two places cached side by side")
    ws2.myPlace = nil
    check(WeatherStore(defaults: wd).myPlace == nil, "store: clearing the city")
    wd.set(Data("garbage".utf8), forKey: "weatherCache")
    wd.set(Data("garbage".utf8), forKey: "myPlace")
    wd.set(Data("garbage".utf8), forKey: "weatherWidget")
    let bad = WeatherStore(defaults: wd)
    check(bad.cached(for: la) == nil && bad.myPlace == nil && !bad.widgetEnabled && bad.widgetOrigin == nil, "store: bad data = defaults")
    bad.setCached(snap, for: la)
    check(bad.cached(for: la) == snap, "store: recovers after bad cache data")

    // presence.place
    let pay = PresenceInfo.payload(lastSeen: 5, dnd: nil, place: la)
    let placeJSON = pay["place"] as? [String: Any]
    check(placeJSON?["name"] as? String == "洛杉矶" && placeJSON?["latitude"] as? Double == 34.05 && placeJSON?["timezone"] as? String == "America/Los_Angeles", "presence: payload carries place")
    check(Set(PresenceInfo.payload(lastSeen: 5, dnd: nil).keys) == ["lastSeen"], "presence: no place = old payload shape")
    let rt = PresenceInfo.decode(try JSONSerialization.data(withJSONObject: pay))
    check(rt?.place == la && rt?.lastSeen == 5, "presence: place roundtrip")
    check(PresenceInfo.decode(Data(#"{"lastSeen":1234}"#.utf8)) == PresenceInfo(lastSeen: 1234), "presence: old presence still decodes, place nil")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"place":"x"}"#.utf8)) == PresenceInfo(lastSeen: 7), "presence: malformed place ignored")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"place":{"name":"A"}}"#.utf8))?.place == nil, "presence: incomplete place ignored")
    check(PresenceInfo.decode(Data(#"{"lastSeen":7,"place":{"name":"A","latitude":1.23456,"longitude":2,"timezone":"UTC"}}"#.utf8))?.place?.latitude == 1.23, "presence: published place is rounded on read")
    check(PresenceInfo(lastSeen: 1, place: la) != PresenceInfo(lastSeen: 1), "presence: place takes part in equality")

    // housekeeping
    check(HousekeepingTask.weather.isWallClock, "housekeeping: weather is wall clock")
    var hk = HousekeepingDeadlines()
    check(hk[.weather] == nil, "housekeeping: weather not armed by default")
    hk.weather = 2000
    check(hk[.weather] == 2000 && hk.delay(.weather, uptime: 5, wall: 1500) == 500, "housekeeping: weather deadline on wall clock")
    check(Housekeeping.due(hk, uptime: 5, wall: 2000) == [.weather] && Housekeeping.due(hk, uptime: 5, wall: 1999).isEmpty, "housekeeping: weather due at its deadline")
    check(Housekeeping.plan(hk, uptime: 5, wall: 1500)?.tasks == [.weather], "housekeeping: plan includes weather")

    // fake data + shared state
    check(FakeWeather.places.count >= 2 && FakeWeather.places[0].name == "洛杉矶" && FakeWeather.places[1].name == "上海", "fake weather: places")
    let f1 = FakeWeather.snapshot(for: FakeWeather.places[0], now: 50), f2 = FakeWeather.snapshot(for: FakeWeather.places[1], now: 50)
    check(f1.condition == .clear && f1.temperature == 24 && f1.isDay && f1.fetchedAt == 50, "fake weather: 洛杉矶 ☀️ 24°")
    check(f2.condition == .rain && f2.temperature == 19 && f2.fetchedAt == 50, "fake weather: 上海 🌧 19°")
    check(FakeWeather.snapshot(for: FakeWeather.places[0], now: 50) == f1, "fake weather: deterministic")
    check(FakeWeather.snapshot(for: WeatherPlace(name: "东京", admin: nil, country: nil, latitude: 35.68, longitude: 139.69, timezone: "Asia/Tokyo"), now: 1).fetchedAt == 1, "fake weather: any place works")
    var wstate = WeatherState()
    check(wstate.mine == nil && wstate.partner == nil && wstate.partnerPlace == nil, "weather state: empty")
    wstate.mine = f1
    check(wstate != WeatherState(), "weather state: equatable")
}

// weather manifest in sprites (SpriteCatalog.weatherClips)
do {
    let wroot = tmp.appendingPathComponent("weather-sprites-\(UUID().uuidString)")
    let chars = wroot.appendingPathComponent("lulu")
    try FileManager.default.createDirectory(at: chars, withIntermediateDirectories: true)
    let wcat = SpriteCatalog(root: wroot)
    check(wcat.weatherClips(for: .lulu, look: .rain).isEmpty, "weather manifest: no file = none")
    try Data(#"{"rain":[{"name":"lulu_umbrella","dir":"rain_0"},{"name":"lulu_puddle","dir":"rain_1"},{"name":"bad","dir":"../x"}],"hot":[],"snow":"x","windy":[{"dir":"windy_0"}],"future":[{"dir":"a"}]}"#.utf8)
        .write(to: chars.appendingPathComponent("weather.json"))
    check(wcat.weatherClips(for: .lulu, look: .rain) == ["lulu_umbrella", "lulu_puddle"], "weather manifest: names in order, unsafe dirs skipped")
    check(wcat.weatherClips(for: .lulu, look: .hot).isEmpty && wcat.weatherClips(for: .lulu, look: .snow).isEmpty && wcat.weatherClips(for: .lulu, look: .cold).isEmpty, "weather manifest: empty / bad / missing looks = none")
    check(wcat.weatherClips(for: .lulu, look: .windy) == ["windy_0"], "weather manifest: bare dir doubles as name")
    check(wcat.weatherClips(for: .lumei, look: .rain).isEmpty, "weather manifest: per character")
    try Data(#"{"cold":[{"name":"c0","dir":"cold_0"},{"name":"c1","dir":"cold_1"}],"rain":[{"name":"r","dir":"rain_0"}]}"#.utf8)
        .write(to: chars.appendingPathComponent("weather.json"))
    check(wcat.weatherClips(for: .lulu, look: .snow) == ["c0", "c1"] && wcat.weatherClips(for: .lulu, look: .cold) == ["c0", "c1"], "weather manifest: snow falls back to cold clips")
    check(wcat.weatherClips(for: .lulu, look: .rain) == ["r"] && wcat.weatherClips(for: .lulu, look: .cloudy).isEmpty, "weather manifest: rain does not fall back, cloudy has none")
    try Data(#"{"snow":[{"name":"s","dir":"snow_0"}],"cold":[{"name":"c0","dir":"cold_0"}]}"#.utf8).write(to: chars.appendingPathComponent("weather.json"))
    check(wcat.weatherClips(for: .lulu, look: .snow) == ["s"] && wcat.weatherClips(for: .lulu, look: .cold) == ["c0"], "weather manifest: own snow clips win over the fallback")
    try Data("garbage".utf8).write(to: chars.appendingPathComponent("weather.json"))
    check(wcat.weatherClips(for: .lulu, look: .rain).isEmpty, "weather manifest: bad json = none")
    check(wcat.weatherNamedClips(for: .lulu, look: .rain).isEmpty, "weather manifest: named clips need frames too")
    check(WeatherManifest.parse(Data(#"{"rain":[{"name":"a","dir":"rain_0","sound":"s"}]}"#.utf8))[.rain] == [ClipIndex.Entry(name: "a", dir: "rain_0", sound: "s")], "weather manifest: parse keeps sound")
}

// v0.12 tool clip pools
do {
    var rng = SeededRandom(seed: 3)
    for kind in ToolClips.Kind.allCases { for who in Role.allCases { _ = ToolClips.pool(kind, for: who) } }
    check(ToolClips.pool(.water, for: .lulu).count == 3 && ToolClips.pool(.water, for: .lumei).count == 2, "tool clips: water pools")
    check(ToolClips.pool(.stand, for: .lulu).count == 2 && ToolClips.pool(.focus, for: .lumei).isEmpty, "tool clips: stand pool, no lumei focus clip")
    check((0..<30).allSatisfy { _ in ToolClips.pick(.water, for: .lulu, last: "sohu_107", has: { _ in true }, using: &rng) != "sohu_107" }, "tool clips: no immediate repeat")
    check(ToolClips.pick(.stand, for: .lumei, last: "lumei_stretch_01", has: { _ in true }, using: &rng) == "lumei_stretch_01", "tool clips: single clip may repeat")
    check(ToolClips.pick(.water, for: .lulu, last: nil, has: { $0 == "tool_W07" }, using: &rng) == "tool_W07"
          && ToolClips.pick(.water, for: .lulu, last: nil, has: { _ in false }, using: &rng) == nil, "tool clips: only what the outfit has")
    // the built Resources/reactions.json (names compiled from assets/) has exactly the extra clips the pools name
    let shipped = ReactionTable(url: URL(fileURLWithPath: "Resources/reactions.json"))
    if !shipped.entries.isEmpty {
        for who in Role.allCases {
            check(Set(shipped.entries["remind_water"]?.visitor[who.rawValue] ?? []) == Set(ToolClips.pool(.water, for: who)), "tool clips: remind_water visitors = water pool (\(who))")
            check(Set(shipped.entries["remind_stand"]?.visitor[who.rawValue] ?? []) == Set(ToolClips.pool(.stand, for: who)), "tool clips: remind_stand visitors = stand pool (\(who))")
        }
        check(shipped.entries["focus"]?.visitor["lulu"] == ToolClips.pool(.focus, for: .lulu), "tool clips: focus clip is built")
    }
}

// WeatherClient (LuluSync) with a stubbed session
do {
    let client = WeatherClient(session: stubSession)
    StubProtocol.requests = []
    StubProtocol.replies = [
        "GET /v1/search": .init(status: 200, body: #"{"results":[{"name":"上海","latitude":31.22222,"longitude":121.45806,"country":"中国","admin1":"上海","timezone":"Asia/Shanghai"}]}"#),
        "GET /v1/forecast": .init(status: 200, body: #"{"current":{"temperature_2m":19.4,"weather_code":61,"wind_speed_10m":8,"is_day":0},"daily":{"temperature_2m_max":[22],"temperature_2m_min":[17]}}"#),
    ]
    let places = try await client.search("  上海 ")
    check(places.count == 1 && places[0].latitude == 31.22 && places[0].timezone == "Asia/Shanghai", "client: search parses places")
    let sreq = StubProtocol.requests.last
    let sq = sreq.flatMap { URLComponents(url: $0.url, resolvingAgainstBaseURL: false) }?.queryItems ?? []
    func q(_ n: String) -> String? { sq.first { $0.name == n }?.value }
    check(sreq?.url.host == "geocoding-api.open-meteo.com" && q("name") == "上海" && q("language") == "zh" && q("count") == "8" && q("format") == "json", "client: search query (trimmed name, language=zh)")
    let blank = try await client.search("   ")
    check(blank.isEmpty && StubProtocol.requests.count == 1, "client: blank query makes no request")
    let cur = try await client.current(for: places[0])
    check(cur.condition == .rain && cur.temperature == 19.4 && cur.high == 22 && cur.low == 17 && !cur.isDay && cur.fetchedAt > 1_700_000_000, "client: current parses and stamps fetchedAt")
    let freq = StubProtocol.requests.last
    let fq = freq.flatMap { URLComponents(url: $0.url, resolvingAgainstBaseURL: false) }?.queryItems ?? []
    check(freq?.url.host == "api.open-meteo.com" && fq.first { $0.name == "latitude" }?.value == "31.22" && fq.first { $0.name == "longitude" }?.value == "121.46" && fq.first { $0.name == "timezone" }?.value == "auto" && fq.first { $0.name == "forecast_days" }?.value == "1", "client: forecast query")
    check((fq.first { $0.name == "current" }?.value ?? "").contains("weather_code") && (fq.first { $0.name == "daily" }?.value ?? "").contains("temperature_2m_max"), "client: asks for current + daily")
    StubProtocol.replies["GET /v1/forecast"] = .init(status: 500, body: "{}")
    do { _ = try await client.current(for: places[0]); check(false, "client: http error throws") } catch { check((error as? WeatherClientError) == .http(500), "client: http 500 → WeatherClientError.http") }
    StubProtocol.replies["GET /v1/forecast"] = .init(status: 200, body: "not json")
    do { _ = try await client.current(for: places[0]); check(false, "client: bad body throws") } catch { check(true, "client: bad body throws") }
    check(URLSession.ephemeralTimeout10.configuration.timeoutIntervalForRequest == 10, "client: default session is ephemeral with a 10 s timeout")
}

// v0.12 widget: refresh need / deadline / fidget mixing
do {
    check(WeatherPlan.needsRefresh(hasPlace: true, partnerHasPlace: true, composeOpen: false, hasClips: false), "plan: city + TA's city refreshes (想 TA)")
    check(WeatherPlan.needsRefresh(hasPlace: true, partnerHasPlace: false, composeOpen: true, hasClips: false), "plan: city + compose open refreshes")
    check(WeatherPlan.needsRefresh(hasPlace: true, partnerHasPlace: false, composeOpen: false, hasClips: true), "plan: city + weather clips refreshes")
    check(!WeatherPlan.needsRefresh(hasPlace: true, partnerHasPlace: false, composeOpen: false, hasClips: false), "plan: nothing shows weather = no refresh")
    check(!WeatherPlan.needsRefresh(hasPlace: false, partnerHasPlace: true, composeOpen: true, hasClips: true), "plan: no city = no refresh")
    check(WeatherPlan.deadline(needed: false, last: 0, now: 100) == nil, "plan: not needed = no deadline")
    check(WeatherPlan.deadline(needed: true, last: 1000, now: 1100) == 2800, "plan: next deadline 30 min after the last refresh")
    check(WeatherPlan.deadline(needed: true, last: nil, now: 1100) == 1100, "plan: never fetched = due now")
    check(WeatherPlan.deadline(needed: true, last: 1000, now: 9000) == 9000, "plan: overdue (sleep) = due now")
    check(WeatherPlan.lastRefresh(fetchedAt: [500, 300], lastAttempt: nil) == 300, "plan: oldest cached result")
    check(WeatherPlan.lastRefresh(fetchedAt: [500, nil], lastAttempt: nil) == nil, "plan: a place never fetched = due")
    check(WeatherPlan.lastRefresh(fetchedAt: [500, nil], lastAttempt: 900) == 900, "plan: a failed attempt still counts (no hammering)")
    check(WeatherPlan.lastRefresh(fetchedAt: [], lastAttempt: nil) == nil, "plan: nothing to fetch")
    // fidget mixing: roll returns the value of the scripted sequence
    func scripted(_ values: [Int]) -> (Int) -> Int { var i = 0; return { n in defer { i += 1 }; return min(values[i % values.count], n - 1) } }
    check(WeatherPlan.pickFidget(plain: 4, weather: 0, lastPlain: nil, lastWeather: nil, roll: scripted([2])) == .plain(2), "mix: no weather clips = plain pick")
    check(WeatherPlan.pickFidget(plain: 4, weather: 2, lastPlain: nil, lastWeather: nil, roll: scripted([0, 1])) == .weather(1), "mix: roll 0 of 3 = weather clip")
    check(WeatherPlan.pickFidget(plain: 4, weather: 2, lastPlain: nil, lastWeather: nil, roll: scripted([1, 3])) == .plain(3), "mix: roll 1 of 3 = plain clip")
    check(WeatherPlan.pickFidget(plain: 0, weather: 2, lastPlain: nil, lastWeather: nil, roll: scripted([1])) == .weather(1), "mix: no plain fidgets = weather only")
    check(WeatherPlan.pickFidget(plain: 0, weather: 0, lastPlain: nil, lastWeather: nil, roll: scripted([0])) == nil, "mix: nothing to play")
    check(WeatherPlan.pickFidget(plain: 3, weather: 2, lastPlain: nil, lastWeather: 0, roll: scripted([0, 0])) == .weather(1), "mix: not the same weather clip twice")
    var weatherPicks = 0
    var rng = SystemRandomNumberGenerator()
    for _ in 0..<3000 where WeatherPlan.pickFidget(plain: 5, weather: 2, lastPlain: nil, lastWeather: nil, roll: { Int.random(in: 0..<$0, using: &rng) }) == nil { weatherPicks = -1 }
    for _ in 0..<3000 { if case .weather? = WeatherPlan.pickFidget(plain: 5, weather: 2, lastPlain: nil, lastWeather: nil, roll: { Int.random(in: 0..<$0, using: &rng) }) { weatherPicks += 1 } }
    check(weatherPicks > 800 && weatherPicks < 1200, "mix: about a third are weather clips (\(weatherPicks)/3000)")
}

// v0.13 changelog + 待设置
do {
    let json = #"[{"version":"0.9.1","date":"2026-09-01","items":["a"]},{"version":"0.12.2","date":"2026-10-07","items":["x","y"]},{"version":"0.10.0","date":"2026-09-20","items":["b","c","d"]},{"version":"zzz","date":"","items":["bad"]}]"#
    let all = Changelog.parse(Data(json.utf8))
    check(all.map(\.version) == ["0.12.2", "0.10.0", "0.9.1"], "changelog: sorted by semantic version (0.10.0 > 0.9.1), bad version dropped")
    check(Changelog.parse(Data("not json".utf8)).isEmpty, "changelog: garbage → empty")
    check(Changelog.parse(Data(#"{"version":"1.0.0"}"#.utf8)).isEmpty, "changelog: wrong shape → empty")
    check(Changelog.parse(Data()).isEmpty, "changelog: empty data → empty")
    check(Changelog.newer(than: "0.9.1", upTo: "0.12.2", in: all).map(\.version) == ["0.12.2", "0.10.0"], "changelog: newer than seen, newest first")
    check(Changelog.newer(than: nil, upTo: "0.12.2", in: all).count == 3, "changelog: nil seen → everything up to current")
    check(Changelog.newer(than: "0.9.1", upTo: "0.10.0", in: all).map(\.version) == ["0.10.0"], "changelog: entries after current are excluded")
    check(Changelog.newer(than: "0.12.2", upTo: "0.12.2", in: all).isEmpty, "changelog: seen == current → none")
    check(Changelog.newer(than: "junk", upTo: "0.12.2", in: all).count == 3, "changelog: unparseable seen = nil")
    check(Changelog.newer(than: nil, upTo: "junk", in: all).isEmpty, "changelog: unparseable current → none")
    check(Changelog.cardText(current: "0.12.2", newItems: 3, todos: 0) == "升级到 v0.12.2 啦 · 3 条新功能", "changelog: card text")
    check(Changelog.cardText(current: "0.12.2", newItems: 3, todos: 2) == "升级到 v0.12.2 啦 · 3 条新功能\n还有 2 件事待设置", "changelog: card text with todos")
    check(Changelog.cardText(current: "0.12.2", newItems: 0, todos: 1) == "升级到 v0.12.2 啦\n还有 1 件事待设置", "changelog: card text without items")
    // launch plan: new / old user
    check(Changelog.plan(seen: nil, hadConfig: false, current: "0.12.2", in: all) == .markSeen, "plan: new user → silent")
    check(Changelog.plan(seen: nil, hadConfig: true, current: "0.12.2", in: all) == .card(newItems: 2), "plan: old user → newest entry only")
    check(Changelog.plan(seen: "0.9.1", hadConfig: true, current: "0.12.2", in: all) == .card(newItems: 5), "plan: seen older → all in between")
    check(Changelog.plan(seen: "0.12.2", hadConfig: true, current: "0.12.2", in: all) == .none, "plan: up to date → none")
    check(Changelog.plan(seen: "0.13.0", hadConfig: true, current: "0.12.2", in: all) == .none, "plan: downgrade → none")
    check(Changelog.plan(seen: "0.12.2", hadConfig: true, current: "0.12.3", in: all) == .markSeen, "plan: upgrade without entries → record only")
    check(Changelog.plan(seen: nil, hadConfig: true, current: nil, in: all) == .none, "plan: no bundle version → none")
    check(Changelog.plan(seen: nil, hadConfig: true, current: "0.12.2", in: []) == .markSeen, "plan: empty log → record only")
    // setup todos truth table
    func todos(city: Bool = true, water: Bool = true, stand: Bool = false, paired: Bool = true,
               older: Bool = false, dismissed: Set<String> = []) -> [String] {
        SetupTodos.compute(hasCity: city, waterOn: water, standOn: stand, paired: paired, partnerOlder: older, dismissed: dismissed).map(\.id)
    }
    check(todos().isEmpty, "todos: everything set → none")
    check(todos(city: false, water: false) == ["city", "reminders"], "todos: no city → city + reminders (no weather widget item any more)")
    check(todos(water: false, stand: false) == ["reminders"], "todos: both reminders off → reminders")
    check(todos(water: false, stand: true).isEmpty, "todos: stand on is enough")
    check(todos(older: true) == ["partnerUpgrade"], "todos: paired + partner older → partnerUpgrade")
    check(todos(paired: false, older: true).isEmpty, "todos: solo never has partnerUpgrade")
    check(todos(paired: true, older: false).isEmpty, "todos: partner version unknown/same → none")
    check(todos(city: false, water: false, older: true) == ["city", "reminders", "partnerUpgrade"], "todos: order city, reminders, partnerUpgrade")
    check(todos(city: false, water: false, older: true, dismissed: ["city", "partnerUpgrade"]) == ["reminders"], "todos: dismissed ids never come back")
    let all4 = SetupTodos.compute(hasCity: true, waterOn: false, standOn: false, paired: true, partnerOlder: true, dismissed: [])
    check(all4.map(\.action) == [.openToolsTab, .howToUpgradePartner], "todos: actions")
    check(all4.allSatisfy { !$0.title.isEmpty && !$0.button.isEmpty }, "todos: copy present")
    let wcs = ConfigStore(profile: "test-whatsnew-\(UUID().uuidString)")
    check(wcs.whatsNewSeen == nil && wcs.setupTodoDismissed.isEmpty, "v0.13: new keys default empty")
    wcs.whatsNewSeen = "0.13.0"; wcs.setupTodoDismissed = ["city", "reminders"]
    check(wcs.whatsNewSeen == "0.13.0" && wcs.setupTodoDismissed == ["city", "reminders"], "v0.13: new keys persist")
    wcs.whatsNewSeen = nil
    check(wcs.whatsNewSeen == nil, "v0.13: whatsNewSeen can be cleared")
}

// MARK: prelaunch C: sleep / launch gaps, corrupt pomodoro, stale pomodoro, stickers, place privacy
do {
    // B2: sleep 2 h after 10 min of use → nothing within 5 min of waking
    var r = ActiveTimeReminder(interval: 3600)
    var t: TimeInterval = 0
    _ = r.tick(now: t, idleSeconds: 0, blocked: false)
    for _ in 0..<2 { t += 300; _ = r.tick(now: t, idleSeconds: 0, blocked: false) }
    check(r.activeSeconds == 600, "B2: 10 min of use counted")
    t += 7200   // the Mac sleeps 2 h; the first tick after wake
    check(!r.tick(now: t, idleSeconds: 0, blocked: false) && r.activeSeconds == 0, "B2: wake after 2 h sleep: reset, 0 added")
    t += 300
    check(!r.tick(now: t, idleSeconds: 0, blocked: false) && r.activeSeconds == 300, "B2: only the time since waking counts")
    var snoozed = ActiveTimeReminder(interval: 600)
    _ = snoozed.tick(now: 0, idleSeconds: 0, blocked: false)
    snoozed.snooze(now: 10)
    check(!snoozed.tick(now: 5000, idleSeconds: 0, blocked: false) && snoozed.snoozeUntil == nil && !snoozed.showing, "B2: a snooze does not fire right after a sleep")

    // B2: launch. Saved ticks older than a normal gap: fresh count; recent: count kept; lastTick always cleared.
    var q = ActiveTimeReminder(interval: 3600)
    q.activeSeconds = 1500; q.lastTick = 1000; q.snoozeUntil = 1200; q.showing = true
    q.resume(now: 1000 + 8 * 3600)
    check(q.activeSeconds == 0 && q.snoozeUntil == nil && q.lastTick == nil && !q.showing, "B2: app quit overnight → fresh count")
    var q2 = ActiveTimeReminder(interval: 3600)
    q2.activeSeconds = 1500; q2.lastTick = 1000
    q2.resume(now: 1100)
    check(q2.activeSeconds == 1500 && q2.lastTick == nil, "B2: a quick relaunch keeps the count, clears lastTick")
    check(!q2.tick(now: 1200, idleSeconds: 0, blocked: false) && q2.activeSeconds == 1500, "B2: first tick after launch adds nothing")
    var q3 = ActiveTimeReminder(interval: 3600)
    q3.activeSeconds = 100; q3.lastTick = 5000
    q3.resume(now: 4000)   // clock went back
    check(q3.activeSeconds == 0, "B2: clock went back → fresh")

    // B13: corrupt pomodoro state
    let bad = try JSONDecoder().decode(PomodoroState.self, from: Data(#"{"phase":"focus","completedFocus":2}"#.utf8))
    check(bad == .idle, "B13: focus with neither until nor pausedRemaining → idle")
    let badBreak = try JSONDecoder().decode(PomodoroState.self, from: Data(#"{"phase":"shortBreak"}"#.utf8))
    check(badBreak == .idle, "B13: a break with no deadline → idle")
    let okRun = try JSONDecoder().decode(PomodoroState.self, from: Data(#"{"phase":"focus","until":5000}"#.utf8))
    check(okRun.phase == .focus && okRun.until == 5000, "B13: a running focus loads as is")
    let okPaused = try JSONDecoder().decode(PomodoroState.self, from: Data(#"{"phase":"focus","pausedRemaining":300}"#.utf8))
    check(okPaused.isPaused, "B13: a paused focus loads as is")
    check(try JSONDecoder().decode(PomodoroState.self, from: Data(#"{"phase":"idle"}"#.utf8)) == .idle, "B13: idle stays idle")

    // B17: a phase that ended long ago moves on silently
    var p = PomodoroState(phase: .focus, until: 1000, completedFocus: 0)
    check(!p.endedLongAgo(now: 999) && !p.endedLongAgo(now: 1000 + 600) && p.endedLongAgo(now: 1000 + 601), "B17: stale only when ended > 10 min ago")
    check(!PomodoroState.idle.endedLongAgo(now: 99999), "B17: idle is never stale")
    p.pause(now: 500)
    check(!p.endedLongAgo(now: 99999), "B17: paused is never stale")

    // B17: sticker bar with hidden intimate stickers
    let vis = ["a", "b", "c", "d", "e", "f"]
    let stored = ["a", "x1", "b", "x2", "c", "d", "e", "f"]
    check(StickerPanel.hiddenOnBar(stored: stored, visible: vis) == 2, "B17: two bar slots held by hidden stickers")
    check(StickerPanel.hiddenOnBar(stored: ["a", "a", "x1"], visible: vis) == 1, "B17: duplicates counted once")
    let shown = StickerPanel.shownBar(stored: stored, visible: vis + ["g", "h"], counts: ["g": 5, "h": 2], recent: [:])
    check(shown == ["a", "b", "c", "d", "e", "f", "g", "h"], "B17: hidden slots are filled from the next ranked: \(shown)")
    let shown2 = StickerPanel.shownBar(stored: ["a", "x1", "b"], visible: vis + ["g"], counts: ["g": 5], recent: [:])
    check(shown2 == ["a", "b", "g"], "B17: only the hidden slot is filled, free slots stay free: \(shown2)")
    check(StickerPanel.shownBar(stored: ["a", "b"], visible: vis, counts: [:], recent: [:]) == ["a", "b"], "B17: no hidden → plain quickBar")
    check(StickerPanel.shownBar(stored: stored, visible: vis, counts: [:], recent: [:]) == StickerPanel.quickBar(stored: stored, visible: vis), "B17: nothing left to fill with")
    check(StickerPanel.canDrop("a", visible: vis) && !StickerPanel.canDrop("hello world", visible: vis) && !StickerPanel.canDrop("x1", visible: vis), "B17: only a visible sticker id can be dropped")
    check(StickerPanel.dropped("hello world", onto: 0, in: ["a"], visible: vis).list == ["a"], "B17: dropped text leaves the bar unchanged")

    // S5: an auto-located place is published at one decimal, kept exact locally; manual unchanged
    let auto = WeatherPlace(name: "伯克利", admin: nil, country: nil, latitude: 37.8716, longitude: -122.2727, timezone: "America/Los_Angeles", coarsePublished: true)
    check(auto.latitude == 37.87 && auto.longitude == -122.27, "S5: local coordinates stay at 2 decimals")
    let pj = auto.json
    check((pj["latitude"] as? Double) == 37.9 && (pj["longitude"] as? Double) == -122.3, "S5: published at 1 decimal: \(pj)")
    let manual = WeatherPlace(name: "上海", admin: nil, country: nil, latitude: 31.2304, longitude: 121.4737, timezone: "Asia/Shanghai")
    check((manual.json["latitude"] as? Double) == 31.23 && (manual.json["longitude"] as? Double) == 121.47, "S5: manual cities unchanged")
    check(WeatherPlace(json: pj)?.coarsePublished == false, "S5: the partner reads a plain place")
    let wdef = UserDefaults(suiteName: "lulupet.test-s5-\(UUID().uuidString)")!
    let ws = WeatherStore(defaults: wdef)
    ws.myPlace = auto
    check(ws.myPlace?.coarsePublished == false && ws.myPlace?.latitude == 37.87, "S5: manual (auto off) → not coarse, exact kept")
    ws.myPlaceAuto = true
    check(ws.myPlace?.coarsePublished == true && ws.myPlace?.latitude == 37.87, "S5: auto on → flagged coarse, exact kept for weather")
    let stored5 = String(data: wdef.data(forKey: "myPlace")!, encoding: .utf8)!
    check(stored5.contains("37.87"), "S5: exact coordinates stored locally")
    ws.myPlaceAuto = false
    check(ws.myPlace?.coarsePublished == false, "S5: auto off → published normally again")
}

// MARK: v0.13.1 reminder cycle status (小工具 tab)
do {
    var r = ActiveTimeReminder(interval: 3600)
    _ = r.tick(now: 1000, idleSeconds: 0, blocked: false)
    r.activeSeconds = 600
    check(r.status(now: 1000, idleSeconds: 0, blocked: false) == .counting(left: 3000), "cycle: 50 min left")
    check(r.status(now: 1060, idleSeconds: 10, blocked: false) == .counting(left: 2940), "cycle: live estimate counts time since the tick")
    check(r.status(now: 1060, idleSeconds: 400, blocked: false) == .away, "cycle: away resets")
    r.activeSeconds = 3600
    check(r.status(now: 1000, idleSeconds: 0, blocked: true) == .waiting(left: 0), "cycle: due but blocked")
    r.snooze(now: 1000)
    check(r.status(now: 1300, idleSeconds: 0, blocked: false) == .snoozed(left: 300), "cycle: snoozed")
    r.showing = true
    check(r.status(now: 1300, idleSeconds: 0, blocked: false) == .showing, "cycle: showing")
    check(ToolsCopy.cycleLine(.water, .counting(left: 2940)) == "还差约 49 分钟提醒你喝水（只算用电脑的时间）", "cycle copy: minutes rounded up")
    check(ToolsCopy.cycleLine(.stand, .snoozed(left: 30)) == "「等会儿」：1 分钟后再提醒", "cycle copy: snooze at least 1 min")
}

// MARK: v0.13.3 想 TA thought bubble rules
do {
    let ok = ThinkContext()
    check(ThinkRules.shouldShow(.hover, context: ok, lastShown: nil, now: 100), "think: allowed when free")
    check(!ThinkRules.shouldShow(.hover, context: ok, lastShown: 100, now: 130), "think: 60 s cooldown")
    check(ThinkRules.shouldShow(.hover, context: ok, lastShown: 100, now: 160), "think: cooldown over")
    check(!ThinkRules.shouldShow(.idle, context: ok, lastShown: 100, now: 130), "think: idle also cooled down")
    check(ThinkRules.shouldShow(.weather(.rain), context: ok, lastShown: 100, now: 110), "think: weather ignores cooldown")
    check(ThinkRules.shouldShow(.hover, context: ok, lastShown: 500, now: 100), "think: clock went back never blocks")
    let blockers: [(String, ThinkContext)] = [
        ("solo", ThinkContext(solo: true)), ("hidden", ThinkContext(hidden: true)), ("dnd", ThinkContext(dnd: true)),
        ("focus", ThinkContext(focus: true)), ("quiet", ThinkContext(quiet: true)), ("visit", ThinkContext(visitActive: true)),
        ("bubble", ThinkContext(bubbleShowing: true)), ("busy", ThinkContext(petBusy: true))]
    for (n, c) in blockers {
        check(!ThinkRules.shouldShow(.idle, context: c, lastShown: nil, now: 0), "think: blocked by \(n)")
        check(!ThinkRules.shouldShow(.weather(.snow), context: c, lastShown: nil, now: 0), "think: weather blocked by \(n)")
    }
    check(ThinkRules.idleDelay(unit: 0) == 1200 && ThinkRules.idleDelay(unit: 1) == 2400 && ThinkRules.idleDelay(unit: 5) == 2400, "think: idle delay 20–40 min")
    check(ThinkRules.weatherTrigger(previous: nil, hadData: true, current: .rain) == .rain, "think: clear → rain announces")
    check(ThinkRules.weatherTrigger(previous: nil, hadData: false, current: .rain) == nil, "think: first data announces nothing")
    check(ThinkRules.weatherTrigger(previous: .rain, hadData: true, current: .rain) == nil, "think: same look nothing")
    check(ThinkRules.weatherTrigger(previous: .rain, hadData: true, current: .snow) == .snow, "think: rain → snow")
    check(ThinkRules.weatherTrigger(previous: .rain, hadData: true, current: .hot) == .hot, "think: hot announces")
    check(ThinkRules.weatherTrigger(previous: .rain, hadData: true, current: .cold) == nil, "think: cold/windy/cloudy don't announce")
    check(ThinkRules.weatherTrigger(previous: .rain, hadData: true, current: nil) == nil, "think: look ended announces nothing")
    let sh = FakeWeather.places[1], la = FakeWeather.places[0]
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let rain = FakeWeather.snapshot(for: sh, now: now.timeIntervalSince1970)
    let bar = ThinkRules.barText(reason: .idle, place: sh, snapshot: rain, now: now)
    check(bar?.hasPrefix("上海 🌧 19° · ") == true, "think bar: city weather time (\(bar ?? "nil"))")
    check(ThinkRules.barText(reason: .weather(.rain), place: sh, snapshot: rain, now: now)?.hasPrefix("TA 那边下雨啦 🌧 19° · ") == true, "think bar: weather hint leads")
    check(ThinkRules.barText(reason: .weather(.cold), place: sh, snapshot: rain, now: now)?.hasPrefix("上海 ") == true, "think bar: no hint for cold")
    check(ThinkRules.barText(reason: .idle, place: nil, snapshot: rain, now: now) == nil, "think bar: no city → none")
    check(ThinkRules.barText(reason: .idle, place: sh, snapshot: nil, now: now) == nil, "think bar: no data → none")
    var old = rain; old.fetchedAt = now.timeIntervalSince1970 - 4 * 3600
    check(ThinkRules.barText(reason: .idle, place: sh, snapshot: old, now: now) == nil, "think bar: stale → none")
    // v0.14.3 偷看
    check(ThinkRules.peekVerdict(context: ThinkContext(), partnerEverSeen: true) == .show, "peek: free → show")
    check(ThinkRules.peekVerdict(context: ThinkContext(dnd: true, focus: true, quiet: true, petBusy: true), partnerEverSeen: true) == .show, "peek: ignores dnd / focus / quiet / busy")
    check(ThinkRules.shouldShow(.peek, context: ThinkContext(quiet: true), lastShown: 100, now: 101), "peek: ignores cooldown and doze")
    check(ThinkRules.peekVerdict(context: ThinkContext(solo: true), partnerEverSeen: true) == .ignore, "peek: solo ignored")
    check(ThinkRules.peekVerdict(context: ThinkContext(hidden: true), partnerEverSeen: true) == .ignore, "peek: hidden ignored")
    check(ThinkRules.peekVerdict(context: ThinkContext(visitActive: true), partnerEverSeen: true) == .toast("TA 正在你这儿呢"), "peek: visit → toast")
    check(!ThinkRules.peekWaitExpired(since: 100, now: 129.9) && ThinkRules.peekWaitExpired(since: 100, now: 130), "peek: waits 30 s for a bubble, then gives up (and says so)")
    check(!ThinkRules.peekWaitToast.isEmpty && !ThinkRules.peekGaveUpToast.isEmpty && !ThinkRules.peekCheckingToast.isEmpty, "peek: every wait / give-up path has a message")
    check(ThinkRules.peekVerdict(context: ThinkContext(), partnerEverSeen: false) == .toast("还看不到 TA，等 TA 上线吧"), "peek: never seen → toast")
    check(ThinkRules.peekVerdict(context: ThinkContext(bubbleShowing: true), partnerEverSeen: true) == .wait, "peek: speech bubble → wait")
    check(!ThinkRules.shouldShow(.peek, context: ThinkContext(bubbleShowing: true), lastShown: nil, now: 0), "peek: shouldShow false while waiting")
    check(ThinkRules.peekDuration == 9, "peek: 9 s")
    let on = ThinkRules.peekBarText(online: true, place: sh, snapshot: rain, now: now)
    check(on?.hasPrefix("上海 🌧 19° · ") == true, "peek bar: online normal (\(on ?? "nil"))")
    let off = ThinkRules.peekBarText(online: false, place: sh, snapshot: rain, now: now)
    check(off?.hasPrefix("TA 不在线 🌧 19° · ") == true, "peek bar: offline keeps weather (\(off ?? "nil"))")
    check(ThinkRules.peekBarText(online: false, place: sh, snapshot: nil, now: now) == "TA 不在线", "peek bar: offline, no weather")
    check(ThinkRules.peekBarText(online: false, place: nil, snapshot: nil, now: now) == "TA 不在线", "peek bar: offline, no city")
    check(ThinkRules.peekBarText(online: true, place: nil, snapshot: nil, now: now) == nil, "peek bar: online, nothing known → none")
    check(ThinkRules.flourish(rain) == .rain, "think flourish: rain")
    check(ThinkRules.flourish(FakeWeather.snapshot(for: la, now: 0)) == .sun, "think flourish: clear day → sun")
    var night = FakeWeather.snapshot(for: la, now: 0); night.isDay = false
    check(ThinkRules.flourish(night) == .none && ThinkRules.flourish(nil) == .none, "think flourish: night/no data → none")
    var snow = rain; snow.condition = .snow
    check(ThinkRules.flourish(snow) == .snow, "think flourish: snow")
}

// MARK: v0.14 one-click updater
do {
    func json(_ s: String) -> Data { Data(s.utf8) }
    let good = """
    {"tag_name":"v0.14.0","html_url":"https://github.com/richardzhuang0412/LuluConnect/releases/tag/v0.14.0","body":"notes","draft":false,"prerelease":false,
     "assets":[{"name":"checksums.txt","browser_download_url":"https://github.com/x/checksums.txt"},{"name":"LuluPet.zip","browser_download_url":"https://github.com/x/LuluPet.zip"},{"name":"LuluPet.zip.sig","browser_download_url":"https://github.com/x/LuluPet.zip.sig"}]}
    """
    let r = UpdateFeed.parse(json(good))
    check(r?.version == AppVersion(0, 14, 0) && r?.tag == "v0.14.0", "update feed: tag with v")
    check(r?.assetURL.absoluteString == "https://github.com/x/LuluPet.zip", "update feed: asset found by name, not position")
    check(r?.notes == "notes" && r?.pageURL?.absoluteString.hasSuffix("v0.14.0") == true, "update feed: body + page")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: "\"tag_name\":\"v0.14.0\"", with: "\"tag_name\":\"0.14.0\"")))?.version == AppVersion(0, 14, 0), "update feed: tag without v")
    check(UpdateFeed.parse(json(#"{"tag_name":"v0.14.0","assets":[{"name":"other.zip","browser_download_url":"https://github.com/x/o.zip"}]}"#)) == nil, "update feed: no LuluPet.zip asset → nil")
    check(UpdateFeed.parse(json(#"{"tag_name":"nightly","assets":[{"name":"LuluPet.zip","browser_download_url":"https://github.com/x/a"}]}"#)) == nil, "update feed: unparseable tag → nil")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: #""prerelease":false"#, with: #""prerelease":true"#))) == nil, "update feed: prerelease → nil")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: #""draft":false"#, with: #""draft":true"#))) == nil, "update feed: draft → nil")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: "https://github.com/x/LuluPet.zip", with: "file:///etc/passwd"))) == nil, "update feed: non-http asset URL → nil")
    check(UpdateFeed.parse(json("not json")) == nil && UpdateFeed.parse(json("[]")) == nil && UpdateFeed.parse(Data()) == nil, "update feed: bad data → nil")
    check(UpdateFeed.parse(json(#"{"tag_name":"v1.0.0","assets":[{"name":"LuluPet.zip","browser_download_url":"https://github.com/x/a"}]}"#))?.notes == "", "update feed: missing body → empty notes")

    check(UpdateFeed.latestURL().absoluteString == "https://api.github.com/repos/richardzhuang0412/LuluConnect/releases/latest", "update url: default")
    check(UpdateFeed.latestURL(override: "http://127.0.0.1:8123/latest.json").absoluteString == "http://127.0.0.1:8123/latest.json", "update url: override")
    check(UpdateFeed.latestURL(override: "https://example.com/f.json").host == "example.com" && UpdateFeed.latestURL(override: "http://localhost:9/x").host == "localhost", "update url: https / http-localhost overrides accepted")
    check(UpdateFeed.latestURL(override: "http://example.com/f.json").host == "api.github.com" && UpdateFeed.latestURL(override: "http://192.168.1.5/f").host == "api.github.com"
          && UpdateFeed.latestURL(override: "file:///etc/passwd").host == "api.github.com" && UpdateFeed.latestURL(override: "http://127.0.0.1.evil.com/").host == "api.github.com", "update url: http to a non-loopback host → default (S7)")
    check(UpdateFeed.sanitizedOverride("http://[::1]:80/x") != nil && UpdateFeed.sanitizedOverride(nil) == nil && UpdateFeed.sanitizedOverride("https://") == nil, "update url: sanitizedOverride")
    check(UpdateFeed.latestURL(override: "  ").host == "api.github.com" && UpdateFeed.latestURL(override: "ftp://x/y").host == "api.github.com"
          && UpdateFeed.latestURL(override: "garbage").host == "api.github.com", "update url: bad override → default")
    check(UpdateFeed.userAgent(version: "0.14.0") == "LuluPet/0.14.0" && UpdateFeed.userAgent(version: nil) == "LuluPet/dev", "update: User-Agent")
    check(UpdateFeed.headers(version: "0.14.0")["Accept"] == "application/vnd.github+json", "update: Accept header")

    let rel = r!
    check(UpdateRules.isNewer(rel, than: "0.13.3") && !UpdateRules.isNewer(rel, than: "0.14.0") && !UpdateRules.isNewer(rel, than: "0.15.0"), "update: isNewer")
    check(UpdateRules.isNewer(rel, than: "0.9.9") && !UpdateRules.isNewer(rel, than: nil) && !UpdateRules.isNewer(rel, than: "junk"), "update: isNewer is numeric; unknown current → false")

    check(UpdateRules.isCheckDue(lastCheck: nil, now: 1000), "update check: never → due")
    check(!UpdateRules.isCheckDue(lastCheck: 1000, now: 1000 + 86399) && UpdateRules.isCheckDue(lastCheck: 1000, now: 1000 + 86400), "update check: once a day")
    check(UpdateRules.isCheckDue(lastCheck: 5000, now: 1000), "update check: clock set back → due")
    check(UpdateRules.nextCheck(lastCheck: nil, now: 50) == 50 && UpdateRules.nextCheck(lastCheck: 100, now: 150) == 100 + 86400 && UpdateRules.nextCheck(lastCheck: 900, now: 50) == 50, "update check: next deadline")

    check(UpdateRules.shouldNotify(rel, current: "0.13.3", skipped: nil, manual: false), "update notify: newer, nothing skipped")
    check(!UpdateRules.shouldNotify(rel, current: "0.13.3", skipped: "0.14.0", manual: false), "update notify: skipped version stays quiet (auto)")
    check(UpdateRules.shouldNotify(rel, current: "0.13.3", skipped: "0.14.0", manual: true), "update notify: manual check ignores skip")
    check(UpdateRules.shouldNotify(rel, current: "0.13.3", skipped: "0.13.9", manual: false), "update notify: newer than the skipped one → tell me")
    check(!UpdateRules.shouldNotify(rel, current: "0.14.0", skipped: nil, manual: true), "update notify: not newer → never")

    check(UpdateRules.verify(bundleID: "com.lulupet.app", version: "0.14.0", current: "0.13.3") == .ok, "update verify: ok")
    check(UpdateRules.verify(bundleID: "com.evil.app", version: "0.14.0", current: "0.13.3") == .wrongBundleID, "update verify: wrong bundle id")
    check(UpdateRules.verify(bundleID: "com.lulupet.app", version: "0.13.3", current: "0.13.3") == .notNewer
          && UpdateRules.verify(bundleID: "com.lulupet.app", version: "0.13.0", current: "0.13.3") == .notNewer, "update verify: not newer")
    check(UpdateRules.verify(bundleID: "com.lulupet.app", version: nil, current: "0.13.3") == .unreadable
          && UpdateRules.verify(bundleID: nil, version: "1.0.0", current: "0.13.3") == .unreadable, "update verify: unreadable")

    let home = "/Users/me"
    check(UpdateRules.canSelfUpdate(bundlePath: "/Applications/LuluPet.app", home: home), "update location: /Applications")
    check(UpdateRules.canSelfUpdate(bundlePath: "/Users/me/Applications/LuluPet.app", home: home), "update location: ~/Applications")
    check(!UpdateRules.canSelfUpdate(bundlePath: "/Users/me/Downloads/LuluPet.app", home: home), "update location: Downloads → manual")
    check(!UpdateRules.canSelfUpdate(bundlePath: "/Volumes/LuluPet/LuluPet.app", home: home) && !UpdateRules.canSelfUpdate(bundlePath: "/Applications/Sub/LuluPet.app", home: home), "update location: DMG / nested → manual")
    check(!UpdateRules.canSelfUpdate(bundlePath: "/usr/local/bin/LuluPet", home: home) && !UpdateRules.canSelfUpdate(bundlePath: nil, home: home), "update location: not an .app → manual")
    check(UpdateRules.canSelfUpdate(bundlePath: "/tmp/t/LuluPet.app", home: home, extraAllowed: ["/tmp/t"]), "update location: test folder")

    let sh = UpdateInstaller.script(pid: 4242, newApp: "/tmp/w/unzipped/LuluPet.app", target: "/Applications/LuluPet.app", workDir: "/tmp/w",
                                    relaunchArgs: ["--profile", "it's"])
    check(sh.hasPrefix("#!/bin/sh") && sh.contains("kill -0 4242"), "update script: waits for the pid")
    check(sh.contains("/usr/bin/ditto '/tmp/w/unzipped/LuluPet.app' '/Applications/LuluPet.app.new'"), "update script: ditto to <app>.new")
    check(sh.contains("mv '/Applications/LuluPet.app' '/Applications/LuluPet.app.old'") && sh.contains("mv '/Applications/LuluPet.app.new' '/Applications/LuluPet.app'"), "update script: swap with backup")
    check(sh.contains("xattr -dr com.apple.quarantine '/Applications/LuluPet.app'") && sh.contains("rm -rf '/Applications/LuluPet.app.old'"), "update script: quarantine + cleanup")
    check(sh.contains("/usr/bin/open '/Applications/LuluPet.app' --args '--profile' 'it'\\''s'"), "update script: relaunch with quoted args")
    check(!sh.contains("Application Support") && !sh.contains("Preferences") && !sh.contains("defaults"), "update script: never touches user data")
    // old pid still alive after the wait → abort before anything is replaced
    let abortAt = sh.range(of: "still running after the wait")
    let firstDitto = sh.range(of: "/usr/bin/ditto")
    check(abortAt != nil && firstDitto != nil && abortAt!.lowerBound < firstDitto!.lowerBound && sh.contains("if kill -0 4242 2>/dev/null; then"), "update script: old pid still alive → abort before ditto")
    check(sh.contains("exit 1") && !sh.components(separatedBy: "still running after the wait")[1].prefix(160).contains("open"), "update script: abort leaves the old app (no relaunch / swap)")

    // S6: URL policy (github hosts only, https; redirect hosts as GitHub serves them today)
    func u(_ s: String) -> URL { URL(string: s)! }
    check(UpdateURLPolicy.isTrustedAsset(u("https://github.com/richardzhuang0412/LuluConnect/releases/download/v1/LuluPet.zip")), "url policy: github.com asset")
    check(UpdateURLPolicy.isTrustedAsset(u("https://release-assets.githubusercontent.com/github-production-release-asset/1/x?sig=1")), "url policy: release-assets host (current redirect target)")
    check(UpdateURLPolicy.isTrustedAsset(u("https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/x")), "url policy: objects host (older redirect target)")
    check(!UpdateURLPolicy.isTrustedAsset(u("http://github.com/x/LuluPet.zip")), "url policy: http github → no")
    check(!UpdateURLPolicy.isTrustedAsset(u("https://evil.com/LuluPet.zip")) && !UpdateURLPolicy.isTrustedAsset(u("https://github.com.evil.com/a"))
          && !UpdateURLPolicy.isTrustedAsset(u("https://evilgithubusercontent.com/a")) && !UpdateURLPolicy.isTrustedAsset(u("https://api.github.com/a"))
          && !UpdateURLPolicy.isTrustedAsset(u("https://raw.githubusercontent.com/a")) && !UpdateURLPolicy.isTrustedAsset(u("file:///etc/passwd")), "url policy: other hosts / schemes → no")
    check(!UpdateURLPolicy.isTrustedAsset(u("http://127.0.0.1:8000/a.zip")) && UpdateURLPolicy.isTrustedAsset(u("http://127.0.0.1:8000/a.zip"), allowLoopback: true)
          && UpdateURLPolicy.isTrustedAsset(u("http://localhost:1/a"), allowLoopback: true) && !UpdateURLPolicy.isTrustedAsset(u("http://evil.com/a"), allowLoopback: true), "url policy: loopback only with a local test feed")
    check(UpdateURLPolicy.isTrustedPage(u("https://github.com/o/r/releases/tag/v1")) && !UpdateURLPolicy.isTrustedPage(u("http://github.com/o/r"))
          && !UpdateURLPolicy.isTrustedPage(u("https://evil.com/o/r")) && !UpdateURLPolicy.isTrustedPage(u("file:///Applications/Calculator.app")), "url policy: page → https github.com only")
    let evilPage = good.replacingOccurrences(of: "https://github.com/richardzhuang0412/LuluConnect/releases/tag/v0.14.0", with: "file:///Applications/Calculator.app")
    check(UpdateFeed.parse(json(evilPage)) != nil && UpdateFeed.parse(json(evilPage))?.pageURL == nil, "update feed: untrusted page URL dropped (falls back to the fixed releases page)")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: "https://github.com/x/LuluPet.zip\"", with: "http://github.com/x/LuluPet.zip\""))) == nil
          && UpdateFeed.parse(json(good.replacingOccurrences(of: "https://github.com/x/LuluPet.zip\"", with: "https://evil.com/LuluPet.zip\""))) == nil, "update feed: http / foreign asset host → nil")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: "https://github.com/x/LuluPet.zip\"", with: "http://127.0.0.1:1/LuluPet.zip\"")), allowLoopback: true) != nil, "update feed: loopback asset ok for a local test feed")
    check(r?.sigURL?.absoluteString == "https://github.com/x/LuluPet.zip.sig", "update feed: signature asset found by name")
    check(UpdateFeed.parse(json(#"{"tag_name":"v1.0.0","assets":[{"name":"LuluPet.zip","browser_download_url":"https://github.com/x/a"}]}"#))?.sigURL == nil, "update feed: no .sig asset → sigURL nil (refused at install)")
    check(UpdateFeed.parse(json(good.replacingOccurrences(of: "https://github.com/x/LuluPet.zip.sig", with: "https://evil.com/LuluPet.zip.sig")))?.sigURL == nil, "update feed: foreign .sig host dropped")

    // S7: relaunch drops every --update-* / --demo-update* flag, keeps the rest
    check(UpdateInstaller.relaunchArguments(["/App/LuluPet", "--profile", "x", "--update-feed", "http://127.0.0.1:1/f", "--update-allow-dir", "/tmp/t", "--update-auto-confirm", "--offscreen", "--demo-update-now", "2", "--demo-update-check"])
          == ["--profile", "x", "--offscreen"], "relaunch args: --update-* stripped (with values), profile / offscreen kept")
    check(UpdateInstaller.relaunchArguments(["/App/LuluPet", "-psn_0_1", "--update-auto-confirm", "--profile", "p"]) == ["--profile", "p"], "relaunch args: bare auto-confirm does not eat the next flag")
    check(UpdateInstaller.relaunchArguments(["/App/LuluPet"]).isEmpty, "relaunch args: none")

    // S1: Ed25519 signature over the exact zip bytes; fails closed
    let sk = Curve25519.Signing.PrivateKey()
    let pk = sk.publicKey.rawRepresentation.base64EncodedString()
    let zipBytes = Data((0..<5000).map { UInt8($0 % 251) })
    let goodSig = try! sk.signature(for: zipBytes).base64EncodedString()
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig, publicKeyBase64: pk) == .ok, "signature: good → ok")
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig + "\n", publicKeyBase64: pk) == .ok, "signature: trailing newline (file from `sign`) → ok")
    var tampered = zipBytes; tampered[100] ^= 1
    check(UpdateSignature.verify(zip: tampered, signatureBase64: goodSig, publicKeyBase64: pk) == .mismatch, "signature: tampered zip → mismatch")
    check(UpdateSignature.verify(zip: zipBytes + Data([0]), signatureBase64: goodSig, publicKeyBase64: pk) == .mismatch, "signature: appended byte → mismatch")
    let other = Curve25519.Signing.PrivateKey()
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: try! other.signature(for: zipBytes).base64EncodedString(), publicKeyBase64: pk) == .mismatch, "signature: signed by another key → mismatch")
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: nil, publicKeyBase64: pk) == .missing && UpdateSignature.verify(zip: zipBytes, signatureBase64: "  \n", publicKeyBase64: pk) == .missing, "signature: missing → missing")
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: "not base64!!", publicKeyBase64: pk) == .malformed
          && UpdateSignature.verify(zip: zipBytes, signatureBase64: Data(repeating: 1, count: 10).base64EncodedString(), publicKeyBase64: pk) == .malformed, "signature: malformed → malformed")
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig, publicKeyBase64: "UPDATE-KEY-PLACEHOLDER") == .noKey
          && UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig, publicKeyBase64: "") == .noKey
          && UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig, publicKeyBase64: Data(repeating: 1, count: 5).base64EncodedString()) == .noKey, "signature: placeholder / empty / short key → noKey (fail closed)")
    check(UpdateSignature.verify(zip: zipBytes, signatureBase64: goodSig) != .ok, "signature: the compiled-in key never verifies a foreign signature")
    check(UpdateCopy.badSignature == "更新包签名不对，已取消（为了安全）", "update copy: bad signature text")
    check(UpdateInstaller.shQuote("a b'c") == "'a b'\\''c'", "update script: shell quoting")

    check(UpdateCopy.upToDate("0.13.3") == "已经是最新版 v0.13.3" && UpdateCopy.menuLine("0.14.0") == "有新版本 v0.14.0", "update copy: up to date / menu")
    check(UpdateCopy.downloading(0.371) == "正在下载… 37%" && UpdateCopy.downloading(nil) == "正在下载…" && UpdateCopy.downloading(2) == "正在下载… 100%", "update copy: progress text")
    check(UpdateCopy.confirmBody.contains("聊天记录和设置不会丢"), "update copy: confirm mentions data is safe")
    check(UpdateCopy.cardText("0.14.0").contains("有新版本 v0.14.0"), "update copy: card")
    check(UpdateCopy.upgradeHelp(version: "0.14.0").contains("检查更新") && UpdateCopy.upgradeHelp(version: "0.14.0").contains("LuluPet-v0.14.0.zip"), "update copy: partner upgrade help (check + zip fallback)")

    // store keys + housekeeping hook
    let us = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(us.updateLastCheck == nil && us.updateSkipped == nil, "v0.14: update keys default to absent")
    us.updateLastCheck = 1_800_000_000.5; us.updateSkipped = "0.14.0"
    check(us.updateLastCheck == 1_800_000_000.5 && us.updateSkipped == "0.14.0", "v0.14: update keys persist")
    us.updateSkipped = nil; us.updateLastCheck = nil
    check(us.updateLastCheck == nil && us.updateSkipped == nil, "v0.14: update keys can be cleared")
    let uh = HousekeepingDeadlines(updateCheck: 3000)
    check(HousekeepingTask.updateCheck.isWallClock && uh[.updateCheck] == 3000, "housekeeping: updateCheck is a wall-clock task")
    check(Housekeeping.due(uh, uptime: 1, wall: 3000) == [.updateCheck] && Housekeeping.due(uh, uptime: 1, wall: 2999).isEmpty, "housekeeping: updateCheck due at its deadline")
    check(HousekeepingDeadlines()[.updateCheck] == nil, "housekeeping: updateCheck not armed by default")
}

// MARK: v0.14.1 weather accuracy (NWS observations, overcast fix) + current location rules
do {
    // overcast false positive: WMO 3 needs cloud_cover >= 85 to be cloudy
    check(WeatherCondition(wmo: 3, cloudCover: 100) == .cloudy && WeatherCondition(wmo: 3, cloudCover: 85) == .cloudy, "overcast: wmo 3 with 85+ % cloud = cloudy")
    check(WeatherCondition(wmo: 3, cloudCover: 84) == .partlyCloudy && WeatherCondition(wmo: 3, cloudCover: 0) == .partlyCloudy, "overcast: wmo 3 under 85 % cloud = partly cloudy")
    check(WeatherCondition(wmo: 3, cloudCover: nil) == .cloudy && WeatherCondition(wmo: 3) == .cloudy, "overcast: wmo 3 without cloud cover stays cloudy")
    check(WeatherCondition(wmo: 61, cloudCover: 10) == .rain && WeatherCondition(wmo: 2, cloudCover: 100) == .partlyCloudy, "overcast: other codes ignore cloud cover")
    let om3 = try WeatherParse.snapshot(Data(#"{"current":{"temperature_2m":30.7,"weather_code":3,"cloud_cover":62,"wind_speed_10m":9,"is_day":1},"daily":{"temperature_2m_max":[33],"temperature_2m_min":[15]}}"#.utf8), now: 1)
    check(om3.condition == .partlyCloudy, "overcast: parse applies the cloud cover")
    let om3b = try WeatherParse.snapshot(Data(#"{"current":{"temperature_2m":30.7,"weather_code":3,"cloud_cover":100,"is_day":1}}"#.utf8), now: 1)
    check(om3b.condition == .cloudy, "overcast: parse keeps real overcast")

    // NWS text → condition (keyword order from the research doc)
    let texts: [(String, WeatherCondition?)] = [
        ("Thunderstorm", .thunder), ("Light Rain and Thunder", .thunder), ("Snow", .snow), ("Freezing Rain/Sleet", .snow), ("Ice Pellets", .snow), ("Blowing Snow", .snow),
        ("Light Drizzle", .drizzle), ("Rain", .rain), ("Heavy Rain", .rain), ("Rain Showers", .rain), ("Light Rain Fog/Mist", .rain),
        ("Fog/Mist", .fog), ("Haze", .fog), ("Smoke", .fog), ("Dust", .fog),
        ("Overcast", .cloudy), ("Mostly Cloudy", .cloudy), ("Cloudy", .cloudy),
        ("Partly Cloudy", .partlyCloudy), ("Partly Sunny", .partlyCloudy), ("Mostly Sunny", .partlyCloudy),
        ("Clear", .clear), ("Mostly Clear", .clear), ("Sunny", .clear), ("Fair", .clear), ("Fair/Windy", .clear), ("A Few Clouds", .clear),
        ("", nil), ("Windy", nil)]
    for (t, c) in texts { check(WeatherCondition(nwsText: t) == c, "nws text: \(t.isEmpty ? "(empty)" : t) → \(c.map { $0.label } ?? "nil")") }
    check(WeatherCondition(nwsCloudAmounts: ["CLR"]) == .clear && WeatherCondition(nwsCloudAmounts: ["SKC"]) == .clear && WeatherCondition(nwsCloudAmounts: ["FEW"]) == .clear, "nws layers: CLR / SKC / FEW = clear")
    check(WeatherCondition(nwsCloudAmounts: ["SCT"]) == .partlyCloudy && WeatherCondition(nwsCloudAmounts: ["FEW", "BKN"]) == .partlyCloudy, "nws layers: SCT / BKN = partly cloudy (largest wins)")
    check(WeatherCondition(nwsCloudAmounts: ["FEW", "OVC"]) == .cloudy && WeatherCondition(nwsCloudAmounts: ["VV"]) == .cloudy, "nws layers: OVC / VV = cloudy")
    check(WeatherCondition(nwsCloudAmounts: []) == nil && WeatherCondition(nwsCloudAmounts: ["XYZ"]) == nil, "nws layers: none / unknown = nil")

    // fixtures
    let pointsJSON = #"{"properties":{"gridId":"MTR","observationStations":"https://api.weather.gov/gridpoints/MTR/85,105/stations"}}"#
    let stationsJSON = #"""
    {"features":[
      {"geometry":{"type":"Point","coordinates":[-122.28,37.87]},"properties":{"stationIdentifier":"D3169","name":"Berkeley mesonet"}},
      {"geometry":{"type":"Point","coordinates":[-122.2269,37.7213]},"properties":{"stationIdentifier":"KOAK","name":"Oakland"}},
      {"geometry":{"type":"Point","coordinates":[-122.3748,37.6188]},"properties":{"stationIdentifier":"KSFO","name":"San Francisco Intl"}},
      {"geometry":{"type":"Point","coordinates":[-121.9,37.9]},"properties":{"stationIdentifier":"KFAR","name":"far"}},
      {"geometry":{"type":"Point","coordinates":[-120.0,36.0]},"properties":{"stationIdentifier":"KSJC"}},
      {"properties":{"stationIdentifier":"NOGEO"}},
      {"geometry":{"type":"Point","coordinates":[-122.0,37.0]},"properties":{}}]}
    """#
    check(NWSParse.stationsURL(points: Data(pointsJSON.utf8))?.absoluteString == "https://api.weather.gov/gridpoints/MTR/85,105/stations", "nws: points → stations URL")
    check(NWSParse.stationsURL(points: Data(#"{"properties":{"observationStations":"http://evil.example/x"}}"#.utf8)) == nil && NWSParse.stationsURL(points: Data("nope".utf8)) == nil, "nws: points without a (trusted) stations URL = nil")
    let sts = NWSParse.stations(Data(stationsJSON.utf8))
    check(sts.map(\.id) == ["D3169", "KOAK", "KSFO", "KFAR", "KSJC"] && sts[1].latitude == 37.7213 && sts[1].longitude == -122.2269, "nws: stations parsed (lon, lat order), bad features skipped")

    let berkeley = WeatherPlace(name: "伯克利", admin: nil, country: nil, latitude: 37.87, longitude: -122.27, timezone: "America/Los_Angeles")
    let cand = NWSSelect.candidates(sts, near: berkeley).map(\.id)
    check(cand == ["KOAK", "D3169"], "nws: within 25 km (KSFO, KFAR, KSJC are not), K airports first, then the others (\(cand))")
    check(NWSSelect.candidates([NWSStation(id: "KXXX", latitude: 38.5, longitude: -122.27)], near: berkeley).isEmpty, "nws: nothing within 25 km = no candidates")
    check(abs(NWSSelect.distanceKm(37.87, -122.27, 37.7213, -122.2269) - 16.7) < 0.5, "nws: haversine distance")
    let many = (0..<8).map { NWSStation(id: $0 == 6 ? "KAAA" : "W\($0)", latitude: 37.87 + Double($0) * 0.003, longitude: -122.27) }
    check(NWSSelect.candidates(many, near: berkeley).map(\.id) == ["W0", "W1", "W2"], "nws: airport beyond the nearest five is not preferred; at most 3 tries")

    @Sendable func obsJSON(_ items: [String]) -> Data { Data(#"{"features":[\#(items.joined(separator: ","))]}"#.utf8) }
    @Sendable func feature(temp: String, text: String, layers: String = "[]", at: String) -> String {
        #"{"properties":{"timestamp":"\#(at)","textDescription":"\#(text)","temperature":{"unitCode":"wmoUnit:degC","value":\#(temp)},"cloudLayers":\#(layers)}}"#
    }
    let now = NWSParse.date("2026-10-04T20:30:00+00:00")!.timeIntervalSince1970
    let obs = NWSParse.observations(obsJSON([
        feature(temp: "null", text: "Clear", at: "2026-10-04T20:25:00+00:00"),
        feature(temp: "24.4", text: "", layers: #"[{"base":{"value":null},"amount":"CLR"}]"#, at: "2026-10-04T20:20:00+00:00"),
        feature(temp: "25.0", text: "Mostly Cloudy", at: "2026-10-04T19:56:00+00:00"),
        feature(temp: "26.0", text: "Clear", at: "2026-10-04T18:00:00+00:00")]), stationId: "KSFO")
    check(obs.count == 3 && obs[0].temperature == 24.4 && obs[0].condition == .clear, "nws: null temperature dropped; empty text → cloud layers (CLR = clear)")
    check(NWSSelect.usable(obs, now: now)?.temperature == 24.4, "nws: first fresh reading wins")
    check(NWSSelect.usable(obs, now: now + 4800)?.temperature == 24.4 && NWSSelect.usable(obs, now: now + 5400) == nil, "nws: a reading counts up to 90 minutes old (20:20 → until 21:50), not after")
    check(NWSSelect.usable(obs, now: now + 6 * 3600) == nil, "nws: all readings stale = nil")
    check(NWSSelect.usable([NWSObservation(stationId: "K", temperature: 1, condition: nil, observedAt: now + 3600)], now: now) == nil, "nws: reading from the future is not used")
    let noSky = NWSParse.observations(obsJSON([feature(temp: "20", text: "", at: "2026-10-04T20:20:00+00:00")]), stationId: "W1")
    check(noSky.count == 1 && noSky[0].condition == nil, "nws: no text and no layers = unknown sky (kept for the temperature)")
    check(NWSParse.observations(Data("nope".utf8), stationId: "X").isEmpty && NWSParse.observations(Data(#"{"title":"Not Found"}"#.utf8), stationId: "X").isEmpty, "nws: bad observation json = []")
    check(NWSParse.date("2026-10-04T20:20:00.123+00:00") != nil, "nws: timestamp with fractional seconds")

    // merge
    let omSnap = WeatherSnapshot(condition: .cloudy, temperature: 33, high: 34, low: 15, windSpeed: 9, isDay: true, fetchedAt: 7)
    let merged = WeatherMerge.apply(omSnap, nws: NWSObservation(stationId: "KOAK", temperature: 28, condition: .clear, observedAt: now))
    check(merged == WeatherSnapshot(condition: .clear, temperature: 28, high: 34, low: 15, windSpeed: 9, isDay: true, fetchedAt: 7), "merge: temperature and sky from NWS, the rest Open-Meteo")
    check(WeatherMerge.apply(omSnap, nws: NWSObservation(stationId: "W", temperature: 20, condition: nil, observedAt: now)).condition == .cloudy, "merge: no NWS sky keeps Open-Meteo's")
    check(WeatherMerge.apply(omSnap, nws: nil) == omSnap, "merge: no observation = unchanged")
    let wide = WeatherMerge.apply(omSnap, nws: NWSObservation(stationId: "W", temperature: 36, condition: nil, observedAt: now))
    check(wide.high == 36 && wide.low == 15, "merge: high / low widened to include the reading")

    check(NWSSelect.mayBeUS(berkeley) && NWSSelect.mayBeUS(WeatherPlace(name: "Honolulu", admin: nil, country: nil, latitude: 21.3, longitude: -157.86, timezone: "Pacific/Honolulu")), "nws: US places may ask")
    check(!NWSSelect.mayBeUS(WeatherPlace(name: "上海", admin: nil, country: nil, latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai")), "nws: Shanghai never asks")
    check(NWSClient.userAgent(version: "0.14.1") == "LuluPet/0.14.1 (github.com/richardzhuang0412/LuluConnect)", "nws: user agent")

    // NWSClient with fixtures: lookup cached, observation chosen, fallbacks
    final class Calls: @unchecked Sendable { var urls: [String] = []; let lock = NSLock(); func add(_ u: String) { lock.lock(); urls.append(u); lock.unlock() } }
    let calls = Calls()
    let obsFresh = obsJSON([feature(temp: "28", text: "Clear", at: "2026-10-04T20:20:00+00:00")])
    let obsOld = obsJSON([feature(temp: "28", text: "Clear", at: "2026-10-04T12:00:00+00:00")])
    let koakFresh: Bool = true
    let client = NWSClient(fetch: { url in
        calls.add(url.absoluteString)
        switch url.absoluteString {
        case "https://api.weather.gov/points/37.87,-122.27": return Data(pointsJSON.utf8)
        case "https://api.weather.gov/gridpoints/MTR/85,105/stations": return Data(stationsJSON.utf8)
        case "https://api.weather.gov/stations/KOAK/observations?limit=3": return koakFresh ? obsFresh : obsOld
        case "https://api.weather.gov/stations/KSFO/observations?limit=3": return obsOld
        case "https://api.weather.gov/stations/D3169/observations?limit=3": return obsJSON([feature(temp: "29.4", text: "", at: "2026-10-04T20:15:00+00:00")])
        case "https://api.weather.gov/points/31.23,121.47": throw WeatherClientError.http(404)
        default: throw WeatherClientError.http(500)
        }
    })
    let nwsSuite = "lulupet.test-nws-\(UUID().uuidString)"
    let nwsStore = WeatherStore(defaults: UserDefaults(suiteName: nwsSuite)!)
    let first = await client.observation(for: berkeley, store: nwsStore, now: now)
    check(first?.stationId == "KOAK" && first?.temperature == 28 && first?.condition == .clear, "nws client: nearest airport's fresh reading")
    check(calls.urls.count == 3, "nws client: first refresh = points + stations + one observation (\(calls.urls.count))")
    let before = calls.urls.count
    _ = await client.observation(for: berkeley, store: nwsStore, now: now + 1800)
    check(calls.urls.count - before == 1 && calls.urls.last == "https://api.weather.gov/stations/KOAK/observations?limit=3", "nws client: later refresh = one observation call, lookup cached")
    check(nwsStore.nwsLookup(for: berkeley)?.isUS == true && nwsStore.nwsLookup(for: berkeley)?.stations.count == 5, "nws client: lookup stored per place")
    // stale at KOAK/KSFO → falls to the mesonet station within the 3 tries
    let later = await client.observation(for: berkeley, store: nwsStore, now: NWSParse.date("2026-10-04T22:00:00+00:00")!.timeIntervalSince1970)
    check(later == nil, "nws client: everything older than 90 minutes = nil (caller falls back)")
    let third = await client.observation(for: berkeley, store: nwsStore, now: NWSParse.date("2026-10-04T20:40:00+00:00")!.timeIntervalSince1970)
    check(third?.stationId == "KOAK", "nws client: still fresh at +20 min")
    // outside coverage: 404 cached as not-US, never asked again within a week
    let shanghai = WeatherPlace(name: "上海", admin: nil, country: nil, latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai")
    let sh = await client.observation(for: shanghai, store: nwsStore, now: now)
    check(sh == nil && calls.urls.filter { $0.contains("31.23") }.isEmpty, "nws client: Shanghai never even asks NWS")
    let rural = WeatherPlace(name: "X", admin: nil, country: nil, latitude: 49.0, longitude: -100.0, timezone: "America/Chicago")   // plausibly US but unknown to the stub: 500
    let ruralObs = await client.observation(for: rural, store: nwsStore, now: now); check(ruralObs == nil && nwsStore.nwsLookup(for: rural) == nil, "nws client: a server error is not cached (retry next time)")
    let notUS = NWSClient(fetch: { _ in throw WeatherClientError.http(404) })
    let canada = WeatherPlace(name: "Toronto", admin: nil, country: nil, latitude: 43.65, longitude: -79.38, timezone: "America/Toronto")
    let c1 = await notUS.observation(for: canada, store: nwsStore, now: now); check(c1 == nil && nwsStore.nwsLookup(for: canada)?.isUS == false, "nws client: 404 from /points = not US, cached")
    let refetchCount = Calls()
    let notUS2 = NWSClient(fetch: { u in refetchCount.add(u.absoluteString); throw WeatherClientError.http(404) })
    let c2 = await notUS2.observation(for: canada, store: nwsStore, now: now + 86400); check(c2 == nil && refetchCount.urls.isEmpty, "nws client: not-US answer reused for days")
    let c3 = await notUS2.observation(for: canada, store: nwsStore, now: now + 8 * 86400); check(c3 == nil && refetchCount.urls.count == 1, "nws client: not-US answer expires after a week")
    // station fails → next station
    let flaky = NWSClient(fetch: { url in
        switch url.absoluteString {
        case "https://api.weather.gov/points/37.87,-122.27": return Data(pointsJSON.utf8)
        case "https://api.weather.gov/gridpoints/MTR/85,105/stations": return Data(stationsJSON.utf8)
        case "https://api.weather.gov/stations/D3169/observations?limit=3": return obsJSON([feature(temp: "29.4", text: "", at: "2026-10-04T20:15:00+00:00")])
        default: throw WeatherClientError.http(503)
        }
    })
    let fl = await flaky.observation(for: berkeley, store: nil, now: now)
    check(fl?.stationId == "D3169" && fl?.temperature == 29.4 && fl?.condition == nil, "nws client: failing airports → the mesonet station (temperature only)")
    UserDefaults(suiteName: nwsSuite)!.removePersistentDomain(forName: nwsSuite)

    // sky borrowed from an airport station when the temperature station has none (one extra call at most)
    let skyStations = (0..<5).map { #"{"geometry":{"coordinates":[-122.27,\#(37.87 + Double($0) * 0.003)]},"properties":{"stationIdentifier":"W\#($0)"}}"# }
        + [#"{"geometry":{"coordinates":[-122.2269,37.7213]},"properties":{"stationIdentifier":"KOAK"}}"#]
    let skyStationsJSON = #"{"features":[\#(skyStations.joined(separator: ","))]}"#
    let skyCalls = Calls()
    func skyClient(koak: Data) -> NWSClient {
        NWSClient(fetch: { url in
            skyCalls.add(url.absoluteString)
            switch url.absoluteString {
            case "https://api.weather.gov/points/37.87,-122.27": return Data(pointsJSON.utf8)
            case "https://api.weather.gov/gridpoints/MTR/85,105/stations": return Data(skyStationsJSON.utf8)
            case "https://api.weather.gov/stations/W0/observations?limit=3": return obsJSON([feature(temp: "29.4", text: "", at: "2026-10-04T20:15:00+00:00")])
            case "https://api.weather.gov/stations/KOAK/observations?limit=3": return koak
            default: throw WeatherClientError.http(503)
            }
        })
    }
    let withSky = await skyClient(koak: obsJSON([feature(temp: "28", text: "Clear", at: "2026-10-04T20:20:00+00:00")])).observation(for: berkeley, store: nil, now: now)
    check(withSky?.stationId == "W0" && withSky?.temperature == 29.4 && withSky?.condition == .clear && withSky?.skyStationId == "KOAK", "nws sky: temperature from the first station, sky (Clear) from the airport")
    check(skyCalls.urls.filter { $0.contains("/observations") }.count == 2, "nws sky: exactly one extra observation call")
    let noSkyAnywhere = await skyClient(koak: obsJSON([feature(temp: "28", text: "", at: "2026-10-04T20:20:00+00:00")])).observation(for: berkeley, store: nil, now: now)
    check(noSkyAnywhere?.temperature == 29.4 && noSkyAnywhere?.condition == nil && noSkyAnywhere?.skyStationId == nil, "nws sky: no station has a sky → condition stays nil (Open-Meteo's is used)")
    let staleSky = await skyClient(koak: obsJSON([feature(temp: "28", text: "Clear", at: "2026-10-04T12:00:00+00:00")])).observation(for: berkeley, store: nil, now: now)
    check(staleSky?.condition == nil, "nws sky: a stale airport reading is not borrowed")
    check(NWSSelect.skyStation(sts, near: berkeley, excluding: ["KOAK"]) == nil && NWSSelect.skyStation(sts, near: berkeley, excluding: [])?.id == "KOAK", "nws sky: nearest unasked K station within 25 km")

    // my city: auto flag + location rules
    let autoSuite = "lulupet.test-auto-\(UUID().uuidString)"
    let autoStore = WeatherStore(defaults: UserDefaults(suiteName: autoSuite)!)
    check(!autoStore.myPlaceAuto, "location: auto is off by default")
    autoStore.myPlaceAuto = true
    check(autoStore.myPlaceAuto && WeatherStore(defaults: UserDefaults(suiteName: autoSuite)!).myPlaceAuto, "location: auto persists")
    autoStore.myPlaceAuto = false
    check(!autoStore.myPlaceAuto, "location: auto off again")
    UserDefaults(suiteName: autoSuite)!.removePersistentDomain(forName: autoSuite)
    check(LocationRules.isDue(last: nil, now: 5) && !LocationRules.isDue(last: 1000, now: 1000 + 3 * 3600 - 1) && LocationRules.isDue(last: 1000, now: 1000 + 3 * 3600) && LocationRules.isDue(last: 1000, now: 500), "location: due when never, after 3 h, or when the clock went back")
    check(LocationRules.deadline(auto: false, last: nil, now: 50) == nil, "location: no deadline while auto is off")
    check(LocationRules.deadline(auto: true, last: nil, now: 50) == 50 && LocationRules.deadline(auto: true, last: 1000, now: 1500) == 1000 + 10800 && LocationRules.deadline(auto: true, last: 1000, now: 50_000) == 50_000, "location: deadline = last + 3 h, now when overdue")
    check(LocationRules.needsGeocode(current: nil, latitude: 37.87, longitude: -122.27), "location: no city yet = geocode")
    check(!LocationRules.needsGeocode(current: berkeley, latitude: 37.88, longitude: -122.26), "location: ~1.4 km move = same city")
    check(LocationRules.needsGeocode(current: berkeley, latitude: 37.80, longitude: -122.27), "location: ~7.8 km move = geocode again")
    var lh = HousekeepingDeadlines(); lh.location = 4000
    check(HousekeepingTask.location.isWallClock && lh[.location] == 4000 && Housekeeping.due(lh, uptime: 1, wall: 4000) == [.location] && HousekeepingDeadlines()[.location] == nil, "housekeeping: location deadline on the wall clock")
}

// v0.14.2: presence outfit + pose, and what the 想 TA bubble draws for them
do {
    for p in [PetPose.idle, .doze, .quiet, .focus, .dnd, .hidden] + WeatherLook.allCases.map(PetPose.weather) {
        check(PetPose(raw: p.raw) == p, "pose roundtrip \(p.raw)")
    }
    check(PetPose(raw: "weather:rain") == .weather(.rain) && PetPose.weather(.snow).raw == "weather:snow", "weather pose words")
    check(PetPose(raw: "levitating") == .idle && PetPose(raw: "weather:meteor") == .idle && PetPose(raw: "") == .idle, "unknown pose reads as idle")
    func d(hidden: Bool = false, dnd: Bool = false, focus: Bool = false, dozing: Bool = false, quiet: Bool = false,
           weather: WeatherLook? = nil, clips: Bool = false) -> PetPose {
        PetPose.derive(hidden: hidden, dnd: dnd, focus: focus, dozing: dozing, quiet: quiet, weather: weather, hasWeatherClips: clips)
    }
    check(d() == .idle, "derive: idle")
    check(d(hidden: true, dnd: true, focus: true, dozing: true, quiet: true, weather: .rain, clips: true) == .hidden, "derive: hidden wins")
    check(d(dnd: true, focus: true, dozing: true, quiet: true) == .dnd, "derive: dnd before focus")
    check(d(focus: true, dozing: true, quiet: true) == .focus, "derive: focus before doze")
    check(d(dozing: true, quiet: true, weather: .rain, clips: true) == .doze, "derive: doze before quiet")
    check(d(quiet: true, weather: .rain, clips: true) == .quiet, "derive: quiet before weather")
    check(d(weather: .rain, clips: true) == .weather(.rain), "derive: weather with clips")
    check(d(weather: .rain, clips: false) == .idle && d(weather: nil, clips: true) == .idle, "derive: weather without clips / look = idle")

    let look = PresenceLook(outfit: "pajama", pose: .weather(.rain))
    let pay = PresenceInfo.payload(lastSeen: 5, dnd: nil, look: look)
    check(pay["outfit"] as? String == "pajama" && pay["pose"] as? String == "weather:rain", "payload carries outfit + pose")
    check(Set(PresenceInfo.payload(lastSeen: 5, dnd: nil).keys) == ["lastSeen"], "payload without look = old shape")
    check(Set(PresenceInfo.payload(lastSeen: 5, dnd: nil, look: PresenceLook(outfit: "x")).keys) == ["lastSeen", "outfit"], "payload outfit only (sign-off)")
    let data = try JSONSerialization.data(withJSONObject: pay)
    check(PresenceInfo.decode(data) == PresenceInfo(lastSeen: 5, outfit: "pajama", pose: .weather(.rain)), "presence roundtrip outfit + pose")
    check(PresenceInfo.decode(Data(#"{"lastSeen":1234}"#.utf8)) == PresenceInfo(lastSeen: 1234), "old payload without outfit / pose still decodes")
    check(PresenceInfo.decode(Data(#"{"lastSeen":1,"pose":"hover-board","outfit":"lace"}"#.utf8)) == PresenceInfo(lastSeen: 1, outfit: "lace", pose: .idle), "unknown pose → idle, outfit kept")
    check(PresenceInfo.decode(Data(#"{"lastSeen":1,"pose":7,"outfit":""}"#.utf8)) == PresenceInfo(lastSeen: 1), "odd types / empty outfit ignored")
    check(PresenceLook.cleanOutfit("../x") == nil && PresenceLook.cleanOutfit(String(repeating: "a", count: 65)) == nil && PresenceLook.cleanOutfit("lace") == "lace", "outfit sanitised")

    let rainy: (WeatherLook) -> Bool = { $0 == .rain }
    check(ThinkPoseLook.resolve(nil, hasFocusClip: true, hasWeatherClip: rainy) == .idleLoop, "bubble: no pose = idle")
    check(ThinkPoseLook.resolve(.hidden, hasFocusClip: false, hasWeatherClip: rainy) == .idleLoop, "bubble: hidden = idle")
    check(ThinkPoseLook.resolve(.doze, hasFocusClip: false, hasWeatherClip: rainy) == .dozeStill, "bubble: doze")
    check(ThinkPoseLook.resolve(.quiet, hasFocusClip: false, hasWeatherClip: rainy) == .quietStill, "bubble: quiet")
    check(ThinkPoseLook.resolve(.focus, hasFocusClip: true, hasWeatherClip: rainy) == .focusClip, "bubble: focus clip")
    check(ThinkPoseLook.resolve(.focus, hasFocusClip: false, hasWeatherClip: rainy) == .focusStill, "bubble: focus without clip = still + 🍅")
    check(ThinkPoseLook.resolve(.dnd, hasFocusClip: false, hasWeatherClip: rainy) == .dndStill, "bubble: dnd")
    check(ThinkPoseLook.resolve(.weather(.rain), hasFocusClip: false, hasWeatherClip: rainy) == .weatherClip(.rain), "bubble: weather clip")
    check(ThinkPoseLook.resolve(.weather(.snow), hasFocusClip: false, hasWeatherClip: rainy) == .idleLoop, "bubble: weather without clip = idle")
    check(ThinkPoseLook.dndSign(DNDStatus(mood: "angry", untilMs: 0)) == "😤 生气中" && ThinkPoseLook.dndSign(nil) == "🔕 勿扰中"
          && ThinkPoseLook.dndSign(DNDStatus(mood: "newmood", untilMs: 0)) == "🔕 勿扰中", "bubble: dnd sign from TA's mood")

    let have = ["lace", "pajama", "bear"]
    check(ThinkOutfit.pick(published: "pajama", lastMessage: "bear", available: have, preferred: "lace") == "pajama", "outfit: published first")
    check(ThinkOutfit.pick(published: "nope", lastMessage: "bear", available: have, preferred: "lace") == "bear", "outfit: unknown published → last message")
    check(ThinkOutfit.pick(published: nil, lastMessage: "nope", available: have, preferred: "lace") == "lace", "outfit: → preferred")
    check(ThinkOutfit.pick(published: nil, lastMessage: nil, available: have, preferred: nil) == "lace" && ThinkOutfit.pick(published: "x", lastMessage: nil, available: [], preferred: nil) == nil, "outfit: first available / none")
}


// MARK: v0.14.4 remind replies (马上 / 等会儿 / 终于做到了)
do {
    // The v0.10–v0.14.3 receive rule, verbatim: a receipt is shown as 「TA 喝啦」 when `isRemindAck(m) && m.remind != nil`.
    func oldClientShowsAck(_ m: Message) -> Bool { Visits.isRemindAck(m) && m.remind != nil }
    func oldHistoryIsReceipt(_ m: Message) -> Bool { m.kind == .remind && m.ackOf != nil && m.remind != nil }

    let now = RemindReply(kind: .water, answer: .now).message(from: .lumei, ackOf: "-R1", ts: 10)
    let later = RemindReply(kind: .water, answer: .later).message(from: .lumei, ackOf: "-R1", ts: 11)
    let late = RemindReply(kind: .stand, answer: .now, late: true).message(from: .lumei, ackOf: "-R2", ts: 12)

    func wire(_ m: Message) -> [String: Any] { (try? JSONSerialization.jsonObject(with: m.firebasePayload())) as? [String: Any] ?? [:] }
    check(wire(now)["remind"] as? String == "water" && wire(now)["answer"] as? String == "now" && wire(now)["late"] == nil, "reply: now wire")
    check(wire(later)["remind"] as? String == "water.later" && wire(later)["answer"] as? String == "later" && wire(later)["ackOf"] as? String == "-R1", "reply: later wire")
    check(wire(late)["remind"] as? String == "stand" && wire(late)["late"] as? Bool == true && wire(late)["answer"] as? String == "now", "reply: late wire")

    for (m, want) in [(now, RemindReply(kind: .water, answer: .now)), (later, RemindReply(kind: .water, answer: .later)),
                      (late, RemindReply(kind: .stand, answer: .now, late: true))] {
        let back = Message.decode(firebaseKey: "-X", value: wire(m))
        check(back.flatMap(RemindReply.decode) == want && back?.extra.isEmpty == true, "reply decodes into typed fields: \(want)")
    }
    let v10 = Message.remind(.water, from: .lumei, ackOf: "-R1", ts: 1)
    check(RemindReply.decode(v10) == RemindReply(kind: .water, answer: .now), "reply: v0.10 receipt = now")
    check(RemindReply.decode(Message.remind(.water, from: .lumei, ts: 1)) == nil, "reply: a new reminder is not a reply")
    var weird = v10; weird.remindRaw = "sleep.later"
    check(RemindReply.decode(weird) == nil, "reply: unknown kind.later → nil")
    check(RemindReply(kind: .water, answer: .later, late: true).late == false, "reply: late only on now")

    // Old-client simulation: a later reply must never be shown as 「TA 喝啦」; now / late replies still are (true for them).
    check(oldClientShowsAck(now) && oldClientShowsAck(late), "old client: now / late reply = 「TA 喝啦」 receipt")
    check(!oldClientShowsAck(later) && !oldHistoryIsReceipt(later), "old client: 等会儿 reply is NOT a receipt (water.later is not a ReminderKind)")
    check(later.kind == .remind && later.ackOf != nil && later.remindRaw == "water.later", "old client keeps remind / ackOf")
    check(Message.decode(firebaseKey: "-X", value: wire(later)).map { $0.firebasePayload() == later.firebasePayload() } == true, "later reply re-encodes unchanged")

    check(RemindReply(kind: .water, answer: .now).line == "TA 说马上喝 💧" && RemindReply(kind: .stand, answer: .now).line == "TA 说马上起来动动", "lines: now")
    check(RemindReply(kind: .water, answer: .later).line == "TA 说等会儿再喝 ⏰" && RemindReply(kind: .stand, answer: .later).line == "TA 说等会儿再动", "lines: later")
    check(RemindReply(kind: .water, answer: .now, late: true).line == "TA 终于喝啦 💧" && RemindReply(kind: .stand, answer: .now, late: true).line == "TA 终于起来动啦", "lines: late")

    check(Visits.remindHistoryLine(later, fromMe: false) == "⏰ TA 说等会儿" && Visits.remindHistoryLine(later, fromMe: true) == "⏰ 你说等会儿", "history: later")
    check(Visits.remindHistoryLine(late, fromMe: false) == "🧍 TA 终于起来动啦" && Visits.remindHistoryLine(late, fromMe: true) == "🧍 你终于起来动啦", "history: late")
    check(Visits.remindHistoryLine(now, fromMe: false) == "💧 TA 喝啦" && Visits.remindHistoryLine(v10, fromMe: true) == "💧 你喝啦", "history: now unchanged")

    check(RemindReply.isWithinLateWindow(snoozedAt: 1000, now: 1000 + 600) && RemindReply.isWithinLateWindow(snoozedAt: 1000, now: 1000 + 7200), "late window: ≤ 2 h")
    check(!RemindReply.isWithinLateWindow(snoozedAt: 1000, now: 1000 + 7201) && !RemindReply.isWithinLateWindow(snoozedAt: 1000, now: 999), "late window: > 2 h / clock went back")

    let s = AwaySummary.build([now, later, late], me: .lulu, stickerLabel: { _ in nil })
    check(s?.acks == 2 && s?.laterReplies == 1 && s?.unknown == 0 && s?.total == 3 && s?.lines.contains("⏰ TA 说等会儿") == true, "away summary counts replies: \(String(describing: s?.lines))")

    let d = UserDefaults(suiteName: "lulupet.test-remindsnooze-\(UUID().uuidString)")!
    let st = PersonalToolsStore(defaults: d)
    check(st.remindSnooze(.water) == nil, "snooze origin: none by default")
    st.setRemindSnooze(RemindSnoozeOrigin(ackOf: "-R1", at: 5), for: .water)
    check(st.remindSnooze(.water) == RemindSnoozeOrigin(ackOf: "-R1", at: 5) && st.remindSnooze(.stand) == nil, "snooze origin: per kind")
    st.setRemindSnooze(nil, for: .water)
    check(st.remindSnooze(.water) == nil, "snooze origin: cleared")
}
// v0.15 stickers: 77-sticker manifest, 常用 / 更多表情 rules.
do {
    let built = StickerCatalog(root: URL(fileURLWithPath: "Resources/Stickers"))
    let ids = built.stickers.map(\.id)
    check(ids.count == 78 && Set(ids).count == 78, "manifest: 78 unique sticker ids (77 of v0.15 + 放个屁) (\(ids.count))")
    check(ids.prefix(24).elementsEqual(StickerPanel.defaultFavorites), "v0.15 manifest: the original 24 come first, in their old order")
    check(built.stickers.allSatisfy { FileManager.default.fileExists(atPath: built.root.appendingPathComponent($0.file).path) }, "v0.15 manifest: every sticker file exists in Resources")
    let assetsJSON = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "assets/stickers.json")))) as? [[String: Any]] ?? []
    check(assetsJSON.allSatisfy { FileManager.default.fileExists(atPath: "assets/gifs/\($0["gif"] as? String ?? "?").gif") }, "v0.15 manifest: every sticker has its source gif in assets/gifs")
    check(built.stickers.allSatisfy { $0.group.flatMap(StickerGroup.init(rawValue:)) != nil }, "v0.15 manifest: every sticker has a known group")
    let intimate = Set(built.stickers.filter(\.intimate).map(\.id))
    check(intimate == ["hug", "kiss", "nuzzle", "holdhands", "sleeptogether", "wink", "mwah", "mwah2", "anwei"], "v0.15: intimate stickers \(intimate.sorted())")
    let friend = ContentPolicy(myMode: .friend, partnerMode: .friend, me: .lulu, partner: .lumei)
    let couple = ContentPolicy(myMode: .couple, partnerMode: .couple, me: .lulu, partner: .lumei)
    let solo = ContentPolicy(myMode: .solo, partnerMode: nil, me: .lulu, partner: nil)
    // `friendIDs` (historical name): the ids a mode that hides intimate stickers shows — solo since v0.26
    let friendIDs = built.stickers.filter { solo.allowsSticker(intimate: $0.intimate) }.map(\.id)
    check(friendIDs.count == 69 && !friendIDs.contains("mwah") && !friendIDs.contains("mwah2") && !friendIDs.contains("anwei"), "v0.26: solo hides the 9 intimate stickers (\(friendIDs.count) left)")
    check(built.stickers.filter { couple.allowsSticker(intimate: $0.intimate) }.count == 78, "v0.15: couple mode shows all 78")
    // v0.26 「朋友动作优先」: friend mode shows all 78, the 69 friend ones first (library order), the 9 intimate ones after
    let friendOrder = friend.orderedStickers(built.stickers).map(\.id)
    let friendDemoted = friend.demotedStickers(built.stickers)
    check(friendOrder.count == 78 && Array(friendOrder.prefix(69)) == friendIDs && Set(friendOrder.suffix(9)) == intimate
          && Array(friendOrder.suffix(9)) == ids.filter(intimate.contains), "v0.26: friend panel order: friend stickers first, intimate after (\(friendOrder.suffix(9)))")
    check(friendDemoted == intimate && couple.demotedStickers(built.stickers).isEmpty && solo.demotedStickers(built.stickers).isEmpty, "v0.26: only friend mode demotes")
    check(couple.orderedStickers(built.stickers).map(\.id) == ids, "v0.26: couple panel order = library order (unchanged)")
    check(ContentPolicy.groupStickers(built.stickers).count == 69 && ContentPolicy.groupStickers(built.stickers).allSatisfy { !$0.intimate },
          "v0.26: the group room (客厅) still lists no intimate sticker")
    check(StickerPanel.friendFirst(["a", "hug", "b", "kiss"], demoted: ["hug", "kiss"]) == ["a", "b", "hug", "kiss"]
          && StickerPanel.friendFirst(["hug", "a"], demoted: []) == ["hug", "a"], "v0.26: friendFirst is a stable partition")
    let friendRanked = StickerPanel.ranked(counts: [:], recent: [:], visible: friendOrder, demoted: friendDemoted)
    check(Array(friendRanked.prefix(16)) == Array(StickerPanel.defaultFavorites.filter { !intimate.contains($0) }.prefix(16))
          && Array(friendRanked.suffix(9)).allSatisfy(intimate.contains), "v0.26: friend 常用 for a new user: friend stickers first, intimate last")
    check(StickerPanel.frequent(quickBar: [], counts: [:], recent: [:], visible: friendOrder, demoted: friendDemoted).allSatisfy { !intimate.contains($0) },
          "v0.26: friend 常用 seeding has no intimate sticker")
    check(StickerPanel.ranked(counts: ["hug": 3], recent: [:], visible: friendOrder, demoted: friendDemoted).first == "hug",
          "v0.26: a sticker the friend really sends often still rises in 常用 (their own choice)")
    let defaultBar = StickerPanel.seedQuickBar(favorites: nil, counts: [:], recent: [:], library: ids)
    let friendBar = StickerPanel.shownBar(stored: defaultBar, visible: friendOrder, counts: [:], recent: [:], demoted: friendDemoted)
    check(defaultBar == ["missyou", "hug", "kiss", "nuzzle", "flower", "night", "morning", "run"]
          && friendBar == ["missyou", "flower", "night", "morning", "run", "hug", "kiss", "nuzzle"], "v0.26: friend default quick bar: friend stickers first (\(friendBar))")
    check(StickerPanel.shownBar(stored: defaultBar, visible: ids, counts: [:], recent: [:]) == defaultBar, "v0.26: couple quick bar unchanged")
    check(StickerPanel.grouped(friend.orderedStickers(built.stickers)).first { $0.group == .love }.map { g in
        let i = g.stickers.map(\.intimate)
        return i.firstIndex(of: true).map { first in !i[first...].contains(false) } ?? true
    } == true, "v0.26: 更多表情 (friend): inside a group the intimate stickers come last")

    // grouping covers the library once, in group order
    let groups = StickerPanel.grouped(built.stickers)
    check(groups.map { $0.group } == StickerGroup.allCases.map { Optional($0) } && groups.reduce(0) { $0 + $1.stickers.count } == 78, "v0.15: 更多表情 groups cover all 78")
    check(StickerPanel.grouped([Sticker(id: "x", label: "x", file: "x.gif", group: "future")]).first?.group == nil, "v0.15: unknown group → 其他")

    // 常用 ordering
    let vis = ids
    check(StickerPanel.favorites(pinned: nil, recent: [:], visible: vis) == StickerPanel.defaultFavorites, "常用: default = the original 24, old order")
    check(StickerPanel.favorites(pinned: nil, recent: [:], visible: friendIDs) == StickerPanel.defaultFavorites.filter { !intimate.contains($0) }, "常用: solo filter hides intimate")
    let pinned = ["hug", "xiaosi", "chigua", "gone", "xiaosi"]
    check(StickerPanel.favorites(pinned: pinned, recent: [:], visible: vis) == ["hug", "xiaosi", "chigua"], "常用: pinned order, unknown + duplicates dropped")
    check(StickerPanel.favorites(pinned: pinned, recent: ["chigua": 30, "hug": 10], visible: vis) == ["chigua", "hug", "xiaosi"], "常用: recent first (newest first), unused keep pinned order")
    check(StickerPanel.favorites(pinned: pinned, recent: ["xiaosi": 5, "chigua": 5], visible: vis) == ["xiaosi", "chigua", "hug"], "常用: equal timestamps keep pinned order")
    check(StickerPanel.favorites(pinned: pinned, recent: ["mwah": 99], visible: vis) == ["hug", "xiaosi", "chigua"], "常用: recent use of an unpinned sticker does not pin it")
    check(StickerPanel.toggled("chigua", pinned: nil) == StickerPanel.defaultFavorites, "常用: full list refuses to grow")
    check(!StickerPanel.canAdd(pinned: nil, visible: vis) && StickerPanel.canAdd(pinned: Array(StickerPanel.defaultFavorites.dropLast()), visible: vis), "常用: canAdd false when 24")
    check(StickerPanel.toggled("hug", pinned: nil) == StickerPanel.defaultFavorites.filter { $0 != "hug" }, "常用: first edit starts from the default 24")
    check(StickerPanel.toggled("a", pinned: ["b"]) == ["b", "a"] && StickerPanel.toggled("a", pinned: ["a", "b"]) == ["b"], "常用: toggle adds at the end / removes")
    let hidden = StickerPanel.toggled("xiaosi", pinned: ["mwah"])
    check(hidden == ["mwah", "xiaosi"] && StickerPanel.favorites(pinned: hidden, recent: [:], visible: friendIDs) == ["xiaosi"], "常用: solo hides a pinned intimate sticker but keeps the pin")
    check(StickerPanel.recorded("a", at: 7, in: ["a": 1, "b": 2]) == ["a": 7, "b": 2], "recent: stamp")
    let big = Dictionary(uniqueKeysWithValues: (0..<300).map { ("s\($0)", Int64($0)) })
    let trimmed = StickerPanel.recorded("new", at: 1000, in: big)
    check(trimmed.count == 200 && trimmed["new"] == 1000 && trimmed["s0"] == nil && trimmed["s299"] == 299, "recent: capped at 200, oldest dropped")

    // stored keys
    let ps = ConfigStore(profile: "test-\(UUID().uuidString)")
    check(ps.stickerFavorites == nil && ps.stickerRecent.isEmpty, "stickerFavorites / stickerRecent default: absent")
    ps.stickerFavorites = ["hug", "mwah"]
    ps.stickerRecent = ["mwah": 1759000000000]
    check(ps.stickerFavorites == ["hug", "mwah"] && ps.stickerRecent == ["mwah": 1759000000000], "stickerFavorites / stickerRecent round trip")
    check((ps.defaults.array(forKey: "stickerFavorites") as? [String]) == ["hug", "mwah"] && (ps.defaults.dictionary(forKey: "stickerRecent") as? [String: Int64]) == ["mwah": 1759000000000], "sticker prefs wire shape")

    // v0.15.1 快捷栏 + 按发送次数排的常用
    check(ps.stickerQuickBar == nil && ps.stickerSendCounts == nil, "stickerQuickBar / stickerSendCounts default: absent")
    ps.stickerQuickBar = ["hug", "mwah"]
    ps.stickerSendCounts = ["hug": 3, "mwah": 1]
    check(ps.stickerQuickBar == ["hug", "mwah"] && ps.stickerSendCounts == ["hug": 3, "mwah": 1], "stickerQuickBar / stickerSendCounts round trip")
    check((ps.defaults.array(forKey: "stickerQuickBar") as? [String]) == ["hug", "mwah"] && (ps.defaults.dictionary(forKey: "stickerSendCounts") as? [String: Int]) == ["hug": 3, "mwah": 1], "quick bar prefs wire shape")
    ps.wipe()

    // count cache built from a fixture history.jsonl (only my own sticker messages)
    let fxDir = FileManager.default.temporaryDirectory.appendingPathComponent("lulu-stk-\(UUID().uuidString)")
    let fx = HistoryStore(directory: fxDir)
    var fxMsgs: [Message] = []
    var t: Int64 = 1_000
    func fxAdd(_ m: Message) { fxMsgs.append(m) }
    for (id, n) in [("chigua", 5), ("xiaosi", 3), ("hug", 3), ("mwah", 1)] { for _ in 0..<n { t += 1; fxAdd(.sticker(id, from: .lulu, ts: t)) } }
    for _ in 0..<9 { t += 1; fxAdd(.sticker("wow", from: .lumei, ts: t)) }   // TA's sends do not count
    fxAdd(.text("hi", from: .lulu, ts: t + 1))
    fx.merge(fxMsgs)
    let fxCounts = StickerPanel.sendCounts(from: HistoryStore(directory: fxDir).all(), me: .lulu)
    check(fxCounts == ["chigua": 5, "xiaosi": 3, "hug": 3, "mwah": 1], "send counts: my sticker messages only, from history.jsonl")
    try? FileManager.default.removeItem(at: fxDir)

    // ranking
    let rankRecent: [String: Int64] = ["xiaosi": 50, "hug": 40]
    let rk = StickerPanel.ranked(counts: fxCounts, recent: rankRecent, visible: vis)
    check(Array(rk.prefix(4)) == ["chigua", "xiaosi", "hug", "mwah"], "ranking: count desc, ties by recency (xiaosi newer than hug)")
    check(rk.count == 78 && Set(rk).count == 78, "ranking covers every visible sticker once")
    check(StickerPanel.ranked(counts: [:], recent: [:], visible: vis).prefix(24).elementsEqual(StickerPanel.defaultFavorites), "ranking: no history = default original order")
    check(StickerPanel.ranked(counts: ["hug": 2], recent: [:], visible: friendIDs).first == StickerPanel.defaultFavorites[0] && !StickerPanel.ranked(counts: ["hug": 2], recent: [:], visible: friendIDs).contains("hug"), "ranking: solo filter drops intimate even when most-sent")
    let freq0 = StickerPanel.frequent(quickBar: [], counts: [:], recent: [:], visible: vis)
    check(freq0.count == 16 && freq0.elementsEqual(StickerPanel.defaultFavorites.prefix(16)), "常用: new user = first 16 of the default order")
    let freq1 = StickerPanel.frequent(quickBar: ["chigua", "missyou"], counts: fxCounts, recent: rankRecent, visible: vis)
    check(freq1.count == 16 && !freq1.contains("chigua") && !freq1.contains("missyou") && Array(freq1.prefix(3)) == ["xiaosi", "hug", "mwah"], "常用: excludes the quick bar, max 16, most-sent first")
    check(StickerPanel.frequent(quickBar: [], counts: fxCounts, recent: [:], visible: ["a", "b"]).count == 2, "常用: fewer stickers than 16 is fine")

    // quick bar: cap / order / friend filter
    check(StickerPanel.quickBar(stored: ids, visible: vis).count == 8, "quick bar: capped at 8")
    check(StickerPanel.quickBar(stored: ["a", "b", "a", "gone", "c"], visible: ["a", "b", "c"]) == ["a", "b", "c"], "quick bar: order kept, duplicates and unknown ids dropped")
    let barWithIntimate = ["missyou", "hug", "kiss", "flower", "night"]
    check(StickerPanel.quickBar(stored: barWithIntimate, visible: friendIDs) == ["missyou", "flower", "night"] && barWithIntimate.count == 5, "quick bar: solo hides intimate stickers, stored list untouched")
    check(StickerPanel.equipped("x", in: ["a", "b"], visible: ["a", "b", "x"]).list == ["a", "b", "x"], "quick bar: equip appends")
    let full8 = ["a", "b", "c", "d", "e", "f", "g", "h"]
    let eq = StickerPanel.equipped("x", in: full8, visible: full8 + ["x"])
    check(eq.list == ["a", "b", "c", "d", "e", "f", "g", "x"] && eq.replaced == "h", "quick bar: full → replaces the last slot and says which")
    check(StickerPanel.equipped("c", in: full8, visible: full8).list == full8, "quick bar: equipping a member changes nothing")
    let eqHidden = StickerPanel.equipped("x", in: ["a", "b", "c", "d", "e", "f", "g", "hidden"], visible: ["a", "b", "c", "d", "e", "f", "g", "x"])
    check(eqHidden.replaced == "g" && eqHidden.list.last == "hidden", "quick bar: full + hidden last slot → replaces the last slot shown")
    check(StickerPanel.removed("b", from: ["a", "b", "c"]) == ["a", "c"], "quick bar: remove shifts left")
    check(StickerPanel.moved("c", by: -1, in: ["a", "b", "c"], visible: ["a", "b", "c"]) == ["a", "c", "b"], "quick bar: move left")
    check(StickerPanel.moved("a", by: -1, in: ["a", "b"], visible: ["a", "b"]) == ["a", "b"] && StickerPanel.moved("b", by: 1, in: ["a", "b"], visible: ["a", "b"]) == ["a", "b"], "quick bar: move at the edge is a no-op")
    check(StickerPanel.moved("c", by: -1, in: ["a", "hid", "c"], visible: ["a", "c"]) == ["c", "hid", "a"], "quick bar: move skips hidden slots, hidden id keeps its place")
    check(StickerPanel.recommended(stored: ["a"], counts: fxCounts, recent: rankRecent, visible: vis).count == 8 && StickerPanel.recommended(stored: ["a"], counts: fxCounts, recent: rankRecent, visible: vis).prefix(4).elementsEqual(["chigua", "xiaosi", "hug", "mwah"]), "按常用推荐: top 8 by sends")
    check(StickerPanel.recommended(stored: ["hug", "missyou"], counts: fxCounts, recent: rankRecent, visible: friendIDs) == Array(StickerPanel.ranked(counts: fxCounts, recent: rankRecent, visible: friendIDs).prefix(7)) + ["hug"], "按常用推荐: a hidden stored sticker keeps its slot")

    // migration seeding
    let lib = vis
    check(StickerPanel.seedQuickBar(favorites: nil, counts: [:], recent: [:], library: lib) == Array(StickerPanel.defaultFavorites.prefix(8)), "seed: new user, no history = first 8 of the default order")
    check(StickerPanel.seedQuickBar(favorites: StickerPanel.defaultFavorites, counts: [:], recent: [:], library: lib) == Array(StickerPanel.defaultFavorites.prefix(8)), "seed: untouched default favorites = same as none")
    check(StickerPanel.seedQuickBar(favorites: nil, counts: fxCounts, recent: rankRecent, library: lib) == ["chigua", "xiaosi", "hug", "mwah"] + StickerPanel.defaultFavorites.filter { !["chigua", "xiaosi", "hug", "mwah"].contains($0) }.prefix(4), "seed: most-sent first, then default order")
    check(StickerPanel.seedQuickBar(favorites: ["heart", "gone", "cry"], counts: fxCounts, recent: rankRecent, library: lib) == ["heart", "cry", "chigua", "xiaosi", "hug", "mwah", "missyou", "kiss"], "seed: customized favorites first, then most-sent, then default order")
    check(StickerPanel.seedQuickBar(favorites: Array(ids.reversed()), counts: [:], recent: [:], library: lib) == Array(ids.reversed().prefix(8)), "seed: many customized favorites are cut at 8")

    // label fallback in `text`
    let fm = Message.sticker("mwah", from: .lulu, ts: 1, label: "么么哒")
    check(fm.text == "[表情] 么么哒" && fm.stickerFallbackLabel == "么么哒" && Message.sticker("hug", from: .lulu, ts: 1).text == nil, "sticker label fallback in text")
    check(Message.text("[表情] 么么哒", from: .lulu, ts: 1).stickerFallbackLabel == nil, "fallback label only on sticker messages")
    check(Visits.coupleMove(for: .sticker, text: fm.text, label: "么么哒") == .kiss, "么么哒 → kiss move")
    check(SoundEvent.forSticker("haha") == .happy && SoundEvent.forSticker("heng") == .angry && SoundEvent.forSticker("xinsui") == .cry && SoundEvent.forSticker("chigua") == nil, "v0.15 sticker sounds follow their reaction")
    // every new sticker with a reaction has its reactions.json entry
    let rt = ReactionTable(url: URL(fileURLWithPath: "assets/reactions.json"))
    let noEntry = Set(["chigua", "xiayu"])
    check(ids.dropFirst(24).allSatisfy { noEntry.contains($0) || rt.entries[$0] != nil }, "v0.15: new stickers have reactions (except default ones)")
}
// MARK: v0.15.1 partner status tag
do {
    var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
    let now: Int64 = 1_760_000_000_000
    check(PartnerBadge.make(online: nil, neverSeen: true, lastSeenMs: nil, dnd: nil, focus: nil, nowMs: now, calendar: cal) == .init(dot: "⚪️", text: "还没上线过"), "badge: never seen")
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: nil, focus: nil, nowMs: now, calendar: cal).text == "在线", "badge: online")
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: DNDStatus(mood: "angry", untilMs: 0), focus: nil, nowMs: now, calendar: cal) == .init(dot: "😤", text: "生气中"), "badge: dnd mood")
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: DNDStatus(mood: "angry", untilMs: now - 1), focus: nil, nowMs: now, calendar: cal).text == "在线", "badge: expired dnd")
    check(PartnerBadge.make(online: false, neverSeen: false, lastSeenMs: now - 12 * 60_000, dnd: nil, focus: nil, nowMs: now, calendar: cal).text == "离线 · 12 分钟前", "badge: offline minutes")
    check(PartnerBadge.make(online: false, neverSeen: false, lastSeenMs: now - 30_000, dnd: nil, focus: nil, nowMs: now, calendar: cal).text == "离线 · 刚刚", "badge: offline just now")
    check(PartnerBadge.make(online: false, neverSeen: false, lastSeenMs: nil, dnd: nil, focus: nil, nowMs: now, calendar: cal).text == "离线", "badge: offline unknown")
    check(PartnerBadge.make(online: false, neverSeen: false, lastSeenMs: now - 3 * 86_400_000, dnd: nil, focus: nil, nowMs: now, calendar: cal).text.hasPrefix("离线 · 10月"), "badge: offline date")
}

// MARK: v0.15.3 quick-bar drag & drop
do {
    let vis = ["a","b","c","d","e","f","g","h","i","j"]
    check(StickerPanel.dropped("c", onto: 0, in: ["a","b","c"], visible: vis).list == ["c","a","b"], "drop: reorder to front")
    check(StickerPanel.dropped("a", onto: 5, in: ["a","b","c"], visible: vis).list == ["b","c","a"], "drop: reorder past end = last")
    let r = StickerPanel.dropped("z", onto: 1, in: ["a","b","c"], visible: vis + ["z"])
    check(r.list == ["a","z","c"] && r.replaced == "b", "drop: library sticker takes the slot")
    check(StickerPanel.dropped("d", onto: 7, in: ["a","b","c"], visible: vis).list == ["a","b","c","d"], "drop: empty slot appends")
    let full = ["a","b","c","d","e","f","g","h"]
    let r2 = StickerPanel.dropped("i", onto: 8, in: full, visible: vis)
    check(r2.list.last == "i" && r2.replaced == "h" && r2.list.count == 8, "drop: full bar past end replaces last")
    check(StickerPanel.dropped("b", onto: 0, in: ["x","a","b"], visible: ["a","b"]).list == ["b","a","x"], "drop: hidden ids kept after visible")
}

// MARK: v0.15.4 leave footsteps
do {
    let sm = SoundManifest(url: URL(fileURLWithPath: "assets/sounds.json"))
    let files = sm.files(for: "leave")
    // 10 at first; the spring one was removed after the 2026-12 sound review.
    check(files.count == 9 && files.allSatisfy { FileManager.default.fileExists(atPath: "assets/sounds/" + $0) }, "shipped sounds: 9 leave footsteps, all present")
}

// MARK: v0.15.5 叫 TA 升级
do {
    let ping = UpgradePing.message(from: .lulu, version: "0.15.5", ts: 42)!
    check(ping.kind == .text && ping.text == "我升级到 v0.15.5 啦，你也点 🍊 →「检查更新…」升级一下吧～", "v0.15.5: ping is a text message with the agreed copy")
    check(ping.upgradeTo == "0.15.5", "v0.15.5: ping carries upgradeTo")
    check(UpgradePing.message(from: .lulu, version: nil) == nil && UpgradePing.message(from: .lulu, version: "abc") == nil, "v0.15.5: no version → no ping")
    let wire = try JSONSerialization.jsonObject(with: ping.firebasePayload()) as! [String: Any]
    check(wire["upgradeTo"] as? String == "0.15.5" && wire["kind"] as? String == "text", "v0.15.5: upgradeTo on the wire next to kind text")
    let back = Message.decode(firebaseKey: "k1", value: wire)!
    check(back.upgradeTo == "0.15.5" && back.text == ping.text, "v0.15.5: field round-trips")
    check(back.extra["upgradeTo"] == .string("0.15.5"), "v0.15.5: an older decoder (no typed field) keeps upgradeTo in extra")
    let reenc = try JSONSerialization.jsonObject(with: back.firebasePayload()) as! [String: Any]
    check(reenc["upgradeTo"] as? String == "0.15.5", "v0.15.5: extra re-encoded verbatim")
    check(Message.decode(firebaseKey: "k2", value: ["from": "lulu", "kind": "text", "text": "hi", "ts": 1, "upgradeTo": 5])!.upgradeTo == nil, "v0.15.5: non-string upgradeTo reads nil")
    check(UpgradePing.shouldShowUpdateButton(message: ping, mine: "0.15.4"), "v0.15.5: older receiver gets 一键更新")
    check(!UpgradePing.shouldShowUpdateButton(message: ping, mine: "0.15.5"), "v0.15.5: same version → plain text")
    check(!UpgradePing.shouldShowUpdateButton(message: ping, mine: "0.16.0"), "v0.15.5: newer receiver → plain text")
    check(!UpgradePing.shouldShowUpdateButton(message: ping, mine: nil), "v0.15.5: unknown own version → plain text")
    check(!UpgradePing.shouldShowUpdateButton(message: .text("hi", from: .lulu), mine: "0.15.4"), "v0.15.5: ordinary text never gets the button")
    var junk = ping; junk.extra["upgradeTo"] = .string("soon")
    check(!UpgradePing.shouldShowUpdateButton(message: junk, mine: "0.15.4"), "v0.15.5: garbage upgradeTo → plain text")
    check(UpgradePing.canPing(mine: "0.15.5", partner: "0.15.4", sent: nil), "v0.15.5: canPing: partner older, never sent")
    check(!UpgradePing.canPing(mine: "0.15.5", partner: "0.15.4", sent: "0.15.5"), "v0.15.5: canPing: already sent for this version")
    check(UpgradePing.canPing(mine: "0.15.6", partner: "0.15.4", sent: "0.15.5"), "v0.15.5: canPing: re-armed after my upgrade")
    check(!UpgradePing.canPing(mine: "0.15.5", partner: "0.15.5", sent: nil) && !UpgradePing.canPing(mine: "0.15.5", partner: "0.16.0", sent: nil), "v0.15.5: canPing: partner not older")
    check(!UpgradePing.canPing(mine: "0.15.5", partner: nil, sent: nil) && !UpgradePing.canPing(mine: nil, partner: "0.15.0", sent: nil), "v0.15.5: canPing: unknown version")
    check(UpgradePing.alreadySent(mine: "0.15.5", sent: "0.15.5") && !UpgradePing.alreadySent(mine: "0.15.5", sent: "garbage"), "v0.15.5: alreadySent")
    let pcs = ConfigStore(profile: "test-ping-\(UUID().uuidString)")
    check(pcs.upgradePingSent == nil, "v0.15.5: upgradePingSent default nil")
    pcs.upgradePingSent = "0.15.5"
    check(pcs.upgradePingSent == "0.15.5", "v0.15.5: upgradePingSent persists")
}


// MARK: prelaunch-A sync hardening (pure rules)
do {
    let now: Int64 = 1_800_000_000_000
    // future ts guard
    check(WireLimits.isFuture(ts: now + 86_400_001, now: now) && !WireLimits.isFuture(ts: now + 86_400_000, now: now), "A: future ts boundary (> now + 1 day)")
    check(WireLimits.clampCursor(now * 10, now: now) == now + 86_400_000 && WireLimits.clampCursor(5, now: now) == 5, "A: cursor clamp")
    let far = ["from": "lumei", "kind": "text", "text": "x", "ts": now * 10] as [String: Any]
    let ok = ["from": "lumei", "kind": "text", "text": "y", "ts": now + 1000] as [String: Any]
    check(Message.decode(firebaseKey: "-F", value: far, now: now) == nil, "A: future-ts message ignored on receive")
    check(Message.decode(firebaseKey: "-O", value: ok, now: now)?.text == "y", "A: near-future (clock skew) message accepted")
    // caps
    check(Message.decode(firebaseKey: "-T", value: ["from": "lumei", "kind": "text", "text": String(repeating: "a", count: 900), "ts": 5], now: now)?.text?.utf16.count == 500, "A: partner text capped to 500")
    let longField = String(repeating: "s", count: 65)
    let capped = Message.decode(firebaseKey: "-S", value: ["from": "lumei", "kind": "sticker", "stickerId": longField, "outfit": longField, "ackOf": longField, "trip": "deliver", "ts": 5], now: now)
    check(capped != nil && capped?.stickerId == nil && capped?.outfit == nil && capped?.ackOf == nil && capped?.trip == "deliver", "A: over-64 id fields read as absent")
    check(Message.decode(firebaseKey: "-S2", value: ["from": "lumei", "kind": "sticker", "stickerId": String(repeating: "s", count: 64), "ts": 5], now: now)?.stickerId?.count == 64, "A: 64-char stickerId kept")
    check(Message.decode(firebaseKey: "-B", value: ["from": "lumei", "kind": "future", "ts": 5, "blob": String(repeating: "z", count: 5000)], now: now) == nil, "A: message over 4 KB dropped")
    check(Message.decode(firebaseKey: "-N", value: ["from": "lumei", "kind": "voice", "ts": 5, "dur": 3], now: now)?.extra["dur"] == .int(3), "A: small unknown fields still preserved")
    // utf16 limit
    let emoji = String(repeating: "😀", count: 300)   // 300 Characters, 600 UTF-16 units
    check(Message.text(emoji, from: .lulu, ts: 1).text?.utf16.count == 500 && Message.text(emoji, from: .lulu, ts: 1).text?.count == 250, "A: text limit counts UTF-16 units, never splits a character")
    check(WireLimits.clipUTF16("a👨‍👩‍👧b", max: 3) == "a" && WireLimits.clipUTF16("abc", max: 3) == "abc", "A: clip keeps grapheme clusters whole")
    check(Message.clampText(String(repeating: "好", count: 500)).count == 500, "A: 500 BMP characters fit")
    // presence caps
    let longName = String(repeating: "N", count: 200)
    let pj = PresenceInfo.decode(Data("{\"lastSeen\":1,\"app\":\"\(longName)\",\"device\":\"\(longName)\",\"outfit\":\"\(longName)\",\"dnd\":{\"mood\":\"\(longName)\",\"until\":0},\"place\":{\"name\":\"\(longName)\",\"latitude\":1,\"longitude\":2,\"timezone\":\"UTC\"}}".utf8))
    check(pj?.app?.count == 64 && pj?.device?.count == 64 && pj?.dnd?.mood.count == 64 && pj?.place?.name.count == 64, "A: presence strings capped at 64")
    // queue fold
    let fold = QueueFold.split(Array(1...120))
    check(fold.folded == Array(1...70) && fold.kept == Array(71...120), "A: queue fold keeps newest 50")
    check(QueueFold.split(Array(1...50)).folded.isEmpty && QueueFold.split([Int]()).kept.isEmpty, "A: queue under cap untouched")
    // push key
    let k1 = PushKey.generate(at: now), k2 = PushKey.generate(at: now + 5000)
    check(PushKey.isValid(k1) && k1 < k2 && k1.count == 20, "A: push keys are valid and time-ordered")
    check(!PushKey.isValid("with/slash.xxxxxxxxxx") && !PushKey.isValid("short"), "A: invalid keys rejected")
    // non-retryable classification
    check(OutboxPolicy.verdict(status: 400, streamConnected: false) == .park, "A: 400 parks")
    check(OutboxPolicy.verdict(status: 401, streamConnected: true) == .park && OutboxPolicy.verdict(status: 403, streamConnected: true) == .park, "A: 401/403 park when the stream works")
    check(OutboxPolicy.verdict(status: 401, streamConnected: false) == .retry, "A: 401 keeps retrying while the setup is broken")
    check(OutboxPolicy.verdict(status: 500, streamConnected: true) == .retry && OutboxPolicy.verdict(status: 503, streamConnected: true) == .retry && OutboxPolicy.verdict(status: nil, streamConnected: true) == .retry, "A: 5xx / network errors retry")
    // backoff
    check(StreamBackoff.afterConnection(current: 8, livedFor: 2) == 8 && StreamBackoff.afterConnection(current: 8, livedFor: 45) == 1, "A: backoff reset only after a stable connection")
    // SSE splitting
    do {
        var sp = SSELineSplitter()
        let payload = "event: put\ndata: {\"path\":\"/-A\",\"data\":{\"from\":\"lumei\",\"kind\":\"text\",\"ts\":5,\"text\":\"a\u{2028}b\u{2029}c\u{85}d\"}}\r\n\r\nevent: keep-alive\ndata: null\n"
        let lines = sp.feed(Array(payload.utf8))
        check(lines.count == 4 && lines[1].contains("a\u{2028}b\u{2029}c\u{85}d"), "A: SSE splitter keeps U+2028/2029/0085 inside a line: \(lines.count)")
        var parser = SSEParser()
        let evs = lines.compactMap { parser.feed(line: $0) }
        check(evs.count == 2 && FirebaseDecode.messages(from: evs[0]).first?.text == "a\u{2028}b\u{2029}c\u{85}d", "A: event with line-separator characters decodes")
    }
    // outbox persistence round trip
    do {
        let dir = tmp.appendingPathComponent("outbox-rt")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let store = OutboxStore(directory: dir)
        var m1 = Message.text("hi", from: .lulu, ts: 10); m1.id = PushKey.generate(at: 10)
        var m2 = Message.sticker("hug", from: .lulu, ts: 11, label: "抱抱"); m2.id = PushKey.generate(at: 11); m2.character = .lulu; m2.outfit = "bear"
        store.save(.init(pending: [m1, m2], failed: ["-bad"]), pairCode: "CODE", role: .lulu)
        let back = store.load(pairCode: "CODE", role: .lulu)
        check(back.pending == [m1, m2] && back.failed == ["-bad"], "A: outbox round-trips")
        check(store.load(pairCode: "OTHER", role: .lulu) == .init(), "A: outbox dropped for another pair code")
        check(store.load(pairCode: "CODE", role: .lumei) == .init(), "A: outbox dropped for another seat")
        let perms = (try? FileManager.default.attributesOfItem(atPath: store.fileURL.path)[.posixPermissions] as? Int) ?? 0
        check(perms == 0o600, "A: outbox file is 0600")
        store.save(.init(), pairCode: "CODE", role: .lulu)
        check(!FileManager.default.fileExists(atPath: store.fileURL.path), "A: empty outbox removes the file")
        try? Data("garbage".utf8).write(to: store.fileURL)
        check(store.load(pairCode: "CODE", role: .lulu) == .init(), "A: corrupt outbox reads as empty")
    }
    // history file permissions
    do {
        let dir = tmp.appendingPathComponent("perm-hist")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("history.jsonl")
        FileManager.default.createFile(atPath: file.path, contents: Data(), attributes: [.posixPermissions: 0o644])
        let h = HistoryStore(directory: dir)
        h.append(Message.text("a", from: .lulu, ts: 1))
        check(((try? FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int) ?? 0) == 0o600, "A: existing history.jsonl is chmod 0600")
        let dir2 = tmp.appendingPathComponent("perm-hist2")
        let h2 = HistoryStore(directory: dir2)
        h2.append(Message.text("a", from: .lulu, ts: 1))
        check(((try? FileManager.default.attributesOfItem(atPath: h2.fileURL.path)[.posixPermissions] as? Int) ?? 0) == 0o600, "A: new history.jsonl is 0600")
    }
}

// MARK: prelaunch-A PairChannel: outbox survives a restart, parked 400, no duplicates
nonisolated(unsafe) var relaunched: PairChannel?
do {
    let dir = tmp.appendingPathComponent("outbox-channel")
    let hist = HistoryStore(directory: dir)
    let cfg = AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com")
    let st = ConfigStore(profile: "test-\(UUID().uuidString)")
    StubProtocol.replies = ["PUT /pairs/PAIR/messages/*": .init(status: 503, body: "{}")]   // every send fails
    StubProtocol.requests = []
    let sent: [Message] = await MainActor.run {
        let ch = PairChannel(config: cfg, store: st, client: fb, history: hist)
        let a = ch.send(.text("one", from: .lulu, ts: 100))
        let b = ch.send(.text("two", from: .lulu, ts: 100))
        check(hist.contains(id: a.id) && hist.contains(id: b.id), "A: sent message is in history at send time")
        check(ch.outbox.count == 2, "A: both queued while the server fails")
        ch.stop()   // "quit"
        return [a, b]
    }
    check(FileManager.default.fileExists(atPath: dir.appendingPathComponent("outbox.json").path), "A: outbox persisted on disk")
    // v0.26 relaunch, server fine: what was still waiting is NOT sent by itself (TA would get it late) — it shows as
    // 「没发出去 · 重发」; 重发 sends it again as a new message and the old line leaves the record.
    StubProtocol.replies = ["PUT /pairs/PAIR/messages/*": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    await MainActor.run {
        let ch = PairChannel(config: cfg, store: st, client: fb, history: hist)
        check(ch.outbox.isEmpty && ch.failedIds == sent.map(\.id), "v0.26: pending messages of a previous run come back as failed, not queued: \(ch.failedIds)")
        ch.start()   // stream / presence stubs 404 → offline; harmless
        relaunched = ch
    }
    try? await Task.sleep(nanoseconds: 800_000_000)
    let putsAfterRelaunch = StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path.contains("/messages/") }.count
    check(putsAfterRelaunch == 0, "v0.26: a relaunch never delivers old pending messages by itself: \(putsAfterRelaunch)")
    nonisolated(unsafe) var unsentTicks = 0
    let again: Message? = await MainActor.run {
        relaunched?.onUnsentChanged = { unsentTicks += 1 }
        return relaunched?.resend(sent[0].id)
    }
    try? await Task.sleep(nanoseconds: 500_000_000)
    await MainActor.run {
        check(again != nil && again?.id != sent[0].id && again?.text == "one" && again?.trip == Message.tripLocal, "v0.26: 重发 = a new message (new key)")
        check(relaunched?.failedIds == [sent[1].id] && unsentTicks >= 1, "v0.26: 重发 clears that failed mark only")
        check(relaunched?.resend("-nope") == nil, "v0.26: 重发 of an unknown id does nothing")
        relaunched?.stop()
    }
    let puts = StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path.contains("/messages/") }.map { $0.url.lastPathComponent }
    check(puts == [(again?.id ?? "?") + ".json"], "v0.26: only the resent copy went out: \(puts)")
    check(!hist.contains(id: sent[0].id) && hist.contains(id: again?.id ?? "?") && hist.contains(id: sent[1].id), "v0.26: the old line leaves the record, the new one is in it")
    check(OutboxStore(directory: dir).load(pairCode: "PAIR", role: .lulu).failed == [sent[1].id], "v0.26: the remaining failed id persisted")
    // a different pair code never resends it
    do {
        let dir2 = tmp.appendingPathComponent("outbox-other")
        let h2 = HistoryStore(directory: dir2)
        OutboxStore(directory: dir2).save(.init(pending: [sent[0]]), pairCode: "PAIR", role: .lulu)
        let other = await MainActor.run { PairChannel(config: AppConfig(role: .lulu, pairCode: "OTHERCODE", databaseURL: "https://stub.firebaseio.com"), store: st, client: fb, history: h2).outbox.count }
        check(other == 0, "A: outbox dropped when the pair code changed")
    }
    // 400 on one message: parked, the next still goes out
    let dir3 = tmp.appendingPathComponent("outbox-park")
    let h3 = HistoryStore(directory: dir3)
    StubProtocol.requests = []
    let parked: (ids: [String], failed: [String], left: Int, notified: Int) = await withCheckedContinuation { cont in
        Task { @MainActor in
            let ch = PairChannel(config: cfg, store: st, client: fb, history: h3)
            nonisolated(unsafe) var notified = 0
            ch.onSendFailed = { _, _ in notified += 1 }
            var badMsg = Message.text("bad", from: .lulu, ts: 200)
            badMsg.id = PushKey.generate(at: 200)
            StubProtocol.replies = [
                "PUT /pairs/PAIR/messages/\(badMsg.id).json": .init(status: 400, body: #"{"error":"bad"}"#),
                "PUT /pairs/PAIR/messages/*": .init(status: 200, body: "{}"),
            ]
            let a = ch.send(badMsg)
            let b = ch.send(.text("good", from: .lulu, ts: 201))
            try? await Task.sleep(nanoseconds: 600_000_000)
            ch.stop()
            cont.resume(returning: ([a.id, b.id], ch.failedIds, ch.outbox.count, notified))
        }
    }
    check(parked.failed == [parked.ids[0]] && parked.left == 0 && parked.notified == 1, "A: a 400-rejected message is parked, the rest delivered")
    check(StubProtocol.requests.filter { $0.method == "PUT" }.count == 2 && h3.contains(id: parked.ids[0]), "A: parked message stays in history")
    check(OutboxStore(directory: dir3).load(pairCode: "PAIR", role: .lulu).failed == [parked.ids[0]], "A: parked id persisted")
    // markRead clamps a far-future message
    await MainActor.run {
        let ch = PairChannel(config: cfg, store: st, client: fb, history: nil)
        var far = Message.poke(from: .lumei, ts: nowMs() * 10); far.id = "-FAR"
        ch.markRead(far)
        check(st.lastReadTs <= nowMs() + 86_400_000, "A: markRead never moves the cursor past now + 1 day")
    }
    st.wipe()
}

// MARK: v0.17 web companion on my seat: seat-clash tolerance + shared read cursor (web spec §4.4 / §5.2)
do {
    // SharedReadCursor decode / payload
    check(SharedReadCursor.decode(Data(#"{"ts":123,"device":"web-1","at":456}"#.utf8)) == SharedReadCursor(ts: 123, device: "web-1", at: 456), "v0.17 read cursor: decode object")
    check(SharedReadCursor.decode(Data(#"{"ts":7,"future":{"x":1}}"#.utf8)) == SharedReadCursor(ts: 7), "v0.17 read cursor: unknown fields ignored")
    check(SharedReadCursor.decode(Data("null".utf8)) == nil && SharedReadCursor.decode(Data("garbage".utf8)) == nil, "v0.17 read cursor: null / garbage → nil")
    check(SharedReadCursor.decode(Data(#"{"ts":"9"}"#.utf8)) == nil && SharedReadCursor.decode(Data(#"{"ts":-5}"#.utf8)) == nil && SharedReadCursor.decode(Data(#"{"ts":true}"#.utf8)) == nil, "v0.17 read cursor: non-numeric / negative / bool ts → nil")
    check(SharedReadCursor.decode(Data("42".utf8)) == SharedReadCursor(ts: 42), "v0.17 read cursor: bare number tolerated")
    check(SharedReadCursor.decode(Data("{\"ts\":1,\"device\":\"\(String(repeating: "d", count: 100))\"}".utf8))?.device?.count == 64, "v0.17 read cursor: device clipped to 64")
    let pl = SharedReadCursor(ts: 5, device: "MAC", at: 9).payload
    check(pl["ts"] as? Int64 == 5 && pl["device"] as? String == "MAC" && pl["at"] as? Int64 == 9 && pl.count == 3, "v0.17 read cursor: payload {ts, device, at}")
    check(SharedReadCursor(ts: 5).payload.count == 1, "v0.17 read cursor: payload omits missing device / at")

    // start cursor = max(local, shared), future clamp
    let now: Int64 = 1_800_000_000_000
    check(SharedRead.startCursor(local: 100, shared: 200, now: now) == 200, "v0.17 start cursor: shared ahead wins")
    check(SharedRead.startCursor(local: 300, shared: 200, now: now) == 300, "v0.17 start cursor: local ahead wins")
    check(SharedRead.startCursor(local: 300, shared: nil, now: now) == 300, "v0.17 start cursor: nothing shared = local")
    check(SharedRead.startCursor(local: 300, shared: now + 2 * 86_400_000, now: now) == 300, "v0.17 start cursor: far-future shared value ignored")
    check(SharedRead.startCursor(local: now + 2 * 86_400_000, shared: 200, now: now) == now, "v0.17 start cursor: far-future local reset to now (0.16 clamp)")
    check(SharedRead.startCursor(local: 1, shared: now + 3_600_000, now: now) == now + 3_600_000, "v0.17 start cursor: shared within a day is used")

    // never backwards
    check(SharedRead.shouldPut(mine: 10, remote: nil) && SharedRead.shouldPut(mine: 10, remote: 9), "v0.17 shouldPut: ahead → put")
    check(!SharedRead.shouldPut(mine: 10, remote: 10) && !SharedRead.shouldPut(mine: 10, remote: 11) && !SharedRead.shouldPut(mine: 0, remote: nil), "v0.17 shouldPut: equal / behind / zero → no put")

    // throttle: ≤ once per interval
    var th = SharedReadThrottle(interval: 10)
    check(th.delay(local: 0, now: 0) == nil, "v0.17 throttle: nothing read → nothing to write")
    check(th.delay(local: 5, now: 100) == 0, "v0.17 throttle: first write at once")
    th.noteWrite(at: 100); th.noteRemote(5)
    check(th.delay(local: 5, now: 101) == nil && !th.needsWrite(local: 5), "v0.17 throttle: written value → nothing to do")
    check(th.delay(local: 6, now: 104) == 6, "v0.17 throttle: next write waits for the 10 s gap")
    check(th.delay(local: 6, now: 111) == 0, "v0.17 throttle: after the gap → at once")
    th.noteRemote(3)
    check(th.remote == 5, "v0.17 throttle: known remote never lowered")

    // seat clash: web devices on my seat never count
    let webSeat = PresenceInfo(lastSeen: now, device: "web-1234")
    check(!SeatClash.detect(mySeatPresence: webSeat, myDevice: "MAC", nowMs: now), "v0.17 seat clash: an online web-* device is not a clash")
    check(SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now, device: "OTHER-MAC"), myDevice: "MAC", nowMs: now), "v0.17 seat clash: another Mac still is")
    check(SeatClash.detect(mySeatPresence: PresenceInfo(lastSeen: now, device: "webby"), myDevice: "MAC", nowMs: now), "v0.17 seat clash: only the exact web- prefix is exempt")
    var mon = SeatClashMonitor(interval: 0)
    for i in 0..<5 { _ = mon.record(read: SeatClash.detect(mySeatPresence: webSeat, myDevice: "MAC", nowMs: now), now: TimeInterval(i)) }
    check(!mon.clash, "v0.17 seat clash: repeated web reads never raise the notice")

    // presence `client` (additive)
    let webJSON = "{\"lastSeen\":\(now),\"character\":\"lulu\",\"mode\":\"couple\",\"device\":\"web-9\",\"client\":\"web\",\"outfit\":\"classic\",\"pose\":\"idle\"}"
    let wp = PresenceInfo.decode(Data(webJSON.utf8))
    check(wp?.client == "web" && wp?.isWeb == true && wp?.device == "web-9" && wp?.character == .lulu && wp?.outfit == "classic" && wp?.pose == .idle, "v0.17 presence: client decoded, other fields unchanged")
    check(PresenceInfo.decode(Data("{\"lastSeen\":1,\"device\":\"MAC\"}".utf8))?.client == nil && PresenceInfo.decode(Data("{\"lastSeen\":1,\"device\":\"MAC\"}".utf8))?.isWeb == false, "v0.17 presence: a Mac has no client, not web")
    check(PresenceInfo.decode(Data("{\"lastSeen\":1,\"device\":\"web-x\"}".utf8))?.isWeb == true, "v0.17 presence: web- device alone counts as web")
    check(PresenceInfo.payload(lastSeen: 1, dnd: nil, device: "MAC")["client"] == nil, "v0.17 presence: the Mac never writes client")
}
do {
    // PairChannel over the stub: adopt the shared cursor before the stream, write back throttled, never backwards
    let cfg = AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com")
    let st = ConfigStore(profile: "test-\(UUID().uuidString)")
    let base = nowMs() - 600_000
    st.lastReadTs = base - 100
    func readPuts() -> [[String: Any]] {
        StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path == "/pairs/PAIR/read/lulu.json" }
            .compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
    }
    StubProtocol.replies = [
        "GET /pairs/PAIR/read/lulu.json": .init(status: 200, body: "{\"ts\":\(base),\"device\":\"web-1\",\"at\":\(base)}"),
        "PUT /pairs/PAIR/read/lulu.json": .init(status: 200, body: "{}"),
        "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream", keepOpen: true),   // no reconnects (each re-reads the shared cursor)
    ]
    StubProtocol.requests = []
    nonisolated(unsafe) var rch: PairChannel?
    await MainActor.run {
        let ch = PairChannel(config: cfg, store: st, client: fb)
        ch.readWriteInterval = 0.5
        ch.setIdentity(character: .lulu, mode: .couple, device: "MAC-1")
        ch.start()
        rch = ch
    }
    try? await Task.sleep(nanoseconds: 300_000_000)
    let firstRead = StubProtocol.requests.firstIndex { $0.url.path == "/pairs/PAIR/read/lulu.json" }
    let firstStream = StubProtocol.requests.firstIndex { $0.accept == "text/event-stream" }
    check(firstRead != nil && firstStream != nil && firstRead! < firstStream!, "v0.17 channel: shared cursor read before the stream opens")
    check(StubProtocol.requests.first { $0.accept == "text/event-stream" }?.url.query == "orderBy=%22ts%22&startAt=\(base + 1)", "v0.17 channel: stream starts after max(local, shared)")
    check(st.lastReadTs == base && readPuts().isEmpty, "v0.17 channel: shared cursor adopted locally, nothing written back (not ahead)")
    var m1 = Message.text("a", from: .lumei, ts: base + 50); m1.id = "-R1"
    var m2 = Message.text("b", from: .lumei, ts: base + 60); m2.id = "-R2"
    await MainActor.run { rch?.markRead(m1) }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(readPuts().count == 1 && (readPuts().last?["ts"] as? NSNumber)?.int64Value == base + 50 && readPuts().last?["device"] as? String == "MAC-1" && readPuts().last?["at"] != nil, "v0.17 channel: markRead writes {ts, device, at} back")
    await MainActor.run { rch?.markRead(m2) }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(readPuts().count == 1, "v0.17 channel: a second advance within the gap waits (throttled)")
    try? await Task.sleep(nanoseconds: 600_000_000)
    check(readPuts().count == 2 && (readPuts().last?["ts"] as? NSNumber)?.int64Value == base + 60, "v0.17 channel: trailing write after the gap carries the newest cursor")
    // read-modify-write: the server already holds more → no PUT (never backwards)
    StubProtocol.replies["GET /pairs/PAIR/read/lulu.json"] = .init(status: 200, body: "{\"ts\":\(base + 10_000)}")
    var m3 = Message.text("c", from: .lumei, ts: base + 70); m3.id = "-R3"
    await MainActor.run { rch?.markRead(m3) }
    try? await Task.sleep(nanoseconds: 700_000_000)
    check(readPuts().count == 2, "v0.17 channel: never moves the shared cursor backwards")
    // sign-off flushes a pending advance (throttle gap long)
    StubProtocol.replies["GET /pairs/PAIR/read/lulu.json"] = .init(status: 200, body: "{\"ts\":\(base)}")
    await MainActor.run { rch?.readWriteInterval = 60; rch?.stop(); rch?.start() }   // new throttle with a 60 s gap
    try? await Task.sleep(nanoseconds: 300_000_000)
    let putsBeforeFlush = readPuts().count   // the restart shares the cursor it is ahead with (one write)
    var m4 = Message.text("d", from: .lumei, ts: base + 80); m4.id = "-R4"
    await MainActor.run { rch?.markRead(m4) }
    try? await Task.sleep(nanoseconds: 150_000_000)
    check(readPuts().count == putsBeforeFlush, "v0.17 channel: within the 60 s gap nothing is written yet")
    await MainActor.run { rch?.signOffBlocking() }
    check(readPuts().count == putsBeforeFlush + 1 && (readPuts().last?["ts"] as? NSNumber)?.int64Value == base + 80, "v0.17 channel: sign-off flushes the read cursor")
    let offBody = StubProtocol.requests.last { $0.method == "PUT" && $0.url.path == "/pairs/PAIR/presence/lulu.json" }?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check((offBody?["lastSeen"] as? NSNumber)?.int64Value == 0, "v0.17 channel: sign-off still writes lastSeen 0")
    // wake after a sleep sign-off: heartbeats resume
    func beats() -> Int {
        StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path == "/pairs/PAIR/presence/lulu.json" }
            .compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
            .filter { (($0["lastSeen"] as? NSNumber)?.int64Value ?? 0) > 0 }.count
    }
    await MainActor.run { rch?.heartbeatInterval = 0.1; rch?.presencePollInterval = 0.1 }
    try? await Task.sleep(nanoseconds: 400_000_000)
    let asleep = beats()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(beats() == asleep, "v0.17 channel: no heartbeat after the sleep sign-off")
    await MainActor.run { rch?.resumeAfterSignOff() }
    try? await Task.sleep(nanoseconds: 800_000_000)   // the schedule's floor is 0.5 s
    check(beats() >= asleep + 2, "v0.17 channel: resumeAfterSignOff (wake) heartbeats again (\(beats() - asleep) beats)")
    await MainActor.run { rch?.stop() }
    st.wipe()
}
do {
    // a web device heartbeating on my seat: no clash, my Mac keeps heartbeating
    let now = nowMs()
    StubProtocol.replies = [
        "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
        "GET /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{\"lastSeen\":\(now + 60_000),\"device\":\"web-abc\",\"client\":\"web\"}"),
        "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
    ]
    StubProtocol.requests = []
    nonisolated(unsafe) var clashes: [Bool] = []
    nonisolated(unsafe) var wch: PairChannel?
    await MainActor.run {
        let ch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                             store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
        ch.heartbeatInterval = 0.1; ch.presencePollInterval = 0.1; ch.seatCheckInterval = 0.2
        ch.setIdentity(character: .lulu, mode: .couple, device: "MAC-1")
        ch.onSeatClash = { clashes.append($0) }
        ch.start()
        wch = ch
    }
    try? await Task.sleep(nanoseconds: 1_200_000_000)
    let seatReads = StubProtocol.requests.filter { $0.method == "GET" && $0.url.path == "/pairs/PAIR/presence/lulu.json" }.count
    let myBeats = StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path == "/pairs/PAIR/presence/lulu.json" }.count
    await MainActor.run {
        check(seatReads >= 3 && clashes.isEmpty && wch?.seatClash == false && wch?.mySeatPresence?.isWeb == true, "v0.17 channel: web-* on my seat (\(seatReads) reads) → no 配对冲突")
        check(myBeats >= 3, "v0.17 channel: my Mac keeps heartbeating while the web device is live (\(myBeats) beats)")
        wch?.stop()
    }
}
StubProtocol.replies = [:]

// MARK: v0.18 eye drops (EyeDrops, docs/superpowers/specs/2026-10-12-eyedrops-and-web-v2.md §2.4)
do {
    let la = TimeZone(identifier: "America/Los_Angeles")!, sh = TimeZone(identifier: "Asia/Shanghai")!
    func t(_ d: String, _ hm: String, _ tz: TimeZone = la) -> Int64 { EyeDrops.slotInstant(day: d, time: hm, tz: tz)! }
    check((1...8).allSatisfy { EyeDrops.suggestedTimes($0).count == $0 && EyeDrops.validateTimes(EyeDrops.suggestedTimes($0)).ok }, "eyedrops: suggested times 1–8 are valid")
    check(EyeDrops.suggestedTimes(0) == ["09:00"] && EyeDrops.suggestedTimes(99).count == 8, "eyedrops: suggested count clamped")
    check(EyeDrops.validateTimes(["08:00", "08:29"]).error == EyeDrops.Errors.gap && EyeDrops.validateTimes(["08:00", "08:30"]).ok, "eyedrops: 30-minute gap")
    check(EyeDrops.validateTimes(["8:00"]).error == EyeDrops.Errors.format && EyeDrops.validateTimes([]).error == EyeDrops.Errors.empty, "eyedrops: format / empty")
    check(EyeDrops.validateTimes(["21:00", "09:00"]).times == ["09:00", "21:00"], "eyedrops: validate sorts")
    check(EyeDrops.slotKey("08:05") == "0805" && EyeDrops.slotTime("0805") == "08:05" && EyeDrops.slotKey("24:00") == nil && EyeDrops.slotTime("2400") == nil, "eyedrops: HHmm keys")
    check(EyeDrops.parseSlotId("2026-10-12/1400")?.time == "14:00" && EyeDrops.parseSlotId("2026-02-30/1400") == nil, "eyedrops: slot ids")

    // Wall clock / DST: a skipped time fires at the jump, a repeated one at its first occurrence.
    check(t("2026-03-08", "02:30") == t("2026-03-08", "03:00") && t("2026-03-08", "03:00") - t("2026-03-08", "01:59") == 60_000, "eyedrops: DST spring 02:30 → 03:00")
    check(t("2026-11-01", "01:30") == 1_793_521_800_000 && t("2026-11-01", "02:00") - t("2026-11-01", "01:30") == 90 * 60_000, "eyedrops: DST fall 01:30 = first one")
    check(EyeDrops.dayKey(t("2026-10-12", "00:00") - 1, tz: la) == "2026-10-11" && EyeDrops.dayKey(t("2026-10-12", "23:59"), tz: la) == "2026-10-12", "eyedrops: local day key")
    check(t("2026-10-12", "08:00", sh) == t("2026-10-11", "17:00"), "eyedrops: other time zone = its own local time")
    check(LocalClock.addDays("2026-12-31", 1) == "2027-01-01" && LocalClock.addDays("2028-03-01", -1) == "2028-02-29" && LocalClock.daysBetween("2026-02-17", "2026-03-04") == 15, "eyedrops: day arithmetic")

    // JSON round trips + tolerance.
    let s = EyeDropsSettings(enabled: true, times: ["08:00", "12:00", "16:00", "21:00"], notify: true, at: t("2026-10-01", "09:00"), device: "mac-1")
    check(EyeDropsSettings(json: s.json) == s, "eyedrops: settings round trip")
    let rt = try JSONSerialization.jsonObject(with: JSONSerialization.data(withJSONObject: ["settings": s.json, "days": EyeDrops.daysJSON(["2026-10-12": ["0800": EyeDropsMark(done: 5, device: "web-a")]])]))
    check(EyeDrops.decode(json: rt).settings == s && EyeDrops.decode(json: rt).days["2026-10-12"]?["0800"] == EyeDropsMark(done: 5, device: "web-a"), "eyedrops: node round trip through JSON")
    check(EyeDropsSettings(json: ["enabled": 1, "times": "08:00"])?.enabled == false && EyeDropsSettings(json: ["times": ["08:00", 7, "08:00"]])?.times == ["08:00"], "eyedrops: tolerant settings")
    check(EyeDrops.mergeSettings(local: s, remote: EyeDropsSettings(at: s.at + 1))?.times == [] && EyeDrops.mergeSettings(local: s, remote: EyeDropsSettings(at: s.at))?.times == s.times, "eyedrops: newer at wins, tie keeps local")
    let n0 = t("2026-10-12", "08:05")
    check(EyeDropsNag(json: EyeDropsNag(slot: "2026-10-12/0800", shown: 2, next: n0 + 99 * 3_600_000).json, nowMs: n0)?.next == n0 + EyeDrops.nagEveryMs, "eyedrops: nag next clamped on read")

    // A whole day minute by minute, never answering: each slot is shown exactly 3 times, at +0 / +15 / +30.
    var nag: EyeDropsNag?
    var shows: [String: [Int64]] = [:]
    var wakesAhead = true
    var minute = t("2026-10-12", "00:00")
    while minute < t("2026-10-13", "00:00") {
        let p = EyeDrops.plan(settings: s, today: [:], nag: nag, now: minute, active: true, tz: la)
        if p.action == .show, let slot = p.slot {
            shows[slot, default: []].append(minute)
            nag = EyeDrops.afterShow(nag, slot: slot, now: minute)
        }
        wakesAhead = wakesAhead && p.nextWakeMs > minute
        minute += 60_000
    }
    check(wakesAhead, "eyedrops: next wake always in the future")
    check(shows.count == 4 && shows.allSatisfy { k, v in v == [0, 15, 30].map { t("2026-10-12", EyeDrops.parseSlotId(k)!.time) + Int64($0) * 60_000 } }, "eyedrops: 3 shows per slot at 0/15/30 (\(shows.mapValues(\.count)))")
    let pr = EyeDrops.progress(settings: s, today: [:], now: t("2026-10-12", "23:59"), tz: la, nag: nag)
    check(pr.done == 0 && pr.total == 4 && pr.slots.last?.state == .unconfirmed && pr.slots.first?.state == .missed, "eyedrops: unanswered day → last unconfirmed, earlier missed")

    // Checked in on another device: no more shows; the check-in shows on the card.
    let days: EyeDropsDays = ["2026-10-12": ["1200": EyeDropsMark(done: t("2026-10-12", "12:03"), device: "web-x")]]
    let n12 = t("2026-10-12", "12:15")
    check(EyeDrops.plan(settings: s, today: days, nag: EyeDropsNag(slot: "2026-10-12/1200", shown: 1, next: n12), now: n12, active: true, tz: la).action == .none, "eyedrops: done elsewhere → no second show")
    let p2 = EyeDrops.progress(settings: s, today: days, now: n12, tz: la)
    check(p2.done == 1 && p2.slots[1] == .init(time: "12:00", state: .done, device: "web-x") && p2.badge == "👁️ 1/4", "eyedrops: progress shows the device")
    // Away: no show, poll each minute; never shown until the 2 h window closes → missed.
    let away = EyeDrops.plan(settings: s, today: [:], nag: nil, now: t("2026-10-12", "16:10"), active: false, tz: la)
    check(away.action == .wait && away.nextWakeMs == t("2026-10-12", "16:11"), "eyedrops: away → wait 60 s")
    check(EyeDrops.plan(settings: s, today: [:], nag: nil, now: t("2026-10-12", "18:00"), active: true, tz: la).action == .none, "eyedrops: 2 h later → missed, no show")
    check(EyeDrops.bubbleCopy(slot: "2026-10-12/1400", index: 3, total: 4).line == "该滴眼药水啦（14:00 · 今天第 3 次）", "eyedrops: bubble copy")
    // Shown late (catch-up after being away, or a later nag): says how late, so it doesn't read as a wrong-time reminder.
    check(EyeDrops.bubbleCopy(slot: "2026-11-03/1100", index: 1, total: 4, lateMs: 77 * 60_000).line == "11 点那次还没滴哦（晚了 1 小时 17 分）"
          && EyeDrops.bubbleCopy(slot: "2026-11-03/1130", index: 2, total: 4, lateMs: 25 * 60_000).line == "11:30 那次还没滴哦（晚了 25 分钟）"
          && EyeDrops.bubbleCopy(slot: "2026-11-03/1100", index: 1, total: 4, lateMs: 10 * 60_000 - 1).line == "该滴眼药水啦（11:00 · 今天第 1 次）",
          "eyedrops: late bubble copy")
    // DST regression: 11:00 local across 2026-03-08 (spring forward) and 2026-11-01 (fall back) → the right UTC instant.
    let ny = TimeZone(identifier: "America/New_York")!
    let dstCases: [(TimeZone, [String: Int])] = [
        (la, ["2026-03-07": 19, "2026-03-08": 18, "2026-03-09": 18, "2026-10-31": 18, "2026-11-01": 19, "2026-11-02": 19, "2026-11-03": 19]),
        (ny, ["2026-03-07": 16, "2026-03-08": 15, "2026-03-09": 15, "2026-10-31": 15, "2026-11-01": 16, "2026-11-02": 16, "2026-11-03": 16]),
    ]
    var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(identifier: "UTC")!
    for (tz, days) in dstCases {
        for (day, hour) in days.sorted(by: { $0.key < $1.key }) {
            let p = day.split(separator: "-").map { Int($0)! }
            let want = Int64(utc.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: hour))!.timeIntervalSince1970 * 1000)
            check(t(day, "11:00", tz) == want, "eyedrops: DST \(tz.identifier) \(day) 11:00 → \(hour):00Z")
        }
    }
}

// MARK: v0.19 device activity record (devices/<seat>/<deviceId> = {kind, activeAt, at}, for the push function)
do {
    // Pure rules.
    check(DeviceActivity.activeAt(nowMs: 100_000, idleSeconds: 30) == 70_000, "activity: activeAt = now − idle")
    check(DeviceActivity.activeAt(nowMs: 100_000, idleSeconds: -5) == 100_000 && DeviceActivity.activeAt(nowMs: 100_000, idleSeconds: .nan) == 100_000, "activity: bad idle → now")
    check(DeviceActivity.activeAt(nowMs: 100_000, idleSeconds: 30, previous: 70_400) == 70_400, "activity: never moves back (jitter)")
    let last = DeviceActivityRecord(activeAt: 1_000_000, at: 1_000_000)
    check(DeviceActivity.shouldWrite(activeAt: 0, nowMs: 0, last: nil), "activity: first heartbeat writes")
    check(!DeviceActivity.shouldWrite(activeAt: 1_059_999, nowMs: 1_060_000, last: last), "activity: < 60 s of new input → no write")
    check(DeviceActivity.shouldWrite(activeAt: 1_060_000, nowMs: 1_060_000, last: last), "activity: ≥ 60 s of new input → write")
    check(!DeviceActivity.shouldWrite(activeAt: 1_000_000, nowMs: 1_299_999, last: last), "activity: idle, < 5 min → no write")
    check(DeviceActivity.shouldWrite(activeAt: 1_000_000, nowMs: 1_300_000, last: last), "activity: idle, 5 min → refresh at")
    check(DeviceActivity.shouldWrite(activeAt: 1_000_000, nowMs: 999_000, last: last), "activity: clock went back → write")
    let payload = DeviceActivityRecord(activeAt: 5, at: 9).payload
    check(payload["kind"] as? String == "mac" && payload["activeAt"] as? Int64 == 5 && payload["at"] as? Int64 == 9 && payload.count == 3, "activity: payload shape")

    var th = DeviceActivityThrottle()
    check(th.signOff(nowMs: 1, idleSeconds: nil) == nil, "activity: no sign-off record before anything is known")
    check(th.due(nowMs: 1_000_000, idleSeconds: 10) == DeviceActivityRecord(activeAt: 990_000, at: 1_000_000), "activity: throttle first record")
    check(th.due(nowMs: 1_020_000, idleSeconds: 5) == DeviceActivityRecord(activeAt: 1_015_000, at: 1_020_000), "activity: unwritten (failed) record is retried")
    th.written(DeviceActivityRecord(activeAt: 1_015_000, at: 1_020_000))
    check(th.due(nowMs: 1_040_000, idleSeconds: 0) == nil, "activity: 25 s of new input → skip")
    let r65 = th.due(nowMs: 1_080_000, idleSeconds: 0)
    check(r65 != nil, "activity: 65 s of new input → write")
    if let r65 { th.written(r65) }
    check(th.due(nowMs: 1_100_000, idleSeconds: 999) == nil, "activity: idle reading older than known keeps activeAt")
    check(th.signOff(nowMs: 1_200_000, idleSeconds: 120) == DeviceActivityRecord(activeAt: 1_080_000, at: 1_200_000), "activity: sign-off keeps the real last input, at = now")

    // PairChannel over the stub: written with the heartbeat, throttled, final record on sign-off, none without a reader / in solo.
    StubProtocol.replies = [
        "PUT /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "{}"),
        "PUT /pairs/PAIR/devices/lulu/DEV-1.json": .init(status: 200, body: "{}"),
        "GET /pairs/PAIR/presence/lumei.json": .init(status: 200, body: "null"),
        "GET /pairs/PAIR/presence/lulu.json": .init(status: 200, body: "null"),
        "GET /pairs/PAIR/read/lulu.json": .init(status: 200, body: "null"),
        "GET /pairs/PAIR/messages.json": .init(status: 200, body: "event: keep-alive\ndata: null\n\n", contentType: "text/event-stream"),
    ]
    StubProtocol.requests = []
    func deviceBodies() -> [[String: Any]] {
        StubProtocol.requests.filter { $0.method == "PUT" && $0.url.path == "/pairs/PAIR/devices/lulu/DEV-1.json" }
            .compactMap { $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
    }
    nonisolated(unsafe) var idle: TimeInterval = 40
    let dch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                          store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    await MainActor.run {
        dch.heartbeatInterval = 0.2
        dch.presencePollInterval = 0.2
        dch.setIdentity(character: .lulu, mode: .couple, device: "DEV-1")
        dch.idleSeconds = { idle }
        dch.start()
    }
    try? await Task.sleep(nanoseconds: 700_000_000)
    let first = deviceBodies()
    let a0 = (first.first?["activeAt"] as? NSNumber)?.int64Value ?? 0, at0 = (first.first?["at"] as? NSNumber)?.int64Value ?? 0
    check(first.count == 1 && first[0]["kind"] as? String == "mac" && abs(at0 - a0 - 40_000) < 2_000 && abs(at0 - nowMs()) < 5_000,
          "activity channel: first heartbeat writes {kind, activeAt = now − idle, at} (\(first))")
    idle = 0   // the user is back: activeAt moves by ~40 s (< 60 s) → still nothing
    try? await Task.sleep(nanoseconds: 500_000_000)
    check(deviceBodies().count == 1, "activity channel: < 60 s move → no extra write over several heartbeats")
    await MainActor.run { dch.signOffBlocking() }
    let all = deviceBodies()
    let lastBody = all.last ?? [:]
    let aL = (lastBody["activeAt"] as? NSNumber)?.int64Value ?? 0, atL = (lastBody["at"] as? NSNumber)?.int64Value ?? 0
    check(all.count == 2 && abs(atL - nowMs()) < 5_000 && aL >= a0 && aL <= atL, "activity channel: sign-off writes a final record (\(all.count))")
    await MainActor.run { dch.stop() }

    StubProtocol.requests = []
    let nch = PairChannel(config: AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com"),
                          store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    await MainActor.run {
        nch.heartbeatInterval = 0.2
        nch.setIdentity(character: .lulu, mode: .couple, device: "DEV-1")   // no idle reader
        nch.start()
    }
    try? await Task.sleep(nanoseconds: 400_000_000)
    await MainActor.run { nch.signOffBlocking(); nch.stop() }
    check(deviceBodies().isEmpty && StubProtocol.requests.contains { $0.url.path == "/pairs/PAIR/presence/lulu.json" }, "activity channel: no idle reader → no device record")

    StubProtocol.requests = []
    var soloCfg = AppConfig(role: .lulu, pairCode: "PAIR", databaseURL: "https://stub.firebaseio.com")
    soloCfg.mode = .solo
    let sch = PairChannel(config: soloCfg, store: ConfigStore(profile: "test-\(UUID().uuidString)"), client: fb)
    await MainActor.run {
        sch.heartbeatInterval = 0.2
        sch.setIdentity(character: .lulu, mode: .solo, device: "DEV-1")
        sch.idleSeconds = { 0 }
        sch.start()
    }
    try? await Task.sleep(nanoseconds: 400_000_000)
    await MainActor.run { sch.signOffBlocking(); sch.stop() }
    check(deviceBodies().isEmpty, "activity channel: solo never writes a device record")
    StubProtocol.replies = [:]
}

// 搜表情: the real catalog, keyword / override decoding, the web manifest reads every label the same way.
do {
    let built = StickerCatalog(root: URL(fileURLWithPath: "Resources/Stickers"))
    let t0 = Date()
    let entries = built.stickers.map(StickerSearch.entry(for:))
    let ms = Date().timeIntervalSince(t0) * 1000
    check(ms < 200, "搜表情: pinyin for the whole catalog is cheap (\(Int(ms)) ms)")
    check(entries.count == 78 && entries.allSatisfy { !$0.pinyin.isEmpty && $0.initials.count == $0.pinyin.split(separator: " ").count },
          "搜表情: every sticker has pinyin + initials")
    let manifest = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "web/assets/manifest.json")))) as? [String: Any]
    let web = Dictionary(((manifest?["stickers"] as? [[String: Any]]) ?? []).map { ($0["id"] as? String ?? "", $0) }, uniquingKeysWith: { a, _ in a })
    let mismatched = entries.filter { e in
        web[e.id]?["pinyin"] as? String != e.pinyin || web[e.id]?["initials"] as? String != e.initials
            || (web[e.id]?["keywords"] as? [String] ?? []) != e.keywords
    }.map(\.id)
    check(mismatched.isEmpty, "搜表情: web manifest pinyin / initials / keywords = the Mac's (rerun tools/build_web_assets.py): \(mismatched)")
    let all = StickerPanel.ranked(counts: [:], recent: [:], visible: built.stickers.map(\.id))
    let byID = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let pool = all.compactMap { byID[$0] }
    check(StickerSearch.filter(query: "bb", stickers: pool).first == "hug", "搜表情: bb → 抱抱 first")
    check(StickerSearch.filter(query: "baobao", stickers: pool) == ["hug"], "搜表情: baobao → 抱抱")
    check(StickerSearch.filter(query: "xn", stickers: pool).first == "missyou", "搜表情: xn → 想你了")
    check(StickerSearch.filter(query: "  想你！", stickers: pool).first == "missyou", "搜表情: punctuation / spaces ignored")
    check(StickerSearch.filter(query: "", stickers: pool) == all && StickerSearch.filter(query: "？！", stickers: pool) == all, "搜表情: empty query = no filtering")
    check(StickerSearch.filter(query: "睡觉", stickers: pool).contains("night"), "搜表情: keywords from stickers.json")
    check(StickerSearch.filter(query: "zzzq", stickers: pool).isEmpty, "搜表情: no match → empty")
    // v0.25 「放个屁」: found by name, by fp / fangpi (keywords: the label reads "fang ge pi" → initials fgp) and by pi.
    check(byID["fart"]?.pinyin == "fang ge pi" && byID["fart"]?.initials == "fgp", "放个屁: pinyin fang ge pi")
    check(["放个屁", "放屁", "屁", "fp", "fangpi", "pi", "fgp", "fanggepi", "噗"].allSatisfy { StickerSearch.filter(query: $0, stickers: pool).contains("fart") },
          "放个屁: 搜表情 finds it by 放屁 / fp / fangpi / pi")
    check(StickerSearch.filter(query: "放个屁", stickers: pool).first == "fart" && StickerSearch.filter(query: "fangpi", stickers: pool) == ["fart"], "放个屁: exact name first; fangpi finds only it")
    let fartSticker = built.stickers.first { $0.id == "fart" }
    check(fartSticker?.label == "放个屁" && fartSticker?.group == StickerGroup.happy.rawValue && fartSticker?.intimate == false
          && !StickerPanel.defaultFavorites.contains("fart") && built.stickers.last?.id == "fart",
          "放个屁: in 更多表情 (开心 · 得意), friend mode too, not in the default 常用 / quick bar")
    let fartMsg = Message.sticker("fart", from: .lulu, ts: 1, label: fartSticker?.label)
    check(fartMsg.kind == .sticker && fartMsg.stickerId == "fart" && fartMsg.text == "[表情] 放个屁" && fartMsg.stickerFallbackLabel == "放个屁",
          "放个屁: an ordinary sticker message; a client without it shows ［表情：放个屁］")
    let friend = ContentPolicy(myMode: .friend, partnerMode: .friend, me: .lulu, partner: .lumei)
    let soloP = ContentPolicy(myMode: .solo, partnerMode: nil, me: .lulu, partner: nil)
    let soloPool = pool.filter { e in built.stickers.first { $0.id == e.id }.map { soloP.allowsSticker(intimate: $0.intimate) } ?? false }
    let intimate = Set(built.stickers.filter(\.intimate).map(\.id))
    check(["bb", "qq", "亲", "抱", "么么", "爱意", "tt"].allSatisfy { q in StickerSearch.filter(query: q, stickers: soloPool).allSatisfy { !intimate.contains($0) } },
          "搜表情: solo never shows intimate stickers")
    // v0.26 friend mode: intimate stickers are found (still pickable), after equally good friend matches
    let byEntry = Dictionary(pool.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let friendSearchPool = StickerPanel.ranked(counts: [:], recent: [:], visible: friend.orderedStickers(built.stickers).map(\.id),
                                               demoted: friend.demotedStickers(built.stickers)).compactMap { byEntry[$0] }
    check(StickerSearch.filter(query: "抱抱", stickers: friendSearchPool).first == "hug" && StickerSearch.filter(query: "亲亲", stickers: friendSearchPool).first == "kiss",
          "搜表情 (friend): 抱抱 / 亲亲 found, exact name first")
    let bbHits = StickerSearch.filter(query: "bb", stickers: friendSearchPool)
    check(bbHits.contains("hug") && bbHits.firstIndex(of: "hug")! > bbHits.firstIndex(where: { !intimate.contains($0) })!,
          "搜表情 (friend): bb → friend matches before 抱抱 (\(bbHits))")
    let decoded = try? JSONDecoder().decode([Sticker].self, from: Data(#"[{"id":"a","label":"长大","file":"a.gif","pinyin":"zhang da","keywords":["成长"]}]"#.utf8))
    check(decoded?.first.map { StickerSearch.entry(for: $0) } == StickerSearch.Entry(id: "a", label: "长大", pinyin: "zhang da", initials: "zd", keywords: ["成长"]),
          "搜表情: stickers.json pinyin override + keywords decode")
    check(StickerSearch.pinyin(of: "OK啦") == "ok la", "搜表情: latin letters pass through")
}

do {   // v0.21.3 PlayGate: a one-shot waiting for its decode is not lost to a rest change
    var g = PlayGate()
    check(!g.isPending, "play gate: starts idle")
    let a = g.wait()
    check(g.isPending, "play gate: a requested one-shot is pending (the pet is busy)")
    check(g.claim(a) && !g.isPending, "play gate: decode finished under the same token → starts, no longer pending")
    check(!g.claim(a), "play gate: a request starts once")
    let b = g.wait()
    g.supersede()   // run / couple clip / outfit change / explicit rest
    check(!g.isPending && !g.claim(b), "play gate: superseded while decoding → discarded, not pending")
    let c = g.wait(), d = g.wait()   // a newer one-shot replaces an older one that is still decoding
    check(!g.claim(c) && g.claim(d), "play gate: only the newest one-shot starts")
    let e = g.wait()
    check(g.claim(e) && g.token == e, "play gate: claiming does not take a new token (a rest change after the start is not blocked)")
}

// MARK: PR #3 inline reply: optional replyTo / replyPreview on a text message
do {
    let r = Message.reply("好呀", to: "-OaBcDeFgHiJkLmNoP01", preview: "想你啦", from: .lulu, ts: 1_790_999_940_000)
    check(r.kind == .text && r.text == "好呀" && r.replyTo == "-OaBcDeFgHiJkLmNoP01" && r.replyPreview == "想你啦", "reply: a text message with both fields")
    let wire = try JSONSerialization.jsonObject(with: r.firebasePayload()) as! [String: Any]
    check(wire["kind"] as? String == "text" && wire["replyTo"] as? String == "-OaBcDeFgHiJkLmNoP01" && wire["replyPreview"] as? String == "想你啦",
          "reply: both fields on the wire, kind stays text")
    let back = Message.decode(firebaseKey: "-k1", value: wire, now: 1_790_999_940_000)!
    check(back.replyTo == r.replyTo && back.replyPreview == r.replyPreview && back.text == "好呀" && back.extra.isEmpty, "reply: round trip (typed, not in extra)")
    let line = try JSONEncoder().encode(back)
    check((try? JSONDecoder().decode(Message.self, from: line))?.replyTo == r.replyTo, "reply: history line round trip")

    let plain = Message.decode(firebaseKey: "-k2", value: ["from": "lumei", "kind": "text", "text": "hi", "ts": 1] as [String: Any])!
    check(plain.replyTo == nil && plain.replyPreview == nil, "reply: absent fields read nil")
    let plainWire = try JSONSerialization.jsonObject(with: plain.firebasePayload()) as! [String: Any]
    check(plainWire["replyTo"] == nil && plainWire["replyPreview"] == nil, "reply: absent fields are not written")

    let long = String(repeating: "x", count: 65)
    let over = Message.decode(firebaseKey: "-k3", value: ["from": "lumei", "kind": "text", "text": "hi", "ts": 1,
                                                          "replyTo": long, "replyPreview": long] as [String: Any])!
    check(over.replyTo == nil && over.replyPreview == nil && over.text == "hi", "reply: over-long values dropped on receive, message kept")
    let at64 = Message.decode(firebaseKey: "-k4", value: ["from": "lumei", "kind": "text", "text": "hi", "ts": 1,
                                                          "replyTo": String(long.dropLast()), "replyPreview": 7] as [String: Any])!
    check(at64.replyTo?.utf16.count == 64 && at64.replyPreview == nil, "reply: 64 kept, non-string preview reads nil")
    check(Message.reply("a", to: long, preview: long, from: .lulu).replyTo == nil, "reply: an over-long id is dropped on send (never cut)")
    check(Message.reply("a", to: "k", preview: long, from: .lulu).replyPreview?.utf16.count == 64, "reply: preview cut to 64 on send")

    // A client from before PR #3 (0.21.3 and older; the web core today) does not know the two keys: they land in
    // its `extra` and are written back verbatim. Emulate its decode: everything outside its known keys is extra.
    let oldKnown: Set<String> = ["id", "from", "kind", "text", "stickerId", "ts", "v", "outfit", "trip", "localId", "remind", "ackOf", "answer", "late", "character"]
    let raw = try JSONDecoder().decode([String: JSONValue].self, from: r.firebasePayload())
    let oldExtra = raw.filter { !oldKnown.contains($0.key) }
    check(Set(oldExtra.keys) == ["replyTo", "replyPreview"], "reply: an old client keeps exactly the two new keys in extra")
    // Its re-encode = its typed fields + `extra` verbatim (the generic rule tested in "unknown fields preserved").
    let oldTyped = raw.filter { oldKnown.contains($0.key) }
    let oldOut = oldTyped.merging(oldExtra) { a, _ in a }
    check(oldOut == raw, "reply: an old client's re-encode is the same payload")
    let oldWire = try JSONSerialization.jsonObject(with: JSONEncoder().encode(oldOut)) as! [String: Any]
    let again = Message.decode(firebaseKey: "-k5", value: oldWire, now: r.ts)!
    check(again.replyTo == r.replyTo && again.replyPreview == r.replyPreview, "reply: what an old client writes back still reads as the reply")
}

// MARK: PR #3 review: local history prune sticks; cloud cleanup removes reminder receipts only
do {
    let dir = tmp.appendingPathComponent("prune-\(UUID().uuidString)")
    let a = HistoryStore(directory: dir), b = HistoryStore(directory: dir)   // two stores (≈ two processes) on one dir
    let old = Message(id: "-old", from: .lumei, kind: .text, text: "旧", ts: 1_000)
    let new = Message(id: "-new", from: .lulu, kind: .text, text: "新", ts: 5_000)
    a.merge([old, new])
    check(b.count == 2, "prune: second store sees both before")
    check(a.prunedBefore == 0, "prune: no cut-off yet")
    check(a.prune(olderThan: 2_000) == 1 && a.all().map(\.id) == ["-new"], "prune: removes only messages older than the cut-off")
    check(a.prunedBefore == 2_000, "prune: cut-off recorded")
    check(b.all().map(\.id) == ["-new"], "prune: another store on the same dir re-reads the rewritten file")
    check(a.merge([old]) == 0 && !a.contains(id: "-old"), "prune: a backfill never brings a pruned message back")
    check(b.merge([old, Message(id: "-old2", from: .lumei, kind: .poke, ts: 1_500)]) == 0, "prune: ... nor older ones it never had")
    check(b.append(Message(id: "-n2", from: .lumei, kind: .text, text: "x", ts: 6_000)) && a.contains(id: "-n2"),
          "prune: appends after a prune land in the new file and are seen by both")
    check(a.prune(olderThan: 1_000) == 0 && a.prunedBefore == 2_000, "prune: the cut-off never moves back")
    check(HistoryStore(directory: dir).all().map(\.id) == ["-new", "-n2"], "prune: reload from disk")
    let attrs = try FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent("history.jsonl").path)
    check((attrs[.posixPermissions] as? Int) == 0o600, "prune: rewritten file stays 0600")

    // Receipt selection (FirebaseClient.receiptKeysToPrune).
    let day: Int64 = 86_400_000, cutoff: Int64 = 100 * day
    func m(_ kind: String, ts: Int64, ackOf: Any? = nil, extra: [String: Any] = [:]) -> [String: Any] {
        var d: [String: Any] = ["from": "lulu", "kind": kind, "ts": ts, "v": 1]
        if let ackOf { d["ackOf"] = ackOf }
        return d.merging(extra) { a, _ in a }
    }
    let snap: [String: Any] = [
        "r-now": m("remind", ts: 10 * day, ackOf: "-x", extra: ["remind": "water", "answer": "now"]),
        "r-later": m("remind", ts: 11 * day, ackOf: "-x", extra: ["remind": "water.later", "answer": "later"]),
        "r-fresh": m("remind", ts: cutoff + 1, ackOf: "-x", extra: ["remind": "water"]),
        "r-unread": m("remind", ts: 60 * day, ackOf: "-x", extra: ["remind": "stand"]),
        "remind": m("remind", ts: 10 * day, extra: ["remind": "water"]),            // the reminder itself: content
        "r-empty": m("remind", ts: 10 * day, ackOf: ""),
        "r-num": m("remind", ts: 10 * day, ackOf: 5),
        "text": m("text", ts: 10 * day, extra: ["text": "hi"]),
        "sticker": m("sticker", ts: 10 * day, extra: ["stickerId": "hug"]),
        "poke": m("poke", ts: 10 * day), "visit": m("visit", ts: 10 * day),
        "future": m("voice", ts: 10 * day, ackOf: "-x"),                            // unknown kind with ackOf: kept
        "text-ack": m("text", ts: 10 * day, ackOf: "-x"),
        "r/bad": m("remind", ts: 10 * day, ackOf: "-x"),
        "r-boolts": ["from": "lulu", "kind": "remind", "ts": true, "ackOf": "-x"] as [String: Any],
        "junk": "not an object",
    ]
    let keys = FirebaseClient.receiptKeysToPrune(snap, cutoffMs: cutoff, luluRead: 50 * day, lumeiRead: 70 * day)
    check(keys == ["r-later", "r-now"], "receipts: only old, both-read remind receipts → \(keys)")
    check(FirebaseClient.receiptKeysToPrune(snap, cutoffMs: cutoff, luluRead: nil, lumeiRead: 70 * day).isEmpty
          && FirebaseClient.receiptKeysToPrune(snap, cutoffMs: cutoff, luluRead: 70 * day, lumeiRead: nil).isEmpty,
          "receipts: a missing read cursor → nothing")
    check(FirebaseClient.receiptKeysToPrune(snap, cutoffMs: cutoff, luluRead: 10 * day, lumeiRead: 70 * day) == ["r-now"],
          "receipts: both cursors must be past the entry")
    check(!FirebaseClient.isPrunableReceipt(["kind": "poke", "from": "lulu", "ts": 1]), "receipts: a heart is content")
}

runWebVectors()   // web/tests/vectors/wire.json (WebVectors.swift)
runCustomReminderVectors()   // web/tests/vectors/custom-reminders.json (CustomReminderVectors.swift)
runHostedCoreTests()   // 噜噜中转 crypto layer (HostedTests.swift)
runGroupCoreTests()   // 噜噜客厅: group crypto vs relay/spec/group-vectors.json, room rules (GroupTests.swift)
await runHostedSyncTests()   // 噜噜中转 in LuluSync (HostedSyncTests.swift)
await runEyeDropsPruneTests()   // §42 old eye-drop days: staleDays vs web/tests/vectors/eyedrops-prune.json, listDays / deleteDays (EyeDropsPruneTests.swift)
await runSelfHostedWireRegression()   // own-Firebase wire output unchanged (SelfHostedWire.swift)
await runHostedWireRegression()   // hosted pair: what is sealed where, unchanged (HostedWire.swift)
await runGroupSyncTests()   // 噜噜客厅 in LuluSync (GroupSyncTests.swift)
await runRelayLoadTests()   // v0.25.1 relay load: write policy, backoff, throttle hold (RelayLoadTests.swift)
await runRelayLinkTests()   // v0.26 relay busy wording, quick send tries, 「没发出去 · 重发」 (RelayLinkTests.swift)
runWardrobeTests()   // v0.30 造型衣橱: sections, badges, seasons, pin / 自动换装, exclusions, keyboard nav, shipped thumbs (WardrobeTests.swift)
await runFeedbackTests()   // v0.29 意见反馈: contract payload, validation, draft, stubbed answers (FeedbackTests.swift)
await runRoomSocketTests()   // v0.27 room socket on 噜噜中转: frames vs relay/spec/ws-frames.json, Node relay round trip (RoomSocketTests.swift)
// MARK: NoticePlacement (v0.27.1: the notice beside the pet never covers the pet window / its resize handle)
do {
    let pet = CGRect(x: 500, y: 200, width: 170, height: 180), size = CGSize(width: 240, height: 60)
    let vf = CGRect(x: 0, y: 0, width: 1440, height: 900)
    let o = NoticePlacement.besideOrigins(pet: pet, size: size, visible: vf)
    check(o.count == 2 && o.allSatisfy { !CGRect(origin: $0, size: size).intersects(pet) }, "notice: never over the pet window")
    // the handle sits on the visible sprite's top corner, at most at the window's edge
    let handles = [CGRect(x: pet.minX, y: pet.maxY - 18, width: 22, height: 22), CGRect(x: pet.maxX - 22, y: pet.maxY - 18, width: 22, height: 22)]
    check(o.allSatisfy { p in handles.allSatisfy { !CGRect(origin: p, size: size).intersects($0) } }, "notice: the resize handle stays clickable")
    check(o[0].x + size.width <= pet.minX && o[1].x >= pet.maxX && o[0].y == pet.maxY - size.height + 10, "notice: left / right, top above the sprite")
    let high = NoticePlacement.besideOrigins(pet: CGRect(x: 500, y: 840, width: 170, height: 180), size: size, visible: vf)
    check(high[0].y == vf.maxY - size.height - 4, "notice: kept on screen")
}
try? FileManager.default.removeItem(at: tmp)
// UserDefaults suites leave their plist behind even after removePersistentDomain; delete test ones.
let prefsDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Preferences")
for f in (try? FileManager.default.contentsOfDirectory(atPath: prefsDir.path)) ?? [] where f.hasPrefix("lulupet.test-") {
    try? FileManager.default.removeItem(at: prefsDir.appendingPathComponent(f))
}
print("\(passes) passed, \(failures) failed")
exit(failures == 0 ? 0 : 1)
