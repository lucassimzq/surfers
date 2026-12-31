import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Pasting pictures and files into the message box, as on the Mac. SwiftUI's TextField only ever pastes text
/// (its Paste item doesn't even show for a copied photo), so the box's text is a UITextView that knows files.
enum Paste {
    /// Whether one copied thing is a file to attach, from its type identifiers alone. Reading types never shows
    /// iOS's "Allow Paste" prompt, so this is safe to ask whenever the edit menu opens.
    /// A picture always is. Text, rich text and links aren't (they paste as words). Anything else with data is,
    /// and so is a file copied in the Files app, which may come only as a file link.
    static func isFile(_ types: [String]) -> Bool {
        let uts = types.compactMap { UTType($0) }
        if uts.contains(where: { $0.conforms(to: .image) }) { return true }
        if uts.contains(where: { $0.conforms(to: .text) || ($0.conforms(to: .url) && !$0.conforms(to: .fileURL)) || rich($0) }) {
            return false
        }
        return uts.contains { $0.conforms(to: .data) || $0.conforms(to: .fileURL) }
    }

    /// Rich text kinds that don't say they are text.
    private static func rich(_ t: UTType) -> Bool {
        [UTType.rtfd, .flatRTFD, .webArchive].contains { t.conforms(to: $0) } || t.identifier == "com.apple.uikit.attributedstring"
    }

    /// Whether the pasteboard holds anything to attach.
    static func hasFiles(_ board: UIPasteboard = .general) -> Bool {
        guard board.numberOfItems > 0, let sets = board.types(forItemSet: nil) else { return false }
        return sets.contains(where: isFile)
    }

    /// The type to read a copied file as: the picture or video if there is one, else its first data type.
    static func bestType(_ types: [String]) -> UTType? {
        let uts = types.compactMap { UTType($0) }
        return uts.first { $0.conforms(to: .image) }
            ?? uts.first { $0.conforms(to: .movie) || $0.conforms(to: .audiovisualContent) }
            ?? uts.first { $0.conforms(to: .data) && !$0.conforms(to: .text) }
    }

    /// The copied files as chips to show at once and a way to read each (AppStore.attach(reading:)), or nil when
    /// nothing copied is a file. Only the types are looked at here. The bytes are read from the pasteboard on the
    /// main thread a moment later, once the chips are on screen; converting (HEIC to JPEG) and shrinking then happen
    /// off it. Only called from a Paste the person chose, so iOS doesn't ask to allow it.
    @MainActor
    static func reading(_ board: UIPasteboard = .general) -> ReadingFiles? {
        let sets = board.types(forItemSet: nil) ?? []
        Pick.resetSeq()
        let items: [(Int, UTType)] = sets.enumerated().compactMap { i, types in isFile(types) ? bestType(types).map { (i, $0) } : nil }
        if !items.isEmpty {
            let hints = items.map { ReadingFiles.Hint(mime: $0.1.conforms(to: .image) ? "image/jpeg" : $0.1.conforms(to: .movie) || $0.1.conforms(to: .audiovisualContent) ? "video/quicktime" : $0.1.preferredMIMEType ?? "application/octet-stream") }
            return ReadingFiles(hints: hints) { n in
                let (i, type) = items[n]
                // Let the chips draw before the pasteboard hands over a big picture.
                try? await Task.sleep(for: .milliseconds(40))
                guard let data = await MainActor.run(body: { board.data(forPasteboardType: type.identifier, inItemSet: IndexSet(integer: i))?.first }) else { return nil }
                return picked(data, type: type)
            }
        }
        // A file copied in the Files app can come only as a link to it.
        let urls = board.hasURLs ? (board.urls ?? []).filter(\.isFileURL) : []
        if urls.isEmpty { return nil }
        let hints = urls.map { ReadingFiles.Hint(name: $0.lastPathComponent, mime: UTType(filenameExtension: $0.pathExtension)?.preferredMIMEType ?? "application/octet-stream") }
        return ReadingFiles(hints: hints) { i in Pick.file(urls[i]) }
    }

