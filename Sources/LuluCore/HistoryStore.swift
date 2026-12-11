import Foundation

/// Durable local message history (both directions): append-only JSON Lines, one `Message` per line,
/// deduplicated by id (the Firebase push id; a sent message also remembers its `localId`).
///
/// Crash safety: each append is one `write` on an `O_APPEND` descriptor under `flock`, followed by fsync.
/// A torn last line (crash mid-write) is ignored when reading and sealed with a newline before the next
/// append. The file is never rewritten, truncated or deleted — see docs/upgrade-compat.md — with one exception the
/// user asks for and confirms: `prune(olderThan:)` (设置 → 存储), which also records a cut-off in
/// `history.pruned.json` so cloud backfill never brings the pruned messages back.
/// Several stores (or processes) may share one directory; each read picks up what others appended.
public final class HistoryStore: @unchecked Sendable {
    public let fileURL: URL

    private let lock = NSLock()
    private var byId: [String: Message] = [:]
    private var ids = Set<String>()        // push ids and local ids
    private var consumed: UInt64 = 0       // bytes of the file already parsed (always ends at a newline)
    private var sortedCache: [Message]?    // `all()`, rebuilt only after new lines were parsed
    private var fileIno: ino_t = 0         // inode `consumed` refers to; a different one = the file was pruned (rewritten)
    private let prunedURL: URL

    /// Posted on the main queue (object: this store) after messages were added or the history was pruned.
    public static let didChangeNotification = Notification.Name("LuluPet.HistoryStoreDidChange")

