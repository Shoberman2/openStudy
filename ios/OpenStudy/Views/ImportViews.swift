import Photos
import PhotosUI
import VisionKit
import SwiftUI
import UniformTypeIdentifiers

struct ImportSheet: View {
    @EnvironmentObject var store: Store
    @EnvironmentObject var importer: Importer
    @Environment(\.dismiss) var dismiss
    @State private var picked: [PhotosPickerItem] = []
    @State private var pasting = false
    @State private var files = false
    /// The Files picker is choosing folders, not files (spec 47).
    @State private var pickFolder = false
    @State private var albums = false
    @State private var scanning = false
    @State private var camera = false
    @State private var appleNotes = false

    static let fileTypes: [UTType] = [.pdf, .plainText, .text, .html, .image, .json,
                                      UTType(filenameExtension: "md") ?? .plainText,
                                      UTType(filenameExtension: "pptx") ?? .data,
                                      UTType(filenameExtension: "docx") ?? .data]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Add material").font(Typo.title).foregroundStyle(Palette.ink)
                Spacer()
                IconButton(systemName: "xmark", label: "Close") { dismiss() }
            }
            if importer.running {
                VStack(alignment: .leading, spacing: 12) {
                    Text(importer.stage).font(Typo.headline).foregroundStyle(Palette.ink).lineLimit(2)
                    ProgressBar(value: importer.progress)
                    if importer.total > 0 {
                        Text(importer.sweeping ? importer.sweepText : "\(importer.done) of \(importer.total) done, \(importer.imported) \(importer.imported == 1 ? "page" : "pages") added")
                            .font(Typo.small).foregroundStyle(Palette.muted)
                            .monospacedDigit()
                    }
                    Button("Stop") { importer.cancel() }.buttonStyle(.chunky(.secondary))
                }
                .padding(.top, 6)
                Spacer()
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Drop anything: screenshots, photos of notes or a whiteboard, PDFs, slides, docs.")
                            .font(Typo.rounded(15, .medium)).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        if let m = importer.message {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.green)
                                Text(m).font(Typo.bodyBold).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(RoundedRectangle(cornerRadius: 14).fill(Palette.greenSoft))
                        }
                        Button { pickFolder = false; files = true } label: { row("Import files", "doc.badge.plus", "PDF, PowerPoint (.pptx), Word (.docx), text, images") }
                            .buttonStyle(TileStyle())
                        Button { pickFolder = true; files = true } label: { row("Import a folder", "folder", "Every file inside, from Files or iCloud Drive. Each folder becomes its own set.") }
                            .buttonStyle(TileStyle())
                        PhotosPicker(selection: $picked, maxSelectionCount: nil, selectionBehavior: .ordered, matching: .images, photoLibrary: .shared()) {
                            row("Choose photos", "photo.on.rectangle", "Screenshots, notes, slides, the whiteboard")
                        }
                        .buttonStyle(TileStyle())
                        Button { albums = true } label: { row("Choose albums", "rectangle.stack", "Every photo in an album. Each album becomes its own set.") }
                            .buttonStyle(TileStyle())
                        Button { scanning = true } label: { row("Scan notes or a whiteboard", "doc.viewfinder", VNDocumentCameraViewController.isSupported ? "Straightens the page for you" : "Needs a device camera") }
                            .buttonStyle(TileStyle(state: VNDocumentCameraViewController.isSupported ? .normal : .disabled))
                            .disabled(!VNDocumentCameraViewController.isSupported)
                        if UIImagePickerController.isSourceTypeAvailable(.camera) {
                            Button { camera = true } label: { row("Take a photo", "camera", "One page or board at a time") }
                                .buttonStyle(TileStyle())
                        }
                        Button { Task { await importer.findNotesInPhotos() } } label: {
                            row("Find notes in Photos", "photo.stack", "Checks every photo for notes, book pages and slides. Next time, only new ones.")
                        }
                        .buttonStyle(TileStyle())
                        Button { Task { await importer.findBooksInPhotos() } } label: {
                            row("Find books in Photos", "books.vertical", "Keeps only pages from books, a set for each book. Read on this iPhone; nothing else is kept.")
                        }
                        .buttonStyle(TileStyle())
                        .accessibilityIdentifier("find-books")
                        Button { appleNotes = true } label: {
                            row("Bring in Apple Notes", "note.text", "All your notes at once, with a Shortcut or from your Mac")
                        }
                        .buttonStyle(TileStyle())
                        Button { pasting = true } label: { row("Paste from Notes", "doc.on.clipboard", "Apple Books excerpts keep their book title") }
                            .buttonStyle(TileStyle())
                        Text("Keynote or Google Slides? Export to .pptx or .pdf first.")
                            .font(Typo.rounded(13, .medium)).foregroundStyle(Palette.muted)
                            .padding(.top, 2)
                    }
                }
                if store.inboxCount > 0 {
                    Button("Sort \(store.inboxCount) new \(store.inboxCount == 1 ? "page" : "pages")") {
                        dismiss()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { if store.path.last != .sort { store.path.append(.sort) } }
                    }
                    .buttonStyle(.chunky)
                }
            }
        }
        .padding(20)
        .presentationDetents([.large])
        .presentationBackground(Palette.paper)
        .interactiveDismissDisabled(importer.running)
        .onAppear {
            importer.message = nil
            #if DEBUG
            if DebugLaunch.screen == "albums" { albums = true }
            #endif
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            Task { await importer.importPicked(items) }
        }
        .sheet(isPresented: $pasting) { PasteNotesSheet() }
        .sheet(isPresented: $appleNotes) { AppleNotesSheet(onOpenFile: { appleNotes = false; pickFolder = false; DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { files = true } }) }
        .sheet(isPresented: $albums) { AlbumPickerSheet().environmentObject(importer) }
        .fullScreenCover(isPresented: $scanning) {
            DocumentScanner { images in
                scanning = false
                if !images.isEmpty { Task { await importer.importScans(images) } }
            }
            .ignoresSafeArea()
        }
        .fullScreenCover(isPresented: $camera) {
            CameraPicker { image in
                camera = false
                if let image { Task { await importer.importImages([ImageInput(image: image, date: Date())], kind: "camera") } }
            }
            .ignoresSafeArea()
        }
        // One picker for files and folders: SwiftUI shows only one fileImporter per view.
        .fileImporter(isPresented: $files, allowedContentTypes: pickFolder ? [.folder] : Self.fileTypes, allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            let folders = pickFolder
            Task { if folders { await importer.importFolders(urls) } else { await importer.importFiles(urls) } }
        }
    }

    func row(_ title: String, _ icon: String, _ detail: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.system(size: 20, weight: .semibold)).frame(width: 28).foregroundStyle(Palette.blue)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typo.bodyBold).foregroundStyle(Palette.ink)
                Text(detail).font(Typo.rounded(14, .medium)).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }
}

