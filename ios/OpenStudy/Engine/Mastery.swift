import Foundation

// MARK: - Proof of recall (spec 26, on the iPhone in spec 36)

/// One committed first answer (spec 26), as the web keeps it.
public struct ProofAttempt: Codable, Equatable {
    public var card: String
    /// "recall": from memory; "apply": a checked problem in a new context; "connect": a contrast or combined problem.
    public var mode: String
    /// The checked variant answered (apply and connect), versioned.
    public var variant: String?
    public var session: String
    public var at: String
    /// Local date when it was answered (YYYY-MM-DD).
    public var day: String
    /// When the card was due as the session began; absent when it was new or not due yet.
    public var dueAt: String?
    /// Helped before answering: the card already seen in the session, its source opened, or the answer on screen.
    public var assisted: Bool
    /// "correct", "close" or "wrong".
    public var verdict: String
    /// When the session began, so its due date can be checked against other sessions' answers since.
    public var began: String?
    /// A chosen (not typed) answer: it proves nothing, but it reviewed the card (its due date moved).
    public var chosen: Bool?

    public init(card: String, mode: String = "recall", variant: String? = nil, session: String, at: String, day: String,
                dueAt: String? = nil, assisted: Bool, verdict: String, began: String? = nil, chosen: Bool? = nil) {
        self.card = card; self.mode = mode; self.variant = variant; self.session = session; self.at = at; self.day = day
        self.dueAt = dueAt; self.assisted = assisted; self.verdict = verdict; self.began = began; self.chosen = chosen
    }
}

/// A card's first exposure: the time, and the local date then (so a time zone change never moves it).
public struct Exposure: Codable, Equatable {
    public var at: String
    public var day: String
    public init(at: String, day: String) { self.at = at; self.day = day }
}

/// This iPhone's proof of recall (spec 26): when each card was first studied, and the first answers.
/// Kept on this iPhone only, like the web's: never exported, never in the account's copy.
public struct ProofLog: Codable, Equatable {
    /// Keyed `<session>|<card>|<mode>|<variant>`: the first answer in a session counts.
    public var proofs: [String: ProofAttempt] = [:]
    /// By card id.
    public var exposures: [String: Exposure] = [:]
    public init() {}

    /// Checked when read: an entry with an impossible time or date decides nothing and is dropped.
    public func checked() -> ProofLog {
        var out = ProofLog()
        out.proofs = proofs.filter { Mastery.time($0.value.at) != nil && Mastery.isDay($0.value.day) }
        out.exposures = exposures.filter { Mastery.time($0.value.at) != nil && Mastery.isDay($0.value.day) }
        return out
    }
}

public enum Stage: String, CaseIterable {
    case remembered, applied, connected
    public var copy: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

/// Pure: attempts in, stages out. A stage is earned only by committed first answers, never by levels,
/// XP, accuracy or self-checks, and nothing is backfilled. Ported from the web's `engine/mastery.ts`.
///
/// Remembered: correct, unaided answers from memory on two different local dates, each given when the
///   card was due (not early, not on first sight), one of them at least 7 local dates after the date of
///   first exposure (calendar dates, so a clock change never moves it).
/// Applied: then a correct, unaided first try at a checked problem in a new context, on a later date.
/// Connected: then a correct, unaided first try at a checked contrast or combined problem, on a later date.
public enum Mastery {
    /// Days after first exposure that one qualifying recall must come at least.
    public static let rememberAfterDays = 7
    /// Proof attempts are kept this long; older ones no longer decide anything a learner sees.
    public static let keepDays = 400
    static let dayMs = 86_400_000.0

    /// Milliseconds since 1970 for a stored time, as the web's `Date.parse`; nil when it isn't one.
    static func time(_ s: String) -> Double? { ISO.date(s).map { $0.timeIntervalSince1970 * 1000 } }
    static func isDay(_ s: String) -> Bool { s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil && dayStart(s) != nil }
    static let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
    static func dayStart(_ s: String) -> Date? {
        let p = s.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, (1...12).contains(p[1]), (1...31).contains(p[2]) else { return nil }
        let d = utc.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
        // An impossible date ("2026-02-31") rolls over: not a date.
        guard let d, utc.component(.day, from: d) == p[2] else { return nil }
        return d
    }

