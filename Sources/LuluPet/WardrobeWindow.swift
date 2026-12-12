import AppKit
import ImageIO
import LuluCore
import SwiftUI

// v0.30 👗 造型衣橱: every outfit of my character as a picture card. 🍊 → 选择造型 → 「打开造型衣橱…」 and 设置 → 通用 →
// 造型. The rules (sections, badges, seasons, what each action does) are LuluCore `Wardrobe`; AppDelegate does the wearing
// (`performWardrobe`, the same path as 选择造型) and calls `reload()` whenever the outfit, the pin or the exclusions change.
// Thumbnails are built at build time (Resources/OutfitThumbs, tools/build_outfit_thumbs.py); only the hovered card plays
// its idle clip, decoded on hover.

@MainActor
final class WardrobeModel: ObservableObject {
    @Published private(set) var character: Role?
    @Published private(set) var input: WardrobeInput?
    @Published private(set) var sections: [(WardrobeSection, [WardrobeCard])] = []
    @Published private(set) var today = Date()
    @Published private(set) var hovered: String?
    /// Set to move the keyboard focus to a card (the view picks it up and clears it).
    @Published var focusRequest: String?

    let preview = ClipPreview()
    private let sprites: SpriteCatalog
    private let state: () -> (character: Role, input: WardrobeInput, today: Date)?
    private let perform: (WardrobeIntent) -> Void
    private let randomizeAction: () -> Void
    private var thumbs: [String: NSImage] = [:]

    /// Five cards per row (the keyboard navigation uses the same number).
    static let columns = 5

    init(sprites: SpriteCatalog, state: @escaping () -> (character: Role, input: WardrobeInput, today: Date)?,
         perform: @escaping (WardrobeIntent) -> Void, randomize: @escaping () -> Void) {
        self.sprites = sprites; self.state = state; self.perform = perform; self.randomizeAction = randomize
        reload()
        focusRequest = input?.current
    }

    func reload() {
        guard let s = state() else { character = nil; input = nil; sections = []; return }
        if s.character != character { thumbs = [:]; preview.stop() }
        character = s.character
        input = s.input
        today = s.today
        sections = Wardrobe.sections(s.input, on: s.today)
    }

    var cards: [WardrobeCard] { sections.flatMap(\.1) }
    var rows: [[String]] { Wardrobe.rows(sections, columns: Self.columns) }
    var current: WardrobeCard? { cards.first(where: \.current) }
    var autoRotate: Bool { input?.autoRotate ?? true }
    var canRandomize: Bool { input.map { Wardrobe.canRandomize($0, on: today) } ?? false }
    var petName: String { character?.displayName ?? "" }

    /// For logs: "噜噜, 29 outfits (日常 27, 节日限定 2), current classic, pinned -, excluded -".
    var logLine: String {
        guard let character, let input else { return "no pet" }
        return "\(character.displayName), \(input.outfits.count) outfits ("
            + sections.map { "\($0.0.title) \($0.1.count)" }.joined(separator: ", ")
            + "), current \(input.current ?? "-"), pinned \(input.pinned ?? "-"), excluded \(input.excluded.sorted().joined(separator: ",").nilIfEmpty ?? "-")"
    }

    func thumbnail(_ name: String) -> NSImage? {
        if let t = thumbs[name] { return t }
        guard let character else { return nil }
        let img: NSImage?
        if let url = sprites.thumbnailURL(character, outfit: name) {
            img = NSImage(contentsOf: url)
        } else if let url = sprites.clip(character, outfit: name, action: .idle)?.frames.first {
            img = ClipPreview.decode(url, maxPixels: 240).map { NSImage(cgImage: $0, size: NSSize(width: $0.width, height: $0.height)) }
        } else {
            img = nil
        }
        thumbs[name] = img
        return img
    }

    func wear(_ card: WardrobeCard) {
        guard card.wearable else { NSSound.beep(); return }
        perform(.wear(card.name))
    }
    func pin(_ card: WardrobeCard) {
        guard card.wearable else { NSSound.beep(); return }
        perform(.pin(card.name))
    }
    func unpin() { perform(.unpin) }
    func setAutoRotate(_ on: Bool) { perform(.setAutoRotate(on)) }
    func setExcluded(_ card: WardrobeCard, _ on: Bool) { perform(.setExcluded(card.name, on)) }
    func randomize() { randomizeAction() }

