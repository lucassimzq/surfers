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

                    label("Your Mac")
                    group {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(relay.mac?.name ?? "Mac").font(.body.weight(.semibold))
                            Text(macLine).font(.subheadline).foregroundStyle(Theme.ink2)
                            if store.reach == .live {
                                let ready = store.readyAgents
                                HStack(spacing: 5) {
                                    ForEach(ready, id: \.self) { AgentMark(id: $0, size: 13) }
                                    Text(ready.isEmpty ? "No AI connected yet. Connect one on the Mac." : ready.map { Words.agent($0) }.joined(separator: ", "))
                                }
                                .font(.footnote)
                                .foregroundStyle(ready.isEmpty ? Theme.sigInk : Theme.ink2)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                    }
                    if store.reach == .down {
                        Button("Try again") { store.connect() }
                            .buttonStyle(InkButton(wide: true))
                    }

                    // Plan limits from the Mac, one row per AI. The pill itself stays plain (Lucas, 2026-11-24).
                    let usageAgents = store.live.usageAgents(ready: store.readyAgents)
                    if !usageAgents.isEmpty {
                        label("Plan usage")
                        group { UsageGroupRows(agents: usageAgents) }
                    }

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
                        Button("Sign out") { signingOut = true }
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.ink)
                            .frame(maxWidth: .infinity)
                            .padding(14)
                        Divider()
                        Button("Delete account", role: .destructive) { deleting = true }
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.del)
                            .frame(maxWidth: .infinity)
                            .padding(14)
                    }
                    .padding(.top, 14)
                    Text("AIs, workflows, task copies and devices are set up on your Mac.")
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
        .confirmationDialog("Sign out of this iPhone?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) {
                Task { @MainActor in
                    await store.signOut()
                    dismiss()
                }
            }
        } message: {
            Text("This iPhone stops reaching your Mac. To come back, sign in and allow it on your Mac.")
        }
        .confirmationDialog("Delete your Surfers account?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete account", role: .destructive) {
                Task { @MainActor in
                    do {
                        try await store.deleteAccount()
                        dismiss()
                    } catch {
                        store.notice = MacAPI.why(error)
                    }
                }
            }
        } message: {
            Text("This signs out all your devices and erases your account from our servers. Your crew and chats stay on your Mac.")
        }
    }

    /// What Surfers counts, word for word as on the Mac (CountsList in sign-in.tsx).
    static let countsList = [
        "That you signed up, and the days you use Surfers",
        "Your devices, with their app and system versions",
        "Which AIs you connect, by name only",
        "Never your chats, files, prompts or crew",
    ]

    static let methodNames = ["apple": "Apple", "google": "Google", "email": "Email"]

    /// "you@example.com · Apple, Email": the email under the name, and the ways in.
    static func accountLine(_ a: RelayAccount?) -> String {
        guard let a else { return "" }
        let methods = (a.methods ?? []).compactMap { methodNames[$0] }.joined(separator: ", ")
        return [a.name != nil ? a.email : nil, methods.isEmpty ? nil : methods].compactMap { $0 }.joined(separator: " · ")
    }

    private var macLine: String {
        switch store.reach {
        case .live: "Connected"
        case .down: store.relay.mac == nil ? "No Mac on your account yet. Sign in on your Mac under Settings, Accounts." : "Can't be reached. It may be asleep, or the app is closed there."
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
            await AppDelegate.start()
        case .on:
            UIApplication.shared.registerForRemoteNotifications()
            await store.resendPushToken()
            store.notice = "This iPhone is registered for notifications."
        case .off:
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { await UIApplication.shared.open(url) }
        }
        standing = await AppDelegate.standing()
    }

    private func label(_ t: String) -> some View {
        Text(t).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2).padding(.horizontal, 14).padding(.top, 14)
    }

    private func group<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        VStack(spacing: 0, content: c)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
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
