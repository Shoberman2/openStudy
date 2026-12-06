import XCTest
@testable import OpenStudy

/// An app update never loses the library (spec 50): a library file the new build cannot read is kept
/// aside, never written over; the last library read is used meanwhile; a build that can read it brings it back.
@MainActor
final class LibrarySafetyTests: XCTestCase {
    var dir: URL!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("os-safety-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    func library(_ titles: [String]) -> Library {
        var lib = Library()
        lib.profile.onboarded = true
        lib.projects = titles.map { Project(title: $0, color: .allCases[0]) }
        return lib
    }

    func asides() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasPrefix("library-unreadable-") }
    }

    func testAnUnreadableLibraryIsKeptAsideAndTheLastOneReadIsUsed() throws {
        try library(["Biology"]).encoded().write(to: dir.appendingPathComponent("library.json"))
        let first = Store(persist: true, directory: dir)
        XCTAssertEqual(first.library.projects.map(\.title), ["Biology"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: first.previousURL.path), "the last library read is kept")

        // Saved by a build this one cannot read: one record of a shape it does not know.
        let unreadable = Data(#"{"version":1,"projects":[{"id":7}],"pages":[],"lessons":[],"cards":[]}"#.utf8)
        try unreadable.write(to: dir.appendingPathComponent("library.json"))
        let updated = Store(persist: true, directory: dir)
        XCTAssertEqual(updated.library.projects.map(\.title), ["Biology"], "starts from the last library read, not empty")
        XCTAssertEqual(asides().count, 1)
        XCTAssertEqual(try Data(contentsOf: dir.appendingPathComponent(asides()[0])), unreadable, "kept as it was")
        updated.library.projects.append(Project(title: "Chemistry", color: .allCases[1]))
        _ = updated.saveNow()
        XCTAssertEqual(asides().count, 1, "a save never touches the kept file")
    }

    func testABuildThatCanReadItBringsItBack() throws {
        try library(["Biology"]).encoded().write(to: dir.appendingPathComponent("library.json"))
        // Kept aside by an earlier build; this build reads it, with a set made after the copy in use.
        try library(["Biology", "History"]).encoded().write(to: dir.appendingPathComponent("library-unreadable-1.json"))
        let store = Store(persist: true, directory: dir)
        XCTAssertEqual(Set(store.library.projects.map(\.title)), ["Biology", "History"])
        XCTAssertTrue(asides().isEmpty)
        let reopened = Store(persist: true, directory: dir)
        XCTAssertEqual(Set(reopened.library.projects.map(\.title)), ["Biology", "History"], "written before the kept file went")
    }

    func testALibraryThatCannotBeOpenedIsNeverWrittenOver() throws {
        let url = dir.appendingPathComponent("library.json")
        let saved = try library(["Biology"]).encoded()
        try saved.write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path) }
        let store = Store(persist: true, directory: dir)
        XCTAssertFalse(store.persists, "this session writes nothing")
        store.library.projects.append(Project(title: "Scratch", color: .allCases[0]))
        XCTAssertFalse(store.saveNow())
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
        XCTAssertEqual(try Data(contentsOf: url), saved)
        XCTAssertEqual(Store(persist: true, directory: dir).library.projects.map(\.title), ["Biology"], "read as usual next time")
    }

    func testResetForgetsTheKeptCopies() throws {
        try library(["Biology"]).encoded().write(to: dir.appendingPathComponent("library.json"))
        try Data("not a library".utf8).write(to: dir.appendingPathComponent("library-unreadable-1.json"))
        let store = Store(persist: true, directory: dir)
        XCTAssertEqual(asides().count, 1, "an unreadable copy stays for a later build")
        store.reset()
        XCTAssertTrue(asides().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.previousURL.path))
    }

    func testEachSetHasItsSpot() {
        var lib = library(["Atomic Habits", "Biology 101", "Looked Up", "Untyped"])
        lib.projects[0].type = "book"
        lib.projects[1].type = "class"
        lib.projects[2].type = "other"
        let spots = Spots.group(lib.projects)
        XCTAssertEqual(spots.map(\.spot.title), ["Books", "Classes and courses", "Other"])
        XCTAssertEqual(spots.map { $0.projects.map(\.title) }, [["Atomic Habits", "Untyped"], ["Biology 101"], ["Looked Up"]])
        XCTAssertEqual(Spots.group([]).map(\.projects.count), [0, 0, 0], "every spot keeps its place")
        XCTAssertEqual(Spots.all[1].count(2), "2 classes")
    }
}
