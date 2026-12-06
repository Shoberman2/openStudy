import Foundation

/// Whole folders and albums (spec 47): every file in a chosen folder is read, and each folder becomes its
/// own study set, named after it. The same rules as the web (`web/src/engine/folders.ts`).
enum Folders {
    /// The study set a file belongs to, from its path (the chosen folder's name first): the folder directly
    /// inside the chosen one (a folder of book folders gives one set per book, deeper folders included), or
    /// the chosen folder itself for its own files.
    static func setName(_ path: [String]) -> String? {
        let parts = path.filter { !$0.isEmpty }
        return (parts.count >= 3 ? parts[1] : parts.count == 2 ? parts[0] : nil).flatMap(cleanName)
    }

    /// A folder's or album's name as a set title: runs of spaces made one, nothing at the ends.
    static func cleanName(_ name: String) -> String? {
        let clean = name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return clean.isEmpty ? nil : clean
    }

    /// Hidden files and folders (".DS_Store", ".git") are never read.
    static func isHidden(_ path: [String]) -> Bool { path.contains { $0.hasPrefix(".") } }

    /// A page once its set is known: a Books excerpt names its own book (`verbatim`), so it keeps that
    /// title; every other page takes the folder's or album's name.
    static func titled(_ page: Page, _ set: String?) -> Page {
        guard let set else { return page }
        if page.verbatim == true, let own = page.suggestedTitle?.trimmingCharacters(in: .whitespaces), !own.isEmpty { return page }
        var p = page
        p.suggestedTitle = set
        return p
    }

    /// The files the iPhone reads (spec 8.2): the same list as the Import files picker.
    static let readable: Set<String> = ["pdf", "pptx", "docx", "txt", "md", "markdown", "text", "html", "htm",
                                        "jpg", "jpeg", "png", "heic", "heif", "tif", "tiff", "gif", "webp", "bmp"]

    struct Listing: Equatable {
        /// Files to read, in the order the Files app lists them, each with its study set.
        var files: [(url: URL, set: String?)]
        /// Files left out because OpenStudy cannot read them (hidden files are not counted).
        var leftOut: Int

        static func == (a: Listing, b: Listing) -> Bool {
            a.leftOut == b.leftOut && a.files.map(\.url.path) == b.files.map(\.url.path) && a.files.map(\.set) == b.files.map(\.set)
        }
    }

    /// Every file inside the chosen folders, sub-folders walked to the bottom. A file still in iCloud
    /// (an older ".name.icloud" placeholder) is listed by its real name, to be downloaded when read.
    static func list(_ folders: [URL], fileManager fm: FileManager = .default) -> Listing {
        var out: [(url: URL, path: [String])] = []
        var leftOut = 0
        for folder in folders {
            let root = folder.standardizedFileURL.resolvingSymlinksInPath()
            guard let walk = fm.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey], options: [.skipsPackageDescendants]) else { continue }
            for case let url as URL in walk {
                let rel = Array(url.standardizedFileURL.resolvingSymlinksInPath().pathComponents.dropFirst(root.pathComponents.count))
                var name = url.lastPathComponent
                var file = url
                let placeholder = name.hasPrefix(".") && name.hasSuffix(".icloud") && name.count > 8
                if placeholder {
                    name = String(name.dropFirst().dropLast(7))
                    file = url.deletingLastPathComponent().appendingPathComponent(name)
                }
                let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
                if !placeholder && isHidden([name]) {
                    if isDir { walk.skipDescendants() }
                    continue
                }
                if isDir { continue }
                guard readable.contains((name as NSString).pathExtension.lowercased()) else { leftOut += 1; continue }
                out.append((file, [root.lastPathComponent] + rel.dropLast() + [name]))
            }
        }
        // Folders first by name, then files: "Page 2" before "Page 10", as the Files app shows them.
        let ordered = out.enumerated().sorted { a, b in
            let c = a.element.path.joined(separator: "/").localizedStandardCompare(b.element.path.joined(separator: "/"))
            return c == .orderedSame ? a.offset < b.offset : c == .orderedAscending
        }
        return Listing(files: ordered.map { ($0.element.url, setName($0.element.path)) }, leftOut: leftOut)
    }
}
