import Foundation

// v0.30 👗 造型衣橱: the rules behind the Mac wardrobe window (cards, sections, badges, seasonal availability, and
// what a click / pin / 自动换装 / 「不想自动换到它」 does). The window (LuluPet WardrobeWindow) only draws them.

/// A section of the wardrobe, in display order.
public enum WardrobeSection: String, Sendable, CaseIterable {
    case daily, seasonal, trial

    public var title: String {
        switch self {
        case .daily: return "日常"
        case .seasonal: return "节日限定"
        case .trial: return "试玩造型"
        }
    }

    /// The line under the section title (nil = none).
    public var caption: String? {
        switch self {
        case .daily: return nil
        case .seasonal: return "只在节日期间穿，那几天会更常换到它"
        case .trial: return "还在试穿的造型：不会自动换到，想穿就点一下"
        }
    }
}

/// One card of the wardrobe.
public struct WardrobeCard: Equatable, Sendable, Identifiable {
    public var id: String { name }
    public var name: String
    /// outfits.json `label` ("圣诞树"), else the outfit name.
    public var title: String
    public var section: WardrobeSection
    /// Being worn right now.
    public var current: Bool
    /// The pinned outfit (「已固定」: the rotation is off and this is what the pet keeps wearing).
    public var pinned: Bool
    /// Seasonal outfit: its season (nil for an everyday or trial outfit, or a season this version doesn't know).
    public var season: OutfitSeason?
    /// When a seasonal outfit can be worn: "12 月", "春节前后（1月22日–2月21日）".
    public var seasonText: String?
    /// 「新」: added in the newest version that added outfits (outfits.json `since`).
    public var isNew: Bool
    /// 「不想自动换到它」: the rotation / 随机换一套 / launch choice skip it (choosing it here still wears it).
    public var excluded: Bool
    /// Whether a click wears it (a seasonal outfit out of season cannot be chosen, unless it is the pinned one).
    public var wearable: Bool
    /// Why it cannot be worn now ("12 月才能穿"); nil when `wearable`.
    public var unavailableReason: String?

    public init(name: String, title: String, section: WardrobeSection, current: Bool = false, pinned: Bool = false,
                season: OutfitSeason? = nil, seasonText: String? = nil, isNew: Bool = false, excluded: Bool = false,
                wearable: Bool = true, unavailableReason: String? = nil) {
        self.name = name; self.title = title; self.section = section; self.current = current; self.pinned = pinned
        self.season = season; self.seasonText = seasonText; self.isNew = isNew; self.excluded = excluded
        self.wearable = wearable; self.unavailableReason = unavailableReason
    }

    /// Badge texts, in display order: 当前, 已固定, 节日限定 · 12 月, 新, 不自动换.
    public var badges: [String] {
        var b: [String] = []
        if current { b.append("当前") }
        if pinned { b.append("已固定") }
        if section == .seasonal { b.append(seasonText.map { "节日限定 · \($0)" } ?? "节日限定") }
        if isNew { b.append("新") }
        if excluded { b.append("不自动换") }
        return b
    }

    /// Whether 「不想自动换到它」 applies (trial outfits are never picked automatically anyway).
    public var canExclude: Bool { section != .trial }

    /// VoiceOver: "圣诞树，节日限定 · 12 月，当前" / "圣诞老人，不能穿：12 月才能穿".
    public var accessibilityLabel: String {
        ([title] + badges + (unavailableReason.map { ["不能穿：\($0)"] } ?? [])).joined(separator: "，")
    }
}

/// The wardrobe's input (what the app knows about the character's outfits), and the cards built from it.
public struct WardrobeInput: Equatable, Sendable {
    /// Every outfit of the character, in preference order (`SpriteCatalog.outfits(for:)`).
    public var outfits: [String]
    public var labels: [String: String]
    public var seasons: [String: String]
    public var trials: Set<String>
    /// outfits.json `since` (outfit → version that added it).
    public var since: [String: String]
    public var current: String?
    public var pinned: String?
    public var excluded: Set<String>

    public init(outfits: [String], labels: [String: String] = [:], seasons: [String: String] = [:], trials: Set<String> = [],
                since: [String: String] = [:], current: String? = nil, pinned: String? = nil, excluded: Set<String> = []) {
        self.outfits = outfits; self.labels = labels; self.seasons = seasons; self.trials = trials; self.since = since
        self.current = current; self.pinned = pinned; self.excluded = excluded
    }

    /// 自动换装（每 30 分钟） is on exactly when nothing is pinned (pinning is how the rotation is turned off).
    public var autoRotate: Bool { pinned == nil }
}

/// What a wardrobe action does: the outfit to put on (nil = keep) and the new pin (`.some(nil)` = unpin, nil = keep).
public struct WardrobeEffect: Equatable, Sendable {
    public var wear: String?
    public var pin: String??
    public var excluded: Set<String>?

