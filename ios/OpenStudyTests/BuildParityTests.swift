import XCTest

/// Spec 37: the iPhone builds the same lessons and cards as the web from the same notes.
/// Fixtures/build-parity.json holds note sets (R, Python and algorithms class notes, biology files,
/// mixed file names, headings, photos, word lists, the sample library, book prose, a book from titled PDFs,
/// R notes with Chinese glosses, "Maße" next to "Masse", 70 numbered and unnumbered files, and photos and
/// diagrams that become picture cards) with the cards
/// the web's buildProject made from them (web/src/engine/classbuilder.ts at the time of this step).
/// Quotes are not compared: the iPhone's quote picker is older and differs in order (spec 37, "Not in this step").
final class BuildParityTests: XCTestCase {
    struct FWord: Decodable { let term: String; let definition: String? }
    struct FPage: Decodable {
        let id: String; let text: String; let createdAt: String; let kind: String?; let sourceName: String?; let header: String?
        let heading: String?; let sourceTitle: String?; let sourceIndex: Int?; let verbatim: Bool?; let suggestedAuthor: String?; let words: [FWord]?
        let image: String?
    }
    struct FProject: Decodable { let title: String; let author: String?; let type: String }
    struct FCard: Decodable {
        let pageId: String?; let statement: String; let cloze: String; let question: String; let answer: String; let distractors: [String]
        let falseStatement: String; let term: String?; let definition: String?; let concept: String?
    }
    struct FPicture: Decodable { let pageId: String; let statement: String; let question: String }
    struct FLesson: Decodable { let title: String; let summary: String; let cards: [FCard]; let pictures: [FPicture]? }
    struct FResult: Decodable { let lessons: [FLesson] }
    struct FCase: Decodable { let name: String; let project: FProject; let pages: [FPage]; let result: FResult }

    func cases() throws -> [FCase] {
        let url = try XCTUnwrap(Bundle(for: BuildParityTests.self).url(forResource: "build-parity", withExtension: "json"))
        return try JSONDecoder().decode([FCase].self, from: Data(contentsOf: url))
    }

    /// The web keeps a file's title in `sourceTitle`; the iPhone keeps it in `header` on pdf, slides and doc pages.
    func page(_ f: FPage) -> Page {
        let kind = f.kind ?? "note"
        let header = ["pdf", "slides", "doc"].contains(kind) ? f.sourceTitle : f.header
        return Page(id: f.id, kind: kind, text: f.text, header: header, suggestedAuthor: f.suggestedAuthor, image: f.image, createdAt: f.createdAt,
                    sourceName: f.sourceName, sourceIndex: f.sourceIndex, heading: f.heading, verbatim: f.verbatim,
                    words: f.words?.map { WordEntry(term: $0.term, definition: $0.definition) })
    }

