import XCTest

/// Spec 27 on the iPhone (spec 32): the kind streak and XP from memory. Ported from the web's
/// engine/streak.test.ts, so both platforms agree.
final class KindStreakTests: XCTestCase {
    let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()

    /// Noon on a day of October 2026, read in UTC.
    func at(_ day: Int, hour: Int = 12) -> Date { utc.date(from: DateComponents(year: 2026, month: 10, day: day, hour: hour))! }
    func iso(_ day: Int) -> String { String(format: "2026-10-%02d", day) }
    func studied(_ days: Int...) -> Library { studied(days) }
    func studied(_ days: [Int], from base: Library = Library()) -> Library {
        var lib = base
        for d in days { StreakEngine.recordDay(&lib, now: at(d), calendar: utc) }
        return lib
    }
    func streak(_ lib: Library, _ day: Int) -> StreakInfo { StreakEngine.of(lib, now: at(day), calendar: utc) }

    // MARK: The kind streak

    func testCountsDaysInARowAndIsAliveUntilTheEndOfTheNextDay() {
        XCTAssertEqual(streak(Library(), 10), StreakInfo())
        let lib = studied(8, 9, 10)
        XCTAssertEqual(streak(lib, 10).current, 3)
        XCTAssertTrue(streak(lib, 10).studiedToday)
        XCTAssertEqual(streak(lib, 11), StreakInfo(current: 3, longest: 3))
        XCTAssertEqual(streak(lib, 11).homeLine, "3-day streak. Study today to keep it going.")
        XCTAssertEqual(streak(lib, 10).homeLine, "3-day streak.")
        XCTAssertNil(streak(Library(), 10).homeLine)
    }

    func testRepairsOneMissedDayForFreeAtMostOnceInSevenDays() {
        let lib = studied(8, 9, 10)
        // Yesterday (the 11th) was missed: the streak waits, and studying today repairs it.
        XCTAssertEqual(streak(lib, 12).current, 3)
        XCTAssertTrue(streak(lib, 12).repairReady)
        XCTAssertEqual(streak(lib, 12).homeLine, "3-day streak. You missed yesterday. Study today and it is repaired for free.")
        var repaired = lib
        StreakEngine.recordDay(&repaired, now: at(12), calendar: utc)
        XCTAssertEqual(streak(repaired, 12), StreakInfo(current: 5, longest: 5, studiedToday: true, repairedYesterday: true, nextRepair: iso(18)))
        XCTAssertEqual(streak(repaired, 12).note, "You missed yesterday, so it was repaired for free. Come back tomorrow for day 6.")
        // A second miss three days later is not repaired, so a new streak starts.
        XCTAssertEqual(streak(repaired, 14).current, 0)
        XCTAssertFalse(streak(repaired, 14).repairReady)
        var again = repaired
        StreakEngine.recordDay(&again, now: at(15), calendar: utc)
        XCTAssertEqual(streak(again, 15).current, 1)
        XCTAssertEqual(streak(again, 15).longest, 5)
        // Seven days after the last repair, the next one is free again.
        let later = studied(1, 3, 4, 5, 6, 7, 8, 9, 11)
        XCTAssertEqual(streak(later, 11).current, 11)
        XCTAssertTrue(streak(later, 11).repairedYesterday)
    }

    func testTwoMissedDaysStartANewStreakAndTheLongestIsKept() {
        let lib = studied(1, 2, 3, 4, 7)
        XCTAssertEqual(streak(lib, 7).current, 1)
        XCTAssertEqual(streak(lib, 7).longest, 4)
        XCTAssertEqual(streak(studied(1, 2), 5).current, 0)
        var old = Library()
        old.stats.longestStreak = 40
        StreakEngine.recordDay(&old, now: at(3), calendar: utc)
        XCTAssertEqual(streak(old, 3).longest, 40)
    }

    func testReadsDaysWithXPFromTheWebOrABackupButNeverFutureDaysForTheCurrentStreak() {
        var lib = Library()
        lib.stats.dayXP = [iso(8): 12, iso(9): 5, iso(30): 3, "bad": 4]
        StreakEngine.recordDay(&lib, now: at(10), calendar: utc)
        XCTAssertEqual(streak(lib, 10).current, 3)
        XCTAssertEqual(lib.stats.dayXP[iso(10)], 0, "a day with no XP from memory is still a streak day")
    }

    func testRecordingADayTwiceChangesNothingAndKeepsItsXP() {
        var lib = Library()
        lib.stats.dayXP[iso(10)] = 4
        StreakEngine.recordDay(&lib, now: at(10), calendar: utc)
        StreakEngine.recordDay(&lib, now: at(10), calendar: utc)
        XCTAssertEqual(lib.stats.dayXP, [iso(10): 4])
    }

