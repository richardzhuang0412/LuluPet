import AppKit
import Combine
import LuluCore
import LuluSync
import SwiftUI

/// Onboarding / settings: who am I, shared pair code, Firebase database URL.
/// v0.4: global shortcuts and "全屏时自动隐藏" (these apply immediately, without「保存」).
/// v0.5: 声音 on / off, volume,「试听」and 背景音乐 (also immediate).
final class SettingsWindow: NSWindow {
    var onSave: ((AppConfig) -> Void)?
    private var prefsModel: ShortcutPrefsModel?
    private var draft: PairingDraft?
    /// Hidden test hook: what 复制 next to the pair code does.
    func demoCopyCode() { draft?.copyCode() }
    /// `--demo-settings-edit-code S`: 「改配对码…」 (the full code field with 生成 / 粘贴 / 复制).
    func demoEditCode() { draft?.editingCode = true }

    /// v0.4 preferences and how to apply them.
    struct Prefs {
        /// v0.7: toggle / compose / quit.
        var shortcuts: ShortcutSet
        var autoHideFullscreen: Bool
        var alwaysOnTopFullscreen: Bool = false
        /// Registers the shortcut; returns an error to show (e.g. taken by another app) or nil.
        var setShortcut: (HotkeyCenter.Action, Shortcut) -> String?
        /// Recording started (true: release the global hotkeys) / ended (false: register them again).
        var recording: (Bool) -> Void
        var setAutoHide: (Bool) -> Void
        var setAlwaysOnTopFullscreen: (Bool) -> Void = { _ in }
        // v0.6.3: keep the Dock icon
        var showInDock: Bool = false
        var setShowInDock: (Bool) -> Void = { _ in }
        // v0.5 sound
        var soundEnabled: Bool
        var soundVolume: Float
        var bgmEnabled: Bool
        var setSoundEnabled: (Bool) -> Void
        var setSoundVolume: (Float) -> Void
        var setBGM: (Bool) -> Void
        var previewSound: () -> Void
        /// v0.10 小工具 page (applies immediately); nil hides the page.
        var tools: PersonalToolsController.SettingsAccess? = nil
        /// v0.11: the 模式 / 角色 picker changed: re-apply at once (only called with a complete config).
        var applyMode: (AppConfig) -> Void = { _ in }
        /// v0.11 couple: 我的角色 moves the seat; ask before doing it (false = keep the old character).
        var confirmSeatMove: (PetCharacter) -> Bool = { _ in true }
        /// v0.12 「我的城市」 (applies immediately); nil hides the row.
        var city: CityAccess? = nil
        /// v0.15.2 「表情」 page (快捷栏); nil hides the page.
        var stickers: StickerSettingsAccess? = nil
        /// Cloud storage usage & local/cloud cache cleanup page; nil hides the page.
        var storage: StorageAccess? = nil
        /// groups P1: the 「群」 page (噜噜客厅).
        var group: GroupSettingsModel? = nil
        /// 噜噜中转: 「删除我们在中转上的数据…」 (asks first, then deletes and goes back to the welcome window); nil = the
        /// saved config is not on the relay (no button).
        /// v0.29 「💬 意见反馈…」 at the bottom of 通用; nil = no button.
        var openFeedback: (() -> Void)? = nil
        /// v0.30 「👗 打开造型衣橱…」 in 通用 (造型 section); nil = no row.
        var openWardrobe: (() -> Void)? = nil
        var deleteHostedData: (() -> Void)? = nil
    }

    struct LocalCacheStats: Sendable {
        var logBytes: Int64
        var logFileCount: Int
        var historyBytes: Int64
        var historyCount: Int
    }

    struct StorageAccess {
        /// 噜噜中转: the cloud section shows the relay's limits instead of Firebase's 1 GB.
        var isHosted: () -> Bool = { false }
        var isPaired: () -> Bool
        var localStats: () -> LocalCacheStats
        var clearLogs: () -> Int64
        var pruneLocalHistory: (_ olderThanDays: Int) -> Int
        var fetchCloudStats: () async throws -> FirebaseClient.CloudStorageStats
        /// Removes only reminder receipts (`FirebaseClient.pruneReceipts`).
        var pruneCloudReceipts: (_ olderThanDays: Int) async throws -> FirebaseClient.ReceiptPruneResult
    }

    /// Hidden `--demo-settings-stickers`: open on the 表情 page (snapshots).
    nonisolated(unsafe) static var demoStickersPage = false

    /// Hidden `--demo-settings-tools`: open on the 小工具 page (snapshots).
    nonisolated(unsafe) static var demoToolsPage = false
    nonisolated(unsafe) static var demoCustomReminders = false
    /// Hidden `--demo-settings-storage`: open on the 存储 page (snapshots).
    nonisolated(unsafe) static var demoStoragePage = false

