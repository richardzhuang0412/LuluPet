import AppKit
import LuluCore
import SwiftUI

// 噜噜客厅: a framed, opaque panel with its own background (the owner: 「不要做成透明背景…最好还是带个边框」), styled
// like design/group-mode/mock.html's room card: a bar (name, 开黑集合, S/M/L, collapse), the 集合 banner, the room
// (wall, warm floor, door, nickname pills in member colours), the emote bar, the compose row and the group record.
// One window; one layer (SpritePlayer + PlayGate) per pet — never N pet windows. Positions come from GroupController.

extension NSColor {
    convenience init(hex: String, alpha: CGFloat = 1) {
        var v: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&v)
        self.init(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: alpha)
    }
}

enum LoungeStyle {
    static let wall = NSColor(hex: "#fbf4ea")
    static let floor = NSColor(hex: "#e9d8c3")
    static let floorLine = NSColor(hex: "#d8c3aa")
    static let door = NSColor(hex: "#caa47f")
    static let doorEdge = NSColor(hex: "#b58b63")
    static let knob = NSColor(hex: "#f6d36b")
    static let ink = Color(red: 0x3b / 255, green: 0x2f / 255, blue: 0x25 / 255)
    static let muted = Color(red: 0x8a / 255, green: 0x7a / 255, blue: 0x6a / 255)
    static let orange = Color(red: 1, green: 0x9f / 255, blue: 0x43 / 255)
    static func member(_ c: Int) -> NSColor { NSColor(hex: GroupColors.hex[GroupColors.clamp(c)]) }
    static let barHeight: CGFloat = 38
    static let bannerHeight: CGFloat = 36
    static let emoteHeight: CGFloat = 42
    static let composeHeight: CGFloat = 42
    static let logHeight: CGFloat = 92
}

// MARK: - Model shared with the SwiftUI parts

@MainActor
final class LoungeModel: ObservableObject {
    struct Recipient: Identifiable, Hashable { var id: String; var nick: String }
    struct LogLine: Identifiable, Equatable {
        var id: String
        var nick: String
        var color: Int
        var text: String
        var time: String
        var system: Bool
        var former: Bool
        /// Mine, and it did not reach the server: 「没发出去 · 重发」.
        var unsent = false
        /// v0.26: the helper under it (first failed line of the session).
        var helper: UnsentHelpLine?
    }
    struct Banner: Equatable {
        var text: String
        var canAnswer: Bool
        var answer: GroupMessage.GatherAnswer?
        var coming: String
    }

    @Published var title = "🏠 客厅"
    @Published var who = ""
    @Published var size: RoomLayout.Size = .m
    @Published var banner: Banner?
    @Published var emoteBar = false
    @Published var recipients: [Recipient] = []
    @Published var to = ""   // "" = 大家
    @Published var draft = ""
    @Published var log: [LogLine] = []
    @Published var status: String?
    @Published var stickers: [Sticker] = []
    @Published var showStickers = false

    var stickerURL: (String) -> URL? = { _ in nil }
    var onGather: () -> Void = {}
    var onAnswer: (GroupMessage.GatherAnswer) -> Void = { _ in }
    var onSize: (RoomLayout.Size) -> Void = { _ in }
    var onCollapse: () -> Void = {}
    var onClose: () -> Void = {}
    var onSend: (String) -> Void = { _ in }
    var onSticker: (String) -> Void = { _ in }
    var onPoke: () -> Void = {}
    var onEmote: (String) -> Void = { _ in }
    var onResend: (String) -> Void = { _ in }

    /// The emote bar (relay/spec/group-room.json, same on every client).
    static let emotes: [(token: String, label: String, help: String)] = RoomEmote.all.map { ($0.emote, $0.emoji, $0.label) }
}