    func testDatesMoveAcrossMonthAndYearEnds() {
        XCTAssertEqual(StreakEngine.shift("2026-03-01", -1), "2026-02-28")
        XCTAssertEqual(StreakEngine.shift("2026-12-31", 1), "2027-01-01")
        XCTAssertEqual(StreakEngine.diff("2026-10-31", "2026-11-02"), 2)
        XCTAssertEqual(StreakEngine.diff("2026-03-07", "2026-03-09"), 2, "a daylight saving change never moves it")
    }

    func testTheLongestCountsADayRecordedAheadOfTheLocalDate() {
        var lib = Library()
        lib.stats.dayXP = [iso(2): 5, iso(4): 5]
        lib.stats.longestStreak = 1
        XCTAssertEqual(streak(lib, 4).current, 3)
        XCTAssertEqual(streak(lib, 4).longest, 3)
        // Read where it is still the 3rd: the 4th is not today yet, but it was studied.
        XCTAssertEqual(streak(lib, 3), StreakInfo(current: 1, longest: 3))
        XCTAssertEqual(ProfileInfo.stats(lib, now: at(3)).longestStreak, 3)
    }

    func testAMergedBackupKeepsTheLongestItsDaysMakeAndALaterDayNeverLowersIt() {
        var merged = studied(1, 2)
        merged.merge(studied(3, 4))
        XCTAssertEqual(merged.stats.longestStreak, 4)
        var lib = studied(1, 5, 7, 8, 9, 10)
        XCTAssertEqual(streak(lib, 10).current, 6)
        // Another device's backup with the 3rd: the repair now falls on the 2nd, so the 6th is not repaired.
        lib.merge(studied(3))
        XCTAssertEqual(streak(lib, 10).current, 4)
        XCTAssertEqual(streak(lib, 10).longest, 6)
    }

    func testAMergeKeepsTheLongestEitherSideMadeBeforeTheirDaysCombine() {
        // A web backup with days only (no stored longest): its days make 6 with the free repair on the 6th.
        var backup = Library()
        backup.stats.dayXP = Dictionary(uniqueKeysWithValues: [1, 5, 7, 8, 9, 10].map { (iso($0), 1) })
        // This phone studied the 3rd, which moves the free repair to the 2nd once the days combine.
        var phone = studied([3])
        phone.merge(backup)
        XCTAssertEqual(streak(phone, 10).current, 4)
        XCTAssertEqual(phone.stats.longestStreak, 6)
        XCTAssertEqual(streak(phone, 10).longest, 6)
    }

    func testADayBeforeTheLastOneNeverLowersTheLongest() {
        // Days from an older version or the web, with a stored longest of 4: the days make 6.
        var lib = Library()
        lib.stats.dayXP = Dictionary(uniqueKeysWithValues: [1, 5, 7, 8, 9, 10].map { (iso($0), 1) })
        lib.stats.longestStreak = 4
        XCTAssertEqual(streak(lib, 10).longest, 6)
        // The clock is set back to the 3rd and a drill is finished, the way Store.finish does it.
        var noXP = lib
        StreakEngine.recordDay(&noXP, now: at(3), calendar: utc)
        XCTAssertEqual(noXP.stats.longestStreak, 6)
        XCTAssertEqual(streak(noXP, 3).longest, 6)
        var withXP = lib
        StreakEngine.keepLongest(&withXP, now: at(3), calendar: utc)
        ProgressEngine.award(1, to: &withXP.stats, now: at(3), calendar: utc)
        StreakEngine.recordDay(&withXP, now: at(3), calendar: utc)
        XCTAssertEqual(withXP.stats.longestStreak, 6)
    }

    func testDayKeysAreGregorianDatesWhateverCalendarThePhoneUses() {
        for id in [Calendar.Identifier.buddhist, .japanese, .islamicUmmAlQura, .hebrew] {
            var cal = Calendar(identifier: id)
            cal.timeZone = TimeZone(identifier: "UTC")!
            XCTAssertEqual(DayKey.of(at(10), calendar: cal), iso(10), "\(id)")
            XCTAssertEqual(DayKey.date(iso(10), calendar: cal).map { DayKey.of($0, calendar: utc) }, iso(10), "\(id)")
            var lib = studied([8, 9])
            StreakEngine.recordDay(&lib, now: at(10), calendar: cal)
            XCTAssertEqual(Set(lib.stats.dayXP.keys), [iso(8), iso(9), iso(10)], "\(id)")
            XCTAssertEqual(StreakEngine.of(lib, now: at(10), calendar: cal).current, 3, "\(id)")
        }
        // The phone's time zone still decides the day: 23:30 UTC on the 10th is the 11th in Tokyo.
        var tokyo = Calendar(identifier: .buddhist)
        tokyo.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        XCTAssertEqual(DayKey.of(at(10, hour: 23), calendar: tokyo), iso(11))
    }

