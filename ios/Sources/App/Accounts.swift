import Observation
import SwiftUI
import UIKit

/// The accounts on this phone: work and personal, one in front at a time, switched in the menu of your face (owner's
/// pick, 2027-01-01).
///
/// They are never mixed. Each has a store of its own (AppStore) with its own place on the phone (AccountPlace), its own
/// connection and its own computer; no screen shows two. The ones out of sight rest: what was on its way to their
/// computer goes, and then they ask for nothing. Their notifications still come.
@MainActor
@Observable
final class Accounts {
    /// One of them, as the phone keeps it.
    struct One: Codable, Equatable, Identifiable {
        /// Its AccountPlace.
        let id: String
        /// What you called it. Nil: the word its email gives (`word`).
        var called: String?
    }

    private(set) var list: [One]
    private(set) var front: AppStore
    /// You switched from the sidebar: the home that comes opens on it, so you see whose crew it is.
    private(set) var sideOpen = false
    /// How many things need you in those out of sight, as their computers last said with a notification.
    private(set) var waits: [String: Int] = [:]
    /// Another account is being added: its store is in front, and not in the list until it is signed in.
    private(set) var adding: String?

    @ObservationIgnored private var stores: [String: AppStore] = [:]
    /// Where "Add account" was pressed, for the way back.
    @ObservationIgnored private var cameFrom = ""
    @ObservationIgnored private var startingOver = false
    /// Those woken for a moment while out of sight, and by how many things at once (borrow).
    @ObservationIgnored private var borrowed: [String: Int] = [:]
    @ObservationIgnored private let defaults: UserDefaults

