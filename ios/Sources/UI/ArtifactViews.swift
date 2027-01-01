import ImageIO
import PDFKit
import SwiftUI
import UIKit
import WebKit

/// A page, document or picture an agent showed you (show_artifact on the Mac), as a card in the chat: a preview of
/// its top, then its kind, title, version and time. The whole card opens it (ArtifactLayer).
/// A new one opens full screen by itself while its chat is on screen, the same rule as the Mac.
@MainActor
struct ArtifactCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    /// How many times it was shown in this chat with this title.
    var version = 1

    private var app: Bool { Apps.isApp(message) }

    var body: some View {
        if let file = message.attachments?.first {
            let kind = FileKind(name: file.name)
            let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
            Button { store.artifactSmall = false; store.openArtifact = message } label: {
                ArtifactFace(
                    title: message.text,
                    line: app ? ArtifactWords.appMeta(version: version, at: message.at) : ArtifactWords.meta(kind: kind, version: version, at: message.at),
                    updated: app ? version > 1 : nil
                ) {
                    ArtifactThumb(message: message, file: file, kind: kind)
                } mark: {
                    if app {
                        AppIcon(title: message.text, icon: store.index.appIcon(of: message), size: 30)
                    } else {
                        Image(systemName: ArtifactWords.icon(kind))
                    }
                }
                .contentShape(shape)
                .background { CardSpot(id: message.id) }
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens it full screen")
        }
    }
}

/// How a page's card looks: the top of the page, then its mark, name and one quiet line. The finished one and the one
/// being made (MakingCard) are drawn by this, so one takes the other's place without a move.
@MainActor
struct ArtifactFace<Top: View, Mark: View>: View {
    let title: String
    let line: String
    /// An App: whether it is a newer version. Nil: not an App.
    var updated: Bool? = nil
    @ViewBuilder let top: Top
    @ViewBuilder let mark: Mark
    /// The icon's column, growing with the text so a large title never runs into it.
    @ScaledMetric(relativeTo: .subheadline) private var iconColumn: CGFloat = 20

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            top
                .frame(height: ArtifactThumb.height)
                .frame(maxWidth: .infinity)
                .clipped()
            HStack(spacing: 10) {
                if updated != nil {
                    mark
                } else {
                    mark.font(.subheadline).foregroundStyle(Theme.ink2).frame(width: iconColumn)
                }
                VStack(alignment: .leading, spacing: 1) {
                    if let updated { AppTag(updated: updated) }
                    Text(title)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Theme.line) }
    }
}

/// The top of an artifact, small: a page rendered in the viewer's locked-down web view (no touches, scaled to half),
/// a picture as it is, a document's first lines, a swell while it loads, or the kind's icon and "Preview unavailable" when it can't. Fixed height, so
/// nothing moves when it arrives. Fetched only once the card comes into view.
@MainActor
struct ArtifactThumb: View {
    static let height: CGFloat = 150
    @Environment(AppStore.self) private var store
    let message: Message
    let file: Attachment
    let kind: FileKind
    @Environment(\.colorScheme) private var scheme
    @State private var shown = false
    @State private var got: ThumbCache.Entry?
    /// The page's picture (ThumbCache.snapshot) in this light or dark, once there is one.
    @State private var snap: UIImage?
    /// One made just now comes in behind frost, which lifts once its picture is there (the Mac's .art-thumb.frost).
    @State private var frosted: Bool
    @State private var before: UIImage?
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.accessibilityReduceTransparency) private var solid

    init(message: Message, file: Attachment, kind: FileKind) {
        self.message = message
        self.file = file
        self.kind = kind
        let new = Frost.shared.waits(message.id, at: message.at)
        _frosted = State(initialValue: new)
        _before = State(initialValue: new && kind == .html ? Frost.shared.making : nil)
    }

    /// Whether there is something to see behind the frost.
    private var there: Bool {
        switch got {
        case .page: return snap != nil
        case nil: return false
        default: return true
        }
    }

    var body: some View {
        picture
            // What was seen of it while it was made, until its own picture is there.
            .overlay(alignment: .topLeading) {
                if frosted, !there, let before { PageTop(image: before) }
            }
            .modifier(Frosted(on: frosted && !solid, calm: calm))
            .modifier(OnScreen(shown: $shown))
            .task(id: shown ? file.id + (scheme == .dark ? "|dark" : "|light") : "") {
                guard shown else { return }
                // Light and dark each have their own picture: a page drawn in one looked wrong in the other.
                snap = kind == .html ? await store.thumbs.snapshot(for: file.id, dark: scheme == .dark) : nil
                if got == nil { got = await store.thumbs.entry(project: message.projectId, file: file, kind: kind, api: store.api) }
            }
            .task(id: there) {
                guard frosted else { return }
                // One whose picture never comes clears all the same.
                if !there { try? await Task.sleep(for: .seconds(6)) }
                guard !Task.isCancelled else { return }
                Frost.shared.lifted(message.id)
                Frost.shared.making = nil
                withAnimation(calm ? Motion.calm : Motion.frost) { frosted = false }
            }
    }

    private var picture: some View {
        ZStack(alignment: .topLeading) {
            Theme.bg
            switch got {
            case .page(let html):
                if let snap {
                    // A picture of the page's top, taken once: every page card in a chat was a live web view.
                    Color.clear.overlay(alignment: .topLeading) { Image(uiImage: snap).resizable().scaledToFill() }.clipped()
                } else {
                    GeometryReader { g in
                        // Laid out at twice the card's size and drawn at half, so it reads as the page's top, not a crop.
                        PageView(html: html, still: true, onSnapshot: { image in
                            store.thumbs.keepSnapshot(image, for: file.id, dark: scheme == .dark)
                            snap = image
                        })
                        // A new web view in the other look, for a picture in it.
                        .id(scheme)
                        .frame(width: g.size.width * 2, height: g.size.height * 2)
                        .scaleEffect(0.5, anchor: .topLeading)
                    }
                    .allowsHitTesting(false)
                }
            case .image(let image):
                // Filled inside a box the card's size: drawn bare, a wide picture made the card (and the whole
                // chat) as wide as the picture was at this height.
                Color.clear.overlay(alignment: .top) { Image(uiImage: image).resizable().scaledToFill() }.clipped()
            case .text(let text):
                // The document's top, laid out at the card's width over 0.7 and drawn at 0.7, so it reads as a small
                // page rather than a crop; pinned to the top, since a document taller than the box centred its middle.
                GeometryReader { g in
                    DocumentText(text: String(text.prefix(1500)))
                        .frame(width: max(0, g.size.width - 28) / 0.7, alignment: .topLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .scaleEffect(0.7, anchor: .topLeading)
                        .padding(14)
                }
                .clipped()
                .allowsHitTesting(false)
            case .failed:
                // It couldn't be fetched or read: said, so it doesn't look like it is still coming. The card still opens.
                VStack(spacing: 6) {
                    Image(systemName: ArtifactWords.icon(kind))
                        .font(.system(size: 30))
                    Text("Preview unavailable").font(.caption)
                }
                .foregroundStyle(Theme.ink3)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case nil:
                // Still loading: a page's own shapes. Still while out of sight, so cards further up a chat cost nothing.
                WaitShapes(.page, tone: Theme.hover, paused: !shown).padding(16)
            }
        }
    }
}

/// Which cards come in behind frost: something made just now, once. Anything older, or seen before, is simply there.
@MainActor
final class Frost {
    static let shared = Frost()
    static let blur: CGFloat = 12
    /// How new "just now" is, in seconds. The Mac's clock and the phone's can differ a little either way.
    static let new: Double = 15
    private var done: Set<String> = []
    /// The last picture of the page being made (MakingCard), for the finished card to start from.
    var making: UIImage?

