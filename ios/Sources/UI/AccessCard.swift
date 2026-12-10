import SwiftUI

/// A bot asking for something in its chat: a folder on your Mac, an app, its sandbox computer, or making images.
/// Same as the Mac's AccessCard. Answered, it folds into a quiet line: "You gave it …" or "Not now: …".
@MainActor
struct AccessCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    @State private var picking = false
    /// A plain folder you picked: it asks read only or can change files before it goes.
    @State private var folder: Folder?
    /// Which button's call is on its way.
    @State private var sending: String?

    var body: some View {
        if let a = message.access {
            // In a group thread the bot is botId; in a bot's own chat it is the chat's projectId.
            let bot = store.project(message.botId ?? message.projectId)
            if a.status == "open" { card(a, bot) } else { answered(a) }
        }
    }

    private func answered(_ a: AccessAsk) -> some View {
        Group {
            if a.status == "given" {
                Text("You gave it ") + Text(a.given ?? AccessWords.what(a)).fontWeight(.semibold)
            } else {
                Text("Not now: " + AccessWords.what(a))
            }
        }
        .font(.footnote)
        .foregroundStyle(Theme.ink2)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }

    private func card(_ a: AccessAsk, _ bot: Project?) -> some View {
        let name = bot?.name ?? "This crew member"
        let server = a.kind == "app" ? AccessWords.server(for: a.app, in: store.live.mcpServers) : nil
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: AccessWords.icon(a.kind))
                .font(.title3)
                .foregroundStyle(Theme.ink2)
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(folder?.name ?? AccessWords.title(a, bot: name)).font(.callout.weight(.semibold))
                    Text(folder.map { AccessWords.short($0.path) } ?? a.why)
                        .font(.footnote)
                        .foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if folder == nil, let note = AccessWords.note(a, server: server, bot: bot) {
                        Text(note).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
                    }
                }
                buttons(a, bot, server)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .disabled(sending != nil)
        .sheet(isPresented: $picking) {
            FolderPicker { f in
                // A repo goes as it is (each task gets its own copy); a plain folder asks how much it may do.
                if f.isGit { send("folder", ["path": f.path]) } else { folder = f }
            }
            .notices()
        }
    }

    @ViewBuilder
    private func buttons(_ a: AccessAsk, _ bot: Project?, _ server: McpServer?) -> some View {
        // Side by side while both labels fit in full, else stacked: "Choose folder…" was cut to "Choose fold…".
        ViewThatFits(in: .horizontal) {
            // Sized to their labels side by side; split evenly, the first label was cut even when both fitted.
            HStack(spacing: 8) { buttonRow(a, bot, server, wide: false) }.frame(maxWidth: .infinity, alignment: .leading)
            VStack(spacing: 8) { buttonRow(a, bot, server, wide: true) }
        }
    }

    @ViewBuilder
    private func buttonRow(_ a: AccessAsk, _ bot: Project?, _ server: McpServer?, wide: Bool) -> some View {
        if let folder {
            button("Read only", key: "ro", quiet: true, wide: wide) { send("ro", ["path": folder.path, "canChange": false]) }
            button("Can change files", key: "rw", wide: wide) { send("rw", ["path": folder.path, "canChange": true]) }
        } else {
            switch a.kind {
            case "folder":
                button("Choose folder…", key: "pick", wide: wide) { picking = true }
            case "app":
                if let server { button("Turn on \(server.name)", key: "app", wide: wide) { send("app", ["mcp": server.id]) } }
            case "computer":
                if let computer = bot?.computer, !computer.isEmpty {
                    button("Use its computer", key: "computer", wide: wide) { send("computer", ["computer": computer]) }
                }
            case "images":
                button("Turn on images", key: "images", wide: wide) { send("images", [:]) }
            default:
                EmptyView()
            }
            button("Not now", key: "no", quiet: true, wide: wide) { send("no", ["give": false]) }
        }
    }

    private func button(_ title: String, key: String, quiet: Bool = false, wide: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if sending == key { ProgressView().tint(quiet ? Theme.ink : Theme.onInk) } else { Text(title) }
        }
        .buttonStyle(InkButton(quiet: quiet, wide: wide))
    }

    private func send(_ key: String, _ body: [String: Any]) {
        sending = key
        Task { @MainActor in
            if await store.answerAccess(message, body) { folder = nil }
            sending = nil
        }
    }
}

/// The words on an access card, the same as the Mac's.
enum AccessWords {
    static func icon(_ kind: String) -> String {
        switch kind {
        case "folder": return "folder"
        case "computer": return "display"
        case "images": return "photo"
        default: return "puzzlepiece.extension"
        }
    }

    static func title(_ a: AccessAsk, bot: String) -> String {
        switch a.kind {
        case "folder": return "\(bot) would like to use a folder on your \(Desktop.word)"
        case "app": return "Connect \(a.app?.isEmpty == false ? a.app! : "an app")"
        case "computer": return "\(bot) would like a sandbox computer"
        case "images": return "\(bot) would like to make images"
        default: return "\(bot) is asking for something"
        }
    }

    /// What it asked for, for "Not now: …" and a missing "given".
    static func what(_ a: AccessAsk) -> String {
        switch a.kind {
        case "folder": return "a folder"
        case "app": return a.app?.isEmpty == false ? a.app! : "an app"
        case "computer": return "a sandbox computer"
        case "images": return "making images"
        default: return "what it asked for"
        }
    }

    /// What can't be done from the phone, said plainly under the reason.
    static func note(_ a: AccessAsk, server: McpServer?, bot: Project?) -> String? {
        switch a.kind {
        case "folder": return a.path.map { "It suggested \(short($0))." }
        case "app": return server == nil ? "Connect it on your \(Desktop.word), in Settings, then turn it on here." : nil
        case "computer": return bot?.computer?.isEmpty == false ? nil : "Set up a sandbox computer on your \(Desktop.word) first."
        default: return nil
        }
    }

    /// The MCP server from your Mac's library with the app's name in it, or the other way round. Same as the Mac.
    static func server(for app: String?, in servers: [McpServer]) -> McpServer? {
        let want = (app ?? "").lowercased().trimmingCharacters(in: .whitespaces)
        guard !want.isEmpty else { return nil }
        return servers.first { s in
            let have = s.name.lowercased()
            return !have.isEmpty && (have.contains(want) || want.contains(have))
        }
    }

    /// "~/Documents/Finance" for "/Users/me/Documents/Finance".
    static func short(_ path: String) -> String {
        path.replacingOccurrences(of: "^/(Users|home)/[^/]+", with: "~", options: .regularExpression)
    }
}