private struct LoungeTop: View {
    @ObservedObject var model: LoungeModel

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text(model.title).font(.system(size: 14, weight: .bold, design: .rounded)).foregroundStyle(LoungeStyle.ink).lineLimit(1)
                Text(model.who).font(.system(size: 12, design: .rounded)).foregroundStyle(LoungeStyle.muted).lineLimit(1)
                Spacer(minLength: 4)
                Button { model.onGather() } label: { Text("🎮 开黑集合").font(.system(size: 12, weight: .semibold, design: .rounded)) }
                    .buttonStyle(Pill(primary: true)).demoAnchor("lounge-gather")
                if model.size != .s {
                    HStack(spacing: 2) {
                        ForEach(RoomLayout.Size.allCases, id: \.self) { s in
                            Button(s.rawValue) { model.onSize(s) }.buttonStyle(Pill(selected: model.size == s, ghost: true))
                        }
                    }
                }
                Button("—") { model.onCollapse() }.buttonStyle(Pill(ghost: true)).help("收起").demoAnchor("lounge-collapse")
                Button("✕") { model.onClose() }.buttonStyle(Pill(ghost: true)).help("关上客厅")
            }
            .padding(.horizontal, 12)
            .frame(height: LoungeStyle.barHeight)
            .background(Color.white.opacity(0.55))
            if let b = model.banner {
                HStack(spacing: 8) {
                    Text(b.text).font(.system(size: 13, weight: .semibold, design: .rounded)).foregroundStyle(LoungeStyle.ink).lineLimit(1)
                    if !b.coming.isEmpty { Text(b.coming).font(.system(size: 12, design: .rounded)).foregroundStyle(LoungeStyle.muted).lineLimit(1) }
                    Spacer(minLength: 4)
                    if b.canAnswer {
                        answer("来了", .in, primary: true)
                        answer("等我 5 分钟", .later)
                        answer("这次不了", .out)
                    }
                }
                .padding(.horizontal, 12)
                .frame(height: LoungeStyle.bannerHeight)
                .background(Color(red: 1, green: 0xf3 / 255, blue: 0xd6 / 255))
            }
        }
        .background(Color(nsColor: LoungeStyle.wall))
        .ignoresSafeArea()   // full-size content view: no title-bar inset
    }

    private func answer(_ title: String, _ a: GroupMessage.GatherAnswer, primary: Bool = false) -> some View {
        Button { model.onAnswer(a) } label: { Text(title).font(.system(size: 12, weight: .semibold, design: .rounded)) }
            .buttonStyle(Pill(primary: primary, selected: model.banner?.answer == a))
            .demoAnchor("gather-\(a.rawValue)")
    }
}

private struct Pill: ButtonStyle {
    var primary = false
    var selected = false
    var ghost = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium, design: .rounded))
            .padding(.horizontal, ghost ? 6 : 10)
            .padding(.vertical, 4)
            .foregroundStyle(primary || selected ? Color.white : (ghost ? LoungeStyle.muted : LoungeStyle.ink))
            .background(Capsule().fill(selected ? LoungeStyle.ink : primary ? LoungeStyle.orange : ghost ? Color.clear : Color.white))
            .shadow(color: ghost ? .clear : .black.opacity(0.12), radius: 1.5, y: 1)
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