/// "Choose albums" (spec 47): the Photos albums, each with its first photo and how many photos it has. The
/// chosen ones are read whole, and each becomes its own study set, named after the album.
struct AlbumPickerSheet: View {
    @EnvironmentObject var importer: Importer
    @Environment(\.dismiss) var dismiss
    @State private var access: PHAuthorizationStatus = .notDetermined
    @State private var loaded = false
    @State private var albums: [Album] = []
    /// Album ids in the order they were chosen.
    @State private var chosen: [String] = []

    struct Album: Identifiable {
        let collection: PHAssetCollection
        let title: String
        let count: Int
        let cover: PHAsset?
        var id: String { collection.localIdentifier }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Choose Albums").font(Typo.title).foregroundStyle(Palette.ink)
                Spacer()
                IconButton(systemName: "xmark", label: "Close") { dismiss() }
            }
            Text("Each album becomes its own study set, named after it.")
                .font(Typo.rounded(15, .medium)).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if !loaded {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                Spacer()
            } else if access != .authorized && access != .limited {
                notice("Photo access is off. Turn it on in Settings to choose albums.")
                Spacer()
            } else {
                if access == .limited { notice("OpenStudy sees only the photos you allowed. Allow all photos in Settings to bring in whole albums.") }
                if albums.isEmpty {
                    Text("No albums with photos yet. In Photos, make one album per book, then come back.")
                        .font(Typo.body).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8)
                    Spacer()
                } else {
                    ScrollView {
                        LazyVStack(spacing: 4) {
                            ForEach(albums) { album in albumRow(album) }
                        }
                    }
                }
                Button(chosen.isEmpty ? "Add albums" : "Add \(chosen.count) \(chosen.count == 1 ? "album" : "albums")") {
                    let pick = chosen.compactMap { id in albums.first { $0.id == id }?.collection }
                    dismiss()
                    Task { await importer.importAlbums(pick) }
                }
                .buttonStyle(.chunky)
                .disabled(chosen.isEmpty)
            }
        }
        .padding(20)
        .presentationDetents([.large])
        .presentationBackground(Palette.paper)
        .sensoryFeedback(.selection, trigger: chosen)
        .task { await load() }
    }

    func notice(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(Typo.body).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
            Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) } }
                .font(Typo.bodyBold)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Palette.shelf))
    }

    func albumRow(_ album: Album) -> some View {
        let on = chosen.contains(album.id)
        return Button {
            if on { chosen.removeAll { $0 == album.id } } else { chosen.append(album.id) }
        } label: {
            HStack(spacing: 14) {
                AlbumCover(asset: album.cover)
                VStack(alignment: .leading, spacing: 2) {
                    Text(album.title).font(Typo.bodyBold).foregroundStyle(Palette.ink).lineLimit(2)
                    Text(album.count == 1 ? "1 photo" : "\(Importer.count(album.count)) photos").font(Typo.small).foregroundStyle(Palette.muted)
                }
                Spacer(minLength: 0)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(on ? Palette.blue : Palette.line)
            }
            .padding(.vertical, 8).padding(.horizontal, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    func load() async {
        access = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        guard access == .authorized || access == .limited else { loaded = true; return }
        // Counting every album's photos takes a moment in a big library: off the main thread.
        albums = await Task.detached { Self.photoAlbums() }.value
        loaded = true
    }

    /// Albums with at least one photo, by name.
    nonisolated static func photoAlbums() -> [Album] {
        let images = PHFetchOptions()
        images.predicate = NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue)
        var found: [Album] = []
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil).enumerateObjects { c, _, _ in
            let assets = PHAsset.fetchAssets(in: c, options: images)
            guard assets.count > 0 else { return }
            found.append(Album(collection: c, title: c.localizedTitle ?? "Album", count: assets.count, cover: assets.firstObject))
        }
        return found.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }
}

