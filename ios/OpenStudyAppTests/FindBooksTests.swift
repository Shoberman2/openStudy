import Photos
import UIKit
import XCTest
@testable import OpenStudy

/// "Find books in Photos" (spec 48) through the app's read path, with real Vision OCR: only pages of books are
/// kept; every other photo is looked at and forgotten.
@MainActor
final class FindBooksTests: XCTestCase {
    private func importer() -> (Store, Importer) {
        let store = Store(persist: false)
        store.library = Library()
        store.library.profile.onboarded = true
        let importer = Importer()
        importer.store = store
        return (store, importer)
    }

    private func media(_ name: String) throws -> UIImage {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: nil), "missing \(name)")
        return try XCTUnwrap(UIImage(contentsOfFile: url.path))
    }

    static let prose = """
    Small habits do not seem to matter much on any given day, yet the choices we repeat every morning slowly \
    decide who we become over the years. A reader who finishes ten pages before breakfast barely notices the \
    progress in a week, but by the end of the year the shelf holds a dozen finished books and a head full of \
    ideas that connect to one another. The trick is to make the next step so easy that skipping it feels \
    stranger than doing it, and to notice the quiet signals that tell you the system is working long before \
    the results arrive. Patience is not waiting; it is the steady practice of showing up when nothing seems \
    to change, trusting that the work compounds underneath the surface until it finally becomes visible.
    """

    /// A page drawn as a picture: `head` at the top, the prose (justified, like a printed book), `foot` below it.
    private func render(size: CGSize, head: String?, foot: String?, margin: CGFloat, font: CGFloat, statusBar: Bool = false) -> UIImage {
        UIGraphicsImageRenderer(size: size, format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).image { ctx in
            UIColor(red: 0.98, green: 0.97, blue: 0.95, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let small: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: font * 0.7), .foregroundColor: UIColor.darkGray]
            if statusBar {
                ("9:41" as NSString).draw(at: CGPoint(x: 90, y: 60), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 46)])
                ("100%" as NSString).draw(at: CGPoint(x: size.width - 200, y: 60), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 46)])
            }
            if let head {
                let w = (head as NSString).size(withAttributes: small).width
                (head as NSString).draw(at: CGPoint(x: (size.width - w) / 2, y: statusBar ? 175 : margin * 0.6), withAttributes: small)
            }
            let style = NSMutableParagraphStyle()
            style.alignment = .justified
            style.lineSpacing = font * 0.45
            let body: [NSAttributedString.Key: Any] = [.font: UIFont(name: "Georgia", size: font) ?? .systemFont(ofSize: font), .paragraphStyle: style, .foregroundColor: UIColor.black]
            let top: CGFloat = statusBar ? 330 : margin * 1.4
            let rect = CGRect(x: margin, y: top, width: size.width - 2 * margin, height: size.height - top - margin * 1.6)
            let used = (Self.prose as NSString).boundingRect(with: rect.size, options: .usesLineFragmentOrigin, attributes: body, context: nil)
            (Self.prose as NSString).draw(with: rect, options: .usesLineFragmentOrigin, attributes: body, context: nil)
            if let foot {
                let w = (foot as NSString).size(withAttributes: small).width
                let y = statusBar ? size.height - 170 : top + used.height + font * 2.2
                (foot as NSString).draw(at: CGPoint(x: (size.width - w) / 2, y: y), withAttributes: small)
            }
        }
    }

    private func kept(_ image: UIImage, screenshot: Bool = false) async -> Bool {
        // The importer holds its store weakly: keep it for the read.
        let (store, importer) = importer()
        let read = await importer.read(ImageInput(image: image, isScreenshotAsset: screenshot, booksOnly: true))
        withExtendedLifetime(store) {}
        return read != nil
    }

    func testOnlyBookPagesAreKept() async throws {
        // Apple Books screenshots (Media/make.py): "Atomic Habits" above, "Page 12 of 280" below.
        for name in ["book_p12.png", "book_p13.png", "book_p14.png"] {
            let ok = await kept(try media(name), screenshot: true)
            XCTAssertTrue(ok, name)
        }
        // A whiteboard, a vocab list and a photo with no text are forgotten.
        for name in ["whiteboard.jpg", "vocab.png", "landscape.jpg"] {
            let ok = await kept(try media(name))
            XCTAssertFalse(ok, name)
        }
        let phone = CGSize(width: 1179, height: 2556)
        // A screenshot of an article: plenty of prose, but no page number or reading progress.
        let article = await kept(render(size: phone, head: "news.example.com", foot: nil, margin: 90, font: 50, statusBar: true), screenshot: true)
        XCTAssertFalse(article, "an article screenshot")
        let reader = await kept(render(size: phone, head: "Deep Work", foot: "Page 3 of 200", margin: 90, font: 50, statusBar: true), screenshot: true)
        XCTAssertTrue(reader, "a reading app's page")
        // A photo of a printed page: kept with its page number set apart below the text, forgotten without one.
        let paper = CGSize(width: 1500, height: 2000)
        let printed = await kept(render(size: paper, head: nil, foot: "47", margin: 150, font: 44))
        XCTAssertTrue(printed, "a printed page with its number")
        let letter = await kept(render(size: paper, head: nil, foot: nil, margin: 150, font: 44))
        XCTAssertFalse(letter, "printed text with no page number")
    }

    /// Against the simulator's photo library, with the library saved to a temporary folder as on a phone:
    /// needs the Media added (`xcrun simctl addmedia booted ...`) and photo access granted to
    /// com.openstudy.shelf; skipped otherwise.
    func testFindBooksInPhotosKeepsOnlyTheBookPages() async throws {
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
            throw XCTSkip("Photo access not granted to the host app")
        }
        let all = PHAsset.fetchAssets(with: .image, options: nil)
        guard all.count >= 8 else { throw XCTSkip("Photo library has \(all.count) images; add the test media first") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("os-books-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = Store(persist: true, directory: dir)
        store.library = Library()
        store.library.profile.onboarded = true
        let importer = Importer()
        importer.store = store
        await importer.findBooksInPhotos()
        let message = try XCTUnwrap(importer.message)
        XCTAssertEqual(message, "Checked \(Importer.count(all.count)) of \(Importer.count(all.count)) photos. Found 3 book pages. Sort makes a set for each book.")
        let pages = store.library.pages
        XCTAssertEqual(pages.compactMap(\.pageNumber).sorted(), [12, 13, 14], message)
        XCTAssertTrue(pages.allSatisfy { $0.header == "Atomic Habits" && $0.assetId != nil }, "nothing but the book's pages is kept")
        XCTAssertEqual(Grouper.group(store.library.inbox).map(\.title), ["Atomic Habits"])
        // Only what was found is logged: not how many other photos there were.
        let scan = try XCTUnwrap(store.library.events.last { $0.name == "library_scan" })
        XCTAssertEqual(scan.props, ["source": .string("books"), "found": .number(3)])
        XCTAssertEqual(store.library.events.last { $0.name == "import" }?.props?["source"], .string("books"))

        // On disk: the kept pages, and the ids of the photos looked at, kept out of the phone's backups.
        let checked = try JSONDecoder().decode([String].self, from: Data(contentsOf: store.checkedBooksURL))
        XCTAssertEqual(Set(checked), Set((0..<all.count).map { all.object(at: $0).localIdentifier }))
        XCTAssertEqual(store.checkedBooksURL.deletingLastPathComponent(), store.deviceOnlyURL)
        XCTAssertEqual(try store.deviceOnlyURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        let relaunched = Store(persist: true, directory: dir)
        XCTAssertEqual(relaunched.library.pages.count, 3, "the pages were written before their photos were noted as looked at")

        // The next run looks at new photos only; Reset forgets the photos looked at.
        let again = Importer()
        again.store = relaunched
        await again.findBooksInPhotos()
        XCTAssertEqual(again.message, "No new photos to check.")
        relaunched.reset()
        XCTAssertFalse(FileManager.default.fileExists(atPath: relaunched.checkedBooksURL.path))
    }

    /// A Reset while the sweep is reading stops it: nothing it read reaches the emptied library, and no ids
    /// of photos it looked at are kept.
    func testAResetDuringTheSweepKeepsNothingOfIt() async throws {
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
            throw XCTSkip("Photo access not granted to the host app")
        }
        guard PHAsset.fetchAssets(with: .image, options: nil).count >= 8 else { throw XCTSkip("Add the test media first") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("os-books-reset-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = Store(persist: true, directory: dir)
        store.library = Library()
        store.library.profile.onboarded = true
        let importer = Importer()
        importer.store = store
        let sweep = Task { await importer.findBooksInPhotos() }
        // Reset as soon as the photos are listed and the first ones are being read.
        let deadline = Date().addingTimeInterval(20)
        while importer.total == 0 && Date() < deadline { try await Task.sleep(nanoseconds: 2_000_000) }
        XCTAssertGreaterThan(importer.total, 0)
        XCTAssertEqual(importer.done, 0, "reset before the first photos are added")
        store.reset()
        await sweep.value
        XCTAssertEqual(store.library.pages.count, 0)
        XCTAssertFalse(store.library.events.contains { $0.name == "library_scan" || $0.name == "import" })
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.checkedBooksURL.path))
        XCTAssertFalse(importer.running)
    }
}