private struct LoungeBottom: View {
    @ObservedObject var model: LoungeModel
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if model.emoteBar {
                HStack(spacing: 6) {
                    Text("我的宠物：").font(.system(size: 12, design: .rounded)).foregroundStyle(LoungeStyle.muted)
                    ForEach(LoungeModel.emotes, id: \.token) { e in
                        Button(e.label) { model.onEmote(e.token) }.buttonStyle(.plain).font(.system(size: 20)).help(e.help)
                            .padding(.horizontal, 6).background(RoundedRectangle(cornerRadius: 8).fill(Color(red: 0.965, green: 0.937, blue: 0.9)))
                    }
                    Spacer()
                }
                .padding(.horizontal, 12).frame(height: LoungeStyle.emoteHeight).background(Color.white)
            }
            HStack(spacing: 6) {
                Text("发给").font(.system(size: 12, design: .rounded)).foregroundStyle(LoungeStyle.muted)
                Menu {
                    Button("大家") { model.to = "" }
                    ForEach(model.recipients) { r in Button("@\(r.nick)") { model.to = r.id } }
                } label: {
                    Text(model.to.isEmpty ? "大家" : "@" + (model.recipients.first { $0.id == model.to }?.nick ?? "?")).font(.system(size: 12, weight: .bold, design: .rounded))
                }
                .menuStyle(.borderlessButton).fixedSize()
                TextField("说点什么…（回车发送）", text: $model.draft)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13, design: .rounded))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Capsule().fill(Color.white)).overlay(Capsule().stroke(Color.black.opacity(0.12)))
                    .focused($focused)
                    .onSubmit { send() }
                Button("发送") { send() }.buttonStyle(Pill()).disabled(model.draft.trimmingCharacters(in: .whitespaces).isEmpty)
                Button("😀") { model.showStickers.toggle() }.buttonStyle(Pill()).help("表情")
                    .popover(isPresented: $model.showStickers) { stickerGrid }
                Button("👉") { model.onPoke() }.buttonStyle(Pill()).help("戳一下")
            }
            .padding(.horizontal, 12).frame(height: LoungeStyle.composeHeight).background(Color.white.opacity(0.55))
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(model.log) { line in
                            HStack(alignment: .firstTextBaseline, spacing: 5) {
                                Text(line.time).font(.system(size: 10, design: .rounded)).foregroundStyle(LoungeStyle.muted)
                                Text(line.nick).font(.system(size: 12, weight: .bold, design: .rounded))
                                    .foregroundStyle(line.former ? Color.gray : Color(nsColor: LoungeStyle.member(line.color)))
                                Text(line.text).font(.system(size: 12.5, design: .rounded))
                                    .foregroundStyle(line.system || line.former ? LoungeStyle.muted : LoungeStyle.ink).lineLimit(2)
                                if line.unsent {
                                    Button { model.onResend(line.id) } label: {
                                        Text("没发出去 · 重发").font(.system(size: 11.5, weight: .medium, design: .rounded)).underline()
                                            .foregroundStyle(Color(red: 0.84, green: 0.27, blue: 0.27))
                                    }
                                    .buttonStyle(.plain).help("再发一次")
                                    .layoutPriority(1)
                                }
                            }
                            .id(line.id)
                            if let h = line.helper {
                                (Text(h.text) + (h.link ? Text(UnsentHelp.busyLink).underline().foregroundColor(Color(red: 0.91, green: 0.54, blue: 0.29)) : Text("")))
                                    .font(.system(size: 11, design: .rounded)).foregroundStyle(LoungeStyle.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .padding(.horizontal, 8).padding(.vertical, 4)
                                    .background(RoundedRectangle(cornerRadius: 8).fill(Color(red: 1.0, green: 0.95, blue: 0.9)))
                                    .contentShape(Rectangle())
                                    .onTapGesture { if h.link { NSWorkspace.shared.open(UnsentHelp.helpURL) } }
                                    .help(h.link ? "打开帮助：怎么建自己的数据库" : "")
                            }
                        }
                        if let s = model.status { Text(s).font(.system(size: 12, design: .rounded)).foregroundStyle(.red) }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .onChange(of: model.log.last?.id) { _, id in if let id { proxy.scrollTo(id, anchor: .bottom) } }
                .onAppear { if let id = model.log.last?.id { proxy.scrollTo(id, anchor: .bottom) } }
            }
            .frame(height: LoungeStyle.logHeight)
            .clipped()
            .background(Color(red: 1, green: 0.992, blue: 0.976))
        }
        .ignoresSafeArea()
    }

    private var stickerGrid: some View {
        ScrollView {
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(52)), count: 6), spacing: 6) {
                ForEach(model.stickers) { s in
                    Button { model.onSticker(s.id); model.showStickers = false } label: {
                        VStack(spacing: 1) {
                            if let u = model.stickerURL(s.id), let img = NSImage(contentsOf: u) {
                                Image(nsImage: img).resizable().scaledToFit().frame(width: 40, height: 40)
                            }
                            Text(s.label).font(.system(size: 9)).lineLimit(1)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(8)
        }
        .frame(width: 360, height: 260)
    }

    private func send() {
        let t = model.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        model.onSend(t)
        model.draft = ""
    }
}

// MARK: - The room

/// Wall, warm floor, door and the door plate (members who are not here, grey).
final class LoungeStage: NSView {
    var plate: [(nick: String, color: Int)] = [] { didSet { needsDisplay = true } }
    /// Feet of the pets, from the bottom of the stage.
    var floorY: CGFloat { max(22, bounds.height * 0.13) }
    /// Left / right margin of the walkable floor (x 0…1 maps inside).
    static let margin: CGFloat = 34

    override var isFlipped: Bool { false }
    override var isOpaque: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        let b = bounds
        LoungeStyle.wall.setFill()
        b.fill()
        let floorTop = b.height * 0.28
        LoungeStyle.floor.setFill()
        NSRect(x: 0, y: 0, width: b.width, height: floorTop).fill()
        LoungeStyle.floorLine.setFill()
        NSRect(x: 0, y: floorTop - 1, width: b.width, height: 2).fill()
        // The door (right): where members come in and leave.
        let door = NSRect(x: b.width - 64, y: floorTop, width: 54, height: b.height - floorTop - 10)
        let path = NSBezierPath(roundedRect: door, xRadius: 8, yRadius: 8)
        LoungeStyle.door.setFill()
        path.fill()
        NSRect(x: door.minX, y: door.minY, width: door.width, height: 8).fill()
        LoungeStyle.doorEdge.setStroke()
        path.lineWidth = 4
        path.stroke()
        LoungeStyle.knob.setFill()
        NSBezierPath(ovalIn: NSRect(x: door.minX + 8, y: door.minY + door.height * 0.45, width: 6, height: 6)).fill()
        // Door plate: who is not here.
        guard !plate.isEmpty else { return }
        let text = NSMutableAttributedString()
        for (i, p) in plate.enumerated() {
            if i > 0 { text.append(NSAttributedString(string: "  ")) }
            text.append(NSAttributedString(string: "● ", attributes: [.font: NSFont.systemFont(ofSize: 8), .foregroundColor: NSColor(hex: "#9aa0a6")]))
            text.append(NSAttributedString(string: p.nick, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor(hex: "#8a7a6a")]))
        }
        let size = text.size()
        let box = NSRect(x: 10, y: b.height - size.height - 14, width: min(size.width + 14, b.width - 90), height: size.height + 6)
        NSColor.white.withAlphaComponent(0.6).setFill()
        NSBezierPath(roundedRect: box, xRadius: 8, yRadius: 8).fill()
        text.draw(with: box.insetBy(dx: 7, dy: 3), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    }

    /// x 0…1 → points.
    func pointX(_ x: Double) -> CGFloat { Self.margin + CGFloat(x) * (bounds.width - 2 * Self.margin) }
    func unitX(_ px: CGFloat) -> Double { Double((px - Self.margin) / max(1, bounds.width - 2 * Self.margin)) }
    var liftRange: CGFloat { bounds.height * 0.45 }
}

