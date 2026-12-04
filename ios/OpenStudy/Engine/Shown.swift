import Foundation

// MARK: - The answer on screen (spec 26, on the iPhone in spec 36)

/// Ported from the web's `answerShown` (`lib/drill-log.ts`), so typing an answer the question already
/// shows is "helped" on both: no XP from memory (spec 27) and no proof of recall (spec 26). Text is read
/// by UTF-16 units, as JavaScript reads it, so the two agree character for character.
public enum Shown {
    /// The answer, or part of it, is on screen before it is typed: printed in the question as the grader
    /// reads it (code token by token, spacing ignored; text normalized), or a quote's opening words are shown.
    public static func answerShown(_ ex: Exercise) -> Bool {
        switch ex.kind {
        case .qRecall: return true
        case .type, .termType: return printedIn(ex.body, ex.answer)
        default: return false
        }
    }

    // MARK: Helpers

    static func re(_ p: String, _ o: NSRegularExpression.Options = []) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: o) }
    static func test(_ r: NSRegularExpression, _ s: String) -> Bool {
        !s.isEmpty && r.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }
    /// The UTF-16 unit at `i` as a string ("" outside the text), as `text[i] ?? ""` reads it.
    static func at(_ t: NSString, _ i: Int) -> String { i >= 0 && i < t.length ? t.substring(with: NSRange(location: i, length: 1)) : "" }
    /// JavaScript's `split` by a pattern (empty pieces kept; callers drop them).
    static func split(_ s: String, _ r: NSRegularExpression) -> [String] {
        let ns = s as NSString
        var out: [String] = [], last = 0
        for m in r.matches(in: s, range: NSRange(location: 0, length: ns.length)) where m.range.length > 0 {
            out.append(ns.substring(with: NSRange(location: last, length: m.range.location - last)))
            last = m.range.location + m.range.length
        }
        out.append(ns.substring(from: last))
        return out
    }
    static func correct(_ piece: String, _ answer: String) -> Bool { AnswerChecker.check(piece, against: answer) == .correct }
    static func wordCount(_ s: String) -> Int { s.split(whereSeparator: { $0.isWhitespace }).count }

    static let tidyRe = re(#"^[("'“‘]+|[)"'”’,.;:!?]+$"#)
    static func tidy(_ s: String) -> String {
        tidyRe.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: "")
    }

    /// The web's `normalizeAnswer`: lowercase, punctuation to spaces, one leading "the", "a" or "an" dropped.
    static func normalizeAnswer(_ s: String) -> String {
        var t = s.lowercased().replacingOccurrences(of: "\u{2018}", with: "'").replacingOccurrences(of: "\u{2019}", with: "'")
        t = t.replacingOccurrences(of: #"[^\p{L}\p{N}\s]"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return t.replacingOccurrences(of: #"^(the|a|an)\s+"#, with: "", options: .regularExpression)
    }

    static func containsTerm(_ text: String, _ term: String) -> Bool { LessonBuilder.containsTerm(text, term) }

    // MARK: Words the grader would take

    static let tokenSplit = re(#"[\s—–/()\[\]{}"“”]+"#)
    static let tokenMatch = re(#"(?:(?<![\p{L}\p{N}])[-−](?=\p{N}))?[\p{L}\p{N}%$€£¥.,'’]+"#)

    /// A run of the question's words that the grader would mark correct as the answer: "25 percent" in the
    /// question for the answer "25%", or a number written with commas. Copying it is not recall.
    static func gradedFrom(_ text: String, _ answer: String) -> Bool {
        let ns = text as NSString
        let matched = tokenMatch.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
        let want = wordCount(answer) + 3
        for tokens in [split(text, tokenSplit), matched] {
            let words = tokens.filter { !$0.isEmpty }
            let longest = min(words.count, want)
            guard longest >= 1 else { continue }
            for n in 1...longest {
                for i in 0...(words.count - n) {
                    let span = tidy(words[i..<(i + n)].joined(separator: " "))
                    if !span.isEmpty && correct(span, answer) { return true }
                }
            }
        }
        return false
    }

    // MARK: Numbers

    static let multiplier: [String: Double] = ["k": 1e3, "thousand": 1e3, "m": 1e6, "mn": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9, "trillion": 1e12]

    /// `short` names the same unit as `long`: same first letter, its letters in order ("kg" and "kilograms").
    static func abbreviates(_ short: String, _ long: String) -> Bool {
        let s = Array(short.unicodeScalars), l = Array(long.unicodeScalars)
        guard let f = s.first, f == l.first else { return false }
        var i = 0
        for ch in l where i < s.count && ch == s[i] { i += 1 }
        return i == s.count
    }

    /// The word on a number fits the answer's unit: "3m", "3-meter", "5kg" or "25km" may show it; "3D" or "3rd" does not.
    static func unitFits(_ word: String, _ unit: String) -> Bool {
        let w = word.lowercased()
        let u = unit.lowercased().replacingOccurrences(of: #"[^\p{L}]"#, with: "", options: .regularExpression)
        if ["st", "nd", "rd", "th"].contains(w) { return false }
        if w.isEmpty { return true }
        // A unit that is only a sign ("%") is not named by a word: "25kg" does not show "25%".
        if u.isEmpty { return unit.trimmingCharacters(in: AnswerChecker.jsSpace).isEmpty }
        return abbreviates(w, u) || abbreviates(u, w)
    }

    struct Reading { var value: Double; var word: String; var spans: [String] }

    static let numberRe = re(#"[0-9]{1,3}(?:,[0-9]{3})+(?![0-9])(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?|\.[0-9]+"#)
    static let identChar = re(#"[\p{L}\p{N}_]"#)
    static let alnumChar = re(#"[\p{L}\p{N}]"#)
    static let dashChar = re(#"[-−]"#)
    static let spaceChar = re(#"\s"#)
    static let saidRe = re(#"(?:^|[^\p{L}])(?:minus|negative)\s+$"#, .caseInsensitive)
    static let suffixRe = re(#"^[^\s—–\-/()\[\]{}"“”,;]*"#)
    static let letterRun = re(#"^\p{L}+"#)
    static let hyphenWord = re(#"^-(\p{L}+)"#)
    static let restSplit = re(#"[\s—–\-/()\[\]{}"“”]+"#)

    /// Each number in a text as it may be read, with the words after it. Digits inside a word ("IPv4") are
    /// not a number, and ".25" is 0.25. A minus sign right before the digits ("-25", "change:-25") makes it
    /// negative; one that may be a hyphen or a subtraction ("delta-25", "− 25") gives both readings.
    static func numberReadings(_ text: String, want: Int) -> [Reading] {
        let t = text as NSString
        var out: [Reading] = []
        for m in numberRe.matches(in: text, range: NSRange(location: 0, length: t.length)) {
            let start = m.range.location
            let raw = t.substring(with: m.range)
            if test(identChar, at(t, start - 1)) { continue }
            guard let value = Double((raw.hasPrefix(".") ? "0" : "") + raw.replacingOccurrences(of: ",", with: "")), value.isFinite else { continue }
            let close = test(dashChar, at(t, start - 1)) ? start - 1 : -1
            let spaced = close < 0 && test(dashChar, at(t, start - 2)) && test(spaceChar, at(t, start - 1)) ? start - 2 : -1
            let sign = close >= 0 ? close : spaced
            let glued = sign >= 0 && close >= 0 && !test(alnumChar, at(t, sign - 1))
            let before = t.substring(with: NSRange(location: max(0, start - 12), length: start - max(0, start - 12)))
            let said = sign < 0 && test(saidRe, before)
            let values = sign < 0 && !said ? [value] : glued ? [-value] : [-value, value]
            let after = t.substring(from: start + m.range.length)
            let a = after as NSString
            let suffix = suffixRe.firstMatch(in: after, range: NSRange(location: 0, length: a.length)).map { a.substring(with: $0.range) } ?? ""
            var word = letterRun.firstMatch(in: suffix, range: NSRange(location: 0, length: (suffix as NSString).length)).map { (suffix as NSString).substring(with: $0.range) }
            if word == nil {
                word = suffix.isEmpty ? (hyphenWord.firstMatch(in: after, range: NSRange(location: 0, length: a.length)).map { a.substring(with: $0.range(at: 1)) } ?? "") : ""
            }
            let w = word ?? ""
            let rest = Array(split(a.substring(from: (suffix as NSString).length), restSplit).filter { !$0.isEmpty }.prefix(want))
            let scale = multiplier[w.lowercased()]
            for v in values {
                if let scale { out.append(Reading(value: v * scale, word: "", spans: [])) }
                let head = (v < 0 ? "-" : "") + (raw.hasPrefix(".") ? "0" : "") + raw
                var spans: [String] = []
                // A word joined by a hyphen is read with the number: "3-D" is not "3" alone.
                let first = !w.isEmpty && suffix.isEmpty ? 1 : 0
                if first <= rest.count {
                    for n in first...rest.count { spans.append(tidy(([head + suffix] + rest.prefix(n)).joined(separator: " "))) }
                }
                out.append(Reading(value: v, word: w, spans: spans))
            }
        }
        return out
    }

    // MARK: Pieces that can be copied

    static let signChar = re(#"[-−–+±]"#)
    static let stopChar = re(#"[:;,!?]"#)
    static let numChar = re(#"\p{N}"#)
    static let letterChar = re(#"\p{L}"#)
    static let pointComma = re(#"[.,]"#)
    static let badGroup = re(#"[0-9],(?![0-9]{3}(?![0-9]))[0-9]"#)

    /// Some piece of the question that a learner could copy and that the grader marks right: "±5%" for
    /// "-5%", or "head(df)" inside quotes. A piece never starts or ends inside a word (a name, in code). For
    /// a number, it also never starts at a colon or a comma, at the digits after a sign or a decimal point,
    /// or ends before a hyphen and a word ("IPv4", "3D", "3-D", ".25%" and "RGB(1,0,0)" give no number).
    static func copyable(_ text: String, _ answer: String, quantity: Bool) -> Bool {
        let t = text as NSString
        let n = t.length
        let word = quantity ? alnumChar : identChar
        func inside(_ k: Int) -> Bool { k > 0 && k < n && test(word, at(t, k - 1)) && test(word, at(t, k)) }
        let maxLen = (answer as NSString).length * 2 + 20
        for i in 0..<n {
            if test(spaceChar, at(t, i)) || inside(i) { continue }
            if quantity {
                if test(stopChar, at(t, i)) || (at(t, i) == "." && test(numChar, at(t, i + 1))) { continue }
                if test(numChar, at(t, i)) && ((test(signChar, at(t, i - 1)) && !test(alnumChar, at(t, i - 2))) || test(pointComma, at(t, i - 1))) { continue }
            }
            guard i + 1 <= min(n, i + maxLen) else { continue }
            for j in (i + 1)...min(n, i + maxLen) {
                if inside(j) { continue }
                let piece = t.substring(with: NSRange(location: i, length: j - i)).trimmingCharacters(in: AnswerChecker.jsSpace)
                if piece.isEmpty { continue }
                if quantity {
                    // A number joined to a word by a hyphen is read with it: "3-D" gives no "3".
                    if test(numChar, at(t, j - 1)) && at(t, j) == "-" && test(letterChar, at(t, j + 1)) { continue }
                    // Commas inside a number only group thousands: "1,0,0" in "RGB(1,0,0)" is not 100.
                    if test(badGroup, piece) { continue }
                }
                if correct(piece, answer) { return true }
            }
        }
        return false
    }

    /// The answer is printed in the question as the grader reads it.
    static func printedIn(_ text: String, _ answer: String) -> Bool {
        // A quantity is shown when a piece of the question the grader would accept can be copied ("±5%"), its
        // number is in the question with the same sign, or words the grader would accept for it are.
        if let q = AnswerChecker.quantity(answer) {
            if copyable(text, answer, quantity: true) { return true }
            let want = wordCount(answer) + 2
            return numberReadings(text, want: want).contains { r in
                let off = q.n == 0 ? abs(r.value) : abs(r.value - q.n) / abs(q.n)
                return (off <= 0.02 && unitFits(r.word, q.unit)) || r.spans.contains { correct($0, answer) }
            }
        }
        // Code is read as the grader reads it, case included: "true" in the question does not show "TRUE".
        if AnswerChecker.isCode(answer) {
            if gradedFrom(text, answer) || copyable(text, answer, quantity: false) { return true }
            let want = AnswerChecker.typedCodeTokens(answer), have = AnswerChecker.typedCodeTokens(text)
            guard !want.isEmpty, want.count <= have.count else { return false }
            for i in 0...(have.count - want.count) where want.indices.allSatisfy({ have[i + $0] == want[$0] }) { return true }
            return false
        }
        if containsTerm(text, answer) { return true }
        if gradedFrom(text, answer) { return true }
        let a = normalizeAnswer(answer)
        return !a.isEmpty && containsTerm(normalizeAnswer(text), a)
    }
}