    /// `~/Library/Application Support/LuluPet/<profile or "default">`.
    public static func defaultDirectory(profile: String?) -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("LuluPet", isDirectory: true)
            .appendingPathComponent(profile ?? "default", isDirectory: true)
    }

    public init(directory: URL) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        fileURL = directory.appendingPathComponent("history.jsonl")
        prunedURL = directory.appendingPathComponent("history.pruned.json")
    }

    /// Messages older than this (Unix ms) were pruned by the user and are never added again (0 = none).
    /// File `history.pruned.json` = `{"before": ms}`; missing / bad = 0.
    public var prunedBefore: Int64 {
        guard let data = try? Data(contentsOf: prunedURL),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let n = obj["before"] as? NSNumber else { return 0 }
        return max(0, n.int64Value)
    }

    /// Opens `history.jsonl` for appending and takes the cross-process `flock`. If the path was swapped by a prune
    /// while we waited for the lock, the descriptor points at the old (unlinked) file: open again. nil = cannot open.
    private func openLocked() -> FileHandle? {
        for _ in 0..<5 {
            let fd = open(fileURL.path, O_WRONLY | O_APPEND | O_CREAT, 0o600)   // prelaunch-A: private (was 0644)
            guard fd >= 0 else { NSLog("[lulu] history: cannot open %@ (errno %d)", fileURL.path, errno); return nil }
            fchmod(fd, 0o600)   // ... also for a file an older version created world-readable
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            flock(fd, LOCK_EX)
            var a = stat(), b = stat()
            if fstat(fd, &a) == 0, stat(fileURL.path, &b) == 0, a.st_ino == b.st_ino, a.st_dev == b.st_dev { return handle }
            flock(fd, LOCK_UN); try? handle.close()
        }
        NSLog("[lulu] history: file keeps changing under us, giving up this write")
        return nil
    }

    /// All messages, oldest first.
    public func all() -> [Message] {
        lock.lock(); defer { lock.unlock() }
        refresh()
        return sorted()
    }

    /// v0.4 history tab: the newest `limit` messages older than `before` (all when nil), oldest first,
    /// plus whether even older ones exist.
    public func page(limit: Int, before: Message? = nil) -> (messages: [Message], hasMore: Bool) {
        lock.lock(); defer { lock.unlock() }
        refresh()
        return HistoryTimeline.page(sorted(), limit: limit, before: before)
    }

    /// Caller holds `lock`.
    private func sorted() -> [Message] {
        if let sortedCache { return sortedCache }
        let s = byId.values.sorted { ($0.ts, $0.id) < ($1.ts, $1.id) }
        sortedCache = s
        return s
    }

    public var count: Int {
        lock.lock(); defer { lock.unlock() }
        refresh()
        return byId.count
    }

    public func contains(id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        refresh()
        return ids.contains(id)
    }

    /// Appends `message` unless its id (or local id) is already stored. Returns true if written.
    @discardableResult
    public func append(_ message: Message) -> Bool {
        merge([message]) == 1
    }

    /// Appends every message not yet stored, in one write. Returns how many were added.
    @discardableResult
    public func merge(_ messages: [Message]) -> Int {
        lock.lock(); defer { lock.unlock() }
        guard let handle = openLocked() else { return 0 }
        defer { flock(handle.fileDescriptor, LOCK_UN); try? handle.close() }
        refresh()   // under the file lock, so another store's appends are seen before deduping
        let cutoff = prunedBefore   // PR #3 review: pruned messages must not come back through backfill

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var out = Data()
        var added: [Message] = []
        var seen = Set<String>()
        for m in messages where !m.id.isEmpty && m.ts >= cutoff {
            let keys = [m.id] + (m.localId.map { [$0] } ?? [])
            guard !keys.contains(where: { ids.contains($0) || seen.contains($0) }),
                  let line = try? encoder.encode(m) else { continue }
            seen.formUnion(keys)
            out.append(line)
            out.append(0x0A)
            added.append(m)
        }
        guard !out.isEmpty else { return 0 }
        if let size = try? FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? UInt64,
           size > consumed {
            // Unparsed bytes after the last newline: a torn line from a crash. Seal it off.
            out.insert(0x0A, at: 0)
        }
        do {
            try handle.write(contentsOf: out)
            try handle.synchronize()
        } catch {
            NSLog("[lulu] history: write failed: %@", String(describing: error))
            return 0
        }
        refresh()
        postChange()
        return added.count
    }

    private func postChange() {
        DispatchQueue.main.async { [self] in NotificationCenter.default.post(name: Self.didChangeNotification, object: self) }
    }

    /// 设置 → 存储「清理 90 天前记录」: rewrites `history.jsonl` without the messages older than `cutoffMs` and records
    /// the cut-off first (`history.pruned.json`, only ever moves forward), so a later cloud backfill skips them. Runs
    /// under the same cross-process `flock` as `merge`; the new file replaces the old one atomically (rename), and a
    /// writer that was waiting on the old file reopens the new one (`openLocked`). Returns how many were removed.
    @discardableResult
    public func prune(olderThan cutoffMs: Int64) -> Int {
        lock.lock(); defer { lock.unlock() }
        guard let handle = openLocked() else { return 0 }
        defer { flock(handle.fileDescriptor, LOCK_UN); try? handle.close() }
        refresh()
        let before = sorted()
        let kept = before.filter { $0.ts >= cutoffMs }
        let removed = before.count - kept.count
        let mark = max(prunedBefore, cutoffMs)
        do {
            let json = try JSONSerialization.data(withJSONObject: ["before": mark])
            try json.write(to: prunedURL, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: prunedURL.path)
        } catch {
            NSLog("[lulu] history: cannot record the prune cut-off, not pruning: %@", String(describing: error))
            return 0
        }
        guard removed > 0, rewrite(kept) else { return 0 }
        NSLog("[lulu] history: pruned %ld messages older than %lld (%ld kept)", removed, cutoffMs, kept.count)
        return removed
    }

    /// v0.26 「重发」 of a message that did not go out: the old copy leaves the record (the resend is a new message).
    /// Same file rewrite as `prune`. Returns how many were removed.
    @discardableResult
    public func remove(ids: Set<String>) -> Int {
        lock.lock(); defer { lock.unlock() }
        guard !ids.isEmpty, let handle = openLocked() else { return 0 }
        defer { flock(handle.fileDescriptor, LOCK_UN); try? handle.close() }
        refresh()
        let before = sorted()
        let kept = before.filter { !ids.contains($0.id) }
        let removed = before.count - kept.count
        guard removed > 0, rewrite(kept) else { return 0 }
        return removed
    }

    /// Caller holds `lock` and the file lock: replaces `history.jsonl` with `kept` (atomic rename), re-reads, posts.
    private func rewrite(_ kept: [Message]) -> Bool {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var out = Data()
        for m in kept {
            if let line = try? encoder.encode(m) {
                out.append(line)
                out.append(0x0A)
            }
        }
        let tmpURL = fileURL.deletingLastPathComponent().appendingPathComponent("history.jsonl.tmp")
        do {
            try out.write(to: tmpURL)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmpURL.path)
            guard rename(tmpURL.path, fileURL.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        } catch {
            try? FileManager.default.removeItem(at: tmpURL)
            NSLog("[lulu] history: rewrite failed: %@", String(describing: error))
            return false
        }
        refresh()   // new inode: re-reads from the start
        postChange()
        return true
    }

    /// Exports the full history file size in bytes (0 if missing).
    public var fileSizeBytes: Int64 {
        (try? FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? Int64) ?? 0
    }

    /// Parses complete lines appended since the last read. Caller holds `lock`.
    private func refresh() {
        guard let h = try? FileHandle(forReadingFrom: fileURL) else { return }
        defer { try? h.close() }
        var st = stat()
        if fstat(h.fileDescriptor, &st) == 0, st.st_ino != fileIno {
            // First read, or the file was replaced by a prune (here or in another process): parse it from the start.
            if fileIno != 0 { byId = [:]; ids = []; sortedCache = nil }
            fileIno = st.st_ino
            consumed = 0
        }
        guard (try? h.seek(toOffset: consumed)) != nil,
              let data = try? h.readToEnd(), let lastNewline = data.lastIndex(of: 0x0A) else { return }
        let complete = data[data.startIndex...lastNewline]
        consumed += UInt64(complete.count)
        let decoder = JSONDecoder()
        for line in complete.split(separator: 0x0A) {
            guard let m = try? decoder.decode(Message.self, from: Data(line)), !m.id.isEmpty else { continue }  // torn/corrupt line
            ids.insert(m.id)
            if let l = m.localId { ids.insert(l) }
            if byId[m.id] == nil { byId[m.id] = m; sortedCache = nil }
        }
    }
}
