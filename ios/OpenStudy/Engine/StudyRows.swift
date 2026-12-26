import Foundation

// MARK: - Lessons written from the learner's pages (spec 54)

// An assistant the learner connected, or this iPhone's own model, sends rows: themes, connections, things
// to look up, or an answer given in a chat. Every device applies a row to its library the same way, once,
// with ids that come from the row. The same rules as the web's engine/study.ts; both are pinned by
// shared/fixtures/study-cases.json.

public enum Writer {
    public static let assistant = "assistant"
    public static let device = "device"
}

public struct QuestionDraft: Codable, Equatable {
    public var form: String
    public var concept: String?
    public var question: String
    public var answer: String
    /// Three wrong answers; none for an open question.
    public var wrong: [String]?
    public var why: String?
    public var hint: String?
    public var points: [String]?
    public var pageId: String?

    public init(form: String, concept: String? = nil, question: String, answer: String, wrong: [String]? = nil, why: String? = nil, hint: String? = nil, points: [String]? = nil, pageId: String? = nil) {
        self.form = form; self.concept = concept; self.question = question; self.answer = answer; self.wrong = wrong
        self.why = why; self.hint = hint; self.points = points; self.pageId = pageId
    }
}

public struct MoreDraft: Codable, Equatable {
    public var title: String
    public var text: String
    public var url: String
    public var source: String
}

public struct ThemeDraft: Codable, Equatable {
    /// An existing written theme to add to, instead of making a new one.
    public var addTo: String?
    public var title: String
    public var idea: String
    public var teach: String
    public var quote: LessonQuote?
    public var pageIds: [String]?
    public var questions: [QuestionDraft]
    public var more: [MoreDraft]?

    public init(addTo: String? = nil, title: String, idea: String, teach: String, quote: LessonQuote? = nil, pageIds: [String]? = nil, questions: [QuestionDraft], more: [MoreDraft]? = nil) {
        self.addTo = addTo; self.title = title; self.idea = idea; self.teach = teach; self.quote = quote
        self.pageIds = pageIds; self.questions = questions; self.more = more
    }
}

public struct LessonsBody: Codable, Equatable {
    public var setId: String
    /// Every page the writer read, used or not.
    public var pageIds: [String]
    public var about: SetAbout?
    public var themes: [ThemeDraft]

    public init(setId: String, pageIds: [String], about: SetAbout? = nil, themes: [ThemeDraft]) {
        self.setId = setId; self.pageIds = pageIds; self.about = about; self.themes = themes
    }
}

public struct LinkDraft: Codable, Equatable {
    public var from: String
    public var to: String
    public var how: String
    public var kind: String?
    public var question: QuestionDraft?
}

public struct StudyRow: Decodable, Equatable {
    public enum Body: Equatable {
        case lessons(LessonsBody, by: String)
        case links([LinkDraft])
        case more(lessonId: String, items: [MoreDraft], questions: [QuestionDraft])
        case answer(cardId: String, grade: Grade)
        /// A kind a newer server sends, or a body this build cannot read: left alone.
        case unknown
    }
    public var id: String
    public var createdAt: String
    public var body: Body

    public init(id: String, createdAt: String, body: Body) { self.id = id; self.createdAt = createdAt; self.body = body }

    enum CodingKeys: String, CodingKey { case id, created_at, kind, body, by }
    struct Links: Decodable { var links: [LinkDraft] }
    struct More: Decodable { var lessonId: String; var items: [MoreDraft]?; var questions: [QuestionDraft]? }
    struct Given: Decodable { var cardId: String; var grade: String }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        createdAt = try c.decode(String.self, forKey: .created_at)
        body = .unknown
        switch try? c.decode(String.self, forKey: .kind) {
        case "lessons":
            if let b = try? c.decode(LessonsBody.self, forKey: .body) {
                body = .lessons(b, by: (try? c.decodeIfPresent(String.self, forKey: .by)) ?? Writer.assistant)
            }
        case "links":
            if let b = try? c.decode(Links.self, forKey: .body) { body = .links(b.links) }
        case "more":
            if let b = try? c.decode(More.self, forKey: .body) { body = .more(lessonId: b.lessonId, items: b.items ?? [], questions: b.questions ?? []) }
        case "answer":
            if let b = try? c.decode(Given.self, forKey: .body), let g = Grade(rawValue: b.grade) { body = .answer(cardId: b.cardId, grade: g) }
        default: break
        }
    }
}

