import XCTest
@testable import OpenStudy

/// What stays free while OpenStudy Plus is for sale (spec 49): the samples and Looked Up, where the facts
/// your AI assistants save go. Everything else of your own needs Plus.
@MainActor
final class FreeToStudyTests: XCTestCase {
    /// Your own set and Looked Up, each with one card due now.
    func makeStore(plus needed: Bool) -> (Store, own: Card, lookedUp: Card) {
        let store = Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let own = Project(title: "Biology", color: .allCases[0])
        var lookedUp = Project(title: "Looked Up", color: .allCases[1])
        lookedUp.id = Billing.lookedUpId
        lib.projects = [own, lookedUp]
        let ownLesson = Lesson(projectId: own.id, title: "Cells", summary: "", order: 0)
        let factsLesson = Lesson(projectId: lookedUp.id, title: "Facts", summary: "", order: 0)
        lib.lessons = [ownLesson, factsLesson]
        var a = Card(lessonId: ownLesson.id, projectId: own.id, kind: "fact", statement: "The nucleus holds the cell's DNA.",
                     term: "Nucleus", definition: "The part of a cell that holds its DNA")
        var b = Card(lessonId: factsLesson.id, projectId: lookedUp.id, kind: "fact", statement: "Canberra is the capital of Australia.",
                     term: "Canberra", definition: "The capital of Australia")
        let due = Srs(state: "review", ease: 2.5, interval: 3, due: ISO.string(Date().addingTimeInterval(-3600)), reps: 2, lapses: 0)
        a.srs = due
        b.srs = due
        lib.cards = [a, b]
        store.library = lib
        store.plusNeeded = { needed }
        return (store, a, b)
    }

    func testOnlySamplesAndLookedUpAreFree() {
        var sample = Project(title: "Sample", color: .allCases[0])
        sample.sample = true
        var lookedUp = Project(title: "Looked Up", color: .allCases[0])
        lookedUp.id = "lookedup"
        XCTAssertTrue(Billing.freeToStudy(sample))
        XCTAssertTrue(Billing.freeToStudy(lookedUp))
        XCTAssertFalse(Billing.freeToStudy(Project(title: "Biology", color: .allCases[0])))
    }

    func testWithoutPlusPracticeReviewsOnlyTheFreeSets() {
        let (store, own, lookedUp) = makeStore(plus: true)
        XCTAssertTrue(store.startPractice())
        XCTAssertNil(store.paywall)
        let ids = Set(store.session?.exercises.flatMap(\.cardIds) ?? [])
        XCTAssertTrue(ids.contains(lookedUp.id))
        XCTAssertFalse(ids.contains(own.id), "your own set's card waits for Plus")
    }

    func testWithoutPlusAndNothingFreeDueThePaywallShows() {
        let (store, _, lookedUp) = makeStore(plus: true)
        let i = store.library.cards.firstIndex { $0.id == lookedUp.id }!
        store.library.cards[i].srs.due = ISO.string(Date().addingTimeInterval(5 * 86_400))
        XCTAssertTrue(store.startPractice(), "handled: no empty-practice message")
        XCTAssertNil(store.session)
        XCTAssertEqual(store.paywall?.from, "practice")
    }

    func testWithPlusPracticeReviewsEverything() {
        let (store, own, lookedUp) = makeStore(plus: false)
        XCTAssertTrue(store.startPractice())
        let ids = Set(store.session?.exercises.flatMap(\.cardIds) ?? [])
        XCTAssertEqual(ids, [own.id, lookedUp.id])
    }

    func testLookedUpLessonsAndTestsAreFreeYourOwnAreNot() {
        let (store, _, _) = makeStore(plus: true)
        let facts = store.library.lessons.first { $0.projectId == Billing.lookedUpId }!
        store.start(lesson: facts)
        XCTAssertNil(store.paywall)
        XCTAssertNotNil(store.session)
        store.session = nil
        let cells = store.library.lessons.first { $0.projectId != Billing.lookedUpId }!
        store.start(lesson: cells)
        XCTAssertEqual(store.paywall?.from, "lesson")
        XCTAssertNil(store.session)
    }
}
