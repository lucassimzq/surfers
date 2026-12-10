import AVFoundation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A file in the message box, before you send it. Same rules as the Mac's "+": up to 10 at a time,
/// 30 MB each, uploaded as soon as you pick it so Send is instant.
struct PendingFile: Identifiable {
    enum State {
        case uploading
        case ready(Attachment)
        case failed(String)
    }

    let id = UUID()
    var name: String
    var size: Int
    var mime: String
    /// Still being read from Photos, Files or the clipboard: the chip is there at once, its picture and name follow.
    var reading = false
    /// How much of it has gone to your computer, 0 to 1, while it uploads. Nil before the first part is out.
    var sent: Double? = nil
    /// A small picture for images and video frames.
    var preview: UIImage?
    /// Raw text when this chip came from a long paste, so "Inline" can put it back in the box.
    var snippet: String? = nil
    var state: State = .uploading
    /// The file itself, kept only while its upload failed, so Retry can send it again. Nil for one over a limit:
    /// trying again wouldn't change that.
    var source: PickedFile? = nil

    var isVideo: Bool { mime.hasPrefix("video/") }
    var attachment: Attachment? { if case .ready(let a) = state { return a } else { return nil } }
    var uploading: Bool { if case .uploading = state { return true } else { return false } }
    var error: String? { if case .failed(let e) = state { return e } else { return nil } }
}

/// A picked file, read into memory and ready to upload (or marked oversized without loading huge videos into RAM).
struct PickedFile {
    let data: Data
    let name: String
    let mime: String
    var preview: UIImage? = nil
    /// Reported byte size when the file was too large to load into memory.
    var byteCount: Int? = nil
    /// Raw text when created from a long paste, for 1-tap inline undo.
    var snippet: String? = nil

    var size: Int { byteCount ?? data.count }
}

/// Things picked or pasted that still have to be read. The chips show at once from `hints`; `load` reads one, off the
/// main thread where it can (a big photo takes a moment to fetch from iCloud, convert from HEIC and shrink).
struct ReadingFiles: Sendable {
    struct Hint: Sendable {
        /// Known for a file from Files; a photo gets its name once read.
        var name = ""
        var mime: String
    }

    let hints: [Hint]
    let load: @Sendable (Int) async -> PickedFile?
}

/// A video exported from the Photos library into a temporary file so we can check its size and generate a frame thumbnail.
struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let ext = received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("surfers-video-\(UUID().uuidString).\(ext)")
            try FileManager.default.copyItem(at: received.file, to: dest)
            return Self(url: dest)
        }
    }
}

enum AttachLimits {
    static let maxFile = 30 * 1024 * 1024
    static let maxFiles = 10
}