/// How far this iPhone has read the account's rows: the newest saved time, the rows read at exactly that
/// time, and the rows still waiting for their set, theme or card (a set made on another device can sync here
/// after its lessons were read).
public struct StudyCursor: Codable, Equatable {
    public struct Waiting: Codable, Equatable { public var id: String; public var since: String }
    public var at: String
    public var ids: [String]
    public var waiting: [Waiting]?

    /// The waiting rows' ids, a few at a time, as they are asked for.
    public var batches: [[String]] {
        let ids = (waiting ?? []).map(\.id)
        return stride(from: 0, to: ids.count, by: StudyEngine.waitBatch).map { Array(ids[$0..<min($0 + StudyEngine.waitBatch, ids.count)]) }
    }
}

/// One step of a written theme's drill.
public enum StudyStep: Equatable {
    /// The idea, covered until the learner has tried to remember it.
    case teach(lessonId: String)
    /// The question with its choices.
    case choice(cardId: String)
    /// The question alone: help comes in steps (hint, choices, answer).
    case recall(cardId: String)
}

/// One connection as a screen shows it: the two themes and how they relate.
public struct ShownLink: Identifiable, Equatable {
    public var id: String
    public var how: String
    public var kind: String?
    public var from: Lesson
    public var to: Lesson
}

public enum StudyEngine {
    /// At most this many looked-up items stay on one theme.
    public static let moreMax = 8
    static let waitDays = 14.0
    /// Waiting rows are asked for by id this many at a time.
    public static let waitBatch = 50
    static let firstChoices = 5
    static let laterSteps = 8

