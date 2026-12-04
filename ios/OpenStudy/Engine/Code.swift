import Foundation

// Code and syntax in class notes (spec 16), a port of web/src/engine/code.ts. Notes for programming
// classes (R, Python, algorithms) describe code in sentences like "head(df) returns the first six rows"
// or "The pipe operator %>% passes ...". Those become syntax cards: the code is the term and what it
// does is the definition, so "Type the term" asks the learner to write the code from memory.
// JavaScript's \w (no u flag) is ASCII, so the patterns spell it out as [A-Za-z0-9_].

public enum CodeNotes {
    static let constants = AnswerChecker.codeConstants

    /// True when a term is code, so it keeps its exact spelling.
    public static func isCode(_ term: String?) -> Bool {
        guard let term else { return false }
        return AnswerChecker.isCode(term)
    }

    // A call with up to one level of nested parentheses: head(df), install.packages("dplyr"),
    // mean(x, na.rm = TRUE), ggplot(df, aes(x = a)) + geom_point(), obj.append(x).
    static let call = #"[A-Za-z_.][A-Za-z0-9_.]*\((?:[^()]|\([^()]*\))*\)"#
    static let chain = call + #"(?:\s*(?:\+|%>%|\|>|\.|\bfollowed\s+by\b)\s*"# + call + ")*"
    static let leadCode = try! NSRegularExpression(pattern: WebText.js("^(" + chain + "|" + constants.joined(separator: "|") + #")\s+(is|are|means|[a-z]+s)\s+(.+)$"#))
    static let codeContext = try! NSRegularExpression(
        pattern: WebText.js(#"\b(?:in R|RStudio|Python|NumPy|pandas|programming|sentinel|missing values?|logical values?|boolean|numeric values?|infinite values?|not a number|null object)\b"#),
        options: [.caseInsensitive])
    // "The pipe operator %>% passes ...", "The $ operator selects ...".
    static let namedOp = try! NSRegularExpression(
        pattern: #"^the\s+(?:([a-z]+(?:\s[a-z]+)?)\s+operator\s+(\S+)|(\S+)\s+operator)\s+(?:in\s+[A-Za-z0-9_]+\s+)?(is|are|means|[a-z]+s)\s+(.+)$"#,
        options: [.caseInsensitive])
    // "The assignment operator in R is <-".
    static let opIs = try! NSRegularExpression(
        pattern: #"^the\s+([a-z]+(?:\s[a-z]+)?)\s+operator(\s+in\s+[A-Za-z0-9_]+)?\s+is\s+(\S+?)[,.]?(?:\s|$)"#,
        options: [.caseInsensitive])
    static let example = try! NSRegularExpression(pattern: WebText.js(#"[,;(]?\s*(?:for example|for instance|e\.g\.|such as)\b"#), options: [.caseInsensitive])

    static let skipVerbs: Set<String> = ["was", "has", "does", "this", "its", "always", "sometimes", "less", "unless", "thus", "plus"]

    /// Group `i` of a match, or nil when the group did not take part.
    static func group(_ m: NSTextCheckingResult, _ i: Int, in s: NSString) -> String? {
        let r = m.range(at: i)
        return r.location == NSNotFound ? nil : s.substring(with: r)
    }

    static func match(_ re: NSRegularExpression, _ s: String) -> (NSTextCheckingResult, NSString)? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (m, ns)
    }

    static func cleanDefinition(_ def: String, term: String) -> String? {
        var d = def.trimmingCharacters(in: .whitespacesAndNewlines) as NSString
        // "..., for example c(1, 2, 3)" gives the answer away; drop the example.
        let name = (term.range(of: #"^[A-Za-z_.][A-Za-z0-9_.]*"#, options: .regularExpression).map { String(term[$0]) }) ?? term
        if let ex = example.firstMatch(in: d as String, range: NSRange(location: 0, length: d.length)), ex.range.location > 0,
           (d.substring(from: ex.range.location)).contains(name) {
            d = d.substring(to: ex.range.location) as NSString
        }
        let out = (d as String).replacingOccurrences(of: #"[.;,\s]+$"#, with: "", options: .regularExpression)
        if !term.isEmpty && out.contains(term) { return nil }
        let n = TextKit.wordCount(out)
        guard (3...40).contains(n) else { return nil }
        return out
    }

    static func capFirst(_ t: String) -> String { t.prefix(1).uppercased() + t.dropFirst() }

    /// A syntax definition, or nil when the sentence does not lead with code.
    public static func detectDefinition(_ line: String) -> Definition? {
        let s = line.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^[-*\x{2022}\s]+"#, with: "", options: .regularExpression)
        if let (m, ns) = match(leadCode, s), let lead = group(m, 1, in: ns), let verb = group(m, 2, in: ns), let rest = group(m, 3, in: ns),
           !skipVerbs.contains(verb), !constants.contains(lead) || codeContext.firstMatch(in: rest, range: NSRange(location: 0, length: (rest as NSString).length)) != nil {
            let body = ["is", "are", "means"].contains(verb.lowercased()) ? rest : "\(verb) \(rest)"
            if let d = cleanDefinition(body, term: lead) {
                return Definition(term: lead.trimmingCharacters(in: .whitespacesAndNewlines), definition: capFirst(d))
            }
        }
        if let (m, ns) = match(opIs, s), let op = group(m, 3, in: ns), let name = group(m, 1, in: ns),
           isCode(op), (op as NSString).length <= 6 {
            return Definition(term: op, definition: "The \(name.lowercased()) operator\(group(m, 2, in: ns) ?? "")")
        }
        if let (m, ns) = match(namedOp, s), let term = group(m, 2, in: ns) ?? group(m, 3, in: ns),
           let verb = group(m, 4, in: ns), let rest = group(m, 5, in: ns),
           isCode(term), (term as NSString).length <= 6, !skipVerbs.contains(verb.lowercased()), !["is", "are", "means"].contains(verb.lowercased()) {
            if let d = cleanDefinition("\(verb) \(rest)", term: term) { return Definition(term: term, definition: capFirst(d)) }
        }
        return nil
    }

    /// Code compared as code (web normalizeCode): curly quotes and backticks as plain quotes, double quotes as
    /// single, spacing around operators and punctuation ignored, a trailing period or semicolon dropped.
    public static func normalizeCode(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        t = t.replacingOccurrences(of: "[\u{2018}\u{2019}`]", with: "'", options: .regularExpression)
        t = t.replacingOccurrences(of: "[\u{201C}\u{201D}]", with: "\"", options: .regularExpression)
        t = t.replacingOccurrences(of: "\"", with: "'")
        t = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s*([()\[\]{},=+*/<>|&!$~^:;-]|%>%)\s*"#, with: "$1", options: .regularExpression)
        return t.replacingOccurrences(of: #"[.;]+$"#, with: "", options: .regularExpression)
    }

    /// True when `word` (a candidate fill-in word) appears in `text` first as part of code, like
    /// "packages" in install.packages("dplyr") or "group" in group_by(). Blanking it would test a
    /// fragment of a name, not the idea.
    public static func onlyInCode(_ text: String, _ word: String) -> Bool {
        let ns = text as NSString
        // Blanking replaces the first occurrence, so that is the one that must be plain text.
        guard let found = WebText.findTerm(text, word) else { return false }
        let start = found.location
        let len = (word as NSString).length
        func unit(_ i: Int) -> String { i >= 0 && i < ns.length ? ns.substring(with: NSRange(location: i, length: 1)) : "" }
        let before = unit(start - 1), after = unit(start + len)
        if !before.isEmpty && "._$\"'@".contains(before) { return true }
        if !after.isEmpty && "_(\"'@".contains(after) { return true }
        let next = unit(start + len + 1)
        return after == "." && next.range(of: "^[A-Za-z0-9_]$", options: .regularExpression) != nil
    }
}
