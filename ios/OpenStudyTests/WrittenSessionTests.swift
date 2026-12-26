import XCTest

/// The drill of a written theme, facts looked up, what this iPhone's model writes, and Look It Up (spec 54).
final class WrittenSessionTests: XCTestCase {
    let now = ISO.date("2026-12-26T12:00:00.000Z")!

    func choice(_ id: String, form: String = "why", due: Date? = nil) -> Card {
        var c = Card(id: id, lessonId: "t", projectId: "p", kind: "fact", statement: "Q\(id)? A\(id)",
                     srs: due.map { Srs(state: "review", ease: 2.5, interval: 1, due: ISO.string($0), reps: 1, lapses: 0) } ?? .fresh(now: now))
        c.question = "Why does \(id) happen?"; c.answer = "Because of \(id)"; c.distractors = ["x\(id)", "y\(id)", "z\(id)"]
        c.why = "Reason \(id)"; c.hint = "Hint \(id)"; c.by = "assistant"; c.form = form
        return c
    }
    func open(_ id: String) -> Card {
        var c = choice(id, form: "recall"); c.distractors = nil; c.points = ["one point", "another point"]; return c
    }
    func theme(sessions: Int = 0) -> Lesson {
        var l = Lesson(id: "t", projectId: "p", title: "Theme", summary: "Idea", order: 0); l.by = "assistant"; l.idea = "An idea."; l.teach = "It is explained."; l.sessions = sessions; l.level = sessions
        return l
    }

    func testFirstDrillTeachesThenAsksWithChoicesThenFromMemory() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a"), choice("b"), choice("c"), open("o"), choice("l", form: "connect")]
        let ex = SessionBuilder.build(lesson: theme(), cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        XCTAssertEqual(ex.map(\.kind), [.teach, .mc, .mc, .mc, .mc, .ask])
        XCTAssertEqual(ex.last?.points, ["one point", "another point"])
        XCTAssertTrue(ex[1].options.contains("Because of a"))
        XCTAssertEqual(ex[1].options.count, 4)
        XCTAssertEqual(ex[1].why, "Reason a")
    }