    /// One copied thing's bytes as a file to attach.
    static func picked(_ data: Data, type: UTType) -> PickedFile? {
        if type.conforms(to: .image) { return Pick.image(data, type: type) }
        if type.conforms(to: .movie) || type.conforms(to: .audiovisualContent) {
            return PickedFile(data: data, name: Pick.stampName(prefix: "Video", ext: type.preferredFilenameExtension ?? "mov"), mime: type.preferredMIMEType ?? "video/quicktime")
        }
        let ext = type.preferredFilenameExtension.map { "." + $0 } ?? ""
        return PickedFile(data: data, name: "Pasted file" + ext, mime: type.preferredMIMEType ?? "application/octet-stream")
    }

    /// Pasting text at or above either threshold auto-converts to a .txt snippet attachment.
    static let longPasteChars = 800
    static let longPasteLines = 15

    static func snippetLines(_ text: String) -> Int {
        text.isEmpty ? 0 : text.split(separator: "\n", omittingEmptySubsequences: false).count
    }

    static func isLongPaste(_ text: String) -> Bool {
        text.count >= longPasteChars || snippetLines(text) >= longPasteLines
    }

    /// Whether an attachment is a pasted-text snippet (shown as a collapsible card in chat on Mac and iPhone).
    static func isSnippet(_ att: Attachment) -> Bool {
        att.name.hasPrefix("Pasted text") && att.name.lowercased().hasSuffix(".txt")
    }
}

/// The text view under the message box's words. Paste shows for a copied picture or file too, and attaches it.
/// Pasting long text (crash logs, stack traces, big outputs) turns into a .txt snippet chip instead of flooding the box.
final class PasteTextView: UITextView {
    /// Set when this chat takes files. Without it, Paste is plain text pasting.
    var onFiles: ((ReadingFiles) -> Void)?
    /// Set when this chat takes files: called when pasted text exceeds the long-paste threshold.
    var onLongText: ((String) -> Void)?

    /// Leaving the screen (a pushed thread or task covers it) gives up the keyboard, so it isn't brought back over
    /// a screen that won't make room for it.
    override func willMove(toWindow newWindow: UIWindow?) {
        if newWindow == nil, isFirstResponder { resignFirstResponder() }
        super.willMove(toWindow: newWindow)
    }

    /// All of the words fit in the box, so there is nothing to scroll. UIKit scrolls to the caret as a new line starts,
    /// before the box has grown for it, which made the words jump up and back.
    var fits = true {
        didSet {
            if fits, !oldValue { super.contentOffset = .zero }
            // Now past the tallest the box gets: the caret's line comes into view.
            if !fits, oldValue { scrollRangeToVisible(selectedRange) }
        }
    }
    /// Typing at the end keeps the usual space under the last line. UIKit stops as soon as the caret itself shows,
    /// which left the last line touching the buttons' row.
    func restAtEnd(_ height: CGFloat) {
        guard !fits, selectedRange.length == 0, selectedRange.location == (text as NSString).length else { return }
        contentOffset = CGPoint(x: 0, y: max(0, height - bounds.height))
    }
    override var contentOffset: CGPoint {
        get { super.contentOffset }
        set { super.contentOffset = fits ? .zero : newValue }
    }
    override func setContentOffset(_ contentOffset: CGPoint, animated: Bool) {
        super.setContentOffset(fits ? .zero : contentOffset, animated: animated && !fits)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), onFiles != nil, Paste.hasFiles() { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        if let onFiles, Paste.hasFiles(), let files = Paste.reading() {
            // Their chips show now; the pictures are read after (a big one took a visible moment with nothing shown).
            onFiles(files)
            return
        }
        if let onLongText, let s = UIPasteboard.general.string, Paste.isLongPaste(s) {
            onLongText(s)
            return
        }
        super.paste(sender)
    }
}