    func testEveryCardMatchesTheWeb() throws {
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 27)
        var cards = 0
        for c in all {
            let r = LessonFactory.build(pages: c.pages.map(page), title: c.project.title, author: c.project.author, type: c.project.type)
            XCTAssertEqual(r.lessons.map(\.title), c.result.lessons.map(\.title), c.name)
            XCTAssertEqual(r.lessons.map(\.summary), c.result.lessons.map(\.summary), c.name)
            for (l, w) in zip(r.lessons, c.result.lessons) {
                XCTAssertEqual(l.cards.count, w.cards.count, "\(c.name) / \(w.title)")
                // Picture cards (spec 11.2) join the lesson the web puts them in.
                XCTAssertEqual(l.pictures.map { [$0.pageId, $0.statement, $0.question] },
                               (w.pictures ?? []).map { [$0.pageId, $0.statement, $0.question] }, "\(c.name) / \(w.title) pictures")
                for (x, y) in zip(l.cards, w.cards) {
                    cards += 1
                    let at = "\(c.name) / \(w.title) / \(y.statement)"
                    XCTAssertEqual(x.statement, y.statement, at)
                    XCTAssertEqual(x.cloze, y.cloze, at)
                    XCTAssertEqual(x.question, y.question, at)
                    XCTAssertEqual(x.answer, y.answer, at)
                    XCTAssertEqual(x.distractors, y.distractors, at)
                    XCTAssertEqual(x.falseStatement, y.falseStatement, at)
                    XCTAssertEqual(x.term, y.term, at)
                    XCTAssertEqual(x.definition, y.definition, at)
                    XCTAssertEqual(x.concept, y.concept, at)
                    XCTAssertEqual(x.pageId, y.pageId, at)
                }
            }
        }
        XCTAssertGreaterThan(cards, 250)
    }

    func testCodeNotesBecomeSyntaxCards() throws {
        let r = try XCTUnwrap(cases().first { $0.name == "R programming notes" })
        let built = LessonFactory.build(pages: r.pages.map(page), title: r.project.title, author: nil, type: "class")
        let head = try XCTUnwrap(built.lessons.flatMap(\.cards).first { $0.term == "head(df)" })
        XCTAssertEqual(head.question, "What does head(df) do?")
        XCTAssertEqual(head.definition, "Returns the first six rows of a data frame")
        // A fill-in blank never cuts a code name in half ("install" from install.packages).
        for card in built.lessons.flatMap(\.cards) where card.term == nil {
            XCTAssertNil(card.question.range(of: #"[A-Za-z0-9_]____|____[A-Za-z0-9_(]"#, options: .regularExpression), card.question)
        }
    }

    func testComplexityBlanksOfferOtherRunningTimes() {
        XCTAssertEqual(LessonBuilder.complexityDistractors("Binary search runs in O(log n) time on a sorted list.", "O(log n)"), ["O(1)", "O(n)", "O(n log n)"])
        // Never a running time the sentence itself states.
        XCTAssertEqual(LessonBuilder.complexityDistractors("Quicksort takes O(n log n) time on average but O(n^2) time in the worst case.", "O(n log n)"),
                       ["O(n)", "O(log n)", "O(2^n)"])
    }

    func testCodeDefinitionDetection() {
        XCTAssertEqual(CodeNotes.detectDefinition("The pipe operator %>% passes the result on its left into the function on its right."),
                       Definition(term: "%>%", definition: "Passes the result on its left into the function on its right"))
        XCTAssertEqual(CodeNotes.detectDefinition("The $ operator selects one column of a data frame, for example df$age."),
                       Definition(term: "$", definition: "Selects one column of a data frame"))
        XCTAssertEqual(CodeNotes.detectDefinition("The assignment operator in R is <-, for example x <- 5 stores 5 in x."),
                       Definition(term: "<-", definition: "The assignment operator in R"))
        XCTAssertEqual(CodeNotes.detectDefinition("c() combines values into a vector, for example c(1, 2, 3).")?.definition, "Combines values into a vector")
        XCTAssertEqual(CodeNotes.detectDefinition("group_by() followed by summarise() computes one summary row per group.")?.term, "group_by() followed by summarise()")
        XCTAssertNil(CodeNotes.detectDefinition("Binary search only works when the list is sorted."))
        XCTAssertNil(CodeNotes.detectDefinition("NA stands for North America in the survey."))
        XCTAssertNil(CodeNotes.detectDefinition("None of the participants could answer."))
        XCTAssertTrue(CodeNotes.onlyInCode("install.packages(\"dplyr\") downloads a package", "packages"))
        XCTAssertTrue(CodeNotes.onlyInCode("group_by() then one row per group", "group"))
        XCTAssertFalse(CodeNotes.onlyInCode("keeps only the columns you name.", "name"))
    }

    /// Term matching folds case one code point at a time like JavaScript's `iu` flags (ICU would match "ß" to "ss").
    /// Expected values come from the web's containsTerm, replaceTerm, exactSurface and onlyInCode.
    func testTermMatchingFoldsCaseLikeJavaScript() {
        XCTAssertEqual(WebText.replaceTerm("Maße and Masse", "masse", "____"), "Maße and ____")
        XCTAssertEqual(LessonBuilder.exactSurface("Maße and Masse appear", "masse"), "Masse")
        XCTAssertFalse(WebText.containsTerm("Maße", "masse"))
        XCTAssertTrue(WebText.containsTerm("GROẞ", "groß"))
        XCTAssertTrue(WebText.containsTerm("ſun", "sun"))
        XCTAssertFalse(WebText.containsTerm("ıs", "is"))
        XCTAssertFalse(WebText.containsTerm("İs", "is"))
        XCTAssertFalse(WebText.containsTerm("Σοφία", "σοφια"))
        XCTAssertFalse(WebText.containsTerm("values缺失值", "values"))
        XCTAssertEqual(WebText.replaceTerm("Élan matters", "élan", "spirit"), "Spirit matters")
        XCTAssertTrue(CodeNotes.onlyInCode("x.Maße and Masse(", "masse"))
        // JavaScript's \b is ASCII, so a Chinese gloss right after "values" still ends the word.
        XCTAssertEqual(CodeNotes.detectDefinition("NA marks missing values缺失值 when data is unavailable.")?.term, "NA")
    }

    /// The web orders files with a comparator that is not a total order; the iPhone sorts like V8 (TimSort) to
    /// match it. Fixtures/file-order.json holds 41 lists of 64 to 400 files (a file number or none at each
    /// position) and the order V8 gave them.
    func testFileOrderMatchesV8() throws {
        struct Case: Decodable { let numbers: [Int?]; let order: [Int] }
        let url = try XCTUnwrap(Bundle(for: BuildParityTests.self).url(forResource: "file-order", withExtension: "json"))
        let all = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
        XCTAssertEqual(all.count, 41)
        func tag(_ i: Int) -> String { String(String(i).map { Array("abcdefghij")[Int(String($0))!] }) }
        for (n, c) in all.enumerated() {
            let names = c.numbers.enumerated().map { i, num in num.map { "Lecture \($0) \(tag(i)).pdf" } ?? "Notes \(tag(i)).pdf" }
            XCTAssertEqual(ClassBuilder.orderFiles(names), c.order.map { names[$0] }, "case \(n), \(names.count) files")
        }
        // Small inputs and a plain comparator behave like any stable sort.
        XCTAssertEqual(JSSort.sorted([3, 1, 2, 1, 0], by: { $0 - $1 }), [0, 1, 1, 2, 3])
        XCTAssertEqual(JSSort.sorted(Array((0..<500).reversed()), by: { $0 - $1 }), Array(0..<500))
    }

    func testDefinitionQuestions() {
        func q(_ term: String, _ def: String) -> String { ClassBuilder.definitionCard(Definition(term: term, definition: def), pageId: nil, allTerms: []).question }
        XCTAssertEqual(q("Data frame", "A table where every column is a vector"), "What is a data frame?")
        XCTAssertEqual(q("Data frame", "Two-dimensional structure with named columns"), "What does data frame mean?")
        XCTAssertEqual(q("Array", "A sequence of values you can index"), "What is an array?")
        XCTAssertEqual(q("Hour", "A period of sixty minutes"), "What is an hour?")
        XCTAssertEqual(q("Unit", "A single thing in a group"), "What is a unit?")
        XCTAssertEqual(q("Enzymes", "Proteins that speed up reactions"), "What are enzymes?")
        XCTAssertEqual(q("Analysis", "Breaking a topic into parts"), "What is analysis?")
        XCTAssertEqual(q("DNA", "The molecule that carries genes"), "What is DNA?")
        XCTAssertEqual(q("Python", "A programming language"), "What is Python?")
        XCTAssertEqual(q("head(df)", "Returns the first six rows"), "What does head(df) do?")
    }
}