    func testProfileAndYourWeekReadTheStreakDays() {
        let lib = studied(8, 9, 10)
        let profile = ProfileInfo.stats(lib, now: at(10))
        XCTAssertEqual(profile.streak, 3)
        XCTAssertEqual(profile.longestStreak, 3)
        XCTAssertEqual(lib.weekStats(now: at(10), calendar: utc).daysActive, 3)
        XCTAssertEqual(lib.weekStats(now: at(16), calendar: utc).daysActive, 1)
    }

    // MARK: XP from memory

    func typed(_ body: String, _ answer: String, card: String = "c1", kind: ExerciseKind = .type) -> Exercise {
        var e = Exercise(kind: kind, cardIds: [card])
        e.body = body; e.answer = answer
        return e
    }

    func testOneXPForAFirstAnswerTypedRightFromMemoryAndNothingOtherwise() {
        let ex = typed("A _____ serves items first in, first out.", "queue")
        XCTAssertEqual(MemoryXP.point(ex, result: .correct, seen: []), 1)
        XCTAssertEqual(MemoryXP.point(ex, result: .close, seen: []), 0)
        XCTAssertEqual(MemoryXP.point(ex, result: .wrong, seen: []), 0)
        var retry = ex; retry.isRetry = true
        XCTAssertEqual(MemoryXP.point(retry, result: .correct, seen: []), 0)
        for kind in [ExerciseKind.mc, .tf, .bank, .match, .flash, .apply, .defMc, .explain, .qBank1, .qOrder, .qLetters, .picture] {
            XCTAssertEqual(MemoryXP.point(typed("Which structure is first in, first out?", "queue", kind: kind), result: .correct, seen: []), 0, kind.rawValue)
        }
        XCTAssertEqual(MemoryXP.point(typed("Abstraction that hides how data is stored.", "Abstract data type", kind: .termType), result: .correct, seen: []), 1)
    }

    func testNothingWhenTheCardWasSeenOrTheAnswerIsInTheQuestion() {
        XCTAssertEqual(MemoryXP.point(typed("A _____ serves items first in, first out.", "queue"), result: .correct, seen: ["c1"]), 0)
        XCTAssertEqual(MemoryXP.point(typed("A queue serves items first in, first _____.", "queue"), result: .correct, seen: []), 0)
        // As the grader reads it: case, punctuation and a leading article don't hide it.
        XCTAssertEqual(MemoryXP.point(typed("Which of these is THE QUEUE's rule?", "The queue"), result: .correct, seen: []), 0)
        XCTAssertEqual(MemoryXP.point(typed("A list where pop takes the last item in is a _____.", "Stack"), result: .correct, seen: []), 1)
        // Part of a word is not the word.
        XCTAssertEqual(MemoryXP.point(typed("Queues and dequeues are _____.", "queue"), result: .correct, seen: []), 1)
        // A definition that names its term shows it.
        XCTAssertEqual(MemoryXP.point(typed("A stack is last in, first out.", "stack", kind: .termType), result: .correct, seen: []), 0)
    }

    func testTheRestOfAQuoteFromItsOpeningWordsIsFromMemory() {
        var quote = Exercise(kind: .qRecall, cardIds: ["c2"])
        quote.answer = "Waste no more time arguing about what a good man should be. Be one."
        quote.hint = "Waste no \u{2026}"
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 1)
        quote.answer = "Be one."
        quote.hint = "Be one. \u{2026}"
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 0, "the opening words are the whole quote")
        // The grader reads "Know thyself ." as two words, so the two shown words alone would grade correct.
        quote.answer = "Know thyself ."
        quote.hint = "Know thyself \u{2026}"
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 0, "the shown words alone grade correct")
        quote.answer = "Know thyself, then act."
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 1)
        // The attribution is on screen too: copying it is not recall.
        quote.answer = "Just do it"
        quote.hint = "Just do \u{2026}"
        quote.attribution = "Just do it"
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 0, "the attribution shows the quote")
        quote.attribution = "Nike"
        XCTAssertEqual(MemoryXP.point(quote, result: .correct, seen: []), 1)
    }

    func testASessionCountsEachCardOnceAndASourcePageHelpsItsCards() {
        let first = typed("A _____ serves items first in, first out.", "queue", card: "c1")
        let again = typed("Which structure is first in, first out?", "queue", card: "c1")
        let other = typed("A list where pop takes the last item in is a _____.", "stack", card: "c2")
        let third = typed("Hash tables find a key in about _____ time.", "constant", card: "c3")
        var s = SessionState(exercises: [first, again, other, third])
        s.submit(.correct); s.advance()
        s.submit(.correct); s.advance()
        XCTAssertEqual(s.xp, 1, "a card asked twice earns once")
        s.markSeen(["c2"])
        s.submit(.correct); s.advance()
        XCTAssertEqual(s.xp, 1, "its source page was opened")
        s.submit(.wrong); s.advance()
        // The miss comes back as a retry: right now, but not from memory.
        s.submit(.correct); s.advance()
        XCTAssertTrue(s.isFinished)
        XCTAssertEqual(s.xp, 1, "no bonus for finishing")
    }
}
