import XCTest
@testable import OpenStudy

/// What stays free while OpenStudy Plus is for sale (spec 49): the samples and Looked Up, where the facts
/// your AI assistants save go. Everything else of your own needs Plus.
@MainActor
final class FreeToStudyTests: XCTestCase {
    let due = Srs(state: "review", ease: 2.5, interval: 3, due: ISO.string(Date().addingTimeInterval(-3600)), reps: 2, lapses: 0)

    /// Your own set, a sample set and Looked Up (as the web saves an assistant's fact), each with a card due now.
    func makeStore(plus needed: Bool) -> (Store, own: Card, sample: Card) {
        let store = Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let own = Project(title: "Biology", color: .allCases[0])
        var sample = Project(title: "Sample", color: .allCases[1])
        sample.sample = true
        var lookedUp = Project(title: "Looked Up", color: .allCases[2])
        lookedUp.id = Billing.lookedUpId
        lookedUp.type = "other"
        lib.projects = [own, sample, lookedUp]
        let ownLesson = Lesson(projectId: own.id, title: "Cells", summary: "", order: 0)
        let sampleLesson = Lesson(projectId: sample.id, title: "Habits", summary: "", order: 0)
        let factsLesson = Lesson(projectId: lookedUp.id, title: "Looked Up", summary: "Facts you looked up", order: 0)
        lib.lessons = [ownLesson, sampleLesson, factsLesson]
        let a = Card(lessonId: ownLesson.id, projectId: own.id, kind: "fact", statement: "The nucleus holds the cell's DNA.",
                     term: "Nucleus", definition: "The part of a cell that holds its DNA", srs: due)
        let b = Card(lessonId: sampleLesson.id, projectId: sample.id, kind: "fact", statement: "Habits compound over time.",
                     term: "Compounding", definition: "Small gains that add up over time", srs: due)
        let fact = Card(lessonId: factsLesson.id, projectId: lookedUp.id, kind: "fact", statement: "What is the capital of Australia? Canberra",
                        question: "What is the capital of Australia?", answer: "Canberra", srs: due)
        lib.cards = [a, b, fact]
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
        let (store, own, sample) = makeStore(plus: true)
        XCTAssertTrue(store.startPractice())
        XCTAssertNil(store.paywall)
        let ids = Set(store.session?.exercises.flatMap(\.cardIds) ?? [])
        XCTAssertTrue(ids.contains(sample.id))
        XCTAssertFalse(ids.contains(own.id), "your own set's card waits for Plus")
    }

    func testWithoutPlusAndNothingFreeDueThePaywallShows() {
        let (store, _, _) = makeStore(plus: true)
        let later = ISO.string(Date().addingTimeInterval(5 * 86_400))
        for i in store.library.cards.indices where Billing.freeToStudy(store.library.project(store.library.cards[i].projectId)!) {
            store.library.cards[i].srs.due = later
        }
        XCTAssertTrue(store.startPractice(), "handled: no empty-practice message")
        XCTAssertNil(store.session)
        XCTAssertEqual(store.paywall?.from, "practice")
    }

    func testWithPlusPracticeReviewsEverything() {
        let (store, own, sample) = makeStore(plus: false)
        XCTAssertTrue(store.startPractice())
        let ids = Set(store.session?.exercises.flatMap(\.cardIds) ?? [])
        XCTAssertTrue(ids.isSuperset(of: [own.id, sample.id]))
    }

    func testLookedUpAndSamplesOpenWithoutPlusYourOwnSetsDoNot() {
        let (store, _, _) = makeStore(plus: true)
        let lessons = store.library.lessons
        store.start(lesson: lessons.first { $0.projectId == Billing.lookedUpId }!)
        XCTAssertNil(store.paywall, "Looked Up's lesson is free")
        store.session = nil
        store.start(lesson: lessons.first { store.library.project($0.projectId)?.sample == true }!)
        XCTAssertNil(store.paywall)
        XCTAssertNotNil(store.session)
        store.session = nil
        store.startTest(projectId: Billing.lookedUpId)
        XCTAssertNil(store.paywall, "Looked Up's practice test is free")
        let own = store.library.projects.first { !Billing.freeToStudy($0) }!
        store.startTest(projectId: own.id)
        XCTAssertEqual(store.paywall?.from, "test")
        store.paywall = nil
        store.start(lesson: lessons.first { $0.projectId == own.id }!)
        XCTAssertEqual(store.paywall?.from, "lesson")
    }
}