/// One pet in the room: its sprite (one SpritePlayer), the nickname pill below it, a status badge, and mouse handling
/// for my own pet (drag; a tap opens the emote bar).
final class LoungePetView: NSView {
    let slot: String
    let sprite = SpritePlayer(frame: .zero)
    private let pill = NickPill()
    private let badge = NSTextField(labelWithString: "")

    /// The nickname pill in the member's colour (drawn, so snapshots show it too).
    final class NickPill: NSView {
        var text = "" { didSet { needsDisplay = true } }
        var color = NSColor.gray { didSet { needsDisplay = true } }
        private var attributed: NSAttributedString {
            NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 11, weight: .semibold), .foregroundColor: NSColor.white])
        }
        var textWidth: CGFloat { attributed.size().width }
        override func draw(_ dirtyRect: NSRect) {
            color.setFill()
            NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2).fill()
            let s = attributed, size = s.size()
            s.draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2))
        }
    }
    var isMine = false
    var onDrag: ((NSPoint) -> Void)?
    var onDrop: ((NSPoint) -> Void)?
    var onTap: (() -> Void)?
    private var downAt: NSPoint?
    private var dragging = false
    static let pillHeight: CGFloat = 16

    init(slot: String) {
        self.slot = slot
        super.init(frame: .zero)
        wantsLayer = true
        addSubview(sprite)
        addSubview(pill)
        badge.font = .systemFont(ofSize: 14)
        badge.alignment = .center
        addSubview(badge)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not used") }

    override var isFlipped: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func setNick(_ nick: String, color: Int, mark: String = "") {
        pill.text = nick + mark
        pill.color = LoungeStyle.member(color)
        needsLayout = true
    }

    func setBadge(_ s: String?) { badge.stringValue = s ?? ""; badge.isHidden = s == nil }

    var nickText: String { pill.text }

    /// Width of the nickname pill, and how far it slides right so it does not cover a neighbour's (`unstackPills`).
    var pillWidth: CGFloat { min(bounds.width + 20, max(38, pill.textWidth + 16)) }
    var pillShift: CGFloat = 0 { didSet { if pillShift != oldValue { needsLayout = true } } }

    override func layout() {
        super.layout()
        let w = bounds.width
        let pw = pillWidth
        pill.frame = NSRect(x: (w - pw) / 2 + pillShift, y: 0, width: pw, height: Self.pillHeight)
        sprite.frame = NSRect(x: 0, y: Self.pillHeight + 2, width: w, height: bounds.height - Self.pillHeight - 2)
        let top = Self.pillHeight + 2 + min(sprite.spriteTop + sprite.verticalOffset, bounds.height - Self.pillHeight - 2)
        badge.frame = NSRect(x: w / 2 + sprite.spriteWidth / 2 - 12, y: top - 18, width: 22, height: 20)
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard isMine, !isHidden else { return nil }
        let local = convert(point, from: superview)
        return bounds.contains(local) ? self : nil
    }

    override func mouseDown(with event: NSEvent) {
        downAt = event.locationInWindow
        dragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let downAt else { return }
        let p = event.locationInWindow
        if !dragging, hypot(p.x - downAt.x, p.y - downAt.y) < 3 { return }
        dragging = true
        if let s = superview { onDrag?(s.convert(p, from: nil)) }
    }

    override func mouseUp(with event: NSEvent) {
        defer { downAt = nil; dragging = false }
        if dragging, let s = superview { onDrop?(s.convert(event.locationInWindow, from: nil)) } else { onTap?() }
    }
}