/// An album's first photo, small and square.
struct AlbumCover: View {
    let asset: PHAsset?
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Palette.shelf)
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: "photo").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.muted)
            }
        }
        .frame(width: 56, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .task(id: asset?.localIdentifier) {
            guard let asset else { return }
            image = await Self.thumbnail(asset)
        }
    }

    /// A small picture already on the phone: a cover never downloads a photo from iCloud.
    static func thumbnail(_ asset: PHAsset) async -> UIImage? {
        let req = PHImageRequestOptions()
        req.deliveryMode = .fastFormat
        req.resizeMode = .fast
        req.isNetworkAccessAllowed = false
        return await withCheckedContinuation { cont in
            var resumed = false
            PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: 168, height: 168), contentMode: .aspectFill, options: req) { image, _ in
                if !resumed { resumed = true; cont.resume(returning: image) }
            }
        }
    }
}

/// VisionKit document camera (perspective corrected scans).
struct DocumentScanner: UIViewControllerRepresentable {
    var onFinish: ([UIImage]) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(onFinish) }
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let vc = VNDocumentCameraViewController()
        vc.delegate = context.coordinator
        return vc
    }
    func updateUIViewController(_ vc: VNDocumentCameraViewController, context: Context) {}

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let onFinish: ([UIImage]) -> Void
        init(_ f: @escaping ([UIImage]) -> Void) { onFinish = f }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            onFinish((0..<scan.pageCount).map { scan.imageOfPage(at: $0) })
        }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { onFinish([]) }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) { onFinish([]) }
    }
}

/// Camera capture of any photo.
struct CameraPicker: UIViewControllerRepresentable {
    var onFinish: (UIImage?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(onFinish) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let p = UIImagePickerController()
        p.sourceType = .camera
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onFinish: (UIImage?) -> Void
        init(_ f: @escaping (UIImage?) -> Void) { onFinish = f }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onFinish(info[.originalImage] as? UIImage)
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onFinish(nil) }
    }
}

/// iOS gives apps no access to the Notes app, so notes arrive through a Shortcut or a Mac export (spec 9.2).
struct AppleNotesSheet: View {
    @Environment(\.dismiss) var dismiss
    var onOpenFile: () -> Void
    @State private var showMac = false

