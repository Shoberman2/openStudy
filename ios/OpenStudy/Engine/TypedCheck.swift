import Foundation

// MARK: - Typed answers as on the web (specs 16, 19 and 22, on the iPhone in spec 34)

/// Ported from the web's `engine/check.ts` (`checkTyped`) and `engine/code.ts` (`isCode`, `typedCodeTokens`),
/// so a typed answer gets the same verdict on both.
extension AnswerChecker {
    /// A typed answer against the right one: code token by token, a number with a unit or size word as a
    /// quantity (within 2% is right, within 10% close, another unit wrong), anything else by its words,
    /// where one typo is forgiven ("close") only from 4 characters up.
    public static func check(_ given: String, against target: String) -> CheckResult {
        let user = normalize(given)
        if user.isEmpty && given.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .wrong }
        // A number with a unit is a quantity even with a "%" in it ("25%"), not code.
        let q = quantity(target)
        if q == nil && isCode(target) {
            let u = typedCodeTokens(given), t = typedCodeTokens(target)
            guard !u.isEmpty, u.count == t.count else { return .wrong }
            if u == t { return .correct }
            // A standalone constant typed in another case is close; an altered call or argument is wrong.
            return t.count == 1 && u[0].lowercased() == t[0].lowercased() ? .close : .wrong
        }
        if let q, let v = checkQuantity(given, q) { return v }
        let t = normalize(target)
        guard !t.isEmpty, !user.isEmpty else { return .wrong }
        if user == t { return .correct }
        // A typo is forgiven from 4 characters up. A shorter answer must be exact: one changed letter
        // turns "DNA" into "RNA".
        let tolerance = t.count < 4 ? 0 : max(1, Int(Double(t.count) * 0.15))
        return tolerance > 0 && levenshtein(user, t) <= tolerance ? .close : .wrong
    }

    // MARK: Quantities

    static let magnitudes: [String: Double] = ["k": 1e3, "thousand": 1e3, "million": 1e6, "billion": 1e9, "trillion": 1e12]
    static let quantityPattern = try! NSRegularExpression(
        pattern: #"^(?:about|around|roughly|approximately|approx\.?|nearly|almost|~)?\s*(-?[0-9][0-9,]*(?:\.[0-9]+)?)\s*(k|thousand|million|billion|trillion)?(?![a-z])\s*([a-z%][a-z% ]*)?\.?$"#,
        options: [.caseInsensitive])

    /// The number (with its size word applied) and the unit, lowercased, of a typed quantity.
    static func quantityParts(_ s: String) -> (n: Double, size: String, unit: String)? {
        let text = s.trimmingCharacters(in: .whitespacesAndNewlines) as NSString
        guard let m = quantityPattern.firstMatch(in: text as String, range: NSRange(location: 0, length: text.length)) else { return nil }
        func group(_ i: Int) -> String {
            let r = m.range(at: i)
            return r.location == NSNotFound ? "" : text.substring(with: r)
        }
        let size = group(2).lowercased()
        guard let base = Double(group(1).replacingOccurrences(of: ",", with: "")) else { return nil }
        let n = base * (magnitudes[size] ?? 1)
        guard n.isFinite else { return nil }
        return (n, size, group(3).trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    /// A number with a unit or a size word ("About 238,900 miles", "8 billion people"), or nil. A bare
    /// number such as a year is not a quantity, so it keeps exact checking.
    public static func quantity(_ s: String) -> (n: Double, unit: String)? {
        guard let p = quantityParts(s), !(p.unit.isEmpty && p.size.isEmpty) else { return nil }
        if p.unit.split(whereSeparator: \.isWhitespace).count > 3 { return nil }
        return (p.n, p.unit)
    }

    /// Short and long names of the same unit ("12 in" and "12 inches", "25%" and "25 percent").
    static let unitNames: [String: String] = [
        "%": "percent", "pct": "percent",
        "mi": "mile", "km": "kilometer", "kilometre": "kilometer", "m": "meter", "metre": "meter",
        "cm": "centimeter", "centimetre": "centimeter", "mm": "millimeter", "millimetre": "millimeter",
        "in": "inch", "ft": "foot", "feet": "foot", "yd": "yard",
        "kg": "kilogram", "kilo": "kilogram", "g": "gram", "gm": "gram", "mg": "milligram", "lb": "pound", "oz": "ounce",
        "l": "liter", "litre": "liter", "ml": "milliliter", "millilitre": "milliliter", "gal": "gallon",
        "ms": "millisecond", "s": "second", "sec": "second", "min": "minute", "h": "hour", "hr": "hour", "yr": "year",
        "kb": "kilobyte", "mb": "megabyte", "gb": "gigabyte", "tb": "terabyte",
    ]

    static func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }

    /// The forms a typed unit can stand for: itself, its singular, and the full name of a short form.
    static func unitForms(_ unit: String) -> Set<String> {
        var u = unit.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if u.hasSuffix(".") { u.removeLast() }
        if u == "mph" || matches(u, #"^(miles?|mi) per (hour|hr|h)$"#) { return ["mph"] }
        if u == "kph" || u == "kmh" || matches(u, #"^(kilomet(er|re)s?|km) per (hour|hr|h)$"#) { return ["kph"] }
        let w = u.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        var forms = [w]
        if matches(w, #"[^s]s$"#) { forms.append(String(w.dropLast())) }
        if matches(w, #"(s|x|z|ch|sh)es$"#) { forms.append(String(w.dropLast(2))) }
        return Set(forms.flatMap { f in unitNames[f].map { [f, $0] } ?? [f] })
    }

    static func sameUnit(_ a: String, _ b: String) -> Bool { !unitForms(a).isDisjoint(with: unitForms(b)) }

    /// Typed numbers for a quantity: within 2% is right, within 10% is close. A different unit is wrong.
    static func checkQuantity(_ given: String, _ target: (n: Double, unit: String)) -> CheckResult? {
        guard let p = quantityParts(given) else { return nil }
        if !p.unit.isEmpty && !target.unit.isEmpty && !sameUnit(p.unit, target.unit) { return .wrong }
        let off = target.n == 0 ? abs(p.n) : abs(p.n - target.n) / abs(target.n)
        return off <= 0.02 ? .correct : off <= 0.1 ? .close : .wrong
    }

    // MARK: Code

    static let codeConstants = ["NA", "NULL", "TRUE", "FALSE", "None", "NaN", "Inf"]
    /// Characters that only show up in code, never in a plain-English term.
    static let codeChars = try! NSRegularExpression(pattern: #"[()\[\]{}<>=%$~^|\&\\`]|::|->|<-"#)
    static let codeToken = try! NSRegularExpression(
        pattern: #""(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|[\p{L}_][\p{L}\p{N}_.]*|[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?[\p{L}_]*|%[^%\s]+%|::[:]?|<<?-|->>?|\|>|\*\*|//|<<|>>|[<>=!]=|&&|\|\||[^\s]"#)
    static let plainString = try! NSRegularExpression(pattern: #"^(['"])[^'"\\]*\1$"#)

    /// True when an answer is code, so it keeps its exact spelling.
    public static func isCode(_ term: String) -> Bool {
        guard !term.isEmpty else { return false }
        let ns = term as NSString
        return codeChars.firstMatch(in: term, range: NSRange(location: 0, length: ns.length)) != nil || codeConstants.contains(term)
    }

    /// Code split into tokens, so spacing never matters but every operator, name and string does.
    public static func typedCodeTokens(_ code: String) -> [String] {
        let ns = code as NSString
        var parts = codeToken.matches(in: code, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
        // An optional statement terminator after a call or a literal neither changes its arguments nor adds code.
        if parts.count >= 2, parts[parts.count - 1] == ";", parts[parts.count - 2] == ")" || codeConstants.contains(parts[parts.count - 2]) {
            parts.removeLast()
        }
        return parts.map { part in
            let p = part as NSString
            guard plainString.firstMatch(in: part, range: NSRange(location: 0, length: p.length)) != nil else { return part }
            return "'\(p.substring(with: NSRange(location: 1, length: p.length - 2)))'"
        }
    }
}