/// Holds the text view at the size the words are laid out at (ComposerShape.text) while SwiftUI moves and grows this
/// view around it. The text view itself would be given every width in between, and wrap its words again on each frame.
final class ComposerTextHolder: UIView {
    let words = PasteTextView()
    /// The words last shown, to tell a change of words from any other update.
    var drawn = ""
    var size = CGSize.zero {
        didSet { if size != oldValue { setNeedsLayout() } }
    }
    /// Shows only as much of the words as the box has grown for, top to bottom; never cuts them at the sides.
    private let shown = CALayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(words)
        shown.backgroundColor = UIColor.black.cgColor
        layer.mask = shown
    }

    required init?(coder: NSCoder) { fatalError("not from a storyboard") }

    override func layoutSubviews() {
        super.layoutSubviews()
        words.frame = CGRect(origin: .zero, size: size)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shown.frame = bounds.insetBy(dx: -100, dy: 0)
        CATransaction.commit()
    }
}

/// The message box's words: grows from one line to six, then scrolls, like the TextField it replaces.
struct ComposerText: UIViewRepresentable {
    let placeholder: String
    @Binding var text: String
    /// Where pasted files go. Nil: this box takes text only.
    var onFiles: ((ReadingFiles) -> Void)?
    /// Where long pasted text goes as a .txt snippet. Nil: paste inline as usual.
    var onLongText: ((String) -> Void)?
    /// Where the caret is, in UTF-16 offsets, for @ suggestions. Nil: not followed.
    var caret: Binding<Int>? = nil
    /// Set to move the caret once the text changes (after picking a suggestion); cleared once done.
    var moveCaret: Binding<Int?>? = nil
    /// A group's bot names: "@Name" shows in orange as you type, like in the sent message.
    var mentionNames: [String] = []
    /// The size the words are laid out at.
    var size = CGSize.zero
    /// Told which view you type in.
    var sizer: ComposerSizer?
    /// Words you said that can still change (Talk): shown quieter.
    var quiet: NSRange? = nil
    /// You tapped into the words to type.
    var onEditing: (() -> Void)? = nil
    /// Centres one line on the 44pt buttons beside it.
    static let inset: CGFloat = 11

    /// The box's text style, on the view you type in and the one that measures (ComposerSizer): they must wrap alike.
    static func dress(_ v: PasteTextView) {
        v.font = .preferredFont(forTextStyle: .body)
        v.adjustsFontForContentSizeCategory = true
        v.textColor = .label
        v.backgroundColor = .clear
        v.textContainerInset = UIEdgeInsets(top: inset, left: 0, bottom: inset, right: 0)
        v.textContainer.lineFragmentPadding = 0
        // While the box grows the words reach a little under it, and must not make room for the keyboard there.
        v.contentInsetAdjustmentBehavior = .never
    }

    func makeUIView(context: Context) -> ComposerTextHolder {
        let holder = ComposerTextHolder()
        let v = holder.words
        v.delegate = context.coordinator
        Self.dress(v)
        sizer?.typeHere = v
        v.accessibilityLabel = placeholder
        return holder
    }

