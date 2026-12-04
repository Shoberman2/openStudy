import XCTest
@testable import OpenStudy

/// The drill and its end screen as on the web (spec 42): which instruction shows, the end screen's title, and
/// when it asks for the set's exam date.
@MainActor
final class EndScreenTests: XCTestCase {
    func makeStore(type: String? = "class", sample: Bool? = nil, goalDate: String? = nil) -> (Store, Lesson, Lesson) {
        let store = Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let project = Project(title: "Biology 101", color: .allCases[0], sample: sample, type: type, goalDate: goalDate)
        lib.projects = [project]
        let first = Lesson(projectId: project.id, title: "Cells", summary: "", order: 0)
        let second = Lesson(projectId: project.id, title: "Energy", summary: "", order: 1)
        lib.lessons = [first, second]
        lib.cards = [first, second].map {
            Card(lessonId: $0.id, projectId: project.id, kind: "fact", statement: "The nucleus holds the cell's DNA.", cloze: "nucleus")
        }
        store.library = lib
        return (store, first, second)
    }

    func drill(_ store: Store, _ lesson: Lesson) -> SessionSummary {
        var rng = SystemRandomNumberGenerator()
        let card = store.library.cards(of: lesson.id)[0]
        let launch = SessionLaunch(lessonId: lesson.id, projectId: lesson.projectId,
                                   exercises: [SessionBuilder.make(.tf, card: card, extraWords: [], rng: &rng)], title: lesson.title)
        store.beginDrill(launch)
        var state = SessionState(exercises: launch.exercises)
        state.submit(.correct); state.advance()
        return store.finish(launch, state: state, seconds: 30)
    }

    func testAPlainQuestionShowsNoInstructionAndABlankSaysFillInTheBlank() {
        var plain = Exercise(kind: .mc, cardIds: ["c"])
        plain.body = "Which part of the cell holds its DNA?"
        XCTAssertNil(plain.shownInstruction)
        var blank = plain
        blank.body = "The ____ holds the cell's DNA."
        XCTAssertEqual(blank.shownInstruction, "Fill in the blank")
        XCTAssertEqual(Exercise(kind: .tf, cardIds: ["c"]).shownInstruction, "True or false?")
        XCTAssertEqual(Exercise(kind: .termType, cardIds: ["c"]).shownInstruction, "Type the term")
    }

    func testTheEndScreenIsTitledAsOnTheWeb() {
        XCTAssertEqual(SessionLaunch(lessonId: "l", projectId: "p", exercises: [], title: "Cells").doneTitle, "Cells done")
        XCTAssertEqual(SessionLaunch(lessonId: nil, projectId: nil, exercises: [], title: "Practice").doneTitle, "Review done")
        XCTAssertEqual(SessionLaunch(lessonId: nil, projectId: nil, exercises: [], title: "Biology + Chemistry").doneTitle, "Review done")
        XCTAssertEqual(SessionLaunch(lessonId: nil, projectId: "p", exercises: [], title: SessionLaunch.missesTitle).doneTitle, "Misses reviewed")
    }

    func testTheFirstDrillOfAClassSetWithNoExamDateAsksForItOnce() {
        let (store, first, second) = makeStore()
        XCTAssertEqual(drill(store, first).askExamFor, first.projectId)
        // The set has been drilled now: the next lesson does not ask again, even with no date yet.
        XCTAssertNil(drill(store, second).askExamFor)
    }

    func testOnlyClassAndOtherSetsWithoutADateAreAsked() {
        let (untyped, untypedLesson, _) = makeStore(type: nil)
        XCTAssertNil(drill(untyped, untypedLesson).askExamFor, "a set with no type is a book")
        let (book, bookLesson, _) = makeStore(type: "book")
        XCTAssertNil(drill(book, bookLesson).askExamFor)
        let (sample, sampleLesson, _) = makeStore(sample: true)
        XCTAssertNil(drill(sample, sampleLesson).askExamFor)
        let (dated, datedLesson, _) = makeStore(goalDate: "2027-05-01")
        XCTAssertNil(drill(dated, datedLesson).askExamFor)
        // A blank date, as an imported library may have, is no date (as on the web).
        let (blank, blankLesson, _) = makeStore(goalDate: "")
        XCTAssertEqual(drill(blank, blankLesson).askExamFor, blankLesson.projectId)
        let (other, otherLesson, _) = makeStore(type: "other")
        XCTAssertEqual(drill(other, otherLesson).askExamFor, otherLesson.projectId)
    }
}