    public init(wear: String? = nil, pin: String?? = nil, excluded: Set<String>? = nil) {
        self.wear = wear; self.pin = pin; self.excluded = excluded
    }

    public static let none = WardrobeEffect()
}

public enum WardrobeIntent: Equatable, Sendable {
    /// Click on a card: put it on (when pinned, the pin moves along, like 选择造型 in the menu).
    case wear(String)
    /// 「固定这套」 on a card: put it on and pin it.
    case pin(String)
    /// 「取消固定」.
    case unpin
    /// 「自动换装（每 30 分钟）」: on = unpin; off = pin what is worn now.
    case setAutoRotate(Bool)
    /// 「不想自动换到它」 on / off.
    case setExcluded(String, Bool)
}

public enum Wardrobe {
    /// Window / menu title.
    public static let title = "造型衣橱"
    /// 🍊 → 选择造型 top row and the 设置 button.
    public static let openMenuTitle = "打开造型衣橱…"

    /// The cards by section (empty sections left out), each section in preference order.
    public static func sections(_ input: WardrobeInput, on date: Date, calendar: Calendar = OutfitSeason.calendar) -> [(WardrobeSection, [WardrobeCard])] {
        let newest = newestSince(input.since, among: input.outfits)
        let cards = input.outfits.map { o -> WardrobeCard in
            let trial = input.trials.contains(o)
            let season: OutfitSeason? = trial ? nil : input.seasons[o].flatMap(OutfitSeason.init(rawValue:))
            let seasonal = !trial && input.seasons[o] != nil
            let wearable = isWearable(o, input, on: date, calendar: calendar)
            return WardrobeCard(
                name: o, title: input.labels[o] ?? o,
                section: trial ? .trial : seasonal ? .seasonal : .daily,
                current: o == input.current, pinned: o == input.pinned,
                season: season,
                seasonText: season.map { seasonText($0, from: date, calendar: calendar) },
                isNew: newest != nil && input.since[o].flatMap(AppVersion.init) == newest,
                excluded: !trial && input.excluded.contains(o),
                wearable: wearable,
                unavailableReason: wearable ? nil : unavailableReason(season, from: date, calendar: calendar))
        }
        return WardrobeSection.allCases.compactMap { s in
            let c = cards.filter { $0.section == s }
            return c.isEmpty ? nil : (s, c)
        }
    }

    /// The newest `since` version among `outfits` (nil = none has one).
    public static func newestSince(_ since: [String: String], among outfits: [String]) -> AppVersion? {
        outfits.compactMap { since[$0].flatMap(AppVersion.init) }.max()
    }

    /// When the season is on, for the badge: "12 月" / "春节前后（1月22日–2月21日）" (this year's window, or next year's
    /// once this year's is over; just "春节前后" when the year is missing from `OutfitSeason.chineseNewYear`).
    public static func seasonText(_ season: OutfitSeason, from date: Date, calendar: Calendar = OutfitSeason.calendar) -> String {
        switch season {
        case .christmas:
            return "12 月"
        case .springFestival:
            guard let w = springFestivalWindow(from: date, calendar: calendar) else { return "春节前后" }
            return "春节前后（\(monthDay(w.start, calendar))–\(monthDay(w.end, calendar))）"
        }
    }

    /// Why a seasonal outfit cannot be chosen on `date`.
    public static func unavailableReason(_ season: OutfitSeason?, from date: Date, calendar: Calendar = OutfitSeason.calendar) -> String {
        switch season {
        case .christmas?:
            return "12 月才能穿"
        case .springFestival?:
            guard let w = springFestivalWindow(from: date, calendar: calendar) else { return "春节前后才能穿" }
            return "春节前后才能穿，\(monthDay(w.start, calendar))起"
        case nil:
            return "现在不能穿"
        }
    }

    /// This year's 春节 window (first and last day) if it has not ended yet on `date`, else next year's.
    public static func springFestivalWindow(from date: Date, calendar: Calendar = OutfitSeason.calendar) -> (start: Date, end: Date)? {
        guard let year = calendar.dateComponents([.year], from: date).year else { return nil }
        let today = calendar.startOfDay(for: date)
        for y in [year, year + 1] {
            guard let ny = OutfitSeason.chineseNewYear[y],
                  let day = calendar.date(from: DateComponents(year: y, month: ny.month, day: ny.day)),
                  let start = calendar.date(byAdding: .day, value: -OutfitSeason.springFestivalWindow, to: day),
                  let end = calendar.date(byAdding: .day, value: OutfitSeason.springFestivalWindow, to: day)
            else { continue }
            if end >= today { return (start, end) }
        }
        return nil
    }

    private static func monthDay(_ d: Date, _ calendar: Calendar) -> String {
        let c = calendar.dateComponents([.month, .day], from: d)
        return "\(c.month ?? 0)月\(c.day ?? 0)日"
    }