    func waits(_ id: String, at: Double, now: Date = Date()) -> Bool {
        !done.contains(id) && abs(now.timeIntervalSince1970 - at / 1000) < Self.new
    }

    func lifted(_ id: String) { done.insert(id) }
}

/// Sets shown once the view scrolls into sight (iOS 18), or when it appears (iOS 17).
private struct OnScreen: ViewModifier {
    @Binding var shown: Bool

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollVisibilityChange(threshold: 0.01) { if $0 { shown = true } }
        } else {
            content.onAppear { shown = true }
        }
    }
}

/// Previews already fetched, kept while the app runs so scrolling back doesn't fetch again.
@MainActor
final class ThumbCache {
    /// The first account's.
    static let shared = ThumbCache()

    private let files: FileCache
    init(files: FileCache = .shared) { self.files = files }

    enum Entry { case page(String), image(UIImage), text(String), failed }
    private var entries: [String: Entry] = [:]

    /// What's already fetched for this file, if anything.
    func cached(_ id: String) -> Entry? { entries[id] }
    func put(_ id: String, _ e: Entry) { entries[id] = e }

    private var snapshots: [String: UIImage] = [:]

    /// On sign-out.
    func removeAll() {
        entries = [:]
        snapshots = [:]
    }

    /// The same picture when it is in memory already, for a page that opens from its card this moment.
    func picture(for id: String, dark: Bool) -> UIImage? { snapshots[Self.snapKey(id, dark: dark)] }

    /// A page card's picture in light or dark: from memory, or from the phone's file cache (decoded off the main thread).
    func snapshot(for id: String, dark: Bool) async -> UIImage? {
        let key = Self.snapKey(id, dark: dark)
        if let s = snapshots[key] { return s }
        guard let url = files.cached(key, name: "page.png") else { return nil }
        let image = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: url.path)?.preparingForDisplay() }.value
        if let image { snapshots[key] = image }
        return image
    }

    func keepSnapshot(_ image: UIImage, for id: String, dark: Bool) {
        let key = Self.snapKey(id, dark: dark)
        snapshots[key] = image
        Task.detached(priority: .utility) { [files] in
            if let png = image.pngData() { _ = try? files.store(png, key: key, name: "page.png") }
        }
    }

    /// A file's id never points at other bytes, so the page is the same; only light or dark changes how it draws.
    nonisolated static func snapKey(_ id: String, dark: Bool) -> String { "snap|" + id + (dark ? "|dark" : "|light") }

    /// A PDF's first page as a picture `width` pixels wide, on white paper, for a card. Nil when it isn't a PDF PDFKit can read.
    nonisolated static func firstPage(_ url: URL, width: CGFloat = 800) -> UIImage? {
        guard let page = PDFDocument(url: url)?.page(at: 0) else { return nil }
        let box = page.bounds(for: .mediaBox)
        guard box.width > 0, box.height > 0 else { return nil }
        // Turned pages draw on their side, so the picture takes the turned size.
        let turned = page.rotation % 180 != 0
        let w = turned ? box.height : box.width
        let h = turned ? box.width : box.height
        let size = CGSize(width: width, height: (width * h / w).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let cg = ctx.cgContext
            // PDF space runs bottom up.
            cg.translateBy(x: 0, y: size.height)
            cg.scaleBy(x: size.width / w, y: -size.height / h)
            page.draw(with: .mediaBox, to: cg)
        }
    }

    /// A picture made small enough for a card, read off the main thread: decoded full size on it, a big photo held
    /// the chat while it scrolled in.
    nonisolated static func downsampled(_ url: URL, maxPixels: CGFloat = 1200) -> UIImage? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary).map { UIImage(cgImage: $0) }
    }

    func entry(project: String, file: Attachment, kind: FileKind, api: MacAPI?) async -> Entry {
        if let e = entries[file.id] { return e }
        guard let api, let url = try? await api.download(project: project, file: file) else { return .failed }
        let e: Entry
        switch kind {
        case .html: e = (try? String(contentsOf: url, encoding: .utf8)).map(Entry.page) ?? .failed
        case .image: e = await Task.detached(priority: .userInitiated) { Self.downsampled(url) }.value.map(Entry.image) ?? .failed
        case .markdown: e = (try? String(contentsOf: url, encoding: .utf8)).map(Entry.text) ?? .failed
        case .pdf: e = await Task.detached(priority: .userInitiated) { Self.firstPage(url) }.value.map(Entry.image) ?? .failed
        default: e = .failed
        }
        entries[file.id] = e
        return e
    }
}

enum ArtifactWords {
    static func word(_ kind: FileKind) -> String {
        switch kind {
        case .html: return "Page"
        case .markdown: return "Document"
        case .image: return "Picture"
        case .pdf: return "PDF"
        default: return "File"
        }
    }

    static func icon(_ kind: FileKind) -> String {
        kind == .html ? "macwindow" : kind == .image ? "photo" : kind == .pdf ? "doc.richtext" : "doc.text"
    }

    /// "Page · v2 · just now". The version shows from the second one on.
    static func meta(kind: FileKind, version: Int, at: Double, now: Date = Date()) -> String {
        ([word(kind)] + (version > 1 ? ["v\(version)"] : []) + [Words.ago(at, now: now)]).joined(separator: " · ")
    }

    /// An App's line on its card: "Keeps its data · just now", then "Data kept · 5 min ago" once it was changed.
    static func appMeta(version: Int, at: Double, now: Date = Date()) -> String {
        [version > 1 ? "Data kept" : "Keeps its data", Words.ago(at, now: now)].joined(separator: " · ")
    }

    /// "Page · 12 KB", as on the Mac's card.
    static func line(kind: FileKind, size: Int?) -> String {
        [word(kind), size.map { FileSize.label($0) }].compactMap { $0 }.joined(separator: " · ")
    }
}

/// The open artifact, over the whole app: full screen, or small in a corner (picture in picture) so you can chat
/// while you look at it. One view in both, so a page keeps running and keeps its place when it shrinks.
/// A newer version of the same title swaps in by itself.
@MainActor
struct ArtifactLayer: View {
    @Environment(AppStore.self) private var store
    @State private var spot = PipSpot()
    @State private var drag: CGSize = .zero
    @Environment(\.accessibilityReduceMotion) private var calm

    var body: some View {
        ZStack {
            if let m = store.openArtifact { layer(m) }
        }
        // Out of its card and back into it. A tap on the way turns it round.
        .animation(calm ? Motion.calm : store.openArtifact == nil ? Motion.flow : Motion.card, value: store.openArtifact == nil)
    }

    private func layer(_ m: Message) -> some View {
        GeometryReader { g in
            let small = store.artifactSmall
            let area = PipSpot.area(g.size)
            let pip = spot.frame(in: area)
            ArtifactScreen(message: m, small: small, fullWidth: g.size.width)
                .frame(width: small ? pip.width : g.size.width, height: small ? pip.height : g.size.height)
                .clipShape(RoundedRectangle(cornerRadius: small ? 16 : 0, style: .continuous))
                // Full screen, the ground reaches every edge, under the status bar and the home bar too.
                .background { Theme.bg.opacity(small ? 0 : 1).ignoresSafeArea() }
                .shadow(color: .black.opacity(small ? 0.22 : 0), radius: 14, y: 6)
                .overlay(alignment: .topLeading) { if small && !spot.tucked { pipClose } }
                .overlay(alignment: .topTrailing) { if small && !spot.tucked { pipGrow } }
                .overlay(alignment: spot.right ? .leading : .trailing) { if small && spot.tucked { tab } }
                .contentShape(Rectangle())
                .gesture(small ? pipGestures(pip: pip, area: area) : nil)
                .accessibilityAction(named: "Open full screen") { grow() }
                .offset(x: small ? pip.minX + drag.width : 0, y: small ? pip.minY + drag.height : 0)
                .frame(width: g.size.width, height: g.size.height, alignment: .topLeading)
        }
        .animation(.spring(response: 0.38, dampingFraction: 0.86), value: store.artifactSmall)
        .animation(.spring(response: 0.38, dampingFraction: 0.86), value: spot)
        .transition(.modifier(
            active: FromCard(t: 1, id: m.id, small: store.artifactSmall, calm: calm),
            identity: FromCard(t: 0, id: m.id, small: store.artifactSmall, calm: calm)
        ))
        .onChange(of: store.index.artifactCount) { swapToNewest() }
    }

