import SwiftUI
import UIKit
import UniformTypeIdentifiers

// Share to Surfers from another app: pick a crew member or a group, add a note, Send.
// The extension can't reach your Mac (the connection and its keys live in the app), so it keeps what you shared in the
// folder it has in common with the app (ShareInbox), and the app sends it the next time it opens. The screen says so.

/// Who you can send to: one account's crew and groups. With two accounts each has its own list, by its name.
struct ShareCrew: Identifiable {
    let id: String
    /// Nil while there is only the one.
    let name: String?
    let rows: [Glance.Row]

    /// The one in front in the app comes first.
    static func all(in dir: URL? = SharedBox.dir) -> [ShareCrew] {
        guard let accounts = GlanceAccounts.load(from: dir) else { return [ShareCrew(id: "", name: nil, rows: Glance.load(from: dir)?.rows ?? [])] }
        return accounts.list.map { ShareCrew(id: $0.id, name: accounts.name($0), rows: Glance.load($0.id, from: dir)?.rows ?? []) }.filter { !$0.rows.isEmpty }
    }
}

/// What the other app handed over, read into memory.
struct SharedPayload {
    var files: [(name: String, mime: String, data: Data)] = []
    var texts: [String] = []
    var links: [String] = []
    /// Left out: too big, or more than fit.
    var skipped = 0

    var isEmpty: Bool { files.isEmpty && texts.isEmpty && links.isEmpty }

    /// "2 photos and a link", for the line under the title.
    var summary: String {
        var parts: [String] = []
        if !files.isEmpty { parts.append(files.count == 1 ? "1 file" : "\(files.count) files") }
        if !links.isEmpty { parts.append(links.count == 1 ? "1 link" : "\(links.count) links") }
        if !texts.isEmpty { parts.append("text") }
        return parts.joined(separator: ", ")
    }
}

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel(
            crews: ShareCrew.all(),
            close: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        )
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        Task { @MainActor in
            model.payload = await ShareReader.read(providers)
            model.reading = false
        }
    }
}

/// Reads what the other app shared. Pictures the agent can't open (HEIC) become JPEG, as when attached in the app.
enum ShareReader {
    static func read(_ providers: [NSItemProvider]) async -> SharedPayload {
        var out = SharedPayload()
        for p in providers {
            if out.files.count >= ShareInbox.maxFiles, isFile(p) {
                out.skipped += 1
                continue
            }
            if p.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                if let f = await image(p) { out.files.append(f) } else { out.skipped += 1 }
            } else if p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                if let f = await file(p) { out.files.append(f) } else { out.skipped += 1 }
            } else if p.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                if let u = await url(p) { out.links.append(u.absoluteString) }
            } else if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let t = await text(p) { out.texts.append(t) }
            } else if p.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
                if let f = await file(p) { out.files.append(f) } else { out.skipped += 1 }
            }
        }
        return out
    }

    private static func isFile(_ p: NSItemProvider) -> Bool {
        p.hasItemConformingToTypeIdentifier(UTType.image.identifier) || p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    }

    private static func data(_ p: NSItemProvider, _ type: UTType) async -> (Data, String?)? {
        await withCheckedContinuation { done in
            _ = p.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // The file is only there until this returns: read it now.
                guard let url, let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= ShareInbox.maxFile,
                      let data = try? Data(contentsOf: url) else { return done.resume(returning: nil) }
                done.resume(returning: (data, url.lastPathComponent))
            }
        }
    }

    private static func image(_ p: NSItemProvider) async -> (name: String, mime: String, data: Data)? {
        guard let (data, name) = await data(p, .image) else { return nil }
        let stem = ((name ?? "Photo") as NSString).deletingPathExtension
        let ext = ((name ?? "") as NSString).pathExtension.lowercased()
        // PNG, JPEG, GIF and WebP go as they are. Anything else (HEIC) becomes a JPEG.
        let keep = ["png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"]
        if let mime = keep[ext] { return (name ?? "Photo.\(ext)", mime, data) }
        guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85), jpeg.count <= ShareInbox.maxFile else { return nil }
        return ("\(stem).jpg", "image/jpeg", jpeg)
    }

    private static func file(_ p: NSItemProvider) async -> (name: String, mime: String, data: Data)? {
        guard let (data, name) = await data(p, .data) else { return nil }
        let n = name ?? p.suggestedName ?? "file"
        let mime = UTType(filenameExtension: (n as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        return (n, mime, data)
    }

    private static func url(_ p: NSItemProvider) async -> URL? {
        await withCheckedContinuation { done in
            _ = p.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) }
        }
    }

    private static func text(_ p: NSItemProvider) async -> String? {
        await withCheckedContinuation { done in
            _ = p.loadObject(ofClass: String.self) { text, _ in done.resume(returning: text) }
        }
    }
}

@MainActor
final class ShareModel: ObservableObject {
    let crews: [ShareCrew]
    let close: () -> Void
    @Published var payload = SharedPayload()
    @Published var reading = true
    @Published var picked: Pick?
    @Published var note = ""
    /// Set once it is kept: the screen says where it went, then closes.
    @Published var kept: String?
    @Published var failed: String?

    struct Pick: Equatable {
        let crew: String
        let row: String
    }

    init(crews: [ShareCrew], close: @escaping () -> Void) {
        self.crews = crews
        self.close = close
        // One crew member: nothing to pick.
        if crews.count == 1, crews[0].rows.count == 1 { picked = Pick(crew: crews[0].id, row: crews[0].rows[0].id) }
    }

