import Foundation
import LuluCore

/// v0.29 💬 意见反馈: the payload is exactly the relay contract (same as web/js/core/feedback.js), validation, the draft,
/// and the answers over a stubbed URLSession (201 / 429 / 413 / 500) and a closed port (offline).
func runFeedbackTests() async {
    func json(_ p: FeedbackPayload) -> [String: Any]? {
        (try? p.jsonData()).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    // payload
    let d = FeedbackDraft(category: .idea, text: "  想要一个睡觉的动作\n", contact: "  小红书 噜噜粉 ")
    let p = Feedback.payload(d, version: "0.29.0")
    check(p != nil, "feedback: payload built")
    if let p {
        let s = String(data: (try? p.jsonData()) ?? Data(), encoding: .utf8)
        check(s == #"{"app":{"platform":"mac","version":"0.29.0"},"category":"idea","contact":"小红书 噜噜粉","lang":"zh","text":"想要一个睡觉的动作","v":1}"#,
              "feedback: exact contract JSON (keys sorted, trimmed) — got \(s ?? "nil")")
    }
    let noContact = Feedback.payload(FeedbackDraft(category: .bug, text: "x", contact: "   "), version: nil)
    let o = noContact.flatMap(json)
    check(o?["contact"] is NSNull, "feedback: empty contact is null (key present)")
    check((o?["app"] as? [String: String]) == ["platform": "mac", "version": "0.0.0"], "feedback: no bundle version → 0.0.0")
    check(Set(o?.keys.map { $0 } ?? []) == ["v", "category", "text", "contact", "app", "lang"], "feedback: nothing else goes along")
    check(Feedback.payload(FeedbackDraft(text: " \n "), version: "1.0.0") == nil, "feedback: blank text → no payload")

    // validation (UTF-16 units, like the web)
    check(Feedback.validate(text: "", contact: "") == .empty, "feedback: empty")
    check(Feedback.validate(text: String(repeating: "字", count: 2000), contact: "") == nil, "feedback: 2000 ok")
    check(Feedback.validate(text: String(repeating: "字", count: 2001), contact: "") == .tooLong, "feedback: 2001 too long")
    check(Feedback.validate(text: "  " + String(repeating: "a", count: 2000) + "  ", contact: "") == nil, "feedback: spaces around don't count")
    check(Feedback.validate(text: "a", contact: String(repeating: "c", count: 101)) == .contactTooLong, "feedback: contact ≤ 100")
    check(Feedback.length("🍊") == 2, "feedback: counts like JavaScript .length")
    check(FeedbackCategory.allCases.map(\.rawValue) == ["bug", "idea", "praise", "other"], "feedback: categories")
    check(FeedbackCategory.allCases.map(\.label) == ["🐞 有 bug", "💡 想要的功能", "🥰 夸夸", "💬 其他"], "feedback: category labels")
    check(Feedback.version("v1.2.3-beta") == "1.2.3" && Feedback.version("1.2") == "0.0.0" && Feedback.version("0.28.1") == "0.28.1", "feedback: version x.y.z")
    check(Feedback.sentAlongLine(version: "0.29.0") == "会一起发送：平台和版本（Mac 0.29.0）。不会发送聊天记录、配对码或其他任何内容。", "feedback: privacy line")
    check(Feedback.url(base: "https://relay.richzlulupet.com/")?.absoluteString == "https://relay.richzlulupet.com/_relay/feedback", "feedback: url")
    check(Feedback.message(.offline) == "没连上网，稍后再试" && Feedback.message(.tooMany) == "发得有点多啦，过一会儿再试" && Feedback.message(.sent) == "谢谢！已经收到啦", "feedback: messages")
    // goes to the author's relay even with a pair's own relayURL in the config
    check(HostedRelay.url(config: nil, defaults: nil, arguments: []) == "https://relay.richzlulupet.com", "feedback: author's relay by default")

    // draft in defaults
    let suite = "lulupet.test-feedback-\(UUID().uuidString)"
    if let defaults = UserDefaults(suiteName: suite) {
        check(FeedbackDraft.load(from: defaults) == FeedbackDraft(), "feedback: no draft → empty")
        d.save(to: defaults)
        check(FeedbackDraft.load(from: defaults) == d, "feedback: draft round trip")
        FeedbackDraft.clear(in: defaults)
        check(FeedbackDraft.load(from: defaults) == FeedbackDraft(), "feedback: draft cleared")
        defaults.set(Data("{\"category\":\"rant\"}".utf8), forKey: FeedbackDraft.defaultsKey)
        check(FeedbackDraft.load(from: defaults) == FeedbackDraft(), "feedback: broken draft ignored")
        defaults.removePersistentDomain(forName: suite)
    }

    // send over a stubbed session
    guard let payload = p else { return }
    let base = "https://feedback-stub.test"
    for (status, want) in [(201, Feedback.Outcome.sent), (429, .tooMany), (413, .tooLarge), (400, .error), (500, .error)] {
        StubProtocol.lock.lock()
        StubProtocol.replies["POST /_relay/feedback"] = .init(status: status, body: status == 429 ? #"{"error":"too many"}"# : #"{"ok":true}"#,
                                                               headers: status == 429 ? ["Retry-After": "60"] : [:])
        StubProtocol.requests.removeAll()
        StubProtocol.lock.unlock()
        let got = await Feedback.send(payload, base: base, session: stubSession)
        check(got == want, "feedback: \(status) → \(want) (got \(got))")
        StubProtocol.lock.lock()
        let r = StubProtocol.requests.last
        StubProtocol.lock.unlock()
        if status == 201 {
            check(r?.method == "POST" && r?.url.absoluteString == "https://feedback-stub.test/_relay/feedback", "feedback: POST to /_relay/feedback")
            let sent = r?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            check(sent?["text"] as? String == "想要一个睡觉的动作" && sent?["category"] as? String == "idea", "feedback: body on the wire")
        }
    }
    StubProtocol.lock.lock(); StubProtocol.replies["POST /_relay/feedback"] = nil; StubProtocol.lock.unlock()
    let closed = await Feedback.send(payload, base: "http://127.0.0.1:9", session: URLSession(configuration: .ephemeral), timeout: 5)
    check(closed == .offline, "feedback: nothing listening → offline (got \(closed))")
}
