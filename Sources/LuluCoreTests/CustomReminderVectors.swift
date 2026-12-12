import Foundation
import LuluCore

// 自定义提醒 v0.30: web/tests/vectors/custom-reminders.json (generated from web/js/core/custom-reminders.js by
// web/tests/vectors/make-custom-reminders.mjs) checked against LuluCore `CustomReminderRules`, so the Mac and the
// web compute the same wire leaves, merges, occurrences and claims.

private typealias R = CustomReminderRules

private func crInt(_ v: Any?) -> Int64? { (v as? NSNumber).map { $0.int64Value } }
private func crSame(_ a: Any?, _ b: Any?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case (nil, is NSNull), (is NSNull, nil), (is NSNull, is NSNull): return true
    case let (x as NSObject, y as NSObject): return x.isEqual(y)
    default: return false
    }
}

/// The JS in-memory shape of a decoded item (`decodeItem`).
private func crShape(_ i: R.Item) -> [String: Any] {
    switch i {
    case .tombstone(let id, let u, let d): return ["id": id, "deleted": true, "updatedAt": u, "device": d]
    case .unknown(let id, let raw, let u, let d): return ["id": id, "unknown": true, "raw": R.anyValue(raw), "updatedAt": u, "device": d]
    case .reminder(let r):
        let s: [String: Any]
        switch r.schedule {
        case .interval(let m): s = ["kind": "interval", "minutes": m]
        case .daily(let m): s = ["kind": "daily", "minutes": m]
        }
        return ["id": r.id, "title": r.title, "schedule": s, "enabled": r.enabled, "anchor": r.anchor, "updatedAt": r.updatedAt, "device": r.device]
    }
}

private func crDue(_ d: R.Due) -> [String: Any] {
    switch d {
    case .show(let occ, let snoozed): return ["action": "show", "occ": occ, "snoozed": snoozed]
    case .skip(let occ): return ["action": "skip", "occ": occ]
    case .wait(let wake): return ["action": "wait", "wake": wake.map { $0 as Any } ?? NSNull()]
    }
}

private func crClaim(_ c: R.Claim) -> [String: Any] {
    switch c {
    case .show: return ["action": "show"]
    case .wait(let w): return ["action": "wait", "wake": w]
    case .done: return ["action": "done"]
    case .snoozed(let u): return ["action": "snoozed", "until": u]
    case .superseded: return ["action": "superseded"]
    }
}

private func crWatch(_ w: R.Watch) -> [String: Any] {
    switch w {
    case .keep: return ["action": "keep"]
    case .renew: return ["action": "renew"]
    case .done: return ["action": "done"]
    case .taken: return ["action": "taken"]
    case .superseded: return ["action": "superseded"]
    case .snoozed(let u): return ["action": "snoozed", "until": u]
    }
}

private func crRun(_ v: Any?) -> CustomReminderRun {
    let d = v as? [String: Any] ?? [:]
    let s = d["snooze"] as? [String: Any]
    return CustomReminderRun(handled: crInt(d["handled"]) ?? 0,
                             snooze: s.flatMap { s in crInt(s["occ"]).flatMap { o in crInt(s["until"]).map { .init(occ: o, until: $0) } } })
}