    private var pipClose: some View {
        Button { store.openArtifact = nil } label: {
            pipGlyph("xmark")
        }
        .accessibilityLabel("Close")
    }

    /// Back to full screen. A tap anywhere on the small window does it too; this says so.
    private var pipGrow: some View {
        Button { grow() } label: {
            pipGlyph("arrow.up.left.and.arrow.down.right")
        }
        .accessibilityLabel("Open full screen")
    }

    /// A small dark circle on the small window, with a full 44pt to the finger.
    private func pipGlyph(_ name: String) -> some View {
        CentredSymbol(name, size: 11, weight: .bold) // symbols: xmark, arrow.up.left.and.arrow.down.right
            .foregroundStyle(.white)
            .frame(width: 24, height: 24)
            .background(.black.opacity(0.55), in: Circle())
            .frame(width: Theme.hit, height: Theme.hit)
            .contentShape(Rectangle())
    }

    /// What shows of a window tucked into the edge: a grabber on the inside half.
    private var tab: some View {
        Capsule().fill(Theme.ink3).frame(width: 4, height: 36)
            .frame(width: PipSpot.tab, height: PipSpot.size.height)
            .background(Theme.raised)
            .accessibilityLabel("Bring back the artifact")
    }

    private func pipGestures(pip: CGRect, area: CGRect) -> some Gesture {
        let move = DragGesture(minimumDistance: 6)
            .onChanged { drag = $0.translation }
            .onEnded { v in
                let center = CGPoint(x: pip.midX + v.translation.width, y: pip.midY + v.translation.height)
                let predicted = CGPoint(x: pip.midX + v.predictedEndTranslation.width, y: pip.midY + v.predictedEndTranslation.height)
                spot = PipSpot.settle(center: center, predicted: predicted, in: area)
                drag = .zero
            }
        let tap = TapGesture().onEnded {
            if spot.tucked { spot.tucked = false } else { grow() }
        }
        return move.exclusively(before: tap)
    }

    private func grow() { store.artifactSmall = false }

    private func swapToNewest() {
        guard let m = store.openArtifact else { return }
        let newest = store.newestVersion(of: m)
        if newest.id != m.id { store.openArtifact = newest }
    }
}

/// An artifact: the page running in a locked-down web view, a document, a picture or a PDF. Full screen it has × on
/// the left, picture in picture on the right, and a bar to reply or pin notes on it; small, only the artifact shows.
@MainActor
struct ArtifactScreen: View {
    @Environment(AppStore.self) private var store
    let message: Message
    var small = false
    /// The screen's width. Small, the artifact is laid out at this width and drawn scaled down, so it still reads as itself.
    var fullWidth: CGFloat = 390
    @State private var local: URL?
    @State private var text: String?
    @State private var failed: String?
    @State private var sharing: SharedFile?
    @State private var fromCache = false
    @State private var commenting = false
    @State private var pins: [ArtifactPin] = []
    /// The pin waiting for its note: the box below is for it until you save or drop it.
    @State private var pending: Int?
    @State private var draft = ""
    /// Bumped by Find on page: the page's web view opens Apple's find bar each time it changes.
    @State private var finding = 0
    /// The page has drawn itself, so its card's picture is over.
    @State private var drawn = false
    @Environment(\.colorScheme) private var scheme
    @State private var sending = false
    @FocusState private var typing: Bool

    private var file: Attachment? { message.attachments?.first }
    private var kind: FileKind { FileKind(name: file?.name ?? "") }
    private var version: Int {
        if Apps.isApp(message) { return Apps.version(of: message, in: store.index.appMessages) }
        // From the index's count per card (the same rule as ChatTurns.version), read again when an artifact comes or
        // goes. Counting through the chat's messages here made the open artifact draw again, and read the whole chat,
        // on every step of that chat.
        _ = store.index.artifactCount
        return store.index.artifactVersion(of: message)
    }
    /// Whose live store the page reads: its group's for a group App, else its bot's.
    private var storeId: String { Apps.owner(message) }
    private var dataRev: Int { store.project(storeId)?.dataRev ?? store.group(storeId)?.dataRev ?? 0 }
    private var dataTick: Int { (store.dataSignal[storeId] ?? 0) + dataRev * 1000 }
    private var queuedCount: Int { store.liveCache.queued(for: storeId).count }
    private var subtitle: String {
        let app = Apps.isApp(message)
        var parts = [app ? "App" : ArtifactWords.line(kind: kind, size: file?.size)]
        if version > 1 { parts.append("v\(version)") }
        if dataRev > 0 { parts.append("Data #\(dataRev)") } else if app { parts.append("Keeps its data") }
        if fromCache || store.reach != .live {
            parts.append(queuedCount > 0 ? "Cached · \(queuedCount) queued" : "Cached")
        }
        return parts.joined(separator: " · ")
    }
    private var notes: [ArtifactPin] { pins.filter { !$0.note.isEmpty } }

    var body: some View {
        VStack(spacing: 0) {
            if !small { header }
            GeometryReader { g in
                let scale = small ? g.size.width / max(fullWidth, 1) : 1
                ZStack(alignment: .top) {
                    content
                    cardPicture
                }
                .frame(width: g.size.width / scale, height: g.size.height / scale)
                .scaleEffect(scale, anchor: .topLeading)
                .allowsHitTesting(!small)
            }
            .clipped()
            if !small { bar }
        }
        .background { Theme.bg.ignoresSafeArea() }
        .task(id: message.id) { await load() }
        .task {
            // A page that waits for something slow shows what it has.
            do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
            drawn = true
        }
        .onChange(of: message.id) { pins = []; pending = nil; commenting = false }
        .sheet(item: $sharing) { f in ShareSheet(items: [f.url]).presentationDetents([.medium, .large]) }
    }

    /// A page takes a moment to draw. Until then its card's picture is there, so the card is what grows, not a blank.
    @ViewBuilder private var cardPicture: some View {
        if !drawn, kind == .html, failed == nil, let file, let picture = store.thumbs.picture(for: file.id, dark: scheme == .dark) {
            Color.clear
                .overlay(alignment: .top) { Image(uiImage: picture).resizable().scaledToFit() }
                .background(Theme.bg)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .transition(.opacity.animation(Motion.tap))
        }
    }

    // MARK: Full screen parts
    // The page has edges of its own, which cut glass's shadow into boxes: its round buttons are flat, like its reply box.

