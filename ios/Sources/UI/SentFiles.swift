import QuickLook
import SwiftUI

/// A file on one of your own messages. A picture shows small, as you sent it; anything else is its name. A tap opens
/// it: a picture in the file viewer's image page (pinch to zoom), the rest in Quick Look. It used to be a name only,
/// with no way to see what you had sent.
@MainActor
struct SentFile: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    let file: Attachment
    @State private var thumb: UIImage?
    /// The picture, fetched: its page opens.
    @State private var viewing: SharedFile?
    /// Another kind of file, fetched: Quick Look opens.
    @State private var preview: URL?
    @State private var fetching = false

    /// The longest side of a picture in the chat.
    static let side: CGFloat = 160

    private var isImage: Bool { FileKind(name: file.name) == .image && !file.name.lowercased().hasSuffix(".svg") }
    private var isVideo: Bool { file.mime?.hasPrefix("video/") == true }

    var body: some View {
        Button(action: open) {
            if let thumb {
                Image(uiImage: thumb)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: Self.side, maxHeight: Self.side)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous).strokeBorder(Theme.line) }
                    .overlay { if fetching { WaitMark().foregroundStyle(.white) } }
            } else {
                HStack(spacing: 6) {
                    if fetching {
                        WaitMark(size: 12).foregroundStyle(Theme.ink3)
                    } else {
                        Image(systemName: isVideo ? "video" : isImage ? "photo" : "paperclip")
                    }
                    Text(file.name).lineLimit(1).truncationMode(.middle)
                }
                .font(.footnote)
                .foregroundStyle(Theme.ink2)
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .disabled(fetching)
        .accessibilityLabel(isImage ? "Picture, \(file.name)" : file.name)
        .accessibilityHint("Opens it")
        .task(id: file.id) {
            guard isImage, thumb == nil else { return }
            if case .image(let image) = await ThumbCache.shared.entry(project: projectId, file: file, kind: .image, api: store.api) { thumb = image }
        }
        .sheet(item: $viewing) { f in SentPicture(name: file.name, url: f.url) }
        .quickLookPreview($preview)
    }

    /// Fetches the file (kept on the phone after the first time) and opens it. A failure says why.
    private func open() {
        guard !fetching else { return }
        guard let api = store.api else { store.fail("Can't reach \(store.macName)"); return }
        fetching = true
        Task { @MainActor in
            defer { fetching = false }
            do {
                let url = try await api.download(project: projectId, file: file)
                if isImage { viewing = SharedFile(url: url) } else { preview = url }
            } catch {
                store.fail(store.why(error))
            }
        }
    }
}

/// A picture you sent, full size: the file viewer's image page in a sheet, with Share.
@MainActor
private struct SentPicture: View {
    @Environment(\.dismiss) private var dismiss
    let name: String
    let url: URL

    var body: some View {
        NavigationStack {
            ImagePage(url: url)
                .screenBackground()
                .navigationTitle(name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { ShareLink(item: url) { CentredSymbol("square.and.arrow.up", size: 20, weight: .medium) }.accessibilityLabel("Share") }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
        .notices()
        .tint(Theme.ink)
        .presentationBackground(Theme.bg)
    }
}
