import XCTest

/// Spec 38: class and "other" sets follow the web's drill rules (web/src/engine/drill-first.test.ts).
final class SessionDrillTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_795_000_000)
    let lesson = Lesson(id: "l1", projectId: "p", title: "Vectors", summary: "", order: 0)

    func fact(_ id: String, _ statement: String, term: String? = nil, definition: String? = nil, cloze: String? = nil, pageId: String? = nil,
              lessonId: String = "l1", projectId: String = "p", srs: Srs? = nil) -> Card {
        Card(id: id, lessonId: lessonId, projectId: projectId, pageId: pageId, kind: "fact", statement: statement, cloze: cloze, answer: term,
             term: term, definition: definition, srs: srs ?? .fresh(now: now))
    }

    var defs: [Card] {
        [("head(df)", "Returns the first six rows"), ("tail(df)", "Returns the last six rows"), ("c()", "Combines values into a vector"),
         ("filter()", "Keeps rows satisfying a test"), ("select()", "Keeps the columns you name"), ("NA", "Marks a missing value in R")]
            .enumerated().map { i, d in fact("def\(i)", "\(d.0): \(d.1).", term: d.0, definition: d.1) }
    }

    func session(_ lesson: Lesson, _ cards: [Card], pool: [Card], drill: Bool, practice: [String]? = nil, seed: UInt64 = 1) -> [Exercise] {
        var profile = Library().profile
        if let practice { profile.practice = practice }
        var rng = SeededRNG(seed: seed)
        return SessionBuilder.build(lesson: lesson, cards: cards, projectCards: pool, profile: profile, drill: drill, now: now, rng: &rng)
    }

    /// At levels 0 and 1 every set recalls one definition it has already recognized, by typing its term, never first.
    func testRecallsSomethingAlreadyRecognizedAtBothEarlyLevels() {
        for drill in [true, false] {
            for level in [0, 1] {
                for seed: UInt64 in 1...6 {
                    var l = lesson
                    l.level = level
                    let questions = session(l, defs, pool: defs, drill: drill, practice: ["flash"], seed: seed)
                    let recall = questions.filter { $0.kind == .termType }
                    XCTAssertEqual(recall.count, 1, "drill \(drill) level \(level) seed \(seed)")
                    guard let first = recall.first, let at = questions.firstIndex(of: first) else { continue }
                    XCTAssertTrue(questions[..<at].contains { [.defMc, .mc, .match].contains($0.kind) && $0.cardIds.contains(first.cardId) })
                    XCTAssertNotEqual(questions.first?.kind, .termType)
                }
            }
        }
    }

    func testLeavesRecognitionAndRecallUnchangedWhenNoDefinitionCanBeUsed() {
        XCTAssertEqual(session(lesson, [defs[0]], pool: [defs[0]], drill: true), [])
        var l = lesson
        l.level = 2
        XCTAssertEqual(session(l, defs, pool: defs, drill: false).filter { $0.kind == .termType }.count, 1)
    }

    /// A class drops whole-page forms and generic blanks, and can serve a short session (five questions).
    func testDropsPageFormsAndGenericBlanks() {
        let generic = [
            fact("weak1", "Press the blue button to continue.", cloze: "blue", pageId: "a"),
            fact("weak2", "The optional memo has a shiny cover.", cloze: "shiny", pageId: "a"),
            fact("weak3", "Never push the cart around a corner.", cloze: "cart", pageId: "a"),
            fact("weak4", "Dinner starts when the music stops.", cloze: "dinner", pageId: "b"),
        ]
        var cards = Array(defs.prefix(2)) + generic
        var pool = cards + defs.dropFirst(2).map { var c = $0; c.lessonId = "other"; return c }
        let bound = fact("bound", "A linear scan takes O(n) time.", cloze: "scan")
        cards.append(bound)
        pool.append(bound)
        for seed: UInt64 in 1...4 {
            let questions = session(lesson, cards, pool: pool, drill: true, seed: seed)
            XCTAssertEqual(questions.count, 5)
            XCTAssertFalse(questions.flatMap(\.cardIds).contains { $0.hasPrefix("weak") })
            XCTAssertTrue(questions.contains { $0.kind == .mc && $0.answer == "O(n)" && $0.options.allSatisfy { $0.hasPrefix("O(") } })
            let book = session(lesson, cards, pool: pool, drill: false, seed: seed)
            XCTAssertTrue(book.contains { $0.kind == .mc && ($0.form == "gist" || $0.form == "odd") })
            XCTAssertGreaterThan(book.count, questions.count)
        }
    }

    /// Review, practice tests and mixed-set practice ask a class card only when it has something of its own to ask.
    func testFiltersClassQuestionsInReviewPracticeTestsAndMixedPractice() {
        var srs = Srs.fresh(now: now)
        srs.state = "review"
        let weak = fact("weak", "The optional memo has a shiny cover.", cloze: "shiny", srs: srs)
        let book = fact("book", "Press the blue button to continue.", cloze: "blue", lessonId: "book-lesson", projectId: "book", srs: srs)
        let cards = [weak, book]
        let drill: Set<String> = ["p"]
        let profile = Library().profile
        var lib = Library()
        lib.projects = [Project(id: "p", title: "R", color: .blue, type: "class"), Project(id: "book", title: "Book", color: .red, type: "book")]
        lib.lessons = [lesson, Lesson(id: "book-lesson", projectId: "book", title: "Book", summary: "", order: 0)]
        lib.cards = cards
        XCTAssertEqual(SessionBuilder.drillProjects(lib.projects), drill)
        var rng = SeededRNG(seed: 15)
        for exercises in [
            SessionBuilder.practice(cards: cards, profile: profile, drillProjects: drill, now: now.addingTimeInterval(86_400), rng: &rng),
            SessionBuilder.connection([weak], [book], profile: profile, drillProjects: drill, rng: &rng),
            SessionBuilder.fromCards(cards, pool: cards, defs: [], drillProjects: drill, rng: &rng),
            PracticeTest.build(project: lib.projects[1], lib: lib, rng: &rng),
        ] {
            XCTAssertFalse(exercises.isEmpty)
            XCTAssertTrue(exercises.allSatisfy { $0.cardIds == ["book"] }, "\(exercises.map(\.cardIds))")
        }
        XCTAssertEqual(PracticeTest.build(project: lib.projects[0], lib: lib, rng: &rng), [])
    }

    func testAGenericWordIsNotAKeyBlank() {
        let weak = fact("weak", "Yellow is a common color.", cloze: "common")
        XCTAssertNil(SessionBuilder.KeyBlanks(pool: [weak]).word(weak))
    }

    /// Typed code is checked token by token, as on the web (spec 16).
    func testSyntaxChecking() {
        let rows: [(String, String, CheckResult)] = [
            ("head( df );", "head(df)", .correct), ("install.packages('dplyr');", "install.packages(\"dplyr\")", .correct),
            ("head(df, 5)", "head(df)", .wrong), ("head(df2)", "head(df)", .wrong), ("head(DF)", "head(df)", .wrong),
            ("mean(x, na.rm = F)", "mean(x, na.rm = T)", .wrong), ("print('a  b')", "print('a b')", .wrong),
            ("print(\"it\u{2019}s\")", "print(\"it's\")", .wrong), ("f(1 L)", "f(1L)", .wrong), ("f(x < - 1)", "f(x <- 1)", .wrong),
            ("head(df); tail(df)", "head(df)", .wrong), ("head(df).", "head(df)", .wrong),
        ]
        for (input, answer, verdict) in rows { XCTAssertEqual(AnswerChecker.check(input, against: answer), verdict, input) }
    }

    /// Definition prompts read mid-sentence: a leading capital is lowered unless it starts an acronym.
    func testDefinitionPromptsReadMidSentence() {
        func card(_ term: String, _ definition: String) -> Card {
            Card(id: term, lessonId: "l", projectId: "p", kind: "fact", statement: "\(term): \(definition).", answer: term,
                 distractors: ["Big Theta", "Big O", "Collision"], term: term, definition: definition)
        }
        var rng = SeededRNG(seed: 3)
        XCTAssertEqual(SessionBuilder.make(.mc, card: card("Big Omega", "A lower bound on how fast a function grows"), extraWords: [], rng: &rng).body,
                       "Which term means: a lower bound on how fast a function grows?")
        XCTAssertEqual(SessionBuilder.make(.mc, card: card("Genome", "DNA of an organism taken as a whole"), extraWords: [], rng: &rng).body,
                       "Which term means: DNA of an organism taken as a whole?")
    }

    /// Code reads as code: "Pick what it does" and "Write the code" (spec 16), and a hint names the arguments.
    func testCodeInstructions() throws {
        let head = defs[0]
        let recall = try XCTUnwrap(SessionBuilder.termType(head, hintAtArguments: true))
        XCTAssertEqual(recall.instruction, "Write the code")
        XCTAssertEqual(recall.answer, "head(df)")
        XCTAssertTrue(recall.body.hasSuffix(". Use df inside the parentheses."), recall.body)
        var rng = SeededRNG(seed: 4)
        let pick = try XCTUnwrap(SessionBuilder.defMC(head, defs: defs, rng: &rng))
        XCTAssertEqual(pick.instruction, "Pick what it does")
        XCTAssertEqual(SessionBuilder.termType(fact("w", "Genome: DNA of an organism.", term: "Genome", definition: "DNA of an organism"))?.instruction, "Type the term")
    }

    func testCodeBlanksCompareWithoutSpacing() {
        XCTAssertEqual(CodeNotes.normalizeCode(" df %>% filter( x > 1 ); "), "df%>%filter(x>1)")
        XCTAssertEqual(CodeNotes.normalizeCode("“a”"), CodeNotes.normalizeCode("\"a\""))
    }

    /// "Practice both" finds key words across the library, as the web does: a class blank whose word shows up in
    /// a third lesson is asked.
    func testPracticeBothFindsKeyWordsAcrossTheLibrary() {
        let mutation = fact("mut", "Mutations alter DNA.", cloze: "Mutations", lessonId: "class-lesson", projectId: "p")
        var withWrong = mutation
        withWrong.distractors = ["Deletions", "Insertions", "Substitutions"]
        let dna = fact("dna", "DNA stores hereditary information.", cloze: "hereditary", lessonId: "book-lesson", projectId: "book")
        let third = fact("m2", "Mutations affect proteins.", cloze: "proteins", lessonId: "class-lesson-2", projectId: "p")
        var rng = SeededRNG(seed: 2)
        let ex = SessionBuilder.connection([withWrong], [dna], pool: [withWrong, dna, third], profile: Library().profile, drillProjects: ["p"], rng: &rng)
        // The answer at the start of a sentence is the lowercase word, as on the web.
        XCTAssertTrue(ex.contains { $0.cardId == "mut" && $0.answer == "mutations" }, "\(ex.map(\.cardIds))")
        var again = SeededRNG(seed: 2)
        let twoLessons = SessionBuilder.connection([withWrong], [dna], profile: Library().profile, drillProjects: ["p"], rng: &again)
        XCTAssertFalse(twoLessons.contains { $0.cardId == "mut" }, "the two lessons alone have the word once")
    }

    /// A class concept with two wrong answers is asked as multiple choice (three choices), never as a second true or false.
    func testAConceptWithTwoWrongAnswersIsMultipleChoice() throws {
        var concept = fact("cc", "A cell stores DNA.")
        concept.question = "What does a cell store?"
        concept.answer = "DNA"
        concept.concept = "Storage"
        concept.distractors = ["Water", "Lipids"]
        var rng = SeededRNG(seed: 4)
        let e = try XCTUnwrap(SessionBuilder.drillMC(concept, pool: [concept], blanks: .init(pool: [concept]), defs: [], rng: &rng))
        XCTAssertEqual(e.kind, .mc)
        XCTAssertEqual(Set(e.options), ["DNA", "Water", "Lipids"])
    }

    /// Practice uses a due card twice when few are due (the web's card picker): its definition picked, then typed.
    func testSparsePracticeCanTypeTheTermAfterPickingIt() {
        var srs = Srs.fresh(now: now)
        srs.state = "review"
        srs.due = ISO.string(now.addingTimeInterval(-60))
        let cards = [fact("mi", "Mitosis: division into two identical cells.", term: "Mitosis", definition: "Division into two identical cells", srs: srs),
                     fact("os", "Osmosis: water crossing a membrane.", term: "Osmosis", definition: "Water crossing a membrane"),
                     fact("di", "Diffusion: particles spreading out.", term: "Diffusion", definition: "Particles spreading out")]
        var kinds: Set<ExerciseKind> = []
        for seed: UInt64 in 1...6 {
            var rng = SeededRNG(seed: seed)
            let ex = SessionBuilder.practice(cards: cards, profile: Library().profile, drillProjects: ["p"], now: now, rng: &rng)
            XCTAssertEqual(ex.map(\.cardId), ["mi", "mi"])
            XCTAssertEqual(ex.first?.kind, .defMc)
            kinds.formUnion(ex.map(\.kind))
        }
        XCTAssertTrue(kinds.contains(.termType))
    }

    /// A code chip is colored by the same check that grades it: "head(DF)" for "head(df)" is wrong, spacing aside.
    func testAWrongCodeChipIsWrong() {
        var bank = Exercise(kind: .bank, cardIds: ["c"])
        bank.blanks = ["head(df)"]
        XCTAssertFalse(bank.blankMatches("head(DF)", "head(df)"))
        XCTAssertTrue(bank.blankMatches("head( df )", "head(df)"))
        XCTAssertTrue(bank.blankMatches("Mitochondria", "mitochondria"))
    }

    /// The practice test alternates quotes as the web: a word bank in an even slot, first letters in an odd one.
    func testPracticeTestQuotesAlternateLikeTheWeb() {
        var lib = Library()
        lib.projects = [Project(id: "p", title: "Computing", color: .blue, type: "class")]
        lib.lessons = [Lesson(id: "q", projectId: "p", title: "Quotes", summary: "", kind: "quotes", order: 0)]
        lib.cards = ["The purpose of computing is insight, not numbers.", "Programs must be written for people to read."].enumerated().map { i, q in
            Card(id: "q\(i)", lessonId: "q", projectId: "p", kind: "quote", statement: q, srs: .fresh(now: now))
        }
        for seed: UInt64 in 1...4 {
            var rng = SeededRNG(seed: seed)
            let test = PracticeTest.build(project: lib.projects[0], lib: lib, rng: &rng)
            XCTAssertEqual(test.map(\.kind), [.qBank3, .qLetters], "seed \(seed)")
        }
    }

    /// A thin class lesson whose one card has nothing else to ask still serves its explain question, as on the web.
    func testAThinClassLessonStillServesItsDeepQuestion() {
        var l = lesson
        l.level = 2
        let card = fact("blue", "Press the blue button to continue.", cloze: "blue")
        for seed: UInt64 in 1...12 {
            let kinds = session(l, [card], pool: [card], drill: true, seed: seed).map(\.kind)
            XCTAssertEqual(kinds, [.explain], "seed \(seed)")
        }
    }

    /// An empty wrong answer saved in a card never crashes a lesson; the web asks nothing here either.
    func testAnEmptyWrongAnswerDoesNotCrash() {
        let cards = [
            fact("c1", "Criticism erodes trust", cloze: "Criticism"),
            fact("c2", "Criticism discourages new ideas.", cloze: nil),
        ].enumerated().map { i, c -> Card in var c = c; if i == 0 { c.distractors = ["", "motivation", "appreciation"] }; return c }
        for seed: UInt64 in 1...6 {
            XCTAssertEqual(session(lesson, cards, pool: cards, drill: true, seed: seed), [], "seed \(seed)")
        }
        // The web's pattern finds an empty term only between two non-letters or before the end after one.
        XCTAssertNil(WebText.findTerm("Criticism erodes trust", ""))
        XCTAssertEqual(WebText.findTerm("Criticism erodes trust.", "")?.location, 23)
        XCTAssertEqual(WebText.findTerm("", "")?.location, 0)
    }
}
