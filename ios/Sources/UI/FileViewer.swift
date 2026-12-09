import PDFKit
import QuickLook
import SwiftUI
import UIKit
import WebKit

/// Which of a task's files is open in the viewer.
struct FileOpen: Hashable, Identifiable {
    let taskId: String
    let index: Int
    var id: String { "\(taskId):\(index)" }
}

/// The files a finished task wrote, at the end of its thread: tap one to view it here, as on the Mac.
@MainActor
struct TaskFilesList: View {
    let files: [ReportFile]
    var open: (Int) -> Void

    var body: some View {
        VStack(spacing: 2) {
            ForEach(Array(files.enumerated()), id: \.offset) { i, f in
                Button { open(i) } label: {
                    HStack(spacing: 10) {
                        Image(systemName: FileKind(name: f.path) == .external ? "doc" : "doc.text")
                            .font(.footnote)
                            .foregroundStyle(Theme.ink2)
                            .frame(width: 28, height: 28)
                            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(f.path).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                            Text(FileSize.label(f.size)).font(.caption).foregroundStyle(Theme.ink3)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowPress())
                .accessibilityHint("Opens the file")
            }
        }
        .padding(4)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

enum FileSize {
    static func label(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
        return String(format: "%.1f MB", Double(bytes) / 1024 / 1024)
    }
}

/// One of a task's files, full screen. Swipe sideways for the task's other files. Share sends the file to another app.
@MainActor
struct FileViewerScreen: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let files: [ReportFile]
    @State var index: Int
    @State private var source = false
    @State private var sharing: SharedFile?
    @State private var preparing = false
    @State private var texts: [String: FileText] = [:]

    var body: some View {
        let f = files[min(index, files.count - 1)]
        let kind = FileKind(name: f.path)
        TabView(selection: $index) {
            ForEach(Array(files.enumerated()), id: \.offset) { i, file in
                FilePage(taskId: taskId, file: file, source: i == index && source, open: { target in
                    if let k = files.firstIndex(where: { $0.path == target }) { withAnimation(.snappy) { index = k } }
                }, loaded: { texts[file.path] = $0 })
                .tag(i)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .screenBackground()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(f.name).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    // Which file of how many is here too: in the bottom bar it ran into Rendered | Source.
                    Text([f.folder, FileSize.label(texts[f.path]?.size ?? f.size), files.count > 1 ? "\(index + 1) of \(files.count)" : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.caption2).foregroundStyle(Theme.ink3).lineLimit(1)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if let t = texts[f.path], !t.binary {
                        Button(kind == .html ? "Copy source" : "Copy text", systemImage: "doc.on.doc") { store.copy(t.text) }
                    }
                    Button("Copy path", systemImage: "link") { store.copy(f.path, said: "Path copied") }
                } label: { Image(systemName: "ellipsis.circle") }
                .accessibilityLabel("More")
            }
            ToolbarItemGroup(placement: .bottomBar) {
                if (kind == .markdown || kind == .csv || kind == .html), texts[f.path]?.binary == false {
                    Picker("Show as", selection: $source) {
                        Text(kind == .csv ? "Table" : kind == .html ? "Page" : "Rendered").tag(false)
                        Text("Source").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .fixedSize()
                }
                Spacer()
                Button { share(f) } label: {
                    if preparing { ProgressView() } else { Image(systemName: "square.and.arrow.up") }
                }
                .disabled(preparing)
                .accessibilityLabel("Share")
            }
        }
        .onChange(of: index) { source = false }
        .sheet(item: $sharing) { f in ShareSheet(items: [f.url]).presentationDetents([.medium, .large]) }
    }

    private func share(_ f: ReportFile) {
        guard let api = store.api else { return }
        preparing = true
        Task { @MainActor in
            defer { preparing = false }
            do {
                let url = try await api.download(task: taskId, path: f.path, size: f.size, version: f.mtime ?? store.task(taskId)?.updatedAt)
                sharing = SharedFile(url: url)
            } catch {
                store.notice = MacAPI.why(error)
            }
        }
    }
}

/// A downloaded file, for the share sheet.
struct SharedFile: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

/// One file, shown the way its kind is shown on the Mac.
@MainActor
struct FilePage: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let file: ReportFile
    let source: Bool
    /// A link to another of the task's files.
    var open: (String) -> Void
    var loaded: (FileText) -> Void
    @State private var text: FileText?
    @State private var local: URL?
    @State private var failed: String?

    private var kind: FileKind { FileKind(name: file.path) }

    var body: some View {
        Group {
            if let failed {
                Cannot(title: "Couldn't open this file", line: failed) { Task { await load() } }
            } else if kind == .external || text?.binary == true {
                ExternalPage(taskId: taskId, file: file)
            } else if kind == .image || kind == .pdf {
                if let local {
                    if kind == .pdf { PDFPage(url: local) } else { ImagePage(url: local) }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if let text, kind == .html, !source, !text.truncated {
                // An .html file the task wrote runs as the page, in the same locked-down web view as artifacts.
                PageView(html: text.text)
            } else if let text {
                textView(text)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: file.path) { await load() }
    }

    @ViewBuilder
    private func textView(_ t: FileText) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if kind == .markdown && !source {
                    DocumentText(text: t.text)
                        .padding(18)
                        .environment(\.openURL, OpenURLAction { url in
                            if url.scheme == nil, let target = FileFormat.relative(url.relativeString, from: file.path) {
                                open(target)
                                return .handled
                            }
                            return .systemAction
                        })
                } else if kind == .csv && !source {
                    CSVTable(text: t.text, tabs: file.path.lowercased().hasSuffix(".tsv"))
                } else {
                    CodeText(text: t.text, lines: kind == .code || kind == .json ? t.lines : nil)
                }
                if t.truncated {
                    Text("Showing the first 2 MB of \(FileSize.label(t.size)).")
                        .font(.footnote).foregroundStyle(Theme.ink2)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
                        .padding(16)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .textSelection(.enabled)
    }

    private func load() async {
        failed = nil
        // No Mac: say so, instead of spinning for ever.
        guard let api = store.api else { failed = "Can't reach \(store.macName)."; return }
        do {
            if kind.isText {
                let t = try await api.fileText(task: taskId, path: file.path)
                text = t
                loaded(t)
            } else if kind == .image || kind == .pdf {
                local = try await api.download(task: taskId, path: file.path, size: file.size, version: file.mtime ?? store.task(taskId)?.updatedAt)
            }
        } catch {
            failed = MacAPI.why(error)
        }
    }
}

/// Markdown, laid out with the same blocks as agent replies, but read as a document: no answer line, no next-step buttons.
@MainActor
struct DocumentText: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(ReplyFormat.blocks(text).enumerated()), id: \.offset) { _, block in
                view(block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func view(_ block: ReplyBlock) -> some View {
        switch block {
        case let .answer(s):
            Text(ReplyText.inline("**\(s)**")).lineSpacing(3)
        case let .heading(s), let .label(s):
            Text(ReplyText.inline(s)).font(.headline).padding(.top, 6)
        case let .paragraph(s):
            Text(ReplyText.inline(s)).lineSpacing(3)
        case let .bullets(items), let .next(items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    let parts = Self.checkbox(item)
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let done = parts.0 {
                            Image(systemName: done ? "checkmark.square.fill" : "square").foregroundStyle(done ? Theme.ink : Theme.ink3)
                        } else {
                            Text("•").foregroundStyle(Theme.ink3)
                        }
                        Text(ReplyText.inline(parts.1)).lineSpacing(3)
                    }
                }
            }
        case let .choose(question, choices):
            VStack(alignment: .leading, spacing: 8) {
                Text(ReplyText.inline("**\(question)**"))
                ForEach(Array(choices.enumerated()), id: \.offset) { _, c in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•").foregroundStyle(Theme.ink3)
                        Text(ReplyText.inline(c.line.map { "\(c.text): \($0)" } ?? c.text)).lineSpacing(3)
                    }
                }
            }
        case let .numbered(start, items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { k, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(start + k).").monospacedDigit().foregroundStyle(Theme.ink3)
                        Text(ReplyText.inline(item)).lineSpacing(3)
                    }
                }
            }
        case let .warning(title, body):
            VStack(alignment: .leading, spacing: 4) {
                Text(ReplyText.inline("**\(title)**"))
                if !body.isEmpty { Text(ReplyText.inline(body)).lineSpacing(3) }
            }
            .padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 3) }
        case let .quote(s):
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(Theme.line).frame(width: 3)
                Text(ReplyText.inline(s)).foregroundStyle(Theme.ink2).lineSpacing(3)
            }
            .fixedSize(horizontal: false, vertical: true)
        case let .code(s):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(s).font(.system(.footnote, design: .monospaced)).padding(12)
            }
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
        case let .table(s):
            MarkdownTable(rows: Self.tableRows(s))
        }
    }

    /// "[x] done" and "[ ] to do" in a list item.
    static func checkbox(_ item: String) -> (Bool?, String) {
        if item.hasPrefix("[x] ") || item.hasPrefix("[X] ") { return (true, String(item.dropFirst(4))) }
        if item.hasPrefix("[ ] ") { return (false, String(item.dropFirst(4))) }
        return (nil, item)
    }

    /// "| a | b |" rows into cells, without the "|---|" line.
    static func tableRows(_ s: String) -> [[String]] {
        s.split(separator: "\n").compactMap { line in
            var t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("|") { t.removeFirst() }
            if t.hasSuffix("|") { t.removeLast() }
            let cells = t.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            if cells.allSatisfy({ $0.range(of: "^:?-{2,}:?$", options: .regularExpression) != nil }) { return nil }
            return cells
        }
    }
}

