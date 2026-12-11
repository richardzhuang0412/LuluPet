import AppKit
import LuluCore
import LuluSync
import SwiftUI

/// Settings 「群」: create (噜噜中转 or 自己的 Firebase), join by pasting a G1 code (as a new member, or 「我已经在群里，是 X」
/// for a second device), my profile (nickname, 噜噜 / 噜妹, colour of 8, outfit), members, rename, 换新群码, leave,
/// 删除我们群的数据. The code is masked like pair codes.
@MainActor
final class GroupSettingsModel: ObservableObject {
    struct Row: Identifiable, Equatable { var id: String; var nick: String; var color: Int; var online: Bool; var mine: Bool; var outfit: String }

    private weak var controller: GroupController?

    @Published var inGroup = false
    @Published var name = ""
    @Published var code = ""
    @Published var showCode = false
    @Published var serverLine = ""
    @Published var members: [Row] = []
    @Published var status: String?
    @Published var busy = false
    @Published var message: String?

    // My profile (create / join / edit)
    @Published var nick = ""
    @Published var character: PetCharacter = .lulu
    @Published var color = 0
    @Published var outfit = ""

    // Create
    @Published var server: ServerKind = .hosted
    @Published var databaseURL = ""
    @Published var newName = ""
    // Join
    @Published var invite = ""
    @Published var peekName: String?
    @Published var peekMembers: [GroupMember] = []
    @Published var peeked = false
    @Published var renameDraft = ""

    init(controller: GroupController) { self.controller = controller }

    func outfits(_ c: PetCharacter) -> [(id: String, label: String)] {
        guard let ctl = controller, let role = Role(rawValue: c.rawValue) else { return [] }
        let labels = ctl.env.sprites.labels(for: role), trials = ctl.env.sprites.trials(for: role)
        // v0.28 trial outfits last, marked 试玩 (like 选择造型 → 试玩造型).
        return ctl.env.sprites.regularOutfits(for: role).map { ($0, labels[$0] ?? $0) }
            + ctl.env.sprites.outfits(for: role).filter(trials.contains).map { ($0, (labels[$0] ?? $0) + "（试玩）") }
    }

    func refresh() {
        guard let ctl = controller else { return }
        inGroup = ctl.inGroup
        if let c = ctl.config {
            name = ctl.groupName
            code = c.code
            serverLine = c.server == .hosted ? "噜噜中转（端到端加密）" : "自己的 Firebase：\(c.databaseURL ?? "")"
            if !busy {
                nick = c.profile.nick
                character = c.profile.character
                color = c.profile.color
                outfit = c.profile.outfit ?? outfits(c.profile.character).first?.id ?? ""
            }
            let ch = ctl.channel
            let online = Set(ch?.onlineSlots() ?? [])
            members = (ch?.members.values.sorted { $0.slot < $1.slot } ?? []).map {
                Row(id: $0.slot, nick: $0.nick, color: $0.color, online: online.contains($0.slot) || $0.slot == c.slot, mine: $0.slot == c.slot,
                    outfit: $0.outfit ?? "")
            }
            switch ch?.state {
            case .closed?: status = "这个群换了新群码，问问朋友要新码"
            case .removed(let r)?: status = r
            case .problem(let p)?: status = p
            case .offline?: status = (ch?.trouble ?? .unreachable).loungeNote   // v0.26: the real reason
            default: status = nil
            }
        } else {
            code = ""
            members = []
            status = nil
            if nick.isEmpty { nick = "我" }
            if outfit.isEmpty { outfit = outfits(character).first?.id ?? "" }
        }
    }

    var profile: GroupProfile {
        GroupProfile(nick: GroupProfile.cleanNick(nick), character: character, color: GroupColors.clamp(color), outfit: outfit.isEmpty ? nil : outfit)
    }

    /// 「已经有 2 只经典噜噜啦，要不要换个造型？」
    var sameLookHint: String? {
        let same = peekMembers.filter { $0.character == character && ($0.outfit ?? "") == outfit }.count
        guard same >= 1 else { return nil }
        let label = outfits(character).first { $0.id == outfit }?.label ?? outfit
        return "已经有 \(same) 只\(label)\(character.displayName)啦，要不要换个造型？"
    }

