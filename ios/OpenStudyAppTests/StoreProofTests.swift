import XCTest
@testable import OpenStudy

/// Proof of recall through the app's own Store (spec 36): a drill's first exposures, its first answers
/// recorded before their grades, and the end screen's "Ideas Remembered".
@MainActor
final class StoreProofTests: XCTestCase {
    let day: TimeInterval = 86_400

    func makeStore(directory: URL? = nil) -> (Store, Card) {
        let store = directory.map { Store(persist: true, directory: $0) } ?? Store(persist: false)
        var lib = Library()
        lib.profile.onboarded = true
        let project = Project(title: "Biology", color: .allCases[0])
        lib.projects = [project]
        let lesson = Lesson(projectId: project.id, title: "Cells", summary: "", order: 0)
        lib.lessons = [lesson]
        let card = Card(lessonId: lesson.id, projectId: project.id, kind: "fact", statement: "The nucleus holds the cell's DNA.",
                        term: "Nucleus", definition: "The part of a cell that holds its DNA")
        lib.cards = [card]
        store.library = lib
        return (store, card)
    }

    func launch(_ store: Store, _ card: Card, kind: ExerciseKind = .termType) -> SessionLaunch {
        var rng = SystemRandomNumberGenerator()
        let c = store.library.cards.first { $0.id == card.id }!
        let ex = SessionBuilder.make(kind, card: c, extraWords: [], rng: &rng)
        return SessionLaunch(lessonId: nil, projectId: c.projectId, exercises: [ex], title: "Practice")
    }

    func setDue(_ store: Store, _ card: Card, _ due: Date) {
        let i = store.library.cards.firstIndex { $0.id == card.id }!
        store.library.cards[i].srs = Srs(state: "review", ease: 2.5, interval: 3, due: ISO.string(due), reps: 2, lapses: 0)
    }

    func testTwoDueDaysFromMemoryAWeekApartEndInIdeasRemembered() {
        let (store, card) = makeStore()
        let now = Date()
        // Calendar days, not 24-hour steps, so a daylight saving change never moves a date.
        let cal = Calendar.current
        let nineAgo = cal.date(byAdding: .day, value: -9, to: now)!, eightAgo = cal.date(byAdding: .day, value: -8, to: now)!
        // First studied nine days ago: first sight, no credit.
        let first = launch(store, card)
        store.beginDrill(first, now: nineAgo)
        store.recordAnswer(first.exercises[0], result: .correct, seenBefore: [], now: nineAgo)
        XCTAssertNotNil(store.proofLog.exposures[card.id])
        XCTAssertEqual(Mastery.cardStatus(card, log: store.proofLog, now: now).recallDays, [])
        // Due eight days ago, typed from memory then: one day toward Remembered.
        setDue(store, card, eightAgo - 3600)
        let second = launch(store, card)
        store.beginDrill(second, now: eightAgo)
        store.recordAnswer(second.exercises[0], result: .correct, seenBefore: [], now: eightAgo)
        XCTAssertEqual(Mastery.cardStatus(card, log: store.proofLog, now: now).recallDays.count, 1)
        // Due again now: this drill's answer makes it Remembered, and the end screen says so.
        setDue(store, card, now - 3600)
        let third = launch(store, card)
        store.beginDrill(third, now: now)
        var state = SessionState(exercises: third.exercises)
        store.recordAnswer(third.exercises[0], result: .correct, seenBefore: state.seen, now: now)
        store.grade(state.submit(.correct))
        state.advance()
        let summary = store.finish(third, state: state, seconds: 30)
        XCTAssertEqual(summary.celebration, .remembered(count: 1))
        XCTAssertEqual(Mastery.cardStatus(store.library.cards[0], log: store.proofLog).stage, .remembered)
        let shown = store.library.events.last { $0.name == "celebration_shown" }
        XCTAssertEqual(shown?.props?["celebration"], .string("remembered"))
        XCTAssertEqual(shown?.props?["count"], .number(1))
        let attempted = store.library.events.filter { $0.name == "proof_attempted" }
        XCTAssertEqual(attempted.count, 3)
        XCTAssertEqual(attempted.last?.props?["mode"], .string("term-type"))
        XCTAssertEqual(attempted.last?.props?["due"], .string("due"))
        XCTAssertEqual(attempted.last?.props?["assisted"], .bool(false))
        XCTAssertEqual(attempted.last?.props?["verdict"], .string("correct"))
        XCTAssertEqual(attempted.last?.props?["exposed_days"], .number(9))
        // A second drill later the same day: Remembered already, nothing to celebrate again.
        let fourth = launch(store, card)
        store.beginDrill(fourth, now: now + 60)
        var again = SessionState(exercises: fourth.exercises)
        store.recordAnswer(fourth.exercises[0], result: .correct, seenBefore: again.seen, now: now + 60)
        again.submit(.correct); again.advance()
        XCTAssertNotEqual(store.finish(fourth, state: again, seconds: 20).celebration, .remembered(count: 1))
    }