    /// Whole calendar days from one local date (YYYY-MM-DD) to another.
    public static func daysBetween(_ from: String, _ to: String) -> Int {
        guard let a = dayStart(from), let b = dayStart(to) else { return 0 }
        return Int((b.timeIntervalSince(a) / 86_400).rounded())
    }

    /// Today's local date, for attempts recorded now.
    public static func day(_ now: Date = Date(), calendar: Calendar = .current) -> String { DayKey.of(now, calendar: calendar) }

    public static func key(_ a: ProofAttempt) -> String { "\(a.session)|\(a.card)|\(a.mode)|\(a.variant ?? "")" }

    /// Records a committed first answer. The first answer for a card, mode and variant in a session is the
    /// one kept: a second submit, a retry after a miss or a re-queued question adds nothing. Attempts older
    /// than 400 days are dropped when a new one is recorded.
    public static func record(_ a: ProofAttempt, in log: inout ProofLog, now: Date = Date()) {
        let k = key(a)
        guard log.proofs[k] == nil else { return }
        let cutoff = now.timeIntervalSince1970 * 1000 - Double(keepDays) * dayMs
        log.proofs = log.proofs.filter { (time($0.value.at) ?? -.infinity) >= cutoff }
        log.proofs[k] = a
    }

    /// First exposure: the first time each card is studied. Later drills keep the first.
    public static func markExposed(_ cardIds: [String], in log: inout ProofLog, now: Date = Date(), calendar: Calendar = .current) {
        for id in cardIds where log.exposures[id] == nil {
            log.exposures[id] = Exposure(at: ISO.string(now), day: day(now, calendar: calendar))
        }
    }

    public struct ConceptStatus: Equatable {
        public var stage: Stage?
        /// Local dates each stage was reached.
        public var rememberedOn: String?
        public var appliedOn: String?
        public var connectedOn: String?
        /// Dates with a correct, unaided answer from memory given when due (toward Remembered).
        public var recallDays: [String] = []
        public var firstExposure: Exposure?
        /// Has been studied and is due for review now: the evidence stays, the review is still owed.
        public var reviewDue = false
    }

    static func unaidedRight(_ a: ProofAttempt) -> Bool { a.verdict == "correct" && !a.assisted }

    /// The stage a card has earned from its attempts (any order). `exposure` is its first exposure; `due`
    /// whether the card is due for review now (owed whatever its stage, once it has been studied).
    public static func conceptStatus(_ attempts: [ProofAttempt], exposure: Exposure?, due: Bool = false) -> ConceptStatus {
        var out = ConceptStatus(firstExposure: exposure)
        guard let exposure else { return out }
        out.reviewDue = due
        let timed = attempts.compactMap { a in time(a.at).map { (a, $0) } }.sorted { $0.1 < $1.1 }
        let recalls = timed.filter { $0.0.mode == "recall" }

        // Remembered: walk the qualifying recalls in time order until both conditions hold.
        var late = false
        for (a, at) in timed {
            guard a.mode == "recall", unaidedRight(a), let dueText = a.dueAt, let due = time(dueText) else { continue }
            // Answered early (before it was due), or on the date it was first studied (first sight): no credit.
            if at < due || a.day <= exposure.day { continue }
            // The due date this session read was still current: no other session answered the card, typed or
            // chosen, since this one began (or since the card fell due, if earlier).
            let since = min(a.began.flatMap(time) ?? due, due)
            if recalls.contains(where: { $0.0.session != a.session && $0.1 >= since && $0.1 < at }) { continue }
            if !out.recallDays.contains(a.day) { out.recallDays.append(a.day) }
            if daysBetween(exposure.day, a.day) >= rememberAfterDays { late = true }
            if out.rememberedOn == nil, out.recallDays.count >= 2, late { out.rememberedOn = a.day }
        }
        guard let remembered = out.rememberedOn else { return out }

        // A checked variant counts only on its first try ever: once seen, it is never unseen again.
        var seen = Set<String>()
        let firstTries = timed.map(\.0).filter { a in
            guard a.mode != "recall", let v = a.variant, !v.isEmpty else { return false }
            return seen.insert("\(a.mode)|\(v)").inserted
        }
        out.appliedOn = firstTries.first { $0.mode == "apply" && unaidedRight($0) && $0.day > remembered }?.day
        if let applied = out.appliedOn {
            out.connectedOn = firstTries.first { $0.mode == "connect" && unaidedRight($0) && $0.day > applied }?.day
        }
        out.stage = out.connectedOn != nil ? .connected : out.appliedOn != nil ? .applied : .remembered
        return out
    }