    func testLaterDrillsShowNothingFirstAndAskAlone() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), choice("b", due: now - 60), open("o")]
        let ex = SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        XCTAssertEqual(ex.first?.cardId, "o")
        XCTAssertEqual(Set(ex.map(\.kind)), [.ask])
        XCTAssertEqual(ex.first { $0.cardId == "a" }?.options.count, 4, "The choices are there when asked for")
    }

    func testAnswersFromMemoryAreCountedOnceEach() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), choice("b", due: now - 60), open("o")]
        let ex = SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        var s = SessionState(exercises: ex)
        s.submit(.correct, seconds: 3, flashGrade: .good, help: .none); s.advance()
        s.submit(.close, seconds: 3, flashGrade: .hard, help: .hint); s.advance()
        s.submit(.wrong, seconds: 3, flashGrade: .again, help: .none); s.advance()
        XCTAssertEqual(s.asked, 3)
        XCTAssertEqual(s.fromMemory, 1)
        // The missed one comes back with its choices, and getting it right then is not from memory.
        XCTAssertEqual(s.current?.cardId, ex[2].cardId)
        XCTAssertEqual(s.current?.kind, .mc)
        s.submit(.correct, seconds: 3); s.advance()
        XCTAssertEqual(s.fromMemory, 1)
        XCTAssertEqual(s.asked, 3)
    }

    func testAnAnswerWithHelpIsNeverFullyKnown() {
        XCTAssertEqual([([true, true], nil, false), ([true, true], nil, true), ([true, false], nil, false), ([], Grade.good, false), ([], .good, true), ([], .hard, true), ([], .again, true), ([], nil, false)]
            .map { StudyEngine.openGrade(ticked: $0.0, mark: $0.1, helped: $0.2) }, [.good, .hard, .hard, .good, .hard, .hard, .again, .again])
        // However the screen marked it.
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), open("o")]
        var s = SessionState(exercises: SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng))
        XCTAssertEqual(s.submit(.correct, seconds: 3, flashGrade: .good, help: .hint), ["o": .hard]); s.advance()
        XCTAssertEqual(s.submit(.correct, seconds: 3, flashGrade: .good, help: .none), ["a": .good])
    }

    func testAQuestionTurnedDownBeforeItIsMarkedCountsForNothing() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), open("o")]
        var s = SessionState(exercises: SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng))
        s.drop(cardId: "o"); s.skip()
        XCTAssertEqual([s.asked, s.fromMemory, s.mistakes, s.total, s.log.count], [0, 0, 0, 1, 0])
        XCTAssertTrue(s.grades.isEmpty)
        XCTAssertEqual(s.current?.cardId, "a")
    }

    func testAMissedQuestionTurnedDownStillCounts() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), open("o"), choice("later")]
        var s = SessionState(exercises: SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng))
        XCTAssertEqual(s.total, 3)
        s.submit(.correct, seconds: 3, flashGrade: .good); s.advance()
        let missed = s.current!.cardId
        s.submit(.wrong, seconds: 3, flashGrade: .again)
        s.drop(cardId: missed)
        XCTAssertEqual(s.total, 3, "It was asked and missed")
        // One that was still to come no longer counts.
        let last = Set(cards.map(\.id)).subtracting([missed]).first { id in s.grades[id] == nil }!
        s.drop(cardId: last)
        XCTAssertEqual(s.total, 2)
        s.advance()
        XCTAssertTrue(s.isFinished)
        XCTAssertEqual([s.accuracy, s.progress], [0.5, 1])
    }

    func testAMissedQuestionTurnedDownWhenItComesBackStillCounts() {
        var rng = SeededRNG(seed: 1)
        let cards = [choice("a", due: now - 60), open("o")]
        var s = SessionState(exercises: SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng))
        s.submit(.wrong, seconds: 3, flashGrade: .again); s.advance()
        s.submit(.correct, seconds: 3, flashGrade: .good); s.advance()
        XCTAssertEqual(s.current?.isRetry, true)
        s.skip()
        XCTAssertTrue(s.isFinished)
        XCTAssertEqual(s.total, 2)
        XCTAssertEqual([s.accuracy, s.progress], [0.5, 1])
    }

    func testAQuestionTurnedDownIsNeverDueOrAsked() {
        var bad = choice("a", due: now - 60); bad.bad = true
        XCTAssertFalse(SessionBuilder.isDue(bad, now: now))
        var rng = SeededRNG(seed: 1)
        XCTAssertTrue(SessionBuilder.practice(cards: [bad], profile: Profile(), now: now, rng: &rng).isEmpty)
        XCTAssertNil(SessionBuilder.written(bad, rng: &rng).map(\.cardId))
    }

    func testOldQuestionMakersNeverCutUpAWrittenQuestion() {
        var rng = SeededRNG(seed: 3)
        var cards = (0..<6).map { choice("w\($0)", due: now - 60) }
        for i in 0..<6 {
            var c = Card(id: "r\(i)", lessonId: "x", projectId: "p", kind: "fact", statement: "Rule \(i) sentence about markets and prices.",
                         srs: Srs(state: "review", ease: 2.5, interval: 1, due: ISO.string(now - 60), reps: 1, lapses: 0))
            c.question = "Question \(i)?"; c.answer = "Rule answer \(i)"; c.distractors = ["d1\(i)", "d2\(i)", "d3\(i)"]
            cards.append(c)
        }
        let ex = SessionBuilder.practice(cards: cards, profile: Profile(), now: now, rng: &rng)
        for e in ex where !e.cardId.hasPrefix("w") { XCTAssertFalse(e.options.contains { $0.hasPrefix("Because of w") }) }
        for e in ex where e.cardId.hasPrefix("w") { XCTAssertEqual(e.kind, .ask) }
    }

    // MARK: Looked Up

    func testAFactIsAskedAsItWasSaved() {
        var lib = Library()
        RememberInbox.take(&lib, rows: [.init(id: "r1", question: "What is recall", answer: "Bringing an idea back with no cue.", source: nil, created_at: "2026-12-20T10:00:00.123456+00:00")], forgotten: [], now: now)
        XCTAssertEqual(lib.cards.map(\.id), ["rmb-r1"])
        XCTAssertEqual(lib.projects.map(\.id), [Billing.lookedUpId])
        XCTAssertEqual(lib.dueCount(now: now), 1, "Quizzed from the day after it was saved")
        var rng = SeededRNG(seed: 1)
        let ex = SessionBuilder.practice(cards: lib.cards, profile: Profile(), now: now, rng: &rng)
        XCTAssertEqual(ex.map(\.kind), [.ask])
        XCTAssertEqual(ex.first?.body, "What is recall?")
        XCTAssertEqual(ex.first?.answer, "Bringing an idea back with no cue.")
        XCTAssertEqual(SessionBuilder.facts(lib.cards, now: now).count, 1)
        // It is never planned as a topic, and pages never go there.
        XCTAssertNil(lib.continueTarget(now: now))
        XCTAssertTrue(lib.pageSets.isEmpty)
    }

    func testAFactReadTwiceIsOneFactAndAForgottenOneGoes() {
        var lib = Library()
        let row = RememberInbox.Row(id: "r1", question: "Q", answer: "A", created_at: "2026-12-20T10:00:00.123456+00:00")
        RememberInbox.take(&lib, rows: [row], forgotten: [], now: now)
        RememberInbox.take(&lib, rows: [row], forgotten: [], now: now)
        XCTAssertEqual(lib.cards.count, 1)
        let cursor = RememberInbox.advance([row], cursor: nil)
        XCTAssertTrue(RememberInbox.unread([row], cursor: cursor).isEmpty)
        RememberInbox.take(&lib, rows: [], forgotten: ["r1"], now: now)
        XCTAssertTrue(lib.cards.isEmpty)
    }

    func testAWrittenThemeKeepsItsPictures() {
        var rng = SeededRNG(seed: 1)
        let pictures = (1...4).map { Card(id: "p\($0)", lessonId: "t", projectId: "p", pageId: "page\($0)", kind: "picture", statement: "A cell", srs: .fresh(now: now)) }
        let cards = [choice("a"), open("o")] + pictures
        let first = SessionBuilder.build(lesson: theme(), cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        XCTAssertEqual(first.map(\.kind), [.teach, .mc, .picture, .picture, .picture, .ask], "At most three, before the open question")
        let again = SessionBuilder.build(lesson: theme(sessions: 1), cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        XCTAssertEqual(again.suffix(3).map(\.kind), [.picture, .picture, .picture])
    }

    /// `add_more` to a topic the app's rules built: its own questions stay, the added ones come last (as on the web).
    func testQuestionsAddedToAnAppBuiltTopicComeLast() {
        var rng = SeededRNG(seed: 3)
        var topic = theme(); topic.by = nil; topic.idea = nil; topic.teach = nil
        let facts = ["The heart pumps blood through the whole body every minute.", "Red cells carry oxygen from the lungs to the tissues.", "Platelets gather quickly where a vessel has been cut."]
            .enumerated().map { i, s in Card(id: "f\(i)", lessonId: "t", projectId: "p", kind: "fact", statement: s, cloze: ["heart", "oxygen", "Platelets"][i], srs: .fresh(now: now)) }
        let cards = facts + ["a", "b", "c", "d"].map { choice($0) }
        let ex = SessionBuilder.build(lesson: topic, cards: cards, projectCards: cards, profile: Profile(), rng: &rng)
        XCTAssertFalse(ex.contains { $0.kind == .teach })
        XCTAssertEqual(ex.suffix(3).map(\.isWritten), [true, true, true])
        XCTAssertEqual(ex.filter(\.isWritten).count, 3)
        XCTAssertGreaterThan(ex.filter { !$0.isWritten }.count, 0)
        XCTAssertLessThanOrEqual(ex.count, 10)
    }

    func testAThemeWithNothingLeftToAskIsNeverNext() {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "Book", color: .blue)]
        var later = theme(); later.id = "t2"; later.order = 1
        lib.lessons = [theme(), later]
        var other = open("o2"); other.lessonId = "t2"
        lib.cards = [open("o"), other]
        XCTAssertEqual(lib.continueTarget(now: now)?.1.id, "t")
        lib.cards[0].bad = true
        XCTAssertEqual(lib.openTopics(lib.lessons).map(\.id), ["t2"])
        XCTAssertEqual(lib.continueTarget(now: now)?.1.id, "t2")
        XCTAssertEqual(lib.currentLesson(of: "p", now: now)?.id, "t2")
        XCTAssertFalse(PlanEngine.build(lib, now: now).days.flatMap(\.items).contains { $0.lessonId == "t" })
        // A topic the app built is planned as before, cards or not.
        lib.lessons[0].by = nil
        XCTAssertEqual(lib.openTopics(lib.lessons).count, 2)
    }

    func testAnOlderChatAnswerNeverCountsOnTopOfOneGivenHere() {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "Book", color: .blue)]
        lib.lessons = [theme()]
        var plain = Card(id: "plain", lessonId: "t", projectId: "p", kind: "fact", statement: "Plain", srs: .fresh(now: now)); plain.by = nil
        lib.cards = [open("o"), plain]
        lib.applyGrades(["o": .good, "plain": .good], now: now)
        XCTAssertNil(lib.cards[1].answered, "Never asked in a chat")
        func row(_ at: Date) -> StudyRow { StudyRow(id: "99999999-0000-4000-8000-000000000000", createdAt: ISO.string(at), body: .answer(cardId: "o", grade: .again)) }
        XCTAssertEqual(StudyEngine.apply([row(now - 60)], to: lib, now: now).cards[0].srs, lib.cards[0].srs)
        XCTAssertNotEqual(StudyEngine.apply([row(now + 60)], to: lib, now: now).cards[0].srs, lib.cards[0].srs)
    }

    func testDeletingASetTakesItsConnectionsAlong() {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "One", color: .blue), Project(id: "q", title: "Two", color: .red), Project(id: "r", title: "Three", color: .green)]
        func other(_ id: String, _ set: String) -> Lesson { var l = Lesson(id: id, projectId: set, title: id, summary: "", order: 0); l.by = "assistant"; return l }
        var from = theme(); from.links = [IdeaLink(id: "k1", lessonId: "tq", how: "They meet.", kind: nil), IdeaLink(id: "k2", lessonId: "tr", how: "They meet too.", kind: nil)]
        lib.lessons = [from, other("tq", "q"), other("tr", "r")]
        var ask1 = choice("ask1", form: "connect"), ask2 = choice("ask2", form: "connect"); ask1.linkId = "k1"; ask2.linkId = "k2"
        lib.cards = [open("o"), ask1, ask2]
        lib.deleteProject("q")
        XCTAssertEqual(lib.lessons.first?.links?.map(\.id), ["k2"])
        XCTAssertEqual(lib.cards.map(\.id), ["o", "ask2"])
    }

    func testOwnPagesAreTheOnesYouBroughtIn() {
        var lib = Library()
        lib.projects = [Project(id: "s", title: "Sample", color: .blue, sample: true)]
        lib.pages = [Page(id: "1", projectId: "s", kind: "note", text: "x")]
        XCTAssertFalse(lib.hasOwnPages)
        lib.pages.append(Page(id: "2", kind: "note", text: "y"))
        XCTAssertTrue(lib.hasOwnPages)
    }

    // MARK: What this iPhone's model writes

    let page = Page(id: "page1", projectId: "p", kind: "screenshot", text: "A skilled leader acts as an entrepreneur of identity. He defines who we are and presents himself as the most typical member of that group. Followers then experience his victories as their own. The bond grows strongest when the group has lost status and feels insecure about its place in the world.")

    let trade = Page(id: "page2", projectId: "p", kind: "screenshot", text: "Prices rise when supply falls and demand stays the same, as every market trader learns early on in the trade. A trader who forgets it goes home with unsold fruit.")

    func testIdeasAreReadFromPlainLinesAndCheckedAgainstThePage() {
        let out = """
        Here are the ideas:
        IDEA: entrepreneur of identity | the book claims that a skilled leader defines who the group is and becomes its typical member
        IDEA: Moral Reproportion | A skilled leader presents himself as the most typical member of that group.
        IDEA: The Page's Point | The text says that a leader matters to a group that has lost status.
        2. IDEA: supply falls | Prices rise when supply falls \u{2014} while demand stays the same
        IDEA: Skilled Leader | A skilled leader in Boston defines who the group is and becomes its typical member.
        IDEA: Identity | A leader.
        IDEA: Lost Status | How the bond grows strongest when the group has lost status and feels insecure.
        """
        let ideas = DeviceLessons.ideas(out, pages: [page, trade])
        XCTAssertEqual(ideas.map(\.title), ["Entrepreneur of Identity", "Supply Falls"], "A title the page does not hold, a claim about the page itself, a place that is not there and half a sentence are dropped")
        XCTAssertEqual(ideas.map(\.page), [0, 1])
        XCTAssertEqual(ideas.map(\.sentence), ["A skilled leader defines who the group is and becomes its typical member.", "Prices rise when supply falls, while demand stays the same."])
        XCTAssertEqual(DeviceLessons.ideas(out, pages: [page, trade], covered: ["Entrepreneur of identity"]).map(\.title), ["Supply Falls"])
        XCTAssertTrue(DeviceLessons.ideas("I'm sorry, I can't help with that.", pages: [page]).isEmpty)
    }

    func testAWhiteboardAndAVeryLongSentenceStillGiveAPassage() {
        let board = Page(id: "b", projectId: "p", kind: "photo", text: "ELASTICITY\nTax burden falls on LESS elastic side\nDWL bigger when elastic\nTR up when P up and inelastic")
        XCTAssertEqual(DeviceLessons.passage(.init(title: "Tax Burden", sentence: "The less elastic side of a market carries more of the tax burden.", page: 0), page: board), "Tax burden falls on LESS elastic side")
        let long = "It is said that " + (0..<45).map { "clause number \($0)" }.joined(separator: ", ") + "; the noble man lives in trust with himself and forgets his injuries quickly; " + (0..<30).map { "more words \($0)" }.joined(separator: ", ") + ". It ends here at last."
        let piece = DeviceLessons.passage(.init(title: "Noble Trust", sentence: "The noble man trusts himself and forgets injuries quickly.", page: 0), page: Page(id: "l", kind: "screenshot", text: long + " Another short sentence follows it now."))
        XCTAssertEqual(piece?.contains("the noble man lives in trust with himself and forgets his injuries quickly"), true)
        XCTAssertLessThanOrEqual(TextKit.wordCount(piece ?? ""), 80)
    }

    func testAnIdeaIsHeldByOnePageOrDropped() {
        func kept(_ line: String) -> [Int] { DeviceLessons.ideas("IDEA: " + line, pages: [page, trade]).map(\.page) }
        XCTAssertEqual(kept("Freedom First | Individuals must be free to act without interference to live authentically."), [], "Known from elsewhere")
        XCTAssertEqual(kept("Typical Member | A leader shows the others that he is one of them and shares what they went through."), [], "Two words of eleven are not the page's claim")
        XCTAssertEqual(kept("Belonging by Definition | A skilled leader defines the group and wins its trust when it feels insecure."), [], "The book never names it so")
        XCTAssertEqual(kept("Skilled Leader | A skilled leader defines the group and wins its trust when it feels insecure."), [0])
        // Words of two pages do not add up to one idea: a title on one and the claim, or a name, on the other.
        XCTAssertEqual(kept("Skilled Leader | Prices rise when supply falls and demand stays the same for every trader."), [])
        let dated = Page(id: "page3", projectId: "p", kind: "screenshot", text: "In 1998 the savings of a whole country were gone, and people blamed the reformers for what had happened to them.")
        XCTAssertEqual(DeviceLessons.ideas("IDEA: Skilled Leader | A skilled leader defined who the group is and became its typical member in 1998.", pages: [page, dated]).map(\.page), [])
        XCTAssertEqual(DeviceLessons.ideas("IDEA: Blamed Reformers | People blamed the reformers in 1998 when the savings of the country were gone.", pages: [page, dated]).map(\.page), [1])
    }

    func testNamesAndNumbersAreOnThePageAsTheyStand() {
        let past = Page(id: "past", projectId: "p", kind: "screenshot", text: "In 1917 political propaganda grew quickly in Russian cities. It strengthened public support for the war, and the state spent 2,191 roubles on every poster it printed for the public.")
        func kept(_ line: String) -> Int { DeviceLessons.ideas("IDEA: " + line, pages: [past]).count }
        XCTAssertEqual(kept("Political Propaganda | Political propaganda strengthened public support for the war in 1917."), 1)
        XCTAssertEqual(kept("Political Propaganda | Political propaganda strengthened public support for the war in 191."), 0, "Part of 1917, and of 2,191")
        XCTAssertEqual(kept("Political Propaganda | Jordan used political propaganda to strengthen public support for the war."), 0, "A name at the start of the sentence")
        XCTAssertEqual(kept("Political Propaganda | Jobs used political propaganda to strengthen public support for the war."), 0)
        XCTAssertEqual(kept("Political Propaganda | It strengthened public support for the war as propaganda grew quickly."), 1)
        XCTAssertEqual(kept("Political Propaganda | Supporting the war became normal once political propaganda grew in the cities."), 1, "There as support")
        XCTAssertEqual(kept("Political Propaganda | Russia used political propaganda to strengthen public support for the war."), 1, "There in Russian")
        XCTAssertEqual(kept("1905 Propaganda | Political propaganda strengthened public support for the war in the cities."), 0, "A year in the title")
        XCTAssertEqual(kept("1917 Propaganda | Political propaganda strengthened public support for the war in the cities."), 1)
        XCTAssertTrue(DeviceLessons.holds("about 1,000 people", "1,000"))
        XCTAssertFalse(DeviceLessons.holds("about 1,000,000 people", "1,000"))
        XCTAssertFalse(DeviceLessons.holds("they were using it", "us"))
        XCTAssertTrue(DeviceLessons.holds("in the us, too.", "us"))
    }

    func testAThemeExplainsWithThePagesOwnWords() throws {
        let set = Project(id: "p", title: "The Red Mirror", color: .blue)
        let idea = DeviceLessons.Idea(title: "Entrepreneur of Identity", sentence: "A skilled leader defines who the group is and becomes its typical member.", page: 0)
        let t = try XCTUnwrap(DeviceLessons.theme(idea, pages: [page], set: set))
        let quote = try XCTUnwrap(t.quote)
        XCTAssertTrue(page.text.contains(quote.text), "Word for word")
        XCTAssertTrue(quote.text.hasPrefix("A skilled leader acts as an entrepreneur of identity."))
        XCTAssertEqual(t.questions.map(\.question), ["What does The Red Mirror mean by \u{201C}Entrepreneur of Identity\u{201D}?"])
        XCTAssertEqual(t.questions[0].answer, idea.sentence)
        XCTAssertNil(t.questions[0].wrong, "Never multiple choice")

        var lib = Library()
        lib.projects = [set]
        lib.pages = [page]
        let row = DeviceLessons.row(setId: "p", theme: t, now: now)
        let once = StudyEngine.apply(row, to: lib, now: now)
        XCTAssertEqual(once.lessons.map(\.by), ["device"])
        XCTAssertEqual(StudyEngine.apply(row, to: once, now: now), once)
        XCTAssertTrue(DeviceLessons.pages(once, setId: "p", read: []).isEmpty, "A page a theme covers is not read again")
        XCTAssertEqual(StudyEngine.waitingPages(once, projectId: "p"), ["page1"], "It still waits for an assistant")

        // Read with other pages, it takes the place of what the app's rules built from its own page only.
        lib.pages = [page, trade]
        func built(_ id: String, _ page: String, kind: String = "fact") -> Card { Card(id: id, lessonId: "rules", projectId: "p", pageId: page, kind: kind, statement: "A sentence from \(page).", cloze: "sentence", srs: .fresh(now: now)) }
        lib.lessons = [Lesson(id: "rules", projectId: "p", title: "Built by the app", summary: "", order: 0)]
        lib.cards = [built("one", "page1"), built("two", "page2"), built("drawing", "page2", kind: "picture"), built("own drawing", "page1", kind: "picture")]
        let both = StudyEngine.apply(DeviceLessons.row(setId: "p", theme: t, now: now), to: lib, now: now)
        XCTAssertEqual(Set(both.cards.filter { $0.lessonId == "rules" }.map(\.id)), ["two", "drawing"], "The other page keeps its cards and its picture")
        XCTAssertEqual(both.cards.first { $0.id == "own drawing" }?.lessonId, both.lessons.first(where: \.isWritten)?.id)
        XCTAssertFalse(both.cards.contains { $0.id == "one" })
        // Two iPhones that find different ideas on one page keep both; the same idea is the same record on both.
        let other = try XCTUnwrap(DeviceLessons.theme(.init(title: "Lost Status", sentence: "The bond grows strongest when the group has lost status and feels insecure.", page: 0), pages: [page], set: set))
        XCTAssertNotEqual(DeviceLessons.row(setId: "p", theme: other, now: now).id, row.id)
        XCTAssertEqual(DeviceLessons.row(setId: "p", theme: t, now: now + 60).id, row.id)
        var second = once
        second.mergeAccountCopy(StudyEngine.apply(DeviceLessons.row(setId: "p", theme: other, now: now), to: lib, now: now))
        XCTAssertEqual(Set(second.lessons.filter { $0.by == "device" }.map(\.title)), ["Entrepreneur of Identity", "Lost Status"])
        // Nothing on the page is about it: no theme.
        XCTAssertNil(DeviceLessons.theme(.init(title: "Photosynthesis", sentence: "Plants turn sunlight into sugar inside green cells.", page: 0), pages: [page], set: set))
    }

    // MARK: Look It Up

    func testLookUpAsksWithTheAuthorFirstThenForTheIdeaAlone() async {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "The Red Mirror", author: "Gulnaz Sharafutdinova", color: .blue, type: "book")]
        var o = open("o"); o.concept = "Entrepreneur of identity"
        lib.cards = [o]
        let full = "Entrepreneur of identity Gulnaz Sharafutdinova"
        XCTAssertEqual(LookUp.words(for: theme(), in: lib), full)
        lib.cards = []
        lib.projects[0].type = "class"; lib.projects[0].category = "Economics"
        XCTAssertEqual(LookUp.words(for: theme(), in: lib), Categories.names.contains("Economics") ? "Theme Economics" : "Theme")
        XCTAssertEqual(LookUp.withoutAuthor(full, "Gulnaz Sharafutdinova"), "Entrepreneur of identity")
        XCTAssertNil(LookUp.withoutAuthor("Entrepreneur of identity", "Gulnaz Sharafutdinova"))
        XCTAssertNil(LookUp.withoutAuthor("Gulnaz Sharafutdinova", "Gulnaz Sharafutdinova"))
    }

    func testLookUpReadsItsSources() {
        let wiki = #"{"query":{"pages":{"2":{"title":"Identity","index":2,"extract":"Identity may refer to:","canonicalurl":"https://en.wikipedia.org/wiki/Identity"},"1":{"title":"Social identity theory","index":1,"extract":"Social identity is the portion of a self-concept derived from membership in a social group.","canonicalurl":"https://en.wikipedia.org/wiki/Social_identity_theory"}}}}"#
        XCTAssertEqual(LookUp.wikipedia(Data(wiki.utf8))?.map(\.title), ["Social identity theory"])
        XCTAssertNil(LookUp.wikipedia(Data(#"{"error":{"code":"cirrussearch-too-busy-error"}}"#.utf8)), "Too busy is not nothing found")
        XCTAssertEqual(LookUp.wikipediaTitleList(Data(#"["x",["Freedom of speech","Censorship"],["",""],["",""]]"#.utf8)), ["Freedom of speech", "Censorship"])
        let books = #"{"docs":[{"key":"/works/OL1W","title":"The Red Mirror","author_name":["Gulnaz Sharafutdinova"],"first_publish_year":2020,"subject":["Political leadership","nyt:list=1"]}]}"#
        XCTAssertEqual(LookUp.books(Data(books.utf8))?.first?.text, "By Gulnaz Sharafutdinova, 2020. About political leadership.")
        let works = #"{"message":{"items":[{"DOI":"10.1/a b","title":["A <i>study</i>"],"author":[{"family":"One"},{"family":"Two"},{"family":"Three"}],"issued":{"date-parts":[[2001,2]]},"container-title":["Mind"]}]}}"#
        let r = LookUp.research(Data(works.utf8))?.first
        XCTAssertEqual(r?.title, "A study")
        XCTAssertEqual(r?.text, "One and others, Mind, 2001.")
        XCTAssertEqual(r?.url, "https://doi.org/10.1/a%20b")
        XCTAssertNil(LookUp.research(Data("busy".utf8)))
        // A result that shares no word with the search goes, unless none does.
        func hit(_ title: String, _ text: String) -> LookUp.Found { .init(group: .explained, title: title, text: text, url: "https://en.wikipedia.org/wiki/\(title)") }
        let hits = [hit("Entrepreneurship", "The creation of economic value."), hit("Norm entrepreneur", "Someone who changes a norm."), hit("Church of Corinth", "An early Christian community founded by Paul.")]
        XCTAssertEqual(LookUp.relevant(hits, to: "Entrepreneur of identity").map(\.title), ["Entrepreneurship", "Norm entrepreneur"])
        XCTAssertTrue(LookUp.relevant(hits, to: "Nietzche").isEmpty)
        // A book counts when its title and author hold a third of the search's words, and never when it is this set.
        let shelf = #"{"docs":[{"key":"/works/OL1W","title":"On Liberty","author_name":["John Stuart Mill"],"first_publish_year":1859},{"key":"/works/OL3W","title":"On Liberty","author_name":["John Stuart Mill"],"first_publish_year":1901},{"key":"/works/OL2W","title":"The Conspirators Hierarchy","author_name":["John Coleman"]}]}"#
        XCTAssertEqual(LookUp.books(Data(shelf.utf8), asked: "Silencing an opinion John Stuart Mill")?.map(\.title), ["On Liberty"])
        XCTAssertEqual(LookUp.books(Data(shelf.utf8), asked: "John Stuart Mill", own: "On Liberty")?.count, 1)
        XCTAssertEqual(LookUp.openLibrary("C++ & more").absoluteString.contains("q=C%2B%2B%20%26%20more"), true)
    }
}