extension AppStore {
    /// Adds files to a chat's draft and uploads each one right away.
    func attach(_ picked: [PickedFile], to key: String, project: String) {
        let room = AttachLimits.maxFiles - (draftFiles[key]?.count ?? 0)
        for (i, f) in picked.enumerated() {
            var p = PendingFile(name: f.name, size: f.size, mime: f.mime, preview: f.preview, snippet: f.snippet)
            if i >= room {
                p.state = .failed("Attach up to \(AttachLimits.maxFiles) files at a time.")
            } else if f.size > AttachLimits.maxFile {
                p.state = .failed("Bigger than \(AttachLimits.maxFile / 1024 / 1024) MB.")
            } else if p.preview == nil, f.mime.hasPrefix("image/") {
                p.preview = Pick.thumbnail(f.data)
            }
            draftFiles[key, default: []].append(p)
            if p.uploading { upload(f, as: p.id, to: key, project: project) }
        }
        // One buzz for a pick with files over a limit, which fail before any upload.
        if draftFiles[key]?.suffix(picked.count).contains(where: { $0.error != nil }) == true {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }

    /// Adds a chip at once for each thing still being read, so a paste or a pick shows right away, then reads them
    /// side by side, fills each chip in (its picture, its name) and uploads it. Before, nothing showed until every
    /// one had been read, converted and shrunk, one after another: bigger pictures meant a longer blank wait.
    @discardableResult
    func attach(reading files: ReadingFiles, to key: String, project: String) -> [Task<Void, Never>] {
        let room = AttachLimits.maxFiles - (draftFiles[key]?.count ?? 0)
        var tasks: [Task<Void, Never>] = []
        for (i, hint) in files.hints.enumerated() {
            var p = PendingFile(name: hint.name, size: 0, mime: hint.mime, reading: true)
            if i >= room { p.state = .failed("Attach up to \(AttachLimits.maxFiles) files at a time.") }
            draftFiles[key, default: []].append(p)
            guard p.uploading else { continue }
            let id = p.id
            let load = files.load
            tasks.append(Task { @MainActor in
                // Read, converted and shrunk away from the main thread: the chat keeps moving meanwhile.
                let read = await Task.detached(priority: .userInitiated) { () -> (PickedFile, UIImage?)? in
                    guard let f = await load(i) else { return nil }
                    return (f, f.preview ?? (f.mime.hasPrefix("image/") && f.size <= AttachLimits.maxFile ? Pick.thumbnail(f.data) : nil))
                }.value
                // Taken out with its x meanwhile: nothing to fill in or send.
                guard draftFiles[key]?.contains(where: { $0.id == id }) == true else { return }
                guard let (f, preview) = read else {
                    update(key, id) { $0.reading = false; $0.name = $0.name.isEmpty ? "File" : $0.name; $0.state = .failed("Couldn't read it. Try picking it again.") }
                    UINotificationFeedbackGenerator().notificationOccurred(.error)
                    return
                }
                update(key, id) {
                    $0.reading = false
                    $0.name = f.name
                    $0.size = f.size
                    $0.mime = f.mime
                    $0.preview = preview
                    $0.snippet = f.snippet
                    if f.size > AttachLimits.maxFile { $0.state = .failed("Bigger than \(AttachLimits.maxFile / 1024 / 1024) MB.") }
                }
                if f.size > AttachLimits.maxFile { UINotificationFeedbackGenerator().notificationOccurred(.error) }
                if f.size <= AttachLimits.maxFile { upload(f, as: id, to: key, project: project) }
            })
        }
        return tasks
    }

    /// Sends one file of the draft to your computer, with how far it is on its chip. A failure says why in words that
    /// say what to fix (MacAPI.why), buzzes, and keeps the file so Retry can send it again.
    private func upload(_ f: PickedFile, as id: UUID, to key: String, project: String) {
        guard let api else {
            update(key, id) { $0.state = .failed("Can't reach your \(Desktop.word)"); $0.source = f }
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            return
        }
        Task { @MainActor in
            do {
                let att = try await api.upload(project: project, name: f.name, mime: f.mime, data: f.data) { [weak self] part in
                    self?.update(key, id) { if $0.uploading { $0.sent = part } }
                }
                update(key, id) { $0.state = .ready(att); $0.source = nil }
            } catch {
                update(key, id) { $0.state = .failed(why(error)); $0.source = f }
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
        }
    }

    /// Retry on a file that didn't attach: uploads it again, in place.
    func retryFile(_ id: UUID, in key: String, project: String) {
        guard let f = draftFiles[key]?.first(where: { $0.id == id }), f.error != nil, let source = f.source else { return }
        update(key, id) { $0.state = .uploading; $0.sent = nil }
        upload(source, as: id, to: key, project: project)
    }

    /// Retry on Send's question: every file in the box that didn't attach and can be tried again.
    func retryFiles(in key: String, project: String) {
        for f in draftFiles[key] ?? [] where f.error != nil && f.source != nil { retryFile(f.id, in: key, project: project) }
    }

    /// The x on a file in the message box.
    func dropFile(_ id: UUID, from key: String) {
        draftFiles[key]?.removeAll { $0.id == id }
        if draftFiles[key]?.isEmpty == true { draftFiles[key] = nil }
    }

    /// Removes a pasted-text chip and puts its raw text back into the message box.
    func inlineSnippet(_ id: UUID, from key: String) {
        guard let item = draftFiles[key]?.first(where: { $0.id == id }), let raw = item.snippet else { return }
        dropFile(id, from: key)
        let current = drafts[key] ?? ""
        drafts[key] = current.isEmpty ? raw : current + "\n" + raw
    }

    private func update(_ key: String, _ id: UUID, _ change: (inout PendingFile) -> Void) {
        guard let i = draftFiles[key]?.firstIndex(where: { $0.id == id }) else { return }
        change(&draftFiles[key]![i])
    }
}

/// Reading what the pickers hand back.
enum Pick {
    /// A photo or video from the Photos library. Videos are exported to a temporary file so large ones don't blow up RAM
    /// and get a frame thumbnail; images stay PNG/JPEG/GIF/WebP or convert from HEIC to JPEG.
    static func media(_ item: PhotosPickerItem) async -> PickedFile? {
        let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .movie) || $0.conforms(to: .audiovisualContent) }
        if isVideo {
            guard let movie = try? await item.loadTransferable(type: PickedMovie.self) else { return nil }
            defer { try? FileManager.default.removeItem(at: movie.url) }
            return await video(movie.url, type: item.supportedContentTypes.first)
        }
        return await photo(item)
    }

