import SwiftUI

/// Search, from the button beside + on Home: bots and groups by name, tasks by title, and anything said in a
/// chat, a group's feed or a thread, the same as ⌘K on the Mac. Picking a message opens it at that message.
@MainActor
struct SearchSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var typing = true
    /// What the last search found, and the words it looked for. It runs off the main thread a moment after you stop
    /// typing: on the main thread, on every key and every update from the Mac, it took about 100 ms a key.
    @State private var found = Search.Results()
    @State private var foundWords: [String] = []
    var open: (Route) -> Void

    /// Runs again when the words change, or when something Search reads changed (StateIndex.searchRev).
    private struct Asked: Equatable {
        let words: [String]
        let rev: Int
    }

    var body: some View {
        let typed = Search.words(query)
        let ws = foundWords
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if typed.isEmpty {
                        let open = TaskSheetLook.openTasks(in: store.index.ownTasks, limit: 5)
                        if !open.isEmpty {
                            group("Open tasks") { ForEach(open) { taskRow($0) } }
                        }
                        let recent = store.live.projects.sorted { $0.lastActivity > $1.lastActivity }.prefix(6)
                        group("Recent") { ForEach(Array(recent)) { projectRow($0) } }
                    } else if found.isEmpty, foundWords == typed {
                        Text("Nothing matches “\(query)”.")
                            .font(.subheadline)
                            .foregroundStyle(Theme.ink3)
                            .padding(.horizontal, 20)
                    } else {
                        if !found.projects.isEmpty { group("Crew") { ForEach(found.projects) { projectRow($0) } } }
                        if !found.groups.isEmpty { group("Groups") { ForEach(found.groups) { groupRow($0) } } }
                        if !found.tasks.isEmpty { group("Tasks") { ForEach(found.tasks) { taskRow($0) } } }
                        if !found.messages.isEmpty { group("Messages") { ForEach(found.messages) { messageRow($0, ws) } } }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.immediately)
            .screenBackground()
            .navigationTitle("Search")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, isPresented: $typing, placement: .navigationBarDrawer(displayMode: .always), prompt: "Crew and messages")
            .task(id: Asked(words: typed, rev: store.index.searchRev)) { await search(query, typed) }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
    }

    /// Waits a moment for more keys, then searches off the main thread. A newer search cancels this one.
    private func search(_ query: String, _ ws: [String]) async {
        guard !ws.isEmpty else {
            found = Search.Results()
            foundWords = []
            return
        }
        // Only while typing: a new state from the Mac with the same words searches at once.
        if ws != foundWords { try? await Task.sleep(for: .milliseconds(150)) }
        guard !Task.isCancelled else { return }
        // Read here, not in body: the whole state changes on every update, and body would draw again with it.
        let snap = store.everything
        let work = Task.detached(priority: .userInitiated) { Search.find(query, in: snap) }
        let out = await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
        guard !Task.isCancelled else { return }
        found = out
        foundWords = ws
    }

    private func go(_ route: Route, message: String? = nil) {
        store.focusMessage = message
        dismiss()
        open(route)
    }

    private func group<Content: View>(_ title: String, @ViewBuilder _ rows: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.ink2)
                .padding(.horizontal, 20)
            rows()
        }
    }

    private func projectRow(_ p: Project) -> some View {
        Button { go(.project(p.id)) } label: { ProjectRow(project: p) }
            .buttonStyle(RowPress())
    }

    private func groupRow(_ g: ChatGroup) -> some View {
        Button { go(.group(g.id)) } label: { GroupRow(group: g) }
            .buttonStyle(RowPress())
    }

    /// Where a message opens, at the message: a bot's chat or task, a group's feed (its post) or the thread.
    static func route(_ hit: Search.Hit) -> (Route, String) {
        if let g = hit.group, let th = hit.thread {
            return hit.isPost ? (.group(g.id), th.id) : (.thread(th.id), hit.message.id)
        }
        if let t = hit.task { return (.task(t.id), hit.message.id) }
        return (.project(hit.message.projectId), hit.message.id)
    }

    private func taskRow(_ found: AgentTask) -> some View {
        // As it is now: the search ran a while ago, and a task's status moves without anything Search reads changing.
        let t = store.task(found.id) ?? found
        let meta = BoardLook.meta(t, prs: store.prs(of: t.id))
        let proj = store.project(t.projectId)?.name ?? ""
        return Button { go(.task(t.id)) } label: {
            HStack(spacing: 8) {
                // As wide as a crew row's face, so every section's words start on one line.
                StatusIcon(status: t.status)
                    .frame(width: Self.faceColumn)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t.title).font(.body.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.leading)
                    Text(proj.isEmpty ? meta.label : "\(proj) · \(meta.label)")
                        .font(.subheadline)
                        .foregroundStyle(meta.fail ? Theme.del : meta.ready ? Theme.add : Theme.ink2)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, 14)
            .padding(.trailing, 20)
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
    }

    /// The width of the face on a crew row (ProjectRow), which the other rows' icons sit in.
    static let faceColumn: CGFloat = 57

    private func messageRow(_ hit: Search.Hit, _ ws: [String]) -> some View {
        Button {
            let (route, focus) = Self.route(hit)
            go(route, message: focus)
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Group {
                    if let g = hit.group {
                        GroupFace(group: g, size: 30)
                    } else if let p = hit.project {
                        ProjectAvatar(project: p, size: 30)
                    }
                }
                .frame(width: Self.faceColumn)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(Self.place(hit))
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        Text(Words.when(hit.message.at)).font(.caption).foregroundStyle(Theme.ink3)
                    }
                    Text(snippet(hit.message, hit.snippet, ws))
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, 20)
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
    }

    /// Where it was said: "Crew member · Task", "Group · Thread", or just the name.
    static func place(_ hit: Search.Hit) -> String {
        if let g = hit.group {
            guard let th = hit.thread, !hit.isPost else { return g.name }
            return "\(g.name) · \(th.title)"
        }
        let name = hit.project?.name ?? ""
        return hit.task.map { "\(name) · \($0.title)" } ?? name
    }

    /// The words around the match, with every match in bold ink, and "You:" on your own messages.
    private func snippet(_ m: Message, _ snippet: String, _ ws: [String]) -> AttributedString {
        var text = AttributedString(snippet)
        for w in ws {
            var from = text.startIndex
            while from < text.endIndex, let r = text[from...].range(of: w, options: .caseInsensitive) {
                text[r].font = .subheadline.weight(.semibold)
                text[r].foregroundColor = Theme.ink
                from = r.upperBound
            }
        }
        guard m.role == "user" else { return text }
        var who = AttributedString("\(youName): ")
        who.foregroundColor = Theme.ink3
        return who + text
    }
}
