import Foundation

/// Pure library mutations shared by the Store and tests.
public extension Library {
    var inbox: [Page] { pages.filter { $0.projectId == nil } }

    func project(_ id: String) -> Project? { projects.first { $0.id == id } }
    func lessons(of projectId: String) -> [Lesson] { lessons.filter { $0.projectId == projectId }.sorted { $0.order < $1.order } }
    func cards(of lessonId: String) -> [Card] { cards.filter { $0.lessonId == lessonId } }
    func cards(ofProject projectId: String) -> [Card] { cards.filter { $0.projectId == projectId } }
    /// The sets pages can be filed or moved into: every set but Looked Up, which holds saved facts only (web `pageSets`).
    var pageSets: [Project] { projects.filter { $0.id != Billing.lookedUpId } }
    /// Whether the person brought in pages of their own, filed or still waiting on Sort.
    var hasOwnPages: Bool {
        let samples = Set(projects.filter { $0.sample == true }.map(\.id))
        return pages.contains { !samples.contains($0.projectId ?? "") }
    }
    func pages(of projectId: String) -> [Page] { pages.filter { $0.projectId == projectId }.sorted { $0.createdAt < $1.createdAt } }

    func dueCount(now: Date = Date()) -> Int { cards.filter { SessionBuilder.isDue($0, now: now) }.count }

    /// The topics with something left to ask: a written theme (spec 54) whose every question was turned down is
    /// there to read, not to drill. Topics the app built stay as they are.
    func openTopics(_ topics: [Lesson]) -> [Lesson] {
        guard topics.contains(where: { $0.by != nil }) else { return topics }
        let live = Set(cards.filter { $0.bad != true }.map(\.lessonId))
        return topics.filter { $0.by == nil || live.contains($0.id) }
    }

    /// The lesson the path highlights: the one the plan picks next for this project, else the old rule.
    func currentLesson(of projectId: String, now: Date = Date()) -> Lesson? {
        if let l = PlanEngine.nextLesson(self, projectId: projectId, now: now) { return l }
        return fallbackCurrentLesson(of: projectId)
    }

    /// The web's rule (spec 28, 39): the first topic not begun, else the first lesson not begun (quotes),
    /// else the lowest level, earliest first. Every topic is open.
    func fallbackCurrentLesson(of projectId: String) -> Lesson? {
        let ls = openTopics(lessons(of: projectId))
        return ls.first(where: { $0.level == 0 && $0.kind == "theme" }) ?? ls.first(where: { $0.level == 0 })
            ?? ls.min(by: { ($0.level, $0.order) < ($1.level, $1.order) })
    }

    /// Continue = the first not-done learning item in today's plan; the old rule only when today has none.
    func continueTarget(now: Date = Date()) -> (Project, Lesson)? {
        if let l = PlanEngine.nextLesson(self, todayOnly: true, now: now), let p = project(l.projectId) { return (p, l) }
        return fallbackContinueTarget()
    }

    /// Most recent project that has lessons (by last session activity, then creation).
    func fallbackContinueTarget() -> (Project, Lesson)? {
        var lastUse: [String: String] = [:]
        for e in events where e.name == "session_start" { if let p = e.props?["projectId"]?.stringValue { lastUse[p] = e.t } }
        let sorted = projects.filter { $0.id != Billing.lookedUpId && !lessons(of: $0.id).isEmpty }.sorted {
            (lastUse[$0.id] ?? $0.createdAt) > (lastUse[$1.id] ?? $1.createdAt)
        }
        for p in sorted { if let l = fallbackCurrentLesson(of: p.id) { return (p, l) } }
        return nil
    }

    mutating func log(_ name: String, _ props: [String: JSONValue]? = nil, now: Date = Date()) {
        events.append(LibraryEvent(t: ISO.string(now), name: name, props: props))
        if events.count > 5000 { events.removeFirst(events.count - 5000) }
    }

