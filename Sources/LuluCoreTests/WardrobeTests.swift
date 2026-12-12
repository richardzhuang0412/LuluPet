import Foundation
import LuluCore

/// v0.30 👗 造型衣橱: sections, badges, seasonal availability (with the 春节 window text), pin / 自动换装 interplay,
/// 「不想自动换到它」 (rotation pool + persistence), keyboard navigation, and the shipped thumbnails / `since` data.
func runWardrobeTests() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    func day(_ y: Int, _ m: Int, _ d: Int) -> Date { cal.date(from: DateComponents(year: y, month: m, day: d, hour: 12))! }
    let dec = day(2026, 12, 11), jul = day(2026, 7, 1), cny = day(2027, 2, 6), lateFeb = day(2027, 3, 1)

    let outfits = ["classic", "bear", "xingshi", "xmastree", "frog", "santa", "trialhat"]
    let seasons = ["xingshi": "springFestival", "xmastree": "christmas", "santa": "christmas", "trialhat": "christmas"]
    let labels = ["classic": "经典", "bear": "小熊", "xingshi": "醒狮新年", "xmastree": "圣诞树", "frog": "青蛙帽", "santa": "圣诞老人", "trialhat": "试戴帽"]
    let since = ["frog": "0.28", "santa": "0.28", "bear": "0.5", "trialhat": "0.30"]
    func input(current: String? = "classic", pinned: String? = nil, excluded: Set<String> = []) -> WardrobeInput {
        WardrobeInput(outfits: outfits, labels: labels, seasons: seasons, trials: ["trialhat"], since: since,
                      current: current, pinned: pinned, excluded: excluded)
    }
    func cards(_ i: WardrobeInput, _ d: Date) -> [String: WardrobeCard] {
        Dictionary(uniqueKeysWithValues: Wardrobe.sections(i, on: d, calendar: cal).flatMap(\.1).map { ($0.name, $0) })
    }

    // sections, order
    let s = Wardrobe.sections(input(), on: dec, calendar: cal)
    check(s.map(\.0) == [.daily, .seasonal, .trial], "wardrobe: sections 日常 / 节日限定 / 试玩造型")
    check(s[0].1.map(\.name) == ["classic", "bear", "frog"] && s[1].1.map(\.name) == ["xingshi", "xmastree", "santa"] && s[2].1.map(\.name) == ["trialhat"],
          "wardrobe: each section in preference order")
    check(Wardrobe.sections(WardrobeInput(outfits: ["a", "b"]), on: dec, calendar: cal).map(\.0) == [.daily], "wardrobe: empty sections left out")
    check(WardrobeSection.allCases.map(\.title) == ["日常", "节日限定", "试玩造型"], "wardrobe: section titles")

    // badges
    var c = cards(input(), dec)
    check(c["classic"]?.badges == ["当前"] && c["classic"]?.title == "经典", "wardrobe: 当前 badge")
    check(c["xmastree"]?.badges == ["节日限定 · 12 月"] && c["xmastree"]?.wearable == true, "wardrobe: 圣诞 in December: 节日限定 · 12 月, wearable")
    check(c["santa"]?.badges == ["节日限定 · 12 月"], "wardrobe: santa (0.28) is not 新 when a 0.30 outfit exists — \(c["santa"]?.badges ?? [])")
    check(c["trialhat"]?.isNew == true && c["frog"]?.isNew == false, "wardrobe: 新 = newest since among all outfits (here the trial's 0.30)")
    check(c["trialhat"]?.season == nil && c["trialhat"]?.section == .trial && c["trialhat"]?.wearable == true && c["trialhat"]?.canExclude == false,
          "wardrobe: a trial outfit is never seasonal-locked and can't be excluded")
    let noTrial = WardrobeInput(outfits: ["classic", "bear", "frog"], since: since, current: "classic")
    let nt = Dictionary(uniqueKeysWithValues: Wardrobe.sections(noTrial, on: dec, calendar: cal).flatMap(\.1).map { ($0.name, $0) })
    check(nt["frog"]?.isNew == true && nt["bear"]?.isNew == false && nt["classic"]?.isNew == false, "wardrobe: 新 = the newest since (0.28 > 0.5 by version, not string)")
    check(Wardrobe.newestSince([:], among: ["a"]) == nil, "wardrobe: no since → no 新")
    check(c["bear"]?.accessibilityLabel == "小熊", "wardrobe: plain VoiceOver label")

    // seasonal availability
    c = cards(input(), jul)
    check(c["xmastree"]?.wearable == false && c["xmastree"]?.unavailableReason == "12 月才能穿", "wardrobe: 圣诞树 in July: 12 月才能穿")
    check(c["xingshi"]?.wearable == false && c["xingshi"]?.unavailableReason == "春节前后才能穿，1月22日起",
          "wardrobe: 醒狮 in July 2026 → next window (2027-01-22) — got \(c["xingshi"]?.unavailableReason ?? "-")")
    check(c["xingshi"]?.accessibilityLabel.contains("不能穿：") == true, "wardrobe: VoiceOver says why")
    c = cards(input(), cny)
    check(c["xingshi"]?.wearable == true && c["xingshi"]?.seasonText == "春节前后（1月22日–2月21日）", "wardrobe: 醒狮 at 春节 2027: \(c["xingshi"]?.seasonText ?? "-")")
    c = cards(input(), lateFeb)
    check(c["xingshi"]?.wearable == false && c["xingshi"]?.seasonText == "春节前后（1月11日–2月10日）", "wardrobe: after 春节 → next year's window (2028)")
    c = cards(input(pinned: "xmastree"), jul)
    check(c["xmastree"]?.wearable == true && c["xmastree"]?.pinned == true && c["xmastree"]?.badges.contains("已固定") == true,
          "wardrobe: the pinned seasonal outfit stays wearable out of season (like 选择造型)")
    check(Wardrobe.seasonText(.springFestival, from: day(2036, 6, 1), calendar: cal) == "春节前后", "wardrobe: year missing from the table → 春节前后")

    // pin / 自动换装 interplay
    let free = input(), pinned = input(current: "bear", pinned: "bear")
    check(free.autoRotate && !pinned.autoRotate, "wardrobe: 自动换装 on ⇔ nothing pinned")
    check(Wardrobe.effect(of: .wear("bear"), free, on: dec, calendar: cal) == WardrobeEffect(wear: "bear"), "wardrobe: click wears, no pin change")
    check(Wardrobe.effect(of: .wear("classic"), pinned, on: dec, calendar: cal) == WardrobeEffect(wear: "classic", pin: .some("classic")), "wardrobe: click while pinned moves the pin")
    check(Wardrobe.effect(of: .wear("classic"), free, on: dec, calendar: cal) == .none && Wardrobe.effect(of: .wear("nope"), free, on: dec, calendar: cal) == .none, "wardrobe: current / unknown → nothing")
    check(Wardrobe.effect(of: .pin("frog"), free, on: dec, calendar: cal) == WardrobeEffect(wear: "frog", pin: .some("frog")), "wardrobe: 固定这套 on another card wears + pins")
    check(Wardrobe.effect(of: .pin("classic"), free, on: dec, calendar: cal) == WardrobeEffect(pin: .some("classic")), "wardrobe: 固定这套 on the current card only pins")
    check(Wardrobe.effect(of: .pin("bear"), pinned, on: dec, calendar: cal) == .none, "wardrobe: pinning the pinned one is a no-op")
    check(Wardrobe.effect(of: .unpin, pinned, on: dec, calendar: cal) == WardrobeEffect(pin: .some(nil)) && Wardrobe.effect(of: .unpin, free, on: dec, calendar: cal) == .none, "wardrobe: 取消固定")
    check(Wardrobe.effect(of: .setAutoRotate(true), pinned, on: dec, calendar: cal) == WardrobeEffect(pin: .some(nil)), "wardrobe: 自动换装 on = unpin")
    check(Wardrobe.effect(of: .setAutoRotate(false), free, on: dec, calendar: cal) == WardrobeEffect(pin: .some("classic")), "wardrobe: 自动换装 off = pin what is worn")
    check(Wardrobe.effect(of: .setAutoRotate(false), pinned, on: dec, calendar: cal) == .none && Wardrobe.effect(of: .setAutoRotate(true), free, on: dec, calendar: cal) == .none, "wardrobe: toggles to the same state do nothing")

    check(Wardrobe.effect(of: .wear("xmastree"), free, on: jul, calendar: cal) == .none && Wardrobe.effect(of: .pin("santa"), free, on: jul, calendar: cal) == .none,
          "wardrobe: an out-of-season outfit can't be worn or pinned from the wardrobe")
    check(Wardrobe.effect(of: .wear("classic"), input(current: "xmastree", pinned: "xmastree"), on: jul, calendar: cal) == WardrobeEffect(wear: "classic", pin: .some("classic")),
          "wardrobe: leaving a pinned out-of-season outfit is fine")
    check(Wardrobe.effect(of: .wear("trialhat"), free, on: jul, calendar: cal) == WardrobeEffect(wear: "trialhat"), "wardrobe: a trial outfit is never season-locked")

    // 「不想自动换到它」
    check(Wardrobe.effect(of: .setExcluded("bear", true), free, on: dec, calendar: cal) == WardrobeEffect(excluded: ["bear"]), "wardrobe: exclude")
    check(Wardrobe.effect(of: .setExcluded("bear", false), input(excluded: ["bear", "frog"]), on: dec, calendar: cal) == WardrobeEffect(excluded: ["frog"]), "wardrobe: include again")
    check(Wardrobe.effect(of: .setExcluded("trialhat", true), free, on: dec, calendar: cal) == .none, "wardrobe: trial outfits can't be excluded")
    check(cards(input(excluded: ["bear"]), dec)["bear"]?.badges == ["不自动换"], "wardrobe: 不自动换 badge")
    check(OutfitRules.rotationPool(["a", "b", "c"], excluding: ["b"]) == ["a", "c"], "rotation pool: skips excluded")
    check(OutfitRules.rotationPool(["a", "b"], excluding: ["a", "b"]) == ["a", "b"], "rotation pool: excluding everything = no preference")
    var rng = SeededRNG(seed: 7)
    for _ in 0..<50 {
        let o = OutfitRules.next(after: "a", outfits: OutfitRules.rotationPool(["a", "b", "c", "d"], excluding: ["c", "d"]), seasons: [:], on: dec, calendar: cal, using: &rng)
        if o != "b" { check(false, "rotation never picks an excluded outfit (got \(o ?? "nil"))"); break }
    }
    check(OutfitRules.launchOutfit(OutfitRules.rotationPool(["classic", "bear", "xmastree"], excluding: ["xmastree"]), seasons: seasons, on: dec, calendar: cal) == "classic",
          "launch: an excluded in-season outfit is not put on automatically")
    check(Wardrobe.canRandomize(free, on: dec, calendar: cal), "wardrobe: 随机换一套 possible")
    check(!Wardrobe.canRandomize(WardrobeInput(outfits: ["a", "b"], current: "a", excluded: ["b"]), on: dec, calendar: cal),
          "wardrobe: 随机换一套 off when the only other outfit is excluded")
    check(!Wardrobe.canRandomize(WardrobeInput(outfits: ["a", "xmastree"], seasons: seasons, current: "a"), on: jul, calendar: cal),
          "wardrobe: 随机换一套 off when the only other outfit is out of season")

    // persistence per profile
    let profile = "test-wardrobe-\(UUID().uuidString.prefix(8))"
    let store = ConfigStore(profile: profile)
    check(store.outfitRotationExcluded(for: .lulu).isEmpty, "exclusions: none by default")
    store.setOutfitRotationExcluded(["bear", "panda"], for: .lulu)
    store.setOutfitRotationExcluded(["lace"], for: .lumei)
    check(store.outfitRotationExcluded(for: .lulu) == ["bear", "panda"] && store.outfitRotationExcluded(for: .lumei) == ["lace"], "exclusions: per character")
    check((store.defaults.dictionary(forKey: "outfitRotationExclude") as? [String: [String]])?["lulu"] == ["bear", "panda"], "exclusions: stored sorted under outfitRotationExclude")
    store.setOutfitRotationExcluded([], for: .lulu)
    check(store.outfitRotationExcluded(for: .lulu).isEmpty && store.outfitRotationExcluded(for: .lumei) == ["lace"], "exclusions: clearing one character keeps the other")
    check(ConfigStore(profile: profile + "-other").outfitRotationExcluded(for: .lumei).isEmpty, "exclusions: per profile")
    UserDefaults().removePersistentDomain(forName: "lulupet." + profile)
    UserDefaults().removePersistentDomain(forName: "lulupet." + profile + "-other")

    // keyboard navigation
    let rows = Wardrobe.rows(s, columns: 2)
    check(rows == [["classic", "bear"], ["frog"], ["xingshi", "xmastree"], ["santa"], ["trialhat"]], "wardrobe: rows per section — \(rows)")
    check(Wardrobe.move(from: nil, by: .down, rows: rows) == "classic", "nav: no focus → first card")
    check(Wardrobe.move(from: "bear", by: .down, rows: rows) == "frog", "nav: down to a shorter row → its last card")
    check(Wardrobe.move(from: "frog", by: .down, rows: rows) == "xingshi", "nav: down crosses into the next section")
    check(Wardrobe.move(from: "xmastree", by: .up, rows: rows) == "frog", "nav: up")
    check(Wardrobe.move(from: "bear", by: .right, rows: rows) == "frog" && Wardrobe.move(from: "frog", by: .left, rows: rows) == "bear", "nav: left / right wrap rows")
    check(Wardrobe.move(from: "classic", by: .up, rows: rows) == "classic" && Wardrobe.move(from: "trialhat", by: .down, rows: rows) == "trialhat"
          && Wardrobe.move(from: "trialhat", by: .right, rows: rows) == "trialhat", "nav: stops at the edges")

    // shipped data: `since` and thumbnails for every outfit
    let res = resourcesRoot().appendingPathComponent("Sprites")
    let cat = SpriteCatalog(root: res)
    for ch in [Role.lulu, .lumei] {
        let all = cat.outfits(for: ch), sinceMap = cat.since(for: ch)
        let missing = all.filter { cat.thumbnailURL(ch, outfit: $0) == nil }
        check(missing.isEmpty, "wardrobe: every \(ch.rawValue) outfit has a thumbnail (missing \(missing))")
        check(Wardrobe.newestSince(sinceMap, among: all) == AppVersion("0.28"), "wardrobe: \(ch.rawValue) newest outfits are v0.28's")
        let thumbs = (try? Data(contentsOf: res.deletingLastPathComponent().appendingPathComponent("OutfitThumbs/\(ch.rawValue)/thumbs.json")))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: [String: Int]] } ?? [:]
        check(Set(thumbs.keys) == Set(all) && thumbs.values.allSatisfy { $0["h"] == 160 || ($0["w"] ?? 0) == 200 },
              "wardrobe: \(ch.rawValue) thumbs.json lists every outfit at 160 px tall")
    }
    check(cat.since(for: .lulu).count == 18 && cat.since(for: .lumei).count == 7, "wardrobe: 25 outfits marked since 0.28 (18 噜噜 + 7 噜妹)")
    check(cat.since(for: .lulu)["santa"] == "0.28" && cat.since(for: .lulu)["classic"] == nil, "wardrobe: since per outfit")
    check(cat.thumbnailURL(.lulu, outfit: "../x") == nil, "wardrobe: thumbnail path stays inside OutfitThumbs")
}

/// Deterministic generator for the rotation checks.
private struct SeededRNG: RandomNumberGenerator {
    var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}