    private func run(_ work: @escaping () async throws -> String?) {
        busy = true
        message = nil
        Task { @MainActor in
            do { message = try await work() }
            catch let e as GroupSetup.Failure {
                switch e {
                case .full: message = "这个群满了（最多 8 人）"
                case .closed: message = "这个群换了新群码，问问朋友要新码"
                case .bad(let s): message = s
                }
            } catch {
                message = GroupClient.problem(error, server: server) ?? "没成功，等会儿再试"
            }
            busy = false
            refresh()
        }
    }

    func create() {
        guard let ctl = controller else { return }
        let p = profile, s = server, url = databaseURL.trimmingCharacters(in: .whitespaces), n = newName.trimmingCharacters(in: .whitespaces)
        if s == .firebase, !(url.hasPrefix("https://") || url.hasPrefix("http://")) { message = "填一下你们 Firebase 数据库的地址"; return }
        run {
            let cfg = try await GroupSetup.create(server: s, databaseURL: s == .firebase ? url : nil, profile: p, name: n.isEmpty ? nil : n,
                                                  app: ctl.env.appVersion(), defaults: ctl.env.store.defaults)
            ctl.adopt(cfg)
            return "建好了！点「复制邀请」发到微信群"
        }
    }

    /// The pasted invite's code and server (a database URL in the text = 自己的 Firebase).
    private var parsedInvite: (code: String, server: ServerKind, url: String?)? {
        guard let p = GroupInvite.parse(invite) else { return nil }
        return (p.code, p.databaseURL == nil ? .hosted : .firebase, p.databaseURL)
    }

    func peek() {
        guard let ctl = controller else { return }
        guard let p = parsedInvite else { message = "没找到群码（G1- 开头的 30 个字符）"; return }
        server = p.server
        run { [weak self] in
            let r = try await GroupSetup.peek(code: p.code, server: p.server, databaseURL: p.url, defaults: ctl.env.store.defaults)
            self?.peekName = r.name
            self?.peekMembers = r.members
            self?.peeked = true
            self?.color = GroupColors.firstFree(used: r.members.map(\.color))
            return r.members.count >= GroupSlot.maxMembers ? "这个群满了（最多 8 人）" : nil
        }
    }

    func joinNew() {
        guard let ctl = controller, let p = parsedInvite else { return }
        let prof = profile
        run {
            let cfg = try await GroupSetup.join(code: p.code, server: p.server, databaseURL: p.url, profile: prof, app: ctl.env.appVersion(),
                                                defaults: ctl.env.store.defaults)
            ctl.adopt(cfg)
            return "加入了！"
        }
    }

    /// 「我已经在群里，是 X」: this Mac becomes another device of that member (same slot, same claim key).
    func joinAs(_ m: GroupMember) {
        guard let ctl = controller, let p = parsedInvite,
              let cfg = GroupSetup.rejoin(code: p.code, server: p.server, databaseURL: p.url, as: m, name: peekName) else { return }
        ctl.adopt(cfg)
        message = "这台 Mac 现在也是「\(m.nick)」"
        refresh()
    }

    func saveProfile() {
        guard let ctl = controller else { return }
        let p = profile
        run { try await ctl.updateProfile(p); return "改好了" }
    }

    func renameNow() {
        guard let ctl = controller else { return }
        let n = renameDraft.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty else { return }
        run { try await ctl.rename(n); return "群名改好了" }
    }

    func copyInvite() {
        guard let c = controller?.config else { return }
        let pb = PairingDraft.pasteboard
        pb.clearContents()
        pb.setString(GroupInvite.text(code: c.code, server: c.server, databaseURL: c.databaseURL), forType: .string)
        message = "邀请已复制，发到微信群就行"
    }

