import XCTest
@testable import OpenStudy

/// The library file never goes back to an older snapshot (spec 31).
final class LibraryWriterTests: XCTestCase {
    func testAnOlderSnapshotNeverReplacesANewerOne() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("writer-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let writer = LibraryWriter(url: url)
        let older = writer.next()
        let newer = writer.next()
        XCTAssertTrue(writer.write(Data("new".utf8), gen: newer))
        // A delayed autosave of the older library finishes last: the file keeps the newer one.
        XCTAssertTrue(writer.write(Data("old".utf8), gen: older))
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "new")
        XCTAssertTrue(writer.write(Data("newest".utf8), gen: writer.next()))
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "newest")
    }
}
