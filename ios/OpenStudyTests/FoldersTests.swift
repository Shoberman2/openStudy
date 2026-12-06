import XCTest

/// Whole folders and albums (spec 47): which study set a file belongs to, which files are read, in what order.
final class FoldersTests: XCTestCase {
    func testEachFileTakesTheFolderDirectlyInsideTheChosenOne() {
        XCTAssertEqual(Folders.setName(["Atomic Habits", "IMG_0001.PNG"]), "Atomic Habits")
        XCTAssertEqual(Folders.setName(["Books", "Atomic Habits", "IMG_0001.PNG"]), "Atomic Habits")
        XCTAssertEqual(Folders.setName(["Books", "Atomic Habits", "Chapter 2", "IMG_0040.PNG"]), "Atomic Habits")
        XCTAssertEqual(Folders.setName(["Books", "  Deep   Work ", "p1.png"]), "Deep Work")
        XCTAssertNil(Folders.setName(["loose.pdf"]))
        XCTAssertNil(Folders.setName([]))
        XCTAssertEqual(Folders.cleanName("  OpenStudy   Test "), "OpenStudy Test")
        XCTAssertNil(Folders.cleanName("   "))
    }

    func testPagesTakeTheSetNameExceptABooksOwnExcerpts() {
        XCTAssertEqual(Folders.titled(Page(kind: "photo", text: "t"), "Atomic Habits").suggestedTitle, "Atomic Habits")
        XCTAssertEqual(Folders.titled(Page(kind: "note", text: "t", suggestedTitle: "Week 1"), "Biology").suggestedTitle, "Biology")
        XCTAssertEqual(Folders.titled(Page(kind: "note", text: "t", suggestedTitle: "Meditations", verbatim: true), "Reading").suggestedTitle, "Meditations")
        XCTAssertEqual(Folders.titled(Page(kind: "note", text: "t", suggestedTitle: "Week 1"), nil).suggestedTitle, "Week 1")
    }

    func testListingReadsEveryFileInOrderAndLeavesOutTheRest() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("os-folders-\(UUID().uuidString)").appendingPathComponent("Books")
        defer { try? fm.removeItem(at: root.deletingLastPathComponent()) }
        let put = { (rel: String) in
            let url = root.appendingPathComponent(rel)
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("x".utf8).write(to: url)
        }
        for rel in ["Atomic Habits/Page 10.png", "Atomic Habits/Page 2.png", "Atomic Habits/Part 2/Page 30.png", "Deep Work/notes.md",
                    "Deep Work/.Page 3.png.icloud", "Deep Work/cover.xyz", ".DS_Store", ".git/HEAD", "loose.pdf"] { try put(rel) }
        let listing = Folders.list([root])
        XCTAssertEqual(listing.files.map { $0.url.lastPathComponent }, ["Page 2.png", "Page 10.png", "Page 30.png", "notes.md", "Page 3.png", "loose.pdf"])
        XCTAssertEqual(listing.files.map(\.set), ["Atomic Habits", "Atomic Habits", "Atomic Habits", "Deep Work", "Deep Work", "Books"])
        XCTAssertEqual(listing.leftOut, 1, "cover.xyz; hidden files are not counted")
        // A file still in iCloud is listed by its real name, to be downloaded when read.
        XCTAssertEqual(listing.files[4].url.deletingLastPathComponent().lastPathComponent, "Deep Work")
    }

    func testSortMakesOneSetPerFolder() {
        let pages = [
            Folders.titled(Page(kind: "photo", text: "Habits are the compound interest of self-improvement."), "Atomic Habits"),
            Folders.titled(Page(kind: "photo", text: "You do not rise to the level of your goals."), "Atomic Habits"),
            Folders.titled(Page(kind: "screenshot", text: "Deep work is distraction-free concentration.", header: "Chapter One"), "Deep Work"),
        ]
        let groups = Grouper.group(pages)
        XCTAssertEqual(groups.map(\.title).sorted(), ["Atomic Habits", "Deep Work"])
        XCTAssertEqual(groups.first { $0.title == "Atomic Habits" }?.pageIds.count, 2)
    }
}
