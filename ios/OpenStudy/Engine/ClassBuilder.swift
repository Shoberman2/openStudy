import Foundation

// Lessons for class material and definition cards (spec 8.4), a port of web/src/engine/classbuilder.ts.
// The iPhone keeps a file's title in `header` on pdf, slides and doc pages, where the web keeps it in
// `sourceTitle` and leaves `header` empty; `fileTitle(_:)` and `pageHeader(_:)` map between the two.

public struct Definition: Equatable {
    public var term: String
    public var definition: String
    public init(term: String, definition: String) { self.term = term; self.definition = definition }
}

// MARK: - Definition detection (spec 8.4, 16)

public enum DefinitionDetector {
    static let notTerms: Set<String> = [
        "it", "this", "that", "there", "here", "he", "she", "they", "we", "you", "i", "what", "which", "who", "these", "those",
        "one", "all", "each", "every", "some", "everything", "nothing", "something", "life", "today", "now", "note", "example",
        "answer", "question", "remember", "so", "but", "and", "if", "when", "the", "a", "an",
    ]

    static func has(_ s: String, _ pattern: String, _ options: String.CompareOptions = []) -> Bool {
        s.range(of: pattern, options: options.union(.regularExpression)) != nil
    }

    static func cleanTerm(_ t: String) -> String? {
        let term = t.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^[-*\x{2022}\d.)\s]+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"^(the|a|an)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"[\s,;]+$"#, with: "", options: .regularExpression)
        let ws = TextKit.words(term)
        guard let first = ws.first, ws.count <= 5, !notTerms.contains(first.lowercased()) else { return nil }
        if !has(term, #"^\p{L}"#) || has(term, "[.!?]") || CodeNotes.isCode(term) || has(term, #"[,"]"#) { return nil }
        return term.prefix(1).uppercased() + term.dropFirst()
    }

    static func cleanDef(_ d: String) -> String? {
        let def = d.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^[-:=\s]+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"[.;\s]+$"#, with: "", options: .regularExpression)
        return (4...40).contains(TextKit.wordCount(def)) ? def : nil
    }