    func testAPracticeTestAndTheReviewOfMissesRecordNothing() throws {
        let (store, card) = makeStore()
        setDue(store, card, Date() - 3600)
        // The launches the app itself makes: a Practice Test, then "Review your misses".
        store.startTest(projectId: card.projectId)
        let test = try XCTUnwrap(store.session)
        XCTAssertTrue(test.isTest)
        store.startMisses([card.id], projectId: card.projectId)
        let misses = try XCTUnwrap(store.session)
        XCTAssertEqual(misses.title, "Review your misses")
        for l in [test, misses] {
            store.beginDrill(l)
            for ex in l.exercises { store.recordAnswer(ex, result: .correct, seenBefore: []) }
        }
        XCTAssertEqual(store.proofLog, ProofLog())
        XCTAssertFalse(store.library.events.contains { $0.name == "proof_attempted" })
    }

    func testAnAnswerAfterTheCardWasSeenOrChosenIsHelped() {
        let (store, card) = makeStore()
        setDue(store, card, Date() - 3600)
        let l = launch(store, card)
        store.beginDrill(l)
        store.recordAnswer(l.exercises[0], result: .correct, seenBefore: [card.id])
        XCTAssertEqual(store.proofLog.proofs.values.first?.assisted, true)
        let chosen = launch(store, card, kind: .mc)
        store.beginDrill(chosen)
        store.recordAnswer(chosen.exercises[0], result: .correct, seenBefore: [])
        XCTAssertEqual(store.proofLog.proofs.values.filter { $0.chosen == true }.count, 1)
        // A chosen answer is not a typed one: no usage event for it.
        XCTAssertEqual(store.library.events.filter { $0.name == "proof_attempted" }.count, 1)
    }

    func testProofIsKeptAcrossARelaunchAndResetClearsItOnDiskToo() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("proofs-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let (store, card) = makeStore(directory: dir)
        setDue(store, card, Date() - 3600)
        let l = launch(store, card)
        store.beginDrill(l)
        store.recordAnswer(l.exercises[0], result: .correct, seenBefore: [])
        XCTAssertTrue(store.saveNow())
        let relaunched = Store(persist: true, directory: dir)
        XCTAssertEqual(relaunched.proofLog, store.proofLog)
        XCTAssertEqual(relaunched.proofLog.proofs.count, 1)
        XCTAssertNotNil(relaunched.proofLog.exposures[card.id])
        // Reset right after an answer, while its delayed write is still waiting: the cleared log wins.
        let again = launch(relaunched, card)
        relaunched.beginDrill(again)
        relaunched.recordAnswer(again.exercises[0], result: .correct, seenBefore: [])
        relaunched.reset()
        let waited = expectation(description: "the delayed write's time passes")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { waited.fulfill() }
        wait(for: [waited], timeout: 5)
        XCTAssertEqual(Store(persist: true, directory: dir).proofLog, ProofLog())
    }

    func testResetClearsProofAndEndsTheDrill() {
        let (store, card) = makeStore()
        let l = launch(store, card)
        store.beginDrill(l)
        store.reset()
        store.recordAnswer(l.exercises[0], result: .correct, seenBefore: [])
        XCTAssertEqual(store.proofLog, ProofLog())
    }

    /// "Review your misses" takes a definition's wrong answers from the test's own set (spec 38): a class set's
    /// only definition is typed from memory, not picked among another set's definitions.
    func testReviewOfMissesUsesItsOwnSetsDefinitions() {
        let (store, card) = makeStore()
        store.library.projects[0].type = "class"
        let other = Project(title: "Chemistry", color: .allCases[1], type: "class")
        let lesson = Lesson(projectId: other.id, title: "Water", summary: "", order: 0)
        store.library.projects.append(other)
        store.library.lessons.append(lesson)
        store.library.cards += [("Osmosis", "Water crossing a membrane"), ("Diffusion", "Particles spreading out")].map {
            Card(lessonId: lesson.id, projectId: other.id, kind: "fact", statement: "\($0.0): \($0.1).", term: $0.0, definition: $0.1)
        }
        store.startMisses([card.id], projectId: card.projectId)
        XCTAssertEqual(store.session?.exercises.map(\.kind), [.termType])
    }

    /// A miss with nothing a class set can ask builds no review, so the results offer none (spec 38, as on the web).
    func testAMissWithNothingToAskBuildsNoReview() {
        let (store, card) = makeStore()
        store.library.projects[0].type = "class"
        let code = Card(lessonId: card.lessonId, projectId: card.projectId, kind: "fact", statement: "Run head(df) to see the first rows.",
                        cloze: "head(df)")
        store.library.cards.append(code)
        XCTAssertEqual(store.missesExercises([code.id]), [])
        store.startMisses([code.id], projectId: code.projectId)
        XCTAssertNil(store.session)
        XCTAssertFalse(store.missesExercises([card.id]).isEmpty)
    }
}