    /// Whether a card for `o` may be put on by hand on `date`: everyday and trial outfits always, a seasonal one in its
    /// season or when it is the pinned one (same rule as 选择造型, `OutfitChoice.list`).
    public static func isWearable(_ o: String, _ input: WardrobeInput, on date: Date, calendar: Calendar = OutfitSeason.calendar) -> Bool {
        guard input.outfits.contains(o) else { return false }
        if input.trials.contains(o) || input.seasons[o] == nil || o == input.pinned { return true }
        return OutfitRules.isInSeason(o, seasons: input.seasons, on: date, calendar: calendar)
    }

    /// What `intent` does given the wardrobe's state on `date` (a seasonal outfit out of season can't be worn or pinned).
    public static func effect(of intent: WardrobeIntent, _ input: WardrobeInput, on date: Date, calendar: Calendar = OutfitSeason.calendar) -> WardrobeEffect {
        switch intent {
        case .wear(let o):
            guard isWearable(o, input, on: date, calendar: calendar), o != input.current else { return .none }
            return WardrobeEffect(wear: o, pin: input.pinned == nil ? nil : .some(o))
        case .pin(let o):
            guard isWearable(o, input, on: date, calendar: calendar) else { return .none }
            return WardrobeEffect(wear: o == input.current ? nil : o, pin: input.pinned == o ? nil : .some(o))
        case .unpin, .setAutoRotate(true):
            return input.pinned == nil ? .none : WardrobeEffect(pin: .some(nil))
        case .setAutoRotate(false):
            guard input.pinned == nil, let c = input.current else { return .none }
            return WardrobeEffect(pin: .some(c))
        case .setExcluded(let o, let on):
            guard input.outfits.contains(o), !input.trials.contains(o), input.excluded.contains(o) != on else { return .none }
            var e = input.excluded
            if on { e.insert(o) } else { e.remove(o) }
            return WardrobeEffect(excluded: e)
        }
    }

    /// 「随机换一套」 is possible: some other outfit the rotation may pick.
    public static func canRandomize(_ input: WardrobeInput, on date: Date, calendar: Calendar = OutfitSeason.calendar) -> Bool {
        let pool = OutfitRules.rotationPool(OutfitIndex.regular(input.outfits, trials: input.trials), excluding: input.excluded)
        return OutfitRules.eligible(pool, seasons: input.seasons, on: date, calendar: calendar).contains { $0 != input.current }
    }

    /// Grid rows for keyboard navigation: each section's cards in rows of `columns` (a section starts a new row).
    public static func rows(_ sections: [(WardrobeSection, [WardrobeCard])], columns: Int) -> [[String]] {
        let n = max(columns, 1)
        return sections.flatMap { _, cards in
            stride(from: 0, to: cards.count, by: n).map { cards[$0..<min($0 + n, cards.count)].map(\.name) }
        }
    }

    /// Arrow-key navigation over `rows`: left / right walk the reading order (wrapping to the next / previous row),
    /// up / down go to the row above / below in the same column (the row's last card when it is shorter).
    /// Unknown `from` → the first card.
    public static func move(from name: String?, by key: GridMove, rows: [[String]]) -> String? {
        let flat = rows.flatMap { $0 }
        guard let first = flat.first else { return nil }
        guard let name, let r = rows.firstIndex(where: { $0.contains(name) }), let c = rows[r].firstIndex(of: name),
              let i = flat.firstIndex(of: name) else { return first }
        switch key {
        case .left: return flat[max(i - 1, 0)]
        case .right: return flat[min(i + 1, flat.count - 1)]
        case .up: return r > 0 ? rows[r - 1][min(c, rows[r - 1].count - 1)] : name
        case .down: return r + 1 < rows.count ? rows[r + 1][min(c, rows[r + 1].count - 1)] : name
        }
    }

    public enum GridMove: Sendable { case left, right, up, down }
}

extension OutfitRules {
    /// v0.30 「不想自动换到它」: what the rotation, 换个造型 / 随机换一套 and the launch choice pick from: `regular` without
    /// the `excluded` outfits — all of `regular` when that would leave nothing (excluding everything = no preference).
    public static func rotationPool(_ regular: [String], excluding excluded: Set<String>) -> [String] {
        let pool = regular.filter { !excluded.contains($0) }
        return pool.isEmpty ? regular : pool
    }
}

extension OutfitIndex {
    /// v0.30 outfits.json `since` (the version that added the outfit; the 造型衣橱 「新」 badge).
    public static func since(_ data: Data?) -> [String: String] {
        guard let data, let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
        var out: [String: String] = [:]
        for (outfit, v) in obj {
            if let s = (v as? [String: Any])?["since"] as? String, !s.isEmpty { out[outfit] = s }
        }
        return out
    }
}
