#if DEBUG
import SwiftUI
import UIKit

/// DEBUG-only launch arguments to exercise screens without tapping:
///   -demo                 sample library, onboarding done, some progress (in memory, not persisted)
///   -screen home|path|pages|lesson|practice|welcome|onboarding|sort|settings|profile|complete|deweycard|dewey|import|albums
///   -ask <question>       with -screen dewey, asks Dewey this at once
///   -exercise <kind>      first exercise of the lesson is this kind (mc, tf, bank, type, match, flash, apply, q-bank1, picture ...)
///   -lessonId <id>        lesson to open for -screen lesson (default lc1-2)
///   -autoanswer correct|wrong   answer the first exercise and show the feedback panel
///   -milestone            the demo studied the 6 days before today but not today, so finishing a drill makes 7 (spec 33)
///   -codeDemo             adds an R class set built from code notes (spec 37), in memory like -demo; -screen lesson
///                         opens the lesson with the longest code answer, and -exercise asks about that card
///   -studyDemo <path>     a library and the rows an assistant sent for it, from a JSON file {before, rows} (spec 54), in
///                         memory. With -screen: set|theme|link|lookup|blank|facts|drill|complete|signin|hadpassword|assistants,
///                         -setId <id>, -themeId <id>, -studied (every theme studied once), -blankText <text>, -blankDone
///   -seedScreenshots      render Apple Books style pages and run them through Vision OCR + the import pipeline
///   DEBUG_SIGN_IN_EMAIL, DEBUG_SIGN_IN_PASSWORD (environment): sign in at launch (UI tests; typing in the
///                         form brings up iOS's Save Password sheet, which a test cannot dismiss)
enum DebugLaunch {
    static var args: [String] { ProcessInfo.processInfo.arguments }
    static func value(_ flag: String) -> String? {
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
    static var demo: Bool { args.contains("-demo") }
    static var screen: String? { value("-screen") }
    static var autoAnswer: String? { value("-autoanswer") }
    static var milestone: Bool { args.contains("-milestone") }
    static var exerciseKind: ExerciseKind? { value("-exercise").flatMap(ExerciseKind.init(rawValue:)) }
    static var proofDemo: Bool { args.contains("-proofDemo") }
    static var autoContinue: Bool { args.contains("-autocontinue") }
    static var codeDemo: Bool { args.contains("-codeDemo") }

    @MainActor static func makeStore() -> Store {
        // -codeDemo adds a project, so it never runs against the saved library.
        let wantsFresh = demo || codeDemo || studyDemo != nil || args.contains("-seedScreenshots") || args.contains("-seedFiles") || screen == "welcome" || screen == "onboarding"
        let store = Store(persist: !wantsFresh)
        if demo { store.library = demoLibrary(store.sample) }
        if let lib = studyLibrary() { store.library = lib }
        if screen == "welcome" || screen == "onboarding" { store.library = Library() }
        if (args.contains("-seedScreenshots") || args.contains("-seedFiles") || codeDemo) && !demo {
            var lib = demoLibrary(store.sample)
            lib.profile.onboarded = true
            store.library = lib
        }
        return store
    }

    static var studyDemo: String? { value("-studyDemo") }

    /// The library of `-studyDemo`, with its rows applied as they would be from the account.
    static func studyLibrary() -> Library? {
        struct Demo: Decodable { var before: Library; var rows: [StudyRow] }
        guard let path = studyDemo, let data = FileManager.default.contents(atPath: path), let demo = try? JSONDecoder().decode(Demo.self, from: data) else { return nil }
        var lib = StudyEngine.take(demo.rows, into: demo.before, cursor: nil).lib
        lib.profile.onboarded = true
        let now = Date()
        for (i, f) in [("Why does looking up an answer feel like learning it?", "Seeing the answer feels familiar, and familiarity is easily taken for memory."),
                       ("What is the difference between recall and recognition?", "Recall brings an idea back with no cue. Recognition only confirms one that is in front of you."),
                       ("How far away is the Moon?", "About 238,900 miles")].enumerated() {
            RememberInbox.remember(&lib, question: f.0, answer: f.1, source: nil, id: "rmb-demo\(i)", now: now.addingTimeInterval(-3 * 86_400))
        }
        if args.contains("-studied") {
            for i in lib.lessons.indices where lib.lessons[i].isWritten { lib.lessons[i].sessions = 1; lib.lessons[i].level = 1 }
            for i in lib.cards.indices where lib.cards[i].isWritten { lib.cards[i].srs = Srs(state: "review", ease: 2.5, interval: 1, due: ISO.string(now.addingTimeInterval(-3600)), reps: 1, lapses: 0) }
        }
        return lib
    }

    static func demoLibrary(_ sample: Library) -> Library {
        var lib = Library()
        lib.profile.onboarded = true
        lib.profile.goals = ["ideas", "quotes"]
        lib.profile.practice = ["tap", "blank", "type"]
        lib.profile.dailyGoalXP = 20
        lib.profile.reminder = "20:00"
        let now = Date()
        lib.addSample(sample, now: now)
        func setLevel(_ id: String, _ level: Int) {
            if let i = lib.lessons.firstIndex(where: { $0.id == id }) { lib.lessons[i].level = level; lib.lessons[i].sessions = level }
        }
        setLevel("lc1-2", 3); setLevel("lcq-2", 1); setLevel("lc2-2", 1); setLevel("la1-2", 1); setLevel("lb1", 3); setLevel("lb2", 1)
        // Some cards reviewed before and due now, so Practice has work.
        for i in lib.cards.indices where ["lc1-2", "lcq-2", "la1-2", "lb1"].contains(lib.cards[i].lessonId) {
            lib.cards[i].srs = Srs(state: "review", ease: 2.5, interval: 1, due: ISO.string(now.addingTimeInterval(-3600)), reps: 1, lapses: 0)
        }
        let cal = Calendar.current
        for d in 1...(milestone ? 6 : 5) {
            let day = DayKey.of(cal.date(byAdding: .day, value: -d, to: now)!)
            lib.stats.dayXP[day] = [22, 18, 31, 20, 25, 14][d - 1]
            lib.events.append(LibraryEvent(t: ISO.string(cal.date(byAdding: .day, value: -d, to: now)!), name: "session_done", props: ["accuracy": 0.86, "seconds": 190, "xp": 22]))
        }
        lib.stats.xp = 342
        lib.stats.streak = 5
        lib.stats.longestStreak = 9
        lib.stats.lastActiveDay = DayKey.of(cal.date(byAdding: .day, value: -1, to: now)!)
        lib.stats.freezes = 1
        if !milestone { ProgressEngine.award(12, to: &lib.stats, now: now) }
        lib.log("session_start", ["lessonKind": "theme", "level": 2, "projectId": "smpcarnegi-2"], now: now)
        return lib
    }

    @MainActor static func apply(store: Store, importer: Importer) {
        let env = ProcessInfo.processInfo.environment
        if let email = env["DEBUG_SIGN_IN_EMAIL"], let password = env["DEBUG_SIGN_IN_PASSWORD"] {
            Task { _ = await AccountController.shared.submit(.signIn, email: email, password: password) }
        }
        if args.contains("-seedScreenshots") {
            Task { await seedScreenshots(store: store, importer: importer) }
            return
        }
        if args.contains("-seedFiles") {
            Task { await DebugFixtures.seedFiles(store: store, importer: importer) }
            return
        }
        if proofDemo { seedProof(store: store, onlyOne: screen == "remembered") }
        let codeCard = codeDemo ? seedCode(store: store) : nil
        guard let screen else { return }
        if studyDemo != nil {
            let sets = store.library.projects.filter { $0.id != Billing.lookedUpId }
            let set = value("-setId") ?? sets.first?.id ?? ""
            let theme = value("-themeId") ?? store.library.lessons(of: set).first(where: \.isWritten)?.id
            switch screen {
            case "set", "theme", "lookup", "blank": store.path = [.project(set)]
            case "facts": store.path = [.project(Billing.lookedUpId)]
            case "quiz": store.startFacts()
            case "practice": _ = store.startPractice()
            case "drill", "complete": if let l = store.library.lessons.first(where: { $0.id == theme }) { store.start(lesson: l) }
            case "sort": store.path = [.sort]
            case "profile", "assistants": store.path = [.profile]
            case "hadpassword": AccountController.shared.debugOfferPassword()
            default: break
            }
            return
        }
        let lessonId = value("-lessonId") ?? codeCard?.lessonId ?? (exerciseKind?.isQuote == true ? "lcq-2" : "lc1-2")
        switch screen {
        case "path": store.path = [.project("smpcarnegi-2")]
        case "pages": store.path = [.project("smpcarnegi-2")]; UserDefaults.standard.set(1, forKey: "debug.projectTab")
        case "sort": store.path = [.sort]
        case "import", "albums": store.showImport = true
        case "settings": store.path = [.settings]
        case "profile", "assistants": store.path = [.profile]
        case "plan": store.path = [.plan]
        case "bio": store.path = [.project("smpbio101")]
        case "testresult": store.startTest(projectId: "smpbio101")
        case "lesson", "complete":
            guard var lesson = store.library.lessons.first(where: { $0.id == lessonId }) else { return }
            if exerciseKind == .picture {
                let ex = seedPicture(store: store, lesson: lesson)
                store.session = SessionLaunch(lessonId: lesson.id, projectId: lesson.projectId, exercises: [ex], title: lesson.title)
            } else if let k = exerciseKind {
                var rng = SystemRandomNumberGenerator()
                lesson.level = k.isQuote ? 4 : 4
                var ex = SessionBuilder.build(lesson: lesson, cards: store.library.cards(of: lesson.id), projectCards: store.library.cards(ofProject: lesson.projectId), profile: store.library.profile,
                                              drill: SessionBuilder.usesDrillRules(store.library.project(lesson.projectId)), rng: &rng)
                let cards = store.library.cards(of: lesson.id)
                let drill = SessionBuilder.usesDrillRules(store.library.project(lesson.projectId))
                let setDefs = store.library.cards(ofProject: lesson.projectId).filter(\.isDefinition)
                if k == .match, setDefs.count >= 4 {
                    // The lesson's card first, then the set's other definitions.
                    let four = (cards.filter(\.isDefinition) + setDefs).reduce(into: [Card]()) { out, c in if out.count < 4 && !out.contains(c) { out.append(c) } }
                    ex.insert(SessionBuilder.makeMatch(four, fullDefinitions: drill, rng: &rng), at: 0)
                } else if k == .match {
                    // Fewer than four definitions in the set: four of the lesson's cards, as before; none without four.
                    if cards.count >= 4 { ex.insert(SessionBuilder.makeMatch(Array(cards.prefix(4)), fullDefinitions: drill, rng: &rng), at: 0) }
                } else if k == .mc, drill, let c = cards.first(where: { $0.id == value("-cardId") ?? codeCard?.id }), c.isDefinition,
                          let e = SessionBuilder.drillMC(c, pool: store.library.cards(ofProject: lesson.projectId), blanks: .init(pool: store.library.cards(ofProject: lesson.projectId)),
                                                         defs: store.library.cards(ofProject: lesson.projectId).filter(\.isDefinition), rng: &rng) {
                    // A class asks a definition's term among other terms (spec 38).
                    ex.insert(e, at: 0)
                } else if let c = cards.first(where: { $0.id == value("-cardId") ?? codeCard?.id }) ?? cards.first {
                    ex.insert(SessionBuilder.make(k, card: c, extraWords: store.library.cards.flatMap { SessionBuilder.longWords($0.statement) }, defs: store.library.cards(ofProject: lesson.projectId).filter(\.isDefinition), rng: &rng), at: 0)
                }
                store.session = SessionLaunch(lessonId: lesson.id, projectId: lesson.projectId, exercises: Array(ex.prefix(10)), title: lesson.title)
            } else {
                store.start(lesson: lesson)
            }
        case "practice", "remembered": _ = store.startPractice()
        case "evidence": store.path = [.project("smpbio101")]; UserDefaults.standard.set(true, forKey: "debug.evidence")
        default: break
        }
    }

    /// R class notes built by the class builder (spec 37), so code answers can be looked at in every exercise.
    /// Returns the card with the longest code answer.
    @MainActor static func seedCode(store: Store) -> Card? {
        let pages = [
            Page(kind: "pdf", text: """
            Data frames in R
            head(df) returns the first six rows of a data frame.
            tail(df) returns the last six rows of a data frame.
            The pipe operator %>% passes the result on the left into the function on the right.
            install.packages("dplyr") downloads and installs a package from CRAN.
            NA is the missing value marker in R and spreads through most calculations.
            The assignment operator in R is <-
            mean(x, na.rm = TRUE) computes the average while ignoring missing values.
            group_by() splits a data frame into groups so later steps work on each group.
            summarise() collapses each group into a single row of summary values.
            """, sourceName: "Lecture 3 - Data frames.pdf", sourceIndex: 1),
            Page(kind: "pdf", text: """
            Plotting with ggplot2
            ggplot(df, aes(x = a)) + geom_point() draws a scatter plot of the data.
            The aes function maps columns of the data to visual properties such as position and color.
            Facets split one plot into many small plots, one for each level of a variable.
            TRUE is the logical value for yes in R and is written in capital letters.
            Histograms show how often values fall into each bin of a numeric variable.
            Boxplots summarize a distribution with its median, quartiles and outliers.
            """, sourceName: "Lecture 4 - Plotting.pdf", sourceIndex: 1),
        ]
        store.library.pages.append(contentsOf: pages)
        let build = LessonFactory.build(pages: pages, title: "STAT 220 R Programming", author: nil, type: "class")
        let p = store.library.createProject(title: "STAT 220 R Programming", author: nil, pageIds: pages.map(\.id), build: build, focus: "ideas", quotes: nil, type: "class")
        return store.library.cards(ofProject: p.id).filter { CodeNotes.isCode($0.term) }.max { ($0.term ?? "").count < ($1.term ?? "").count }
    }

    /// Proof of recall to look at (spec 36): BIO 101 as your own set, first studied 12 days ago. In The Cell,
    /// one idea Remembered, one typed from memory on one day and due now, the rest not yet; in Membranes, two
    /// ideas Remembered. Only The Cell is due (`onlyOne`: only the idea typed once, so Practice can earn it).
    @MainActor static func seedProof(store: Store, onlyOne: Bool) {
        let now = Date(), day = 86_400.0
        guard let p = store.library.projects.firstIndex(where: { $0.id == "smpbio101" }) else { return }
        store.library.projects[p].sample = false
        store.library.projects[p].focusAsked = true
        func plain(_ c: Card) -> Bool { c.isDefinition && !LessonBuilder.containsTerm(c.definition!, c.term!) }
        let cell = store.library.cards.filter { $0.lessonId == "lb1" && plain($0) }
        let membranes = store.library.cards.filter { $0.lessonId == "lb2" && plain($0) }
        guard cell.count >= 3, membranes.count >= 2 else { return }
        let remembered = [cell[0].id, membranes[0].id, membranes[1].id], once = cell[1].id
        func srs(_ due: Date) -> Srs { Srs(state: "review", ease: 2.5, interval: 3, due: ISO.string(due), reps: 2, lapses: 0) }
        for i in store.library.cards.indices {
            let c = store.library.cards[i]
            let due = c.lessonId == "lb1" && !remembered.contains(c.id) && (!onlyOne || c.id == once)
            store.library.cards[i].srs = srs(due ? now - 3600 : now + 4 * day)
        }
        var log = ProofLog()
        let studied = store.library.cards.filter { $0.lessonId == "lb1" || remembered.contains($0.id) }
        Mastery.markExposed(studied.map(\.id), in: &log, now: now - 12 * day)
        func typed(_ card: String, _ ago: Double) {
            let at = now - ago * day
            Mastery.record(ProofAttempt(card: card, session: IDGen.make(), at: ISO.string(at), day: Mastery.day(at), dueAt: ISO.string(at - 3600),
                                        assisted: false, verdict: "correct", began: ISO.string(at - 60)), in: &log, now: now)
        }
        for id in remembered { typed(id, 10); typed(id, 3) }
        typed(once, 10)
        store.debugSetProofs(log)
    }

    /// A rendered diagram photo plus its picture card in the lesson (spec 11.2), for `-exercise picture`.
    @MainActor static func seedPicture(store: Store, lesson: Lesson) -> Exercise {
        let size = CGSize(width: 1600, height: 1100)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let img = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor(hex: 0xFAFAF7).setFill(); ctx.fill(CGRect(origin: .zero, size: size))
            let title: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 80, weight: .bold), .foregroundColor: UIColor.black]
            ("Making friends" as NSString).draw(at: CGPoint(x: 80, y: 60), withAttributes: title)
            UIColor(hex: 0x2B5BD7).setStroke()
            let ring = UIBezierPath(ovalIn: CGRect(x: 500, y: 320, width: 600, height: 600)); ring.lineWidth = 12; ring.stroke()
            let label: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 56, weight: .semibold), .foregroundColor: UIColor.black]
            for (t, x, y) in [("Smile", 720, 230), ("Listen", 1130, 590), ("Use their name", 180, 590), ("Be interested", 640, 940)] {
                (t as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: label)
            }
        }
        var page = Page(projectId: lesson.projectId, kind: "photo", text: "Smile\nListen\nUse their name\nBe interested", heading: "Making friends")
        page.image = store.saveImage(img, id: page.id)
        store.library.pages.append(page)
        let card = Card(lessonId: lesson.id, projectId: lesson.projectId, pageId: page.id, kind: "picture", statement: page.text,
                        question: "What's on this page about Making friends?")
        store.library.cards.append(card)
        var rng = SystemRandomNumberGenerator()
        return SessionBuilder.make(.picture, card: card, extraWords: [], rng: &rng)
    }

    // MARK: Generated Apple Books style screenshots through the real OCR pipeline

    static let pages: [(header: String, body: String)] = [
        ("Walden", "The mass of men lead lives of quiet desperation. What is called resignation is confirmed desperation. From the desperate city you go into the desperate country, and have to console yourself with the bravery of minks and muskrats. A stereotyped but unconscious despair is concealed even under what are called the games and amusements of mankind. There is no play in them, for this comes after work. But it is a characteristic of wisdom not to do desperate things."),
        ("Walden", "I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived. I did not wish to live what was not life, living is so dear; nor did I wish to practise resignation, unless it was quite necessary. Our life is frittered away by detail. Simplify, simplify. Let us spend one day as deliberately as Nature."),
        ("Walden", "Most of the luxuries, and many of the so-called comforts of life, are not only not indispensable, but positive hindrances to the elevation of mankind. With respect to luxuries and comforts, the wisest have ever lived a more simple and meagre life than the poor. None can be an impartial or wise observer of human life but from the vantage ground of what we should call voluntary poverty. Be it life or literature, keep the simplicity of the facts."),
    ]

    static func renderBookPage(header: String, body: String, page: Int) -> UIImage {
        let size = CGSize(width: 1179, height: 2556)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor(hex: 0xFBF8F1).setFill(); ctx.fill(CGRect(origin: .zero, size: size))
            let status: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 48, weight: .semibold), .foregroundColor: UIColor.black]
            ("9:41" as NSString).draw(at: CGPoint(x: 140, y: 52), withAttributes: status)
            ("100%" as NSString).draw(at: CGPoint(x: 940, y: 52), withAttributes: status)
            let para = NSMutableParagraphStyle(); para.alignment = .center
            let head: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 40, weight: .medium), .foregroundColor: UIColor(hex: 0x8A8478), .paragraphStyle: para]
            (header as NSString).draw(in: CGRect(x: 100, y: 175, width: 979, height: 60), withAttributes: head)
            let bodyPara = NSMutableParagraphStyle(); bodyPara.lineSpacing = 22; bodyPara.alignment = .justified
            let serif = UIFont(descriptor: UIFont.systemFont(ofSize: 58).fontDescriptor.withDesign(.serif)!, size: 58)
            let text: [NSAttributedString.Key: Any] = [.font: serif, .foregroundColor: UIColor(hex: 0x1C1A17), .paragraphStyle: bodyPara]
            (body as NSString).draw(in: CGRect(x: 96, y: 330, width: 987, height: 1900), withAttributes: text)
            let foot: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 38, weight: .medium), .foregroundColor: UIColor(hex: 0x8A8478), .paragraphStyle: para]
            ("\(page) of 312" as NSString).draw(in: CGRect(x: 100, y: 2420, width: 979, height: 60), withAttributes: foot)
        }
    }

    static func renderNonBook() -> UIImage {
        let size = CGSize(width: 1179, height: 2556)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill(); ctx.fill(CGRect(origin: .zero, size: size))
            let a: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 64, weight: .bold), .foregroundColor: UIColor.black]
            ("Settings" as NSString).draw(at: CGPoint(x: 80, y: 300), withAttributes: a)
            for (i, s) in ["Wi-Fi", "Bluetooth", "Battery 82%", "Screen Time 3h 12m"].enumerated() {
                (s as NSString).draw(at: CGPoint(x: 80, y: 500 + i * 140), withAttributes: a)
            }
        }
    }

    @MainActor static func seedScreenshots(store: Store, importer: Importer) async {
        let images = pages.enumerated().map { renderBookPage(header: $0.element.header, body: $0.element.body, page: 41 + $0.offset) } + [renderNonBook()]
        importer.store = store
        for img in images { await importer.ingest(ImageInput(image: img, isScreenshotAsset: true)) }
        store.library.log("import", ["kind": "screenshot", "count": .number(Double(importer.imported)), "skipped": .number(Double(importer.skipped))])
        importer.message = "\(importer.imported) pages added, \(importer.skipped) skipped (not book pages)"
        store.toast = importer.message
        print("SEED_OCR imported=\(importer.imported) skipped=\(importer.skipped)")
        for p in store.library.inbox { print("SEED_OCR page header=\(p.header ?? "-") words=\(TextKit.wordCount(p.text)) text=\(p.text.prefix(120))") }
        store.path = [.sort]
    }
}
#endif