    /// `warning` (e.g. why the connection failed) is shown as a soft banner at the top.
    init(initial: AppConfig?, defaultRole: Role, warning: String? = nil, prefs: Prefs) {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 420, height: 380),
                   styleMask: [.titled, .closable], backing: .buffered, defer: false)
        appearance = NSAppearance(named: .aqua)   // our panels are drawn light (cream / orange); keep them light in Dark Mode
        title = "噜噜桌宠 · 设置"
        let model = ShortcutPrefsModel(prefs)
        prefsModel = model
        isReleasedWhenClosed = false
        setLuluLevel(.normal)   // --offscreen: below the desktop picture, no mouse
        let draft = PairingDraft(initial: initial, defaultRole: defaultRole)
        self.draft = draft
        let view = SettingsView(
            draft: draft,
            warning: warning,
            firstLaunch: initial?.isComplete != true,
            prefs: model,
            tools: prefs.tools.map { ToolsPrefsModel($0) },
            stickers: prefs.stickers,
            storage: prefs.storage,
            group: prefs.group,
            applyMode: prefs.applyMode,
            confirmSeatMove: prefs.confirmSeatMove,
            city: prefs.city,
            deleteHostedData: prefs.deleteHostedData,
            openFeedback: prefs.openFeedback,
            openWardrobe: prefs.openWardrobe,
            onPageChange: { [weak self] in self?.fitToContent() },
            onSave: { [weak self] config in
                self?.onSave?(config)
                self?.close()
            }
        )
        let host = NSHostingView(rootView: view)
        contentView = host
        setContentSize(host.fittingSize)
        center()
    }

    /// v0.10: after switching 通用 / 小工具 resize to the new page, keeping the top-left corner where it is.
    private func fitToContent() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let host = self.contentView else { return }
            let top = self.frame.maxY, left = self.frame.minX
            self.setContentSize(host.fittingSize)
            self.setFrameTopLeftPoint(NSPoint(x: left, y: top))
        }
    }

    /// Hidden `--demo-settings-character`: pick 我的角色 as a click on the segmented control would.
    func demoPickCharacter(_ c: PetCharacter) { draft?.character = c }

    /// The 声音 menu changed a setting while this window is open.
    func refreshSound(enabled: Bool, volume: Float, bgm: Bool) {
        prefsModel?.refreshSound(enabled: enabled, volume: volume, bgm: bgm)
    }

    override func close() {
        prefsModel?.cancelRecording()
        super.close()
        DockPresence.shared.release("settings")
    }

    func show() {
        if Offscreen.enabled { orderFront(nil); return }   // test instance: no Dock icon, no focus grab
        DockPresence.shared.acquire("settings")   // Dock icon while Settings is open (also brings us to front)
        NSApp.activate()
        makeKeyAndOrderFront(nil)
    }
}

private struct SettingsView: View {
    @StateObject var draft: PairingDraft
    let warning: String?
    let firstLaunch: Bool
    @ObservedObject var prefs: ShortcutPrefsModel
    /// v0.10 小工具 page; nil = no such page.
    let tools: ToolsPrefsModel?
    /// v0.15.2 表情 page; nil = no such page.
    let stickers: StickerSettingsAccess?
    /// Storage & cache cleanup page; nil = no such page.
    let storage: SettingsWindow.StorageAccess?
    /// groups P1: 「群」 page; nil = no such page.
    let group: GroupSettingsModel?
    /// v0.11: mode / character picker changed.
    let applyMode: (AppConfig) -> Void
    /// v0.11 couple: changing 我的角色 moves the seat; false = cancelled.
    let confirmSeatMove: (PetCharacter) -> Bool
    /// v0.12 「我的城市」; nil = no such row.
    let city: CityAccess?
    /// 噜噜中转: 「删除我们在中转上的数据…」; nil = no button.
    let deleteHostedData: (() -> Void)?
    /// v0.29 「💬 意见反馈…」; nil = no row.
    let openFeedback: (() -> Void)?
    /// v0.30 「👗 打开造型衣橱…」; nil = no row.
    let openWardrobe: (() -> Void)?
    /// The page changed: the window fits itself to the new page.
    var onPageChange: () -> Void = {}
    let onSave: (AppConfig) -> Void

    @State private var revertingCharacter = false
    @State private var page: Page = SettingsWindow.demoStickersPage ? .stickers : SettingsWindow.demoToolsPage ? .tools : SettingsWindow.demoStoragePage ? .storage : .general

    private enum Page { case general, tools, stickers, storage, group }

