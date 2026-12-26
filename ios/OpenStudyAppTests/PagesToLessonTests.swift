import XCTest
@testable import OpenStudy

/// From pages to a lesson with nothing asked (spec 54): books file themselves, this iPhone's model names the ideas,
/// and what is looked up or turned down is kept.
@MainActor
final class PagesToLessonTests: XCTestCase {
    private func store() -> Store {
        let s = Store(persist: false)
        s.library = Library()
        s.library.profile.onboarded = true
        PageWriter.shared.store = s
        return s
    }
    override func tearDown() { PageModel.fake = nil; PageWriter.shared.forget() }

    private func page(_ n: Int, header: String?, _ text: String? = nil) -> Page {
        Page(id: "page\(n)-\(UUID().uuidString.prefix(6))", kind: "screenshot", text: text ?? "A skilled leader number \(n) acts as an entrepreneur of identity. He defines who the group is and presents himself as its most typical member. Followers then experience his victories as their own. The bond grows strongest when the group has lost status and feels insecure about its place in the world today.", header: header, pageNumber: n)
    }

    func testBooksThatNameThemselvesFileThemselves() async {
        PageModel.fake = { _, _ in nil }
        let s = store()
        let first = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror"), page(3, header: nil, "Buy milk, eggs and bread on the way home, then call the bank about the card before five.")]
        s.library.pages = first
        let filed = await s.fileBooks(first.map(\.id))
        XCTAssertEqual(filed.map(\.pages), [2])
        XCTAssertEqual(s.library.projects.map(\.title), ["The Red Mirror"])
        XCTAssertEqual(s.library.projects.first?.type, "book")
        XCTAssertEqual(s.library.inbox.count, 1, "The shopping list waits on Sort")

        // One more page of the same book joins its set, also when it comes alone.
        let late = page(4, header: "The Red Mirror")
        s.library.pages.append(late)
        let again = await s.fileBooks([late.id])
        XCTAssertEqual(again.map(\.id), [s.library.projects[0].id])
        XCTAssertEqual(s.library.projects.count, 1)
        XCTAssertEqual(s.library.pages(of: s.library.projects[0].id).count, 3)

        // A header seen once names no set: it waits on Sort.
        let lone = page(5, header: "Chapter Nine")
        s.library.pages.append(lone)
        let none = await s.fileBooks([lone.id])
        XCTAssertTrue(none.isEmpty)
        XCTAssertEqual(s.library.projects.count, 1)
    }

    func testWithoutPlusEverythingWaitsOnSort() async {
        let s = store()
        s.plusNeeded = { true }
        let pages = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror")]
        s.library.pages = pages
        let filed = await s.fileBooks(pages.map(\.id))
        XCTAssertTrue(filed.isEmpty)
        XCTAssertEqual(s.library.inbox.count, 2)
    }

    func testThisIPhonesModelGivesTheFirstLesson() async throws {
        var asked = 0
        PageModel.fake = { _, prompt in
            asked += 1
            XCTAssertTrue(prompt.contains("The Red Mirror"))
            return "IDEA: Entrepreneur of Identity | A skilled leader defines who the group is and becomes its typical member."
        }
        let s = store()
        let pages = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror")]
        s.library.pages = pages
        let filed = await s.fileBooks(pages.map(\.id))
        let id = try XCTUnwrap(filed.first?.id)
        try await wait { PageWriter.shared.progress == nil && s.library.lessons.contains(where: \.isWritten) }
        let themes = s.library.lessons(of: id).filter { !$0.isQuotes }
        XCTAssertEqual(themes.first?.title, "Entrepreneur of Identity")
        XCTAssertEqual(themes.first?.by, "device")
        // What the app's own rules built from its page gave way; the page it says nothing about keeps its lesson.
        let covered = try XCTUnwrap(themes.first?.pageIds)
        XCTAssertEqual(covered.count, 1)
        let built = s.library.cards.filter { $0.projectId == id && $0.by == nil && $0.kind == "fact" }
        XCTAssertFalse(built.isEmpty)
        XCTAssertTrue(built.allSatisfy { !covered.contains($0.pageId ?? "") })
        XCTAssertEqual(s.library.continueTarget()?.1.id, themes.first?.id)

        // It opens on the covered idea, then asks for it from memory.
        s.start(lesson: try XCTUnwrap(themes.first))
        XCTAssertEqual(s.session?.exercises.map(\.kind), [.teach, .ask])
        s.session = nil
        // The same pages are never read twice.
        let before = asked
        PageWriter.shared.write(id)
        XCTAssertNil(PageWriter.shared.progress)
        XCTAssertEqual(asked, before)
    }

