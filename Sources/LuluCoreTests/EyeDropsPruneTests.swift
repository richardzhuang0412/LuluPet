import Foundation
import LuluCore
import LuluSync

// upgrade-compat §42: old eye-drop days on the server. `EyeDrops.staleDays` against the shared vector
// web/tests/vectors/eyedrops-prune.json (web: `staleDays` in js/core/eyedrops.js), and ToolsSync's listDays /
// deleteDays on the wire (self-hosted and hosted: a shallow GET, one PATCH of nulls, nothing sealed or opened).

func runEyeDropsPruneTests() async {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    guard let data = try? Data(contentsOf: root.appendingPathComponent("web/tests/vectors/eyedrops-prune.json")),
          let v = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let cases = v["cases"] as? [[String: Any]] else {
        check(false, "eyedrops prune vectors: web/tests/vectors/eyedrops-prune.json readable")
        return
    }
    check((v["remoteKeepDays"] as? NSNumber)?.intValue == EyeDrops.remoteKeepDays, "eyedrops prune: remoteKeepDays matches the web")
    check(EyeDrops.remoteKeepDays >= 14, "eyedrops prune: never deletes a day the local mirror (14 days) still shows")
    for c in cases {
        let name = c["name"] as? String ?? "?"
        guard let tz = TimeZone(identifier: c["tz"] as? String ?? ""), let now = (c["now"] as? NSNumber)?.int64Value else {
            check(false, "eyedrops prune vector \(name): malformed"); continue
        }
        let got = EyeDrops.staleDays(c["keys"] as? [String] ?? [], now: now, tz: tz, keepDays: (c["keepDays"] as? NSNumber)?.intValue ?? 30)
        check(got == (c["stale"] as? [String] ?? ["?"]), "eyedrops prune vector: \(name) → \(got)")
    }

    // Wire: self-hosted
    let cfg = URLSessionConfiguration.ephemeral
    cfg.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: cfg)
    let own = FirebaseClient(databaseURL: "https://stub.firebaseio.com/", pairCode: "PAIR", session: session)
    let tools = ToolsSync(client: own, seat: .lumei, session: session)
    let days = "/pairs/PAIR/tools/lumei/eyedrops/days.json"
    StubProtocol.replies = ["GET \(days)": .init(status: 200, body: #"{"2026-10-01":true,"2026-12-10":true}"#),
                            "PATCH \(days)": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    let listed = (try? await tools.listDays())?.sorted()
    check(listed == ["2026-10-01", "2026-12-10"] && StubProtocol.requests.last?.url.query == "shallow=true"
          && StubProtocol.requests.last?.url.path == days, "eyedrops prune: listDays = GET days?shallow=true")
    StubProtocol.requests = []
    let keys = (0..<150).map { EyeDrops.dayKey(1_700_000_000_000 + Int64($0) * 86_400_000, tz: TimeZone(identifier: "UTC")!) }
    do { try await tools.deleteDays(keys + ["settings"]) } catch { check(false, "eyedrops prune: deleteDays threw \(error)") }
    let bodies = StubProtocol.requests.map { ($0.method, $0.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]) }
    check(bodies.count == 2 && bodies.allSatisfy { $0.0 == "PATCH" } && bodies[0].1.count == 100 && bodies[1].1.count == 50
          && bodies.allSatisfy { $0.1.values.allSatisfy { $0 is NSNull } } && !bodies.contains { $0.1["settings"] != nil },
          "eyedrops prune: deleteDays = PATCH days {day: null}, 100 a request, only day keys")
    StubProtocol.requests = []
    try? await tools.deleteDays([])
    check(StubProtocol.requests.isEmpty, "eyedrops prune: nothing to delete → no request")
    StubProtocol.replies = ["PATCH \(days)": .init(status: 413, body: #"{"error":"Payload too large"}"#)]
    var threw: Error?
    do { try await tools.deleteDays(["2026-10-01"]) } catch { threw = error }
    check((threw as? FirebaseError) == .http(413), "eyedrops prune: an HTTP error is thrown to the caller")

    // Wire: hosted (keys in the clear, so the shallow list needs no opening and the nulls no sealing)
    let suite = "lulupet.test-prune-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.set("http://127.0.0.1:8787", forKey: HostedRelay.defaultsKey)
    let code = "R1-TESTVE-CTQRST-UVWXYZ-234567"
    let hosted = FirebaseClient.forConfig(AppConfig(role: .lulu, pairCode: code, databaseURL: "", server: .hosted), defaults: defaults, session: session)
    defaults.removePersistentDomain(forName: suite)
    let htools = ToolsSync(client: hosted, seat: .lulu, session: session)
    let hdays = "/pairs/\(hosted.pairCode)/tools/lulu/eyedrops/days.json"
    StubProtocol.replies = ["GET \(hdays)": .init(status: 200, body: #"{"2026-10-01":true}"#), "PATCH \(hdays)": .init(status: 200, body: "{}")]
    StubProtocol.requests = []
    let hlisted = try? await htools.listDays()
    check(hlisted == ["2026-10-01"], "eyedrops prune hosted: day keys as listed")
    try? await htools.deleteDays(["2026-10-01"])
    let hbody = StubProtocol.requests.last?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    check(StubProtocol.requests.last?.method == "PATCH" && hbody.count == 1 && hbody["2026-10-01"] is NSNull,
          "eyedrops prune hosted: PATCH of a null (nothing sealed)")
    StubProtocol.replies = [:]
    StubProtocol.requests = []
}