    private static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)

    private var config: AppConfig { draft.config }
    /// The name of the character on this desk (shortcut labels).
    private var petName: String { draft.character.displayName }

    var body: some View {
        if tools != nil || stickers != nil || storage != nil || group != nil {
            VStack(alignment: .leading, spacing: 12) {
                Picker("", selection: $page) {
                    Text("通用").tag(Page.general)
                    if tools != nil { Text("小工具").tag(Page.tools) }
                    if stickers != nil { Text("表情").tag(Page.stickers) }
                    if group != nil { Text("群").tag(Page.group) }
                    if storage != nil { Text("存储").tag(Page.storage) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(.horizontal, 22)
                .padding(.top, 16)
                if page == .tools, let tools {
                    ToolsPage(model: tools)
                } else if page == .stickers, let stickers {
                    StickersPage(model: stickers.model, choices: stickers.choices)
                } else if page == .group, let group {
                    GroupSettingsPage(model: group)
                } else if page == .storage, let storage {
                    StoragePage(access: storage)
                } else {
                    generalScrolling
                }
            }
            .frame(width: 420)
            .tint(Self.accent)
            .onChange(of: page) { _, _ in onPageChange() }
        } else {
            generalScrolling
        }
    }

    /// v0.13.1: the 通用 page scrolls inside a window no taller than the screen, with「保存」pinned below it —
    /// mode + character + city + pairing + shortcuts no longer push the button off screen.
    @State private var generalHeight: CGFloat = 0
    private static var maxGeneralHeight: CGFloat { max(320, (NSScreen.main?.visibleFrame.height ?? 800) - 190) }

    private var generalScrolling: some View {
        VStack(spacing: 0) {
            ScrollView(.vertical) {
                generalPage
                    .background(GeometryReader { g in
                        Color.clear.preference(key: GeneralHeightKey.self, value: g.size.height)
                    })
            }
            .frame(height: generalHeight > 0 ? min(generalHeight, Self.maxGeneralHeight) : Self.maxGeneralHeight)
            .onPreferenceChange(GeneralHeightKey.self) { h in
                guard abs(h - generalHeight) > 0.5 else { return }
                generalHeight = h
                onPageChange()   // the window follows (shorter content → shorter window)
            }
            Divider()
            HStack {
                Spacer()
                Button("保存") { onSave(config) }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!config.isComplete)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 12)
        }
        .frame(width: 420)
    }

    private var generalPage: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Text("🍊").font(.system(size: 26))
                VStack(alignment: .leading, spacing: 2) {
                    Text("噜噜桌宠").font(.system(size: 17, weight: .bold, design: .rounded))
                    Text(draft.mode == .solo ? "桌面上住着你自己的角色" : "桌面上住着你自己的角色，TA 发消息时会跑来串门")
                        .font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                }
            }

            if let warning {
                banner("⚠︎", draft.isHosted ? "连接失败：\(warning)\n请检查配对码，两个人要填得一模一样哦"
                                            : "连接失败：\(warning)\n请检查配对码和数据库地址，两个人要填得一模一样哦",
                       tint: Self.accent)
            } else if firstLaunch {
                banner("👋", draft.isHosted ? "第一次使用：选你是谁，一个人生成配对码、另一个人粘贴，就能连上啦"
                                            : "第一次使用：选你是谁，填上和TA一样的配对码和数据库地址就能连上啦（还没有数据库？见「自己的 Firebase」下面的图文步骤）",
                       tint: Color(red: 0.36, green: 0.62, blue: 0.38))
            }

            section("模式") {
                Picker("", selection: $draft.mode) {
                    ForEach(PairMode.allCases, id: \.self) { Text(PairingDraft.modeTitle($0)).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                Text(PairingDraft.modeBlurb(draft.mode) + "；改了马上生效")
                    .font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
            }

            section("我的角色") {
                Picker("", selection: $draft.character) {
                    ForEach(PetCharacter.allCases, id: \.self) { Text("我是" + $0.displayName).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                Text(characterHint)
                    .font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let city {
                section("我的城市") {
                    CitySection(access: city, paired: draft.mode.isPaired)
                }
            }

            if draft.mode.isPaired {
                PairingFields(draft: draft, masked: true)
            }

            if let deleteHostedData {
                section("噜噜中转上的数据") {
                    Button("删除我们在中转上的数据…") { deleteHostedData() }
                    hint("立刻删掉中转上你们这对的所有消息和状态，这台电脑回到欢迎页面（要重新配对）。聊天记录默认留在电脑上。", ok: false)
                }
            }

            Divider().padding(.vertical, -4)

            section("快捷键和显示") {
                shortcutRow("显示 / 隐藏\(petName)", .toggle)
                shortcutRow("打开传话", .compose)
                shortcutRow("退出噜噜桌宠", .quit)
                if let error = prefs.error {
                    hint("⚠︎ " + error, ok: false).foregroundStyle(Color.red.opacity(0.8))
                } else {
                    hint(prefs.recording == nil ? "点一下框框再按新的组合键（要带 ⌃、⌥ 或 ⌘），Esc 取消；改了马上生效"
                                                : "请按下新的组合键…（Esc 取消）", ok: false)
                }
                Toggle(isOn: Binding(get: { prefs.autoHide }, set: { prefs.setAutoHide($0) })) {
                    Text("全屏时自动隐藏（看视频、开会演示时不打扰）")
                        .font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                .padding(.top, 2)
                .disabled(prefs.alwaysOnTopFullscreen)
                Toggle(isOn: Binding(get: { prefs.alwaysOnTopFullscreen }, set: { prefs.setAlwaysOnTopFullscreen($0) })) {
                    Text("始终显示在全屏应用上层（关闭全屏自动隐藏并提高窗口层级）")
                        .font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                hint("注意：打开后，演示 PPT、共享屏幕时，别人也会看到桌宠和气泡。", ok: false)
                    .padding(.leading, 20)
                Toggle(isOn: Binding(get: { prefs.showInDock }, set: { prefs.setShowInDock($0) })) {
                    Text("在程序坞中显示图标（平时只在右上角菜单栏显示 🍊）")
                        .font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                LaunchAtLoginRow()
            }

            Divider().padding(.vertical, -4)

            section("声音") {
                Toggle(isOn: Binding(get: { prefs.soundEnabled }, set: { prefs.setSoundEnabled($0) })) {
                    Text("声音（串门、爱心、气泡……会有小小的音效）")
                        .font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                HStack(spacing: 8) {
                    Text("音量").font(.system(size: 12, design: .rounded))
                    Image(systemName: "speaker.fill").font(.system(size: 10)).foregroundStyle(.secondary)
                    Slider(value: Binding(get: { Double(prefs.soundVolume) }, set: { prefs.soundVolume = Float($0) }),
                           in: 0...1) { editing in if !editing { prefs.commitVolume() } }
                        .frame(width: 170)
                    Image(systemName: "speaker.wave.3.fill").font(.system(size: 10)).foregroundStyle(.secondary)
                    Button("试听") { prefs.commitVolume(); prefs.preview() }
                        .controlSize(.small)
                    Spacer(minLength: 0)
                }
                .disabled(!prefs.soundEnabled)
                Toggle(isOn: Binding(get: { prefs.bgm }, set: { prefs.setBGM($0) })) {
                    Text("背景音乐（只在启动时放一首，不循环）")
                        .font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                .disabled(!prefs.soundEnabled)
            }

            if let openWardrobe {
                Divider().padding(.vertical, -4)
                section("造型") {
                    HStack(spacing: 8) {
                        Text("看看\(petName)所有造型的样子，挑一套穿上、固定，或者设置自动换装。")
                            .font(.system(size: 12, design: .rounded))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button("👗 " + Wardrobe.openMenuTitle, action: openWardrobe).controlSize(.small)
                    }
                }
            }

            if let openFeedback {
                Divider().padding(.vertical, -4)
                section("意见反馈") {
                    HStack(spacing: 8) {
                        Text("遇到问题、想要的功能、想夸夸，都可以告诉作者。")
                            .font(.system(size: 12, design: .rounded))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button("💬 意见反馈…", action: openFeedback).controlSize(.small)
                    }
                }
            }
        }
        .padding(22)
        .frame(width: 420)
        .tint(Self.accent)
        .onChange(of: draft.mode) { _, _ in modeOrCharacterChanged() }
        .onChange(of: draft.character) { old, new in
            if revertingCharacter { revertingCharacter = false; return }
            // Couple with a running pairing: the character IS the seat, so confirm first (cancel = back to the old one).
            if draft.mode == .couple, !firstLaunch, config.isComplete, !confirmSeatMove(new) {
                revertingCharacter = true
                draft.character = old
                return
            }
            modeOrCharacterChanged()
        }
    }

    /// 模式 / 角色 apply at once when the result is a usable config (solo always is); otherwise 保存 does it.
    private func modeOrCharacterChanged() {
        if config.isComplete { applyMode(config) }
    }

    private func shortcutRow(_ title: String, _ action: HotkeyCenter.Action) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 12, design: .rounded))
                .frame(width: 110, alignment: .leading)
            Button { prefs.startRecording(action) } label: {
                Text(prefs.recording == action ? "请按键…" : prefs.shortcut(action).display)
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(prefs.recording == action ? Self.accent : Color(white: 0.2))
                    .frame(width: 96)
                    .padding(.vertical, 4)
                    .background(RoundedRectangle(cornerRadius: 7).fill(Color(nsColor: .textBackgroundColor)))
                    .overlay(RoundedRectangle(cornerRadius: 7)
                        .stroke(prefs.recording == action ? Self.accent : Color.gray.opacity(0.35), lineWidth: prefs.recording == action ? 2 : 1))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("点一下，然后按下新的组合键")
            if prefs.shortcut(action) != prefs.defaultShortcut(action) {
                Button("恢复默认") { prefs.resetToDefault(action) }
                    .controlSize(.small)
            }
            Spacer(minLength: 0)
        }
    }

    private var characterHint: String {
        switch draft.mode {
        case .solo: return "你的桌面上住着\(petName)"
        case .couple: return "你的桌面上住着\(petName)，\(draft.character.other.displayName)是TA；两个人要选不同的角色"
        case .friend: return "你的桌面上住着\(petName)；朋友可以和你选同一个，也可以选另一个。朋友动作优先，亲密动作也能用"
        }
    }

    @ViewBuilder
    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(Self.accent)
            content()
        }
    }

    private func banner(_ icon: String, _ text: String, tint: Color) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(icon).font(.system(size: 13)).foregroundStyle(tint)
            Text(text)
                .font(.system(size: 12, design: .rounded))
                .foregroundStyle(Color(white: 0.25))
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 10).fill(tint.opacity(0.12)))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(tint.opacity(0.35), lineWidth: 1))
    }

    private func hint(_ text: String, ok: Bool) -> some View {
        Text(text)
            .font(.system(size: 11, design: .rounded))
            .foregroundStyle(ok ? Color.green : Color.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// v0.10 小工具 settings: edits apply (and are saved) at once.
/// B12: no copy of its own. Reads the controller's live settings each time and writes through it, so a switch flipped
/// in the menu / the compose panel is never overwritten by a stale value here; `changed` redraws the page.
final class ToolsPrefsModel: ObservableObject {
    private let access: PersonalToolsController.SettingsAccess
    private var bag: AnyCancellable?

    var settings: ToolsSettings {
        get { access.get() }
        set { if newValue != access.get() { access.set(newValue) } }
    }

    var customReminders: [CustomReminder] {
        get { access.getCustomReminders() }
        set {
            objectWillChange.send()
            access.setCustomReminders(newValue)
        }
    }

    /// v0.30: shared with my other devices (paired), or only on this Mac (solo).
    var customRemindersSynced: Bool { access.customRemindersSynced() }
    func refreshCustomReminders() { access.refreshCustomReminders() }

    init(_ access: PersonalToolsController.SettingsAccess) {
        self.access = access
        bag = access.changed.sink { [weak self] in self?.objectWillChange.send() }
    }
}

private struct ToolsPage: View {
    @ObservedObject var model: ToolsPrefsModel
    @State private var showCustomReminders = SettingsWindow.demoCustomReminders   // --demo-settings-custom-reminders (snapshots)
    /// v0.18 眼药水 (EyeDropsController's model; one per app).
    @ObservedObject var eyedrops: EyeDropsPanelModel = .shared
    private static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)

    /// A whole-minutes stepper over a seconds value.
    private func minutes(_ title: String, _ seconds: Binding<TimeInterval>, _ range: ClosedRange<Int>, step: Int = 1) -> some View {
        let m = Binding<Int>(get: { Int((seconds.wrappedValue / 60).rounded()) }, set: { seconds.wrappedValue = TimeInterval($0 * 60) })
        return Stepper(value: m, in: range, step: step) {
            HStack {
                Text(title).font(.system(size: 12, design: .rounded))
                Spacer(minLength: 0)
                Text("\(m.wrappedValue) 分钟").font(.system(size: 12, weight: .semibold, design: .rounded)).monospacedDigit()
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Text("🧰").font(.system(size: 26))
                VStack(alignment: .leading, spacing: 2) {
                    Text("小工具").font(.system(size: 17, weight: .bold, design: .rounded))
                    Text(eyedrops.attached ? "番茄钟、喝水、站立、眼药水和自定义提醒；改了马上生效" : "番茄钟、喝水、站立和自定义提醒；改了马上生效")
                        .font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                }
            }
            section("🍅 番茄钟") {
                minutes("专注", $model.settings.pomodoro.focus, 1...120)
                minutes("短休息", $model.settings.pomodoro.shortBreak, 1...60)
                minutes("长休息", $model.settings.pomodoro.longBreak, 1...120)
                Stepper(value: $model.settings.pomodoro.roundsPerLong, in: 1...12) {
                    HStack {
                        Text("几轮一次长休息").font(.system(size: 12, design: .rounded))
                        Spacer(minLength: 0)
                        Text("\(model.settings.pomodoro.roundsPerLong) 轮").font(.system(size: 12, weight: .semibold, design: .rounded)).monospacedDigit()
                    }
                }
                hint(ToolsCopy.pomodoroHint + "。新的时长从下一个阶段开始算；在菜单 🍊 → 番茄钟 或双击面板的「小工具」里开始")
            }
            Divider().padding(.vertical, -4)
            section("💧 喝水提醒") {
                Toggle(isOn: $model.settings.waterEnabled) {
                    Text("开启").font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                minutes("间隔", $model.settings.waterInterval, 5...180, step: 5)
                    .disabled(!model.settings.waterEnabled)
                hint(ToolsCopy.explanation(.water, interval: model.settings.waterInterval))
            }
            section("🧍 站立提醒") {
                Toggle(isOn: $model.settings.standEnabled) {
                    Text("开启").font(.system(size: 12, design: .rounded))
                }
                .toggleStyle(.checkbox)
                minutes("间隔", $model.settings.standInterval, 5...180, step: 5)
                    .disabled(!model.settings.standEnabled)
                hint(ToolsCopy.explanation(.stand, interval: model.settings.standInterval))
            }
            if eyedrops.attached {
                Divider().padding(.vertical, -4)
                eyedropsSection
            }
            Divider().padding(.vertical, -4)
            section("⏰ 自定义提醒") {
                HStack {
                    Text(customRemindersSummary).font(.system(size: 12, design: .rounded))
                    Spacer(minLength: 0)
                    Button("管理…") { showCustomReminders = true }
                }
                hint(model.customRemindersSynced
                     ? "自己写提醒什么，按间隔或每天定时，比如「休息一下」「吃药」。和你的网页版 / Windows / 手机同步，只在你正在用的那台上提醒"
                     : "自己写提醒什么，按间隔或每天定时，比如「休息一下」「吃药」。一个人模式：只在这台 Mac 上")
            }
        }
        .padding(22)
        .sheet(isPresented: $showCustomReminders) { CustomRemindersView(model: model) }
    }

    /// 「还没有」 / 「3 条（1 条暂停了）」.
    private var customRemindersSummary: String {
        let all = model.customReminders
        guard !all.isEmpty else { return "还没有" }
        let paused = all.filter { $0.anchor == nil }.count
        return paused == 0 ? "\(all.count) 条" : "\(all.count) 条（\(paused) 条暂停了）"
    }

    // MARK: 眼药水 (v0.18)

    private var eyedropsSection: some View {
        let e = eyedrops
        return section("👁️💧 眼药水") {
            Toggle(isOn: Binding(get: { e.settings.enabled }, set: { e.setEnabled($0) })) {
                Text("开启").font(.system(size: 12, design: .rounded))
            }
            .toggleStyle(.checkbox)
            Group {
                Stepper(value: Binding(get: { max(1, e.settings.times.count) }, set: { e.setCount($0) }), in: 1...8) {
                    HStack {
                        Text("一天几次").font(.system(size: 12, design: .rounded))
                        Spacer(minLength: 0)
                        Text("\(e.settings.times.count) 次").font(.system(size: 12, weight: .semibold, design: .rounded)).monospacedDigit()
                    }
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .leading), count: 4), alignment: .leading, spacing: 6) {
                    ForEach(Array(e.settings.times.enumerated()), id: \.offset) { i, t in
                        DatePicker("", selection: Self.timeBinding(t) { e.setTime(i, $0) }, displayedComponents: .hourAndMinute)
                            .labelsHidden()
                            .datePickerStyle(.stepperField)
                            .environment(\.locale, Locale(identifier: "en_GB"))   // 24 小时制
                            .help("第 \(i + 1) 次")
                    }
                }
                if let err = e.error {
                    Text(err).font(.system(size: 11, design: .rounded)).foregroundStyle(.red)
                }
                if e.notifyAvailable {
                    Toggle(isOn: Binding(get: { e.settings.notify }, set: { e.setNotify($0) })) {
                        HStack(spacing: 6) {
                            Text("同时发系统通知").font(.system(size: 12, design: .rounded))
                            if e.notifyDenied {
                                Text("系统设置里没允许通知").font(.system(size: 11, design: .rounded)).foregroundStyle(.red)
                            }
                        }
                    }
                    .toggleStyle(.checkbox)
                }
            }
            .disabled(!e.settings.enabled)
            hint(EyeDropsPanelModel.explanation + " 相邻两次至少隔 30 分钟；改次数会换成建议的时间。")
            Text(e.syncLine)
                .font(.system(size: 11, weight: .medium, design: .rounded))
                .foregroundStyle(e.syncOK ? Color.green : Color.secondary)
        }
        .onAppear { e.refresh() }
    }

    /// "HH:mm" as a Date today (the picker shows hours and minutes only); writes back "HH:mm".
    private static func timeBinding(_ time: String, set: @escaping (String) -> Void) -> Binding<Date> {
        Binding(get: {
            let m = EyeDrops.parseTime(time) ?? 480
            return Calendar.current.date(bySettingHour: m / 60, minute: m % 60, second: 0, of: Date()) ?? Date()
        }, set: { d in
            let c = Calendar.current.dateComponents([.hour, .minute], from: d)
            set(String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0))
        })
    }

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(Self.accent)
            content()
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, design: .rounded))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// State behind the shortcut recorder fields: captures the next key press with a local key monitor
/// (the global hotkeys are released meanwhile, so ⌃⌥L etc. reach us).
final class ShortcutPrefsModel: ObservableObject {
    @Published private(set) var shortcuts: ShortcutSet
    @Published private(set) var autoHide: Bool
    @Published private(set) var alwaysOnTopFullscreen: Bool
    @Published private(set) var showInDock: Bool
    @Published private(set) var recording: HotkeyCenter.Action?
    @Published private(set) var error: String?
    @Published private(set) var soundEnabled: Bool
    /// Follows the slider; saved (and applied) by `commitVolume()` when dragging ends.
    @Published var soundVolume: Float
    @Published private(set) var bgm: Bool
    private var committedVolume: Float
    private let prefs: SettingsWindow.Prefs
    private var monitor: Any?