/// A markdown table: header in ink2, hairlines between rows, scrolls sideways when wide.
@MainActor
struct MarkdownTable: View {
    let rows: [[String]]
    /// Wider than the screen: the right edge fades, so it reads as more to swipe to.
    @State private var tableWidth: CGFloat = 0
    @State private var boxWidth: CGFloat = 0

    var body: some View {
        let wide = tableWidth > boxWidth + 1 && boxWidth > 0
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(ReplyText.inline(cell))
                                .font(r == 0 ? .footnote.weight(.semibold) : .footnote)
                                .foregroundStyle(r == 0 ? Theme.ink2 : Theme.ink)
                                .padding(.vertical, 7)
                        }
                    }
                    Divider().overlay(Theme.line)
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableWidth = $0 }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { boxWidth = $0 }
        .mask {
            HStack(spacing: 0) {
                Color.black
                if wide { LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .leading, endPoint: .trailing).frame(width: 28) }
            }
        }
    }
}

/// Line numbers, and Review's colours when the Mac sent them. Long lines wrap, so swiping still moves between files.
@MainActor
struct CodeText: View {
    let text: String
    let lines: [String]?

    var body: some View {
        let plain = text.hasSuffix("\n") ? String(text.dropLast()) : text
        let rows = plain.components(separatedBy: "\n")
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { i, line in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(i + 1)").foregroundStyle(Theme.ink3).frame(width: 34, alignment: .trailing)
                    Text(coloured(i, line)).frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.system(size: 12, design: .monospaced))
                .padding(.vertical, 1)
            }
        }
        .padding(.vertical, 14)
        .padding(.trailing, 14)
    }

    private func coloured(_ i: Int, _ line: String) -> AttributedString {
        guard let lines, i < lines.count else { return AttributedString(line.isEmpty ? " " : line) }
        var out = AttributedString()
        for run in FileFormat.colourRuns(lines[i]) {
            var piece = AttributedString(run.text)
            if let c = Theme.syntax(run.kind) { piece.foregroundColor = c }
            if run.kind == "com" { piece.font = .system(size: 12, design: .monospaced).italic() }
            out += piece
        }
        return out.characters.isEmpty ? AttributedString(" ") : out
    }
}

