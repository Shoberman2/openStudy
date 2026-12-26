import Foundation

// MARK: - Exercises (spec 5.1)

public enum ExerciseKind: String, CaseIterable {
    case mc, tf, bank, type, match, flash, apply
    case defMc = "def-mc", termType = "term-type", explain
    case qBank1 = "q-bank1", qBank3 = "q-bank3", qOrder = "q-order", qLetters = "q-letters", qRecall = "q-recall"
    case picture
    /// A written theme's idea, covered until the learner has tried to remember it (spec 54): never graded.
    case teach
    /// An open question (spec 54): asked alone, with help in steps, then marked by the learner.
    case ask

    public var isQuote: Bool { rawValue.hasPrefix("q-") }
    public var isTyped: Bool { [.type, .apply, .qLetters, .qRecall, .termType, .explain].contains(self) }
}

public enum Segment: Equatable, Hashable {
    case text(String)
    case blank(Int, suffix: String)
}

public struct MatchPair: Equatable, Hashable {
    public var cardId: String
    public var term: String
    public var statement: String
}

public struct Exercise: Identifiable, Equatable {
    public var id: String = IDGen.make()
    public var kind: ExerciseKind
    public var cardIds: [String]
    public var body: String = ""
    public var options: [String] = []
    public var answer: String = ""
    public var segments: [Segment] = []
    public var blanks: [String] = []
    public var chunks: [String] = []
    public var pairs: [MatchPair] = []
    public var tfIsTrue: Bool = true
    public var attribution: String?
    public var hint: String?
    public var isRetry = false
    /// The page a picture exercise shows (spec 11.2).
    public var pageId: String?
    /// Lines from the page shown above an mc prompt, and which mc form this is (spec 13.7).
    public var context: [String] = []
    public var form: String?
    /// Why the answer is right, and what a full answer to an open question covers (spec 54).
    public var why: String?
    public var points: [String] = []
    /// The theme a `teach` step shows.
    public var lessonId: String?

    public var isWritten: Bool { form == SessionBuilder.writtenForm }

    public var cardId: String { cardIds.first ?? "" }

    public var instruction: String {
        switch kind {
        case .mc: return body.contains("____") ? "Fill in the blank" : "Choose the right answer"
        case .tf: return "True or false?"
        case .bank: return "Fill in the blank"
        case .type: return "Type the answer"
        case .match: return "Match the pairs"
        case .flash: return "Recall it, then check"
        case .apply: return "How would you use this?"
        // Code reads as code (spec 16): "head(df)" is something you write and something that does a job.
        case .defMc: return AnswerChecker.isCode(body) ? "Pick what it does" : "Pick the definition"
        case .termType: return AnswerChecker.isCode(answer) ? "Write the code" : "Type the term"
        case .explain: return "Teach it back"
        case .qBank1, .qBank3: return "Complete the quote"
        case .qOrder: return "Put the quote in order"
        case .qLetters: return "Type the quote from the first letters"
        case .qRecall: return "Write the quote from memory"
        case .picture: return "Recall what this page shows"
        case .teach: return "What do you already remember about this?"
        case .ask: return "Answer from memory"
        }
    }

    /// The line shown above a question (spec 17.2, 42): a plain question needs no "Choose the right answer";
    /// other instructions say what to do.
    public var shownInstruction: String? { (kind == .mc && !body.contains("____")) || kind == .teach || kind == .ask ? nil : instruction }
}

public extension Exercise {
    /// One filled blank, for grading and for the chip's color alike: code is compared as code (exact names
    /// and operators, spacing aside); words ignore case.
    func blankMatches(_ given: String, _ blank: String) -> Bool {
        kind == .bank && AnswerChecker.isCode(blank) ? CodeNotes.normalizeCode(given) == CodeNotes.normalizeCode(blank)
            : given.lowercased() == blank.lowercased()
    }
}

// MARK: - Session builder (spec 5.2)

public enum SessionBuilder {
    public static func quoteMix(level: Int) -> [ExerciseKind] {
        switch level {
        case ...0: return [.qBank1]
        case 1: return [.qBank1, .qBank3]
        case 2: return [.qBank3, .qOrder]
        case 3: return [.qOrder, .qLetters]
        default: return [.qLetters, .qRecall]
        }
    }

    public static func isDue(_ c: Card, now: Date) -> Bool { c.srs.state != "new" && c.srs.dueDate <= now && c.bad != true }

    /// Due first (oldest first), then new, then least recently seen (earliest due).
    public static func orderCards(_ cards: [Card], now: Date) -> [Card] {
        let due = cards.filter { isDue($0, now: now) }.sorted { $0.srs.dueDate < $1.srs.dueDate }
        let new = cards.filter { $0.srs.state == "new" }
        let rest = cards.filter { $0.srs.state != "new" && !isDue($0, now: now) }.sorted { $0.srs.dueDate < $1.srs.dueDate }
        return due + new + rest
    }

    /// Class and "other" sets follow the drill rules (spec 38): fill-ins only where the card brings its own
    /// wrong answers, no whole-page questions, and recognition before recall at the first levels.
    public static func usesDrillRules(_ project: Project?) -> Bool { ["class", "other"].contains(project?.kind ?? "book") }

    /// The ids of the class and "other" sets, for sessions that mix cards from several sets.
    public static func drillProjects(_ projects: [Project]) -> Set<String> { Set(projects.filter { usesDrillRules($0) }.map(\.id)) }

    public static func build<R: RandomNumberGenerator>(lesson: Lesson, cards: [Card], projectCards: [Card] = [], profile: Profile, drill: Bool = false, now: Date = Date(), rng: inout R) -> [Exercise] {
        // A written theme teaches and asks as it was written (spec 54). Nothing below touches its questions.
        if lesson.isWritten { return Self.study(lesson, cards: cards, now: now, rng: &rng) }
        // Questions an assistant added to a topic the app's rules built come last, as they were written: with
        // choices the first time, alone after.
        var added: [Exercise] = []
        for c in orderCards(cards.filter({ $0.lessonId == lesson.id && $0.isWritten }), now: now).prefix(addedMax) {
            if let e = written(c, step: c.srs.state == "new" && c.hasChoices ? .choice(cardId: c.id) : nil, rng: &rng) { added.append(e) }
        }
        let own = fromRules(lesson: lesson, cards: cards, projectCards: projectCards, profile: profile, drill: drill, now: now, rng: &rng)
        return added.isEmpty ? own : Array(own.prefix(max(0, 10 - added.count))) + added
    }

    static let addedMax = 3

    /// A topic the app's own rules built.
    static func fromRules<R: RandomNumberGenerator>(lesson: Lesson, cards: [Card], projectCards: [Card], profile: Profile, drill: Bool, now: Date, rng: inout R) -> [Exercise] {
        let all = ruleCards(cards.filter { $0.lessonId == lesson.id })
        guard !all.isEmpty else { return [] }
        // Picture cards (spec 11.2) play only as picture exercises, at most 3, never first.
        let pictures = orderCards(all.filter(\.isPicture), now: now)
        let own = all.filter { !$0.isPicture }
        let sessionLength = lesson.isQuotes ? 8 : 10
        if own.isEmpty { return pictures.prefix(sessionLength).map(picture) }
        let nPictures = min(PictureCards.maxPerSession, pictures.count)
        let length = sessionLength - nPictures
        let pool = ruleCards(projectCards.isEmpty ? cards : projectCards).filter { !$0.isPicture }
        var picker = Picker(order: orderCards(own, now: now))
        var recallCards = Set<String>()
        var out = lesson.isQuotes
            ? quoteSession(&picker, lesson: lesson, pool: pool, length: length, rng: &rng)
            : lessonSession(&picker, lesson: lesson, own: own, pool: pool, drill: drill, profile: profile, length: length, recallCards: &recallCards, rng: &rng)
        // Flashcards replace one slot when the user picked them (never the first), never the recall question
        // or the recognition it builds on.
        if !lesson.isQuotes, profile.practice.contains("flash"), out.count > 2 {
            let idx = min(3, out.count - 1)
            let swapsRecall = out[idx].kind == .termType && recallCards.contains(out[idx].cardId)
            let swapsRecognition = out.firstIndex { $0.cardIds.contains(where: recallCards.contains) } == idx
            if out[idx].kind != .match && out[idx].kind != .apply, !swapsRecall, !swapsRecognition, let c = own.first(where: { $0.id == out[idx].cardId }) {
                out[idx] = make(.flash, card: c, extraWords: [], rng: &rng)
            }
        }
        return insertPictures(out, Array(pictures.prefix(nPictures)), rng: &rng)
    }