    /// Creates a project with lessons and cards from a build result. Quotes lesson goes after the first theme.
    @discardableResult
    mutating func createProject(title: String, author: String?, pageIds: [String], build: BuildResult, focus: String, quotes: [BuiltQuote]?, type: String = "book", goalDate: String? = nil, category: String? = nil, now: Date = Date()) -> Project {
        let ids = Set(pageIds)
        let given = category?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cat = (given?.isEmpty == false ? given : nil) ?? Categories.categorize(title: title, type: type, pages: pages.filter { ids.contains($0.id) })
        let project = Project(title: title, author: author?.isEmpty == true ? nil : author, color: nextColor(), createdAt: ISO.string(now), focus: focus, quotesAsked: true, type: type, goalDate: goalDate, category: cat)
        projects.append(project)
        for i in pages.indices where ids.contains(pages[i].id) { pages[i].projectId = project.id }
        addLessons(to: project, build: build, quotes: quotes, now: now)
        return project
    }

    mutating func addLessons(to project: Project, build: BuildResult, quotes: [BuiltQuote]?, now: Date = Date()) {
        var order = (lessons(of: project.id).map(\.order).max() ?? -1) + 1
        var hasQuotes = lessons(of: project.id).contains { $0.isQuotes }
        // Never into a theme someone wrote (spec 54): its drill asks what they wrote, and nothing else.
        let written = Set(lessons(of: project.id).filter(\.isWritten).map { $0.title.lowercased() })
        let existing = Dictionary(lessons(of: project.id).filter { !$0.isWritten }.map { ($0.title.lowercased(), $0) }, uniquingKeysWith: { a, _ in a })
        let knownStatements = Set(cards(ofProject: project.id).filter { !$0.isPicture }.map { TextKit.normalizeKey($0.statement) })
        var knownPictures = Set(cards(ofProject: project.id).filter(\.isPicture).compactMap(\.pageId))
        for (i, bl) in build.lessons.enumerated() {
            let lesson: Lesson
            var title = bl.title, n = 2
            while written.contains(title.lowercased()) { title = "\(bl.title) \(n)"; n += 1 }
            if let ex = existing[title.lowercased()], !ex.isQuotes { lesson = ex }
            else {
                lesson = Lesson(projectId: project.id, title: title, summary: bl.summary, order: order)
                lessons.append(lesson); order += 1
            }
            for bc in bl.cards where !knownStatements.contains(TextKit.normalizeKey(bc.statement)) {
                cards.append(Card(lessonId: lesson.id, projectId: project.id, pageId: bc.pageId, kind: "fact", statement: bc.statement,
                                  cloze: bc.cloze, question: bc.question, answer: bc.answer, distractors: bc.distractors,
                                  falseStatement: bc.falseStatement, term: bc.term, definition: bc.definition, concept: bc.concept, srs: .fresh(now: now)))
            }
            for pic in bl.pictures where knownPictures.insert(pic.pageId).inserted {
                cards.append(Card(lessonId: lesson.id, projectId: project.id, pageId: pic.pageId, kind: "picture", statement: pic.statement,
                                  question: pic.question, srs: .fresh(now: now)))
            }
            if i == 0, let qs = quotes, !qs.isEmpty, !hasQuotes {
                let ql = Lesson(projectId: project.id, title: "Quotes", summary: "The lines worth knowing word for word.", kind: "quotes", order: order)
                lessons.append(ql); order += 1; hasQuotes = true
                for q in qs { addQuote(q, to: project, now: now) }
            }
        }
        if build.lessons.isEmpty, let qs = quotes, !qs.isEmpty { for q in qs { addQuote(q, to: project, now: now) } }
    }

    /// Adds a quote card to the project's Quotes lesson, creating it (after the first theme) if needed.
    mutating func addQuote(_ q: BuiltQuote, to project: Project, now: Date = Date()) {
        let ql: Lesson
        if let existing = lessons(of: project.id).first(where: { $0.isQuotes }) { ql = existing }
        else {
            let firstOrder = lessons(of: project.id).first?.order ?? -1
            for i in lessons.indices where lessons[i].projectId == project.id && lessons[i].order > firstOrder { lessons[i].order += 1 }
            ql = Lesson(projectId: project.id, title: "Quotes", summary: "The lines worth knowing word for word.", kind: "quotes", order: firstOrder + 1)
            lessons.append(ql)
            if let pi = projects.firstIndex(where: { $0.id == project.id }) { projects[pi].focus = "ideas+quotes" }
        }
        let key = TextKit.normalizeKey(q.text)
        guard !cards(of: ql.id).contains(where: { TextKit.normalizeKey($0.statement) == key }) else { return }
        cards.append(Card(lessonId: ql.id, projectId: project.id, pageId: q.pageId, kind: "quote", statement: q.text,
                          attribution: q.attribution ?? project.author, srs: .fresh(now: now)))
    }