/// A speech bubble over a pet (its messages: text, a sticker, a poke).
final class LoungeBubble: NSView {
    /// Order of appearance: a newer bubble rises above an older one it would cover (`LoungeWindow.unstackBubbles`).
    var seq = 0
    private let label = NSTextField(labelWithString: "")
    private let image = NSImageView()

    init(text: String?, sticker: NSImage?) {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
        layer?.cornerRadius = 11
        layer?.shadowOpacity = 0.15
        layer?.shadowRadius = 4
        layer?.shadowOffset = CGSize(width: 0, height: -1)
        label.font = .systemFont(ofSize: 12.5)
        label.textColor = NSColor(hex: "#3b2f25")
        label.lineBreakMode = .byTruncatingTail
        label.stringValue = text ?? ""
        addSubview(label)
        image.image = sticker
        image.imageScaling = .scaleProportionallyUpOrDown
        image.animates = true
        addSubview(image)
        let tw = text.map { min(220, NSAttributedString(string: $0, attributes: [.font: label.font!]).size().width + 4) } ?? 0
        let iw: CGFloat = sticker == nil ? 0 : 40
        let w = max(30, tw + iw + 18 + (tw > 0 && iw > 0 ? 4 : 0))
        let h: CGFloat = sticker == nil ? 24 : 46
        frame.size = NSSize(width: w, height: h)
        image.frame = NSRect(x: 9, y: 3, width: iw, height: iw)
        label.frame = NSRect(x: 9 + iw + (iw > 0 ? 4 : 0), y: (h - 17) / 2, width: tw, height: 17)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not used") }
}

/// The collapsed 客厅: a small capsule 「🏠 客厅 · 3 人在」 (+ a red dot and the newest line). Click = open.
final class LoungePill: NSPanel {
    private let label = NSTextField(labelWithString: "")
    var onOpen: (() -> Void)?