    func testNoAnswerFromTheModelLeavesTheLessonsThatAreThere() async throws {
        PageModel.fake = { _, _ in "I could not find anything." }
        let s = store()
        let pages = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror")]
        s.library.pages = pages
        let filed = await s.fileBooks(pages.map(\.id))
        let id = try XCTUnwrap(filed.first?.id)
        try await wait { PageWriter.shared.progress == nil }
        XCTAssertFalse(s.library.lessons(of: id).isEmpty)
        XCTAssertFalse(s.library.lessons(of: id).contains(where: \.isWritten))
        // It is asked again another time.
        PageModel.fake = { _, _ in "IDEA: Entrepreneur of Identity | A skilled leader defines who the group is and becomes its typical member." }
        PageWriter.shared.write(id)
        try await wait { s.library.lessons.contains(where: \.isWritten) }
    }

    func testWhatTheModelFindsWaitsForTheEndOfADrill() async throws {
        PageModel.fake = { _, _ in try? await Task.sleep(for: .milliseconds(300)); return "IDEA: Entrepreneur of Identity | A skilled leader defines who the group is and becomes its typical member." }
        let s = store()
        let pages = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror")]
        s.library.pages = pages
        _ = await s.fileBooks(pages.map(\.id))
        s.start(lesson: try XCTUnwrap(s.library.lessons.first { !$0.isQuotes }))
        let asked = try XCTUnwrap(s.session).exercises.flatMap(\.cardIds)
        XCTAssertFalse(asked.isEmpty)
        try await Task.sleep(for: .milliseconds(900))
        XCTAssertFalse(s.library.lessons.contains(where: \.isWritten))
        XCTAssertTrue(Set(asked).isSubset(of: s.library.cards.map(\.id)), "What is on the screen can still be answered")
        s.session = nil
        try await wait { s.library.lessons.contains(where: \.isWritten) }
    }

    func testAResetStopsTheWriter() async throws {
        PageModel.fake = { _, _ in try? await Task.sleep(for: .milliseconds(300)); return "IDEA: Entrepreneur of Identity | A skilled leader defines who the group is and becomes its typical member." }
        let s = store()
        let pages = [page(1, header: "The Red Mirror"), page(2, header: "The Red Mirror")]
        s.library.pages = pages
        _ = await s.fileBooks(pages.map(\.id))
        XCTAssertNotNil(PageWriter.shared.progress)
        s.reset()
        try await wait { PageWriter.shared.progress == nil }
        XCTAssertTrue(s.library.lessons.isEmpty)
    }

    func testLookedUpItemsFactsAndQuestionsOnTheirOwn() async throws {
        let s = store()
        s.library.projects = [Project(id: "a", title: "Book A", color: .blue), Project(id: "b", title: "Book B", color: .red)]
        func theme(_ id: String, _ set: String) -> Lesson { var l = Lesson(id: id, projectId: set, title: "Theme \(id)", summary: "", order: 0); l.by = "assistant"; l.idea = "Idea \(id)."; return l }
        func card(_ id: String, _ lesson: String, _ set: String, form: String) -> Card {
            var c = Card(id: id, lessonId: lesson, projectId: set, kind: "fact", statement: "Q A"); c.question = "Why \(id)?"; c.answer = "Because."; c.by = "assistant"; c.form = form; return c
        }
        var from = theme("t1", "a"); from.links = [IdeaLink(id: "k1", lessonId: "t2", how: "They meet.", kind: nil)]
        s.library.lessons = [from, theme("t2", "b")]
        var linked = card("c1", "t1", "a", form: "connect"); linked.linkId = "k1"
        s.library.cards = [linked, card("o1", "t1", "a", form: "recall"), card("o2", "t2", "b", form: "recall")]

        // Look It Up: one address is one item.
        let item = LookUp.Found(group: .explained, title: "Identity", text: "What a group is.", url: "https://en.wikipedia.org/wiki/Identity").item
        s.addLookedUp(item, to: "t1"); s.addLookedUp(item, to: "t1")
        XCTAssertEqual(s.library.lessons.first { $0.id == "t1" }?.more?.count, 1)

        s.startQuestion(linked, title: "Where Your Books Meet")
        XCTAssertEqual(s.session?.exercises.map(\.cardId), ["c1"])
        s.session = nil
        s.startOpenQuestions(["t1", "t2"], projectId: "a")
        XCTAssertEqual(s.session?.exercises.map(\.cardId), ["o1", "o2"])
        s.session = nil

        s.turnDown(cardId: "o1")
        XCTAssertEqual(s.library.cards.first { $0.id == "o1" }?.bad, true)

        s.remember(question: "What is recall?", answer: "Bringing it back with no cue.")
        let fact = try XCTUnwrap(RememberInbox.facts(s.library).first)
        s.startFacts()
        XCTAssertEqual(s.session?.exercises.map(\.cardId), [fact.id])
        s.session = nil
        await s.forget(factId: fact.id)
        XCTAssertTrue(RememberInbox.facts(s.library).isEmpty)
    }

