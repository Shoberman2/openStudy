import Photos
import UIKit
import XCTest
@testable import OpenStudy

/// Whole folders and albums (spec 47) through the app's import path, with real Vision OCR.
@MainActor
final class FolderImportTests: XCTestCase {
    private func importer() -> (Store, Importer) {
        let store = Store(persist: false)
        store.library = Library()
        store.library.profile.onboarded = true
        let importer = Importer()
        importer.store = store
        return (store, importer)
    }

    private func media(_ name: String) throws -> URL {
        try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: nil), "missing \(name)")
    }

    func testAFolderOfBookFoldersBecomesOneSetPerFolder() async throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("os-folder-\(UUID().uuidString)").appendingPathComponent("Books")
        defer { try? fm.removeItem(at: root.deletingLastPathComponent()) }
        for dir in ["Atomic Habits", "Biology"] { try fm.createDirectory(at: root.appendingPathComponent(dir), withIntermediateDirectories: true) }
        // Named so that only a numeric order puts page 12 first.
        try fm.copyItem(at: try media("book_p13.png"), to: root.appendingPathComponent("Atomic Habits/IMG_10.png"))
        try fm.copyItem(at: try media("book_p12.png"), to: root.appendingPathComponent("Atomic Habits/IMG_9.png"))
        try "# Photosynthesis\n\nPhotosynthesis turns light into chemical energy in the chloroplasts of plant cells.\n"
            .write(to: root.appendingPathComponent("Biology/week 1.md"), atomically: true, encoding: .utf8)
        try "junk".write(to: root.appendingPathComponent(".DS_Store"), atomically: true, encoding: .utf8)
        try "data".write(to: root.appendingPathComponent("Biology/data.xyz"), atomically: true, encoding: .utf8)

        let (store, importer) = importer()
        await importer.importFolders([root])
        XCTAssertEqual(importer.message, "Added 3 pages from 3 files. Left out 1 file that is not notes, slides, documents or pictures.")
        let pages = store.library.pages
        XCTAssertEqual(pages.filter { $0.suggestedTitle == "Atomic Habits" }.compactMap(\.pageNumber), [12, 13], "read in the folder's order")
        XCTAssertTrue(pages.allSatisfy { $0.setFrom == "folder" }, "each page is marked as named by its folder")
        // Each folder names its set, so nothing waits on Sort (spec 54.8).
        XCTAssertTrue(store.library.inbox.isEmpty)
        XCTAssertEqual(store.library.projects.map(\.title).sorted(), ["Atomic Habits", "Biology"])
        let habits = try XCTUnwrap(store.library.projects.first { $0.title == "Atomic Habits" })
        XCTAssertEqual(store.library.pages(of: habits.id).count, 2)
        XCTAssertEqual(store.toast, "2 sets are ready")
        let event = try XCTUnwrap(store.library.events.last { $0.name == "import" })
        XCTAssertEqual(event.props?["kind"], .string("folder"))
        XCTAssertEqual(event.props?["sets"], .number(2))
    }

    /// "Create all" files folder sets by their exact names: "Biology Lab" never joins the "Biology" it just made.
    func testCreateAllKeepsFoldersWithSimilarNamesApart() async throws {
        let (store, _) = importer()
        let text = "Cells divide by mitosis and meiosis in living things, and each new cell gets a full copy of the genome."
        store.library.pages = [
            Folders.titled(Page(id: "b1", kind: "note", text: text), "Biology"),
            Folders.titled(Page(id: "b2", kind: "note", text: "Lab safety: goggles on, and label every sample before it goes in the centrifuge."), "Biology Lab"),
        ]
        await store.organizeAll(Grouper.group(store.library.inbox)) { _, _ in }
        XCTAssertEqual(store.library.projects.map(\.title).sorted(), ["Biology", "Biology Lab"])
        XCTAssertNil(store.matchingProject(title: "Biology Labs", author: nil, named: true))
        XCTAssertEqual(store.matchingProject(title: "biology  lab", author: nil, named: true)?.title, "Biology Lab")
    }

    /// "Choose albums" against the simulator's photo library: needs photo access granted to com.openstudy.shelf
    /// (`xcrun simctl privacy booted grant photos com.openstudy.shelf`); skipped otherwise. Makes two test
    /// albums the first time and reuses them after.
    func testEachAlbumBecomesItsOwnSet() async throws {
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
            throw XCTSkip("Photo access not granted to the host app")
        }
        let book = try await album("OpenStudy Test Atomic Habits", ["book_p12.png", "book_p13.png"])
        let biology = try await album("OpenStudy Test Biology", ["whiteboard.jpg"])
        let (store, importer) = importer()
        await importer.importAlbums([book, biology])
        let groups = Grouper.group(store.library.inbox)
        XCTAssertEqual(groups.first { $0.title == "OpenStudy Test Atomic Habits" }?.pageIds.count, 2, importer.message ?? "")
        XCTAssertEqual(groups.first { $0.title == "OpenStudy Test Biology" }?.pageIds.count, 1, importer.message ?? "")
        XCTAssertTrue(store.library.pages.allSatisfy { $0.assetId != nil })
        XCTAssertTrue(store.library.pages.allSatisfy { $0.setFrom == "album" }, "each page is marked as named by its album")
        XCTAssertEqual(store.library.events.last { $0.name == "import" }?.props?["kind"], .string("album"))
        // The same albums again add nothing: their photos are already here.
        await importer.importAlbums([book, biology])
        XCTAssertEqual(store.library.pages.count, 3)
    }

    private func findAlbum(_ title: String) -> PHAssetCollection? {
        var found: PHAssetCollection?
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil).enumerateObjects { c, _, stop in
            if c.localizedTitle == title { found = c; stop.pointee = true }
        }
        return found
    }

    private func album(_ title: String, _ images: [String]) async throws -> PHAssetCollection {
        if let existing = findAlbum(title), PHAsset.fetchAssets(in: existing, options: nil).count == images.count { return existing }
        let urls = try images.map(media)
        try await PHPhotoLibrary.shared().performChanges {
            let request = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: title)
            let added = urls.compactMap { PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: $0)?.placeholderForCreatedAsset }
            request.addAssets(added as NSArray)
        }
        return try XCTUnwrap(findAlbum(title))
    }
}
