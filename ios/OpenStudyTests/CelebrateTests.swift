import XCTest

/// Spec 28's celebrations on the iPhone (spec 33), ported from the web's engine/celebrate.test.ts.
final class CelebrateTests: XCTestCase {
    let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
    func at(_ day: Int) -> Date { utc.date(from: DateComponents(year: 2026, month: 10, day: day, hour: 12))! }
    func studied(_ days: [Int], from base: Library = Library()) -> Library {
        var lib = base
        for d in days { StreakEngine.recordDay(&lib, now: at(d), calendar: utc) }
        return lib
    }
    func moment(_ before: Library, _ after: Library, lesson: String? = nil, on day: Int) -> Celebration? {
        CelebrationEngine.forDrill(before: before, after: after, lessonId: lesson, now: at(day), calendar: utc)
    }

    func testAStreakMilestoneOnTheDaysFirstDrill() {
        let six = studied(Array(1...6))
        let seven = studied([7], from: six)
        XCTAssertEqual(moment(six, seven, on: 7), .streak(days: 7))
        // A second drill the same day: the milestone was already reached.
        XCTAssertNil(moment(seven, seven, on: 7))
        // A day that is not a milestone.
        XCTAssertNil(moment(seven, studied([8], from: seven), on: 8))
        let words = CelebrationEngine.words(.streak(days: 7))
        XCTAssertEqual(words.title, "7-Day Streak")
        XCTAssertEqual(words.line, "A week of study in a row.")
        XCTAssertEqual(CelebrationEngine.words(.streak(days: 30)).line, "A month of study in a row.")
    }

    func testAFreeRepairThatJumpsPastAMilestoneStillCounts() {
        // Days 1 to 5, the 6th missed: studying on the 7th repairs it and makes 7.
        let five = studied(Array(1...5))
        XCTAssertEqual(moment(five, studied([7], from: five), on: 7), .streak(days: 7))
    }

    func testTheTopicsNewLevelAfterALessonThatRaisedIt() {
        var before = Library()
        before.lessons = [Lesson(id: "l1", projectId: "p", title: "Queues", summary: "", order: 0, level: 2)]
        var after = before
        after.finishLesson("l1")
        StreakEngine.recordDay(&after, now: at(10), calendar: utc)
        XCTAssertEqual(moment(before, after, lesson: "l1", on: 10), .topic(level: 3))
        let words = CelebrationEngine.words(.topic(level: 3))
        XCTAssertNil(words.title, "a topic keeps the drill's own title")
        XCTAssertEqual(words.line, "Level 3 of 5. Finish it again to reach level 4.")
        XCTAssertEqual(words.from, 0.4, accuracy: 1e-9)
        XCTAssertEqual(words.to, 0.6, accuracy: 1e-9)
        XCTAssertEqual(CelebrationEngine.words(.topic(level: 5)).line, "Level 5 of 5, the highest.")
        // At level 5 already, finishing again raises nothing: no moment.
        var top = before
        top.lessons[0].level = 5
        var again = top
        again.finishLesson("l1")
        XCTAssertNil(moment(top, again, lesson: "l1", on: 10))
    }

    func testAMilestoneComesBeforeTheTopicAndAReviewThatOnlyKeptTheStreakHasNone() {
        var six = studied(Array(1...6))
        six.lessons = [Lesson(id: "l1", projectId: "p", title: "Queues", summary: "", order: 0, level: 1)]
        var seven = studied([7], from: six)
        seven.finishLesson("l1")
        XCTAssertEqual(moment(six, seven, lesson: "l1", on: 7), .streak(days: 7))
        XCTAssertNil(moment(seven, studied([8], from: seven), on: 8), "a review that only kept the streak going")
    }
}
