import Foundation

// MARK: - XP from memory (spec 27, on the iPhone in spec 32)

/// 1 XP for each first answer typed right from memory: a typed answer, a term for its definition, or the
/// rest of a quote from its opening words (when they are not the whole quote), on a card not yet seen in
/// the session, its source page not opened, and the answer not printed in the question. "Correct, almost",
/// choices, true or false, matching, flash cards, self-checks, Apply, retries and re-asked questions earn
/// nothing, and there is no bonus for finishing or for no mistakes.
public enum MemoryXP {
    /// Typed from memory: the answer is produced, not picked from choices.
    public static let production: Set<ExerciseKind> = [.type, .termType, .qRecall]

    /// The XP a first answer earns. `seen` is the session's cards answered (or whose source page was
    /// opened) before this one.
    public static func point(_ ex: Exercise, result: CheckResult, seen: Set<String>) -> Int {
        guard !ex.isRetry, result == .correct, production.contains(ex.kind) else { return 0 }
        if ex.cardIds.contains(where: seen.contains) { return 0 }
        // A quote's attribution and opening words are its question, not its answer, unless the grader
        // would take what is shown for the whole quote.
        if ex.kind == .qRecall { return AnswerChecker.checkQuote(shown(ex), against: ex.answer) == .correct ? 0 : 1 }
        return answerShown(ex) ? 0 : 1
    }

    /// What a quote exercise shows before the quote is written: its attribution and its opening words
    /// (the hint, without the trailing ellipsis).
    static func shown(_ ex: Exercise) -> String {
        ([ex.attribution ?? ""] + TextKit.words(ex.hint ?? "").filter { $0 != "\u{2026}" }).joined(separator: " ")
    }

    /// The answer is on screen before it is typed, so typing it is not recall (spec 26): printed in the
    /// question as the grader reads it, or a quote's opening words are shown.
    public static func answerShown(_ ex: Exercise) -> Bool {
        switch ex.kind {
        case .qRecall: return true
        case .type, .termType: return printedIn(ex.body, ex.answer)
        default: return false
        }
    }

    /// The answer is printed in the question: a run of the question's words that the grader would mark
    /// correct (the iPhone's grader, spec 5.3, compares words lowercased, without punctuation or a leading
    /// "the", "a" or "an"), or the answer as a whole term, with or without that article ("queue" in
    /// "the queue's rule").
    static func printedIn(_ text: String, _ answer: String) -> Bool {
        let a = AnswerChecker.normalize(answer)
        guard !a.isEmpty else { return false }
        let q = AnswerChecker.quoteWords(text).joined(separator: " ")
        if " \(q) ".contains(" \(a) ") { return true }
        let whole = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        var words = TextKit.words(whole)
        while let f = words.first, ["the", "a", "an"].contains(f.lowercased()), words.count > 1 { words.removeFirst() }
        return [whole, words.joined(separator: " ")].contains { !$0.isEmpty && LessonBuilder.containsTerm(text, $0) }
    }
}