    mutating func movePages(_ ids: [String], to projectId: String?) {
        let set = Set(ids)
        for i in pages.indices where set.contains(pages[i].id) { pages[i].projectId = projectId }
        if projectId == nil { cards.removeAll { $0.pageId.map(set.contains) ?? false } }
    }

    mutating func deletePages(_ ids: [String]) {
        let set = Set(ids)
        pages.removeAll { set.contains($0.id) }
        cards.removeAll { $0.pageId.map(set.contains) ?? false }
    }

    mutating func deleteProject(_ id: String) {
        projects.removeAll { $0.id == id }
        let lessonIds = Set(lessons.filter { $0.projectId == id }.map(\.id))
        lessons.removeAll { $0.projectId == id }
        // A connection goes with either of its two sets (spec 54), and so does its question on the other one.
        var cut = Set<String>()
        for i in lessons.indices {
            let gone = (lessons[i].links ?? []).filter { lessonIds.contains($0.lessonId) }
            guard !gone.isEmpty else { continue }
            cut.formUnion(gone.map(\.id))
            lessons[i].links?.removeAll { lessonIds.contains($0.lessonId) }
        }
        cards.removeAll { $0.projectId == id || lessonIds.contains($0.lessonId) || ($0.linkId.map(cut.contains) ?? false) }
        pages.removeAll { $0.projectId == id }
    }

    /// Loads the bundled sample projects (skips ones already present). The sample books changed in December
    /// 2026, and the file kept its ids. In a library the new ones get ids of their own, as on the web, so
    /// whoever has the earlier books keeps them with their progress, on every device.
    mutating func addSample(_ file: Library, now: Date = Date()) {
        var sample = file
        func new(_ id: String) -> String { id + "-2" }
        for i in sample.projects.indices where sample.projects[i].id != "smpbio101" { sample.projects[i].id = new(sample.projects[i].id) }
        for i in sample.pages.indices where sample.pages[i].projectId != "smpbio101" {
            sample.pages[i].id = new(sample.pages[i].id); sample.pages[i].projectId = sample.pages[i].projectId.map(new)
        }
        for i in sample.lessons.indices where sample.lessons[i].projectId != "smpbio101" {
            sample.lessons[i].id = new(sample.lessons[i].id); sample.lessons[i].projectId = new(sample.lessons[i].projectId)
        }
        for i in sample.cards.indices where sample.cards[i].projectId != "smpbio101" {
            sample.cards[i].id = new(sample.cards[i].id); sample.cards[i].projectId = new(sample.cards[i].projectId)
            sample.cards[i].lessonId = new(sample.cards[i].lessonId); sample.cards[i].pageId = sample.cards[i].pageId.map(new)
        }
        let have = Set(projects.map(\.id))
        let fresh = sample.projects.filter { !have.contains($0.id) }
        let ids = Set(fresh.map(\.id))
        projects += fresh
        pages += sample.pages.filter { $0.projectId.map(ids.contains) ?? false }
        lessons += sample.lessons.filter { ids.contains($0.projectId) }
        cards += sample.cards.filter { ids.contains($0.projectId) }.map { var c = $0; c.srs = .fresh(now: now); return c }
        // The class sample gets an exam 10 days after first load (spec 8.7).
        for i in projects.indices where projects[i].id == "smpbio101" && ids.contains("smpbio101") {
            projects[i].goalDate = DayKey.of(Calendar.current.date(byAdding: .day, value: 10, to: now)!)
        }
    }