    private var header: some View {
        HStack(spacing: 8) {
            Button { store.openArtifact = nil } label: {
                CentredSymbol("xmark", size: 17, weight: .semibold).barCircle(fill: Theme.raised)
            }
            .accessibilityLabel("Close")
            HStack(spacing: 8) {
                if Apps.isApp(message) {
                    AppIcon(title: message.text, icon: Apps.icon(of: message, in: store.index.appMessages), size: 28)
                }
                VStack(spacing: 0) {
                    Text(message.text).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(subtitle)
                        .font(.caption2).foregroundStyle(Theme.ink3).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity)
            Button { shrink() } label: {
                CentredSymbol("pip.enter", size: 17, weight: .semibold).barCircle(fill: Theme.raised)
            }
            .accessibilityLabel("Picture in picture")
            .accessibilityHint("Keeps it small over the chat")
        }
        .foregroundStyle(Theme.ink)
        // The system top bar's own side margin (20pt on the wide iPhones, 16pt on the rest), so × and picture in picture
        // sit exactly where back and ⋯ do on other screens.
        .padding(.horizontal, NamePill<EmptyView>.screenWidth >= 414 ? 20 : 16)
        .background(Theme.bg)
        .contentShape(Rectangle())
        // Swipe the top down to shrink it, as a video does.
        .gesture(DragGesture(minimumDistance: 20).onEnded { v in
            if v.translation.height > 70, abs(v.translation.width) < v.translation.height { shrink() }
        })
    }

    /// The message box's one-line height, and the round buttons' beside it.
    private static let fieldHeight: CGFloat = 40

    private var bar: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !notes.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(notes) { p in
                            HStack(spacing: 5) {
                                InkCentre("note|\(p.n)") { Text("\(p.n)").font(.caption2.weight(.bold)) }.foregroundStyle(Theme.onInk)
                                    .frame(width: 17, height: 17).background(Theme.ink, in: Circle())
                                Text(p.note).font(.footnote).foregroundStyle(Theme.ink).lineLimit(1)
                                Button { pins.removeAll { $0.n == p.n } } label: {
                                    CentredSymbol("xmark", size: 11, weight: .semibold).foregroundStyle(Theme.ink3)
                                        .frame(width: 44, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .padding(-14)
                                .accessibilityLabel("Remove note \(p.n)")
                            }
                            .padding(.leading, 4).padding(.trailing, 9).padding(.vertical, 4)
                            .background(Theme.raised, in: Capsule())
                        }
                    }
                    .padding(.horizontal, 14)
                }
            }
            // Everything as tall as the box, 8pt apart and 10pt from both sides (each 40pt circle has 2pt of tap area round it).
            HStack(spacing: 4) {
                Menu {
                    if text != nil, kind == .html {
                        Button("Find on page", systemImage: "magnifyingglass") { finding += 1 }
                    }
                    if let text {
                        Button(kind == .html ? "Copy source" : "Copy text", systemImage: "doc.on.doc") { store.copy(text) }
                    }
                    if let local {
                        Button("Share", systemImage: "square.and.arrow.up") { sharing = SharedFile(url: local) }
                    }
                } label: {
                    MoreIcon().barCircle(Self.fieldHeight, fill: Theme.raised)
                }
                .accessibilityLabel("More")
                Button { setCommenting(!commenting) } label: {
                    CentredSymbol(commenting ? "mappin.and.ellipse" : "mappin", size: 17, weight: .semibold) // symbols: mappin, mappin.and.ellipse
                        .foregroundStyle(commenting ? Theme.onInk : Theme.ink)
                        .barCircle(Self.fieldHeight, fill: commenting ? Theme.ink : Theme.raised)
                }
                .accessibilityLabel(commenting ? "Stop commenting" : "Comment")
                .accessibilityHint("Tap the artifact to pin a note")
                HStack(spacing: 4) {
                    TextField(placeholder, text: $draft, axis: .vertical)
                        .lineLimit(1...4)
                        .focused($typing)
                        .submitLabel(pending != nil ? .done : .send)
                        .onSubmit { pending != nil ? saveNote() : send() }
                        .padding(.leading, 14).padding(.vertical, 9)
                    Button { pending != nil ? saveNote() : send() } label: {
                        Group {
                            if pending != nil { CentredSymbol("checkmark", size: 15, weight: .bold) } else { SendArrow() }
                        }
                            .foregroundStyle(Theme.onInk)
                            .frame(width: 30, height: 30)
                            .background(canSend ? Theme.ink : Theme.ink3.opacity(0.5), in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(!canSend)
                    .accessibilityLabel(pending != nil ? "Save note" : "Send")
                    // 5pt from the circle to the box above, below and on the right.
                    .padding(.vertical, -3)
                    .padding(.trailing, -2)
                }
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .padding(.leading, 2)
            }
            .padding(.leading, 8)
            .padding(.trailing, 10)
        }
        .tint(Theme.ink)
        .foregroundStyle(Theme.ink)
        .padding(.top, 8)
        .padding(.bottom, 6)
        .background(Theme.bg)
    }

    private var placeholder: String {
        if let n = pending, let p = pins.first(where: { $0.n == n }) { return p.what.isEmpty ? "Note \(n)" : "Note on \(p.what)" }
        if !notes.isEmpty { return "Add a message, or send" }
        return commenting ? ComposerWords.pinning : ComposerWords.artifact
    }