    /// Cards in priority order, each used at most twice per session; unused cards come first.
    struct Picker {
        let order: [Card]
        var uses: [String: Int] = [:]
        init(order: [Card]) { self.order = order }
        func next(_ f: (Card) -> Bool = { _ in true }, unusedOnly: Bool = false) -> Card? {
            for round in 0..<(unusedOnly ? 1 : 2) {
                if let c = order.first(where: { (uses[$0.id] ?? 0) == round && f($0) }) { return c }
            }
            return nil
        }
        func unusedFirst(_ f: (Card) -> Bool) -> Card? { next(f) }
        /// Cards with a use left, least used first (then priority order).
        func available(_ f: (Card) -> Bool = { _ in true }) -> [Card] {
            order.enumerated().filter { (uses[$0.element.id] ?? 0) < 2 && f($0.element) }
                .sorted { ((uses[$0.element.id] ?? 0), $0.offset) < ((uses[$1.element.id] ?? 0), $1.offset) }.map(\.element)
        }
        mutating func take(_ c: Card) { uses[c.id, default: 0] += 1 }
    }

    static func quoteSession<R: RandomNumberGenerator>(_ picker: inout Picker, lesson: Lesson, pool: [Card], length: Int, rng: inout R) -> [Exercise] {
        let mix = quoteMix(level: lesson.level)
        let extraWords = pool.flatMap { longWords($0.statement) }
        var out: [Exercise] = []
        while out.count < length, let card = picker.next() {
            var kind = mix.randomElement(using: &rng)!
            if kind == .qRecall && out.isEmpty { kind = .qLetters }
            out.append(make(kind, card: card, extraWords: extraWords, rng: &rng))
            picker.take(card)
        }
        return out
    }

    enum Slot: Equatable { case m, bank, type, tf, explain, apply, match }

    /// Which kind of question each slot asks (spec 13.8): multiple choice everywhere except slots 2, 4, 6
    /// and 8, which take two fill-ins and two others in a shuffled order.
    static func slotPlan<R: RandomNumberGenerator>(level: Int, length: Int, apply: Bool, match: Bool, rng: inout R) -> [Slot] {
        let lvl = min(4, max(0, level))
        let fills: [Slot] = lvl <= 1 ? [.bank, .bank] : lvl <= 3 ? [.bank, .type] : [.type, .bank]
        let others: [Slot] = lvl <= 1 ? [match ? .match : .tf, .tf] : [.tf, lvl >= 4 && apply ? .apply : .explain]
        let special = (fills + others).shuffled(using: &rng)
        var plan = [Slot](repeating: .m, count: length)
        for (i, at) in [2, 4, 6, 8].enumerated() where at < length { plan[at] = special[i] }
        return plan
    }

    /// Theme and class lessons (spec 13.8): a majority of multiple choice, two fill-ins and two others. Class and
    /// "other" sets follow the drill rules (spec 38); at levels 0 and 1 every set recalls one definition it has
    /// already recognized in this session, by typing its term (spec 38).
    static func lessonSession<R: RandomNumberGenerator>(_ picker: inout Picker, lesson: Lesson, own: [Card], pool: [Card], drill: Bool, profile: Profile,
                                                        length: Int, recallCards: inout Set<String>, rng: inout R) -> [Exercise] {
        let defs = pool.filter(\.isDefinition)
        let ownDefs = own.filter(\.isDefinition)
        // Word lists and glossaries practice like a class (spec 10.2): half or more of the cards are definitions.
        let isClass = drill || usesClassMix(projectIsClass: false, cards: own)
        let lvl = min(4, max(0, lesson.level))
        let extraWords = pool.flatMap { longWords($0.statement) }
        let blanks = KeyBlanks(pool: pool)
        let plan = slotPlan(level: lesson.level, length: length, apply: profile.goals.contains("apply"), match: isClass && ownDefs.count >= 4, rng: &rng)
        var out: [Exercise] = []
        var asked = Set<String>()
        // A card plays at most one fill-in per session, so the same blank never shows up twice.
        var filled = Set<String>()
        // Definitions picked out by meaning in this session, and every card:kind asked.
        var recognized = Set<String>()
        var chosen = Set<String>()
        var mcSlots = 0
        var deepUsed = false
        func add(_ card: Card, _ e: Exercise) {
            if card.isDefinition && (e.kind == .defMc || e.kind == .mc) { recognized.insert(card.id) }
            chosen.insert("\(card.id):\(e.kind.rawValue)")
            picker.take(card)
            out.append(e)
        }

        for slot in plan {
            // Recall something already recognized: its term typed from its definition, code first.
            if slot != .m, lvl <= 1, recallCards.isEmpty {
                let seen: (Card) -> Bool = { recognized.contains($0.id) }
                if let card = picker.next({ seen($0) && CodeNotes.isCode($0.term) && !($0.term ?? "").contains(" followed by ") }) ?? picker.next(seen),
                   let recall = termType(card, hintAtArguments: true) {
                    recallCards.insert(card.id)
                    filled.insert(card.id)
                    add(card, recall)
                    continue
                }
            }
            switch slot {
            case .bank, .type:
                let fillable: (Card) -> Bool = { c in
                    guard !filled.contains(c.id) else { return false }
                    if drill && !c.isDefinition { return drillBlank(c, blanks: blanks) != nil }
                    return blanks.word(c) != nil && (!drill || lvl > 1 || !chosen.contains("\(c.id):def-mc"))
                }
                if let card = picker.next(fillable) {
                    filled.insert(card.id)
                    if let fc = drill && !card.isDefinition ? drillBlank(card, blanks: blanks) : blanks.withBlank(card) {
                        let e: Exercise? = slot == .type
                            ? (fc.isDefinition ? termType(fc) : make(.type, card: fc, extraWords: extraWords, rng: &rng))
                            : (fc.isDefinition && lvl <= 1 ? defMC(fc, defs: defs, rng: &rng) : bank(fc, pool: drill ? [] : pool, rng: &rng))
                        if let e { add(card, e); continue }
                    }
                }
            case .tf:
                if let card = picker.next({ tfReady($0) && (!drill || !chosen.contains("\($0.id):tf")) }) {
                    add(card, make(.tf, card: card, extraWords: extraWords, rng: &rng)); continue
                }
            case .match:
                var four: [Card] = []
                for c in picker.available(\.isDefinition) where four.count < 4 {
                    if !four.contains(where: { $0.term?.lowercased() == c.term?.lowercased() }) { four.append(c) }
                }
                if four.count == 4 {
                    four.forEach { recognized.insert($0.id); picker.take($0) }
                    // A class's definitions show in full: a cut-off clue can hide what tells two terms apart.
                    out.append(makeMatch(four, fullDefinitions: drill, rng: &rng)); continue
                }
            case .explain, .apply:
                // As on the web, even when nothing before it could be asked: a thin lesson still has this question.
                if !deepUsed {
                    let card = slot == .explain ? (picker.next({ $0.isConcept || $0.isDefinition }) ?? picker.next()) : picker.next({ !$0.isDefinition })
                    if let card {
                        deepUsed = true
                        var e = make(slot == .apply ? .apply : .explain, card: card, extraWords: extraWords, rng: &rng)
                        if e.kind == .explain {
                            let topic = explainTopic(card, lessonTitle: lesson.title, keyWord: blanks.word(card) == card.cloze ? card.cloze : nil)
                            e.hint = topic
                            e.body = "Explain \(topic) in your own words like you're teaching a friend."
                        }
                        add(card, e); continue
                    }
                }
            case .m:
                break
            }
            // Multiple choice, or a slot above that could not be used.
            let k = mcSlots
            mcSlots += 1
            if (isClass && k % 2 == 0) || (lvl <= 1 && k == 0) {
                // A class opens on code when it has some (spec 38).
                let syntax = drill && lvl <= 1 && k == 0 ? picker.next({ $0.isDefinition && CodeNotes.isCode($0.term) }, unusedOnly: true) : nil
                if let card = syntax ?? picker.next(\.isDefinition, unusedOnly: true),
                   let e = defMC(card, defs: defs, rng: &rng)
                    ?? (lvl <= 1 && k == 0 ? drillMC(card, pool: pool, blanks: blanks, defs: defs, filled: filled, chosen: chosen, rng: &rng) : nil) {
                    add(card, e); continue
                }
            }
            if drill {
                // Only questions a card can carry by itself: no whole-page forms, no borrowed wrong answers.
                for card in picker.available() {
                    guard let e = drillMC(card, pool: pool, blanks: blanks, defs: defs, filled: filled, chosen: chosen, rng: &rng) else { continue }
                    if e.kind == .mc && e.body.contains("____") { filled.insert(card.id) }
                    add(card, e)
                    break
                }
                continue
            }
            if let (card, e) = mixedMC(k: k, picker: picker, pool: pool, asked: &asked, extraWords: extraWords, defs: defs, rng: &rng) {
                add(card, e); continue
            }
            // Nothing new to ask about an idea: a missing key word, then an idea question again, then any card.
            let fillable: (Card) -> Bool = { blanks.word($0) != nil && !filled.contains($0.id) }
            var again = Set<String>()
            if picker.available(fillable).isEmpty, let (card, e) = mixedMC(k: k, picker: picker, pool: pool, asked: &again, extraWords: extraWords, defs: defs, rng: &rng) {
                add(card, e); continue
            }
            guard let card = picker.next(fillable) ?? picker.next() else { continue }
            if card.isDefinition {
                add(card, k % 2 == 0 ? (defMC(card, defs: defs, rng: &rng) ?? make(.mc, card: card, extraWords: extraWords, defs: defs, rng: &rng))
                                     : make(.mc, card: card, extraWords: extraWords, defs: defs, rng: &rng))
                continue
            }
            let fc = blanks.word(card) != nil && !card.isConcept ? blanks.withBlank(card) : card
            if blanks.word(card) != nil { filled.insert(card.id) }
            add(card, make(.mc, card: (fc.distractors ?? []).count >= 3 ? fc : card, extraWords: extraWords, defs: defs, rng: &rng))
        }
        return out
    }