func runCustomReminderVectors() {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    guard let data = try? Data(contentsOf: root.appendingPathComponent("web/tests/vectors/custom-reminders.json")),
          let v = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        check(false, "custom reminder vectors: web/tests/vectors/custom-reminders.json readable")
        return
    }
    let c = v["constants"] as? [String: Any] ?? [:]
    let consts: [(String, Int64)] = [("WIRE_VERSION", Int64(R.wireVersion)), ("TITLE_LIMIT", Int64(R.titleLimit)), ("MAX_COUNT", Int64(R.maxCount)),
                                     ("MAX_DAILY_TIMES", Int64(R.maxDailyTimes)), ("INTERVAL_MIN", Int64(R.intervalMin)), ("INTERVAL_MAX", Int64(R.intervalMax)),
                                     ("CATCH_UP_MS", R.catchUpMs), ("SNOOZE_MS", R.snoozeMs), ("CLAIM_MS", R.claimMs), ("RENEW_MS", R.renewMs),
                                     ("CHECK_MS", R.checkMs), ("TOMBSTONE_KEEP_MS", R.tombstoneKeepMs), ("ACTIVE_WINDOW_MS", R.activeWindowMs)]
    for (k, x) in consts { check(crInt(c[k]) == x, "custom reminder vectors: constant \(k)") }

    for case let t as [String: Any] in v["parseDaily"] as? [Any] ?? [] {
        let input = t["input"] as? String ?? ""
        let want = (t["minutes"] as? [NSNumber])?.map(\.intValue)
        check(R.parseDailyTimes(input) == want, "custom reminder vectors: parseDaily \(input.debugDescription.prefix(30))")
    }
    for case let t as [String: Any] in v["parseInterval"] as? [Any] ?? [] {
        let input = t["input"] as? String ?? ""
        check(R.parseInterval(input) == (t["minutes"] as? NSNumber)?.intValue, "custom reminder vectors: parseInterval \(input.debugDescription)")
    }
    for case let t as [String: Any] in v["titles"] as? [Any] ?? [] {
        let input = t["input"] as? String ?? ""
        check(R.checkTitle(input) == t["title"] as? String, "custom reminder vectors: title of \(input.utf16.count) units")
    }
    for case let t as [String: Any] in v["decode"] as? [Any] ?? [] {
        let key = t["key"] as? String ?? ""
        let got = R.decodeItem(key: key, value: t["value"])
        check(crSame(got.map(crShape), t["decoded"]), "custom reminder vectors: decode \(key.prefix(8)) \(String(describing: t["value"]).prefix(40))")
        check(crSame(got.map(R.encodeItem), t["encoded"]), "custom reminder vectors: encode \(key.prefix(8))")
    }
    for case let t as [String: Any] in v["merge"] as? [Any] ?? [] {
        let name = t["name"] as? String ?? ""
        let m = R.mergeItems(local: R.decodeItems(t["local"]), remote: R.decodeItems(t["remote"]))
        let winners = m.items.mapValues(R.encodeItem)
        check(crSame(winners, t["winners"]), "custom reminder vectors: merge winners — \(name)")
        check(m.upload == t["upload"] as? [String] && m.changed == t["changed"] as? [String], "custom reminder vectors: merge upload / changed — \(name)")
    }
    for case let t as [String: Any] in v["schedule"] as? [Any] ?? [] {
        let name = t["name"] as? String ?? ""
        guard let tz = TimeZone(identifier: t["tz"] as? String ?? "") else { check(false, "tz \(name)"); continue }
        let rem = R.decodeItem(key: "0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a", value: t["rem"])?.reminder
        for case let e as [String: Any] in t["expect"] as? [Any] ?? [] {
            let at = crInt(e["at"]) ?? 0
            check(R.nextOccurrence(rem, after: at, tz: tz) == crInt(e["next"]) && R.latestOccurrence(rem, now: at, tz: tz) == crInt(e["latest"]),
                  "custom reminder vectors: schedule \(name) at \(at)")
        }
    }
    for case let t as [String: Any] in v["due"] as? [Any] ?? [] {
        let name = t["name"] as? String ?? ""
        let tz = TimeZone(identifier: t["tz"] as? String ?? "")!
        let rem = R.decodeItem(key: "0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a", value: t["rem"])?.reminder
        let got = R.due(rem, run: crRun(t["run"]), now: crInt(t["now"]) ?? 0, tz: tz)
        check(crSame(crDue(got), t["expect"]), "custom reminder vectors: due — \(name)")
    }
    for case let t as [String: Any] in v["claim"] as? [Any] ?? [] {
        let got = R.claim(occ: crInt(t["occ"]) ?? 0, leaf: t["leaf"] is NSNull ? nil : t["leaf"], me: t["me"] as? String ?? "",
                          now: crInt(t["now"]) ?? 0, inUse: t["inUse"] as? Bool ?? false, synced: t["synced"] as? Bool ?? false)
        check(crSame(crClaim(got), t["expect"]), "custom reminder vectors: claim — \(t["name"] as? String ?? "")")
    }
    for case let t as [String: Any] in v["watch"] as? [Any] ?? [] {
        let got = R.watch(occ: crInt(t["occ"]) ?? 0, leaf: t["leaf"] is NSNull ? nil : t["leaf"], me: t["me"] as? String ?? "",
                          now: crInt(t["now"]) ?? 0, claimedAt: crInt(t["claimedAt"]) ?? 0, activeAt: crInt(t["activeAt"]) ?? 0)
        check(crSame(crWatch(got), t["expect"]), "custom reminder vectors: watch — \(t["name"] as? String ?? "")")
    }
}