    func updateUIView(_ holder: ComposerTextHolder, context: Context) {
        let v = holder.words
        context.coordinator.parent = self
        let text = context.coordinator.handing ? v.text ?? "" : text
        let changed = v.text != text || holder.drawn != text
        holder.drawn = text
        if v.text != text {
            context.coordinator.updating = true
            v.text = text
            if let target = moveCaret?.wrappedValue {
                v.selectedRange = NSRange(location: min(max(0, target), (v.text as NSString).length), length: 0)
            }
            context.coordinator.updating = false
            context.coordinator.selectionChanged(v)
        } else if let target = moveCaret?.wrappedValue, target != v.selectedRange.location {
            v.selectedRange = NSRange(location: min(max(0, target), (v.text as NSString).length), length: 0)
        }
        if context.coordinator.painted != mentionNames || v.text != context.coordinator.paintedText || context.coordinator.quieted != quiet {
            context.coordinator.paint(v)
        }
        if let moveCaret, moveCaret.wrappedValue != nil {
            DispatchQueue.main.async { moveCaret.wrappedValue = nil }
        }
        v.onFiles = onFiles
        v.onLongText = onLongText
        v.accessibilityLabel = placeholder
        if holder.size != size {
            holder.size = size
            // Laid out now, so the words are wrapped for their new width before the box starts to move.
            holder.layoutIfNeeded()
        }
        let height = v.sizeThatFits(CGSize(width: size.width, height: .greatestFiniteMagnitude)).height
        v.fits = height <= size.height + 0.5
        if changed {
            v.restAtEnd(height)
            // UIKit scrolls to the caret once more after a change.
            DispatchQueue.main.async { [weak v] in v?.restAtEnd(height) }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerTextHolder, context: Context) -> CGSize? { size }

    /// How plain words look. Not the text view's own font: that's the first character's, which is bold when the text
    /// starts with a mention.
    static var plain: [NSAttributedString.Key: Any] {
        [.font: UIFont.preferredFont(forTextStyle: .body), .foregroundColor: UIColor.label]
    }

    /// Plain words with orange, bold "@Name" tags.
    static func paint(_ text: NSMutableAttributedString, names: [String]) {
        text.setAttributes(plain, range: NSRange(location: 0, length: text.length))
        guard !names.isEmpty else { return }
        let font = UIFont.preferredFont(forTextStyle: .body)
        let bold = UIFont(descriptor: font.fontDescriptor.withSymbolicTraits(.traitBold) ?? font.fontDescriptor, size: font.pointSize)
        for r in Groups.mentionRanges(text.string, names: names) where NSMaxRange(r) <= text.length {
            text.addAttributes([.foregroundColor: UIColor(Theme.motto), .font: bold], range: r)
        }
    }

    static func painted(_ text: String, names: [String]) -> NSAttributedString {
        let out = NSMutableAttributedString(string: text)
        paint(out, names: names)
        return out
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerText
        /// Set while the text is put in from outside, so the caret isn't reported in the middle of a view update.
        var updating = false
        /// What you typed is on its way to the draft. SwiftUI first finishes a drawing that was still waiting, with the
        /// words from before this letter: put in then, they took the letter out again. It happened when letters came
        /// faster than the chat drew, like while it was busy.
        var handing = false
        init(_ parent: ComposerText) { self.parent = parent }
        var painted: [String] = []
        var paintedText = ""
        var quieted: NSRange?
        func textViewDidBeginEditing(_ v: UITextView) { parent.onEditing?() }
        func textViewDidChange(_ v: UITextView) {
            paint(v)
            handing = true
            parent.text = v.text
            handing = false
        }
        /// Orange "@Name" tags, set on the text's attributes so the caret and typing stay where they are.
        func paint(_ v: UITextView) {
            painted = parent.mentionNames
            paintedText = v.text
            quieted = parent.quiet
            guard v.markedTextRange == nil else { return }
            let storage = v.textStorage
            storage.beginEditing()
            ComposerText.paint(storage, names: parent.mentionNames)
            if let q = parent.quiet, NSMaxRange(q) <= storage.length { storage.addAttribute(.foregroundColor, value: UIColor(Theme.ink3), range: q) }
            storage.endEditing()
            v.typingAttributes = ComposerText.plain
        }
        func textViewDidChangeSelection(_ v: UITextView) {
            if !updating { selectionChanged(v) }
        }
        func selectionChanged(_ v: UITextView) {
            guard let caret = parent.caret else { return }
            let at = v.selectedRange.location
            DispatchQueue.main.async { if caret.wrappedValue != at { caret.wrappedValue = at } }
        }
    }
}

/// The keyboard, closed from wherever it was opened.
enum Keyboard {
    @MainActor static func close() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}