    static func tfReady(_ c: Card) -> Bool { c.isConcept && !(c.distractors ?? []).isEmpty }

    // MARK: Drill rules (spec 38)

    /// "takes O(n) time", "runs in O(log n)", "is written as O(1)": the stated bound is the blank.
    static let statedBound = try! NSRegularExpression(pattern: WebText.js(#"(?:takes |runs in |is written as )([O\x{0398}\x{03A9}]\([^()]+\))(?= (?:time|space)\b|[.!?]?$)"#))

    /// A fill-in for a class card that brings its own plausible wrong answers (2 or more of the same shape),
    /// or other running times for a running time; nil when it has none. `typed`: the blank is typed, so it
    /// needs no choices.
    static func drillBlank(_ card: Card, blanks: KeyBlanks, typed: Bool = false) -> Card? {
        guard !card.isConcept, card.kind == "fact" else { return nil }
        let ns = card.statement as NSString
        let stated = statedBound.firstMatch(in: card.statement, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
        guard let word = stated ?? blanks.word(card) else { return nil }
        if stated == nil && word != clozeOf(card) { return nil }
        if word.range(of: "^big o$", options: [.regularExpression, .caseInsensitive]) != nil { return nil }
        let notation = word.range(of: #"^[O\x{0398}\x{03A9}]\("#, options: .regularExpression) != nil
        let shape = LessonBuilder.shapeClass(word)
        let wrong = notation ? LessonBuilder.complexityDistractors(card.statement, word)
            : (card.distractors ?? []).filter { !LessonBuilder.containsTerm(card.statement, $0) && !CodeNotes.isCode($0) && LessonBuilder.shapeClass($0) == shape }
        if wrong.count < 2 && !typed { return nil }
        var out = card
        out.statement = notation ? "Use the tightest bound. \(card.statement)" : card.statement
        out.cloze = word; out.question = nil; out.answer = nil; out.distractors = wrong; out.falseStatement = nil
        return out
    }

    /// A class card's multiple choice: a definition picked by its term among other terms of the same kind
    /// (code among code, as written), a concept's own question, or a fact's drill blank. Nil when the card
    /// has nothing of its own to offer or already asked this.
    static func drillMC<R: RandomNumberGenerator>(_ card: Card, pool: [Card], blanks: KeyBlanks, defs: [Card], filled: Set<String> = [], chosen: Set<String> = [], rng: inout R) -> Exercise? {
        if card.isDefinition, let term = card.term, let definition = card.definition {
            if chosen.contains("\(card.id):mc") { return nil }
            let code = CodeNotes.isCode(term)
            let len = (term as NSString).length
            let terms = pool.enumerated()
                .filter { $0.element.id != card.id && $0.element.isDefinition && CodeNotes.isCode($0.element.term) == code }
                .sorted { a, b in
                    let sa = a.element.lessonId == card.lessonId, sb = b.element.lessonId == card.lessonId
                    if sa != sb { return sa }
                    let da = abs((a.element.term! as NSString).length - len), db = abs((b.element.term! as NSString).length - len)
                    return da != db ? da < db : a.offset < b.offset
                }
                .map { $0.element.term! }
            let normalize: (String) -> String = code ? CodeNotes.normalizeCode : Shown.normalizeAnswer
            var seen: Set<String> = [normalize(term)]
            var options: [String] = []
            for t in terms where options.count < 3 {
                let key = normalize(t)
                if seen.contains(key) || WebText.containsTerm(definition, t, caseSensitive: code) { continue }
                seen.insert(key)
                options.append(t)
            }
            if options.isEmpty { return chosen.contains("\(card.id):def-mc") ? nil : defMC(card, defs: defs, rng: &rng) }
            var asTerm = card
            asTerm.answer = term
            var e = Exercise(kind: .mc, cardIds: [card.id])
            e.body = prompt(asTerm)
            e.answer = term
            e.options = ([term] + options).shuffled(using: &rng)
            return e
        }
        if chosen.contains("\(card.id):mc") { return nil }
        if card.isConcept {
            if (card.question ?? "").contains("____") { return nil }
            // Its own wrong answers, filled from other answers in the set: never a true or false in its place.
            var e = genMC(card, pool: pool, rng: &rng)
            e.form = "concept"
            return e
        }
        guard !filled.contains(card.id), let blank = drillBlank(card, blanks: blanks) else { return nil }
        return ownMC(blank, rng: &rng)
    }

    /// A review question for a fact under its set's rules (spec 38): true or false on a concept, a fill-in on
    /// its key word, else multiple choice.
    static func reviewedFact<R: RandomNumberGenerator>(_ card: Card, pool: [Card], blanks: KeyBlanks, drill: Bool, index: Int, slot: Slot,
                                                       extraWords: [String], defs: [Card], rng: inout R) -> Exercise? {
        if slot == .tf, tfReady(card) { return make(.tf, card: card, extraWords: extraWords, rng: &rng) }
        if slot == .bank || slot == .type {
            let blank = drill ? drillBlank(card, blanks: blanks, typed: slot == .type) : (blanks.word(card) != nil ? blanks.withBlank(card) : nil)
            if let blank {
                let e = slot == .type ? make(.type, card: blank, extraWords: extraWords, rng: &rng) : bank(blank, pool: drill ? [] : pool, rng: &rng)
                if let e { return e }
            }
        }
        return drill ? drillMC(card, pool: pool, blanks: blanks, defs: defs, rng: &rng)
                     : cardMC(card, pool: pool, index: index, extraWords: extraWords, defs: defs, blanks: blanks, rng: &rng)
    }

    /// A definition outside a lesson: the requested kind, else in a class its term typed (Practice first tries
    /// picking the term among other terms), else multiple choice.
    static func reviewedDefinition<R: RandomNumberGenerator>(_ card: Card, _ kind: ExerciseKind, pool: [Card], blanks: KeyBlanks, drill: Bool,
                                                             extraWords: [String], defs: [Card], pickTermFirst: Bool = false, rng: inout R) -> Exercise? {
        if let e = kind == .defMc ? defMC(card, defs: defs, rng: &rng) : termType(card) { return e }
        if drill { return (pickTermFirst ? drillMC(card, pool: pool, blanks: blanks, defs: defs, rng: &rng) : nil) ?? termType(card) }
        return make(.mc, card: card, extraWords: extraWords, defs: defs, rng: &rng)
    }

    /// "Review your misses" (spec 8.6): a normal session from these cards, by their sets' rules.
    public static func fromCards<R: RandomNumberGenerator>(_ cards: [Card], pool: [Card], defs: [Card], drillProjects: Set<String> = [], rng: inout R) -> [Exercise] {
        let extra = ruleCards(cards).flatMap { longWords($0.statement) }
        let pool = ruleCards(pool)
        let blanks = KeyBlanks(pool: pool)
        return cards.enumerated().compactMap { i, c -> Exercise? in
            let drill = drillProjects.contains(c.projectId)
            if c.by != nil { return written(c, step: c.hasChoices ? .choice(cardId: c.id) : nil, rng: &rng) }
            if RememberInbox.isFact(c) { return fact(c) }
            if c.isPicture { return picture(c) }
            if c.isQuote { return make(.qBank3, card: c, extraWords: extra, rng: &rng) }
            if c.isDefinition {
                return reviewedDefinition(c, i % 2 == 1 ? .termType : .defMc, pool: pool, blanks: blanks, drill: drill, extraWords: extra, defs: defs, rng: &rng)
            }
            // Mostly multiple choice, a fill-in on a key word, a true or false on a concept card (spec 13.8).
            return reviewedFact(c, pool: pool, blanks: blanks, drill: drill, index: i, slot: i % 4 == 1 ? .bank : i % 4 == 3 ? .tf : .m,
                                extraWords: extra, defs: defs, rng: &rng)
        }
    }

    /// The idea an explain names (spec 13.8): a term, a concept that is more than the lesson title, the
    /// sentence itself when short, its key word, or the lesson title.
    static func explainTopic(_ c: Card, lessonTitle: String, keyWord: String?) -> String {
        if let t = c.term, !t.isEmpty { return t }
        if let concept = c.concept?.trimmingCharacters(in: .whitespaces), !concept.isEmpty, concept != lessonTitle { return concept }
        if spaceCount(c.statement) <= 20 {
            var t = c.statement
            while let l = t.last, l == "." || l.isWhitespace { t.removeLast() }
            return "\u{201C}\(t)\u{201D}"
        }
        if let k = keyWord, spaceCount(k) <= 3 { return k }
        return lessonTitle
    }

    // MARK: Whole-page questions (spec 13.7)

    public enum PageForm: String, CaseIterable {
        case gist, odd
        var prompt: String {
            switch self {
            case .gist: return "These lines come from one page. Which idea goes with them?"
            case .odd: return "Three of these belong together. Which one doesn't?"
            }
        }
    }

    static let mcForms = ["concept", "gist", "odd"]

    /// Word count on whitespace, as on web.
    static func spaceCount(_ s: String) -> Int { s.split(whereSeparator: \.isWhitespace).count }

    static func takesPart(_ c: Card) -> Bool {
        c.kind == "fact" && (c.term ?? "").isEmpty && (4...25).contains(spaceCount(c.statement))
    }

    public static func pageMates(_ c: Card, pool: [Card]) -> [Card] {
        guard let page = c.pageId, takesPart(c) else { return [] }
        var seen: Set<String> = [AnswerChecker.normalize(c.statement)]
        return pool.filter { o in
            guard o.id != c.id, o.pageId == page, takesPart(o) else { return false }
            return seen.insert(AnswerChecker.normalize(o.statement)).inserted
        }
    }

    /// Statements from other pages: other lessons first, then closest in word count, then pool order.
    static func outsiders(_ c: Card, pool: [Card], target: Int, count: Int) -> [String] {
        var taken = Set(pool.filter { c.pageId != nil && $0.pageId == c.pageId }.map { AnswerChecker.normalize($0.statement) })
        taken.insert(AnswerChecker.normalize(c.statement))
        let cands = pool.enumerated()
            .filter { takesPart($0.element) && (c.pageId == nil || $0.element.pageId != c.pageId) }
            .sorted { a, b in
                let la = a.element.lessonId == c.lessonId ? 1 : 0, lb = b.element.lessonId == c.lessonId ? 1 : 0
                if la != lb { return la < lb }
                let da = abs(spaceCount(a.element.statement) - target), db = abs(spaceCount(b.element.statement) - target)
                return da != db ? da < db : a.offset < b.offset
            }
        var out: [String] = []
        for (_, o) in cands where out.count < count {
            if taken.insert(AnswerChecker.normalize(o.statement)).inserted { out.append(o.statement) }
        }
        return out
    }

    /// The page card sharing the most content words with the rest of the page; ties go to the earlier card.
    static func keyCard(_ set: [Card]) -> Card {
        let stems = set.map { Set(TextKit.tokens($0.statement)) }
        var best = 0, bestScore = -1
        for i in set.indices {
            var score = 0
            for s in stems[i] { for j in set.indices where j != i && stems[j].contains(s) { score += 1 } }
            if score > bestScore { best = i; bestScore = score }
        }
        return set[best]
    }

    public static func pageMC<R: RandomNumberGenerator>(_ c: Card, pool: [Card], form: PageForm, rng: inout R) -> Exercise? {
        let mates = pageMates(c, pool: pool)
        var e = Exercise(kind: .mc, cardIds: [c.id])
        e.form = form.rawValue
        e.body = form.prompt
        switch form {
        case .odd:
            guard mates.count >= 2 else { return nil }
            let own = [c, mates[0], mates[1]].map(\.statement)
            let mean = Int((Double(own.map(spaceCount).reduce(0, +)) / 3).rounded())
            guard let odd = outsiders(c, pool: pool, target: mean, count: 1).first else { return nil }
            e.answer = odd
            e.options = (own + [odd]).shuffled(using: &rng)
        case .gist:
            guard mates.count >= 2 else { return nil }
            let set = [c] + mates
            let key = keyCard(set)
            let wrong = outsiders(c, pool: pool, target: spaceCount(key.statement), count: 3)
            guard wrong.count == 3 else { return nil }
            e.context = set.filter { $0.id != key.id }.prefix(2).map(\.statement)
            e.answer = key.statement
            e.options = ([key.statement] + wrong).shuffled(using: &rng)
        }
        return e
    }

    /// The k-th mc slot of a lesson: forms cycle from k and the first one that works wins, unused cards first.
    /// A gist or odd question is asked once per page, a mate question once per card.
    static func mixedMC<R: RandomNumberGenerator>(k: Int, picker: Picker, pool: [Card], asked: inout Set<String>,
                                                  extraWords: [String], defs: [Card], rng: inout R) -> (Card, Exercise)? {
        for unusedOnly in [true, false] {
            let cands = picker.order.filter { (picker.uses[$0.id] ?? 0) < (unusedOnly ? 1 : 2) }
            for i in 0..<mcForms.count {
                let name = mcForms[(k + i) % mcForms.count]
                guard let form = PageForm(rawValue: name) else {
                    if let c = cands.first(where: \.isConcept) {
                        var e = make(.mc, card: c, extraWords: extraWords, defs: defs, rng: &rng)
                        e.form = "concept"
                        return (c, e)
                    }
                    continue
                }
                for c in cands {
                    let key = "\(name):\(c.pageId ?? "")"
                    if !asked.contains(key), let e = pageMC(c, pool: pool, form: form, rng: &rng) {
                        asked.insert(key)
                        return (c, e)
                    }
                }
            }
        }
        return nil
    }

    /// One card's mc outside a lesson: its concept question, else a page form, else a plain mc.
    static func cardMC<R: RandomNumberGenerator>(_ c: Card, pool: [Card], index: Int, extraWords: [String], defs: [Card] = [], blanks: KeyBlanks? = nil, rng: inout R) -> Exercise {
        if c.isConcept {
            var e = make(.mc, card: c, extraWords: extraWords, defs: defs, rng: &rng)
            e.form = "concept"
            return e
        }
        for i in 0..<PageForm.allCases.count {
            if let e = pageMC(c, pool: pool, form: PageForm.allCases[(index + i) % PageForm.allCases.count], rng: &rng) { return e }
        }
        if let blanks, blanks.word(c) != nil, !c.isDefinition {
            let fc = blanks.withBlank(c)
            if (fc.distractors ?? []).count >= 3 { return make(.mc, card: fc, extraWords: extraWords, defs: defs, rng: &rng) }
        }
        return make(.mc, card: c, extraWords: extraWords, defs: defs, rng: &rng)
    }

    /// Everyday words that are never the point of a sentence, so they are never blanked.
    static let plainWords: Set<String> = Set("want wants wanted take takes make makes made feel feels seem seems part good best better big new way ways self life thing things people person time times every little great really need needs needed give gives get gets go goes come comes look looks know knows keep keeps start starts find finds help helps tell tells talk talks show shows long much many most more first last next same other others another instead about rather without within never always often".split(separator: " ").map(String.init))

    /// Key words for fill-ins (spec 13.8), as on the web (`keyBlanks`): a definition's term, or a word whose stem
    /// is on 2 or more fact cards of the pool but no more than 30% of them, 5+ letters, not an everyday word or
    /// a verb, said once in its sentence, and never part of a code name ("packages" in install.packages()).
    public struct KeyBlanks {
        var cardsWith: [String: Int] = [:]
        var most = 2
        var keyWords: [(stem: String, word: String)] = []

        public init(pool: [Card]) {
            var facts = 0
            for c in pool where c.kind == "fact" {
                facts += 1
                for st in Set(WebText.tokens(c.statement).map(\.stem)) { cardsWith[st, default: 0] += 1 }
            }
            most = max(2, Int((Double(facts) * 0.3).rounded(.down)))
            var seen = Set<String>()
            for c in pool where c.kind == "fact" {
                for t in WebText.tokens(c.statement) where !seen.contains(t.stem) && isKey(t.stem, t.surface) && !CodeNotes.onlyInCode(c.statement, t.surface) {
                    seen.insert(t.stem)
                    keyWords.append((t.stem, t.surface.lowercased()))
                }
            }
        }

        func isKey(_ stem: String?, _ surface: String) -> Bool {
            guard let stem else { return false }
            let n = cardsWith[stem] ?? 0
            return n >= 2 && n <= most && surface.utf16.count >= 5 && !SessionBuilder.plainWords.contains(surface.lowercased())
                && !LessonBuilder.isClozeVerb(surface)
        }

        /// The card's own blank when it is a key word (or code), else the statement's key word on the most cards (then the longest).
        public func word(_ c: Card) -> String? {
            if c.isDefinition { return c.term }
            guard c.kind == "fact" else { return nil }
            let toks = WebText.tokens(c.statement)
            var own: [String: Int] = [:]
            for t in toks { own[t.stem, default: 0] += 1 }
            let once: (String) -> Bool = { own[$0] == 1 }
            if let cz = SessionBuilder.clozeOf(c), !CodeNotes.onlyInCode(c.statement, cz) {
                let parts = WebText.tokens(cz)
                if (CodeNotes.isCode(cz) || parts.contains { isKey($0.stem, cz) }) && parts.allSatisfy({ once($0.stem) }) { return cz }
            }
            var best: (word: String, n: Int)?
            for t in toks where isKey(t.stem, t.surface) && once(t.stem) && LessonBuilder.containsTerm(c.statement, t.surface) && !CodeNotes.onlyInCode(c.statement, t.surface) {
                // Shared by more cards first, then the longer (more specific) word.
                let n = (cardsWith[t.stem] ?? 0) * 100 + t.surface.utf16.count
                if best == nil || n > best!.n { best = (t.surface, n) }
            }
            return best?.word
        }

        /// Other key words: never the same stem or a word already in the sentence; same shape, then closest length.
        public func wrong(_ c: Card, word: String, count: Int) -> [String] {
            let w = word.lowercased()
            let shape = LessonBuilder.shapeClass(w)
            let own = WebText.tokens(w).first?.stem
            let len = w.utf16.count
            return keyWords.filter { $0.stem != own && !LessonBuilder.containsTerm(c.statement, $0.word) }.map(\.word)
                .sorted { a, b in
                    let sa = LessonBuilder.shapeClass(a) == shape, sb = LessonBuilder.shapeClass(b) == shape
                    if sa != sb { return sa }
                    let da = abs(a.utf16.count - len), db = abs(b.utf16.count - len)
                    return da != db ? da < db : WebText.localeLess(a, b)
                }
                .prefix(count).map { $0 }
        }

        /// The card with its blank on its key word, and wrong answers that are other key words of the same shape.
        public func withBlank(_ c: Card) -> Card {
            guard !c.isDefinition, let w = word(c) else { return c }
            let own = w == SessionBuilder.clozeOf(c) ? (c.distractors ?? []).filter { TextKit.wordCount($0) == 1 && !LessonBuilder.containsTerm(c.statement, $0) } : []
            var picks: [String] = []
            for d in wrong(c, word: w, count: 3) + own where picks.count < 3 && !picks.contains(d) { picks.append(d) }
            var out = c
            out.cloze = w; out.question = nil; out.answer = nil; out.distractors = picks; out.falseStatement = nil
            return out
        }
    }

    /// Exercises built from concept cards, for the `concepts` prop of `session_start` (spec 13.4).
    public static func conceptCount(_ exercises: [Exercise], cards: [Card]) -> Int {
        let ids = Set(cards.filter(\.isConcept).map(\.id))
        return exercises.filter { $0.cardIds.contains(where: ids.contains) }.count
    }

    static func picture(_ c: Card) -> Exercise {
        var e = Exercise(kind: .picture, cardIds: [c.id])
        e.pageId = c.pageId
        e.body = c.question ?? "What does this page show?"
        e.answer = c.statement
        return e
    }

    /// Picture exercises go at random positions after the first.
    static func insertPictures<R: RandomNumberGenerator>(_ out: [Exercise], _ pics: [Card], rng: inout R) -> [Exercise] {
        var res = out
        for c in pics {
            if res.isEmpty { res.append(picture(c)); continue }
            res.insert(picture(c), at: 1 + Int.random(in: 0..<res.count, using: &rng))
        }
        return res
    }

    /// `recall`: cards studied since proof of recall began (spec 36), asked from memory where a typed form
    /// exists: a definition as "type the term", a fact as its key word typed into a blank. Cards of the sets
    /// in `drillProjects` follow the drill rules (spec 38).
    public static func practice<R: RandomNumberGenerator>(cards: [Card], profile: Profile, recall: Set<String> = [], drillProjects: Set<String> = [],
                                                          now: Date = Date(), rng: inout R) -> [Exercise] {
        let dueAll = cards.filter { isDue($0, now: now) }.sorted { $0.srs.dueDate < $1.srs.dueDate }
        let duePictures = dueAll.filter(\.isPicture)
        let due = dueAll.filter { !$0.isPicture }
        if due.isEmpty { return duePictures.prefix(12).map(picture) }
        let nPictures = min(PictureCards.maxPerSession, duePictures.count)
        let size = 12 - nPictures
        // Interleave across projects.
        var buckets: [String: [Card]] = [:]
        var order: [String] = []
        for c in due { if buckets[c.projectId] == nil { order.append(c.projectId) }; buckets[c.projectId, default: []].append(c) }
        var queue: [Card] = []
        while buckets.values.contains(where: { !$0.isEmpty }) {
            for p in order { if let c = buckets[p]?.first { queue.append(c); buckets[p]!.removeFirst() } }
        }
        let factPool = ruleCards(cards).filter { !$0.isPicture }
        let extra = factPool.flatMap { longWords($0.statement) }
        let defs = factPool.filter(\.isDefinition)
        let blanks = KeyBlanks(pool: factPool)
        var out: [Exercise] = []
        // A card with nothing to ask under its set's rules is skipped and the next due card takes its place.
        // Each due card at most twice, all of them once first (the web's card picker).
        var asked = Set<String>()
        for c in queue + queue where out.count < size {
            let drill = drillProjects.contains(c.projectId)
            if c.by != nil || RememberInbox.isFact(c) {
                // A written question, or a fact looked up, is asked once, alone (spec 54): what is due, from every
                // book in turn.
                if asked.insert(c.id).inserted, let e = written(c, rng: &rng) ?? fact(c) { out.append(e) }
                continue
            }
            if c.isQuote {
                out.append(make(Bool.random(using: &rng) ? .qBank3 : .qLetters, card: c, extraWords: extra, rng: &rng))
                continue
            }
            if c.isDefinition {
                let kind: ExerciseKind = recall.contains(c.id) ? .termType : (out.isEmpty || Double.random(in: 0..<1, using: &rng) < 0.5 ? .defMc : .termType)
                if let e = reviewedDefinition(c, kind, pool: factPool, blanks: blanks, drill: drill, extraWords: extra, defs: defs, pickTermFirst: true, rng: &rng) {
                    out.append(e)
                }
                continue
            }
            let slot: Slot
            if recall.contains(c.id) {
                // Proof lane: the key word typed from memory, or a plain question when the card has none (web parity).
                slot = .type
            } else {
                // Mostly multiple choice, some fill-ins on key words, a few true or false (spec 13.8).
                let r = out.isEmpty ? 0 : Double.random(in: 0..<1, using: &rng)
                slot = r >= 0.85 && tfReady(c) ? .tf : r >= 0.65 ? .bank : .m
            }
            if let e = reviewedFact(c, pool: factPool, blanks: blanks, drill: drill, index: out.count, slot: slot, extraWords: extra, defs: defs, rng: &rng) {
                out.append(e)
            }
        }
        return insertPictures(out, Array(duePictures.prefix(nPictures)), rng: &rng)
    }

    public static func nextReview(_ cards: [Card]) -> Date? {
        cards.filter { $0.srs.state != "new" && $0.bad != true }.map(\.srs.dueDate).min()
    }

    // MARK: Exercise construction

    /// The card's blank when its statement says it as a whole word (web clozeOf).
    static func clozeOf(_ c: Card) -> String? {
        guard let cz = c.cloze, !cz.isEmpty, LessonBuilder.containsTerm(c.statement, cz) else { return nil }
        return cz
    }

    /// A blank's answer as a choice: lowercase when the sentence starts with it, so the choice never tells
    /// where the blank is (web displayTerm). Code and names with inner capitals keep their spelling.
    static func displayTerm(_ c: Card, _ term: String) -> String {
        let t = term as NSString
        if CodeNotes.isCode(term) || (t.length > 1 && t.substring(from: 1).range(of: #"\p{Lu}"#, options: .regularExpression) != nil) { return term }
        let s = c.statement.replacingOccurrences(of: #"^["\x{201C}'(]+"#, with: "", options: .regularExpression)
        return s.utf16.starts(with: term.utf16) && t.length > 1 && term != term.uppercased() ? term.lowercased() : term
    }

    /// The answer a fact asks for (web factAnswer).
    static func factAnswer(_ c: Card) -> String {
        if let a = c.answer?.trimmingCharacters(in: .whitespacesAndNewlines), !a.isEmpty { return a }
        if let cz = clozeOf(c) { return displayTerm(c, cz) }
        return c.statement
    }

    /// Distinct by the web's normalized answer, leaving out `exclude`.
    static func uniqNorm(_ xs: [String], exclude: [String] = []) -> [String] {
        var seen = Set(exclude.map(Shown.normalizeAnswer))
        var out: [String] = []
        for x in xs {
            let k = Shown.normalizeAnswer(x)
            if k.isEmpty || !seen.insert(k).inserted { continue }
            out.append(x)
        }
        return out
    }

    static func blanked(_ c: Card) -> String {
        guard let cz = c.cloze, !cz.isEmpty else { return c.question ?? c.statement }
        // The web's whole-word rule (not a regex \b), so a running time such as "O(n)" is blanked too.
        let b = WebText.replaceTerm(c.statement, cz, "____")
        return b == c.statement ? (c.question ?? c.statement) : b
    }

    /// A definition card whose answer is its term asks for the term (spec 10.10), never "What is <term>?". The
    /// definition reads mid-sentence ("a lower bound ...", acronyms keep their case), and code asks "Which code ...?".
    static func prompt(_ c: Card) -> String {
        if c.isDefinition, let term = c.term, let def = c.definition, Shown.normalizeAnswer(factAnswer(c)) == Shown.normalizeAnswer(term) {
            let d = def.replacingOccurrences(of: #"[.\s]+$"#, with: "", options: .regularExpression)
            let lower = d.range(of: #"^[A-Z](?:[a-z]|\s)"#, options: .regularExpression) != nil ? WebText.lowerFirstUnit(d) : d
            if CodeNotes.isCode(term) {
                return lower.range(of: #"^(the|a|an)\s"#, options: [.regularExpression, .caseInsensitive]) != nil ? "Which code is \(lower)?" : "Which code \(lower)?"
            }
            return "Which term means: \(lower)?"
        }
        if let q = c.question?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty { return q }
        return blanked(c)
    }

    /// Multiple choice with the card's own wrong answers only (2 or 3), never padded from other cards (web
    /// genMC with an empty pool): a class blank's choices all read like the answer.
    static func ownMC<R: RandomNumberGenerator>(_ c: Card, rng: inout R) -> Exercise { genMC(c, pool: [], rng: &rng) }

    /// Multiple choice (web genMC): the card's own wrong answers, filled to three from other facts' answers in
    /// `pool`, closest in length first.
    static func genMC<R: RandomNumberGenerator>(_ c: Card, pool: [Card], rng: inout R) -> Exercise {
        let answer = factAnswer(c)
        var wrong = Array(uniqNorm(c.distractors ?? [], exclude: [answer]).prefix(3))
        if wrong.count < 3 { wrong = Array(uniqNorm(wrong + otherAnswers(c, pool: pool, want: 6), exclude: [answer]).prefix(3)) }
        var e = Exercise(kind: .mc, cardIds: [c.id])
        e.attribution = c.attribution
        e.body = prompt(c)
        e.answer = answer
        e.options = ([answer] + wrong).shuffled(using: &rng)
        return e
    }

    /// Other facts' answers that the statement doesn't contain, closest in length first (web otherAnswers).
    static func otherAnswers(_ c: Card, pool: [Card], want: Int) -> [String] {
        let mine = factAnswer(c)
        let target = (mine as NSString).length
        let cands = pool.filter { $0.id != c.id && $0.kind == "fact" }.map(factAnswer)
            .filter { !$0.isEmpty && !WebText.containsTerm(c.statement, $0) }
            .enumerated()
            .sorted { (abs(($0.element as NSString).length - target), $0.offset) < (abs(($1.element as NSString).length - target), $1.offset) }
            .map(\.element)
        return Array(uniqNorm(cands, exclude: [mine]).prefix(want))
    }

    /// Pick the definition for a term: other definitions as wrong answers, same lesson first; nil with fewer than two.
    static func defMC<R: RandomNumberGenerator>(_ c: Card, defs: [Card], rng: inout R) -> Exercise? {
        guard c.isDefinition, let term = c.term, let definition = c.definition else { return nil }
        let others = defs.filter { $0.id != c.id && $0.term?.lowercased() != term.lowercased() }
        // Deterministic order: same lesson first, then the rest.
        let ranked = uniqNorm((others.filter { $0.lessonId == c.lessonId } + others.filter { $0.lessonId != c.lessonId }).map { $0.definition! }, exclude: [definition])
        guard ranked.count >= 2 else { return nil }
        var e = Exercise(kind: .defMc, cardIds: [c.id])
        e.attribution = c.attribution
        e.body = term
        e.answer = definition
        e.options = ([definition] + ranked.prefix(3)).shuffled(using: &rng)
        return e
    }

    /// Type the term from its definition. `hintAtArguments`: a call such as head(df) says which argument it
    /// takes ("Use df inside the parentheses."), since the definition alone cannot (web genTermType).
    static func termType(_ c: Card, hintAtArguments: Bool = false) -> Exercise? {
        guard c.isDefinition, let term = c.term, let definition = c.definition else { return nil }
        var e = Exercise(kind: .termType, cardIds: [c.id])
        e.attribution = c.attribution
        e.body = definition
        e.answer = term
        let ns = term as NSString
        if hintAtArguments, let m = termArgs.firstMatch(in: term, range: NSRange(location: 0, length: ns.length)) {
            let args = ns.substring(with: m.range(at: 1))
            if !args.isEmpty && !definition.contains(args) {
                e.body = definition.replacingOccurrences(of: #"[.\s]+$"#, with: "", options: .regularExpression) + ". Use \(args) inside the parentheses."
            }
        }
        return e
    }
    static let termArgs = try! NSRegularExpression(pattern: #"^[A-Za-z0-9_.]+\(([^()]+)\)$"#)

    /// Fill in the blank from a few choices that read like the answer (web genBank): the card's own wrong
    /// answers and other cards' terms and blanks in `pool`, code only for code, closest in length first. Nil
    /// when there is nothing to choose between.
    static func bank<R: RandomNumberGenerator>(_ c: Card, pool: [Card], rng: inout R) -> Exercise? {
        guard let cz = clozeOf(c), let r = WebText.findTerm(c.statement, cz) else { return nil }
        let answer = displayTerm(c, cz)
        let code = CodeNotes.isCode(answer)
        let normalize: (String) -> String = code ? CodeNotes.normalizeCode : Shown.normalizeAnswer
        let others = pool.filter { $0.id != c.id && $0.kind == "fact" }.compactMap { o -> String? in
            guard let t = o.term ?? clozeOf(o), !t.isEmpty else { return nil }
            return displayTerm(o, t)
        }
        let words = TextKit.wordCount(answer), len = (answer as NSString).length
        let candidates = ((c.distractors ?? []) + others).enumerated()
            .filter { CodeNotes.isCode($0.element) == code && (code || TextKit.wordCount($0.element) <= max(2, words))
                && !WebText.containsTerm(c.statement, $0.element, caseSensitive: code) }
            .sorted { (abs(($0.element as NSString).length - len), $0.offset) < (abs(($1.element as NSString).length - len), $1.offset) }
            .map(\.element)
        var seen: Set<String> = [normalize(answer), ""]
        var extra: [String] = []
        for w in candidates where extra.count < 3 && seen.insert(normalize(w)).inserted { extra.append(w) }
        guard !extra.isEmpty else { return nil }
        var e = Exercise(kind: .bank, cardIds: [c.id])
        e.attribution = c.attribution
        let ns = c.statement as NSString
        var segs: [Segment] = ns.substring(to: r.location).split(whereSeparator: \.isWhitespace).map { .text(String($0)) }
        let rest = ns.substring(from: r.location + r.length)
        let suffix = String(rest.prefix { !$0.isWhitespace })
        segs.append(.blank(0, suffix: suffix))
        segs += rest.dropFirst(suffix.count).split(whereSeparator: \.isWhitespace).map { .text(String($0)) }
        e.segments = segs
        // The answer as the web gives it: "criticism" for a sentence that opens "Criticism is ...".
        e.blanks = [answer]
        e.answer = answer
        e.options = ([answer] + extra).shuffled(using: &rng)
        return e
    }

    static func longWords(_ s: String) -> [String] {
        TextKit.words(s).map { $0.trimmingCharacters(in: CharacterSet.punctuationCharacters) }
            .filter { $0.count >= 4 && !TextKit.isStop($0.lowercased()) && $0.allSatisfy { $0.isLetter || $0 == "'" || $0 == "\u{2019}" } }
    }

    static func make<R: RandomNumberGenerator>(_ requested: ExerciseKind, card c: Card, extraWords: [String], defs: [Card] = [], rng: inout R) -> Exercise {
        if c.isPicture { return picture(c) }
        var kind = requested
        if kind == .picture || kind == .teach || kind == .ask { kind = .mc }
        if (kind == .defMc || kind == .termType) && !c.isDefinition { kind = kind == .defMc ? .mc : .type }
        if c.isQuote, !kind.isQuote { kind = .qBank1 }
        if !c.isQuote, kind.isQuote { kind = .mc }
        var e = Exercise(kind: kind, cardIds: [c.id])
        e.attribution = c.attribution
        let distractors = c.distractors ?? []
        let hasCloze = !(c.cloze ?? "").isEmpty && c.statement.range(of: c.cloze!, options: .caseInsensitive) != nil

        switch kind {
        case .mc:
            if distractors.count >= 3, let a = c.answer ?? c.cloze {
                e.body = prompt(c)
                e.answer = a
                e.options = ([a] + distractors.prefix(3)).shuffled(using: &rng)
            } else { return make(.tf, card: c, extraWords: extraWords, rng: &rng) }
        case .tf:
            // A concept card pairs its question with the right answer or a wrong one (spec 13.4).
            if c.isConcept, let wrong = distractors.first {
                func pair(_ a: String) -> String {
                    var t = a
                    while let l = t.last, l == "." || l.isWhitespace { t.removeLast() }
                    return "\(c.question!) \(t)."
                }
                let truth = Bool.random(using: &rng)
                e.tfIsTrue = truth
                e.body = pair(truth ? c.answer! : wrong)
                e.answer = truth ? "True" : "False"
                e.hint = pair(c.answer!)
                e.options = ["True", "False"]
                break
            }
            let showTrue = c.falseStatement == nil || Bool.random(using: &rng)
            e.tfIsTrue = showTrue
            e.body = showTrue ? c.statement : c.falseStatement!
            e.answer = showTrue ? "True" : "False"
            e.hint = c.statement
            e.options = ["True", "False"]
        case .bank:
            // Only the card's own wrong answers here; sessions pass other cards' terms through `bank(_:pool:rng:)`.
            return bank(c, pool: [], rng: &rng) ?? make(.mc, card: c, extraWords: extraWords, defs: defs, rng: &rng)
        case .type:
            if let a = c.answer, let q = c.question, TextKit.wordCount(a) <= 3, q != c.statement {
                e.body = c.isDefinition ? prompt(c) : q; e.answer = a
            } else if hasCloze {
                e.body = blanked(c); e.answer = c.cloze!
            } else {
                e.body = c.question ?? c.statement; e.answer = c.answer ?? c.statement
            }
        case .flash:
            e.body = prompt(c)
            e.answer = c.answer ?? c.cloze ?? c.statement
        case .apply:
            e.body = c.statement
            e.answer = c.statement
        case .defMc:
            return defMC(c, defs: defs, rng: &rng) ?? make(.mc, card: c, extraWords: extraWords, defs: defs, rng: &rng)
        case .termType:
            return termType(c)!
        case .explain:
            let topic = c.term ?? ""
            e.hint = topic
            e.body = topic.isEmpty ? "" : "Explain \(topic) in your own words like you're teaching a friend."
            e.answer = c.statement
        case .match, .picture, .teach, .ask:
            break
        case .qBank1, .qBank3:
            let targets = blankTargets(c.statement, count: kind == .qBank3 ? 3 : 1)
            if targets.isEmpty { return make(.qLetters, card: c, extraWords: extraWords, rng: &rng) }
            if kind == .qBank3 && targets.count < 3 { return make(.qBank1, card: c, extraWords: extraWords, rng: &rng) }
            let (segs, blanks) = segmentize(c.statement, targets: targets)
            e.segments = segs; e.blanks = blanks
            e.answer = c.statement
            let need = kind == .qBank3 ? 2 : 3
            var opts = blanks
            let lowered = Set(TextKit.rawWords(c.statement))
            for w in extraWords.shuffled(using: &rng) where opts.count < blanks.count + need {
                if !lowered.contains(w.lowercased()) && !opts.contains(where: { $0.lowercased() == w.lowercased() }) { opts.append(w.lowercased()) }
            }
            for w in longWords(c.statement) where opts.count < blanks.count + need && !opts.contains(where: { $0.lowercased() == w.lowercased() }) { opts.append(w) }
            e.options = opts.shuffled(using: &rng)
        case .qOrder:
            let ch = chunks(c.statement)
            if ch.count < 3 { return make(.qBank1, card: c, extraWords: extraWords, rng: &rng) }
            e.chunks = ch
            var shuffled = ch.shuffled(using: &rng)
            var tries = 0
            while shuffled == ch && tries < 8 { shuffled.shuffle(using: &rng); tries += 1 }
            e.options = shuffled
            e.answer = c.statement
        case .qLetters:
            e.hint = letterHint(c.statement)
            e.answer = c.statement
        case .qRecall:
            let ws = TextKit.words(c.statement)
            e.hint = ws.prefix(2).joined(separator: " ") + " \u{2026}"
            e.answer = c.statement
        }
        return e
    }

    /// `fullDefinitions`: a class shows each definition whole (spec 38); otherwise clues are cut at 70 characters
    /// by the web's rule, which never trims the blank's own punctuation.
    static func makeMatch<R: RandomNumberGenerator>(_ cards: [Card], fullDefinitions: Bool = false, rng: inout R) -> Exercise {
        var e = Exercise(kind: .match, cardIds: cards.map(\.id))
        let allDefs = cards.allSatisfy(\.isDefinition)
        e.pairs = cards.map { c in
            allDefs ? MatchPair(cardId: c.id, term: c.term!, statement: fullDefinitions ? c.definition! : WebText.truncate(c.definition!, 70))
                    : MatchPair(cardId: c.id, term: clozeOf(c).map { displayTerm(c, $0) } ?? "", statement: WebText.truncate(blanked(c), 70))
        }
        e.options = e.pairs.map(\.term).shuffled(using: &rng)
        e.chunks = e.pairs.map(\.statement).shuffled(using: &rng)
        return e
    }

    /// Longest non-stopword words, in order of appearance.
    public static func blankTargets(_ text: String, count: Int) -> [String] {
        let ws = TextKit.words(text).map { $0.trimmingCharacters(in: CharacterSet.punctuationCharacters) }
        var seen = Set<String>()
        let candidates = ws.enumerated().filter { _, w in
            w.count >= 3 && !TextKit.isStop(w.lowercased()) && w.allSatisfy { $0.isLetter || $0 == "'" || $0 == "\u{2019}" }
        }.filter { seen.insert($0.element.lowercased()).inserted }
        let chosen = candidates.sorted { $0.element.count > $1.element.count || ($0.element.count == $1.element.count && $0.offset < $1.offset) }.prefix(count)
        return chosen.sorted { $0.offset < $1.offset }.map(\.element)
    }

    /// Splits text into word segments with blanks for each target (first occurrence, in order).
    public static func segmentize(_ text: String, targets: [String]) -> ([Segment], [String]) {
        var ranges: [(Range<String.Index>, String)] = []
        var searchFrom = text.startIndex
        for t in targets {
            let pattern = "\\b" + NSRegularExpression.escapedPattern(for: t) + "\\b"
            if let r = text.range(of: pattern, options: [.regularExpression, .caseInsensitive], range: searchFrom..<text.endIndex) {
                ranges.append((r, String(text[r]))); searchFrom = r.upperBound
            } else if let r = text.range(of: pattern, options: [.regularExpression, .caseInsensitive]), !ranges.contains(where: { $0.0.overlaps(r) }) {
                ranges.append((r, String(text[r])))
            }
        }
        ranges.sort { $0.0.lowerBound < $1.0.lowerBound }
        var segs: [Segment] = []
        var blanks: [String] = []
        var cursor = text.startIndex
        func pushText(_ s: Substring) {
            for w in s.split(whereSeparator: { $0.isWhitespace }) { segs.append(.text(String(w))) }
        }
        for (r, word) in ranges {
            pushText(text[cursor..<r.lowerBound])
            var suffixEnd = r.upperBound
            while suffixEnd < text.endIndex, !text[suffixEnd].isWhitespace { suffixEnd = text.index(after: suffixEnd) }
            segs.append(.blank(blanks.count, suffix: String(text[r.upperBound..<suffixEnd])))
            blanks.append(word)
            cursor = suffixEnd
        }
        pushText(text[cursor...])
        return (segs, blanks)
    }

    /// 3..5 chunks split at punctuation or about 6 words.
    public static func chunks(_ text: String) -> [String] {
        let ws = TextKit.words(text)
        guard ws.count >= 3 else { return ws }
        var parts: [[String]] = [[]]
        for w in ws {
            parts[parts.count - 1].append(w)
            if let l = w.last, ",;:.?!".contains(l) { parts.append([]) }
        }
        parts = parts.filter { !$0.isEmpty }
        var split: [[String]] = []
        for p in parts {
            if p.count > 7 {
                let n = Int((Double(p.count) / 6).rounded(.up))
                let size = Int((Double(p.count) / Double(n)).rounded(.up))
                var i = 0
                while i < p.count { split.append(Array(p[i..<min(p.count, i + size)])); i += size }
            } else { split.append(p) }
        }
        while split.count > 5 {
            // Merge the smallest adjacent pair.
            var best = 0, bestSize = Int.max
            for i in 0..<(split.count - 1) where split[i].count + split[i + 1].count < bestSize { best = i; bestSize = split[i].count + split[i + 1].count }
            split[best] += split[best + 1]; split.remove(at: best + 1)
        }
        if split.count < 3 {
            let n = 3
            let size = Int((Double(ws.count) / Double(n)).rounded(.up))
            split = stride(from: 0, to: ws.count, by: size).map { Array(ws[$0..<min(ws.count, $0 + size)]) }
        }
        return split.map { $0.joined(separator: " ") }
    }

    /// "A__ f___ c__ c________," style hint.
    public static func letterHint(_ text: String) -> String {
        TextKit.words(text).map { w in
            var out = ""
            var first = true
            for ch in w {
                if ch.isLetter || ch.isNumber {
                    out.append(first ? ch : "_"); first = false
                } else { out.append(ch) }
            }
            return out
        }.joined(separator: " ")
    }
}

// MARK: - Session state (re-queue mistakes, spec 5.2)

public struct SessionState {
    public private(set) var queue: [Exercise]
    public private(set) var index = 0
    /// The questions of this drill; a step that teaches is not one.
    public private(set) var total: Int
    public private(set) var correct = 0
    public private(set) var mistakes = 0
    public private(set) var combo = 0
    public private(set) var bestCombo = 0
    public private(set) var firstAttemptCorrect = 0
    public private(set) var applies = 0
    /// XP from memory (spec 27): first answers typed right, unhelped.
    public private(set) var xp = 0
    /// Cards answered in this session, or whose source page was opened: a later typed answer for one of them was helped.
    public private(set) var seen: Set<String> = []
    public private(set) var grades: [String: Grade] = [:]
    /// First attempt per exercise, for practice test scoring.
    public private(set) var log: [(cardIds: [String], passed: Bool)] = []
    /// Questions asked without choices, each counted the first time, and those answered with no help and at
    /// least half right (spec 54): "From memory: 4 of 6".
    public private(set) var asked = 0
    public private(set) var fromMemory = 0
    /// Practice tests do not re-queue mistakes (spec 8.6).
    public let requeue: Bool

    public init(exercises: [Exercise], requeue: Bool = true) {
        queue = exercises
        total = exercises.filter { $0.kind != .teach }.count
        self.requeue = requeue
    }

    public var current: Exercise? { index < queue.count ? queue[index] : nil }
    public var isFinished: Bool { index >= queue.count }
    public var progress: Double { total == 0 ? 1 : Double(correct) / Double(total) }
    public var accuracy: Double { total == 0 ? 1 : Double(firstAttemptCorrect) / Double(total) }

    /// Records an answer for the current exercise. Returns grades for cards graded for the first time.
    @discardableResult
    public mutating func submit(_ result: CheckResult, seconds: Double = 10, flashGrade: Grade? = nil, help: StudyHelp = .none) -> [String: Grade] {
        guard let ex = current, ex.kind != .teach else { return [:] }
        if ex.kind == .ask, !ex.isRetry {
            asked += 1
            if result.passes && help == .none { fromMemory += 1 }
        }
        if !ex.isRetry { log.append((ex.cardIds, result.passes)) }
        xp += MemoryXP.point(ex, result: result, seen: seen)
        seen.formUnion(ex.cardIds)
        if result.passes {
            correct += 1
            combo += 1
            bestCombo = max(bestCombo, combo)
            if !ex.isRetry { firstAttemptCorrect += 1 }
            if ex.kind == .apply { applies += 1 }
        } else if !requeue {
            // Practice test: a miss still moves the test forward.
            correct += 1
            mistakes += 1
            combo = 0
        } else {
            mistakes += 1
            combo = 0
            var retry = ex
            retry.id = IDGen.make()
            retry.isRetry = true
            // A missed open question comes back with its choices when it has them (spec 54).
            if ex.kind == .ask, ex.options.count >= 4 { retry.kind = .mc; retry.options.shuffle() }
            queue.append(retry)
        }
        var fresh: [String: Grade] = [:]
        var g = flashGrade ?? SRSEngine.grade(for: result, kind: ex.kind, seconds: seconds)
        // An open question answered with help is never fully known, however it was marked (spec 54.6).
        if ex.kind == .ask, help != .none, g != .again { g = .hard }
        for id in ex.cardIds where grades[id] == nil {
            grades[id] = g; fresh[id] = g
        }
        return fresh
    }

    public mutating func advance() { if index < queue.count { index += 1 } }

    /// Past the current question without an answer: the learner turned it down (spec 54). One that was missed before
    /// still counts in the drill.
    public mutating func skip() {
        guard let ex = current else { return }
        if ex.isRetry { correct += 1 } else { total = max(1, total - 1) }
        index += 1
    }

    /// "Not a good question" (spec 54): the card is not asked again in this drill. A question that was still to
    /// come no longer counts in it; one that was missed does, though it does not come back.
    public mutating func drop(cardId: String) {
        guard index < queue.count else { return }
        let gone = queue[(index + 1)...].filter { $0.cardIds == [cardId] }
        guard !gone.isEmpty else { return }
        let retries = gone.filter(\.isRetry).count
        total = max(1, total - (gone.count - retries))
        correct += retries
        queue = Array(queue[...index]) + queue[(index + 1)...].filter { $0.cardIds != [cardId] }
    }

    /// A source page was opened: it shows the answers of these cards (every card from that page), so a
    /// later typed answer for one of them earns no XP.
    public mutating func markSeen(_ cardIds: [String]) { seen.formUnion(cardIds) }
}