/// CSV or TSV as a table with row numbers. Very long files show the first 2,000 rows.
struct CSVTable: View {
    let text: String
    let tabs: Bool

    var body: some View {
        let rows = FileFormat.delimited(text, separator: tabs ? "\t" : ",")
        if let head = rows.first {
            let rest = Array(rows.dropFirst())
            let shown = Array(rest.prefix(2000))
            VStack(alignment: .leading, spacing: 0) {
                ScrollView(.horizontal) {
                    Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 0) {
                        GridRow {
                            Text("")
                            ForEach(Array(head.enumerated()), id: \.offset) { _, h in
                                Text(h).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2).lineLimit(1)
                            }
                        }
                        .padding(.vertical, 8)
                        Divider().overlay(Theme.line)
                        ForEach(Array(shown.enumerated()), id: \.offset) { r, row in
                            GridRow {
                                Text("\(r + 1)").font(.caption).monospacedDigit().foregroundStyle(Theme.ink3).gridColumnAlignment(.trailing)
                                ForEach(0..<head.count, id: \.self) { c in
                                    Text(c < row.count ? row[c] : "").font(.footnote).monospacedDigit().lineLimit(1).frame(maxWidth: 260, alignment: .leading)
                                }
                            }
                            .padding(.vertical, 7)
                            Divider().overlay(Theme.line)
                        }
                    }
                    .padding(.horizontal, 16)
                }
                Text(rest.count == 1 ? "1 row" : "\(rest.count) rows" + (rest.count > shown.count ? ", showing the first \(shown.count)" : ""))
                    .font(.caption).foregroundStyle(Theme.ink3).padding(16)
            }
        } else {
            Cannot(title: "This file is empty", line: "")
        }
    }
}

