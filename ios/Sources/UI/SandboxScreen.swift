import SwiftUI
import WebKit

/// The project's sandbox computer, live. Watch, Tap or Trackpad decide what touches do (ScreenSurface);
/// turned sideways it fills the phone.
@MainActor
struct SandboxScreen: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    @State private var url: URL?
    @State private var failed: String?
    /// The id of the Mac's own sandbox when it is stopped, so it can be started from here.
    @State private var stopped: String?
    @State private var starting = false
    /// The Mac's sandbox when it is offline because Docker isn't running there, and the app that runs Docker (to open it).
    @State private var offline: String?
    @State private var dockerApp = "Docker"
    @State private var opening = false

    @Environment(\.verticalSizeClass) private var vSize
    @Environment(\.dismiss) private var dismiss
    @AppStorage("screenMode") private var modeRaw = ScreenMode.watch.rawValue
    @State private var screenControl = ScreenControl()
    @State private var frame: ScreenFrame?
    @State private var typing = false
    /// The sandbox's id on the Mac and its screen size, for the phone-shaped switch.
    @State private var sandboxId: String?
    @State private var viewport: String?
    @State private var askShape = false
    @State private var reshaping = false
    @State private var askAddress = false
    @State private var address = ""
    /// A task waiting for you to finish something on this screen (a sign-in), and its hand back.
    private var handoff: AgentTask? { store.index.project(projectId).handoff }
    @State private var handingBack = false
    @State private var landscapeBar = true

    private var mode: ScreenMode { ScreenMode(rawValue: modeRaw) ?? .watch }
    private var modeBinding: Binding<ScreenMode> { Binding(get: { mode }, set: { modeRaw = $0.rawValue }) }
    private var landscape: Bool { vSize == .compact }
    private var phoneShaped: Bool { (viewport ?? "").hasPrefix("390x") }
    /// The screen's shape: what the page reports, else the saved size, else the usual 1440x900.
    private var aspect: CGFloat {
        if let frame, frame.height > 0 { return CGFloat(frame.width) / CGFloat(frame.height) }
        let p = (viewport ?? "").split(separator: "x").compactMap { Double($0) }
        return p.count == 2 && p[1] > 0 ? p[0] / p[1] : 1440.0 / 900.0
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let url {
                if landscape { landscapeLayout(url) } else { portraitLayout(url) }
            } else if let failed {
                VStack(spacing: 14) {
                    Text(failed).font(.callout).foregroundStyle(.white.opacity(0.8)).multilineTextAlignment(.center)
                    if let offline {
                        Button { openDocker(offline) } label: {
                            if opening { ProgressView() } else { Text("Open \(dockerApp)") }
                        }
                        .buttonStyle(InkButton(quiet: true))
                        .disabled(opening)
                    } else if let stopped {
                        Button { start(stopped) } label: {
                            if starting { ProgressView() } else { Text("Start it") }
                        }
                        .buttonStyle(InkButton(quiet: true))
                        .disabled(starting)
                    } else {
                        Button("Try again") { Task { @MainActor in await load() } }
                            .buttonStyle(InkButton(quiet: true))
                    }
                }
                .padding(30)
            } else {
                ProgressView().tint(.white)
            }
        }
        .navigationTitle(mode == .watch ? "Watching" : "You're in control")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(landscape && url != nil ? .hidden : .automatic, for: .navigationBar)
        .statusBarHidden(landscape && url != nil)
        .persistentSystemOverlays(landscape ? .hidden : .automatic)
        .toolbar {
            if url != nil {
                ToolbarItem(placement: .topBarTrailing) { moreMenu }
            }
        }
        .sensoryFeedback(.selection, trigger: modeRaw)
        .confirmationDialog(phoneShaped ? "Switch to a desktop-sized screen?" : "Switch to a phone-sized screen?", isPresented: $askShape, titleVisibility: .visible) {
            Button(phoneShaped ? "Desktop size (1440 × 900)" : "Phone size (390 × 844)") { reshape(phoneShaped ? "1440x900" : "390x844") }
        } message: {
            Text("The sandbox's screen and browser restart at the new size, for everyone using it. Logins stay.")
        }
        .alert("Open a page", isPresented: $askAddress) {
            TextField("Address or search", text: $address)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
            Button("Open") { control { screenControl.open(address) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Types it into the sandbox browser's address bar.")
        }
        .task {
            if handoff != nil, mode == .watch { modeRaw = ScreenMode.tap.rawValue }
            await load()
        }
        .onChange(of: handoff?.id) { _, id in
            // Handed a sign-in: you're going to type, so touches go through.
            if id != nil, mode == .watch { modeRaw = ScreenMode.tap.rawValue }
        }
    }

    // MARK: Layouts

    private func screen(_ url: URL) -> some View {
        ScreenSurface(url: url, api: store.api, mode: mode, control: screenControl,
                      onFrame: { f in if frame != f { frame = f } },
                      onKeyboard: { on in typing = on })
            .id(url)
            .aspectRatio(aspect, contentMode: .fit)
    }

    /// The screen on top, the controls at the bottom where the thumb is.
    private func portraitLayout(_ url: URL) -> some View {
        VStack(spacing: 0) {
            if let handoff { handBackBar(handoff).padding(.horizontal, 12).padding(.bottom, 8) }
            screen(url)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            VStack(spacing: 10) {
                Text(mode.hint)
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.6))
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .fixedSize(horizontal: false, vertical: true)
                browserBar
                HStack(spacing: 10) {
                    Picker("Touch", selection: modeBinding) {
                        ForEach(ScreenMode.allCases) { m in Text(m.name).tag(m) }
                    }
                    .pickerStyle(.segmented)
                    keyboardButton
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .padding(.bottom, 6)
        }
    }

    /// Turned sideways: the screen fills the phone, with a small bar of controls you can tuck away.
    private func landscapeLayout(_ url: URL) -> some View {
        ZStack {
            screen(url).frame(maxWidth: .infinity, maxHeight: .infinity)
            VStack {
                HStack(spacing: 8) {
                    glassButton("chevron.left", "Back") { dismiss() }
                    Spacer()
                    if landscapeBar {
                        Menu {
                            Picker("Touch", selection: modeBinding) {
                                ForEach(ScreenMode.allCases) { m in Label(m.name, systemImage: m.icon).tag(m) }
                            }
                        } label: { glassLabel(mode.icon, "Touch: \(mode.name)") }
                        glassButton("keyboard", typing ? "Hide keyboard" : "Keyboard") { toggleKeyboard() }
                        glassButton("chevron.backward", "Browser back") { control { screenControl.back() } }
                        glassButton("arrow.clockwise", "Reload") { control { screenControl.reload() } }
                        glassButton("link", "Open a page") { address = ""; askAddress = true }
                        moreMenu.labelStyle(.iconOnly).padding(9).background(.ultraThinMaterial, in: Circle())
                    }
                    glassButton(landscapeBar ? "chevron.right.2" : "slider.horizontal.3", landscapeBar ? "Tuck controls away" : "Show controls") {
                        withAnimation(.snappy) { landscapeBar.toggle() }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.top, 8)
                Spacer()
                if let handoff { handBackBar(handoff).frame(maxWidth: 460).padding(.bottom, 10) }
            }
        }
        .ignoresSafeArea(.container, edges: .horizontal)
    }

    private var browserBar: some View {
        HStack(spacing: 8) {
            barButton("chevron.backward", "Browser back") { control { screenControl.back() } }
            barButton("chevron.forward", "Browser forward") { control { screenControl.forward() } }
            barButton("arrow.clockwise", "Reload") { control { screenControl.reload() } }
            Button { address = ""; askAddress = true } label: {
                Label("Open a page", systemImage: "magnifyingglass")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .foregroundStyle(.white.opacity(0.75))
                    .background(.white.opacity(0.12), in: Capsule())
                    // A 44 pt target around the 36 pt field, in the same room, like the buttons beside it.
                    .frame(height: 44)
                    .contentShape(Rectangle())
                    .padding(.vertical, -4)
            }
            .buttonStyle(.plain)
        }
    }

    private var keyboardButton: some View {
        Button { toggleKeyboard() } label: {
            CentredSymbol(typing ? "keyboard.chevron.compact.down" : "keyboard", size: 17) // symbols: keyboard, keyboard.chevron.compact.down
                .frame(width: 44, height: 32)
                .foregroundStyle(typing ? Color.black : .white)
                .background(typing ? Color.white : .white.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(typing ? "Hide keyboard" : "Keyboard")
    }

    private var moreMenu: some View {
        Menu {
            if sandboxId != nil {
                Button(phoneShaped ? "Desktop-sized screen" : "Phone-sized screen", systemImage: phoneShaped ? "desktopcomputer" : "iphone") { askShape = true }
                    .disabled(reshaping)
            }
            Button("Reset zoom", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { screenControl.resetZoom() }
        } label: {
            if reshaping { CentredSymbol("hourglass", size: 20, weight: .medium) } else { MoreIcon() }
        }
        .accessibilityLabel("More")
    }

    private func handBackBar(_ t: AgentTask) -> some View {
        let q = t.question
        let what = q?.computer?.site.map { "Signing in to \($0)" } ?? "\(store.project(t.projectId)?.name ?? "A crew member") handed you the screen"
        return HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(what).font(.subheadline.weight(.semibold)).foregroundStyle(.black)
                if let d = q?.detail, !d.isEmpty { Text(d).font(.caption).foregroundStyle(.black.opacity(0.7)).lineLimit(2) }
            }
            Spacer(minLength: 4)
            Button {
                handingBack = true
                Task { @MainActor in
                    await store.answer(t, "Done — hand back")
                    handingBack = false
                }
            } label: {
                if handingBack { ProgressView() } else { Text("Done — hand back") }
            }
            .buttonStyle(InkButton())
            .disabled(handingBack || store.reach == .down)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Theme.signal, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func barButton(_ icon: String, _ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            CentredSymbol(icon, size: 17, weight: .medium) // symbols: chevron.backward, chevron.forward, arrow.clockwise, chevron.left, keyboard, link, chevron.right.2, slider.horizontal.3, eye, hand.tap, rectangle.and.hand.point.up.left
                .frame(width: 36, height: 36)
                .foregroundStyle(.white)
                .background(.white.opacity(0.12), in: Circle())
                // A 44 pt target around the 36 pt circle, in the same room (P25).
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .padding(-4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func glassLabel(_ icon: String, _ label: String) -> some View {
        CentredSymbol(icon, size: 17, weight: .medium) // symbols: chevron.backward, chevron.forward, arrow.clockwise, chevron.left, keyboard, link, chevron.right.2, slider.horizontal.3, eye, hand.tap, rectangle.and.hand.point.up.left
            .foregroundStyle(.white)
            .frame(width: 38, height: 38)
            .background(.ultraThinMaterial, in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .padding(-3)
            .accessibilityLabel(label)
    }

    private func glassButton(_ icon: String, _ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { glassLabel(icon, label) }.buttonStyle(.plain)
    }

    // MARK: Actions

    /// Keys and browser buttons are taking control: from Watch they switch to Tap first.
    private func control(_ act: () -> Void) {
        if mode == .watch { modeRaw = ScreenMode.tap.rawValue }
        act()
    }

    private func toggleKeyboard() {
        if typing { return screenControl.keyboard(false) }
        if mode == .watch { modeRaw = ScreenMode.tap.rawValue }
        screenControl.keyboard(true)
    }

    private func reshape(_ vp: String) {
        guard let id = sandboxId else { return }
        reshaping = true
        Task { @MainActor in
            if await store.run({ try await $0.send("PATCH", "/api/computers/\(id)", body: ["viewport": vp], patient: true) }) {
                viewport = vp
                frame = nil
            }
            reshaping = false
        }
    }


    private func load() async {
        failed = nil
        stopped = nil
        offline = nil
        guard let api = store.api else { return }
        // "local:<id>" is a sandbox on the Mac.
        let parts = (store.project(projectId)?.computer ?? "").split(separator: ":").map(String.init)
        let path: String
        if parts.count == 2, parts[0] == "local" {
            path = "/api/computers/\(parts[1])/screen"
            sandboxId = parts[1]
        } else {
            failed = "No sandbox is picked for this one. Pick one in its settings."
            return
        }
        // A stopped sandbox on the Mac has no screen yet. Offer to start it.
        if parts[0] == "local", let all = try? await api.get("/api/computers", as: ComputersView.self),
           let s = all.local.first(where: { $0.id == parts[1] }) {
            viewport = s.viewport
            if s.state == "stopped" {
                stopped = parts[1]
                failed = "This sandbox is stopped."
                return
            }
            // Offline: Docker (often OrbStack) is closed on the Mac, or the sandbox was deleted outside the app.
            if s.state == "offline" {
                let docker = all.docker
                dockerApp = docker?.app ?? "Docker"
                switch docker?.state {
                case "stopped":
                    failed = "\(s.name) is offline. \(dockerApp) isn't running on your \(Desktop.word)."
                    if docker?.canOpen == true { offline = parts[1] }
                case "missing": failed = "\(s.name) is offline. Docker isn't installed on your \(Desktop.word)."
                default: failed = "\(s.name) is offline. It was deleted outside the app."
                }
                return
            }
        }
        do {
            let screen: ScreenView = try await api.call("POST", path, body: [:])
            // The page and its stream come through the relay (ScreenRelay). Macs from before 27 Nov 2026 answer 404,
            // "Sandbox screens don't reach your phone yet", which shows below.
            url = ScreenRelay.pageURL(screen.url)
            if url == nil { failed = "The \(Desktop.word) sent an address this phone can't open. Update the app on your \(Desktop.word)." }
        } catch {
            failed = MacAPI.why(error)
        }
    }
}

extension SandboxScreen {
    private func start(_ id: String) {
        starting = true
        Task { @MainActor in
            if await store.run({ try await $0.send("POST", "/api/computers/\(id)/start", patient: true) }) { await load() }
            starting = false
        }
    }
}

extension SandboxScreen {
    /// Opens OrbStack or Docker Desktop on the Mac, which starts this sandbox once Docker is up, then waits for it (up to 2 minutes).
    private func openDocker(_ id: String) {
        opening = true
        Task { @MainActor in
            defer { opening = false }
            guard await store.run({ try await $0.send("POST", "/api/computers/docker/open", body: ["start": id], patient: true) }) else { return }
            guard let api = store.api else { return }
            for _ in 0..<60 {
                try? await Task.sleep(for: .seconds(2))
                if let all = try? await api.get("/api/computers", as: ComputersView.self),
                   all.local.first(where: { $0.id == id })?.state == "running" { break }
            }
            await load()
        }
    }
}
