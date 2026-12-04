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

    /// The answer is on screen before it is typed, so typing it is not recall (spec 26): the web's check,
    /// shared with proof of recall (spec 36).
    public static func answerShown(_ ex: Exercise) -> Bool { Shown.answerShown(ex) }
}