    init() {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 200, height: 34), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        setLuluLevel(.floating)
        let v = PillView()
        v.onClick = { [weak self] in self?.onOpen?() }
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.textColor = NSColor(hex: "#3b2f25")
        label.lineBreakMode = .byTruncatingTail
        v.addSubview(label)
        contentView = v
    }

    func set(text: NSAttributedString) {
        label.attributedStringValue = text
        let w = min(380, text.size().width + 46)
        let top = frame.maxY
        setContentSize(NSSize(width: w, height: 34))
        setFrameTopLeftPoint(NSPoint(x: frame.minX, y: top))
        label.frame = NSRect(x: 15, y: 8, width: w - 30, height: 18)
    }

    private final class PillView: NSView {
        var onClick: (() -> Void)?
        override func draw(_ dirtyRect: NSRect) {
            NSColor.white.setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: bounds.height / 2 - 1, yRadius: bounds.height / 2 - 1).fill()
        }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func mouseUp(with event: NSEvent) { onClick?() }
    }
}

// MARK: - The window

/// Framed, opaque, non-activating panel (it takes the keyboard only for the text field).
final class LoungeWindow: NSPanel {
    let model = LoungeModel()
    let stage = LoungeStage()
    private let top: NSHostingView<LoungeTop>
    private let bottom: NSHostingView<LoungeBottom>
    private let container = Container()
    private(set) var pets: [String: LoungePetView] = [:]
    private var bubbles: [String: LoungeBubble] = [:]
    private var bubbleSeq = 0