    func testAppleSaysWhenItOpenedAnAccountMadeWithAPassword() {
        func reply(made: String, signedIn: String?, _ identities: [(String, String)]) -> Data {
            Data(#"{"access_token":"a","user":{"id":"u","created_at":"\#(made)"\#(signedIn.map { #","last_sign_in_at":"\#($0)""# } ?? ""),"identities":[\#(identities.map { #"{"provider":"\#($0.0)","created_at":"\#($0.1)"}"# }.joined(separator: ","))]}}"#.utf8)
        }
        let just = "2026-12-26T12:00:00.123456Z", signedIn = "2026-12-26T12:00:00.654321Z", minute = "2026-12-26T11:59:00.5Z", before = "2026-10-20T09:00:00.654321Z"
        // The clock of this iPhone says nothing: right, hours behind, or days ahead.
        for now in ["2026-12-26T12:00:30.000Z", "2026-12-26T08:00:00.000Z", "2026-12-29T12:00:00.000Z"].compactMap(ISO.date) {
            func first(_ made: String, _ ids: [(String, String)], signedIn at: String = signedIn) -> (isNew: Bool, hadPassword: Bool) { SupabaseAuth.firstApple(reply(made: made, signedIn: at, ids), now: now) }
            XCTAssertTrue(first(before, [("email", before), ("apple", just)]) == (false, true))
            // Also when it was made with a password a minute ago: that one is not Apple's, and was welcomed then.
            XCTAssertTrue(first(minute, [("email", minute), ("apple", just)]) == (false, true))
            // The next time it is not said again, a new account never had one, and neither had one made with Apple.
            XCTAssertTrue(first(before, [("email", before), ("apple", before)]) == (false, false))
            XCTAssertTrue(first(just, [("apple", just)]) == (true, false))
            XCTAssertTrue(first(before, [("apple", before)]) == (false, false))
        }
        // Without the time of the sign-in, this iPhone's clock is all there is.
        XCTAssertTrue(SupabaseAuth.firstApple(reply(made: before, signedIn: nil, [("email", before), ("apple", just)]), now: ISO.date("2026-12-26T12:00:30.000Z")!) == (false, true))
        XCTAssertTrue(SupabaseAuth.firstApple(Data("no".utf8)) == (false, false))
    }

    func testLookUpFallsBackToTheIdeaAlone() async {
        func hit(_ title: String, _ text: String) -> LookUp.Found { .init(group: .explained, title: title, text: text, url: "https://en.wikipedia.org/wiki/\(title)") }
        let full = "Entrepreneur of identity Gulnaz Sharafutdinova", author = "Gulnaz Sharafutdinova"
        var asked: [String] = []
        let r = await LookUpService.best(full, author, about: { $0 }) { q in
            asked.append(q)
            return q == full ? [hit("Dnipro", "A city in Ukraine.")] : [hit("Entrepreneurship", "Creating economic value."), hit("Church of Corinth", "An early Christian community.")]
        }
        XCTAssertEqual(r, .found([hit("Entrepreneurship", "Creating economic value.")]))
        XCTAssertEqual(asked, [full, "Entrepreneur of identity"])
        // One that fits is enough, a source that is silent twice says so, and a misspelled name still shows something.
        let once = await LookUpService.best("On Liberty John Stuart Mill", "John Stuart Mill", about: { $0 }) { _ in [hit("On Liberty", "An essay.")] }
        XCTAssertEqual(once, .found([hit("On Liberty", "An essay.")]))
        let silent = await LookUpService.best(full, author, about: { $0 }) { _ in nil }
        XCTAssertEqual(silent, .unavailable)
        let typo = await LookUpService.best("Nietzche", nil, about: { $0 }) { _ in [hit("Friedrich Nietzsche", "A philosopher.")] }
        XCTAssertEqual(typo, .found([hit("Friedrich Nietzsche", "A philosopher.")]))
    }

    private func wait(_ what: String = "", _ done: () -> Bool) async throws {
        let end = Date().addingTimeInterval(10)
        while !done() && Date() < end { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(done(), what)
    }
}