    private var canSend: Bool {
        if pending != nil { return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return !sending && (!notes.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    // MARK: The artifact

    @ViewBuilder
    private var content: some View {
        if let failed {
            Cannot(title: "Couldn't open this", line: failed) { Task { await load() } }
        } else if let text, kind == .html {
            PageView(
                html: text,
                commenting: commenting && !small,
                pins: pins,
                projectId: message.projectId,
                storeId: storeId,
                taskId: message.taskId,
                dataTick: dataTick,
                online: store.reach == .live,
                store: store,
                finding: finding,
                onPin: { x, y, what in drop(x: x, y: y, what: what) },
                onDrawn: { drawn = true }
            )
        } else if let text, kind == .markdown {
            ScrollView {
                DocumentText(text: text).padding(18)
                    .overlay { pinLayer }
            }
            .textSelection(.enabled)
        } else if let text {
            ScrollView { CodeText(text: text, lines: nil).overlay { pinLayer } }.textSelection(.enabled)
        } else if let local, kind == .pdf {
            PDFPage(url: local).overlay { pinLayer }
        } else if let local, kind == .image {
            ImagePage(url: local).overlay { pinLayer }
        } else {
            WaitShapes(.page).padding(20).late()
        }
    }

    /// Pins over anything that isn't a page (a page draws its own, so they scroll with it). Takes taps only while commenting.
    private var pinLayer: some View {
        GeometryReader { g in
            ZStack(alignment: .topLeading) {
                Color.clear.contentShape(Rectangle())
                    .allowsHitTesting(commenting)
                    .onTapGesture(coordinateSpace: .local) { at in
                        drop(x: at.x / max(g.size.width, 1), y: at.y, what: "")
                    }
                ForEach(pins) { p in
                    PinMark(n: p.n).position(x: p.x * g.size.width, y: p.y - 12)
                }
            }
        }
    }

    // MARK: Notes

    private func setCommenting(_ on: Bool) {
        commenting = on
        if !on {
            pins.removeAll { $0.note.isEmpty }
            if pending != nil { pending = nil; draft = "" }
        }
    }

    private func drop(x: Double, y: Double, what: String) {
        pins.removeAll { $0.n == pending && $0.note.isEmpty }
        let n = (pins.map(\.n).max() ?? 0) + 1
        pins.append(ArtifactPin(n: n, x: x, y: y, what: what, note: ""))
        pending = n
        draft = ""
        typing = true
    }

    private func saveNote() {
        let note = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let n = pending, !note.isEmpty, let i = pins.firstIndex(where: { $0.n == n }) else { return }
        pins[i].note = note
        pending = nil
        draft = ""
    }

    private func send() {
        let words = ArtifactNotes.message(title: message.text, version: version, pins: pins, text: draft)
        guard !words.isEmpty, !sending else { return }
        sending = true
        let kept = (pins, draft)
        pins = []
        draft = ""
        typing = false
        commenting = false
        Task {
            if await store.message(about: message, words) {
                shrink()
            } else {
                pins = kept.0
                draft = kept.1
            }
            sending = false
        }
    }

    private func shrink() {
        typing = false
        setCommenting(false)
        store.artifactSmall = true
    }

    private func load() async {
        text = nil
        local = nil
        failed = nil
        fromCache = false
        guard let file else {
            failed = "This artifact is gone."
            return
        }
        // A page or document whose card already fetched it shows at once; the file still comes for Share.
        if case .page(let t)? = store.thumbs.cached(file.id), kind == .html { text = t }
        if case .text(let t)? = store.thumbs.cached(file.id), kind == .markdown { text = t }
        if store.reach == .live, let api = store.api {
            do {
                let url = try await api.download(project: message.projectId, file: file)
                local = url
                if kind.isText {
                    let s = try String(contentsOf: url, encoding: .utf8)
                    if text == nil { text = s }
                    if kind == .html { store.liveCache.saveHTML(attachmentId: file.id, html: s) }
                }
                return
            } catch {
                if text != nil { return }
                if kind == .html, let cached = store.liveCache.loadHTML(attachmentId: file.id) {
                    text = cached
                    fromCache = true
                    return
                }
                failed = MacAPI.why(error)
                return
            }
        }
        if text != nil {
            fromCache = true
            return
        }
        if kind == .html, let cached = store.liveCache.loadHTML(attachmentId: file.id) {
            text = cached
            fromCache = true
            return
        }
        failed = "Can't reach \(store.macName)."
    }
}

/// A numbered pin, the same look a page draws for itself (PageFrame.script): `ink` ground, `onInk` number.
struct PinMark: View {
    let n: Int
    var body: some View {
        Text("\(n)")
            .font(.caption.weight(.bold))
            .foregroundStyle(Theme.onInk)
            .frame(width: 24, height: 24)
            .background(Theme.ink, in: Circle())
            .overlay { Circle().strokeBorder(Theme.bg, lineWidth: 2) }
            .shadow(color: .black.opacity(0.2), radius: 3, y: 1)
            .accessibilityLabel("Note \(n)")
    }
}

/// An HTML page in a web view of its own: scripts run, but it shares no cookies or storage with anything, can't
/// reach the Mac directly (only https loads), and can't navigate away. Web links open in Safari. Live data
/// requests pass safely through the WebKit bridge (`window.surfers.data`). Same rules as the Mac's frame.
struct PageView: UIViewRepresentable {
    let html: String
    /// A preview: no touches, no scrolling, nothing it can open.
    var still = false
    /// Taps pin a note instead of pressing what's on the page. The page still scrolls.
    var commenting = false
    /// The pins to draw on the page, so they scroll with it.
    var pins: [ArtifactPin] = []
    var projectId: String = ""
    /// Whose live store window.surfers.data uses (a group for a group App); empty: the project's.
    var storeId: String = ""
    var taskId: String? = nil
    var dataTick: Int = 0
    var online: Bool = true
    var store: AppStore? = nil
    /// Each change opens the find bar (Find on page); ⌘F on a hardware keyboard opens it too.
    var finding = 0
    /// A tap while commenting: where (0 to 1 across, points down the page) and what the page says is there.
    var onPin: ((Double, Double, String) -> Void)?
    /// A preview's picture, taken once the page has drawn: the card then shows that instead of a live page.
    var onSnapshot: ((UIImage) -> Void)? = nil
    /// The page has loaded and drawn once.
    var onDrawn: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.userContentController.add(context.coordinator, name: PageFrame.handler)
        config.userContentController.add(context.coordinator, contentWorld: PageHands.world, name: PageHands.handler)
        config.userContentController.addUserScript(PageHands.script)
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        // The app's ground under the page, so it isn't bright white in dark mode (P24). Only a page written in dark
        // ink on no ground of its own gets white, once it has drawn, so it stays readable.
        web.isOpaque = false
        web.backgroundColor = UIColor(Theme.bg)
        context.coordinator.onSnapshot = onSnapshot
        context.coordinator.onDrawn = onDrawn
        web.isFindInteractionEnabled = !still
        context.coordinator.finding = finding
        if still {
            web.isUserInteractionEnabled = false
            web.scrollView.isScrollEnabled = false
            web.scrollView.showsVerticalScrollIndicator = false
            web.scrollView.showsHorizontalScrollIndicator = false
        }
        context.coordinator.webView = web
        context.coordinator.bind(projectId: projectId, storeId: storeId, taskId: taskId, store: store)
        context.coordinator.shown = html
        context.coordinator.lastTick = dataTick
        context.coordinator.lastOnline = online
        context.coordinator.onPin = onPin
        context.coordinator.marks = PageFrame.marks(commenting: commenting, pins: pins)
        web.loadHTMLString(PageFrame.framed(html), baseURL: nil)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let c = context.coordinator
        c.webView = web
        c.bind(projectId: projectId, storeId: storeId, taskId: taskId, store: store)
        c.onPin = onPin
        if c.finding != finding {
            c.finding = finding
            web.findInteraction?.presentFindNavigator(showingReplace: false)
        }
        if c.shown != html {
            c.shown = html
            c.lastTick = dataTick
            c.lastOnline = online
            c.marks = PageFrame.marks(commenting: commenting, pins: pins)
            // More of a page being made: a picture of that too.
            c.onSnapshot = onSnapshot
            web.loadHTMLString(PageFrame.framed(html), baseURL: nil)
            return
        }
        let marks = PageFrame.marks(commenting: commenting, pins: pins)
        if marks != c.marks {
            c.marks = marks
            web.evaluateJavaScript(marks)
        }
        if c.lastTick != dataTick {
            c.lastTick = dataTick
            c.pushLiveData()
        }
        if c.lastOnline != online {
            c.lastOnline = online
            c.pushStatus()
        }
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: PageFrame.handler)
        web.configuration.userContentController.removeScriptMessageHandler(forName: PageHands.handler, contentWorld: PageHands.world)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var shown = "" { didSet { live = PageFrame.readsLiveData(shown) } }
        /// Only a page that names the live data gets it, and that page gets nothing from other sites (PageFrame.livePolicy).
        private var live = false
        /// Your presses in the page: it sends a message or opens a link only just after one.
        private var press = PagePress()
        var finding = 0
        var lastTick = 0
        var lastOnline = true
        var onPin: ((Double, Double, String) -> Void)?
        var onDrawn: (() -> Void)?
        var onSnapshot: ((UIImage) -> Void)?
        /// The script that sets comment mode and draws the pins, run again once the page has loaded.
        var marks = ""
        weak var webView: WKWebView?
        private var projectId = ""
        /// The live store's id: a group for a group App, else the project.
        private var dataId = ""
        private var taskId: String?
        private weak var store: AppStore?

        func bind(projectId: String, storeId: String, taskId: String?, store: AppStore?) {
            self.projectId = projectId
            self.dataId = storeId.isEmpty ? projectId : storeId
            self.taskId = taskId
            self.store = store
        }

        /// Only the page itself loads here. Anything else is stopped; a tapped web link opens in Safari.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            let url = action.request.url
            if url?.scheme == "about" { return .allow }
            if action.navigationType == .linkActivated, let url, PageFrame.opensOutside(url), press.counts() {
                _ = await UIApplication.shared.open(url)
            }
            return .cancel
        }

        /// True when the page has no ground of its own and writes in dark ink: on the dark app ground it couldn't be read.
        static let darkInk = """
        (function(){var b=document.body||document.documentElement;function clear(e){var c=getComputedStyle(e).backgroundColor;return !c||c==='transparent'||/rgba\\([^)]*,\\s*0\\)/.test(c);}
        if(!clear(document.documentElement)||!clear(b))return false;var m=getComputedStyle(b).color.match(/[\\d.]+/g);if(!m)return true;
        return (0.299*m[0]+0.587*m[1]+0.114*m[2])<128;})()
        """

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if !marks.isEmpty { webView.evaluateJavaScript(marks) }
            pushStatus()
            if webView.traitCollection.userInterfaceStyle == .dark {
                webView.evaluateJavaScript(Self.darkInk) { [weak webView] result, _ in
                    guard let webView, (result as? Bool) ?? false else { return }
                    webView.isOpaque = true
                    webView.backgroundColor = .white
                }
            }
            if let onDrawn {
                self.onDrawn = nil
                Task { @MainActor [weak webView] in
                    // Loaded comes up to half a second before anything is on the screen: two of the page's own frames,
                    // then a picture of one point of it, which waits until the page is really drawn.
                    _ = try? await webView?.callAsyncJavaScript("await new Promise(function(d){requestAnimationFrame(function(){requestAnimationFrame(d)})});return true", contentWorld: PageHands.world)
                    let one = WKSnapshotConfiguration()
                    one.rect = CGRect(x: 0, y: 0, width: 1, height: 1)
                    _ = try? await webView?.takeSnapshot(configuration: one)
                    onDrawn()
                }
            }
            guard let onSnapshot else { return }
            self.onSnapshot = nil
            Task { @MainActor [weak webView] in
                guard let webView else { return }
                await Self.settled(webView)
                guard webView.bounds.width > 0 else { return }
                if let image = try? await webView.takeSnapshot(configuration: nil) { onSnapshot(image) }
            }
        }