    /// "What do you want to focus on?" (spec 13.5). Focused theme lessons move to the front of the path
    /// (each group keeps its relative order), the Quotes lesson stays right after the first theme lesson,
    /// and orders are renumbered from 0. An empty list means everything.
    mutating func setFocus(projectId: String, lessonIds: [String], now: Date = Date()) {
        guard let pi = projects.firstIndex(where: { $0.id == projectId }) else { return }
        let ls = lessons(of: projectId)
        let themes = ls.filter { !$0.isQuotes }
        // Kept in path order; ids that are not theme lessons of this project are ignored.
        let wanted = Set(lessonIds)
        let picked = themes.map(\.id).filter(wanted.contains)
        var ordered = themes.filter { picked.contains($0.id) } + themes.filter { !picked.contains($0.id) }
        if let q = ls.first(where: { $0.isQuotes }) { ordered.insert(q, at: min(1, ordered.count)) }
        let order = Dictionary(uniqueKeysWithValues: ordered.enumerated().map { ($0.element.id, $0.offset) })
        for i in lessons.indices { if let o = order[lessons[i].id] { lessons[i].order = o } }
        projects[pi].focusLessons = picked
        projects[pi].focusAsked = true
        log("focus_set", ["offered": .number(Double(themes.count)), "chosen": .number(Double(picked.count)), "projectId": .string(projectId)], now: now)
    }

    /// Applies a finished session: SRS already applied per answer; this bumps level and sessions.
    mutating func finishLesson(_ lessonId: String) {
        guard let i = lessons.firstIndex(where: { $0.id == lessonId }) else { return }
        lessons[i].sessions += 1
        lessons[i].level = min(5, lessons[i].level + 1)
    }

    mutating func applyGrades(_ grades: [String: Grade], now: Date = Date()) {
        guard !grades.isEmpty else { return }
        for i in cards.indices {
            guard let g = grades[cards[i].id] else { continue }
            cards[i].srs = SRSEngine.review(cards[i].srs, grade: g, now: now)
            // What an assistant's quiz can also ask (spec 54.4) keeps when it was last answered, so an older
            // answer given in a chat and read later never counts on top of this one.
            if cards[i].by != nil || RememberInbox.isFact(cards[i]) { cards[i].answered = ISO.string(now) }
        }
    }

    struct WeekStats: Equatable { public var daysActive: Int; public var activeDays: [Bool]; public var sessions: Int; public var accuracy: Double?; public var due: Int }

    func weekStats(now: Date = Date(), calendar: Calendar = .current) -> WeekStats {
        let keys = (0..<7).reversed().map { DayKey.of(calendar.date(byAdding: .day, value: -$0, to: now)!, calendar: calendar) }
        // A day active is a streak day (spec 27): a drill finished that day, whatever XP it earned.
        let active = keys.map { stats.dayXP[$0] != nil }
        let since = calendar.date(byAdding: .day, value: -7, to: now)!
        let done = events.filter { $0.name == "session_done" && (ISO.date($0.t) ?? .distantPast) >= since }
        let accs = done.compactMap { $0.props?["accuracy"]?.doubleValue }
        return WeekStats(daysActive: active.filter { $0 }.count, activeDays: active, sessions: done.count,
                         accuracy: accs.isEmpty ? nil : accs.reduce(0, +) / Double(accs.count), due: dueCount(now: now))
    }
}

/// Chooses the builder for a project's material: class builder for classes and file-based material, section 4 otherwise.
public enum LessonFactory {
    public static func build(pages input: [Page], title: String?, author: String?, type: String) -> BuildResult {
        let ordered = PageNumbers.ordered(input)
        // Word-list pages become word lessons first; the rest build as before (spec 10.2).
        let wordLessons = WordList.lessons(ordered.filter { !($0.words ?? []).isEmpty })
        let pages = ordered.filter { ($0.words ?? []).isEmpty }
        guard !wordLessons.isEmpty || !pages.isEmpty else { return BuildResult(lessons: [], quotes: []) }
        if pages.isEmpty { return BuildResult(lessons: wordLessons, quotes: []) }
        // Word-list pages never become picture cards; photos and diagrams do (spec 11.2).
        let rest = PictureCards.attach(Concepts.apply(buildMaterial(pages: pages, title: title, author: author, type: type)), pages: pages)
        return BuildResult(lessons: wordLessons + rest.lessons, quotes: rest.quotes)
    }

    static func buildMaterial(pages: [Page], title: String?, author: String?, type: String) -> BuildResult {
        // As on the web (buildProject): files, photos and slides build as class material unless the set is a book.
        let hasFiles = pages.contains { $0.kind != "screenshot" && $0.kind != "note" }
        if type == "class" || (type != "book" && hasFiles) {
            return ClassBuilder.build(pages: pages, title: title, author: author)
        }
        return LessonBuilder.build(pages: pages, title: title, author: author)
    }
}
