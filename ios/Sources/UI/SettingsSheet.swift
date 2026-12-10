import AuthenticationServices
import SwiftUI
import UIKit

/// The pill at the top left of Home: your Surfers account, your Mac's state, plan usage per AI, Notifications, then
/// Sign out and Delete account. One grouped page, so a
/// new setting is a new row, not another button. Everything else (AIs, workflows, task copies, devices) is set up on the Mac.
@MainActor
struct SettingsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var standing: AppDelegate.Standing?
    @State private var signingOut = false
    @State private var deleting = false
    @State private var counts = false
    /// Ways to sign in: the provider being linked, the one waiting for "Remove?", and what went wrong.
    @State private var linking: String?
    @State private var removing: String?
    @State private var linkProblem: (provider: String, message: String)?
    /// The autofix switch as just flipped, until the Mac's state says the same.
    @State private var autofixWant: Bool?
    /// "out" or "delete" while that is on its way, for the spinner on its row.
    @State private var leavingBy: String?

    var body: some View {
        let relay = store.relay
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    label("Your Surfers account")
                    group {
                        HStack(spacing: 12) {
                            let name = relay.account?.name ?? relay.account?.email ?? "Your account"
                            Text(String(name.prefix(1)).uppercased())
                                .font(.headline)
                                .foregroundStyle(Color(red: 0.08, green: 0.08, blue: 0.1))
                                .frame(width: 40, height: 40)
                                .background(Color(red: 0.247, green: 0.812, blue: 0.659), in: Circle())
                            VStack(alignment: .leading, spacing: 1) {
                                Text(name).font(.body.weight(.semibold))
                                    .lineLimit(1).truncationMode(.middle)
                                let sub = Self.accountLine(relay.account)
                                if !sub.isEmpty {
                                    Text(sub).font(.subheadline).foregroundStyle(Theme.ink2)
                                        .lineLimit(1).truncationMode(.middle)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(14)
                        Divider().padding(.leading, 14)
                        Button { withAnimation(.snappy) { counts.toggle() } } label: {
                            HStack {
                                Text("What Surfers counts").foregroundStyle(Theme.ink)
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.footnote)
                                    .foregroundStyle(Theme.ink3)
                                    .rotationEffect(.degrees(counts ? 90 : 0))
                            }
                            .padding(14)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityValue(counts ? "Shown" : "Hidden")
                        if counts {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(Self.countsList, id: \.self) { line in
                                    Label(line, systemImage: line.hasPrefix("Never") ? "xmark" : "checkmark")
                                        .labelStyle(CountLine())
                                }
                            }
                            .font(.subheadline)
                            .foregroundStyle(Theme.ink2)
                            .padding(.horizontal, 14)
                            .padding(.bottom, 14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ForEach(relay.asking) { d in
                            Divider().padding(.leading, 14)
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(d.name) wants to join").font(.body.weight(.semibold))
                                    Text(ApproveSheet.joinLine(d)).font(.footnote).foregroundStyle(Theme.ink2)
                                }
                                Spacer(minLength: 8)
                                Button("Review") { store.reviewDevice = d.id }
                                    .buttonStyle(InkButton())
                            }
                            .padding(14)
                        }
                    }

                    label("Your \(Desktop.word)")
                    group {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(relay.mac?.name ?? Desktop.title).font(.body.weight(.semibold))
                            Text(macLine).font(.subheadline).foregroundStyle(Theme.ink2)
                            if store.reach == .live {
                                let ready = store.readyAgents
                                HStack(spacing: 5) {
                                    ForEach(ready, id: \.self) { AgentMark(id: $0, size: 13) }
                                    Text(ready.isEmpty ? "No AI connected yet. Connect one on the \(Desktop.word)." : ready.map { Words.agent($0) }.joined(separator: ", "))
                                }
                                .font(.footnote)
                                .foregroundStyle(ready.isEmpty ? Theme.sigInk : Theme.ink2)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                    }
                    if store.reach == .down {
                        // The same button as Home's: a spinner while it really checks, then what it found.
                        MacRetry(wide: true)
                    }

                    waysToSignIn

                    // Plan limits from the Mac, one row per AI. The pill itself stays plain (Lucas, 2026-11-24).
                    let usageAgents = store.live.usageAgents(ready: store.readyAgents)
                    if !usageAgents.isEmpty {
                        label("Plan usage")
                        group { UsageGroupRows(agents: usageAgents) }
                    }

                    // A setting on the Mac, mirrored here (Settings, Pull requests there). Missing means on.
                    label("Pull requests")
                    group {
                        Toggle(isOn: Binding(get: { autofixWant ?? (store.live.prAutofix != false) }, set: { on in Task { await setAutofix(on) } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Fix failing CI automatically").foregroundStyle(Theme.ink)
                                Text(Self.autofixHint).font(.footnote).foregroundStyle(Theme.ink2)
                            }
                        }
                        .tint(Theme.add)
                        .padding(14)
                        .disabled(store.reach != .live)
                        .onChange(of: store.live.prAutofix) { autofixWant = nil }
                    }
                    if store.reach != .live {
                        // Why the switch is grey.
                        Label("Change this when \(store.macName) is awake.", systemImage: "moon.zzz")
                            .font(.footnote)
                            .foregroundStyle(Theme.ink2)
                            .padding(.horizontal, 14)
                    }
                    Text("To turn it off for one pull request, open its ⋯ menu.")
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 14)

                    label("This iPhone")
                    group {
                        Button { Task { await notifications() } } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Notifications").foregroundStyle(Theme.ink)
                                    Text(hint).font(.footnote).foregroundStyle(Theme.ink2)
                                }
                                Spacer(minLength: 8)
                                Text(status).font(.subheadline.weight(.semibold)).foregroundStyle(statusTone)
                                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.ink3)
                            }
                            .padding(14)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }

                    group {
                        // Signing out and deleting take a call or two: the row says so, and neither takes another tap.
                        Button { signingOut = true } label: {
                            leaveLabel("Sign out", going: leavingBy == "out", "Signing out…")
                        }
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                        .frame(maxWidth: .infinity)
                        .padding(14)
                        Divider()
                        Button(role: .destructive) { deleting = true } label: {
                            leaveLabel("Delete account", going: leavingBy == "delete", "Deleting account…")
                        }
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.del)
                        .frame(maxWidth: .infinity)
                        .padding(14)
                    }
                    .disabled(store.leaving)
                    .padding(.top, 14)
                    Text("AIs, workflows, task copies and devices are set up on your \(Desktop.word).")
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 14)
                        .padding(.top, 6)
                }
                .padding(20)
            }
            .screenBackground()
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            // Over the sheet: the one on Home is underneath it.
            .notices()
        }
        .tint(Theme.ink)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .task { standing = await AppDelegate.standing() }
        // Back from iOS Settings: the answer may have changed.
        .onChange(of: phase) { _, now in
            if now == .active { Task { standing = await AppDelegate.standing() } }
        }
        .confirmationDialog(
            "Remove \(Self.methodNames[removing ?? ""] ?? "it")?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) {
                if let p = removing { Task { await unlink(p) } }
            }
        } message: {
            Text("You won't be able to sign in with \(Self.methodNames[removing ?? ""] ?? "it") anymore. Devices already signed in stay signed in.")
        }
        .task { await store.relay.loadOffers() }
        .confirmationDialog("Sign out of this iPhone?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) {
                Task { @MainActor in
                    leavingBy = "out"
                    await store.signOut()
                    leavingBy = nil
                    dismiss()
                }
            }
        } message: {
            Text("This iPhone stops reaching your \(Desktop.word). To come back, sign in and allow it on your \(Desktop.word).")
        }
        .confirmationDialog("Delete your Surfers account?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete account", role: .destructive) {
                Task { @MainActor in
                    leavingBy = "delete"
                    defer { leavingBy = nil }
                    do {
                        try await store.deleteAccount()
                        dismiss()
                    } catch {
                        store.fail(MacAPI.why(error))
                    }
                }
            }
        } message: {
            Text("This signs out all your devices and erases your account from our servers. Your crew and chats stay on your \(Desktop.word).")
        }
    }

    /// What Surfers counts, word for word as on the Mac (CountsList in sign-in.tsx).
    static let countsList = [
        "That you signed up, and the days you use Surfers",
        "Your devices, with their app and system versions",
        "Which AIs you connect, by name only",
        "Never your chats, files, prompts or crew",
    ]

    /// The Mac's words under its switch (settings.tsx).
    static let autofixHint = "When a check fails on a crew member's pull request, they read the log, fix it and push. Up to \(PRView.autofixTries) tries per pull request."

    /// Turns autofix on or off for every pull request, on the Mac (PATCH /api/settings/pr-autofix).
    private func setAutofix(_ on: Bool) async {
        autofixWant = on
        let ok = await store.run { try await $0.send("PATCH", "/api/settings/pr-autofix", body: ["on": on]) }
        if ok { store.notice = on ? "Autofix is on" : "Autofix is off" } else { autofixWant = nil }
    }

    static let methodNames = ["apple": "Apple", "google": "Google", "email": "Email"]

    /// The email under the name. The ways in have their own rows (Ways to sign in).
    static func accountLine(_ a: RelayAccount?) -> String {
        guard let a, a.name != nil else { return "" }
        return a.email ?? ""
    }

    /// One row of Ways to sign in, the same rows as the Mac's Settings (WaysToSignIn in devices-settings.tsx).
    struct WayIn: Equatable {
        enum Action: Equatable { case none, link, remove }
        let provider: String
        let detail: String
        let action: Action
    }

    /// Email, then Google and Apple when the relay offers them (or they're linked already). Remove shows once there are
    /// two ways in, and never on one whose email another shares: the relay joins those by email anyway. Email codes
    /// work for any address a way in verified, so Email shows even before it was used.
    static func waysIn(_ a: RelayAccount?, offers: [String]) -> [WayIn] {
        guard let a else { return [] }
        let logins = a.logins ?? (a.methods ?? []).map { RelayLogin(provider: $0, email: nil) }
        func removable(_ l: RelayLogin) -> Bool {
            logins.count > 1 && !logins.contains { $0 != l && $0.email != nil && $0.email == l.email }
        }
        var rows: [WayIn] = []
        if let l = logins.first(where: { $0.provider == "email" }) {
            rows.append(WayIn(provider: "email", detail: l.email ?? a.email ?? "Linked", action: removable(l) ? .remove : .none))
        } else if let address = logins.compactMap(\.email).first ?? a.email {
            rows.append(WayIn(provider: "email", detail: "Codes to \(address) work too", action: .none))
        }
        for p in ["google", "apple"] {
            if let l = logins.first(where: { $0.provider == p }) {
                rows.append(WayIn(provider: p, detail: l.email ?? "Linked", action: removable(l) ? .remove : .none))
            } else if offers.contains(p) {
                rows.append(WayIn(provider: p, detail: "Not linked", action: .link))
            }
        }
        return rows
    }

    @ViewBuilder private var waysToSignIn: some View {
        let rows = Self.waysIn(store.relay.account, offers: store.relay.offers)
        if !rows.isEmpty {
            label("Ways to sign in")
            group {
                ForEach(Array(rows.enumerated()), id: \.element.provider) { i, row in
                    if i > 0 { Divider().padding(.leading, 56) }
                    wayRow(row)
                }
            }
            Text("Use any of these on a new computer or iPhone. Linked ways in are one account.")
                .font(.footnote)
                .foregroundStyle(Theme.ink3)
                .padding(.horizontal, 14)
                .padding(.top, 2)
        }
    }

    private func wayRow(_ row: WayIn) -> some View {
        let problem = linkProblem?.provider == row.provider ? linkProblem?.message : nil
        return HStack(spacing: 12) {
            Group {
                switch row.provider {
                case "google": Image("google-g").resizable().frame(width: 18, height: 18)
                case "apple": Image(systemName: "apple.logo").font(.system(size: 17))
                default: Image(systemName: "envelope").font(.system(size: 15))
                }
            }
            .foregroundStyle(Theme.ink)
            .frame(width: 30, height: 30)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(Self.methodNames[row.provider] ?? row.provider).font(.body.weight(.semibold))
                Text(problem ?? row.detail)
                    .font(.subheadline)
                    .foregroundStyle(problem == nil ? Theme.ink2 : Theme.del)
                    .lineLimit(problem == nil ? 1 : nil)
                    .truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: problem != nil)
            }
            Spacer(minLength: 8)
            if linking == row.provider {
                ProgressView()
            } else if row.action == .link {
                Button(problem == nil ? "Link" : "Try another") { Task { await link(row.provider) } }
                    .buttonStyle(InkButton())
                    .disabled(linking != nil)
            } else if row.action == .remove {
                Button("Remove") { removing = row.provider }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
            }
        }
        .padding(14)
    }

    private func link(_ provider: String) async {
        linking = provider
        linkProblem = nil
        defer { linking = nil }
        do {
            if provider == "apple", !RelayLink.local {
                let nonce = SignInView.randomNonce()
                guard let token = try await AppleSheet.token(nonce: SignInView.sha256(nonce)) else { return }
                try await store.relay.linkApple(identityToken: token, nonce: nonce)
            } else {
                try await store.relay.link(provider: provider)
            }
        } catch {
            // Closing the sheet yourself isn't worth a red line.
            if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { return }
            linkProblem = (provider, error.localizedDescription)
        }
    }

    private func unlink(_ provider: String) async {
        do {
            try await store.relay.unlink(provider: provider)
            linkProblem = nil
        } catch {
            linkProblem = (provider, error.localizedDescription)
        }
    }

    private var macLine: String {
        switch store.reach {
        case .live: "Connected"
        case .down: store.relay.mac == nil ? "No \(Desktop.word) on your account yet. Sign in on your \(Desktop.word) under Settings, Accounts." : "Can't be reached. It may be asleep, or the app is closed there."
        default: "Connecting"
        }
    }

    private var status: String {
        switch standing {
        case .on: "On"
        case .off: "Off in iOS"
        case .notAsked: "Not asked yet"
        case nil: ""
        }
    }

    private var statusTone: Color { standing == .on ? Theme.add : standing == .off ? Theme.del : Theme.wait }

    private var hint: String {
        switch standing {
        case .on: "Tasks that need you, are ready or are resolved. Tap to register this iPhone again."
        case .off: "Turned off for this app. Tap to open iOS Settings."
        default: "Tap to turn on."
        }
    }

    /// Asks when it never has, registers again when it's on, and opens iOS Settings when it was turned off.
    private func notifications() async {
        switch await AppDelegate.standing() {
        case .notAsked:
            await AppDelegate.start(ask: true)
        case .on:
            UIApplication.shared.registerForRemoteNotifications()
            let went = await store.resendPushToken()
            if went.ok { store.notice = went.words } else { store.fail(went.words) }
        case .off:
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { await UIApplication.shared.open(url) }
        }
        standing = await AppDelegate.standing()
    }

    /// Sign out or Delete account: its words, or a spinner and what it is doing while it is on its way.
    private func leaveLabel(_ title: String, going: Bool, _ doing: String) -> some View {
        HStack(spacing: 8) {
            if going { ProgressView() }
            Text(going ? doing : title)
        }
    }

    private func label(_ t: String) -> some View {
        Text(t).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2).padding(.horizontal, 14).padding(.top, 14)
    }

    private func group<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        VStack(spacing: 0, content: c)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }
}

/// A line of "What Surfers counts": a small check (or cross for "Never") and the words.
private struct CountLine: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            configuration.icon.font(.caption.weight(.bold)).frame(width: 14)
            configuration.title
        }
    }
}