    init() {
        top = NSHostingView(rootView: LoungeTop(model: model))
        bottom = NSHostingView(rootView: LoungeBottom(model: model))
        super.init(contentRect: NSRect(x: 0, y: 0, width: 520, height: 300),
                   styleMask: [.titled, .closable, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "噜噜客厅"
        titlebarAppearsTransparent = true
        titleVisibility = .hidden
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { standardWindowButton(b)?.isHidden = true }
        isOpaque = true
        backgroundColor = LoungeStyle.wall
        appearance = NSAppearance(named: .aqua)
        isMovableByWindowBackground = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        setLuluLevel(.floating)
        stage.wantsLayer = true
        stage.layer?.masksToBounds = true
        container.addSubview(top)
        container.addSubview(stage)
        container.addSubview(bottom)
        contentView = container
        relayout()
    }

    override var canBecomeKey: Bool { true }

    private final class Container: NSView { override var isOpaque: Bool { true } }

    var size: RoomLayout.Size { model.size }

    /// Sizes the window for the current S / M / L, banner and emote bar (top-left corner stays).
    func relayout() {
        let s = model.size
        let w = CGFloat(s.width)
        let topH = LoungeStyle.barHeight + (model.banner == nil ? 0 : LoungeStyle.bannerHeight)
        let bottomH = LoungeStyle.composeHeight + LoungeStyle.logHeight + (model.emoteBar ? LoungeStyle.emoteHeight : 0)
        let stageH = CGFloat(s.stageHeight)
        let total = topH + stageH + bottomH
        let topLeft = NSPoint(x: frame.minX, y: frame.maxY)
        if frame.size != NSSize(width: w, height: total) {
            setContentSize(NSSize(width: w, height: total))
            setFrameTopLeftPoint(topLeft)
        }
        // Bottom-left origin all the way down (the snapshot renderer adds up frame origins of nested sprite layers).
        bottom.frame = NSRect(x: 0, y: 0, width: w, height: bottomH)
        stage.frame = NSRect(x: 0, y: bottomH, width: w, height: stageH)
        top.frame = NSRect(x: 0, y: bottomH + stageH, width: w, height: topH)
        stage.needsDisplay = true
    }

    // MARK: Pets

    func pet(_ slot: String) -> LoungePetView {
        if let p = pets[slot] { return p }
        let p = LoungePetView(slot: slot)
        pets[slot] = p
        stage.addSubview(p)
        return p
    }

    func removePet(_ slot: String) {
        pets.removeValue(forKey: slot)?.removeFromSuperview()
        bubbles.removeValue(forKey: slot)?.removeFromSuperview()
    }

    /// Nickname pills of pets standing close must not cover each other: left to right, a pill that would overlap the
    /// previous one slides right of it (the web stacks it on a second row; the Mac's floor strip has room for one).
    func unstackPills() {
        var right = -CGFloat.infinity
        for p in pets.values.sorted(by: { $0.frame.midX == $1.frame.midX ? $0.slot < $1.slot : $0.frame.midX < $1.frame.midX }) {
            let w = p.pillWidth
            let l = p.frame.midX - w / 2
            let dx = max(0, right + 3 - l)
            p.pillShift = dx
            right = l + dx + w
        }
    }

    /// Bubbles of pets standing close must not cover each other: the newer one rises above the older
    /// (`RoomLayout.bubbleLifts`, same rule as the web). Runs after `place` has put every bubble over its pet.
    func unstackBubbles() {
        let list = bubbles.values.sorted { $0.seq < $1.seq }
        guard list.count > 1 else { return }
        let lifts = RoomLayout.bubbleLifts(list.map { (Double($0.frame.minX), Double($0.frame.maxX), Double($0.frame.minY), Double($0.frame.height)) })
        for (b, lift) in zip(list, lifts) where lift > 0 {
            b.frame.origin.y = min(b.frame.minY + CGFloat(lift), stage.bounds.height - b.frame.height - 2)
        }
    }

    /// Places a pet: x 0…1 along the floor, y 0…1 lift, `bob` points of walking bounce.
    func place(_ slot: String, x: Double, y: Double, bob: CGFloat) {
        guard let p = pets[slot] else { return }
        let h = CGFloat(model.size.petHeight)
        let w = h * 1.35
        let cx = stage.pointX(x)
        let lift = CGFloat(y) * stage.liftRange
        p.frame = NSRect(x: cx - w / 2, y: stage.floorY + lift - LoungePetView.pillHeight - 2, width: w, height: h * 1.25 + LoungePetView.pillHeight + 2)
        p.sprite.verticalOffset = bob
        p.needsLayout = true
        if let b = bubbles[slot] {
            let topY = p.frame.minY + LoungePetView.pillHeight + 2 + p.sprite.spriteTop + 4
            b.frame.origin = NSPoint(x: min(max(4, cx - b.frame.width / 2), stage.bounds.width - b.frame.width - 4), y: min(topY, stage.bounds.height - b.frame.height - 2))
        }
    }

    /// A bubble over `slot`'s pet for `seconds`.
    func bubble(_ slot: String, text: String?, sticker: NSImage?, seconds: TimeInterval = 5) {
        bubbles.removeValue(forKey: slot)?.removeFromSuperview()
        guard pets[slot] != nil else { return }
        let b = LoungeBubble(text: text, sticker: sticker)
        bubbleSeq += 1
        b.seq = bubbleSeq
        bubbles[slot] = b
        stage.addSubview(b, positioned: .above, relativeTo: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self, weak b] in
            guard let self, let b, self.bubbles[slot] === b else { return }
            b.removeFromSuperview()
            self.bubbles[slot] = nil
        }
    }

    func hasBubble(_ slot: String) -> Bool { bubbles[slot] != nil }

    /// For tests: each bubble's frame in the stage, [minX, minY, maxX, maxY].
    var bubbleFrames: [String: [Double]] { bubbles.mapValues { [$0.frame.minX, $0.frame.minY, $0.frame.maxX, $0.frame.maxY].map(Double.init) } }
}