    /// The ids a row's records start with: the same on every device.
    public static func rowBase(_ rowId: String) -> String {
        "st" + String(rowId.unicodeScalars.filter { ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) }.prefix(12).map(Character.init))
    }

    static func tidy(_ s: String?) -> String { TextKit.collapseWhitespace(s ?? "") }
    /// Paragraphs stay; spaces inside them are tidied.
    static func tidyLong(_ s: String?) -> String {
        (s ?? "").replacingOccurrences(of: #"\n{2,}"#, with: "\u{1}", options: .regularExpression)
            .split(separator: "\u{1}").map { tidy(String($0)) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    // MARK: Records from a row

    static func card(_ q: QuestionDraft, id: String, lesson: (id: String, projectId: String), by: String, now: Date, linkId: String? = nil) -> Card? {
        let question = tidy(q.question), answer = tidy(q.answer)
        guard !question.isEmpty, !answer.isEmpty else { return nil }
        var seen: Set<String> = [Shown.normalizeAnswer(answer)]
        var wrong: [String] = []
        for w in (q.wrong ?? []).map(tidy) where !w.isEmpty && wrong.count < 3 {
            if seen.insert(Shown.normalizeAnswer(w)).inserted { wrong.append(w) }
        }
        let points = (q.points ?? []).map(tidy).filter { !$0.isEmpty }
        var c = Card(id: id, lessonId: lesson.id, projectId: lesson.projectId, pageId: q.pageId, kind: "fact", statement: "\(question) \(answer)", srs: .fresh(now: now))
        c.question = question
        c.answer = answer
        // Fewer than three real wrong answers: asked openly instead of with a poor choice.
        if wrong.count == 3 { c.distractors = wrong }
        c.concept = tidy(q.concept).isEmpty ? question : tidy(q.concept)
        c.by = by
        c.form = wrong.count == 3 || linkId != nil ? q.form : "recall"
        if !tidy(q.why).isEmpty { c.why = tidy(q.why) }
        if !tidy(q.hint).isEmpty { c.hint = tidy(q.hint) }
        if !points.isEmpty { c.points = points }
        c.linkId = linkId
        return c
    }

    static func more(_ items: [MoreDraft]?, base: String, at: String) -> [MoreItem] {
        (items ?? []).enumerated().compactMap { i, m in
            let item = MoreItem(id: "\(base)-m\(i)", title: tidy(m.title), text: tidyLong(m.text), url: tidy(m.url), source: tidy(m.source), at: at)
            return !item.title.isEmpty && !item.text.isEmpty && item.url.lowercased().hasPrefix("https://") ? item : nil
        }
    }

    /// Those a theme does not have yet: the same one sent again is nothing new.
    static func notYet(_ have: [MoreItem]?, _ items: [MoreItem]) -> [MoreItem] {
        items.filter { m in !(have ?? []).contains { $0.url == m.url && $0.title == m.title && $0.text == m.text && $0.source == m.source } }
    }

    /// A theme's looked-up items with more of them, from a row, the learner or another device's copy: one per
    /// address, the eight added last, oldest first. It goes by when each was added, so every device ends up with
    /// the same ones.
    public static func addMore(_ have: [MoreItem]?, _ items: [MoreItem]) -> [MoreItem] {
        var urls = Set<String>()
        let newest = ((have ?? []) + items).sorted { (ISO.stamp($0.at), $0.id) > (ISO.stamp($1.at), $1.id) }.filter { urls.insert($0.url).inserted }
        return Array(newest.prefix(moreMax).reversed())
    }

    /// `have` with what `more` has besides, in order.
    static func union(_ have: [String]?, _ more: [String]?) -> [String]? {
        var seen = Set(have ?? [])
        let fresh = (more ?? []).filter { seen.insert($0).inserted }
        return fresh.isEmpty ? have : (have ?? []) + fresh
    }

    /// What assistants told either device about a set: the pages they read, and the newest line on what it is about.
    static func mergeNotes(_ p: inout Project, written: [String]?, about: SetAbout?, focusAsked: Bool?) {
        p.written = union(p.written, written)
        if let about, p.about == nil || ISO.stamp(about.at) > ISO.stamp(p.about?.at) { p.about = about }
        if focusAsked == true { p.focusAsked = true }
    }

    /// The words of a theme that a later row can write anew, with when it did.
    struct ThemeWords { var idea: String?; var summary: String?; var teach: String?; var at: String }

    /// Gives a theme what a row or another device's copy has for it besides: its pages, its looked-up items, and
    /// its words when those are newer.
    static func mergeTheme(_ l: inout Lesson, pageIds: [String]? = nil, more: [MoreItem]? = nil, words: ThemeWords? = nil) {
        l.pageIds = union(l.pageIds, pageIds)
        if let more, !more.isEmpty { l.more = addMore(l.more, more) }
        guard let words, ISO.stamp(words.at) > ISO.stamp(l.textAt) else { return }
        if let idea = words.idea { l.idea = idea }
        if let summary = words.summary { l.summary = summary }
        if let teach = words.teach { l.teach = teach }
        l.textAt = words.at
    }

    /// A project's themes in path order (ties keep their place).
    static func themes(_ lib: Library, _ projectId: String) -> [Lesson] {
        lib.lessons.enumerated().filter { $0.element.projectId == projectId && $0.element.kind == "theme" }
            .sorted { ($0.element.order, $0.offset) < ($1.element.order, $1.offset) }.map(\.element)
    }

    /// Themes first in the order given, Quotes right after the first one, numbered from 0 (as `setFocus` does).
    static func reorder(_ lib: inout Library, projectId: String, themes: [String]) {
        var ordered = themes
        ordered.insert(contentsOf: lib.lessons.filter { $0.projectId == projectId && $0.isQuotes }.map(\.id), at: min(1, ordered.count))
        let order = Dictionary(ordered.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { a, _ in a })
        for i in lib.lessons.indices { if let o = order[lib.lessons[i].id] { lib.lessons[i].order = o } }
    }

    /// What was built from these pages before gives way to what `by` wrote from them. The app's own rules give
    /// way unless the learner finished a drill on the theme; what this iPhone's model wrote always gives way to
    /// an assistant, and its cards that were answered move, with their schedule, to the theme that covers their
    /// page. A class's definitions and quotes stay, and a picture moves to the theme that covers its page, as do a
    /// question an assistant added to a theme that goes and what the learner looked up on it. True when something
    /// changed.
    @discardableResult
    static func giveWay(_ lib: inout Library, projectId: String, read: Set<String>, by: String) -> Bool {
        guard let project = lib.project(projectId) else { return false }
        let all = themes(lib, projectId)
        let written = all.filter { $0.by == by }
        let old = Set(all.filter { ($0.by == nil && $0.sessions == 0) || ($0.by == Writer.device && by == Writer.assistant) }.map(\.id))
        guard !written.isEmpty, !old.isEmpty else { return false }
        func home(_ page: String) -> String { (written.first { $0.pageIds?.contains(page) ?? false } ?? written[0]).id }
        /// The page of a question that gives way.
        func leaves(_ c: Card) -> String? {
            guard let page = c.pageId, read.contains(page), !c.isQuote, (c.term ?? "").isEmpty || project.kind == "book" else { return nil }
            return page
        }
        /// The page of the first question that gives way, for each theme, and the themes that keep something.
        var from: [String: String] = [:]
        var stays = Set<String>()
        for c in lib.cards where old.contains(c.lessonId) {
            if let page = leaves(c) { if from[c.lessonId] == nil { from[c.lessonId] = page } }
            // What an assistant asks on a theme the app or this iPhone built names no page: it goes where its theme goes.
            else if c.by != Writer.assistant || c.pageId != nil { stays.insert(c.lessonId) }
        }
        // Also those with nothing left to give: a merge brings a theme back like that when its questions had moved.
        var gone: [String: String] = [:]
        for l in all where old.contains(l.id) && !stays.contains(l.id) { gone[l.id] = home(from[l.id] ?? l.pageIds?.first ?? "") }
        guard !from.isEmpty || !gone.isEmpty else { return false }
        lib.cards = lib.cards.compactMap { c in
            guard old.contains(c.lessonId) else { return c }
            var c = c
            if let page = leaves(c) {
                guard c.isPicture || c.by == Writer.assistant || (c.by == Writer.device && c.srs.state != "new") else { return nil }
                c.lessonId = home(page)
            } else if let to = gone[c.lessonId] { c.lessonId = to }
            return c
        }
        var found: [String: [MoreItem]] = [:]
        for l in all { if let to = gone[l.id], let more = l.more, !more.isEmpty { found[to, default: []] += more } }
        lib.lessons.removeAll { gone[$0.id] != nil }
        for i in lib.lessons.indices { if let more = found[lib.lessons[i].id] { mergeTheme(&lib.lessons[i], more: more) } }
        reorder(&lib, projectId: projectId, themes: themes(lib, projectId).map(\.id))
        return true
    }

    /// Pages someone wrote from keep only those themes, also when a merge with another device brings the old ones
    /// back (spec 52): the pages an assistant has read keep its own, and the page of an idea this iPhone's model
    /// named keeps that.
    @discardableResult
    public static func settleWritten(_ lib: inout Library) -> Bool {
        var changed = false
        var named: [String: Set<String>] = [:]
        for l in lib.lessons where l.by == Writer.device && l.kind == "theme" { named[l.projectId, default: []].formUnion(l.pageIds ?? []) }
        for p in lib.projects {
            if let w = p.written, !w.isEmpty, giveWay(&lib, projectId: p.id, read: Set(w), by: Writer.assistant) { changed = true }
            if let pages = named[p.id], giveWay(&lib, projectId: p.id, read: pages, by: Writer.device) { changed = true }
        }
        return changed
    }

    /// The set a row of lessons is about and the themes it adds to are all here. Until then the whole row waits.
    static func canTake(_ lib: Library, _ body: LessonsBody) -> Bool {
        lib.projects.contains { $0.id == body.setId } && body.themes.allSatisfy { t in
            (t.addTo ?? "").isEmpty || lib.lessons.contains { $0.id == t.addTo && $0.projectId == body.setId && $0.isWritten }
        }
    }

    /// So are the pages it names. Without them the lessons are shown at once, and get their pages when those arrive.
    static func pagesHere(_ lib: Library, _ body: LessonsBody) -> Bool {
        let here = Set(lib.pages.filter { $0.projectId == body.setId }.map(\.id))
        return (body.pageIds + body.themes.flatMap { ($0.pageIds ?? []) + [$0.quote?.pageId].compactMap(\.self) + $0.questions.compactMap(\.pageId) }).allSatisfy(here.contains)
    }

    static func applyLessons(_ lib: Library, row: StudyRow, body: LessonsBody, by: String, now: Date) -> Library {
        guard let pi = lib.projects.firstIndex(where: { $0.id == body.setId }), lib.projects[pi].sample != true, !body.themes.isEmpty, canTake(lib, body) else { return lib }
        let projectId = body.setId
        let base = rowBase(row.id)
        // Its records are here already: read before, or brought in from another device. That can leave out what it
        // changed around them (the pages read, what the set is about, a theme it added to), and pages that were not
        // here yet, so only that is looked at.
        let known = lib.lessons.contains { $0.id.hasPrefix("\(base)-") } || lib.cards.contains { $0.id.hasPrefix("\(base)-") }
        let when = ISO.date(row.createdAt) ?? now
        let own = Set(lib.pages.filter { $0.projectId == projectId }.map(\.id))

        var out = lib
        var made: [Lesson] = []
        var cards: [Card] = []
        var grown = Set<String>()
        /// The page of a question that was made before the page was here.
        var pageFor: [String: String] = [:]

        for (i, t) in body.themes.enumerated() {
            let into = (t.addTo ?? "").isEmpty ? nil : out.lessons.firstIndex { $0.id == t.addTo }
            let pageIds = (union(nil, (t.pageIds ?? []) + t.questions.compactMap(\.pageId)) ?? []).filter(own.contains)
            if known { for (j, q) in t.questions.enumerated() { if let p = q.pageId, own.contains(p) { pageFor["\(base)-\(i)-\(j)"] = p } } }
            if known, into == nil {
                guard let mine = out.lessons.firstIndex(where: { $0.id == "\(base)-\(i)" }) else { continue }
                mergeTheme(&out.lessons[mine], pageIds: pageIds)
                if let p = t.quote?.pageId, own.contains(p), out.lessons[mine].quote != nil, out.lessons[mine].quote?.pageId == nil { out.lessons[mine].quote?.pageId = p }
                continue
            }
            let id = into.map { out.lessons[$0].id } ?? "\(base)-\(i)"
            let more = Self.more(t.more, base: "\(base)-\(i)", at: row.createdAt)
            let idea = tidy(t.idea), teach = tidyLong(t.teach)
            let drafts = known ? [] : t.questions.enumerated().compactMap { j, q -> Card? in
                var q = q
                if let p = q.pageId, !own.contains(p) { q.pageId = nil }
                return card(q, id: "\(base)-\(i)-\(j)", lesson: (id, projectId), by: by, now: when)
            }
            if let into {
                let had = Set((lib.cards + cards).filter { $0.lessonId == id }.map { Shown.normalizeAnswer($0.question ?? "") })
                cards += drafts.filter { !had.contains(Shown.normalizeAnswer($0.question!)) }
                // The same words sent again are not newer ones.
                let anew = (!idea.isEmpty && idea != out.lessons[into].idea) || (!teach.isEmpty && teach != out.lessons[into].teach)
                let words = anew ? ThemeWords(idea: idea.isEmpty ? nil : idea, summary: idea.isEmpty ? nil : idea, teach: teach.isEmpty ? nil : teach, at: row.createdAt) : nil
                mergeTheme(&out.lessons[into], pageIds: pageIds, more: notYet(out.lessons[into].more, more), words: words)
                grown.insert(id)
                continue
            }
            guard !tidy(t.title).isEmpty, !drafts.isEmpty else { continue }
            var l = Lesson(id: id, projectId: projectId, title: tidy(t.title), summary: idea, order: 0)
            // Older builds never send a written theme to their own question writer.
            l.conceptsWritten = true
            l.by = by
            l.idea = idea
            l.teach = teach
            if let q = t.quote, !tidy(q.text).isEmpty { l.quote = LessonQuote(text: tidy(q.text), pageId: q.pageId.flatMap { own.contains($0) ? $0 : nil }) }
            if !pageIds.isEmpty { l.pageIds = pageIds }
            if !more.isEmpty { l.more = addMore(nil, more) }
            made.append(l)
            cards += drafts
        }
        guard known || !made.isEmpty || !grown.isEmpty else { return lib }

        var about: SetAbout?
        if let a = body.about, !tidyLong(a.text).isEmpty {
            let sources = (a.sources ?? []).map { SetAbout.Source(title: tidy($0.title), url: tidy($0.url)) }
            about = SetAbout(text: tidyLong(a.text), sources: sources.isEmpty ? nil : sources, at: row.createdAt)
        }
        // The focus question is never asked any more (spec 54), by this build or an older one.
        mergeNotes(&out.projects[pi], written: by == Writer.assistant ? body.pageIds : nil, about: about, focusAsked: true)
        if !made.isEmpty {
            let before = themes(out, projectId)
            out.lessons += made
            // After what assistants wrote and ahead of the rest. This iPhone's model sends one theme at a time, the most
            // important first, so each of its own goes after the one before.
            func ahead(_ l: Lesson) -> Bool { l.by == Writer.assistant || (by == Writer.device && l.by == Writer.device) }
            reorder(&out, projectId: projectId, themes: before.filter(ahead).map(\.id) + made.map(\.id) + before.filter { !ahead($0) }.map(\.id))
        }
        if !pageFor.isEmpty { for i in out.cards.indices where out.cards[i].pageId == nil { if let p = pageFor[out.cards[i].id] { out.cards[i].pageId = p } } }
        out.cards += cards
        if made.isEmpty, cards.isEmpty, out == lib { return lib }
        giveWay(&out, projectId: projectId, read: Set(body.pageIds), by: by)
        if !known { out.log("lessons_written", ["source": .string(by), "lessons": .number(Double(made.count + grown.count)), "count": .number(Double(cards.count))], now: now) }
        return out
    }

    static func applyLinks(_ lib: Library, row: StudyRow, links drafts: [LinkDraft], now: Date) -> Library {
        let base = rowBase(row.id)
        let when = ISO.date(row.createdAt) ?? now
        var out = lib
        let at = Dictionary(lib.lessons.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        var count = 0
        for (i, d) in drafts.enumerated() {
            let how = tidy(d.how)
            // A connection ties two sets together: two themes of one set are already side by side.
            guard let a = at[d.from], let b = at[d.to], !how.isEmpty, out.lessons[a].projectId != out.lessons[b].projectId,
                  !(out.lessons[a].links ?? []).contains(where: { $0.lessonId == d.to }), !(out.lessons[b].links ?? []).contains(where: { $0.lessonId == d.from }) else { continue }
            let id = "\(base)-l\(i)"
            out.lessons[a].links = (out.lessons[a].links ?? []) + [IdeaLink(id: id, lessonId: d.to, how: how, kind: d.kind)]
            count += 1
            if var q = d.question {
                q.form = "connect"
                if let c = card(q, id: "\(id)-q", lesson: (d.from, out.lessons[a].projectId), by: Writer.assistant, now: when, linkId: id), !lib.cards.contains(where: { $0.id == c.id }) { out.cards.append(c) }
            }
        }
        guard count > 0 else { return lib }
        out.log("ideas_linked", ["count": .number(Double(count))], now: now)
        return out
    }

    static func applyMore(_ lib: Library, row: StudyRow, lessonId: String, items drafts: [MoreDraft], questions: [QuestionDraft], now: Date) -> Library {
        guard let li = lib.lessons.firstIndex(where: { $0.id == lessonId }) else { return lib }
        let base = rowBase(row.id)
        let when = ISO.date(row.createdAt) ?? now
        let lesson = lib.lessons[li]
        let here = Set(lib.cards.map(\.id))
        let cards = questions.enumerated().compactMap { card($0.element, id: "\(base)-\($0.offset)", lesson: (lesson.id, lesson.projectId), by: Writer.assistant, now: when) }.filter { !here.contains($0.id) }
        var next = lesson
        mergeTheme(&next, more: notYet(lesson.more, more(drafts, base: base, at: row.createdAt)))
        guard next != lesson || !cards.isEmpty else { return lib }
        var out = lib
        out.lessons[li] = next
        out.cards += cards
        let had = Set((lesson.more ?? []).map(\.id))
        out.log("more_added", ["source": .string(Writer.assistant), "count": .number(Double((next.more ?? []).filter { !had.contains($0.id) }.count))], now: now)
        return out
    }

    static func applyAnswer(_ lib: Library, row: StudyRow, cardId: String, grade: Grade) -> Library {
        // Already counted here or on another device, or answered since: nothing to add.
        guard let ci = lib.cards.firstIndex(where: { $0.id == cardId }), let at = ISO.date(row.createdAt),
              ISO.stamp(lib.cards[ci].answered) < ISO.stamp(row.createdAt) else { return lib }
        var out = lib
        out.cards[ci].answered = row.createdAt
        out.cards[ci].srs = SRSEngine.review(lib.cards[ci].srs, grade: grade, now: at)
        return out
    }

    /// Applies one row; the library is unchanged when the row has nothing to change here.
    public static func apply(_ row: StudyRow, to lib: Library, now: Date = Date()) -> Library {
        switch row.body {
        case .lessons(let body, let by): return applyLessons(lib, row: row, body: body, by: by, now: now)
        case .links(let links): return applyLinks(lib, row: row, links: links, now: now)
        case .more(let lessonId, let items, let questions): return applyMore(lib, row: row, lessonId: lessonId, items: items, questions: questions, now: now)
        case .answer(let cardId, let grade): return applyAnswer(lib, row: row, cardId: cardId, grade: grade)
        case .unknown: return lib
        }
    }

    /// Rows in the order they were saved.
    public static func apply(_ rows: [StudyRow], to lib: Library, now: Date = Date()) -> Library {
        rows.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }.reduce(lib) { apply($1, to: $0, now: now) }
    }

    /// Whether all a row is about is in this library yet: its set and pages, the themes it adds to or connects, or its card.
    static func hasTarget(_ lib: Library, _ row: StudyRow) -> Bool {
        switch row.body {
        case .lessons(let body, _): return canTake(lib, body) && pagesHere(lib, body)
        case .links(let links): return links.allSatisfy { l in [l.from, l.to].allSatisfy { id in lib.lessons.contains { $0.id == id } } }
        case .more(let lessonId, _, _): return lib.lessons.contains { $0.id == lessonId }
        case .answer(let cardId, _): return lib.cards.contains { $0.id == cardId }
        case .unknown: return true
        }
    }

    /// Applies the rows this iPhone just read and moves its cursor. `rows` holds the rows saved at
    /// `cursor.at` or later and the waiting ones, in any order; what was taken before changes nothing.
    public static func take(_ rows: [StudyRow], into lib: Library, cursor: StudyCursor?, now: Date = Date()) -> (lib: Library, cursor: StudyCursor?) {
        var next = apply(rows, to: lib, now: now)
        settleWritten(&next)
        guard !rows.isEmpty else { return (next, cursor) }
        var order = (cursor?.waiting ?? []).map(\.id)
        var since = Dictionary((cursor?.waiting ?? []).map { ($0.id, $0.since) }, uniquingKeysWith: { a, _ in a })
        let seen = Set(cursor?.ids ?? [])
        var at = cursor?.at
        var ids = cursor?.ids ?? []
        for r in rows {
            let fresh = at.map { r.createdAt > $0 || (r.createdAt == $0 && !seen.contains(r.id)) } ?? true
            if hasTarget(next, r) { since[r.id] = nil }
            else if fresh, since[r.id] == nil { since[r.id] = ISO.string(now); order.append(r.id) }
            if at == nil || r.createdAt > at! { at = r.createdAt; ids = [r.id] }
            else if r.createdAt == at, !ids.contains(r.id) { ids.append(r.id) }
        }
        let oldest = ISO.string(now.addingTimeInterval(-waitDays * 86_400))
        let waiting = order.compactMap { id in since[id].flatMap { $0 >= oldest ? StudyCursor.Waiting(id: id, since: $0) : nil } }
        return (next, at.map { StudyCursor(at: $0, ids: ids, waiting: waiting.isEmpty ? nil : waiting) })
    }

    // MARK: What screens ask

    /// The set's pages no assistant has read yet: what a writer still has to do.
    public static func waitingPages(_ lib: Library, projectId: String) -> [String] {
        guard let p = lib.project(projectId), p.sample != true else { return [] }
        let read = Set(p.written ?? [])
        return lib.pages.filter { $0.projectId == projectId && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && ($0.words ?? []).isEmpty && !read.contains($0.id) }.map(\.id)
    }

    /// Every connection whose two themes are still here, newest first; `lessonId` keeps one theme's, seen from its side.
    public static func links(_ lib: Library, lessonId: String? = nil) -> [ShownLink] {
        let byId = Dictionary(lib.lessons.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [ShownLink] = []
        for l in lib.lessons {
            for k in l.links ?? [] {
                guard let other = byId[k.lessonId] else { continue }
                if let lessonId, l.id != lessonId, other.id != lessonId { continue }
                let flip = lessonId == other.id
                out.append(ShownLink(id: k.id, how: k.how, kind: k.kind, from: flip ? other : l, to: flip ? l : other))
            }
        }
        return out.reversed()
    }

    /// How one written card is asked outside its first lesson: with choices only while it is being relearned.
    public static func step(for c: Card) -> StudyStep { c.hasChoices && c.srs.state == "learning" ? .choice(cardId: c.id) : .recall(cardId: c.id) }

    /// The first time, a theme teaches and then asks: the covered idea, up to five questions with choices, its
    /// connections, and last the open question, now without looking. After that nothing is shown first: the open
    /// question comes first and every question is asked without choices, what is due before the rest.
    public static func drill(_ lesson: Lesson, cards: [Card], now: Date = Date()) -> [StudyStep] {
        let own = cards.filter { $0.lessonId == lesson.id && $0.isWritten }
        guard !own.isEmpty else { return [] }
        let open = own.filter { !$0.hasChoices && $0.form != "connect" }
        let connect = own.filter { $0.form == "connect" }
        let choice = own.filter { $0.hasChoices && $0.form != "connect" }
        if lesson.sessions == 0 {
            var steps: [StudyStep] = [.teach(lessonId: lesson.id)]
            steps += choice.prefix(firstChoices).map { .choice(cardId: $0.id) }
            steps += connect.prefix(2).map { $0.hasChoices ? .choice(cardId: $0.id) : .recall(cardId: $0.id) }
            steps += open.prefix(2).map { .recall(cardId: $0.id) }
            return steps
        }
        func rank(_ c: Card) -> Int { c.srs.state == "new" ? 1 : c.srs.dueDate <= now ? 0 : 2 }
        func byNeed(_ xs: [Card]) -> [Card] {
            xs.enumerated().sorted { a, b in
                let ra = rank(a.element), rb = rank(b.element)
                if ra != rb { return ra < rb }
                if a.element.srs.due != b.element.srs.due { return a.element.srs.due < b.element.srs.due }
                return a.offset < b.offset
            }.map(\.element)
        }
        let first = Array(byNeed(open).prefix(1))
        let rest = byNeed(choice + connect + open.filter { c in !first.contains { $0.id == c.id } })
        return (first + rest).prefix(laterSteps).map(step(for:))
    }

    /// How an open answer counts: every point without help is known, half or more (or known with help) is
    /// hard, less comes back soon.
    public static func grade(got: Int, of: Int, helped: Bool) -> Grade {
        guard of > 0 else { return .again }
        if got >= of { return helped ? .hard : .good }
        return got * 2 >= of ? .hard : .again
    }

    /// The grade of an open answer the learner marked: by its points, else by their own word. Known with help is hard.
    public static func openGrade(ticked: [Bool], mark: Grade?, helped: Bool) -> Grade {
        if !ticked.isEmpty { return grade(got: ticked.filter { $0 }.count, of: ticked.count, helped: helped) }
        guard let mark, mark != .again else { return .again }
        return helped ? .hard : mark
    }

    /// Blank page: the themes of a set that a free answer brings back, in path order. A theme counts when the
    /// answer holds at least three of the words that are its own (from its title, its idea and its key points),
    /// or two when it has few, a word of its title counting twice; words shared by more than half of the set's
    /// themes say nothing about one. The learner corrects the marks, so this only has to be close.
    public static func recalledThemes(_ lib: Library, projectId: String, text: String) -> [String] {
        let said = Set(WebText.tokens(text).map(\.stem))
        let all = themes(lib, projectId).filter(\.isWritten)
        let words = all.map { l -> Set<String> in
            let points = lib.cards.filter { $0.lessonId == l.id && $0.isWritten }.flatMap { $0.points ?? [] }
            return Set(WebText.tokens(([l.title, l.idea ?? ""] + points).joined(separator: " ")).map(\.stem))
        }
        return all.enumerated().filter { i, l in
            let own = words[i].filter { w in !(all.count > 2 && words.filter { $0.contains(w) }.count * 2 > all.count) }
            let title = Set(WebText.tokens(l.title).map(\.stem))
            return own.intersection(said).reduce(0) { $0 + (title.contains($1) ? 2 : 1) } >= (own.count < 8 ? 2 : 3)
        }.map(\.element.id)
    }

    /// The points of an open question that a typed or dictated answer already covers: half or more of a point's
    /// own words and numbers, not counting the ones the question itself gives away, and never with another year than
    /// the point's.
    public static func coveredPoints(_ text: String, points: [String], question: String) -> [Bool] {
        func parts(_ s: String) -> Set<String> {
            let digits = s.replacingOccurrences(of: #"(\d),(?=\d{3})"#, with: "$1", options: .regularExpression).split { !("0"..."9").contains($0) }
            return Set(WebText.tokens(s).map(\.stem)).union(digits.map(String.init))
        }
        func isYear(_ w: String) -> Bool { w.count == 4 && w.allSatisfy(("0"..."9").contains) }
        let said = parts(text), given = parts(question)
        // A year the question names need not be said again, but no other one can stand in its place.
        let otherYear = said.contains(where: isYear)
        return points.map { p in
            let all = parts(p)
            let own = all.subtracting(given).isEmpty ? all : all.subtracting(given)
            guard !own.isEmpty, all.allSatisfy({ !isYear($0) || said.contains($0) || (given.contains($0) && !otherYear) }) else { return false }
            return own.intersection(said).count * 2 >= own.count
        }
    }
}
