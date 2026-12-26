import Foundation

// MARK: - Remember from your assistant, on the iPhone (specs 19, 43, 51 and 54.8)
//
// The same rules as the web's engine/remember.ts, engine/remove.ts and engine/lookup.ts, so an iPhone gets
// the facts its account's assistants saved (the remember MCP) in Looked Up, and loses the ones forgotten.
// Each fact is taken once per device (the cursor keeps the rows read); its card id comes from its row, so
// another device never adds it twice.

public enum RememberInbox {
    public static let lookedUpLessonId = "lookedup-facts"
    public static let lookedUpTitle = "Looked Up"
    /// The id prefix of a fact an assistant saved: `rmb-` and its inbox row id.
    public static let assistantPrefix = "rmb-"
    /// The newest removals read each time; applying them again changes nothing.
    public static let forgottenRead = 1000
    public static let rowsRead = 500

    public struct Row: Codable, Equatable {
        public var id: String
        public var question: String
        public var answer: String
        public var source: String?
        public var created_at: String
        public init(id: String, question: String, answer: String, source: String? = nil, created_at: String) {
            self.id = id; self.question = question; self.answer = answer; self.source = source; self.created_at = created_at
        }
    }

    /// The newest saved time read, and the rows read at exactly that time.
    public struct Cursor: Codable, Equatable {
        public var at: String
        public var ids: [String]
    }

    public static func cardId(_ rowId: String) -> String { assistantPrefix + rowId }
    /// The inbox row a Looked Up card came from; nil when the learner saved it.
    public static func rowId(ofCard id: String) -> String? { id.hasPrefix(assistantPrefix) ? String(id.dropFirst(assistantPrefix.count)) : nil }
    /// A fact saved to Looked Up: asked as it was saved, never cut into other questions.
    public static func isFact(_ c: Card) -> Bool { c.lessonId == lookedUpLessonId }
    /// Every fact, newest first (cards are kept in the order they were saved).
    public static func facts(_ lib: Library) -> [Card] { lib.cards.filter(isFact).reversed() }

    /// Saved times are Postgres timestamps in one format, which sort by code unit.
    static func before(_ a: String, _ b: String) -> Bool { Array(a.utf16).lexicographicallyPrecedes(Array(b.utf16)) }

    public static func unread(_ rows: [Row], cursor: Cursor?) -> [Row] {
        guard let cursor else { return rows }
        let seen = Set(cursor.ids)
        return rows.filter { before(cursor.at, $0.created_at) || ($0.created_at == cursor.at && !seen.contains($0.id)) }
    }

    public static func advance(_ rows: [Row], cursor: Cursor?) -> Cursor? {
        var at = cursor?.at
        var ids = cursor?.ids ?? []
        for r in rows {
            if at == nil || before(at!, r.created_at) { at = r.created_at; ids = [r.id] }
            else if r.created_at == at, !ids.contains(r.id) { ids.append(r.id) }
        }
        return at.map { Cursor(at: $0, ids: ids) }
    }

    public static func parseCursor(_ data: Data?) -> Cursor? {
        data.flatMap { try? JSONDecoder().decode(Cursor.self, from: $0) }
    }

    /// A Postgres time ("2026-12-01 10:00:00.123456+00:00" or with a "T"), to the millisecond.
    static func savedTime(_ s: String) -> Date? {
        let t = s.replacingOccurrences(of: " ", with: "T").replacingOccurrences(of: #"(\.\d{3})\d+"#, with: "$1", options: .regularExpression)
        return ISO.date(t)
    }

    static func tidy(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    }

    /// One fact into Looked Up, as the web's `rememberFact` makes it: saving counts as the first look, so the
    /// first quiz is the next day. Makes Looked Up and its lesson when they are missing.
    public static func remember(_ lib: inout Library, question: String, answer: String, source: String?, id: String, now: Date, calendar: Calendar = .current) {
        let q = tidy(question), a = tidy(answer)
        guard !q.isEmpty, !a.isEmpty, !lib.cards.contains(where: { $0.id == id }) else { return }
        if !lib.projects.contains(where: { $0.id == Billing.lookedUpId }) {
            lib.projects.append(Project(id: Billing.lookedUpId, title: lookedUpTitle, color: lib.nextColor(), createdAt: ISO.string(now),
                                        focus: "ideas", quotesAsked: true, type: "other", category: lookedUpTitle))
        }
        if !lib.lessons.contains(where: { $0.id == lookedUpLessonId }) {
            lib.lessons.append(Lesson(id: lookedUpLessonId, projectId: Billing.lookedUpId, title: lookedUpTitle, summary: "Facts you looked up", order: 0))
        }
        let start = calendar.startOfDay(for: now)
        let due = calendar.date(byAdding: .day, value: 1, to: start) ?? now.addingTimeInterval(86_400)
        let qMark = q.replacingOccurrences(of: #"\?+$"#, with: "", options: .regularExpression) + "?"
        let src = source.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
        lib.cards.append(Card(id: id, lessonId: lookedUpLessonId, projectId: Billing.lookedUpId, kind: "fact", statement: "\(qMark) \(a)",
                              question: q, answer: a, attribution: src,
                              srs: Srs(state: "review", ease: 2.5, interval: 1, due: ISO.string(due), reps: 1, lapses: 0)))
    }

    /// One inbox read applied: new facts added oldest first, except removed ones, which are never added
    /// even for a moment; then every removed fact taken out wherever it was added. No event is logged.
    public static func take(_ lib: inout Library, rows: [Row], forgotten: [String], now: Date = Date()) {
        let removed = Set(forgotten)
        for row in rows.filter({ !removed.contains($0.id) }).sorted(by: { before($0.created_at, $1.created_at) }) {
            remember(&lib, question: row.question, answer: row.answer, source: row.source, id: cardId(row.id),
                     now: savedTime(row.created_at) ?? now)
        }
        guard !forgotten.isEmpty else { return }
        let gone = Set(forgotten.map(cardId))
        if lib.cards.contains(where: { gone.contains($0.id) }) { lib.cards.removeAll { gone.contains($0.id) } }
    }
}
