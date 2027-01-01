import Foundation
import WidgetKit

/// What the app shares with its widget and its Share extension, through the folder they can all read (SharedBox):
/// the three counts and who you can write to (Glance), and what you shared from other apps, waiting to go (ShareInbox).
extension AppStore {
    /// The widget's kind, as its target names it (WidgetExtension/SurfersWidget.swift).
    nonisolated static let widgetKind = "SurfersGlance"

    /// The counts and the chats in your order, as the widget and the Share extension read them.
    func glance() -> Glance {
        Glance(
            // The same things the yellow mark stands for: questions, forms, sign-ins, a group's thread. Not questions alone.
            needs: index.catchUp.filter { $0.kind == .asks }.count,
            working: index.workingCount,
            ready: index.readyCount,
            rows: sideRows.map { row in
                switch row {
                case .bot(let p): return Glance.Row(id: p.id, name: p.name, group: false, faces: [p.avatarId])
                case .group(let g): return Glance.Row(id: g.id, name: g.name, group: true, members: g.members.count, faces: members(g).prefix(4).map(\.avatarId))
                }
            }
        )
    }

    /// Written only when something in it changed; the widget is redrawn only when a count did. Called on every state
    /// the Mac sends, so the usual case (nothing changed) costs a comparison.
    func saveGlance(to dir: URL? = SharedBox.dir) {
        let now = glance()
        guard now != lastGlance else { return }
        let countsMoved = !now.sameCounts(as: lastGlance)
        lastGlance = now
        guard dir != nil else { return }
        let account = place.id
        Task.detached(priority: .utility) {
            guard now.save(account, to: dir), countsMoved else { return }
            WidgetCenter.shared.reloadTimelines(ofKind: AppStore.widgetKind)
        }
    }

    /// Another account is in front: the widget counts that one.
    func redrawWidget() { WidgetCenter.shared.reloadTimelines(ofKind: Self.widgetKind) }

    /// Signing out: the widget goes back to empty and nothing shared stays behind.
    func forgetShared(in dir: URL? = SharedBox.dir) {
        lastGlance = nil
        Glance.clear(place.id, in: dir)
        ShareInbox.clear(place.id, base: dir)
        WidgetCenter.shared.reloadTimelines(ofKind: AppStore.widgetKind)
    }

    /// Sends what you shared to Surfers from other apps, oldest first: each file goes up the same way as one attached
    /// with "+", then the message goes to the crew member or the group. Called when the app opens or comes back.
    /// Something that can't go yet (the Mac is asleep) stays and is tried again next time.
    func sendShared(base: URL? = SharedBox.dir, wait: Double = 15) async {
        guard !sendingShared, signedInOrFake else { return }
        let items = ShareInbox.all(base: base).filter { $0.isFor(place.id) }
        guard !items.isEmpty else { return }
        sendingShared = true
        defer { sendingShared = false }
        guard let api = await liveAPI(seconds: wait) else {
            notice = items.count == 1 ? "What you shared goes when \(macName) wakes" : "\(items.count) things you shared go when \(macName) wakes"
            return
        }
        // The crew has to be known to find who it was for.
        let end = Date().addingTimeInterval(wait)
        while !loaded, Date() < end { try? await Task.sleep(for: .milliseconds(200)) }
        guard loaded else { return }
        var sent: [String] = []
        for item in items {
            let bot = item.group ? nil : project(item.target)
            let team = item.group ? group(item.target) : nil
            guard bot != nil || team != nil else {
                // Deleted since you shared: nothing to send it to.
                ShareInbox.remove(item.id, base: base)
                fail("\(item.targetName) is gone, so what you shared wasn't sent")
                continue
            }
            var attached: [Attachment] = []
            var failed = false
            for f in item.files {
                guard let data = ShareInbox.data(of: f, in: item, base: base) else { continue }
                do {
                    attached.append(try await api.upload(project: item.target, name: f.name, mime: f.mime, data: data))
                } catch {
                    failed = true
                    break
                }
            }
            if failed {
                fail("Couldn't send what you shared to \(item.targetName). It tries again when you open Surfers.")
                continue
            }
            let ok: Bool
            if let bot {
                ok = await message(project: bot, item.text, files: attached, idempotencyKey: item.id)
            } else if let team {
                ok = await post(in: team, item.text, files: attached) != nil
            } else {
                ok = false
            }
            if ok {
                ShareInbox.remove(item.id, base: base)
                sent.append(item.targetName)
            }
        }
        if let first = sent.first {
            notice = sent.count == 1 ? "Sent what you shared to \(first)" : "Sent \(sent.count) things you shared"
        }
    }
}