    /// Photos come as HEIC on most iPhones. The agent can only look at PNG, JPEG, GIF and WebP,
    /// so anything else is turned into a JPEG first. Named like the Mac names a pasted image.
    static func photo(_ item: PhotosPickerItem) async -> PickedFile? {
        guard let data = try? await item.loadTransferable(type: Data.self) else { return nil }
        return image(data, type: item.supportedContentTypes.first)
    }

    /// Reads a video file from disk, generating a first-frame thumbnail and skipping the full read if it exceeds the limit.
    static func video(_ url: URL, type: UTType? = nil, name customName: String? = nil) async -> PickedFile? {
        let ext = url.pathExtension.isEmpty ? (type?.preferredFilenameExtension ?? "mov") : url.pathExtension
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? type?.preferredMIMEType ?? "video/quicktime"
        let name = customName ?? stampName(prefix: "Video", ext: ext)
        let preview = await videoThumbnail(url)
        let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if fileSize > AttachLimits.maxFile {
            return PickedFile(data: Data(), name: name, mime: mime, preview: preview, byteCount: fileSize)
        }
        guard let data = try? Data(contentsOf: url) else { return nil }
        return PickedFile(data: data, name: name, mime: mime, preview: preview)
    }

    /// Extracts a small thumbnail from a video file on disk.
    static func videoThumbnail(_ url: URL) async -> UIImage? {
        let asset = AVURLAsset(url: url)
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 168, height: 168)
        guard let cg = try? await gen.image(at: .zero).image else { return nil }
        return UIImage(cgImage: cg)
    }

    /// A small picture of an image for its chip, made from the file's own bytes without opening it at full size
    /// (a 12-megapixel photo is 48 MB once open). Safe off the main thread.
    static func thumbnail(_ data: Data, side: CGFloat = 168) -> UIImage? {
        guard let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        return UIImage(cgImage: cg)
    }

    /// A picture's bytes, kept if the agent can look at them, else turned into a JPEG. Photos and pastes share it.
    static func image(_ data: Data, type: UTType?) -> PickedFile? {
        let keep: [UTType] = [.png, .jpeg, .gif, .webP]
        if let type, keep.contains(where: { type.conforms(to: $0) }) {
            return PickedFile(data: data, name: stampName(ext: type.preferredFilenameExtension ?? "jpg"), mime: type.preferredMIMEType ?? "image/jpeg")
        }
        guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85) else { return nil }
        return PickedFile(data: jpeg, name: stampName(ext: "jpg"), mime: "image/jpeg")
    }

    /// A file from the Files app. It sits outside the app, so it is read inside its access window.
    static func file(_ url: URL) -> PickedFile? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if fileSize > AttachLimits.maxFile {
            return PickedFile(data: Data(), name: url.lastPathComponent, mime: mime, byteCount: fileSize)
        }
        guard let data = try? Data(contentsOf: url) else { return nil }
        return PickedFile(data: data, name: url.lastPathComponent, mime: mime)
    }

    /// Turns a long pasted string into a .txt attachment ready to upload, keeping its raw text for 1-tap Inline undo.
    static func pastedText(_ text: String, now: Date = Date()) -> PickedFile {
        let data = Data(text.utf8)
        return PickedFile(data: data, name: stampName(prefix: "Pasted text", ext: "txt", now: now), mime: "text/plain", snippet: text)
    }

    private static var seq = 0
    /// Names are made while several files are read side by side.
    private static let seqLock = NSLock()

    /// "Photo 2026-11-20 at 12.44.03.jpg" or "Video 2026-11-20 at 12.44.03.mov". Several picked in the same second get " 2", " 3" so they stay apart.
    static func stampName(prefix: String = "Photo", ext: String, now: Date = Date()) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        let n = seqLock.withLock { () -> Int in
            seq += 1
            return seq
        }
        return "\(prefix) \(f.string(from: now))\(n > 1 ? " \(n)" : "").\(ext)"
    }

    static func resetSeq() { seqLock.withLock { seq = 0 } }
}