    static let sepPattern = try! NSRegularExpression(pattern: #"^([^:=\x{2013}\x{2014}]{1,60}?)\s*(?::|=|\s[-\x{2013}\x{2014}]\s)\s*(.+)$"#)
    static let verbPattern = try! NSRegularExpression(
        pattern: #"^((?:\p{L}[\p{L}'-]*\s+){0,4}\p{L}[\p{L}'-]*)(\s*\([^)]{1,20}\))?\s+(is|are|means|refers to)\s+(.+)$"#, options: [.caseInsensitive])
    static let procedural = try! NSRegularExpression(
        pattern: #"^(.+?\b(?:search|sort|stack|case|notation))\s+((?:repeatedly )?(?:describes|finds|checks|splits|picks|stores|stops)\s+.+)$"#,
        options: [.caseInsensitive])

    /// Detects code definitions first (spec 16), then "Term: definition", "Term - definition", "Term = definition",
    /// "Term is/are/means/refers to definition", "Term (abbr) is ..." (term 1..5 words, definition 4..40 words).
    /// The definition keeps its source casing; cards capitalize it.
    public static func detect(_ line: String) -> Definition? {
        if let code = CodeNotes.detectDefinition(line) { return code }
        let s = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if let (m, ns) = CodeNotes.match(sepPattern, s),
           let term = cleanTerm(ns.substring(with: m.range(at: 1))), let def = cleanDef(ns.substring(with: m.range(at: 2))) {
            return Definition(term: term, definition: def)
        }
        if let (m, ns) = CodeNotes.match(verbPattern, s),
           let term = cleanTerm(ns.substring(with: m.range(at: 1))), let def = cleanDef(ns.substring(with: m.range(at: 4))),
           // "is" sentences need a definitional opener to avoid "Life is long enough".
           has(def, #"^(a|an|the|any|one|when|how|what|where|process|study|movement|ability)\b"#, .caseInsensitive) {
            return Definition(term: term, definition: def)
        }
        return nil
    }

    /// A short technical subject followed by what it does can be tested in both directions.
    static func proceduralDefinition(_ line: String) -> Definition? {
        guard let (m, ns) = CodeNotes.match(procedural, line),
              let term = cleanTerm(ns.substring(with: m.range(at: 1))), let def = cleanDef(ns.substring(with: m.range(at: 2))) else { return nil }
        return Definition(term: term, definition: def)
    }
}

// MARK: - Class lessons (spec 8.4)

public enum ClassBuilder {
    typealias Sent = LessonBuilder.Sent

    static let bulletKinds: Set<String> = ["slides", "doc", "photo", "pdf"]
    /// Kinds whose `header` holds the file's title on the iPhone (the web's `sourceTitle`).
    static let titledKinds: Set<String> = ["pdf", "slides", "doc"]

    static func fileTitle(_ p: Page) -> String? { titledKinds.contains(p.kind) ? p.header : nil }
    static func pageHeader(_ p: Page) -> String? { titledKinds.contains(p.kind) ? nil : p.header }

    // MARK: Definition cards

    static func definitionQuestion(_ term: String, _ definition: String) -> String {
        if CodeNotes.isCode(term) { return "What does \(term) do?" }
        // Internal capitals and names such as Python retain their source casing.
        let named = DefinitionDetector.has(term, #"^\p{Lu}$"#) || DefinitionDetector.has(String(term.dropFirst()), #"\p{Lu}"#)
            || DefinitionDetector.has(term, #"^\p{Lu}\S+['\x{2019}]s\s"#)
            || DefinitionDetector.has(term, "^(?:Python|Java|Ruby|Rust|Swift|Julia|Excel|Matlab|Stata)$", .caseInsensitive)
        if named { return "What is \(term)?" }
        let lower = term.prefix(1).lowercased() + term.dropFirst()
        if DefinitionDetector.has(definition, #"^(a|an)\s"#, .caseInsensitive) {
            let vowelSound = DefinitionDetector.has(lower, "^(?:[aeiou]|honest|honor|hour|heir)")
                && !DefinitionDetector.has(lower, #"^(?:one\b|use|uni(?:t|f|que|vers)|euro)"#)
            return "What is \(vowelSound ? "an" : "a") \(lower)?"
        }
        if DefinitionDetector.has(term, "[^s]s$", .caseInsensitive) && !DefinitionDetector.has(term, "(?:ics|sis|us)$", .caseInsensitive) {
            return "What are \(lower)?"
        }
        if lower.contains(" ") { return "What does \(lower) mean?" }
        return "What is \(lower)?"
    }

    /// One definition card (8.4); wrong answers are the 3 other terms closest in length (web defDraft).
    public static func definitionCard(_ d: Definition, pageId: String?, allTerms: [String]) -> BuiltCard {
        let own = d.term.lowercased()
        let len = (d.term as NSString).length
        let others = Array(allTerms.filter { $0.lowercased() != own }.enumerated().sorted { a, b in
            let da = abs((a.element as NSString).length - len), db = abs((b.element as NSString).length - len)
            if da != db { return da < db }
            if a.element != b.element, WebText.localeLess(a.element, b.element) != WebText.localeLess(b.element, a.element) {
                return WebText.localeLess(a.element, b.element)
            }
            return a.offset < b.offset
        }.prefix(3).map(\.element))
        let defLower = DefinitionDetector.has(d.definition, "^[A-Z][a-z]") ? d.definition.prefix(1).lowercased() + d.definition.dropFirst() : d.definition
        let definition = d.definition.prefix(1).uppercased() + d.definition.dropFirst()
        let bare = defLower.replacingOccurrences(of: #"[.\s]+$"#, with: "", options: .regularExpression)
        return BuiltCard(pageId: pageId, statement: "\(d.term): \(bare).", cloze: d.term, question: definitionQuestion(d.term, bare),
                         answer: d.term, distractors: others, falseStatement: "\(others.first ?? d.term): \(bare).",
                         term: d.term, definition: definition)
    }

    // MARK: Sentences

    /// Sentences for class pages: every line of >= 4 words counts, even without a period.
    static func classSentences(_ pages: [Page]) -> [Sent] {
        var out: [Sent] = []
        var seen = Set<String>()
        var order = 0
        for p in pages {
            let bullets = bulletKinds.contains(p.kind)
            let lines = bullets ? p.text.components(separatedBy: "\n").filter { !$0.isEmpty } : [p.text]
            for line in lines {
                let body = line.replacingOccurrences(of: #"^\s*(?:[-*\x{2022}]|\d+[.)])\s+"#, with: "", options: .regularExpression)
                for s in WebText.splitSentences(body) {
                    let n = TextKit.wordCount(s)
                    if n > 45 || (n < (bullets ? 4 : 7) && CodeNotes.detectDefinition(s) == nil) { continue }
                    guard seen.insert(WebText.words(s).joined(separator: " ")).inserted else { continue }
                    out.append(Sent(text: s, pageId: p.id, header: p.heading ?? pageHeader(p), toks: WebText.tokens(s), order: order))
                    order += 1
                }
            }
        }
        return out
    }

    // MARK: Lesson units

    struct Unit { var title: String?; var sents: [Sent] }

    static func fileNumber(_ name: String) -> Int? {
        guard let r = name.range(of: "\\d+", options: .regularExpression) else { return nil }
        return Int(name[r]) ?? Int.max
    }

    /// A file name or title cleaned for display (web cleanFileTitle): no extension, lecture/week numbers or draft words.
    public static func cleanFileTitle(_ name: String) -> String {
        func re(_ s: String, _ p: String, _ with: String, _ ci: Bool = false) -> String {
            s.replacingOccurrences(of: p, with: with, options: ci ? [.regularExpression, .caseInsensitive] : .regularExpression)
        }
        let stem = re(re(name, #"\.(?:markdown|[a-z0-9]{1,5})$"#, "", true), "_+", " ")
        var t = stem
        t = re(t, #"\b(lecture|lec|week|wk|slides?|notes?|chapter|ch|unit|session|class|part)\s*[-#.]?\s*\d+[a-z]?\b"#, " ", true)
        t = re(t, #"\b(lecture|lec|slides?|notes?|handout|final|draft|v\d+)\b"#, " ", true)
        t = re(t, #"^[\s\-:.,]+|[\s\-:.,]+$"#, "")
        t = re(t, #"\s*[-:]\s*[-:]\s*"#, " - ")
        t = re(t, #"\s+"#, " ").trimmingCharacters(in: .whitespacesAndNewlines)
        t = re(re(re(re(t, #"^[-:]\s*"#, ""), #"\s*[-:]$"#, ""), #"\s+:\s*"#, ": "), #"^[:\s]+"#, "")
        if t.isEmpty { t = stem.trimmingCharacters(in: .whitespacesAndNewlines) }
        return t.prefix(1).uppercased() + t.dropFirst()
    }

    /// "Lecture 4: Enzymes" -> "Enzymes". Course codes belong to the project title, not to each lesson.
    public static func lessonTitleFromFile(_ title: String) -> String {
        let noCode = title.replacingOccurrences(of: #"\b[A-Z]{2,5}\s?-?\d{2,4}[A-Z]?\b"#, with: " ", options: .regularExpression)
        let hasExt = noCode.range(of: #"\.(?:markdown|[a-z0-9]{2,5})$"#, options: [.regularExpression, .caseInsensitive]) != nil
        let t = cleanFileTitle(hasExt ? noCode : noCode + ".x")
        return t.isEmpty ? cleanFileTitle(title + ".x") : t
    }

    /// Groups a file's sentences by heading: consecutive equal headings merge, sections < 3 sentences join the previous.
    static func byHeadings(_ sents: [Sent]) -> [Unit] {
        var units: [Unit] = []
        for s in sents {
            let h = s.header?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let last = units.last, (last.title ?? "") == (h ?? "") { units[units.count - 1].sents.append(s) }
            else { units.append(Unit(title: h, sents: [s])) }
        }
        var merged: [Unit] = []
        for u in units {
            if !merged.isEmpty, u.sents.count < 3 { merged[merged.count - 1].sents += u.sents } else { merged.append(u) }
        }
        if merged.count > 1, merged[0].sents.count < 3 {
            merged[1].sents.insert(contentsOf: merged[0].sents, at: 0)
            merged.removeFirst()
        }
        return merged
    }

    static func kmeansUnits(_ sents: [Sent]) -> [Unit] {
        let k = min(6, max(1, Int((Double(sents.count) / 5).squareRoot().rounded(.toNearestOrAwayFromZero))))
        let assign = LessonBuilder.kmeans(sents, k)
        var raw = [[Sent]](repeating: [], count: k)
        for (i, s) in sents.enumerated() { raw[assign[i]].append(s) }
        return LessonBuilder.absorbSmall(raw)
            .map { Unit(title: nil, sents: $0.sorted { $0.order < $1.order }) }
            .sorted { $0.sents[0].order < $1.sents[0].order }
    }

    /// Files in order: the number in the file name, else import order. The web sorts with a comparator that
    /// is not a total order when numbered and unnumbered names mix, so this replays V8's sort for short arrays
    /// (one run, then binary insertion) to land on the same order.
    static func orderFiles(_ files: [String]) -> [String] {
        let index = Dictionary(files.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { a, _ in a })
        func cmp(_ a: String, _ b: String) -> Int {
            if let na = fileNumber(a), let nb = fileNumber(b), na != nb { return na < nb ? -1 : 1 }
            return index[a]! - index[b]!
        }
        var a = files
        let n = a.count
        guard n > 1 else { return a }
        guard n < 64 else { return a.enumerated().sorted { cmp($0.element, $1.element) != 0 ? cmp($0.element, $1.element) < 0 : $0.offset < $1.offset }.map(\.element) }
        // CountAndMakeRun.
        var run = 2
        let descending = cmp(a[1], a[0]) < 0
        var prev = a[1]
        var i = 2
        while i < n {
            let order = cmp(a[i], prev)
            if descending ? order >= 0 : order < 0 { break }
            prev = a[i]; run += 1; i += 1
        }
        if descending { a[0..<run].reverse() }
        // BinaryInsertionSort over the rest.
        for start in run..<n {
            let pivot = a[start]
            var left = 0, right = start
            while left < right {
                let mid = left + (right - left) / 2
                if cmp(pivot, a[mid]) < 0 { right = mid } else { left = mid + 1 }
            }
            var p = start
            while p > left { a[p] = a[p - 1]; p -= 1 }
            a[left] = pivot
        }
        return a
    }

    public static func build(pages: [Page], title: String? = nil, author: String? = nil) -> BuildResult {
        var all = classSentences(pages)
        // A note with an author but no verbatim flag counts as verbatim, as on the web (toBuildPages).
        let verbatim = pages.filter { $0.verbatim ?? ($0.kind == "note" && $0.suggestedAuthor != nil) }
        let quotes = verbatim.isEmpty ? [] : LessonBuilder.quoteCandidates(pages: verbatim, author: author)
        guard !all.isEmpty else { return BuildResult(lessons: [], quotes: quotes) }
        let vecs = WebText.tfidf(all.map { $0.toks.map(\.stem) })
        for i in all.indices { all[i].vec = vecs[i] }
        let surfaces = LessonBuilder.surfaceMap(all)
        let pageById = Dictionary(pages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        var fileOrder: [String] = []
        for p in pages where !fileOrder.contains(p.sourceName ?? "") { fileOrder.append(p.sourceName ?? "") }
        fileOrder = orderFiles(fileOrder)
        func fileOf(_ s: Sent) -> String { pageById[s.pageId]?.sourceName ?? "" }
        let files = fileOrder.filter { f in all.contains { fileOf($0) == f } }

        var units: [Unit] = []
        if files.count >= 2 {
            for f in files {
                let sents = all.filter { fileOf($0) == f }
                let first = pages.first { ($0.sourceName ?? "") == f }
                // Photos and screenshots are named by what is written on them; files by their title.
                let photoLike = first?.kind == "photo" || first?.kind == "screenshot"
                let named: String
                if photoLike, let h = first?.heading, !h.isEmpty { named = h }
                else if let t = first.flatMap(fileTitle), !t.isEmpty { named = t }
                else { named = f }
                let base: String? = f.isEmpty ? nil : {
                    let t = lessonTitleFromFile(named)
                    return t.first.map { $0.isLowercase ? t.prefix(1).uppercased() + t.dropFirst() : t } ?? t
                }()
                if sents.count > 30 {
                    let parts = byHeadings(sents)
                    if parts.count > 1 {
                        units += parts.map { u in
                            let titled = (u.title ?? "").isEmpty ? nil : u.title
                            if let base, !base.isEmpty, let t = titled { return Unit(title: "\(base): \(t)", sents: u.sents) }
                            return Unit(title: u.title ?? base, sents: u.sents)
                        }
                        continue
                    }
                }
                units.append(Unit(title: base, sents: sents))
            }
        } else {
            let parts = byHeadings(all)
            units = parts.count > 1 && parts.contains { !($0.title ?? "").isEmpty } ? parts : kmeansUnits(all)
        }

        let topTerms = LessonBuilder.projectTerms(all, surfaces)
        // Definitions per unit (first occurrence of a term wins).
        var seenTerms = Set<String>()
        let unitDefs: [[(d: Definition, s: Sent)]] = units.map { u in
            var ds: [(d: Definition, s: Sent)] = []
            for s in u.sents {
                guard let d = DefinitionDetector.detect(s.text) ?? DefinitionDetector.proceduralDefinition(s.text),
                      seenTerms.insert(d.term.lowercased()).inserted else { continue }
                ds.append((d, s))
            }
            return Array(ds.prefix(20))
        }
        let allTerms = unitDefs.flatMap { $0.map(\.d.term) }
        let unitClozes = units.enumerated().map { i, u in
            let used = Set(unitDefs[i].map(\.s.order))
            return LessonBuilder.pickClozes(u.sents.filter { !used.contains($0.order) }, 24 - unitDefs[i].count)
        }
        // Code terms never stand in as wrong answers for a plain-word blank.
        let allClozes = unitClozes.flatMap { $0.map(\.cloze) } + allTerms.filter { !CodeNotes.isCode($0) }

        var usedTitles = Set<String>()
        var lessons: [BuiltLesson] = []
        for (i, u) in units.enumerated() {
            let c = OVec.centroid(u.sents.map(\.vec))
            let given = u.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title0 = given.isEmpty ? LessonBuilder.themeTitle(u.sents.map(\.text), c, surfaces, usedTitles) : given
            var t = title0
            var n = 2
            while usedTitles.contains(t) { t = "\(title0) \(n)"; n += 1 }
            usedTitles.insert(t)
            var best = u.sents[0], bv = -1.0
            for s in u.sents { let v = s.vec.cosine(c); if v > bv { bv = v; best = s } }
            let cards = unitDefs[i].map { definitionCard($0.d, pageId: $0.s.pageId, allTerms: allTerms) }
                + unitClozes[i].map { LessonBuilder.clozeDraft($0.s, $0.cloze, allClozes, topTerms) }
            lessons.append(BuiltLesson(title: t, summary: WebText.truncate(best.text, 120), cards: cards))
        }
        return BuildResult(lessons: lessons.filter { !$0.cards.isEmpty }, quotes: quotes)
    }
}
