import Foundation

// MARK: - Written questions in a session (spec 54.6)

/// How far a learner went for help on an open question before answering it.
public enum StudyHelp: Int, Comparable {
    case none, hint, choices
    public static func < (a: StudyHelp, b: StudyHelp) -> Bool { a.rawValue < b.rawValue }
    /// The name `help_used` logs.
    public var name: String { self == .hint ? "hint" : self == .choices ? "choices" : "none" }
}

public extension SessionBuilder {
    /// The form of an exercise made from a written question.
    static let writtenForm = "written"

    /// The cards the app's own question makers may use: a written question (spec 54) is asked only as written,
    /// never cut into a fill-in, a true or false or another card's wrong answers.
    static func ruleCards(_ cards: [Card]) -> [Card] { cards.filter { ($0.by ?? "").isEmpty && !RememberInbox.isFact($0) } }

    /// A fact you or an assistant saved (specs 19, 43): its question alone, then its answer to compare with.
    static func fact(_ c: Card) -> Exercise? {
        guard RememberInbox.isFact(c), let question = c.question, let answer = c.answer, !question.isEmpty, !answer.isEmpty else { return nil }
        var e = Exercise(kind: .ask, cardIds: [c.id])
        e.form = writtenForm
        e.body = question.hasSuffix("?") || question.contains("? ") ? question : question + "?"
        e.answer = answer
        return e
    }

    /// A written card as a question: with its choices, or alone with help in steps. Nil for a card that is not
    /// written, or that the learner turned down.
    static func written<R: RandomNumberGenerator>(_ c: Card, step: StudyStep? = nil, rng: inout R) -> Exercise? {
        guard c.isWritten, let question = c.question, let answer = c.answer else { return nil }
        var withChoices = false
        if case .choice = step ?? StudyEngine.step(for: c) { withChoices = c.hasChoices }
        var e = Exercise(kind: withChoices ? .mc : .ask, cardIds: [c.id])
        e.form = writtenForm
        e.body = question
        e.answer = answer
        e.why = c.why
        e.hint = c.hint
        e.points = c.points ?? []
        if c.hasChoices { e.options = ([answer] + (c.distractors ?? []).prefix(3)).shuffled(using: &rng) }
        return e
    }

    /// Up to `max` saved facts: what is due first, then what comes back soonest.
    static func facts(_ cards: [Card], max: Int = 10, now: Date = Date()) -> [Exercise] {
        let own = cards.filter { RememberInbox.isFact($0) && $0.bad != true }
        return own.sorted { ($0.srs.dueDate, $0.id) < ($1.srs.dueDate, $1.id) }.prefix(max).compactMap(fact)
    }

    /// The drill of a written theme.
    static func study<R: RandomNumberGenerator>(_ lesson: Lesson, cards: [Card], now: Date = Date(), rng: inout R) -> [Exercise] {
        let byId = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [Exercise] = []
        for step in StudyEngine.drill(lesson, cards: cards, now: now) {
            switch step {
            case .teach(let id):
                var e = Exercise(kind: .teach, cardIds: [])
                e.lessonId = id
                out.append(e)
            case .choice(let id), .recall(let id):
                if let c = byId[id], let e = written(c, step: step, rng: &rng) { out.append(e) }
            }
        }
        // The picture cards that moved here with their page (spec 54.2): before the last open question the first
        // time, last after that.
        let pictures = orderCards(cards.filter { $0.lessonId == lesson.id && $0.isPicture }, now: now).prefix(PictureCards.maxPerSession).map(picture)
        var at = out.count
        if out.first?.kind == .teach { while at > 1, out[at - 1].kind == .ask { at -= 1 } }
        out.insert(contentsOf: pictures, at: at)
        return out
    }

    /// The open questions of these themes, for "Bring back the rest" after a blank page: each theme's open
    /// question, or its first one, asked alone.
    static func openQuestions<R: RandomNumberGenerator>(_ lessonIds: [String], cards: [Card], rng: inout R) -> [Exercise] {
        lessonIds.compactMap { id in
            let own = cards.filter { $0.lessonId == id && $0.isWritten }
            guard let c = own.first(where: { !$0.hasChoices && $0.form != "connect" }) ?? own.first else { return nil }
            return written(c, step: .recall(cardId: c.id), rng: &rng)
        }
    }
}