/// "PDF · 1.2 MB", as the Mac shows under a file's name.
enum FileLabel {
    static func kind(_ name: String, _ mime: String) -> String {
        let ext = (name as NSString).pathExtension
        if !ext.isEmpty { return String(ext.uppercased().prefix(5)) }
        return String((mime.split(separator: "/").last.map(String.init) ?? "File").uppercased().prefix(5))
    }

    static func size(_ n: Int) -> String {
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 { return "\(Int((Double(n) / 1024).rounded())) KB" }
        return String(format: "%.1f MB", Double(n) / 1024 / 1024)
    }
}

/// The "+" at the left of the message box: Photos or Files, and Paste when a picture or file is copied.
/// The pickers open only once the menu has gone: presenting one while the menu is still closing was dropped
/// by SwiftUI most of the time, so a tap on Photos or Files often did nothing.
@MainActor
struct AttachButton: View {
    @Environment(AppStore.self) private var store
    let draftKey: String
    let projectId: String
    /// Other ways to send what's typed, shown under the attachments when they apply. The same two are on a long
    /// press of Send; here they can be seen.
    var onSendNow: (() -> Void)? = nil
    var onRunLater: (() -> Void)? = nil
    @State private var photos = false
    @State private var files = false
    @State private var camera = false
    @State private var picked: [PhotosPickerItem] = []
    /// Whether a picture or file is copied, so the menu offers Paste. Read from the pasteboard's types alone,
    /// which never shows iOS's "Allow Paste" prompt; only choosing Paste reads what was copied.
    @State private var canPaste = false

    /// How long the menu takes to close before a picker can be shown over it.
    static let menuClose: Duration = .milliseconds(350)

