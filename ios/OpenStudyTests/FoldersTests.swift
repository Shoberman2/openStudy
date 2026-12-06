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

    func testPagesNamedByAFolderOrAlbumAreMarked() {
        XCTAssertEqual(Folders.titled(Page(kind: "photo", text: "t"), "Biology").setFrom, "folder")
        XCTAssertEqual(Folders.titled(Page(kind: "photo", text: "t"), "Biology", from: "album").setFrom, "album")
        XCTAssertNil(Folders.titled(Page(kind: "note", text: "t", suggestedTitle: "Meditations", verbatim: true), "Reading").setFrom)
        XCTAssertNil(Folders.titled(Page(kind: "photo", text: "t"), nil).setFrom)
    }

    func testFoldersWithSimilarNamesStayApartButAFolderJoinsTheSameBooksExcerpts() {
        let text = "Cells divide by mitosis and meiosis in living things."
        let pages = [
            Folders.titled(Page(id: "b1", kind: "photo", text: text), "Biology"),
            Folders.titled(Page(id: "b2", kind: "photo", text: text), "Biology Lab"),
            Folders.titled(Page(id: "b3", kind: "photo", text: text), "Biology", from: "album"),
            Folders.titled(Page(id: "s1", kind: "photo", text: text), "Sapiens"),
            Page(id: "s2", kind: "note", text: text, suggestedTitle: "Sapiens: A Brief History of Humankind", verbatim: true),
        ]
        let groups = Grouper.group(pages)
        XCTAssertEqual(groups.first { $0.title == "Biology" }?.pageIds.sorted(), ["b1", "b3"])
        XCTAssertEqual(groups.first { $0.title == "Biology Lab" }?.pageIds, ["b2"])
        XCTAssertEqual(groups.first { $0.pageIds.contains("s1") }?.pageIds.sorted(), ["s1", "s2"])
        XCTAssertEqual(groups.count, 3)
    }

    func testLinksAreNeverFollowedOutOfTheChosenFolder() throws {
        let fm = FileManager.default
        let base = fm.temporaryDirectory.appendingPathComponent("os-links-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: base) }
        let root = base.appendingPathComponent("Books")
        let outside = base.appendingPathComponent("Private")
        try fm.createDirectory(at: root.appendingPathComponent("Deep Work"), withIntermediateDirectories: true)
        try fm.createDirectory(at: outside, withIntermediateDirectories: true)
        try Data("secret".utf8).write(to: outside.appendingPathComponent("diary.txt"))
        try Data("x".utf8).write(to: root.appendingPathComponent("Deep Work/notes.md"))
        try fm.createSymbolicLink(at: root.appendingPathComponent("Deep Work/notes.txt"), withDestinationURL: outside.appendingPathComponent("diary.txt"))
        try fm.createSymbolicLink(at: root.appendingPathComponent("Linked"), withDestinationURL: outside)
        let listing = Folders.list([root])
        XCTAssertEqual(listing.files.map { $0.url.lastPathComponent }, ["notes.md"])
        XCTAssertEqual(listing.leftOut, 2, "the file link and the folder link are left out")
    }

    /// Folder names group the way Sort groups every title, so a page moved into a folder's set stays there.
    func testFolderNamesGroupLikeEveryTitleSoAMovedPageStays() {
        let text = "Cells divide by mitosis."
        var moved = Page(id: "m", kind: "photo", text: text)
        moved.suggestedTitle = "Biology-Lab"
        let groups = Grouper.group([
            Folders.titled(Page(id: "a", kind: "photo", text: text), "Biology-Lab"),
            Folders.titled(Page(id: "b", kind: "photo", text: text), "Biology Lab"),
            Folders.titled(Page(id: "c", kind: "photo", text: text), "biology  lab", from: "album"),
            moved,
            Folders.titled(Page(id: "d", kind: "photo", text: text), "Biology"),
        ])
        XCTAssertEqual(groups.map { $0.pageIds.sorted() }.sorted { $0.count < $1.count }, [["d"], ["a", "b", "c", "m"]])
    }

    func testAnOldICloudPlaceholderNeverReadsALinkInItsPlace() throws {
        let fm = FileManager.default
        let base = fm.temporaryDirectory.appendingPathComponent("os-placeholder-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: base) }
        let root = base.appendingPathComponent("Books")
        try fm.createDirectory(at: root.appendingPathComponent("Deep Work"), withIntermediateDirectories: true)
        try Data("secret".utf8).write(to: base.appendingPathComponent("diary.txt"))
        try Data("x".utf8).write(to: root.appendingPathComponent("Deep Work/.notes.txt.icloud"))
        try fm.createSymbolicLink(at: root.appendingPathComponent("Deep Work/notes.txt"), withDestinationURL: base.appendingPathComponent("diary.txt"))
        try Data("x".utf8).write(to: root.appendingPathComponent("Deep Work/.ch1.md.icloud"))
        let listing = Folders.list([root])
        XCTAssertEqual(listing.files.map { $0.url.lastPathComponent }, ["ch1.md"], "a placeholder with nothing in its place is still listed")
        XCTAssertEqual(listing.leftOut, 2, "the placeholder whose real name is a link, and the link")
    }
}