    init(_ prefs: SettingsWindow.Prefs) {
        self.prefs = prefs
        shortcuts = prefs.shortcuts
        autoHide = prefs.autoHideFullscreen
        alwaysOnTopFullscreen = prefs.alwaysOnTopFullscreen
        showInDock = prefs.showInDock
        soundEnabled = prefs.soundEnabled
        soundVolume = prefs.soundVolume
        committedVolume = prefs.soundVolume
        bgm = prefs.bgmEnabled
    }

    func setSoundEnabled(_ on: Bool) {
        soundEnabled = on
        prefs.setSoundEnabled(on)
    }

    func commitVolume() {
        guard soundVolume != committedVolume else { return }
        committedVolume = soundVolume
        prefs.setSoundVolume(soundVolume)
    }

    func setBGM(_ on: Bool) {
        bgm = on
        prefs.setBGM(on)
    }

    func preview() { prefs.previewSound() }

    func refreshSound(enabled: Bool, volume: Float, bgm: Bool) {
        soundEnabled = enabled
        soundVolume = volume
        committedVolume = volume
        self.bgm = bgm
    }

    deinit { if let monitor { NSEvent.removeMonitor(monitor) } }

    func shortcut(_ a: HotkeyCenter.Action) -> Shortcut { shortcuts[a] }
    func defaultShortcut(_ a: HotkeyCenter.Action) -> Shortcut { a.defaultShortcut }

