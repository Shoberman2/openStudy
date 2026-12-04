import XCTest

/// Spec 34: typed answers graded as on the web. Ported from the web's engine/check.test.ts, plus code
/// answers (spec 16) and quantities (spec 19).
final class GradingTests: XCTestCase {
    func check(_ typed: String, _ answer: String) -> CheckResult { AnswerChecker.check(typed, against: answer) }

    func testAWrongAnswerOfOneToThreeCharactersIsWrongNotAForgivenTypo() {
        XCTAssertEqual(check("x", "R"), .wrong)
        XCTAssertEqual(check("it", "is"), .wrong)
        XCTAssertEqual(check("RNA", "DNA"), .wrong)
        XCTAssertEqual(check("dna", "DNA"), .correct)
        // From four characters up one typo is still forgiven.
        XCTAssertEqual(check("fase", "face"), .close)
        XCTAssertEqual(check("resentmant", "resentment"), .close)
    }

    func testAUnitMatchesItsShortFormPluralAndFullName() {
        let same = [
            ("12 inch", "12 inches"), ("12 in", "12 inches"), ("50 mi", "50 miles"), ("10 km", "10 kilometers"),
            ("10 kilometres", "10 km"), ("25%", "25 percent"), ("25 percent", "25%"), ("3 lbs", "3 pounds"),
            ("2 hrs", "2 hours"), ("5 boxes", "5 box"), ("4 houses", "4 house"), ("60 mph", "60 miles per hour"),
        ]
        for (typed, answer) in same { XCTAssertEqual(check(typed, answer), .correct, "\(typed) for \(answer)") }
    }

    func testAPercentageIsCheckedAsANumberNotAsCode() {
        XCTAssertEqual(check("24.8%", "25%"), .correct)
        XCTAssertEqual(check("26%", "25%"), .close)
        XCTAssertEqual(check("40%", "25%"), .wrong)
        XCTAssertEqual(check("%>%", "%>%"), .correct)
        XCTAssertEqual(check("%<%", "%>%"), .wrong)
    }

    func testADifferentUnitIsStillWrong() {
        let different = [("238,900 km", "About 238,900 miles"), ("50 kg", "50 lb"), ("10 m", "10 mi"), ("60 kph", "60 mph"), ("5 mils", "5 miles")]
        for (typed, answer) in different { XCTAssertEqual(check(typed, answer), .wrong, "\(typed) for \(answer)") }
    }

    func testQuantitiesTakeSizeWordsAndCloseNumbers() {
        XCTAssertEqual(check("238,900 miles", "About 238,900 miles"), .correct)
        XCTAssertEqual(check("about 239000 miles", "About 238,900 miles"), .correct)
        XCTAssertEqual(check("8 billion", "8 billion people"), .correct)
        XCTAssertEqual(check("8000 million people", "8 billion people"), .correct)
        XCTAssertEqual(check("7.5 billion", "8 billion people"), .close)
        XCTAssertEqual(check("5 billion", "8 billion people"), .wrong)
        // A bare number such as a year is not a quantity: it keeps the word check, as on the web, where
        // one changed digit of four is a forgiven typo.
        XCTAssertNil(AnswerChecker.quantity("1914"))
        XCTAssertEqual(check("1913", "1914"), .close)
        XCTAssertEqual(check("1941", "1914"), .wrong)
        XCTAssertEqual(check("1914", "1914"), .correct)
    }

    func testCodeIsCheckedTokenByToken() {
        XCTAssertTrue(AnswerChecker.isCode("head(df)"))
        XCTAssertTrue(AnswerChecker.isCode("NA"))
        XCTAssertFalse(AnswerChecker.isCode("data frame"))
        XCTAssertEqual(check("head(df)", "head(df)"), .correct)
        XCTAssertEqual(check("mean(x,na.rm=TRUE)", "mean(x, na.rm = TRUE)"), .correct)
        XCTAssertEqual(check("head(df);", "head(df)"), .correct)
        XCTAssertEqual(check("install.packages('dplyr')", "install.packages(\"dplyr\")"), .correct)
        XCTAssertEqual(check("head(d)", "head(df)"), .wrong)
        XCTAssertEqual(check("head df", "head(df)"), .wrong)
        XCTAssertEqual(check("x < - 5", "x <- 5"), .wrong, "a split operator stays split")
        XCTAssertEqual(check("na", "NA"), .close, "a constant in another case")
        XCTAssertEqual(check("", "NA"), .wrong)
    }