    private func confirm(_ title: String, _ text: String, ok: String) -> Bool {
        if DemoHooks.enabled { return true }
        let a = NSAlert()
        a.messageText = title
        a.informativeText = text
        a.addButton(withTitle: ok)
        a.addButton(withTitle: "取消")
        return a.runModal() == .alertFirstButtonReturn
    }

    func recode() {
        guard let ctl = controller, confirm("换新群码？", "会建一个新群（新码、新钥匙），旧码以后不能用。新码只发给还要留下的人。群记录里会写一行「你 换了群码」。", ok: "换新群码") else { return }
        run {
            let code = try await ctl.recode()
            return "新群码：\(GroupCode.masked(code))，点「复制邀请」私下发给要留下的人"
        }
    }

    func leave() {
        guard let ctl = controller, confirm("退出这个群？", "你的宠物会离开客厅；你发过的消息留在群里（显示成灰色名字）。", ok: "退出") else { return }
        run { try await ctl.leave(deleteLocal: false); return "已经退出了" }
    }

    func deleteData() {
        guard let ctl = controller, confirm("删除我们群的数据？", "服务器上这个群的一切（消息、成员、在线状态）都会删掉，所有人都看不到了。不能恢复。", ok: "删除") else { return }
        run { try await ctl.deleteGroupData(); return "群的数据删掉了" }
    }
}