    func setAutoHide(_ on: Bool) {
        autoHide = on
        prefs.setAutoHide(on)
    }

    func setAlwaysOnTopFullscreen(_ on: Bool) {
        alwaysOnTopFullscreen = on
        if on && autoHide {
            autoHide = false
            prefs.setAutoHide(false)
        }
        prefs.setAlwaysOnTopFullscreen(on)
    }

    func setShowInDock(_ on: Bool) {
        showInDock = on
        prefs.setShowInDock(on)
    }

    func startRecording(_ a: HotkeyCenter.Action) {
        if recording != nil { stopRecording() }
        recording = a
        error = nil
        prefs.recording(true)
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            guard let self, self.recording != nil else { return e }
            MainActor.assumeIsolated { self.handle(e) }
            return nil
        }
    }

    func resetToDefault(_ a: HotkeyCenter.Action) {
        if recording != nil { stopRecording() }
        if let problem = shortcuts.problem(defaultShortcut(a), for: a) {   // another action took the default
            error = "\(defaultShortcut(a).display)：\(problem)"
            return
        }
        apply(defaultShortcut(a), to: a)
    }

    @MainActor
    private func handle(_ e: NSEvent) {
        guard let a = recording else { return }
        if e.keyCode == 53, HotkeyCenter.modifiers(e.modifierFlags).isEmpty {   // Esc: cancel
            stopRecording()
            return
        }
        let s = Shortcut(keyCode: UInt32(e.keyCode), modifiers: HotkeyCenter.modifiers(e.modifierFlags),
                         key: Shortcut.keyName(keyCode: UInt32(e.keyCode), characters: e.charactersIgnoringModifiers))
        if let problem = shortcuts.problem(s, for: a) {
            error = "\(s.display)：\(problem)"
            NSSound.beep()
            return   // keep listening
        }
        stopRecording()
        apply(s, to: a)
    }

    private func apply(_ s: Shortcut, to a: HotkeyCenter.Action) {
        if let failure = prefs.setShortcut(a, s) {
            error = failure
            return
        }
        error = nil
        shortcuts[a] = s
    }

    func cancelRecording() {
        if recording != nil { stopRecording() }
    }

    private func stopRecording() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        recording = nil
        prefs.recording(false)
    }
}

