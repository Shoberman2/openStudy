import XCTest

/// Lessons are written ahead in the background, so none waits for a writer when it opens (spec 13.6).
final class WriteAheadTests: XCTestCase {
    let now = ISO.date("2026-12-05T12:00:00.000Z")!

    func cards(_ lesson: String, project: String, n: Int = 4) -> [Card] {
        (0..<n).map { i in
            Card(id: "\(lesson)-c\(i)", lessonId: lesson, projectId: project, kind: "fact",
                 statement: "Statement \(i) of \(lesson) says something worth remembering here.", cloze: "remembering",
                 question: "", answer: "", distractors: ["a", "b", "c"], falseStatement: "")
        }
    }

    func library(_ lessons: [Lesson], projects: [Project]) -> Library {
        var lib = Library()
        lib.projects = projects
        lib.lessons = lessons
        lib.cards = lessons.flatMap { cards($0.id, project: $0.projectId) }
        return lib
    }

    func testStartsWithContinueAndListsOnlyLessonsThatNeedWriting() {
        var written = Lesson(id: "b1", projectId: "b", title: "b1", summary: "", order: 0)
        written.conceptsWritten = true
        let lib = library([Lesson(id: "a1", projectId: "a", title: "a1", summary: "", order: 0),
                           Lesson(id: "a2", projectId: "a", title: "a2", summary: "", order: 1),
                           written,
                           Lesson(id: "q", projectId: "b", title: "Quotes", summary: "", kind: "quotes", order: 1)],
                          projects: [Project(id: "a", title: "A", color: .blue, createdAt: "2026-12-05T10:00:00.000Z"),
                                     Project(id: "b", title: "B", color: .blue, createdAt: "2026-12-04T10:00:00.000Z")])
        let ids = WrittenConcepts.aheadLessons(lib, now: now)
        XCTAssertFalse(ids.isEmpty)
        // Continue comes first when it still needs writing.
        var open = lib
        open.lessons[2].conceptsWritten = nil
        let next = open.continueTarget(now: now)?.1.id
        XCTAssertNotNil(next)
        XCTAssertEqual(WrittenConcepts.aheadLessons(open, now: now).first, next)
        XCTAssertFalse(ids.contains("b1"))
        XCTAssertFalse(ids.contains("q"))
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testListsAFewAtATime() {
        let lessons = (0..<12).map { Lesson(id: "l\($0)", projectId: "p\($0)", title: "l\($0)", summary: "", order: 0) }
        let projects = (0..<12).map { Project(id: "p\($0)", title: "P\($0)", color: .blue, createdAt: "2026-12-0\($0 % 5 + 1)T10:00:00.000Z") }
        XCTAssertLessThanOrEqual(WrittenConcepts.aheadLessons(library(lessons, projects: projects), now: now).count, WrittenConcepts.aheadLimit)
    }

    func testLeavesOutTriedLessonsBeforeTheCap() {
        let lessons = (0..<12).map { Lesson(id: "l\($0)", projectId: "p\($0)", title: "l\($0)", summary: "", order: 0) }
        let projects = (0..<12).map { Project(id: "p\($0)", title: "P\($0)", color: .blue, createdAt: "2026-12-0\($0 % 5 + 1)T10:00:00.000Z") }
        let lib = library(lessons, projects: projects)
        let first = WrittenConcepts.aheadLessons(lib, now: now)
        XCTAssertEqual(first.count, WrittenConcepts.aheadLimit)
        let next = WrittenConcepts.aheadLessons(lib, now: now, skip: Set(first))
        XCTAssertFalse(next.isEmpty)
        XCTAssertTrue(Set(next).isDisjoint(with: first))
    }

    func testKeepsOnlyAnswersForCardsThatStillSayWhatWasSent() {
        var lib = library([Lesson(id: "a1", projectId: "a", title: "a1", summary: "", order: 0)],
                          projects: [Project(id: "a", title: "A", color: .blue)])
        let sent = WrittenConcepts.writerInput(lib, lessonId: "a1")
        lib.cards[1].statement = "Edited while the writer worked."
        lib.cards.remove(at: 2)
        let back = sent.map { WrittenConcept(id: $0.id, concept: "x", question: "Why?", answer: "Because", distractors: ["a", "b", "c"], falseStatement: "") }
        XCTAssertEqual(WrittenConcepts.stillCurrent(lib, lessonId: "a1", sent: sent, written: back).map(\.id), ["a1-c0", "a1-c3"])
    }
}
