import Foundation
import LuluCore
import LuluSync

// v0.26 「噜噜中转太挤了」: link trouble classification, wording (same as web/js/core/link.js), the quick send tries,
// the helper shown once, TA's badge while we can't reach the server.
@MainActor
func runRelayLinkTests() async {
    // MARK: classification
    typealias K = LinkTrouble.ErrorKind
    let c = { (k: K?, n: Int, hosted: Bool) in LinkTrouble.classify(k, failures: n, hosted: hosted) }
    check(c(.noNetwork, 1, true) == .offline && c(.noNetwork, 9, false) == .offline, "link: no network here = offline (hosted or not)")
    check(c(.throttled, 1, true) == .busy && c(.http(429), 1, true) == .busy && c(.http(503), 1, true) == .busy && c(.http(502), 1, true) == .busy,
          "link: hosted hold / 429 / 5xx = busy")
    check(c(.network, 1, true) == .unreachable && c(.network, 2, true) == .unreachable && c(.network, LinkTrouble.busyAfterFailures, true) == .busy,
          "link: hosted network errors: unreachable, then busy after 3 in a row (a real 1027 page has no CORS / looks like a network error)")
    check(c(.http(429), 5, false) == .unreachable && c(.throttled, 5, false) == .unreachable && c(.network, 9, false) == .unreachable,
          "link: own Firebase is never 「中转太挤了」")
    check(c(.http(404), 1, true) == .unreachable && c(nil, 0, true) == .unreachable, "link: other answers = unreachable")

    // error → kind (LuluSync)
    check(LinkTrouble.errorKind(URLError(.notConnectedToInternet)) == .noNetwork && LinkTrouble.errorKind(URLError(.timedOut)) == .network
          && LinkTrouble.errorKind(URLError(.cannotConnectToHost)) == .network, "link: URLError kinds")
    check(LinkTrouble.errorKind(FirebaseError.throttled(retryAfter: 5)) == .throttled && LinkTrouble.errorKind(FirebaseError.http(503)) == .http(503)
          && LinkTrouble.errorKind(CancellationError()) == nil, "link: FirebaseError kinds")
    check(LinkTrouble.from(URLError(.timedOut), failures: 1, hosted: true, held: true) == .busy, "link: a hold of the server = busy, whatever the error")

    // MARK: wording (never 「网络断开」 unless the network is really down)
    check(LinkTrouble.busy.statusLine(hosted: true) == "噜噜中转现在太挤了，正在等它空出来", "link: busy line")
    check(LinkTrouble.offline.statusLine(hosted: true) == "未连接：网络断开，正在重试", "link: offline line")
    check(LinkTrouble.unreachable.statusLine(hosted: true) == "连不上噜噜中转，正在重试" && LinkTrouble.unreachable.statusLine(hosted: false) == "连不上数据库，正在重试",
          "link: unreachable lines")
    for t in [LinkTrouble.busy, .unreachable] {
        check(!t.statusLine(hosted: true).contains("网络断开") && !t.statusLine(hosted: false).contains("网络断开") && !t.loungeNote.contains("断网"),
              "link: \(t) never says the network is down")
    }
    check(LinkTrouble.busy.loungeNote == "中转太挤了，等它空出来" && LinkTrouble.offline.loungeNote == "断网了，重连中", "link: lounge notes")
    check(UnsentHelp.retry == "没发出去 · 重发", "unsent: retry label")
    let busy = UnsentHelp.line(.busy, hosted: true)
    check(busy.link && busy.text + UnsentHelp.busyLink == "噜噜中转现在太挤了，这条没发出去。可以过一会儿点重发；想一直稳定，可以 10 分钟建一个自己的免费数据库 → 怎么建",
          "unsent: hosted helper offers 自建数据库 → 怎么建")
    check(UnsentHelp.line(.unreachable, hosted: true).link, "unsent: hosted + unreachable also offers it")
    check(UnsentHelp.line(.offline, hosted: true) == (UnsentHelp.offline, false) && UnsentHelp.line(.busy, hosted: false) == (UnsentHelp.own, false)
          && UnsentHelp.line(nil, hosted: true) == (UnsentHelp.refused, false), "unsent: offline / own Firebase / refused: plain wording, no link")
    check(UnsentHelp.helpURL.absoluteString == "https://app.richzlulupet.com/help#relay-full", "unsent: help link")

    // MARK: helper once per session
    let once = OnceGate()
    check(once.take() && !once.take() && !once.take(), "unsent: the helper shows once per session")

    // MARK: quick tries
    let d = (1...4).map { SendRetry.delay(afterFailedTries: $0, throttled: false) }
    check(d == [2, 4, 8, nil], "send: at once, then after 2, 4, 8 s, then 「没发出去」 (\(d))")
    check(SendRetry.delay(afterFailedTries: 1, throttled: true) == nil, "send: a relay hold fails at once")
    check(d.compactMap { $0 }.reduce(0, +) <= 20, "send: all quick tries within 20 s")

    // MARK: TA's badge while we can't reach the server
    let now: Int64 = 1_800_000_000_000
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: nil, focus: nil, nowMs: now, link: .busy, hosted: true)
          == .init(dot: "⚠️", text: "连不上中转"), "badge: no stale 🟢 在线 while the relay is busy")
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: nil, focus: nil, nowMs: now, link: .unreachable, hosted: false).text == "连不上数据库"
          && PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: nil, focus: nil, nowMs: now, link: .offline, hosted: true).text == "网络断开",
          "badge: own Firebase / offline wording")
    check(PartnerBadge.make(online: true, neverSeen: false, lastSeenMs: now, dnd: nil, focus: nil, nowMs: now).text == "在线", "badge: connected = as before")

    // MARK: HistoryStore.remove (重发 drops the old line)
    do {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lulu-link-\(UUID().uuidString)")
        let h = HistoryStore(directory: dir)
        h.merge([Message(id: "-a", from: .lulu, kind: .text, text: "a", ts: 1), Message(id: "-b", from: .lulu, kind: .text, text: "b", ts: 2)])
        check(h.remove(ids: ["-a"]) == 1 && h.all().map(\.id) == ["-b"] && HistoryStore(directory: dir).all().map(\.id) == ["-b"], "history: remove rewrites the file")
        check(h.append(Message(id: "-c", from: .lulu, kind: .poke, ts: 3)) && HistoryStore(directory: dir).count == 2, "history: appends after a remove")
        check(h.remove(ids: ["-zz"]) == 0, "history: removing an unknown id changes nothing")
        try? FileManager.default.removeItem(at: dir)
    }
}