        /// Waits until the page has settled: loaded, its fonts in, and nothing on it changed for 0.6 s (at most 5 s).
        /// A fixed 400 ms froze a page still loading or animating its first draw into the card.
        static let settleScript = """
        return await new Promise(function(done){var start=Date.now(),last=start;
        var o=new MutationObserver(function(){last=Date.now();});
        o.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
        (function tick(){var now=Date.now();var fonts=!document.fonts||document.fonts.status==='loaded';
        if((now-last>=600&&document.readyState==='complete'&&fonts)||now-start>5000){o.disconnect();done(true);}else{setTimeout(tick,100);}})();});
        """

        @MainActor static func settled(_ web: WKWebView) async {
            _ = try? await web.callAsyncJavaScript(settleScript, contentWorld: .page)
            // One more frame for what changed last to be drawn.
            try? await Task.sleep(for: .milliseconds(50))
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.world == PageHands.world { return press.note() }
            guard let body = message.body as? [String: Any] else { return }
            if body["surfersBridge"] as? String == "req",
               let id = body["id"] as? Int,
               let method = body["method"] as? String {
                let params = (body["params"] as? [String: Any]) ?? [:]
                Task { @MainActor [weak self] in
                    await self?.handleBridge(id: id, method: method, params: params)
                }
                return
            }
            if body["surfersPage"] as? String == "pin", let x = (body["x"] as? NSNumber)?.doubleValue, let y = (body["y"] as? NSNumber)?.doubleValue {
                onPin?(x, y, body["what"] as? String ?? "")
                return
            }
            guard body["surfersPage"] as? String == "link",
                  let s = body["url"] as? String, let url = URL(string: s), PageFrame.opensOutside(url), press.counts() else { return }
            UIApplication.shared.open(url)
        }

        private func deliver(_ payload: [String: Any]) {
            guard let webView,
                  let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            webView.evaluateJavaScript("window.__surfersDeliver && window.__surfersDeliver(\(json));")
        }

        func pushStatus(cached: Bool? = nil) {
            guard let store, !projectId.isEmpty else { return }
            let online = store.reach == .live
            let queued = store.liveCache.queued(for: dataId).count
            deliver([
                "surfersBridge": "event",
                "name": "status",
                "data": ["online": online, "cached": cached ?? !online, "queued": queued],
            ])
        }

        func pushLiveData() {
            guard let store, live, !dataId.isEmpty else { return }
            let pid = dataId
            Task { @MainActor [weak self] in
                let loaded = await store.loadProjectData(pid)
                guard let self, self.dataId == pid,
                      let obj = try? JSONSerialization.jsonObject(with: loaded.json) else { return }
                self.deliver(["surfersBridge": "event", "name": "data", "data": obj])
                self.pushStatus(cached: loaded.cached)
            }
        }

        private func handleBridge(id: Int, method: String, params: [String: Any]) async {
            guard let store, !projectId.isEmpty else {
                deliver(["surfersBridge": "res", "id": id, "ok": false, "error": "Store unavailable"])
                return
            }
            guard live || !method.hasPrefix("data.") else {
                deliver(["surfersBridge": "res", "id": id, "ok": false, "error": "This page has no live data. Use window.surfers.data by that name."])
                return
            }
            do {
                switch method {
                case "data.get":
                    let loaded = await store.loadProjectData(dataId)
                    let obj = (try? JSONSerialization.jsonObject(with: loaded.json)) as? [String: Any] ?? ["rev": 0, "updatedAt": 0, "collections": [String: Any]()]
                    pushStatus(cached: loaded.cached)
                    if let col = params["collection"] as? String, !col.isEmpty {
                        let cols = obj["collections"] as? [String: Any]
                        deliver(["surfersBridge": "res", "id": id, "ok": true, "data": cols?[col] ?? NSNull()])
                    } else {
                        deliver(["surfersBridge": "res", "id": id, "ok": true, "data": obj])
                    }
                case "data.mutate":
                    let out = try await store.mutateProjectData(dataId, payload: params)
                    let obj = (try? JSONSerialization.jsonObject(with: out.json)) ?? ["rev": 0, "updatedAt": 0, "collections": [String: Any]()]
                    pushStatus(cached: out.queued)
                    deliver(["surfersBridge": "res", "id": id, "ok": true, "data": obj])
                case "prompt":
                    let text = (params["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else {
                        deliver(["surfersBridge": "res", "id": id, "ok": false, "error": "Prompt text is empty."])
                        return
                    }
                    if let no = press.send() {
                        deliver(["surfersBridge": "res", "id": id, "ok": false, "error": no])
                        return
                    }
                    let ok: Bool
                    if let tid = taskId, let task = store.task(tid) {
                        ok = await store.message(task: task, text)
                    } else if let proj = store.project(projectId) {
                        ok = await store.message(project: proj, text)
                    } else {
                        ok = false
                    }
                    deliver(["surfersBridge": "res", "id": id, "ok": ok, "data": ["ok": ok], "error": ok ? "" : "Could not send prompt."])
                default:
                    deliver(["surfersBridge": "res", "id": id, "ok": false, "error": "Unknown bridge method: \(method)"])
                }
            } catch {
                deliver(["surfersBridge": "res", "id": id, "ok": false, "error": MacAPI.why(error)])
            }
        }
    }
}

/// Whether you pressed something in a page a moment ago. A page can ask the app to send a message or to open a link. Both
/// happen in your name, so they take a press of yours, not only the page's word for it. The same rules as the Mac's
/// (app/src/ui/page-tap.ts), where the browser keeps count.
struct PagePress {
    /// How long a press counts, and how far apart a page's messages are, so one press is one message.
    static let counts: TimeInterval = 5
    static let gap: TimeInterval = 1
    /// What a page is told when it asks without a press. Pages are written by crew, so it says what to do.
    static let needed = "Surfers sends a message for a page only when the owner presses something in it. Call it from a button."

    private var at: Date?
    private var sent: Date?

    mutating func note(_ now: Date = .now) { at = now }