/// Height of the 通用 page's content (for the scroll area around it).
private struct GeneralHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// v0.16 开机自动打开 (通用 page): the system's login-item status is the source of truth (`LoginItem`).
private struct LaunchAtLoginRow: View {
    @State private var state = LoginItem.state
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(get: { state == .on || state == .requiresApproval }, set: { on in
                error = LoginItem.set(on)
                state = LoginItem.state
            })) {
                Text("开机自动打开").font(.system(size: 12, design: .rounded))
            }
            .toggleStyle(.checkbox)
            .disabled(state == .unavailable)
            Text(error ?? LoginItem.hint(for: state))
                .font(.system(size: 11, design: .rounded))
                .foregroundStyle(error != nil || state == .requiresApproval ? Color.red.opacity(0.8) : Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if state == .requiresApproval {
                Button("打开登录项设置", action: LoginItem.openSystemSettings).controlSize(.small)
            }
        }
        .padding(.top, 2)
        .onAppear { state = LoginItem.state }
    }
}

/// 设置 → 存储 (PR #3): the cloud message count against the Spark plan's 1 GB (estimated), the cloud receipt cleanup,
/// and this Mac's log / history cleanup. Every cleanup asks first and says exactly what goes.
private struct StoragePage: View {
    let access: SettingsWindow.StorageAccess