    /// Only the hovered card animates (and none with 减少动态效果 on).
    func hover(_ name: String, _ inside: Bool) {
        if inside {
            hovered = name
            guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, let character else { return }
            preview.play(name, clip: sprites.clip(character, outfit: name, action: .idle))
        } else if hovered == name {
            hovered = nil
            preview.stop()
        }
    }

    func windowClosed() {
        hovered = nil
        preview.stop()
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// The hovered card's idle clip: decoded off the main thread (frames cropped to the clip's opaque area, so it lines up
/// with the cropped thumbnail), then stepped by a timer at the clip's own delays. One clip at a time; the last few
/// decoded clips are kept.
@MainActor
final class ClipPreview: ObservableObject {
    @Published private(set) var owner: String?
    @Published private(set) var image: NSImage?

    private var frames: [NSImage] = []
    private var delays: [Double] = []
    private var index = 0
    private var timer: Timer?
    private var token = 0
    private var cache: [String: (frames: [NSImage], delays: [Double])] = [:]
    private var cacheOrder: [String] = []
    private static let cacheSize = 4

    func play(_ name: String, clip: SpriteClip?) {
        stop()
        guard let clip, !clip.frames.isEmpty else { return }
        token += 1
        let t = token
        if let hit = cache[name] { start(name, hit.frames, hit.delays); return }
        let urls = clip.frames, delays = clip.delays
        Task.detached(priority: .userInitiated) {
            let cgs = urls.compactMap { ClipPreview.decode($0, maxPixels: 320) }
            let box = ClipPreview.opaqueUnion(cgs)
            let cropped = cgs.map { cg in box.flatMap { cg.cropping(to: $0) } ?? cg }
            await MainActor.run { [weak self] in
                guard let self else { return }
                let images = cropped.map { NSImage(cgImage: $0, size: NSSize(width: $0.width, height: $0.height)) }
                self.remember(name, images, delays)
                guard self.token == t, !images.isEmpty else { return }
                self.start(name, images, delays)
            }
        }
    }

    func stop() {
        token += 1
        timer?.invalidate()
        timer = nil
        owner = nil
        image = nil
    }

    private func start(_ name: String, _ frames: [NSImage], _ delays: [Double]) {
        self.frames = frames
        self.delays = delays
        index = 0
        owner = name
        NSLog("[lulu] wardrobe: preview %@ (%ld frames)", name, frames.count)
        image = frames.first
        schedule()
    }

    private func schedule() {
        guard owner != nil, !frames.isEmpty else { return }
        let d = max(0.04, index < delays.count ? delays[index] : 0.1)
        let t = Timer(timeInterval: d, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.owner != nil else { return }
                self.index = (self.index + 1) % self.frames.count
                self.image = self.frames[self.index]
                self.schedule()
            }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func remember(_ name: String, _ frames: [NSImage], _ delays: [Double]) {
        cache[name] = (frames, delays)
        cacheOrder.removeAll { $0 == name }
        cacheOrder.append(name)
        while cacheOrder.count > Self.cacheSize { cache[cacheOrder.removeFirst()] = nil }
    }

    nonisolated static func decode(_ url: URL, maxPixels: Int) -> CGImage? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(src, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                                           kCGImageSourceThumbnailMaxPixelSize: maxPixels,
                                                           kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary)
    }

    /// The union of the frames' opaque areas (alpha > 8), in image coordinates (top-left origin); nil = all clear.
    nonisolated static func opaqueUnion(_ images: [CGImage]) -> CGRect? {
        var box: CGRect?
        for img in images {
            let w = img.width, h = img.height
            guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue), let data = ctx.data else { continue }
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
            let p = data.bindMemory(to: UInt8.self, capacity: w * h)
            var minX = w, minY = h, maxX = -1, maxY = -1
            for y in 0..<h {
                let row = p + y * w
                for x in 0..<w where row[x] > 8 {
                    if x < minX { minX = x }
                    if x > maxX { maxX = x }
                    if y < minY { minY = y }
                    if y > maxY { maxY = y }
                }
            }
            guard maxX >= 0 else { continue }
            // The bitmap's rows run top to bottom in memory, as `cropping(to:)` expects.
            let r = CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
            box = box.map { $0.union(r) } ?? r
        }
        return box
    }
}

final class WardrobeWindow: NSWindow {
    let model: WardrobeModel
    static let size = NSSize(width: 700, height: 640)

