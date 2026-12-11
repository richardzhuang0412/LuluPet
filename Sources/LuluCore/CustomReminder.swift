import Foundation

/// 自定义提醒 (PR #5, Mac only): the user's own reminders, by interval or at fixed local times every day.
/// Stored locally under the defaults key `customReminders` (docs/upgrade-compat.md §34); never synced.
public struct CustomReminder: Codable, Equatable, Identifiable, Sendable {
    public enum Schedule: Codable, Equatable, Sendable {
        case interval(minutes: Int)
        case daily(minutes: [Int])

        public static let intervalRange = 1...10_080
        /// At most this many fixed times a day.
        public static let maxDailyTimes = 24

        /// "10:00, 12:00, 16:00" → minutes after midnight, sorted, without duplicates. Accepts `,` `，` `、` `;` `；`
        /// and spaces between times, `:` or `：`, one- or two-digit hours ("9:30"); empty fields (a trailing comma)
        /// are ignored. nil when a field is not a time, when there is none, or more than `maxDailyTimes`.
        public static func parseDailyTimes(_ text: String) -> [Int]? {
            let fields = text.components(separatedBy: CharacterSet(charactersIn: ",，、;；").union(.whitespacesAndNewlines))
                .filter { !$0.isEmpty }
            var times: Set<Int> = []
            for field in fields {
                guard let minute = parseTime(field) else { return nil }
                times.insert(minute)
            }
            guard !times.isEmpty, times.count <= maxDailyTimes else { return nil }
            return times.sorted()
        }

        /// "9:30" / "09:30" / "09：30" → 570.
        static func parseTime(_ field: String) -> Int? {
            let parts = field.replacingOccurrences(of: "：", with: ":").split(separator: ":", omittingEmptySubsequences: false)
            guard parts.count == 2, (1...2).contains(parts[0].count), parts[1].count == 2,
                  parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
                  let h = Int(parts[0]), let m = Int(parts[1]), h < 24, m < 60 else { return nil }
            return h * 60 + m
        }
    }

    /// The bubble shows the title: at most this many characters.
    public static let titleLimit = 40
    /// At most this many reminders.
    public static let maxCount = 20
    /// An occurrence (or a 「等会儿」) missed by longer than this — the Mac slept, the app was off, the pet hidden — is
    /// skipped instead of shown late (same window as the eye-drop catch-up, `EyeDrops.catchUpMs`).
    public static let catchUp: TimeInterval = 7_200

    public let id: UUID
    public let title: String
    public let schedule: Schedule
    // The schedule starts here when enabled and moves forward each time it fires. Paused reminders have no anchor.
    public private(set) var anchor: Date?
    public private(set) var snoozeUntil: Date?

    public init(id: UUID = UUID(), title: String, schedule: Schedule, anchor: Date?) {
        self.id = id
        self.title = title
        self.schedule = schedule
        self.anchor = anchor
    }

    public func edited(title: String, schedule: Schedule, enabled: Bool, at now: Date) -> Self {
        var reminder = Self(id: id, title: title, schedule: schedule, anchor: enabled ? now : nil)
        if enabled, schedule == self.schedule, let anchor {
            reminder.anchor = anchor
            reminder.snoozeUntil = snoozeUntil
        }
        return reminder
    }

    public mutating func snooze(at now: Date, delay: TimeInterval = ActiveTimeReminder.snoozeDelay) {
        guard anchor != nil else { return }
        snoozeUntil = now.addingTimeInterval(delay)
    }

    public func deadline(calendar: Calendar = .autoupdatingCurrent) -> Date? {
        guard let anchor else { return nil }
        if let snoozeUntil { return snoozeUntil }
        switch schedule {
        case .interval(let minutes):
            guard Schedule.intervalRange.contains(minutes) else { return nil }
            return anchor.addingTimeInterval(TimeInterval(minutes) * 60)
        case .daily(let minutes):
            return minutes.compactMap { minute -> Date? in
                guard (0..<1440).contains(minute) else { return nil }
                let time = DateComponents(hour: minute / 60, minute: minute % 60, second: 0)
                // A time the clocks skip (DST spring-forward) fires at the next existing time; a repeated hour once.
                return calendar.nextDate(after: anchor, matching: time, matchingPolicy: .nextTime, repeatedTimePolicy: .first)
            }.min()
        }
    }

    /// Due: restarts the schedule from `now` and returns true when the bubble should show. Missed occurrences
    /// coalesce into one; when the latest of them is more than `catchUp` old the schedule restarts silently
    /// (returns false, but the reminder changed: save it).
    public mutating func advanceIfDue(at now: Date, calendar: Calendar = .autoupdatingCurrent) -> Bool {
        guard let deadline = deadline(calendar: calendar), deadline <= now else { return false }
        var latest = deadline
        if snoozeUntil == nil, case .daily(let minutes) = schedule {
            // The most recent fixed time that has passed (10:00 and 16:00 missed, now 17:00 → 16:00, shown).
            for minute in minutes where (0..<1440).contains(minute) {
                let time = DateComponents(hour: minute / 60, minute: minute % 60, second: 0)
                if let d = calendar.nextDate(after: now.addingTimeInterval(1), matching: time, matchingPolicy: .nextTime,
                                             repeatedTimePolicy: .first, direction: .backward), d <= now, d > latest {
                    latest = d
                }
            }
        }
        anchor = now
        snoozeUntil = nil
        return now.timeIntervalSince(latest) <= Self.catchUp
    }
}