/// Fits the screen; pinch to zoom. SVG goes through a web view with scripts off.
struct ImagePage: View {
    let url: URL
    @State private var zoom: CGFloat = 1

    var body: some View {
        if url.pathExtension.lowercased() == "svg" {
            SVGView(url: url).padding(16)
        } else if let image = UIImage(contentsOfFile: url.path) {
            // Fits inside the page with equal margins, centred; only scrolls once zoomed in. Sized from the
            // screen's width with the margins outside it, the picture sat 16 pt right and ran off the edge.
            GeometryReader { g in
                ScrollView([.horizontal, .vertical]) {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: max(0, g.size.width - 32) * zoom)
                        .padding(16)
                        .frame(minWidth: g.size.width, minHeight: g.size.height)
                }
            }
            .gesture(MagnifyGesture().onChanged { zoom = max(1, min(5, $0.magnification)) })
            .onTapGesture(count: 2) { withAnimation(.snappy) { zoom = zoom > 1 ? 1 : 2.5 } }
        } else {
            Cannot(title: "Couldn't show this image", line: "")
        }
    }
}

struct SVGView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// A PDF with PDFKit: pages down a scroller, fitted to the width, pinch to zoom up to five times. A new file (the next
/// version of an artifact) replaces the document in place.
struct PDFPage: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> FitPDFView {
        let view = FitPDFView()
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.displaysPageBreaks = true
        view.backgroundColor = UIColor(Theme.raised)
        view.autoScales = true
        view.document = PDFDocument(url: url)
        return view
    }

    func updateUIView(_ view: FitPDFView, context: Context) {
        if view.document?.documentURL != url { view.document = PDFDocument(url: url) }
    }
}

/// Keeps the zoom range on the view's real width: fit to width is as small as it goes (a pinch out never leaves the
/// page floating in grey), and five times that is as big. Before layout the fit scale means nothing, so it waits.
final class FitPDFView: PDFView {
    static let maxZoom: CGFloat = 5
    private var fitWidth: CGFloat = 0

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, document != nil, bounds.width != fitWidth else { return }
        fitWidth = bounds.width
        let fit = scaleFactorForSizeToFit
        guard fit > 0 else { return }
        minScaleFactor = fit
        maxScaleFactor = fit * Self.maxZoom
    }

    override var document: PDFDocument? {
        didSet { fitWidth = 0; setNeedsLayout() }
    }
}

/// A kind the app doesn't show itself. The phone can still preview many of these (Word, Excel, Keynote) with Quick Look.
@MainActor
struct ExternalPage: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let file: ReportFile
    @State private var preview: URL?
    @State private var sharing: SharedFile?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "doc").font(.title2).foregroundStyle(Theme.ink2)
                .frame(width: 56, height: 56)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            Text("The app can't show this file").font(.headline)
            Text("Quick Look on this phone may still open it, or share it to an app that can.")
                .font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
            HStack(spacing: 8) {
                Button("Quick Look") { fetch { preview = $0 } }.buttonStyle(InkButton())
                Button("Share") { fetch { sharing = SharedFile(url: $0) } }.buttonStyle(InkButton(quiet: true))
            }
            .disabled(busy)
            .padding(.top, 6)
            if busy { ProgressView().padding(.top, 4) }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .quickLookPreview($preview)
        .sheet(item: $sharing) { f in ShareSheet(items: [f.url]).presentationDetents([.medium, .large]) }
    }

    private func fetch(_ then: @escaping (URL) -> Void) {
        guard let api = store.api else { return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            do {
                let url = try await api.download(task: taskId, path: file.path, size: file.size, version: file.mtime ?? store.task(taskId)?.updatedAt)
                then(url)
            } catch {
                store.notice = MacAPI.why(error)
            }
        }
    }
}

struct Cannot: View {
    let title: String
    let line: String
    /// Set, it offers Try again: a load that failed had no way back but closing it.
    var retry: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: 8) {
            Text(title).font(.headline)
            if !line.isEmpty { Text(line).font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center) }
            if let retry {
                Button("Try again", action: retry)
                    .buttonStyle(InkButton(quiet: true))
                    .padding(.top, 6)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
