import ActivityKit
import UIKit
import UserNotifications

/// Starts the work on the Lock Screen and in the Dynamic Island, and ends it (ExtensionShared/WorkActivity.swift).
///
/// It starts when you leave the app while the chat in front, or the one you wrote in last, is being worked on. The phone
/// then tells the Mac which chat that is and hands it iOS's token for it; from there the Mac moves it along, with the
/// app closed. Only with a Mac and a relay that can (LiveReply asks): with older ones nothing would ever move, so
/// nothing starts. Opening the app takes away what is over.
@MainActor
final class LockScreenWork {
    static let shared = LockScreenWork()

    /// The Mac can keep it up to date, and so can its relay. Said with every chat that is opened (POST /api/live/watch).
    var can = false
    /// You turned notification previews off for Surfers: the Lock Screen doesn't say what it is about.
    var quiet = false

    /// iOS gives the token within a second or two. Without one by now it would stand still, so it goes.
    private static let tokenIn: TimeInterval = 20
    /// How long without a word from the Mac before it says so. The Mac sends one every 10 minutes at least.
    private static let quietAfter: TimeInterval = 25 * 60
    private typealias Shown = Activity<WorkActivity>
    private var following: [String: Task<Void, Never>] = [:]
    /// Those the Mac has the token of.
    private var told: Set<String> = []
    /// Something is on the Lock Screen, so each new state is checked against it.
    private var showing = false
    /// iOS lets the app run a moment longer, until the Mac has the token.
    private var time: MoreTime?

    /// The app is about to go: show what you are waiting for.
    func leave(_ store: AppStore) {
        guard can, store.reach == .live, let work = store.workToShow, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let content = ActivityContent(state: work.now, staleDate: Date().addingTimeInterval(Self.quietAfter))
        let all = Shown.activities
        if let same = all.first(where: { $0.attributes.key == work.key && Self.of(store.place.id, $0) && $0.activityState == .active }) {
            Task { await same.update(content) }
            return
        }
        for other in all { end(other) }
        let what = WorkActivity(key: work.key, title: quiet ? "Surfers" : work.title, crew: quiet ? "" : work.crew, face: work.face,
                                since: Date(timeIntervalSince1970: work.since / 1000), desktop: Desktop.word, account: store.place.id.isEmpty ? nil : store.place.id)
        guard let new = try? Shown.request(attributes: what, content: content, pushType: .token) else { return }
        showing = true
        time = MoreTime()
        follow(new, store)
        Task {
            try? await Task.sleep(for: .seconds(Self.tokenIn))
            if !told.contains(new.id) { end(new) }
        }
    }

    /// The app is in front again, or has just been opened.
    func back(_ store: AppStore) {
        time?.end()
        time = nil
        let all = Shown.activities
        // Over, and seen: you are in the app now.
        for a in all where a.activityState == .ended || a.content.state.over { end(a) }
        // Another account's stays as it is: its own computer moves it along.
        let going = Shown.activities.filter { Self.of(store.place.id, $0) && ($0.activityState == .active || $0.activityState == .stale) }
        // From a run of the app before this one: iOS may have given it a new token since.
        for a in going where following[a.id] == nil { follow(a, store) }
        if showing, going.isEmpty { stopped(store) }
        showing = !going.isEmpty
        settle(store)
    }

    /// Every new state from the Mac, while you are in the app: what has ended has been seen.
    func settle(_ store: AppStore) {
        // Another account can be asked for its state out of sight. What shows is the one in front's.
        guard showing, store.place.id == AccountPlace.front.id, store.loaded, store.reach == .live, UIApplication.shared.applicationState == .active else { return }
        var left = false
        for a in Shown.activities where Self.of(store.place.id, a) {
            if store.lockWork(a.attributes.key, since: a.attributes.since.timeIntervalSince1970 * 1000 - 1) == nil { end(a) } else { left = true }
        }
        if !left {
            showing = false
            stopped(store)
        }
    }

    /// Signed out, or another computer: nothing of that one stays.
    func clear(_ account: String) {
        if account == AccountPlace.front.id {
            can = false
            showing = false
        }
        for a in Shown.activities where Self.of(account, a) { end(a) }
    }

    /// Another account came in front: whether its computer and relay can is asked again, and its own work is followed.
    func changed(to store: AppStore) {
        can = false
        showing = false
        back(store)
    }

    private static func of(_ account: String, _ a: Shown) -> Bool { (a.attributes.account ?? "") == account }

    private func end(_ a: Shown) {
        following.removeValue(forKey: a.id)?.cancel()
        Task { await a.end(nil, dismissalPolicy: .immediate) }
    }

    /// The Mac has nothing to move along any more.
    private func stopped(_ store: AppStore) {
        Task { try? await store.api?.showWork(nil) }
    }

    /// Hands the Mac each token iOS gives for it. The first comes a moment after it starts.
    private func follow(_ a: Shown, _ store: AppStore) {
        following[a.id] = Task { [weak self, weak store] in
            for await token in a.pushTokenUpdates {
                guard let self, let store, !Task.isCancelled else { return }
                await self.tell(a, Push.hex(token), store)
                self.time?.end()
                self.time = nil
            }
        }
    }

    private func tell(_ a: Shown, _ token: String, _ store: AppStore) async {
        let what = MacAPI.WorkShown(id: a.id, key: a.attributes.key, token: token, since: a.attributes.since.timeIntervalSince1970 * 1000)
        // The connection may be on its way down with the app: a few tries, while iOS lets it run.
        for wait in [0.5, 1.5, 3, 6] {
            do {
                guard let now = try await store.api?.showWork(what) else { return }
                told.insert(a.id)
                // Further along than the phone knew when it started.
                if now != a.content.state, !now.over { await a.update(ActivityContent(state: now, staleDate: Date().addingTimeInterval(Self.quietAfter))) }
                return
            } catch let error as APIError where (400..<500).contains(error.status) || error.status == 501 {
                // Nothing to follow there, or a Mac that can't: it would stand still.
                can = error.status == 400
                return end(a)
            } catch {
                try? await Task.sleep(for: .seconds(wait))
                if Task.isCancelled { return }
            }
        }
        end(a)
    }
}