    var body: some View {
        let room = AttachLimits.maxFiles - (store.draftFiles[draftKey]?.count ?? 0)
        Menu {
            Section {
                // No camera on a simulator or an iPhone that restricts it: the row is left out.
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button("Take photo", systemImage: "camera") { open(.camera) }
                }
                Button("Photos & videos", systemImage: "photo.on.rectangle") { open(.photos) }
                Button("Files", systemImage: "folder") { open(.files) }
                if canPaste {
                    Button("Paste", systemImage: "doc.on.clipboard") { paste() }
                }
            }
            if onSendNow != nil || onRunLater != nil {
                Section {
                    if let onSendNow { Button("Send now (interrupt)", systemImage: "bolt.fill", action: onSendNow) }
                    if let onRunLater { Button("Run later…", systemImage: "clock", action: onRunLater) }
                }
            }
        } label: {
            RoundIcon(systemName: "plus", fill: Theme.hover, tint: Theme.ink2)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .accessibilityLabel("Attach files")
        // The pickers hang off a still view next to the menu, not the menu itself, so they don't come and go with it.
        .background {
            Color.clear
                .photosPicker(isPresented: $photos, selection: $picked, maxSelectionCount: max(room, 1), matching: .any(of: [.images, .videos]))
                .fileImporter(isPresented: $files, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                    guard case .success(let urls) = result else { return }
                    // Named chips at once; each file is read off the main thread.
                    let hints = urls.map { ReadingFiles.Hint(name: $0.lastPathComponent, mime: UTType(filenameExtension: $0.pathExtension)?.preferredMIMEType ?? "application/octet-stream") }
                    store.attach(reading: ReadingFiles(hints: hints) { i in Pick.file(urls[i]) }, to: draftKey, project: projectId)
                }
                .fullScreenCover(isPresented: $camera) {
                    CameraPicker { image in
                        guard let image else { return }
                        Pick.resetSeq()
                        // Turning a full camera picture into a JPEG takes a moment: its chip is there first.
                        let shot = UncheckedImage(image: image)
                        store.attach(reading: ReadingFiles(hints: [.init(mime: "image/jpeg")]) { _ in
                            shot.image.jpegData(compressionQuality: 0.85).map { PickedFile(data: $0, name: Pick.stampName(ext: "jpg"), mime: "image/jpeg") }
                        }, to: draftKey, project: projectId)
                    }
                    .ignoresSafeArea()
                }
        }
        .onAppear { canPaste = Paste.hasFiles() }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in canPaste = Paste.hasFiles() }
        // Something copied in another app only shows when you come back.
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in canPaste = Paste.hasFiles() }
        .onChange(of: picked) {
            let items = picked
            guard !items.isEmpty else { return }
            picked = []
            Pick.resetSeq()
            // A chip each right away, then all of them read side by side (a photo may first come down from iCloud).
            let hints = items.map { item in
                ReadingFiles.Hint(mime: item.supportedContentTypes.contains { $0.conforms(to: .movie) || $0.conforms(to: .audiovisualContent) } ? "video/quicktime" : "image/jpeg")
            }
            store.attach(reading: ReadingFiles(hints: hints) { i in await Pick.media(items[i]) }, to: draftKey, project: projectId)
        }
    }

    enum Picker { case photos, files, camera }

    /// The menu's Paste: attaches the copied pictures and files, the same as pasting into the text.
    private func paste() {
        if let files = Paste.reading() {
            store.attach(reading: files, to: draftKey, project: projectId)
        } else {
            store.notice = "Nothing to paste. Copy a photo or file first."
            canPaste = false
        }
    }

    /// Shows a picker once the menu has closed.
    private func open(_ picker: Picker) {
        Task { @MainActor in
            try? await Task.sleep(for: Self.menuClose)
            switch picker {
            case .photos: photos = true
            case .files: files = true
            case .camera: camera = true
            }
        }
    }
}

/// The iPhone's camera, for Take photo in the "+" menu. Hands back the picture, or nil when you cancel.
struct CameraPicker: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    let done: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            parent.done(info[.originalImage] as? UIImage)
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.done(nil)
            parent.dismiss()
        }
    }
}

/// A camera picture handed to a background read. UIImage is safe to read from any thread; it just doesn't say so.
struct UncheckedImage: @unchecked Sendable {
    let image: UIImage
}

/// How much of a file has gone out, as a small ring on its chip.
struct UploadRing: View {
    let part: Double

    var body: some View {
        ZStack {
            Circle().stroke(Theme.ink.opacity(0.18), lineWidth: 2.5)
            Circle().trim(from: 0, to: max(0.04, min(1, part))).stroke(Theme.ink, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90))
        }
        .frame(width: 18, height: 18)
        .animation(.linear(duration: 0.2), value: part)
        .accessibilityLabel("Uploading, \(Int(part * 100)) percent")
    }
}

/// The files waiting in the message box, in a row above the text. Each has an x to take it out before you send.
@MainActor
struct PendingFilesRow: View {
    @Environment(AppStore.self) private var store
    let draftKey: String
    /// Where the files go, for Retry on one that didn't attach.
    var projectId: String? = nil

