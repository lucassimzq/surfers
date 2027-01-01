import SwiftUI

/// Which kind of result Search shows: the chips under the field.
enum SearchScope: String, CaseIterable, Identifiable {
    case all = "All", crew = "Crew", tasks = "Tasks", messages = "Messages"
    var id: String { rawValue }

    /// What the scope keeps of what the words found.
    func keep(_ r: Search.Results) -> Search.Results {
        switch self {
        case .all: return r
        case .crew: return Search.Results(projects: r.projects, groups: r.groups)
        case .tasks: return Search.Results(tasks: r.tasks)
        case .messages: return Search.Results(messages: r.messages)
        }
    }
}

/// Search, from the sidebar's foot (SearchSheet): bots and groups by name, tasks by title, and anything said in a chat,
/// a group's feed or a thread, the same as ⌘K on the Mac. Picking a message opens it at that message. With no words,
/// Tasks lists every open task: the way to every task there is, over all projects.
@MainActor
struct SearchResults: View {
    @Environment(AppStore.self) private var store
    let query: String
    @Binding var scope: SearchScope
    /// Where to go, and the message to open it at.
    var open: (Route, String?) -> Void
    /// What the last search found, and the words it looked for. It runs off the main thread a moment after you stop
    /// typing: on the main thread, on every key and every update from the Mac, it took about 100 ms a key.
    @State private var found = Search.Results()
    @State private var foundWords: [String] = []

    /// Runs again when the words change, or when something Search reads changed (StateIndex.searchRev).
    private struct Asked: Equatable {
        let words: [String]
        let rev: Int
    }

    var body: some View {
        let typed = Search.words(query)
        let ws = foundWords
        let shown = scope.keep(found)
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                chips
                if typed.isEmpty {
                    empty
                } else if shown.isEmpty, foundWords == typed {
                    Text("Nothing matches “\(query)”.")
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 20)
                } else {
                    if !shown.projects.isEmpty { group("Crew") { ForEach(shown.projects) { projectRow($0) } } }
                    if !shown.groups.isEmpty { group("Groups") { ForEach(shown.groups) { groupRow($0) } } }
                    if !shown.tasks.isEmpty { group("Tasks") { ForEach(shown.tasks) { taskRow($0) } } }
                    if !shown.messages.isEmpty { group("Messages") { ForEach(shown.messages) { messageRow($0, ws) } } }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12)
            .noScrollToTop()
        }
        .scrollDismissesKeyboard(.immediately)
        .task(id: Asked(words: typed, rev: store.index.searchRev)) { await search(query, typed) }
    }

    /// No words yet: what you likely came for in this scope.
    @ViewBuilder private var empty: some View {
        switch scope {
        case .all:
            let open = TaskSheetLook.openTasks(in: store.index.ownTasks, limit: 5)
            if !open.isEmpty {
                group("Open tasks") {
                    ForEach(open) { taskRow($0) }
                    boardRow
                }
            }
            let recent = store.live.projects.sorted { $0.lastActivity > $1.lastActivity }.prefix(6)
            group("Recent") { ForEach(Array(recent)) { projectRow($0) } }
        case .crew:
            let crew = store.live.projects.sorted { $0.lastActivity > $1.lastActivity }
            if !store.live.groups.isEmpty { group("Groups") { ForEach(store.live.groups) { groupRow($0) } } }
            group("Crew") { ForEach(crew) { projectRow($0) } }
        case .tasks:
            let groups = TaskSheetLook.groups(store.index.board)
            if groups.isEmpty {
                hint("Nothing open right now.")
            }
            ForEach(groups, id: \.kind) { g in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        StatusIcon(status: g.kind.raw).accessibilityHidden(true)
                        Text(g.kind.word).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink2)
                        Text("\(g.ids.count)").font(.subheadline).foregroundStyle(Theme.ink3)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, 20)
                    ForEach(g.ids, id: \.self) { id in if let t = store.task(id) { taskRow(t) } }
                }
            }
            boardRow
        case .messages:
            hint("Type to search everything said in your chats, groups and threads.")
        }
    }

    private func hint(_ words: String) -> some View {
        Text(words)
            .font(.subheadline)
            .foregroundStyle(Theme.ink3)
            .padding(.horizontal, 20)
    }

    /// The whole board, by crew member and with Resolved: one tap from Search.
    private var boardRow: some View {
        Button { open(.board, nil) } label: {
            HStack(spacing: 8) {
                Image(systemName: "rectangle.stack")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.ink2)
                    .frame(width: Self.faceColumn)
                Text("All tasks").font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
            .padding(.leading, 14)
            .padding(.trailing, 20)
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(SearchScope.allCases) { s in
                    let on = scope == s
                    Button {
                        withAnimation(.snappy) { scope = s }
                    } label: {
                        Text(s.rawValue)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(on ? Theme.onInk : Theme.ink)
                            .padding(.horizontal, 13)
                            .padding(.vertical, 6)
                            .background(on ? Theme.ink : Theme.raised, in: Capsule())
                            .frame(minHeight: Theme.hit)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .padding(.horizontal, 20)
        }
        .padding(.bottom, -12)
        .chromeTextCap()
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
        open(route, message)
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

    private func taskRow(_ found: AgentTask) -> some View {
        // As it is now: the search ran a while ago, and a task's status moves without anything Search reads changing.
        let t = store.task(found.id) ?? found
        let meta = BoardLook.meta(t, prs: store.prs(of: t.id))
        let proj = store.project(t.projectId)?.name ?? ""
        return Button { go(.task(t.id)) } label: {
            HStack(spacing: 8) {
                // As wide as a crew row's face, so every section's words start on one line.
                StatusIcon(task: t)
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
            let (route, focus) = SearchSheet.route(hit)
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
                        Text(SearchSheet.place(hit))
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

/// Search's sheet: the field at its top with the keyboard up, results under it.
@MainActor
struct SearchSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var typing = true
    @State private var scope = SearchScope.all
    var open: (Route) -> Void

    var body: some View {
        NavigationStack {
            SearchResults(query: query, scope: $scope) { route, message in
                store.focusMessage = message
                dismiss()
                open(route)
            }
            .screenBackground()
            .navigationTitle("Search")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, isPresented: $typing, placement: .navigationBarDrawer(displayMode: .always), prompt: SearchSheet.prompt(in: accounts?.said(store.place.id)))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
    }

    /// With two accounts on this phone, whose chats it looks through: never both.
    static func prompt(in account: String?) -> String { account.map { "Search \($0)" } ?? "Search" }

    /// Where a message opens, at the message: a bot's chat or task, a group's feed (its post) or the thread.
    static func route(_ hit: Search.Hit) -> (Route, String) {
        if let g = hit.group, let th = hit.thread {
            return hit.isPost ? (.group(g.id), th.id) : (.thread(th.id), hit.message.id)
        }
        if let t = hit.task { return (.task(t.id), hit.message.id) }
        return (.project(hit.message.projectId), hit.message.id)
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

}