    /// Every card's attempts, grouped once. Attempts older than 400 days decide nothing, pruned or not.
    public static func attemptsByCard(_ log: ProofLog, now: Date = Date()) -> [String: [ProofAttempt]] {
        let cutoff = now.timeIntervalSince1970 * 1000 - Double(keepDays) * dayMs
        var by: [String: [ProofAttempt]] = [:]
        for a in log.proofs.values { guard let t = time(a.at), t >= cutoff else { continue }; by[a.card, default: []].append(a) }
        return by
    }

    /// A card's status now.
    public static func cardStatus(_ card: Card, log: ProofLog, now: Date = Date(), grouped: [String: [ProofAttempt]]? = nil) -> ConceptStatus {
        let due = card.srs.state != "new" && card.srs.dueDate <= now
        return conceptStatus((grouped ?? attemptsByCard(log, now: now))[card.id] ?? [], exposure: log.exposures[card.id], due: due)
    }

    public struct TopicEvidence: Equatable {
        /// The lowest stage among the topic's studied cards; nil until every one of them has one.
        public var stage: Stage?
        public var studied = 0
        public var counts: [Stage: Int] = [:]
        public var reviewDue = 0
    }

    /// A topic's evidence: only cards that have been studied since proof of recall began count.
    public static func topicEvidence(lessonId: String, cards: [Card], log: ProofLog, now: Date = Date()) -> TopicEvidence {
        let grouped = attemptsByCard(log, now: now)
        var out = TopicEvidence()
        var lowest: Int? = Int.max
        for c in cards where c.lessonId == lessonId && log.exposures[c.id] != nil {
            out.studied += 1
            let s = cardStatus(c, log: log, now: now, grouped: grouped)
            if s.reviewDue { out.reviewDue += 1 }
            guard let stage = s.stage, let i = Stage.allCases.firstIndex(of: stage) else { lowest = nil; continue }
            for k in 0...i { out.counts[Stage.allCases[k], default: 0] += 1 }
            if let l = lowest { lowest = min(l, i) }
        }
        if out.studied > 0, let l = lowest, l != Int.max { out.stage = Stage.allCases[l] }
        return out
    }

    /// Cards that can earn proof: your own facts and definitions. A quote's question shows its opening
    /// words and a picture is never typed, so neither is part of proof of recall yet.
    public static func provable(_ c: Card) -> Bool { c.kind == "fact" }

    // MARK: Ideas remembered (spec 28's first moment)

    /// The cards among `ids` that are Remembered (or further) now.
    public static func rememberedCards(_ cards: [Card], log: ProofLog, ids: Set<String>, now: Date = Date()) -> Set<String> {
        let grouped = attemptsByCard(log, now: now)
        return Set(cards.filter { ids.contains($0.id) && cardStatus($0, log: log, now: now, grouped: grouped).stage != nil }.map(\.id))
    }

