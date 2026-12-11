import Foundation

public struct CustomReminder: Codable, Equatable, Identifiable, Sendable {
    public enum Schedule: Codable, Equatable, Sendable {
        case interval(minutes: Int)
        case daily(minutes: [Int])

        public static let intervalRange = 1...10_080

        public static func parseDailyTimes(_ text: String) -> [Int]? {
            let fields = text.components(separatedBy: CharacterSet(charactersIn: ",，"))
            let times = fields.compactMap { EyeDrops.parseTime($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
            guard !times.isEmpty, times.count == fields.count else { return nil }
            return Set(times).sorted()
        }
    }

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
                return calendar.nextDate(after: anchor, matching: time, matchingPolicy: .strict, repeatedTimePolicy: .first)
            }.min()
        }
    }

    /// Coalesces missed occurrences into one reminder before resuming the regular schedule.
    public mutating func advanceIfDue(at now: Date, calendar: Calendar = .autoupdatingCurrent) -> Bool {
        guard let deadline = deadline(calendar: calendar), deadline <= now else { return false }
        anchor = now
        snoozeUntil = nil
        return true
    }
}