    static let steps = [
        "Open Shortcuts and make a new shortcut.",
        "Add Find Notes. Leave it on All Notes.",
        "Add Repeat with Each.",
        "Inside the repeat, add a Text action with these lines: === OpenStudy note ===, then Title: and the Repeat Item's Name, then Folder: and its Folder, then its Body.",
        "After End Repeat, add Combine Text and pick New Lines.",
        "Add Copy to Clipboard.",
        "Add Open URLs with openstudy://import-notes",
    ]
    static let macSteps = [
        "On your Mac, open Terminal in the OpenStudy folder.",
        "Type this line and press Return:\nnode web/scripts/export-notes.mjs",
        "If your Mac asks, let Terminal control Notes.",
        "Put the new file, apple-notes.json, in iCloud Drive.",
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Bring in Apple Notes").font(Typo.title).foregroundStyle(Palette.ink)
                Spacer()
                IconButton(systemName: "xmark", label: "Close") { dismiss() }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Apple does not let apps read Notes directly. A Shortcut can copy every note for you, and OpenStudy picks them up from there. You only build it once.")
                        .font(Typo.rounded(15, .medium)).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("On this iPhone").font(Typo.headline).foregroundStyle(Palette.ink)
                    list(Self.steps)
                    Button {
                        UIPasteboard.general.string = AppleNotes.bridgeMarker
                    } label: { Label("Copy the first line", systemImage: "doc.on.doc") }
                        .buttonStyle(.chunky(.secondary, height: 48))
                    Text("Run the shortcut whenever you want. Notes you already added are skipped.")
                        .font(Typo.small).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    Text("From a notes file").font(Typo.headline).foregroundStyle(Palette.ink).padding(.top, 6)
                    Text("Already have your notes in a file called apple-notes.json? Save it to iCloud Drive or this iPhone, then open it here.")
                        .font(Typo.body).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                    Button { withAnimation(Motion.quick) { showMac.toggle() } } label: {
                        HStack {
                            Text("How to export on a Mac").font(Typo.bodyBold).foregroundStyle(Palette.ink)
                            Spacer()
                            Image(systemName: showMac ? "chevron.up" : "chevron.down").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.muted)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if showMac { list(Self.macSteps) }
                    Button("Open notes file", action: onOpenFile).buttonStyle(.chunky)
                }
            }
        }
        .padding(20)
        .presentationBackground(Palette.paper)
    }

    private func list(_ steps: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(steps, id: \.self) { step in
                HStack(alignment: .top, spacing: 10) {
                    Circle().fill(Palette.blue).frame(width: 7, height: 7).padding(.top, 8)
                    Text(step).font(Typo.body).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

struct PasteNotesSheet: View {
    @EnvironmentObject var importer: Importer
    @Environment(\.dismiss) var dismiss
    @State private var text = ""

    var preview: [ParsedExcerpt] {
        // Text from the OpenStudy Shortcut: one entry per note.
        if AppleNotes.hasBridgeMarker(text) { return AppleNotes.parseBridgeText(text).map { ParsedExcerpt(text: $0.text ?? "", title: $0.title, author: nil, fromFooter: false) } }
        return NotesParser.parse(text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Paste from Notes").font(Typo.title).foregroundStyle(Palette.ink)
                Spacer()
                IconButton(systemName: "xmark", label: "Close") { dismiss() }
            }
            Text("Copy excerpts in Notes, then paste them here. Lines that end with \u{201C}Excerpt From\u{201D} keep their book and author.")
                .font(Typo.rounded(15, .medium)).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                if let s = UIPasteboard.general.string, !s.isEmpty {
                    text = text.isEmpty ? s : text + "\n\n" + s
                }
            } label: {
                Label("Paste from clipboard", systemImage: "doc.on.clipboard")
            }
            .buttonStyle(.chunky(.secondary, height: 48))
            TextEditor(text: $text)
                .font(Typo.serif(17))
                .scrollContentBackground(.hidden)
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 14).fill(Palette.shelf))
                .overlay(alignment: .topLeading) {
                    if text.isEmpty {
                        Text("Or type and paste here").font(Typo.serif(17)).foregroundStyle(Palette.muted).padding(16).allowsHitTesting(false)
                    }
                }
            let p = preview
            if !p.isEmpty {
                let books = Set(p.compactMap(\.title)).count
                Text("\(p.count) \(p.count == 1 ? "page" : "pages")\(books > 0 ? " from \(books) \(books == 1 ? "book" : "books")" : "")")
                    .font(Typo.small).foregroundStyle(Palette.muted)
            }
            Button("Add \(p.count) \(p.count == 1 ? "page" : "pages")") {
                _ = importer.importText(text)
                dismiss()
            }
            .buttonStyle(.chunky)
            .disabled(p.isEmpty)
        }
        .padding(20)
        .presentationBackground(Palette.paper)
    }
}
