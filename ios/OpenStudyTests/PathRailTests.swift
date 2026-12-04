import XCTest

/// Spec 39: the path's Next up when the plan has nothing for the set follows the web's `currentLesson`
/// (web/src/engine/library.ts), and every topic is open.
final class PathRailTests: XCTestCase {
    func library(_ lessons: [(String, Int, String)]) -> Library {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "Biology", color: .green)]
        lib.lessons = lessons.enumerated().map { i, l in
            Lesson(id: l.0, projectId: "p", title: l.0, summary: "", kind: l.2, order: i, level: l.1)
        }
        return lib
    }

    func next(_ lessons: [(String, Int, String)]) -> String? { library(lessons).fallbackCurrentLesson(of: "p")?.id }

    func testTheFirstTopicNotBegunIsNext() {
        XCTAssertEqual(next([("a", 2, "theme"), ("b", 0, "theme"), ("c", 0, "theme")]), "b")
        // A topic after one not begun is not locked, and a begun one later does not move Next up.
        XCTAssertEqual(next([("a", 0, "theme"), ("b", 2, "theme")]), "a")
    }

    func testQuotesAreNextOnceEveryTopicIsBegun() {
        XCTAssertEqual(next([("a", 1, "theme"), ("q", 0, "quotes"), ("b", 3, "theme")]), "q")
    }

    func testTheLowestLevelIsNextOnceEverythingIsBegun() {
        XCTAssertEqual(next([("a", 3, "theme"), ("b", 1, "theme"), ("c", 5, "theme"), ("d", 1, "theme")]), "b")
        XCTAssertEqual(next([("a", 5, "theme"), ("b", 5, "theme")]), "a")
    }

    func testASetWithoutLessonsHasNoNextUp() {
        XCTAssertNil(next([]))
    }
}
