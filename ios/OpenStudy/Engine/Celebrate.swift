import Foundation

// MARK: - Celebrations (spec 28, on the iPhone in spec 33)

/// One calm moment at the end of a drill, only for something real (ideas remembered on the iPhone since spec 36).
public enum Celebration: Equatable {
    /// Ideas this drill's own answers made Remembered (spec 26): the learning itself.
    case remembered(count: Int)
    /// The streak reached a milestone with this drill.
    case streak(days: Int)
    /// A topic moved up a level with this lesson.
    case topic(level: Int)
}

/// What the end screen says for a moment: a headline for a streak (a topic keeps the drill's own
/// title), one short line, and how far the ring fills, from and to (0 to 1).
public struct CelebrationWords: Equatable {
    public var title: String?
    public var line: String
    public var from: Double
    public var to: Double
}

public enum CelebrationEngine {
    /// Streak lengths worth a moment.
    public static let milestones = [7, 30, 100, 365]

    static let milestoneLines: [Int: String] = [
        7: "A week of study in a row.",
        30: "A month of study in a row.",
        100: "100 days of study in a row.",
        365: "A year of study in a row.",
    ]

    public static func words(_ c: Celebration) -> CelebrationWords {
        switch c {
        case .remembered(let n):
            return CelebrationWords(title: "\(n) Idea\(n == 1 ? "" : "s") Remembered",
                                    line: "Typed from memory on two days, a week or more after you first saw \(n == 1 ? "it" : "them").", from: 0, to: 1)
        case .streak(let days):
            return CelebrationWords(title: "\(days)-Day Streak", line: milestoneLines[days] ?? "\(days) days of study in a row.", from: 0, to: 1)
        case .topic(let level):
            return CelebrationWords(title: nil,
                                    line: level >= 5 ? "Level 5 of 5, the highest." : "Level \(level) of 5. Finish it again to reach level \(level + 1).",
                                    from: Double(max(0, level - 1)) / 5, to: Double(min(5, level)) / 5)
        }
    }

    /// The milestone this drill reached, if any: the streak crossed it with today's first drill (a free
    /// repair that jumps past one still counts).
    public static func milestone(before: StreakInfo, after: StreakInfo) -> Int? {
        guard !before.studiedToday else { return nil }
        return milestones.reversed().first { before.current < $0 && after.current >= $0 }
    }

    /// The moment for a finished drill, from the library just before its finish and just after: ideas its
    /// own answers made Remembered first (`remembered`, rarest, and the point of studying), then a streak
    /// milestone, then the lesson's new level when it went up. Nothing for a drill that only kept the streak going.
    public static func forDrill(before: Library, after: Library, lessonId: String?, remembered: Int = 0, now: Date = Date(), calendar: Calendar = .current) -> Celebration? {
        if remembered > 0 { return .remembered(count: remembered) }
        if let days = milestone(before: StreakEngine.of(before, now: now, calendar: calendar), after: StreakEngine.of(after, now: now, calendar: calendar)) {
            return .streak(days: days)
        }
        guard let lessonId,
              let was = before.lessons.first(where: { $0.id == lessonId })?.level,
              let is_ = after.lessons.first(where: { $0.id == lessonId })?.level, is_ > was else { return nil }
        return .topic(level: is_)
    }

    /// The usage event's kind.
    public static func kind(_ c: Celebration) -> String {
        switch c {
        case .remembered: return "remembered"
        case .streak: return "streak"
        case .topic: return "topic"
        }
    }
}