    var body: some View {
        let files = store.draftFiles[draftKey] ?? []
        if !files.isEmpty {
            // Its own little sideways strip, like Messages. The rest of the screen never scrolls sideways.
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(files) { f in
                        PendingChip(
                            file: f,
                            retry: f.error != nil && f.source != nil ? projectId.map { p in { store.retryFile(f.id, in: draftKey, project: p) } } : nil,
                            onInline: f.snippet != nil ? { withAnimation(.snappy) { store.inlineSnippet(f.id, from: draftKey) } } : nil,
                            remove: { withAnimation(.snappy) { store.dropFile(f.id, from: draftKey) } }
                        )
                        .transition(.scale(scale: 0.8).combined(with: .opacity))
                    }
                }
                // Room for the x, which sits over each file's top right corner.
                .padding(.top, 8)
                .padding(.horizontal, 12)
                .padding(.trailing, 6)
            }
            .animation(.snappy, value: files.map(\.id))
        }
    }
}

@MainActor
private struct PendingChip: View {
    let file: PendingFile
    /// Uploads it again. Nil when it attached, or when trying again can't help (over a limit).
    var retry: (() -> Void)? = nil
    var onInline: (() -> Void)? = nil
    let remove: () -> Void
    @State private var why = false

    var body: some View {
        content
            .opacity(file.uploading ? 0.45 : 1)
            .overlay {
                if file.uploading {
                    // A ring that fills as the file goes out; a spinner while it is read and before the first part.
                    if let sent = file.sent, !file.reading {
                        UploadRing(part: sent)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
            }
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous)
                    .strokeBorder(file.error != nil ? Theme.del : Theme.line, lineWidth: 1)
            }
            .overlay(alignment: .topTrailing) {
                Button(action: remove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(Theme.onInk)
                        .frame(width: 20, height: 20)
                        .background(Theme.ink, in: Circle())
                        .overlay { Circle().stroke(Theme.bg, lineWidth: 2) }
                        // A finger needs more than 20 points to hit.
                        .padding(8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .offset(x: 14, y: -14)
                .accessibilityLabel("Remove \(file.name)")
            }
            .onTapGesture { if file.error != nil { why = true } }
            .alert("Couldn't attach \(file.name)", isPresented: $why) {
                if let retry { Button("Retry", action: retry) }
                Button("Remove", role: .destructive, action: remove)
                Button("Keep", role: .cancel) {}
            } message: {
                Text(file.error ?? "")
            }
            .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var content: some View {
        if file.reading, file.preview == nil, file.name.isEmpty {
            // A picture or video still being read: its place is held at the size its thumbnail will have.
            RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous)
                .fill(Theme.hover)
                .frame(width: 56, height: 56)
                .accessibilityLabel(file.isVideo ? "Reading a video" : "Reading a photo")
        } else if let preview = file.preview {
            Image(uiImage: preview)
                .resizable()
                .scaledToFill()
                .frame(width: 56, height: 56)
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
                .overlay {
                    if file.error != nil {
                        // A picture has no line of words under it: a red mark in its middle says it didn't attach.
                        Image(systemName: "exclamationmark")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Theme.bg)
                            .frame(width: 24, height: 24)
                            .background(Theme.del, in: Circle())
                            .overlay { Circle().stroke(Theme.bg, lineWidth: 2) }
                    } else if file.isVideo {
                        Image(systemName: "play.fill")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 24, height: 24)
                            .background(.black.opacity(0.55), in: Circle())
                    }
                }
                .accessibilityLabel(file.error != nil ? "\(file.name), couldn't attach" : file.name)
                .accessibilityHint(file.error != nil ? "Tap for why" : "")
        } else {
            HStack(spacing: 10) {
                Image(systemName: file.isVideo ? "video" : "doc")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.ink2)
                    .frame(width: 36, height: 36)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.snippet.map { "Pasted text · \(Paste.snippetLines($0)) lines" } ?? file.name)
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(file.error != nil ? "Couldn't attach" : FileLabel.kind(file.name, file.mime) + " · " + FileLabel.size(file.size))
                        .font(.caption)
                        .foregroundStyle(file.error != nil ? Theme.del : Theme.ink3)
                        .lineLimit(1)
                }
                if let onInline {
                    Button("Inline", action: onInline)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Theme.ink2)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Theme.raised, in: Capsule())
                        .buttonStyle(.plain)
                }
            }
            .padding(.leading, 8)
            .padding(.trailing, 14)
            .frame(height: 56)
            .frame(maxWidth: onInline != nil ? 280 : 220, alignment: .leading)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
        }
    }
}