struct GroupSettingsPage: View {
    @ObservedObject var model: GroupSettingsModel
    private static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)

    var body: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 14) {
                if model.inGroup { inGroup } else { noGroup }
                if let m = model.message { Text(m).font(.system(size: 12, design: .rounded)).foregroundStyle(Self.accent) }
            }
            .padding(.horizontal, 22).padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: 420, height: 520)
        .disabled(model.busy)
        .onAppear { model.refresh() }
    }

    private func section(_ title: String) -> some View {
        Text(title).font(.system(size: 13, weight: .bold, design: .rounded))
    }

    private var profileEditor: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("昵称").frame(width: 44, alignment: .leading)
                TextField("≤ 8 个字", text: $model.nick).textFieldStyle(.roundedBorder).frame(width: 150)
            }
            HStack {
                Text("角色").frame(width: 44, alignment: .leading)
                Picker("", selection: $model.character) {
                    Text("噜噜").tag(PetCharacter.lulu)
                    Text("噜妹").tag(PetCharacter.lumei)
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 150)
                .onChange(of: model.character) { _, c in model.outfit = model.outfits(c).first?.id ?? "" }
            }
            HStack {
                Text("颜色").frame(width: 44, alignment: .leading)
                ForEach(0..<GroupColors.hex.count, id: \.self) { i in
                    Circle().fill(Color(nsColor: LoungeStyle.member(i))).frame(width: 18, height: 18)
                        .overlay(Circle().stroke(Color.primary, lineWidth: model.color == i ? 2 : 0))
                        .onTapGesture { model.color = i }
                        .help(GroupColors.names[i])
                }
            }
            HStack {
                Text("造型").frame(width: 44, alignment: .leading)
                Picker("", selection: $model.outfit) {
                    ForEach(model.outfits(model.character), id: \.id) { o in Text(o.label).tag(o.id) }
                }
                .labelsHidden().frame(width: 150)
            }
            if let hint = model.sameLookHint { Text(hint).font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary) }
        }
        .font(.system(size: 12, design: .rounded))
    }

    private var noGroup: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("群 = 2–8 个朋友，大家的宠物都在一个「客厅」小窗里，位置实时同步。你和 TA 的配对照旧，桌面上的宠物还是你们俩的。")
                .font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            section("我在群里的样子")
            profileEditor
            Divider()
            section("建一个群")
            Picker("", selection: $model.server) {
                Text("噜噜中转").tag(ServerKind.hosted)
                Text("自己的 Firebase").tag(ServerKind.firebase)
            }
            .pickerStyle(.segmented).labelsHidden().frame(width: 260)
            Text(model.server == .hosted ? "作者的服务器，消息端到端加密，服务器看不到内容。" : "用你们自己的 Firebase（要先在规则里加 groups 段，见 docs/firebase-setup.md）。")
                .font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if model.server == .firebase {
                TextField("https://xxx-default-rtdb.firebaseio.com", text: $model.databaseURL).textFieldStyle(.roundedBorder)
            }
            HStack {
                TextField("群名（可以不填，≤ 12 字）", text: $model.newName).textFieldStyle(.roundedBorder).frame(width: 200)
                Button("建群") { model.create() }.demoAnchor("group-create")
            }
            Divider()
            section("加入朋友的群")
            HStack {
                TextField("粘贴邀请（G1-…）", text: $model.invite).textFieldStyle(.roundedBorder)
                Button("看看这个群") { model.peek() }
            }
            if model.peeked {
                Text(model.peekName.map { "「\($0)」" } ?? "这个群" + "现在有 \(model.peekMembers.count) 人")
                    .font(.system(size: 12, design: .rounded))
                Button("我是新成员，加入") { model.joinNew() }.disabled(model.peekMembers.count >= GroupSlot.maxMembers)
                if !model.peekMembers.isEmpty {
                    Text("我已经在群里了（这是我的另一台设备），我是：").font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                    HStack {
                        ForEach(model.peekMembers, id: \.slot) { m in
                            Button(m.nick) { model.joinAs(m) }
                        }
                    }
                }
            }
        }
    }

    private var inGroup: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("🏠 \(model.name)").font(.system(size: 15, weight: .bold, design: .rounded))
                Spacer()
            }
            if let s = model.status { Text(s).font(.system(size: 12, design: .rounded)).foregroundStyle(.red) }
            HStack(spacing: 8) {
                Text("群码").font(.system(size: 12, design: .rounded))
                Text(model.showCode ? model.code : GroupCode.masked(model.code)).font(.system(size: 12, design: .monospaced))
                Button(model.showCode ? "隐藏" : "显示") { model.showCode.toggle() }
                Button("复制邀请") { model.copyInvite() }
            }
            Text(model.serverLine).font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
            Divider()
            section("成员（\(model.members.count)/8）")
            ForEach(model.members) { r in
                HStack(spacing: 6) {
                    Circle().fill(Color(nsColor: LoungeStyle.member(r.color))).frame(width: 9, height: 9)
                    Text(r.nick + (r.mine ? "（我）" : "")).font(.system(size: 12, weight: r.mine ? .bold : .regular, design: .rounded))
                    Text(r.online ? "在线" : "不在").font(.system(size: 11, design: .rounded)).foregroundStyle(r.online ? .green : .secondary)
                }
            }
            Divider()
            section("我在群里的样子")
            profileEditor
            Button("保存我的资料") { model.saveProfile() }
            Divider()
            HStack {
                TextField("新群名", text: $model.renameDraft).textFieldStyle(.roundedBorder).frame(width: 160)
                Button("改群名") { model.renameNow() }
            }
            Text("没有群主：谁都能改群名、换码，群记录里会写一行。").font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
            HStack {
                Button("换新群码…") { model.recode() }
                Button("退出这个群…") { model.leave() }
                Button("删除我们群的数据…") { model.deleteData() }
            }
            Text("想让某个人离开群 = 换新群码，只把新码私下发给要留下的人。").font(.system(size: 11, design: .rounded)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The 「群」 page on its own (🍊 → 群… when Settings is not open, and the test hooks).
@MainActor
enum GroupSettingsWindow {
    private static var window: NSWindow?

    @discardableResult
    static func show(model: GroupSettingsModel) -> NSWindow {
        if let w = window { w.orderFrontRegardless(); return w }
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 520), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        w.title = "噜噜桌宠 · 群"
        w.appearance = NSAppearance(named: .aqua)
        w.isReleasedWhenClosed = false
        w.setLuluLevel(.normal)
        w.contentView = NSHostingView(rootView: GroupSettingsPage(model: model).tint(Color(red: 0.91, green: 0.54, blue: 0.29)))
        w.center()
        if !Offscreen.enabled { NSApp.activate(ignoringOtherApps: true); w.makeKeyAndOrderFront(nil) } else { w.orderFrontRegardless() }
        window = w
        return w
    }
}