    /// Verdicts from the web's `checkTyped` (web/src/engine/check.ts) for the same answers, so both grade alike.
    func testTheSameVerdictsAsTheWeb() {
        let web: [(String, String, CheckResult)] = [
        ("queue", "queue", .correct),
        ("Queue.", "the queue", .correct),
        ("queu", "queue", .close),
        ("qeueu", "queue", .wrong),
        ("stack", "queue", .wrong),
        ("mitochondria", "mitochondrion", .wrong),
        ("photosynthesis", "photosynthesis", .correct),
        ("photosynthsis", "photosynthesis", .close),
        ("Abraham Lincoln", "abraham lincoln", .correct),
        ("Abraham Lincon", "Abraham Lincoln", .close),
        ("Lincoln", "Abraham Lincoln", .wrong),
        ("DNA", "DNA", .correct),
        ("dna", "DNA", .correct),
        ("RNA", "DNA", .wrong),
        ("ATP", "ADP", .wrong),
        ("pi", "pi", .correct),
        ("p", "pi", .wrong),
        ("about 3 million", "3 million", .correct),
        ("3,000,000 people", "3 million people", .correct),
        ("3.2 million", "3 million", .close),
        ("2.5 million", "3 million", .wrong),
        ("5 km", "5 kilometres", .correct),
        ("5 meters", "5 m", .correct),
        ("5 metres", "5 m", .correct),
        ("12 ft", "12 feet", .correct),
        ("12 foot", "12 feet", .correct),
        ("100 percent", "100%", .correct),
        ("99%", "100%", .correct),
        ("0%", "0%", .correct),
        ("1%", "0%", .wrong),
        ("50 mg", "50 milligrams", .correct),
        ("2 l", "2 liters", .correct),
        ("30 min", "30 minutes", .correct),
        ("30 mins", "30 minutes", .correct),
        ("1 hr", "1 hour", .correct),
        ("4 gb", "4 GB", .correct),
        ("4 GB", "4 gigabytes", .correct),
        ("~5k", "5,000 people", .correct),
        ("5000", "5,000 people", .correct),
        ("5,000", "5000", .close),
        ("1914", "1914", .correct),
        ("1915", "1914", .close),
        ("TRUE", "TRUE", .correct),
        ("true", "TRUE", .close),
        ("T", "TRUE", .wrong),
        ("NULL", "NULL", .correct),
        ("null", "NULL", .close),
        ("df %>% filter(x > 1)", "df %>% filter(x > 1)", .correct),
        ("df%>%filter(x>1)", "df %>% filter(x > 1)", .correct),
        ("df %>% filter(x >= 1)", "df %>% filter(x > 1)", .wrong),
        ("x <- 5", "x <- 5", .correct),
        ("x<-5", "x <- 5", .correct),
        ("x = 5", "x <- 5", .wrong),
        ("print(\"hi\")", "print('hi')", .correct),
        ("print(\"Hi\")", "print('hi')", .wrong),
        ("c(1,2,3)", "c(1, 2, 3)", .correct),
        ("c(1, 2)", "c(1, 2, 3)", .wrong),
        ("library(dplyr);", "library(dplyr)", .correct),
        ("a$b", "a$b", .correct),
        ("a$c", "a$b", .wrong),
        ("x[1]", "x[1]", .correct),
        ("x[[1]]", "x[1]", .wrong),
        ("`my var`", "`my var`", .correct),
        ("", "queue", .wrong),
        (" ", "%>%", .wrong),
        ("!!", "queue", .wrong),
        ("don't", "do not", .wrong),
        ("rock n roll", "rock 'n' roll", .correct),
        ("e = mc2", "E = mc^2", .wrong),
        ("café", "cafe", .close),
        ]
        for (typed, answer, verdict) in web { XCTAssertEqual(check(typed, answer), verdict, "\(typed) for \(answer)") }
        // The one known difference: the iPhone drops an apostrophe (spec 5.3), the web reads it as a space.
        XCTAssertEqual(check("can't", "cant"), .correct)
    }

    func testEdgesTheWebReadsTheSameWay() {
        // Code compares code units: "é" as one character or as "e" and an accent are different strings.
        XCTAssertEqual(check("len(\"cafe\u{301}\")", "len(\"caf\u{E9}\")"), .wrong)
        XCTAssertEqual(check("len(\"caf\u{E9}\")", "len(\"caf\u{E9}\")"), .correct)
        // One leading article goes, not two.
        XCTAssertEqual(check("team", "The A Team"), .wrong)
        XCTAssertEqual(check("a team", "The A Team"), .wrong)
        XCTAssertEqual(check("the a team", "The A Team"), .correct)
        // Lengths and edits count UTF-16 code units.
        XCTAssertEqual(check("\u{20BB7}\u{91CE}\u{5C4B}", "\u{20BB7}\u{91CE}\u{5BB6}"), .close)
        // Only A to Z fold: a Kelvin sign is not "k" (thousand).
        XCTAssertEqual(check("5 \u{212A}", "5,000 meters"), .wrong)
        XCTAssertEqual(check("5 K", "5,000 meters"), .correct)
        // A pasted byte order mark is trimmed as white space.
        XCTAssertEqual(check("\u{FEFF}head(df)", "head(df)"), .correct)
        XCTAssertEqual(check("\u{FEFF}5 km", "5 kilometers"), .correct)
    }

    func testACloseAnswerIsNamedForWhatItIs() {
        XCTAssertEqual(AnswerChecker.closeHint("About 238,900 miles"), "The exact figure")
        XCTAssertEqual(AnswerChecker.closeHint("NA"), "Watch the case")
        XCTAssertEqual(AnswerChecker.closeHint("resentment"), "Watch the spelling")
    }

    func testPlainAnswersAreUnchanged() {
        XCTAssertEqual(check("The Defensive.", "defensive"), .correct)
        XCTAssertEqual(check("defensve", "defensive"), .close)
        XCTAssertEqual(check("offensive", "defensive"), .wrong)
        XCTAssertEqual(check("   ", "defensive"), .wrong)
    }
}