    init(model: WardrobeModel) {
        self.model = model
        super.init(contentRect: NSRect(origin: .zero, size: Self.size), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        title = "噜噜桌宠 · " + Wardrobe.title
        isReleasedWhenClosed = false
        setLuluLevel(.normal)
        contentView = NSHostingView(rootView: WardrobeView(model: model, preview: model.preview))
        setContentSize(Self.size)
        center()
    }

    func show() {
        if Offscreen.enabled { orderFront(nil); return }
        DockPresence.shared.acquire("wardrobe")
        NSApp.activate()
        makeKeyAndOrderFront(nil)
    }

    override func close() {
        super.close()
        model.windowClosed()
        DockPresence.shared.release("wardrobe")
    }
}

private enum WardrobeStyle {
    static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)
    static let festive = Color(red: 0.82, green: 0.25, blue: 0.22)
    static let fresh = Color(red: 0.30, green: 0.62, blue: 0.36)
    static let cardWidth: CGFloat = 122
    static let imageHeight: CGFloat = 88
    static let spacing: CGFloat = 12
}

private struct WardrobeView: View {
    @ObservedObject var model: WardrobeModel
    @ObservedObject var preview: ClipPreview
    @FocusState private var focus: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 12)
            Divider()
            if model.sections.isEmpty {
                empty
            } else {
                grid
            }
            Divider()
            footer.padding(.horizontal, 20).padding(.vertical, 10)
        }
        .frame(width: WardrobeWindow.size.width, height: WardrobeWindow.size.height)
        .tint(WardrobeStyle.accent)
        .onAppear(perform: takeFocusRequest)
        .onChange(of: model.focusRequest) { _, _ in takeFocusRequest() }
    }

    private func takeFocusRequest() {
        guard let f = model.focusRequest else { return }
        DispatchQueue.main.async { focus = f; model.focusRequest = nil }
    }

    // MARK: header

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                Text("👗").font(.system(size: 28)).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Wardrobe.title).font(.system(size: 18, weight: .bold, design: .rounded))
                        .accessibilityAddTraits(.isHeader)
                    Text(subtitle).font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button { model.randomize() } label: { Label("随机换一套", systemImage: "dice") }
                    .disabled(!model.canRandomize)
                    .help("从会自动换到的造型里随机挑一套")
            }
            HStack(spacing: 12) {
                Toggle(isOn: Binding(get: { model.autoRotate }, set: { model.setAutoRotate($0) })) {
                    Text("自动换装（每 30 分钟）").font(.system(size: 13, weight: .semibold, design: .rounded))
                }
                .toggleStyle(.switch)
                .controlSize(.small)
                Text(rotationNote).font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let c = model.current {
                    if c.pinned {
                        Button { model.unpin() } label: { Label("取消固定", systemImage: "pin.slash") }.controlSize(.small)
                    } else {
                        Button { model.pin(c) } label: { Label("固定这套", systemImage: "pin") }.controlSize(.small)
                            .help("一直穿「\(c.title)」，不再自动换")
                    }
                }
            }
        }
    }

    private var subtitle: String {
        let n = model.input?.outfits.count ?? 0
        let now = model.current.map { "，正在穿「\($0.title)」" } ?? ""
        return "\(model.petName) 一共有 \(n) 套造型\(now)。点一下就换上，TA 那边也会看到。"
    }

    private var rotationNote: String {
        if let c = model.current, c.pinned { return "已固定「\(c.title)」，不会自动换" }
        let skipped = model.cards.filter(\.excluded).count
        return skipped > 0 ? "会跳过 \(skipped) 套标了「不自动换」的" : "节日期间会更常换到节日造型"
    }

    // MARK: grid

    private var grid: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(model.sections, id: \.0) { section, cards in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("\(section.title)（\(cards.count)）")
                                    .font(.system(size: 13, weight: .bold, design: .rounded))
                                    .accessibilityAddTraits(.isHeader)
                                if let caption = section.caption {
                                    Text(caption).font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                                }
                            }
                            LazyVGrid(columns: Array(repeating: GridItem(.fixed(WardrobeStyle.cardWidth), spacing: WardrobeStyle.spacing),
                                                     count: WardrobeModel.columns),
                                      alignment: .leading, spacing: WardrobeStyle.spacing) {
                                ForEach(cards) { card in
                                    CardView(card: card, thumb: model.thumbnail(card.name),
                                             live: preview.owner == card.name ? preview.image : nil,
                                             focused: focus == card.name, model: model)
                                        .id(card.name)
                                        .focusable()
                                        .focused($focus, equals: card.name)
                                        .focusEffectDisabled()
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 14)
            }
            .onChange(of: focus) { _, f in
                if let f { withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(f) } }
            }
            .onAppear {
                // Open on the outfit being worn (it may be down in 节日限定), or on a requested card.
                if let c = model.focusRequest ?? model.current?.name { DispatchQueue.main.async { proxy.scrollTo(c, anchor: .center) } }
            }
            .onChange(of: model.focusRequest) { _, f in
                if let f { proxy.scrollTo(f, anchor: .center) }
            }
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow, .return, .space, "p"]) { press in
                handleKey(press.key)
            }
        }
    }

    private func handleKey(_ key: KeyEquivalent) -> KeyPress.Result {
        let move: Wardrobe.GridMove?
        switch key {
        case .leftArrow: move = .left
        case .rightArrow: move = .right
        case .upArrow: move = .up
        case .downArrow: move = .down
        default: move = nil
        }
        if let move {
            focus = Wardrobe.move(from: focus, by: move, rows: model.rows)
            return .handled
        }
        guard let f = focus, let card = model.cards.first(where: { $0.name == f }) else { return .ignored }
        if key == "p" { card.pinned ? model.unpin() : model.pin(card) } else { model.wear(card) }
        return .handled
    }

    private var empty: some View {
        VStack(spacing: 8) {
            Spacer()
            Text("还没有设置桌宠").font(.system(size: 14, weight: .semibold, design: .rounded))
            Text("设置好以后，这里会列出 TA 所有的造型").font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    private var footer: some View {
        Text("点一下换上 · 「⋯」或右键：固定这套 / 不想自动换到它 · 方向键选择，回车换上，P 固定")
            .font(.system(size: 11, design: .rounded))
            .foregroundStyle(.secondary)
    }
}

private struct CardView: View {
    let card: WardrobeCard
    let thumb: NSImage?
    /// The playing idle frame while this card is hovered.
    let live: NSImage?
    let focused: Bool
    let model: WardrobeModel
    @State private var hovering = false

    var body: some View {
        VStack(spacing: 6) {
            picture
            Text(card.title)
                .font(.system(size: 12, weight: card.current ? .bold : .medium, design: .rounded))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            badges
        }
        .padding(.horizontal, 6)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .frame(width: WardrobeStyle.cardWidth, height: 172, alignment: .top)
        .background(RoundedRectangle(cornerRadius: 12).fill(background))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(border, lineWidth: card.current || focused ? 2 : 1))
        .overlay(alignment: .topTrailing) { menu.padding(4) }
        .contentShape(RoundedRectangle(cornerRadius: 12))
        .onTapGesture { model.wear(card) }
        .onHover { inside in
            hovering = inside
            model.hover(card.name, inside)
        }
        .contextMenu { actions }
        .help(card.unavailableReason ?? (card.current ? "正在穿" : "点一下换上「\(card.title)」"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(card.accessibilityLabel)
        .accessibilityHint(card.wearable ? (card.current ? "正在穿" : "换上这套") : "")
        .accessibilityAddTraits(card.current ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { model.wear(card) }
        .accessibilityAction(named: card.pinned ? "取消固定" : "固定这套") { card.pinned ? model.unpin() : model.pin(card) }
        .accessibilityAction(named: card.excluded ? "可以自动换到它" : "不想自动换到它") { model.setExcluded(card, !card.excluded) }
    }

    private var background: Color {
        if card.current { return WardrobeStyle.accent.opacity(0.14) }
        if hovering && card.wearable { return Color.primary.opacity(0.07) }
        return Color(nsColor: .controlBackgroundColor)
    }

    private var border: Color {
        if card.current { return WardrobeStyle.accent }
        if focused { return Color(nsColor: .keyboardFocusIndicatorColor) }
        return Color.primary.opacity(0.12)
    }

    private var picture: some View {
        ZStack {
            if let img = live ?? thumb {
                Image(nsImage: img).resizable().interpolation(.high).scaledToFit()
            } else {
                Image(systemName: "tshirt").font(.system(size: 30)).foregroundStyle(.tertiary)
            }
        }
        .frame(width: WardrobeStyle.cardWidth - 20, height: WardrobeStyle.imageHeight)
        .saturation(card.wearable ? 1 : 0.15)
        .opacity(card.wearable ? 1 : 0.55)
    }

    @ViewBuilder private var badges: some View {
        if let reason = card.unavailableReason {
            Text(reason)
                .font(.system(size: 10, weight: .semibold, design: .rounded))
                .foregroundStyle(WardrobeStyle.festive)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            FlowBadges(card: card)
        }
    }

    private var menu: some View {
        Menu { actions } label: {
            Image(systemName: "ellipsis.circle").font(.system(size: 13)).foregroundStyle(.secondary)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .opacity(hovering || focused ? 1 : 0.45)
        .accessibilityHidden(true)   // the card itself carries these actions for VoiceOver
    }

    @ViewBuilder private var actions: some View {
        Button(card.current ? "正在穿" : "换上「\(card.title)」") { model.wear(card) }
            .disabled(card.current || !card.wearable)
        if card.pinned {
            Button("取消固定") { model.unpin() }
        } else {
            Button("固定这套（不再自动换）") { model.pin(card) }.disabled(!card.wearable)
        }
        if card.canExclude {
            Divider()
            Toggle("不想自动换到它", isOn: Binding(get: { card.excluded }, set: { model.setExcluded(card, $0) }))
        }
    }
}

/// The card's badges, wrapped onto at most two lines.
private struct FlowBadges: View {
    let card: WardrobeCard

    var body: some View {
        let items = badgeItems
        VStack(spacing: 3) {
            ForEach(Array(lines(items).enumerated()), id: \.offset) { _, line in
                HStack(spacing: 3) {
                    ForEach(line, id: \.text) { b in
                        Text(b.text)
                            .font(.system(size: 10, weight: .semibold, design: .rounded))
                            .lineLimit(1)
                            .padding(.horizontal, 5).padding(.vertical, 1.5)
                            .foregroundStyle(b.filled ? Color.white : b.color)
                            .background(Capsule().fill(b.filled ? b.color : b.color.opacity(0.14)))
                    }
                }
            }
        }
    }

    private struct Badge { var text: String; var color: Color; var filled: Bool }

    private var badgeItems: [Badge] {
        var b: [Badge] = []
        if card.current { b.append(Badge(text: "当前", color: WardrobeStyle.accent, filled: true)) }
        if card.pinned { b.append(Badge(text: "已固定", color: WardrobeStyle.accent, filled: false)) }
        if card.section == .seasonal {
            // A short season ("12 月") shares the 节日限定 badge; a long one (春节 dates) gets its own line.
            if let t = card.seasonText, t.count <= 5 {
                b.append(Badge(text: "节日限定 · " + t, color: WardrobeStyle.festive, filled: false))
            } else {
                b.append(Badge(text: "节日限定", color: WardrobeStyle.festive, filled: false))
                if let t = card.seasonText { b.append(Badge(text: t, color: WardrobeStyle.festive, filled: false)) }
            }
        }
        if card.isNew { b.append(Badge(text: "新", color: WardrobeStyle.fresh, filled: true)) }
        if card.excluded { b.append(Badge(text: "不自动换", color: .secondary, filled: false)) }
        return b
    }

    /// Greedy wrap by an estimated width (10 pt per CJK character, 6 per other, plus the capsule padding).
    private func lines(_ items: [Badge]) -> [[Badge]] {
        let maxWidth = WardrobeStyle.cardWidth - 12
        var out: [[Badge]] = [], line: [Badge] = [], used: CGFloat = 0
        for b in items {
            let w = b.text.reduce(CGFloat(11)) { $0 + ($1.isASCII ? 6 : 10) }
            if !line.isEmpty, used + 3 + w > maxWidth { out.append(line); line = []; used = 0 }
            line.append(b)
            used += (line.count > 1 ? 3 : 0) + w
        }
        if !line.isEmpty { out.append(line) }
        return Array(out.prefix(2))
    }
}
