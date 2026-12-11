import Foundation

/// 💬 意见反馈 (v0.29): what the feedback window sends to the author's relay, and how it reads the answer. Same rules
/// as the web (web/js/core/feedback.js).
///
/// Contract: `POST <relay>/_relay/feedback`, JSON
/// `{"v":1,"category":"bug"|"idea"|"praise"|"other","text":"1–2000","contact":null|"≤100",
///   "app":{"platform":"mac",…,"version":"x.y.z"},"lang":"zh"}` → 201 `{"ok":true}`, 400, 413, 429 (+ Retry-After).
/// Always the author's relay (`HostedRelay.url(config: nil, …)`: the built-in address or a test override), also for
/// pairs on their own Firebase. Nothing else goes along, and nothing is sent until 发送 is pressed.
public enum FeedbackCategory: String, CaseIterable, Codable, Sendable {
    case bug, idea, praise, other

    public var label: String {
        switch self {
        case .bug: return "🐞 有 bug"
        case .idea: return "💡 想要的功能"
        case .praise: return "🥰 夸夸"
        case .other: return "💬 其他"
        }
    }

    public var placeholder: String {
        switch self {
        case .bug: return "哪里不对劲？在做什么的时候出现的？比如：点了「去找 TA」以后，噜噜卡在屏幕边上不动了。"
        case .idea: return "想让噜噜多会点什么？随便说说，越具体越好。"
        case .praise: return "哪里让你开心了？作者会很高兴看到的～"
        case .other: return "想说什么都可以。"
        }
    }
}

public struct FeedbackPayload: Encodable, Equatable, Sendable {
    public struct App: Encodable, Equatable, Sendable {
        public var platform: String
        public var version: String
    }
    public var v = 1
    public var category: FeedbackCategory
    public var text: String
    public var contact: String?
    public var app: App
    public var lang = "zh"

    private enum CodingKeys: String, CodingKey { case v, category, text, contact, app, lang }

    /// `contact` is always present (null when empty).
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(v, forKey: .v)
        try c.encode(category, forKey: .category)
        try c.encode(text, forKey: .text)
        if let contact { try c.encode(contact, forKey: .contact) } else { try c.encodeNil(forKey: .contact) }
        try c.encode(app, forKey: .app)
        try c.encode(lang, forKey: .lang)
    }

    public func jsonData() throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]   // JSONEncoder has no stable order otherwise
        return try e.encode(self)
    }
}

/// What the person typed, kept in the profile's defaults until it is sent.
public struct FeedbackDraft: Codable, Equatable, Sendable {
    public var category: FeedbackCategory = .bug
    public var text = ""
    public var contact = ""
    public init(category: FeedbackCategory = .bug, text: String = "", contact: String = "") {
        self.category = category; self.text = text; self.contact = contact
    }

    public static let defaultsKey = "feedbackDraft"

    public static func load(from d: UserDefaults) -> FeedbackDraft {
        guard let data = d.data(forKey: defaultsKey), let draft = try? JSONDecoder().decode(FeedbackDraft.self, from: data) else { return FeedbackDraft() }
        return draft
    }

    public func save(to d: UserDefaults) {
        if let data = try? JSONEncoder().encode(self) { d.set(data, forKey: Self.defaultsKey) }
    }

    public static func clear(in d: UserDefaults) { d.removeObject(forKey: defaultsKey) }
}

public enum Feedback {
    public static let path = "/_relay/feedback"
    public static let maxText = 2000
    public static let maxContact = 100

    /// Why it cannot be sent yet.
    public enum Problem: Equatable, Sendable { case empty, tooLong, contactTooLong }

    /// The outcome of one send.
    public enum Outcome: Equatable, Sendable { case sent, offline, tooMany, tooLarge, error }

    /// Lengths as the counter shows them and the relay counts them (UTF-16 units, like JavaScript's `.length`).
    public static func length(_ s: String) -> Int { s.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count }

    public static func validate(text: String, contact: String) -> Problem? {
        let n = length(text)
        if n == 0 { return .empty }
        if n > maxText { return .tooLong }
        if length(contact) > maxContact { return .contactTooLong }
        return nil
    }

    /// "x.y.z" (anything else, e.g. `swift run` without a bundle version → "0.0.0").
    public static func version(_ raw: String?) -> String {
        guard var s = raw?.trimmingCharacters(in: .whitespaces) else { return "0.0.0" }
        if s.hasPrefix("v") || s.hasPrefix("V") { s.removeFirst() }
        let parts = s.split(separator: ".", maxSplits: 2).map(String.init)
        guard parts.count == 3 else { return "0.0.0" }
        let nums = parts.enumerated().map { i, p -> Int? in
            let digits = i == 2 ? String(p.prefix { $0.isNumber }) : p
            return digits.isEmpty || digits.count > 4 ? nil : Int(digits)
        }
        guard nums.allSatisfy({ $0 != nil }) else { return "0.0.0" }
        return nums.map { String($0!) }.joined(separator: ".")
    }

    /// The body to send, or nil while the draft is not sendable.
    public static func payload(_ d: FeedbackDraft, platform: String = "mac", version raw: String?) -> FeedbackPayload? {
        guard validate(text: d.text, contact: d.contact) == nil else { return nil }
        let contact = d.contact.trimmingCharacters(in: .whitespacesAndNewlines)
        return FeedbackPayload(category: d.category, text: d.text.trimmingCharacters(in: .whitespacesAndNewlines),
                               contact: contact.isEmpty ? nil : contact,
                               app: .init(platform: platform, version: version(raw)))
    }

    /// `<relay>/_relay/feedback`.
    public static func url(base: String) -> URL? {
        var b = base.trimmingCharacters(in: .whitespacesAndNewlines)
        while b.hasSuffix("/") { b.removeLast() }
        return URL(string: b + path)
    }

    public static func outcome(status: Int) -> Outcome {
        switch status {
        case 200, 201: return .sent
        case 429: return .tooMany
        case 413: return .tooLarge
        default: return .error
        }
    }

    public static func message(_ o: Outcome) -> String {
        switch o {
        case .sent: return "谢谢！已经收到啦"
        case .offline: return "没连上网，稍后再试"
        case .tooMany: return "发得有点多啦，过一会儿再试"
        case .tooLarge: return "写得太长啦，删掉一点再发"
        case .error: return "没发出去，稍后再试"
        }
    }

    public static func message(_ p: Problem) -> String {
        switch p {
        case .empty: return "先写点什么吧"
        case .tooLong: return "最多 \(maxText) 个字"
        case .contactTooLong: return "联系方式最多 \(maxContact) 个字"
        }
    }

    /// The line under the form: exactly what goes along with the text.
    public static func sentAlongLine(platform: String = "Mac", version raw: String?) -> String {
        "会一起发送：平台和版本（\(platform) \(version(raw))）。不会发送聊天记录、配对码或其他任何内容。"
    }

    /// POSTs one payload; never throws. Network failures (no connection, DNS, timeout) read as `.offline`.
    public static func send(_ payload: FeedbackPayload, base: String, session: URLSession = .shared, timeout: TimeInterval = 15) async -> Outcome {
        guard let url = url(base: base), let body = try? payload.jsonData() else { return .error }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpShouldHandleCookies = false
        req.httpBody = body
        do {
            let (_, resp) = try await session.data(for: req)
            return outcome(status: (resp as? HTTPURLResponse)?.statusCode ?? 0)
        } catch let e as URLError where [.notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost,
                                         .timedOut, .dnsLookupFailed, .internationalRoamingOff, .dataNotAllowed].contains(e.code) {
            return .offline
        } catch {
            return .error
        }
    }
}
