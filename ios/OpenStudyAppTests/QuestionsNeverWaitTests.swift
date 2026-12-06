import XCTest
@testable import OpenStudy

/// A lesson opens at once; its questions are written in the background, for next time (spec 13.6).
@MainActor
final class QuestionsNeverWaitTests: XCTestCase {
    func testALessonThatNeedsWritingOpensAtOnceAndIsWrittenAfter() async throws {
        let store = Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let project = Project(title: "Why We Sleep", color: .allCases[0], sample: true, type: "book")
        lib.projects = [project]
        let lesson = Lesson(projectId: project.id, title: "Sleep and memory", summary: "", order: 0)
        lib.lessons = [lesson]
        lib.cards = (0..<6).map { i in
            Card(lessonId: lesson.id, projectId: project.id, kind: "fact",
                 statement: "Deep sleep moves the day's memories from the hippocampus to the cortex, step \(i).", cloze: "hippocampus")
        }
        store.library = lib
        XCTAssertTrue(WrittenConcepts.needsWrittenConcepts(store.library, lessonId: lesson.id))

        store.start(lesson: lesson)
        XCTAssertNotNil(store.session, "the lesson opens without waiting for a writer")
        XCTAssertEqual(store.session?.lessonId, lesson.id)

        // The writer runs in the background and marks the lesson, whatever it returns.
        let deadline = Date().addingTimeInterval(WrittenConcepts.timeLimit + 10)
        while store.library.lessons.first?.conceptsWritten != true && Date() < deadline { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(store.library.lessons.first?.conceptsWritten, true)
        XCTAssertEqual(store.library.events.filter { $0.name == "questions_written" }.count, 1)
    }

    func testALessonWrittenAheadIsMarkedOnlyWhenAWriterAnswers() async throws {
        let store = Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let project = Project(title: "Why We Sleep", color: .allCases[0], sample: true, type: "book")
        lib.projects = [project]
        let lesson = Lesson(projectId: project.id, title: "Sleep and memory", summary: "", order: 0)
        lib.lessons = [lesson]
        lib.cards = (0..<6).map { i in
            Card(lessonId: lesson.id, projectId: project.id, kind: "fact",
                 statement: "Deep sleep moves the day's memories from the hippocampus to the cortex, step \(i).", cloze: "hippocampus")
        }
        store.library = lib
        store.writeAhead()
        let deadline = Date().addingTimeInterval(WrittenConcepts.timeLimit + 10)
        while store.library.lessons.first?.conceptsWritten != true && Date() < deadline { try await Task.sleep(nanoseconds: 200_000_000) }
        // With no writer on this simulator nothing is marked; with one, the mark comes from its answer, never "none".
        let writes = store.library.events.filter { $0.name == "questions_written" }
        if store.library.lessons.first?.conceptsWritten == true {
            XCTAssertEqual(writes.count, 1)
            XCTAssertNotEqual(writes.first?.props?["source"], .string("none"))
        } else {
            XCTAssertTrue(writes.isEmpty)
        }
    }
}
