import Foundation

// MARK: - The kind streak (spec 27, on the iPhone in spec 32)

/// The streak as of a moment. Days in a row make it; one missed day between two streak days is
/// repaired for free when you study the day after it, at most once in 7 days, and the repaired day counts.
public struct StreakInfo: Equatable {
    /// Days in a row, repaired days included, while the streak is alive (ending today or yesterday, or
    /// the day before with a free repair ready). 0 otherwise.
    public var current = 0
    /// The longest streak there has been, over every recorded day: never less than `stats.longestStreak`.
    public var longest = 0
    public var studiedToday = false
    /// Yesterday was missed and a free repair is ready: studying today repairs it.
    public var repairReady = false
    /// Studying today repaired yesterday.
    public var repairedYesterday = false
    /// The next date a free repair can be used, when the last one was less than 7 days ago.
    public var nextRepair: String?

    public init(current: Int = 0, longest: Int = 0, studiedToday: Bool = false, repairReady: Bool = false, repairedYesterday: Bool = false, nextRepair: String? = nil) {
        self.current = current; self.longest = longest; self.studiedToday = studiedToday
        self.repairReady = repairReady; self.repairedYesterday = repairedYesterday; self.nextRepair = nextRepair
    }

    /// The quiet line under the streak on the end screen: what tomorrow brings, and a free repair when one was used.
    public var note: String {
        let next = "Come back tomorrow for day \(current + 1)."
        return repairedYesterday ? "You missed yesterday, so it was repaired for free. \(next)" : next
    }

    /// Home's line while there is a streak (nil without one).
    public var homeLine: String? {
        guard current > 0 else { return nil }
        if studiedToday { return "\(current)-day streak." }
        if repairReady { return "\(current)-day streak. You missed yesterday. Study today and it is repaired for free." }
        return "\(current)-day streak. Study today to keep it going."
    }
}

/// A streak day is a local date on which a drill was finished (a lesson, a review, a Practice Test or its
/// review of misses), whatever XP it earned. It is kept as a day in `stats.dayXP` (0 when nothing was typed
/// from memory), so days from the web, a backup or an import count too. The streak is worked out from the
/// days each time; only the longest is also kept, so it never goes down.
public enum StreakEngine {
    /// Days that must pass between two free repairs.
    public static let repairEveryDays = 7

    private static let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    static func isDay(_ s: String) -> Bool { s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil }

    private static func date(_ day: String) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return utc.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }

    /// A date key moved by `n` calendar days ("2026-03-01", -1 is "2026-02-28").
    public static func shift(_ day: String, _ n: Int) -> String {
        guard let d = date(day), let m = utc.date(byAdding: .day, value: n, to: d) else { return day }
        return DayKey.of(m, calendar: utc)
    }

    /// Calendar days from `a` to `b` (b - a), so a clock change never moves it.
    public static func diff(_ a: String, _ b: String) -> Int {
        guard let da = date(a), let db = date(b) else { return 0 }
        return Int((db.timeIntervalSince(da) / 86_400).rounded())
    }

    /// Every recorded streak day, in order, including one still ahead of the local date (recorded in a
    /// time zone further east, before a trip or a clock change).
    static func recordedDays(_ lib: Library) -> [String] {
        lib.stats.dayXP.keys.filter(isDay).sorted()
    }

    /// The streak as of `now`.
    public static func of(_ lib: Library, now: Date = Date(), calendar: Calendar = .current) -> StreakInfo {
        let today = DayKey.of(now, calendar: calendar)
        let yesterday = shift(today, -1)
        var run = 0, longest = 0
        var prev: String?
        var lastRepair: String?
        // The run, last day and last repair as of today; days after today only count toward the longest.
        var todayRun = 0
        var last: String?
        var repairedOn: String?
        func canRepair(after repair: String?, _ missed: String) -> Bool { repair.map { diff($0, missed) >= repairEveryDays } ?? true }
        for d in recordedDays(lib) {
            let gap = prev.map { diff($0, d) }
            if gap == 1 {
                run += 1
            } else if gap == 2 && canRepair(after: lastRepair, shift(d, -1)) {
                lastRepair = shift(d, -1)
                run += 2
            } else {
                run = 1
            }
            longest = max(longest, run)
            prev = d
            if d <= today { todayRun = run; last = d; repairedOn = lastRepair }
        }
        var out = StreakInfo(longest: max(longest, lib.stats.longestStreak), studiedToday: last == today)
        guard let last else { return out }
        let since = diff(last, today)
        if since <= 1 {
            out.current = todayRun
        } else if since == 2 && canRepair(after: repairedOn, yesterday) {
            out.current = todayRun
            out.repairReady = true
        }
        out.repairedYesterday = out.studiedToday && repairedOn == yesterday
        if let r = repairedOn, diff(r, today) < repairEveryDays { out.nextRepair = shift(r, repairEveryDays) }
        return out
    }

    /// Records today as a streak day (a drill was finished) and keeps the longest streak.
    public static func recordDay(_ lib: inout Library, now: Date = Date(), calendar: Calendar = .current) {
        let today = DayKey.of(now, calendar: calendar)
        // The longest before today's day is added too: a day before the last one (the clock set back)
        // can move a free repair and shorten a run.
        keepLongest(&lib, now: now, calendar: calendar)
        if lib.stats.dayXP[today] == nil { lib.stats.dayXP[today] = 0 }
        keepLongest(&lib, now: now, calendar: calendar)
    }

    /// Keeps the longest streak in `stats.longestStreak`, so a day added later (from a backup) that moves
    /// a free repair never lowers it.
    public static func keepLongest(_ lib: inout Library, now: Date = Date(), calendar: Calendar = .current) {
        let longest = of(lib, now: now, calendar: calendar).longest
        if longest > lib.stats.longestStreak { lib.stats.longestStreak = longest }
    }
}