    @State private var localStats: SettingsWindow.LocalCacheStats
    @State private var cloudStats: FirebaseClient.CloudStorageStats?
    @State private var cloudLoading = false
    @State private var cloudPruning = false
    @State private var cloudNote: String?
    @State private var cloudError: String?
    @State private var localNote: String?

    private static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)
    static let receiptDays = 30
    static let localDays = 90

    /// One line under the bar: Firebase = estimated bytes of 1 GB; 噜噜中转 = messages of the relay's 20,000 (and the
    /// estimated bytes of its 10 MB), plus what happens when it is full.
    static func cloudLine(_ s: FirebaseClient.CloudStorageStats) -> String {
        if s.hosted {
            let max = FirebaseClient.CloudStorageStats.relayMaxMessages.formatted(.number.grouping(.automatic))
            return "中转上有 \(s.messageCount) 条消息（上限 \(max) 条），估算约 \(fmt(s.estimatedBytes))（上限 10 MB），用了 \(percent(s.usedFraction))。满了就发不出新消息；两边都读过、超过一年的消息中转会自己删掉。"
        }
        return "云端消息 \(s.messageCount) 条，估算约 \(fmt(s.estimatedBytes))（按每条约 \(s.bytesPerMessage) 字节估算，占 1 GB 的 \(percent(s.usedFraction))）"
    }

    init(access: SettingsWindow.StorageAccess) {
        self.access = access
        _localStats = State(initialValue: access.localStats())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Text("🗄️").font(.system(size: 26))
                VStack(alignment: .leading, spacing: 2) {
                    Text("存储与缓存").font(.system(size: 17, weight: .bold, design: .rounded))
                    Text("看看云端大概用了多少，按需清理提醒回执和本机的日志、旧记录")
                        .font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                }
            }

            section(access.isHosted() ? "☁️ 噜噜中转（每对最多 20,000 条消息 / 10 MB）" : "☁️ 云端（Firebase 免费版 1 GB）") {
                if !access.isPaired() {
                    hint("当前没有配对（或是一个人模式），不用云端数据库。")
                } else {
                    if let s = cloudStats {
                        VStack(alignment: .leading, spacing: 6) {
                            ProgressView(value: s.usedFraction)
                                .tint(s.usedFraction > 0.8 ? .red : Self.accent)
                            Text(Self.cloudLine(s))
                                .font(.system(size: 12, design: .rounded))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(10)
                        .background(RoundedRectangle(cornerRadius: 10).fill(Color.black.opacity(0.04)))
                    } else {
                        hint("点「看看云端用量」只数一下消息条数（不下载消息内容）。")
                    }

                    HStack(spacing: 8) {
                        Button(cloudLoading ? "读取中…" : "看看云端用量") { refreshCloud() }
                            .controlSize(.small)
                            .disabled(cloudLoading || cloudPruning)
                            .onAppear { if SettingsWindow.demoStoragePage, cloudStats == nil { refreshCloud() } }   // snapshots
                        Button(cloudPruning ? "清理中…" : "清理 \(Self.receiptDays) 天前的提醒回执") { pruneCloud() }
                            .controlSize(.small)
                            .disabled(cloudLoading || cloudPruning)
                    }
                    if let cloudNote {
                        Text(cloudNote).font(.system(size: 11, design: .rounded)).foregroundStyle(Color(red: 0.2, green: 0.55, blue: 0.25))
                    }
                    if let cloudError {
                        Text("⚠︎ \(cloudError)").font(.system(size: 11, design: .rounded)).foregroundStyle(.red)
                    }
                    hint("只删云端的提醒回执（「TA 喝啦」「TA 说等会儿」这类），而且要超过 \(Self.receiptDays) 天、两边都已经读过。文字、表情、爱心、串门、提醒本身都不删；两台电脑上的本地记录不变。")
                }
            }

            Divider().padding(.vertical, -4)

            section("💻 这台电脑") {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("运行日志").font(.system(size: 12, weight: .semibold, design: .rounded))
                            Text("\(localStats.logFileCount) 个文件，共 \(Self.fmt(localStats.logBytes))")
                                .font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("清理日志") { clearLogs() }
                            .controlSize(.small)
                    }

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("本地聊天记录（history.jsonl）").font(.system(size: 12, weight: .semibold, design: .rounded))
                            Text("\(localStats.historyCount) 条消息，共 \(Self.fmt(localStats.historyBytes))")
                                .font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("清理 \(Self.localDays) 天前记录") { pruneLocal() }
                            .controlSize(.small)
                    }
                }
                if let localNote {
                    Text(localNote).font(.system(size: 11, design: .rounded)).foregroundStyle(Color(red: 0.2, green: 0.55, blue: 0.25))
                }
            }
        }
        .padding(22)
        .onAppear { localStats = access.localStats() }
    }

    /// A modal question before anything is deleted; true = the user chose `action`.
    private static func confirm(_ title: String, _ body: String, action: String) -> Bool {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = title
        alert.informativeText = body
        alert.addButton(withTitle: action)
        alert.addButton(withTitle: "取消")
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func clearLogs() {
        guard Self.confirm("清理运行日志？",
                           "会清空这台电脑上噜噜桌宠的运行日志（\(Self.fmt(localStats.logBytes))）。日志只用来排查问题，清掉后从现在开始重新记。聊天记录和设置不受影响。",
                           action: "清理日志") else { return }
        let freed = access.clearLogs()
        localStats = access.localStats()
        localNote = freed > 0 ? "已清理日志，释放 \(Self.fmt(freed))" : "日志已经是空的"
    }

    private func pruneLocal() {
        guard Self.confirm("删除 \(Self.localDays) 天前的本地聊天记录？",
                           "会从这台电脑的「记录」里永久删除 \(Self.localDays) 天前的所有消息（文字、表情、提醒…），删了找不回来，以后也不会再从云端补回来。TA 电脑上的记录和云端的消息不受影响。",
                           action: "删除") else { return }
        let removed = access.pruneLocalHistory(Self.localDays)
        localStats = access.localStats()
        localNote = removed > 0 ? "已从这台电脑删除 \(removed) 条 \(Self.localDays) 天前的记录" : "没有 \(Self.localDays) 天前的本地记录"
    }

    private func refreshCloud() {
        cloudLoading = true
        cloudError = nil
        cloudNote = nil
        Task {
            do {
                let s = try await access.fetchCloudStats()
                await MainActor.run {
                    cloudStats = s
                    cloudLoading = false
                }
            } catch {
                await MainActor.run {
                    cloudError = "读取失败：\(error.localizedDescription)"
                    cloudLoading = false
                }
            }
        }
    }

    private func pruneCloud() {
        guard Self.confirm("清理云端的提醒回执？",
                           "只删除云端「消息」里 \(Self.receiptDays) 天前、两边都已读的提醒回执（「TA 喝啦」「TA 说等会儿」「终于做到了」），别的消息一条都不删。\n两台电脑上的本地记录不变；网页版和以后新装的电脑从云端拉记录时，看不到这些回执。删了不能恢复。",
                           action: "清理回执") else { return }
        cloudPruning = true
        cloudError = nil
        cloudNote = nil
        Task {
            do {
                let res = try await access.pruneCloudReceipts(Self.receiptDays)
                let updated = try? await access.fetchCloudStats()
                await MainActor.run {
                    if let updated { cloudStats = updated }
                    cloudNote = res.cursorMissing ? "有一边还没有已读记录（可能 TA 的版本较旧），这次没有删除任何东西"
                        : res.deleted > 0 ? "已删除 \(res.deleted) 条云端提醒回执"
                        : "没有符合条件的提醒回执（\(Self.receiptDays) 天前且两边都已读）"
                    cloudPruning = false
                }
            } catch {
                await MainActor.run {
                    cloudError = "清理失败：\(error.localizedDescription)"
                    cloudPruning = false
                }
            }
        }
    }

    private static func fmt(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: max(0, bytes), countStyle: .file)
    }

    private static func percent(_ f: Double) -> String {
        f < 0.001 ? "不到 0.1%" : String(format: "%.1f%%", f * 100)
    }

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(Self.accent)
            content()
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, design: .rounded))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}