    static let listKey = "surfers.accounts"
    static let frontKey = "surfers.accountInFront"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let kept = defaults.data(forKey: Self.listKey).flatMap { try? JSONDecoder().decode([One].self, from: $0) } ?? []
        var all = kept.isEmpty ? [One(id: "")] : kept
        let want = defaults.string(forKey: Self.frontKey) ?? all[0].id
        let first = all.first { $0.id == want } ?? all[0]
        let place = first.id.isEmpty ? AccountPlace.first : AccountPlace(first.id)
        AccountPlace.front = place
        var made = [first.id: AppStore(place: place)]
        for one in all where one.id != first.id { made[one.id] = AppStore(place: one.id.isEmpty ? .first : AccountPlace(one.id), asleep: true) }
        // Signed out while it was out of sight, and the app closed before it noticed.
        let gone = all.filter { $0.id != first.id && made[$0.id]?.signedIn != true }.map(\.id)
        for id in gone { made.removeValue(forKey: id)?.place.erase() }
        all.removeAll { gone.contains($0.id) }
        list = all
        front = made[first.id]!
        stores = made
        for store in made.values { join(store) }
        // The Keychain outlives the app: an app put back on starts from its own list.
        PushSecrets.places = all.map(\.id)
        if all.count > 1, !front.signedIn, let next = all.first(where: { $0.id != first.id }) { left(front, for: next.id) }
        keep()
        look()
    }

    // MARK: What they are called

    /// "Work" or "Personal", or what you called it.
    func name(_ id: String) -> String {
        guard let at = list.firstIndex(where: { $0.id == id }) else { return "" }
        if let called = list[at].called { return called }
        let word = Self.word(email(id))
        // Two of a kind: the later one is numbered, until you call it something.
        let same = list[..<at].filter { ($0.called ?? Self.word(email($0.id))) == word }.count
        return same == 0 ? word : "\(word) \(same + 1)"
    }

    func email(_ id: String) -> String? { stores[id]?.relay.account?.email }

    /// The line under its name in the menu: what waits there when something does, else its email.
    func line(_ id: String) -> String? {
        let n = waits[id] ?? 0
        return n > 0 ? (n == 1 ? "1 needs you" : "\(n) need you") : email(id).map { Self.short($0) }
    }

    /// An address on one line of the menu, which would break a longer one in the middle of a word. What comes after the @
    /// tells two accounts apart, so the name before it gives way first.
    nonisolated static func short(_ email: String, fits: Int = 22) -> String {
        guard email.count > fits, let at = email.lastIndex(of: "@") else { return email }
        let domain = email[email.index(after: at)...]
        let room = fits - domain.count - 2
        if room >= 3 { return email.prefix(room) + "…@" + domain }
        return domain.count <= fits ? String(domain) : domain.prefix(fits - 1) + "…"
    }

    /// Its name where it is worth saying: only once there are two. Asked by id, not for the one in front: a screen on its
    /// way out still says whose it is.
    func said(_ id: String) -> String? { list.count > 1 && list.contains { $0.id == id } ? name(id) : nil }

    func call(_ id: String, _ name: String) {
        guard let at = list.firstIndex(where: { $0.id == id }) else { return }
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        list[at].called = clean.isEmpty ? nil : String(clean.prefix(24))
        keep()
    }

    /// An address anyone can get is a personal one; an address at a company's own name is work.
    nonisolated static func word(_ email: String?) -> String {
        guard let domain = email?.lowercased().split(separator: "@").last.map(String.init), email?.contains("@") == true else { return "Personal" }
        let first = String(domain.split(separator: ".").first ?? "")
        return anyones.contains(domain) || anyonesIn.contains(first) ? "Personal" : "Work"
    }

    /// Mail anyone can sign up for, whole names and those with a country at the end (yahoo.co.uk).
    private nonisolated static let anyones: Set<String> = [
        "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "privaterelay.appleid.com", "msn.com", "ymail.com", "rocketmail.com",
        "aol.com", "proton.me", "protonmail.com", "pm.me", "fastmail.com", "hey.com", "mail.com", "tuta.com", "qq.com", "163.com", "126.com",
        "foxmail.com", "sina.com", "naver.com", "hanmail.net", "web.de", "free.fr", "orange.fr", "t-online.de", "comcast.net",
    ]
    private nonisolated static let anyonesIn: Set<String> = ["outlook", "hotmail", "live", "yahoo", "gmx", "yandex"]

    // MARK: Going to another one

    /// `fromSide`: picked in the sidebar, which stays open on the other one's crew.
    func go(to id: String, fromSide: Bool = false) {
        guard id != front.place.id, let next = stores[id] else { return }
        let dropped = adding == front.place.id ? front : nil
        adding = nil
        show(next, side: fromSide)
        // Came back without signing in: nothing of it stays.
        if let dropped { drop(dropped) }
        keep()
    }

    private func show(_ next: AppStore, side: Bool) {
        let was = front
        Keyboard.close()
        Talk.shared.cancel()
        if was.loaded { PushSecrets.note(badge: was.glance().needs, was.place.id) }
        sideOpen = side
        AccountPlace.front = next.place
        front = next
        was.rest()
        next.wake()
        LockScreenWork.shared.changed(to: next)
        look()
    }

    /// The menu's "Add account": the sign-in, with a way back.
    func add() {
        guard adding == nil else { return }
        let id = list.contains { $0.id.isEmpty } ? AccountPlace.newId() : ""
        let store = AppStore(place: id.isEmpty ? .first : AccountPlace(id), asleep: true)
        stores[id] = store
        join(store)
        cameFrom = front.place.id
        adding = id
        show(store, side: false)
    }

    /// The account the first screens (sign in, waiting, no computer yet) lead back to: only when there is another one.
    var back: One? {
        if adding != nil { return list.first { $0.id == cameFrom } ?? list.first }
        return list.first { $0.id != front.place.id }
    }

    // MARK: Signing in and out

    /// "Try again" and "Use a different account" on the screens before its crew: back to signing in, not over to your
    /// other account.
    func startOver() async {
        guard list.count > 1 else { return await front.signOut() }
        startingOver = true
        defer { startingOver = false }
        await front.signOut()
    }

    private func join(_ store: AppStore) {
        store.accountChanged = { [weak self] in self?.changed($0) }
        store.elsewhere = { [weak self, weak store] notice in
            guard let self, let store, self.front !== store else { return }
            self.front.say(Notice(text: [self.said(store.place.id), notice.text].compactMap { $0 }.joined(separator: ": "), kind: .error, copy: notice.copy))
        }
        store.otherPhones = { [weak self, weak store] in
            guard let self, let store else { return [] }
            return self.list.filter { $0.id != store.place.id }.compactMap { self.stores[$0.id]?.relay.deviceId }.sorted()
        }
    }

    /// Said on every change of a store's connection, so the usual answer is quick.
    private func changed(_ store: AppStore) {
        let id = store.place.id
        if store.signedIn {
            guard adding == id else { return keep() }
            let same = stores.values.first { $0 !== store && $0.signedIn && $0.relay.account?.id == store.relay.account?.id }
            if let same {
                // The same account twice would be the same crew twice.
                adding = nil
                show(same, side: false)
                Task {
                    await store.relay.signOut()
                    self.drop(store)
                }
                same.notice = "You're already signed in to that account"
                return
            }
            adding = nil
            list.append(One(id: id))
            keep()
            look()
            Task { await register() }
        } else if startingOver, front === store, let other = list.first(where: { $0.id != id }) {
            list.removeAll { $0.id == id }
            (adding, cameFrom) = (id, other.id)
            keep()
        } else if list.count > 1, list.contains(where: { $0.id == id }) {
            let name = name(id)
            let here = front === store
            if here, let next = list.first(where: { $0.id != id }) { left(store, for: next.id) } else { left(store, for: nil) }
            // You signed out yourself: nothing to say. Taken off from another device: say so.
            if !store.leaving { front.notice = "\(name) is signed out on this iPhone" }
        } else if let at = list.firstIndex(where: { $0.id == id }), list[at].called != nil {
            // The only one left signed out: what you called it goes too, as whoever signs in next may be someone else.
            list[at].called = nil
            keep()
        }
    }

    /// Signed out: it leaves the list, and another one comes in front if it was there.
    private func left(_ store: AppStore, for next: String?) {
        list.removeAll { $0.id == store.place.id }
        if let next, let to = stores[next] { show(to, side: false) }
        drop(store)
        keep()
    }

    private func drop(_ store: AppStore) {
        let id = store.place.id
        stores.removeValue(forKey: id)
        store.accountChanged = { _ in }
        PushSecrets.note(badge: 0, id)
        store.place.erase()
    }

    /// Writes down what changed, for the next launch, the notification extension, the widget and the Share sheet.
    private func keep() {
        let plain = list.count == 1 && list[0] == One(id: "")
        let new = plain ? nil : try? JSONEncoder().encode(list)
        if new != defaults.data(forKey: Self.listKey) { defaults.set(new, forKey: Self.listKey) }
        let now = adding == nil ? front.place.id : cameFrom
        if now != defaults.string(forKey: Self.frontKey) ?? "" { defaults.set(now.isEmpty ? nil : now, forKey: Self.frontKey) }
        // The one in front first. Nothing to say for a phone with its one account.
        let all = list == [One(id: "")] ? [] : [now] + list.map(\.id).filter { $0 != now }
        let said = all.map { GlanceAccounts.One(id: $0, name: name($0)) }
        guard said != told else { return }
        told = said
        PushSecrets.places = list.map(\.id)
        GlanceAccounts.save(said)
        front.redrawWidget()
    }

    @ObservationIgnored private var told: [GlanceAccounts.One] = []

    // MARK: Notifications

    /// iOS gave this phone its token. All its accounts use the same one.
    func pushTokenChanged(_ hex: String) {
        for store in stores.values { store.take(pushToken: hex) }
        Task { await register() }
    }

    /// Every account tells the relay where this phone is. One after the other, the one in front last: a relay from before
    /// two accounts sends only to the one that said it last.
    private func register() async {
        let others = list.map(\.id).filter { $0 != front.place.id }
        for id in others { await stores[id]?.sendPushToken() }
        await front.sendPushToken(again: !others.isEmpty)
    }

    /// The counts behind your face, read again: a notification came, or the app is back in front.
    func look() {
        var now: [String: Int] = [:]
        if list.count > 1 { for one in list where one.id != front.place.id { now[one.id] = PushSecrets.badge(one.id) } }
        if now != waits { waits = now }
    }

    /// Something needs you in another account than this one.
    func needsYou(otherThan id: String) -> Bool { waits.contains { $0.key != id && $0.value > 0 } }

    /// A tap or a button on a notification. Opening goes to its account; an answer goes to its computer from where you are.
    func perform(_ outcome: Push.Outcome, from payload: Push.Payload, in account: String?) async -> Bool {
        guard let store = stores[account ?? front.place.id] else { return false }
        if case .open = outcome {
            go(to: store.place.id)
            return await store.perform(outcome, from: payload)
        }
        return await borrow(store) { await $0.perform(outcome, from: payload) }
    }

    /// "Allow a new Mac?": the relay doesn't say which account it is about, so it is the one that knows the device.
    func review(device id: String) async {
        for store in [front] + stores.values.filter({ $0 !== front }) where list.count > 1 {
            await store.relay.refreshDevices()
            guard store.relay.devices.contains(where: { $0.id == id }) else { continue }
            go(to: store.place.id)
            return store.review(device: id)
        }
        front.review(device: id)
    }

    /// A tap on work on the Lock Screen.
    func open(work key: String, in account: String) {
        guard let store = stores[account] else { return }
        go(to: account)
        store.openTarget = .work(key)
    }

    // MARK: Out of sight

    /// Something for an account that isn't in front: it is connected for as long as that takes.
    private func borrow(_ store: AppStore, _ work: (AppStore) async -> Bool) async -> Bool {
        let id = store.place.id
        guard store !== front else { return await work(store) }
        borrowed[id, default: 0] += 1
        store.wake()
        let out = await work(store)
        borrowed[id, default: 1] -= 1
        guard store !== front else { return out }
        // What it says would be said where nobody looks.
        if let said = store.shown { front.say(said) }
        if borrowed[id] == 0 { store.rest() }
        return out
    }

    /// What you shared from other apps, to the crew of whichever account it is for.
    func sendShared() async {
        await front.sendShared()
        guard list.count > 1 else { return }
        for id in Set(ShareInbox.all().map { $0.account ?? "" }) where id != front.place.id {
            guard let store = stores[id] else { continue }
            _ = await borrow(store) { await $0.sendShared(); return true }
        }
    }

    /// The app went to the background, or came back: for those still holding a connection too (something waits to go).
    func wentAway() { for store in stores.values { store.relay.wentAway() } }

    func cameBack() {
        front.connect()
        for store in stores.values where store !== front { store.relay.cameBack() }
        look()
    }
}