    func counts(_ now: Date = .now) -> Bool { at.map { now.timeIntervalSince($0) < Self.counts } ?? false }

    /// Nil when the page may send a message now, which counts as sent; otherwise why not.
    mutating func send(_ now: Date = .now) -> String? {
        guard counts(now) else { return Self.needed }
        if let sent, now.timeIntervalSince(sent) < Self.gap { return "A message from this page was just sent." }
        sent = now
        return nil
    }
}

/// Tells the app when you press or type something in a page. It runs in a script world of its own, so the page can't
/// call its handler, and only what you did yourself counts (isTrusted), not a press a script made up.
@MainActor
enum PageHands {
    static let handler = "surfersHands"
    static let world = WKContentWorld.world(name: "surfers-hands")
    static let script = WKUserScript(source: """
    ['pointerup', 'click', 'keydown', 'change'].forEach(function (t) {
      window.addEventListener(t, function (e) { if (e.isTrusted) window.webkit.messageHandlers.surfersHands.postMessage(t); }, true);
    });
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world)
}

/// The policies and link script put first in a page's head. Same as the Mac's app/src/shared/page-frame.ts,
/// except that links and `window.surfers.data` reach the app through a WebKit message handler instead of parent.postMessage.
enum PageFrame {
    static let handler = "surfersPage"

    static let policy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob: data:; style-src 'unsafe-inline' https: data:; "
        + "img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src https:; worker-src blob:; "
        + "frame-src 'none'; form-action 'none'; base-uri 'none'"

    /// Where a page with live data may get its scripts, styles and fonts: the big public libraries, and Google Fonts.
    static let libraries = "https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh https://cdn.tailwindcss.com"

    /// The policy of a page that reads its crew's live data (readsLiveData). It gets libraries and fonts from the
    /// places above and nothing else from the web: no requests, no pictures from other sites. What it reads stays in it.
    static let livePolicy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data: \(libraries); style-src 'unsafe-inline' data: \(libraries) https://fonts.googleapis.com; "
        + "img-src data: blob:; font-src data: \(libraries) https://fonts.gstatic.com; media-src data: blob:; connect-src 'none'; worker-src blob:; "
        + "frame-src 'none'; form-action 'none'; base-uri 'none'"

    /// Whether a page gets its crew's live data: it names surfers.data, or takes window.surfers for anything but
    /// sending a message or its status. A page has the data or the open web, never both. The Mac's readsLiveData.
    static func readsLiveData(_ html: String) -> Bool {
        [#"\bsurfers\s*(?:\?\.|\.)\s*data\b|\bsurfers\s*\["#,
         #"\b(?:window|self|globalThis)\s*(?:\?\.|\.|\[\s*['"`])\s*surfers\b(?!\s*(?:\?\.|\.)\s*(?:prompt|status|onStatus)\b)"#]
            .contains { html.range(of: $0, options: .regularExpression) != nil }
    }

    /// Calls that reach other computers without the policy having a say. A page with live data goes without them.
    static let noCalls = "['RTCPeerConnection','webkitRTCPeerConnection'].forEach(function (k) { try { Object.defineProperty(window, k, { value: undefined }); } catch (_) {} });"

    static let script = """
    (function(){
      function send(m) { try { window.webkit.messageHandlers.surfersPage.postMessage(m); } catch (e) {} }
      document.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a || e.defaultPrevented) return;
        var href = a.getAttribute('href') || '';
        if (href.charAt(0) === '#') {
          e.preventDefault();
          var id = decodeURIComponent(href.slice(1));
          var el = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null;
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else if (!id) window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        e.preventDefault();
        if (/^(https?:|mailto:)/i.test(href)) send({ surfersPage: 'link', url: href });
      }, true);
      var reqSeq = 0;
      var pending = {};
      var dataSubs = [];
      var statusSubs = [];
      var statusState = { online: true, cached: false, queued: 0 };
      function req(method, params) {
        return new Promise(function (resolve, reject) {
          var id = ++reqSeq;
          pending[id] = { resolve: resolve, reject: reject };
          send({ surfersBridge: 'req', id: id, method: method, params: params || {} });
        });
      }
      function onSub(list, fn) {
        if (typeof fn !== 'function') return function () {};
        list.push(fn);
        return function () {
          var idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        };
      }
      window.surfers = {
        data: {
          get: function (collection) { return req('data.get', collection ? { collection: String(collection) } : {}); },
          upsert: function (collection, items, summary) {
            return req('data.mutate', { collection: collection, op: 'upsert', items: Array.isArray(items) ? items : [items], summary: summary });
          },
          patch: function (collection, idOrPatch, patch, summary) {
            var byId = typeof idOrPatch === 'string';
            return req('data.mutate', byId ? { collection: collection, op: 'patch', id: idOrPatch, patch: patch, summary: summary } : { collection: collection, op: 'patch', patch: idOrPatch, summary: patch });
          },
          delete: function (collection, id, summary) {
            return req('data.mutate', { collection: collection, op: 'delete', id: id, summary: summary });
          },
          set: function (collection, value, summary) {
            return req('data.mutate', { collection: collection, op: 'set', value: value, summary: summary });
          },
          remove: function (collection, summary) {
            return req('data.mutate', { collection: collection, op: 'remove', summary: summary });
          },
          // Results were replaced by Apps; older pages that still ask get an empty list.
          results: function () { return Promise.resolve([]); },
          onChange: function (fn) { return onSub(dataSubs, fn); }
        },
        prompt: function (text) { return req('prompt', { text: String(text || '') }); },
        get status() { return Object.assign({}, statusState); },
        onStatus: function (fn) { return onSub(statusSubs, fn); }
      };
      window.__surfersDeliver = function (d) {
        if (!d || typeof d !== 'object') return;
        if (d.surfersBridge === 'res' && pending[d.id]) {
          var h = pending[d.id];
          delete pending[d.id];
          if (d.ok) h.resolve(d.data === null ? undefined : d.data);
          else h.reject(new Error(d.error || 'Request failed'));
          return;
        }
        if (d.surfersBridge === 'event') {
          if (d.name === 'data') {
            dataSubs.slice().forEach(function (fn) { try { fn(d.data); } catch (_) {} });
          } else if (d.name === 'status' && d.data && typeof d.data === 'object') {
            statusState = Object.assign({}, statusState, d.data);
            statusSubs.slice().forEach(function (fn) { try { fn(Object.assign({}, statusState)); } catch (_) {} });
          }
        }
      };
      \(what)
      // Comment mode: a tap pins a note instead of pressing what is there. Scrolling still works.
      window.__surfersComment = false;
      function stop(e) { if (window.__surfersComment) { e.preventDefault(); e.stopImmediatePropagation(); } }
      ['mousedown', 'submit'].forEach(function (t) { window.addEventListener(t, stop, true); });
      window.addEventListener('click', function (e) {
        if (!window.__surfersComment) return;
        e.preventDefault(); e.stopImmediatePropagation();
        var x = e.clientX, y = e.clientY;
        send({ surfersPage: 'pin', x: x / Math.max(1, window.innerWidth), y: y + (window.scrollY || 0), what: window.__surfersWhat(x, y) });
      }, true);
      window.__surfersPins = function (list) {
        var box = document.getElementById('__surfers_pins');
        if (!box) {
          box = document.createElement('div'); box.id = '__surfers_pins';
          box.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:0;pointer-events:none;z-index:2147483647';
          document.documentElement.appendChild(box);
        }
        box.innerHTML = '';
        list.forEach(function (p) {
          var d = document.createElement('div'); d.textContent = p.n;
          d.style.cssText = 'position:absolute;width:24px;height:24px;margin:-24px 0 0 -12px;border-radius:50%;background:#141518;color:#fff;'
            + 'border:2px solid #fff;box-sizing:border-box;font:700 12px/20px -apple-system,system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.25)';
          d.style.left = (p.x * 100) + '%'; d.style.top = p.y + 'px';
          box.appendChild(d);
        });
      };
    })();
    """

    /// Names what is under a point, like `the "Continue" button`, for a pinned note. The same function as the Mac's
    /// WHAT_SCRIPT in app/src/shared/page-frame.ts; keep the two in step.
    static let what = """
    window.__surfersWhat = function (x, y) {
        var el = document.elementFromPoint(x, y);
        if (!el || el === document.body || el === document.documentElement) return '';
        var named = el.closest('button,a,input,select,textarea,label,img,svg,h1,h2,h3,h4,h5,h6,li,td,th,[role=button],[aria-label]') || el;
        var kinds = { BUTTON: 'button', A: 'link', INPUT: 'field', SELECT: 'menu', TEXTAREA: 'text box', LABEL: 'label', IMG: 'picture', svg: 'picture', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading', LI: 'list item', TD: 'table cell', TH: 'table heading' };
        var kind = kinds[named.tagName] || (named.getAttribute('role') === 'button' ? 'button' : '');
        var text = (named.getAttribute('aria-label') || named.getAttribute('alt') || named.innerText || named.getAttribute('placeholder') || named.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
        if (text.length > 60) text = text.slice(0, 57).trim() + '…';
        if (kind === 'button' || kind === 'link' || kind === 'field' || kind === 'menu' || kind === 'text box' || kind === 'picture') return 'the ' + (text ? '"' + text + '" ' : '') + kind;
        if (kind) return text ? 'the ' + kind + ' "' + text + '"' : 'a ' + kind;
        for (var n = el.firstChild; n; n = n.nextSibling) {
          if (n.nodeType !== 3 || !n.textContent.trim()) continue;
          var r = document.createRange(); r.selectNodeContents(n);
          var rs = r.getClientRects();
          for (var i = 0; i < rs.length; i++) if (x >= rs[i].left - 2 && x <= rs[i].right + 2 && y >= rs[i].top - 2 && y <= rs[i].bottom + 2) return text ? 'the text "' + text + '"' : '';
        }
        return '';
      };
    """

    /// The script that turns comment mode on or off and draws these pins on the page.
    static func marks(commenting: Bool, pins: [ArtifactPin]) -> String {
        let list = pins.map { "{n:\($0.n),x:\($0.x),y:\($0.y)}" }.joined(separator: ",")
        return "window.__surfersComment = \(commenting); window.__surfersPins && window.__surfersPins([\(list)]);"
    }

    static func opensOutside(_ url: URL) -> Bool {
        ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "")
    }

    /// The page with the policy and script at its very start, so nothing in the page can come before them. Only a
    /// doctype the page opens with stays in front (that keeps it in standards mode). The place is never looked for in
    /// the page: a page that began with "<!--<head>-->" had the policy put inside that comment, where it did nothing.
    /// Without a doctype, a whole page (it opens with <html> or <head>) is left without one; a fragment gets one.
    /// The same rule as the Mac's framedPage (app/src/shared/page-frame.ts): keep both in step.
    /// A viewport line is added when the page has none, so a page written for a desktop still fits the phone.
    static func framed(_ html: String) -> String {
        let viewport = html.range(of: "<meta[^>]+name=[\"']?viewport", options: [.regularExpression, .caseInsensitive]) == nil
            ? "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" : ""
        let live = readsLiveData(html)
        let head = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(live ? livePolicy : policy)\">\(viewport)<script>\(live ? noCalls : "")\(script)</script>"
        if let r = html.range(of: "^\\s*<!doctype[^>]*>", options: [.regularExpression, .caseInsensitive]) {
            return String(html[..<r.upperBound]) + head + String(html[r.upperBound...])
        }
        if html.range(of: "^\\s*<(html|head)[\\s>]", options: [.regularExpression, .caseInsensitive]) != nil { return head + html }
        return "<!doctype html><meta charset=\"utf-8\">" + head + html
    }
}


/// An App's icon: its emoji (or first letter) on a rounded square in its colour, the same colour as on the Mac.
struct AppIcon: View {
    let title: String
    var icon = ""
    var size: CGFloat = 30

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
            .fill(Color(hex: Apps.tint(title)))
            .frame(width: size, height: size)
            .overlay {
                Text(icon.isEmpty ? Apps.letter(title) : icon)
                    .font(.system(size: size * (icon.isEmpty ? 0.44 : 0.52), weight: .bold))
                    .foregroundStyle(.white)
            }
            .accessibilityHidden(true)
    }
}

/// The small "APP" label over an App's title on its card.
struct AppTag: View {
    var updated = false

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "square.grid.2x2")
            Text(updated ? "App · updated" : "App")
        }
        .font(.caption2.weight(.bold))
        .textCase(.uppercase)
        .foregroundStyle(Theme.app)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Theme.appSoft, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

/// Every App a bot made, from any of its chats, newest first (the Apps pill's list). A row opens the App.
@MainActor
struct AppsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let projectId: String

    var body: some View {
        let apps = store.index.project(projectId).apps
        NavigationStack {
            List(apps) { a in
                Button {
                    dismiss()
                    store.artifactSmall = false
                    store.openArtifact = a.message
                } label: {
                    HStack(spacing: 12) {
                        AppIcon(title: a.title, icon: a.icon, size: 38)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(a.title).font(.callout.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                            Text("Updated " + Words.ago(a.message.at)).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.raised)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle("Apps")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
    }
}

/// A group thread's Apps: the group's own (made in its threads; every crew member there can use them), then each crew
/// member's Apps, shared while in the group. A row opens the App.
@MainActor
struct GroupAppsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let group: ChatGroup

    var body: some View {
        let apps = Apps.inGroup(group, in: store.index.appMessages)
        NavigationStack {
            List {
                if !apps.own.isEmpty {
                    Section {
                        ForEach(apps.own) { row($0, who: nil) }
                    } header: {
                        Text("This group")
                    } footer: {
                        Text("All crew in \(group.name) can edit these.")
                    }
                }
                ForEach(apps.crew, id: \.botId) { c in
                    Section {
                        ForEach(c.apps) { row($0, who: store.project(c.botId)?.name) }
                    } header: {
                        Text(apps.crew.first?.botId == c.botId ? "From the crew" : "")
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle("Apps")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
    }

    private func row(_ a: Apps.BotApp, who: String?) -> some View {
        Button {
            dismiss()
            store.artifactSmall = false
            store.openArtifact = a.message
        } label: {
            HStack(spacing: 12) {
                AppIcon(title: a.title, icon: a.icon, size: 38)
                VStack(alignment: .leading, spacing: 1) {
                    Text(a.title).font(.callout.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text("Updated " + Words.ago(a.message.at)).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                }
                Spacer(minLength: 0)
                if let who { Text(who).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Theme.raised)
        .accessibilityLabel(who.map { "\(a.title), \($0)'s App" } ?? "\(a.title), group App")
    }
}

/// A bot's Apps as a grid of icons, like a Home Screen, for the top of its settings page. A tap opens the App.
@MainActor
struct AppsGrid: View {
    @Environment(AppStore.self) private var store
    let apps: [Apps.BotApp]
    let open: (Apps.BotApp) -> Void

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .top), count: 4), spacing: 14) {
            ForEach(apps) { a in
                Button { open(a) } label: {
                    VStack(spacing: 5) {
                        AppIcon(title: a.title, icon: a.icon, size: 54)
                        Text(a.title)
                            .font(.caption)
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(a.title), App")
                .accessibilityHint("Opens it")
            }
        }
        .padding(.vertical, 6)
    }
}
