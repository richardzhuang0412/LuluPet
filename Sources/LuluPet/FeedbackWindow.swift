import AppKit
import LuluCore
import SwiftUI

// v0.29 💬 意见反馈: 🍊 menu 「意见反馈…」 and 设置 → 通用 「💬 意见反馈…」. The rules (payload, limits, answers) are
// LuluCore `Feedback`; the draft lives in the profile's defaults until it has been sent.

@MainActor
final class FeedbackModel: ObservableObject {
    enum Status: Equatable { case idle, sending, sent, failed(String) }

    @Published var category: FeedbackCategory { didSet { edited() } }
    @Published var text: String { didSet { if text.utf16.count > Feedback.maxText { text = Self.cut(text, Feedback.maxText) }; edited() } }
    @Published var contact: String { didSet { if contact.utf16.count > Feedback.maxContact { contact = Self.cut(contact, Feedback.maxContact) }; edited() } }

    /// At most `max` UTF-16 units (like the web's maxlength), never splitting a character.
    private static func cut(_ s: String, _ max: Int) -> String {
        var t = s
        while t.utf16.count > max { t.removeLast() }
        return t
    }
    @Published private(set) var status: Status = .idle

    let version: String?
    private let defaults: UserDefaults
    private let relay: () -> String
    private let session: URLSession
    private var loading = true

    init(defaults: UserDefaults, version: String?, relay: @escaping () -> String, session: URLSession = .shared) {
        self.defaults = defaults; self.version = version; self.relay = relay; self.session = session
        let d = FeedbackDraft.load(from: defaults)
        category = d.category; text = d.text; contact = d.contact
        loading = false
    }

    private var draft: FeedbackDraft { FeedbackDraft(category: category, text: text, contact: contact) }

    private func edited() {
        guard !loading else { return }
        draft.save(to: defaults)
        if case .failed = status { status = .idle }
    }

    var count: Int { Feedback.length(text) }
    var problem: Feedback.Problem? { Feedback.validate(text: text, contact: contact) }
    var canSend: Bool { status != .sending && problem == nil }
    var sentAlong: String { Feedback.sentAlongLine(version: version) }

    func send() {
        guard status != .sending else { return }
        if let p = problem { status = .failed(Feedback.message(p)); return }
        guard let payload = Feedback.payload(draft, version: version) else { return }
        status = .sending
        let base = relay(), session = session
        NSLog("[lulu] feedback: sending (%@, %ld chars, contact %@)", payload.category.rawValue, payload.text.utf16.count, payload.contact == nil ? "no" : "yes")
        Task { [weak self] in
            let outcome = await Feedback.send(payload, base: base, session: session)
            NSLog("[lulu] feedback: %@", String(describing: outcome))
            guard let self else { return }
            if outcome == .sent {
                FeedbackDraft.clear(in: self.defaults)
                self.loading = true
                self.text = ""; self.contact = ""
                self.loading = false
                self.status = .sent
            } else {
                self.status = .failed(Feedback.message(outcome))   // the text stays, and so does the draft
            }
        }
    }

    func again() { status = .idle }
}

final class FeedbackWindow: NSWindow {
    let model: FeedbackModel

    init(model: FeedbackModel) {
        self.model = model
        super.init(contentRect: NSRect(x: 0, y: 0, width: 420, height: 440),
                   styleMask: [.titled, .closable], backing: .buffered, defer: false)
        appearance = NSAppearance(named: .aqua)   // drawn light like Settings, also in Dark Mode
        title = "噜噜桌宠 · 意见反馈"
        isReleasedWhenClosed = false
        setLuluLevel(.normal)
        contentView = NSHostingView(rootView: FeedbackView(model: model))
        setContentSize(NSSize(width: 420, height: 440))
        center()
    }

    func show() {
        if Offscreen.enabled { orderFront(nil); return }
        DockPresence.shared.acquire("feedback")
        NSApp.activate()
        makeKeyAndOrderFront(nil)
    }

    override func close() {
        super.close()
        DockPresence.shared.release("feedback")
    }
}

private struct FeedbackView: View {
    @ObservedObject var model: FeedbackModel
    private static let accent = Color(red: 0.91, green: 0.54, blue: 0.29)
    private static let ok = Color(red: 0.36, green: 0.62, blue: 0.38)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text("💬").font(.system(size: 26))
                VStack(alignment: .leading, spacing: 2) {
                    Text("意见反馈").font(.system(size: 17, weight: .bold, design: .rounded))
                    Text("遇到问题、想要的功能、想夸夸，都可以告诉作者").font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
                }
            }
            if model.status == .sent { thanks } else { form }
        }
        .padding(22)
        .frame(width: 420, height: 440, alignment: .top)
        .tint(Self.accent)
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("", selection: $model.category) {
                ForEach(FeedbackCategory.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            ZStack(alignment: .topLeading) {
                TextEditor(text: $model.text)
                    .font(.system(size: 13, design: .rounded))
                    .scrollContentBackground(.hidden)
                    .padding(6)
                if model.text.isEmpty {
                    Text(model.category.placeholder)
                        .font(.system(size: 13, design: .rounded))
                        .foregroundStyle(Color(white: 0.6))
                        .padding(.horizontal, 11).padding(.vertical, 6)
                        .allowsHitTesting(false)
                }
            }
            .frame(height: 150)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .textBackgroundColor)))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.gray.opacity(0.35), lineWidth: 1))
            .disabled(model.status == .sending)
            HStack {
                Spacer()
                Text(verbatim: "\(model.count) / \(Feedback.maxText)")
                    .font(.system(size: 11, design: .rounded).monospacedDigit())
                    .foregroundStyle(model.count > Feedback.maxText ? Color.red : Color.secondary)
            }
            .padding(.top, -6)
            VStack(alignment: .leading, spacing: 4) {
                Text("联系方式（选填，比如小红书昵称 / 邮箱）").font(.system(size: 12, weight: .semibold, design: .rounded))
                TextField("比如小红书昵称 / 邮箱", text: $model.contact)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12, design: .rounded))
                    .disabled(model.status == .sending)
            }
            Text(model.sentAlong)
                .font(.system(size: 11, design: .rounded))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            HStack(spacing: 10) {
                statusLine
                Spacer(minLength: 0)
                Button(model.status == .sending ? "发送中…" : "发送") { model.send() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!model.canSend)
            }
        }
    }

    @ViewBuilder private var statusLine: some View {
        switch model.status {
        case .sending:
            Text("正在发送…").font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
        case .failed(let msg):
            Text(msg).font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(Color(red: 0.8, green: 0.25, blue: 0.2))
        default:
            EmptyView()
        }
    }

    private var thanks: some View {
        VStack(spacing: 10) {
            Spacer()
            Text("🥰").font(.system(size: 40))
            Text("谢谢！已经收到啦").font(.system(size: 17, weight: .bold, design: .rounded)).foregroundStyle(Self.ok)
            Text("作者会看到的～").font(.system(size: 12, design: .rounded)).foregroundStyle(.secondary)
            Button("再写一条") { model.again() }.controlSize(.small).padding(.top, 4)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}