/// The app: whichever account is in front. Another one fades in over the one before, which stays whole underneath until
/// it is covered: two crews half faded into each other belong to nobody, and the new one is drawn before it shows.
@MainActor
struct AccountsView: View {
    let accounts: Accounts
    @Environment(\.accessibilityReduceMotion) private var calm
    /// The one that is all there.
    @State private var here: AppStore
    /// The one on its way is covering it.
    @State private var covers = false

    init(accounts: Accounts) {
        self.accounts = accounts
        _here = State(initialValue: accounts.front)
    }

    var body: some View {
        let front = accounts.front
        ZStack {
            ForEach(here === front ? [front] : [here, front], id: \.place.id) { store in
                RootView(place: store.place, side: accounts.sideOpen)
                    .environment(store)
                    .opacity(store === here || covers ? 1 : 0)
                    .allowsHitTesting(store === front)
                    .accessibilityHidden(store !== front)
            }
        }
        .environment(accounts)
        .task(id: front.place.id) { await cover(front) }
    }

    private func cover(_ front: AppStore) async {
        // Before anything else: you may have gone back while the other one was still fading in.
        covers = false
        guard here !== front else { return }
        // A picture of it first: it is a whole app to draw, and the fade would start without it.
        try? await Task.sleep(for: .milliseconds(40))
        guard !Task.isCancelled else { return }
        withAnimation(Motion.move(calm)) { covers = true } completion: {
            guard accounts.front === front else { return }
            here = front
            covers = false
        }
    }
}

/// The way back to your other account, on the screens before its crew: signing in, waiting to be allowed, no computer yet.
@MainActor
struct BackToAccount: View {
    @Environment(Accounts.self) private var accounts: Accounts?

    var body: some View {
        if let accounts, let back = accounts.back {
            Button { accounts.go(to: back.id) } label: {
                HStack(spacing: 6) {
                    CentredSymbol("chevron.left", size: 15, weight: .semibold)
                    Text(accounts.name(back.id)).font(.body.weight(.medium))
                }
                .foregroundStyle(Theme.ink)
                .frame(minHeight: Theme.hit)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back to \(accounts.name(back.id))")
        }
    }
}