    var isEmpty: Bool { crews.allSatisfy { $0.rows.isEmpty } }

    var canSend: Bool {
        picked != nil && !reading && kept == nil && (!payload.isEmpty || !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    func send() {
        guard let picked, let row = crews.first(where: { $0.id == picked.crew })?.rows.first(where: { $0.id == picked.row }) else { return }
        let text = ShareInbox.text(note: note, texts: payload.texts, links: payload.links)
        if ShareInbox.add(target: row.id, group: row.group, targetName: row.name, text: text, files: payload.files, account: picked.crew) != nil {
            kept = row.name
        } else {
            failed = "Couldn't keep that for \(row.name). Open Surfers and attach it there."
        }
    }
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            Group {
                if let name = model.kept {
                    done(name)
                } else if model.isEmpty {
                    empty
                } else {
                    form
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Tones.bg.ignoresSafeArea())
            .navigationTitle("Share to Surfers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(model.kept == nil ? "Cancel" : "Done") { model.close() }
                }
                if model.kept == nil, !model.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Send") { model.send() }.disabled(!model.canSend)
                    }
                }
            }
        }
        .tint(Tones.ink)
    }

    private var form: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    TextField("Add a note", text: $model.note, axis: .vertical)
                        .lineLimit(1...5)
                        .focused($typing)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .background(Tones.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    Group {
                        if model.reading {
                            Text("Reading what you shared…")
                        } else if model.payload.isEmpty {
                            Text("Nothing to attach. You can still send a note.")
                        } else {
                            Text("With it: \(model.payload.summary)\(model.payload.skipped > 0 ? ". \(model.payload.skipped) left out (over 30 MB, or more than 10)" : "")")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(Tones.ink3)
                    .padding(.horizontal, 4)
                }
                ForEach(model.crews) { crew in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(crew.name.map { "Send to \($0)" } ?? "Send to")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Tones.ink2).padding(.horizontal, 4)
                        VStack(spacing: 0) {
                            ForEach(Array(crew.rows.enumerated()), id: \.element.id) { i, row in
                                let pick = ShareModel.Pick(crew: crew.id, row: row.id)
                                if i > 0 { Divider().padding(.leading, 14 + ShareFace.size + 12) }
                                Button { model.picked = pick } label: { rowLabel(row, on: model.picked == pick) }
                                    .buttonStyle(.plain)
                                    .accessibilityAddTraits(model.picked == pick ? .isSelected : [])
                            }
                        }
                        .background(Tones.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    }
                }
                if let failed = model.failed {
                    Text(failed).font(.footnote).foregroundStyle(Tones.del).padding(.horizontal, 4)
                }
                Text("It goes out the next time you open Surfers.")
                    .font(.footnote)
                    .foregroundStyle(Tones.ink3)
                    .padding(.horizontal, 4)
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func rowLabel(_ row: Glance.Row, on: Bool) -> some View {
        HStack(spacing: 12) {
            ShareFace(row: row)
            VStack(alignment: .leading, spacing: 1) {
                Text(row.name).font(.body).foregroundStyle(Tones.ink).lineLimit(1)
                Text(row.group ? ((row.members ?? 0) == 1 ? "Group · 1 crew member" : "Group · \(row.members ?? 0) crew members") : "Crew member")
                    .font(.footnote)
                    .foregroundStyle(Tones.ink3)
            }
            Spacer(minLength: 0)
            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                .font(.title3)
                .foregroundStyle(on ? Tones.ink : Tones.ink3)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
    }

    private func done(_ name: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 44)).foregroundStyle(Tones.ink)
            Text("Kept for \(name)").font(.headline).foregroundStyle(Tones.ink)
            Text("Open Surfers and it is sent.")
                .font(.callout)
                .foregroundStyle(Tones.ink2)
                .multilineTextAlignment(.center)
        }
        .padding(30)
    }

    private var empty: some View {
        VStack(spacing: 10) {
            Text("No crew yet").font(.headline).foregroundStyle(Tones.ink)
            Text("Open Surfers and sign in first. Your crew members show up here after that.")
                .font(.callout)
                .foregroundStyle(Tones.ink2)
                .multilineTextAlignment(.center)
        }
        .padding(30)
    }
}

/// Who it goes to, by face, as on Home: a crew member's cat, or a group's first four on a tile (the app's GroupFace).
struct ShareFace: View {
    static let size: CGFloat = 36
    let row: Glance.Row

    var body: some View {
        let ids = (row.faces ?? []).filter { Avatars.isFace($0) }
        let size = Self.size
        Group {
            if !row.group {
                CatAvatarView(id: ids.first ?? Avatars.fromId(row.id), size: size, blink: false)
            } else {
                let one = ((size - 6) / 2).rounded()
                ZStack {
                    RoundedRectangle(cornerRadius: (size * 0.3).rounded(), style: .continuous).fill(Tones.bg)
                    if ids.count <= 1 {
                        CatAvatarView(id: ids.first ?? Avatars.appFace, size: size - 6, blink: false)
                    } else {
                        VStack(spacing: 1) {
                            ForEach(Array(stride(from: 0, to: ids.count, by: 2)), id: \.self) { i in
                                HStack(spacing: 1) {
                                    ForEach(Array(ids[i..<min(i + 2, ids.count)].enumerated()), id: \.offset) { _, id in
                                        CatAvatarView(id: id, size: one, blink: false)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