    /// The cards a drill's own answers made Remembered: Remembered with this session's attempts and the
    /// other attempts made before them, and not without this session's. Another drill's answer made earlier
    /// takes the moment; one made later neither earns nor takes it away.
    public static func earnedBy(session: String, cards: [Card], log: ProofLog, ids: Set<String>, now: Date = Date()) -> Set<String> {
        var own: [String: Double] = [:]
        for a in log.proofs.values where a.session == session {
            guard let t = time(a.at) else { continue }
            if own[a.card].map({ t < $0 }) ?? true { own[a.card] = t }
        }
        let mine = ids.filter { own[$0] != nil }
        guard !mine.isEmpty else { return [] }
        func upTo(_ withOwn: Bool) -> ProofLog {
            var l = log
            l.proofs = log.proofs.filter { _, a in
                guard let cut = own[a.card] else { return true }
                return a.session == session ? withOwn : (time(a.at).map { $0 < cut } ?? false)
            }
            return l
        }
        let withIt = rememberedCards(cards, log: upTo(true), ids: mine, now: now)
        let without = rememberedCards(cards, log: upTo(false), ids: mine, now: now)
        return withIt.subtracting(without)
    }
}

// MARK: - One drill's proof (spec 26)

/// A drill's proof session, snapshotted when it starts, before any answer moves a card's schedule.
public struct ProofSession {
    public let id: String
    public let began: Date
    /// Per card: "new", "due" or "early", from the library as the drill began.
    public let eligible: [String: String]
    /// Per card, when it was due as the drill began (absent for a new card).
    public let dueAt: [String: String]
    /// Your own facts and definitions in this drill: the cards that can earn proof.
    public let proofCards: Set<String>

    public init(exercises: [Exercise], cards: [Card], sampleProjects: Set<String>, now: Date = Date(), id: String = IDGen.make()) {
        self.id = id
        began = now
        let byId = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var eligible: [String: String] = [:], dueAt: [String: String] = [:], proof = Set<String>()
        for id in exercises.flatMap(\.cardIds) {
            guard let c = byId[id] else { eligible[id] = "early"; continue }
            eligible[id] = c.srs.state == "new" ? "new" : (c.srs.dueDate <= now ? "due" : "early")
            if c.srs.state != "new" { dueAt[id] = c.srs.due }
            if !sampleProjects.contains(c.projectId), Mastery.provable(c) { proof.insert(id) }
        }
        self.eligible = eligible
        self.dueAt = dueAt
        proofCards = proof
    }

    /// The due date the drill read for a card, while it is still the card's: once another drill or a
    /// Practice Test reviewed the card, its due date moved, and an answer on the old one earns nothing.
    static func stillDue(_ cards: [Card], card: String, read: String?) -> String? {
        guard let read, let c = cards.first(where: { $0.id == card }), c.srs.state != "new", c.srs.due == read else { return nil }
        return read
    }

    /// What a first answer records, read before its grade moves the card's schedule. Typed from memory:
    /// an attempt for each card that can earn proof. Picked from choices (or self-checked): kept as chosen
    /// and helped, since it reviewed the card. Apply never reviews a card and keeps nothing.
    public func attempts(for ex: Exercise, result: CheckResult, assisted: Bool, cards: [Card], now: Date = Date(), calendar: Calendar = .current) -> [ProofAttempt] {
        guard !ex.isRetry, ex.kind != .apply else { return [] }
        let ids = ex.cardIds.filter(proofCards.contains)
        let day = Mastery.day(now, calendar: calendar), at = ISO.string(now), began = ISO.string(self.began)
        if !MemoryXP.production.contains(ex.kind) {
            return ids.map { ProofAttempt(card: $0, session: id, at: at, day: day, assisted: true, verdict: result.rawValue, began: began, chosen: true) }
        }
        return ids.map { card in
            let read = eligible[card] == "new" ? nil : dueAt[card]
            return ProofAttempt(card: card, session: id, at: at, day: day, dueAt: Self.stillDue(cards, card: card, read: read),
                                assisted: assisted, verdict: result.rawValue, began: began)
        }
    }
}
