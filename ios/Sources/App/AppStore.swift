import Foundation
import Observation
import UIKit

/// Everything the screens show: your account, your Mac's latest state, and whether it can be reached.
@MainActor
@Observable
final class AppStore {
    enum Reach: Equatable {
        case connecting
        case live
        /// The Mac isn't connected to the relay: it's asleep, or the app is closed there.
        case down
    }

    /// Which account on this phone this is, and where it keeps its things. Each has a store of its own (Accounts), so a
    /// send still on its way when you go to the other one ends up where it began.
    let place: AccountPlace
    /// Your account and devices, through the relay.
    let relay: RelayLink
    /// The Mac's latest state, whole. Not watched: a screen that read it redrew on every bot's every step, whatever
    /// changed. Screens read `index` (one chat, task, thread, bot or group) and `live` (the lists that rarely change).
    @ObservationIgnored private(set) var snap = Snapshot()
    /// Granular, pre-indexed views of `snap` so screens only redraw when their own data changes.
    let index = StateIndex()
    /// The lists a screen may watch whole, each telling its screens only when it changed.
    let live = LiveState()
    /// What pull request links in chats say when you hold one.
    let prCards = PrCards()
    /// The whole state, watched: whoever reads this redraws on every update. Only for Search, which looks through
    /// everything while its sheet is open.
    var everything: Snapshot {
        _ = live.rev
        return snap
    }
    /// False until the first state arrives, so screens can tell "empty" from "not loaded yet".
    private(set) var loaded = false
    /// Why the last try at the Mac's state didn't work, while there is none to show. Home says so with Try again
    /// instead of its placeholder rows going on forever. Nil once a state is in, or before any try failed.
    private(set) var loadFailed: String?
    /// Signing out or deleting the account is on its way: Home and Settings show it and take no more taps.
    private(set) var leaving = false
    private(set) var reach: Reach = .connecting
    /// Set while what's shown is the copy kept on the phone (ms since 1970, when the Mac sent it), until a fresh one comes.
    private(set) var keptAt: Double?
    @ObservationIgnored let kept: SnapshotCache
    /// The Mac's main agents: who can do the work, and each one's models. Nil until first read.
    private(set) var agents: AgentsView?
    /// The short line shown at the bottom: what just happened, or why something failed (Notice).
    private(set) var shown: Notice?
    /// The line's words. Setting them says something plain; a failure goes through `fail`, which marks it as one.
    var notice: String? {
        get { shown?.text }
        set { say(newValue.map { Notice(text: $0) }) }
    }

    /// Says why something failed: a warning mark on the line, the error haptic, and VoiceOver reads it.
    func fail(_ why: String) {
        say(Notice(text: why, kind: .error))
    }

    /// Says something that can be taken back: the line carries Undo.
    func say(_ text: String, undo: @escaping @MainActor () -> Void) {
        say(Notice(text: text, undo: undo))
    }

    func say(_ notice: Notice?) {
        // Something you sent just before going to your other account didn't get there: said where you are now.
        if resting, let notice, notice.kind == .error { return elsewhere(notice) }
        shown = notice
        guard let notice else { return }
        if notice.kind == .error { UINotificationFeedbackGenerator().notificationOccurred(.error) }
        UIAccessibility.post(notification: .announcement, argument: notice.text)
    }

    /// Why the Mac couldn't be asked, or what it said: the words every failed call shows.
    func why(_ error: Error) -> String {
        reach == .down ? "Can't reach \(macName)" : MacAPI.why(error)
    }
    /// Answers you tapped that the Mac's state hasn't caught up with yet, by question id. See sendingAnswer.
    private var answering: [String: (answer: String, at: Date)] = [:]
    /// What you typed but haven't sent, per chat, so it is still there when you come back, even after iOS closed the
    /// app in the background. Kept on the phone; cleared as each goes out, and all of them on sign-out.
    var drafts: [String: String] = [:] {
        didSet { Self.saveDrafts(drafts, place.defaults) }
    }
    static let draftsKey = "surfers.drafts"
    /// Files you attached but haven't sent, per chat, like the text. In memory only, as on the Mac.
    var draftFiles: [String: [PendingFile]] = [:]
    /// The model you tapped for each @mentioned bot in a group or thread draft, by draft and then bot id. Words in
    /// the message still win (the Mac reads them again). Cleared once the message goes out.
    var modelTaps: [String: [String: ModelPick]] = [:]
    /// Messages composed while the Mac was offline. Persisted locally and auto-flushed in FIFO order when the Mac wakes.
    var outbox: [OfflineOutboxItem] = []
    /// Those on their way to the Mac right now: the chat shows them as sent (Sending), no longer as waiting.
    private(set) var outboxGoing: Set<String> = []
    @ObservationIgnored private var flushingOutbox = false
    private static let outboxKey = "surfers.offlineOutbox"
    /// A message Search picked: the chat that shows it scrolls there and marks it for a moment, then clears this.
    var focusMessage: String?
    /// The artifact open over everything: full screen, or small in picture in picture.
    var openArtifact: Message? {
        didSet { if openArtifact == nil { artifactSmall = false } }
    }
    /// The open artifact is small, floating over the app (picture in picture), so you can chat while you look at it.
    var artifactSmall = false
    /// Disk cache + offline mutation queue for live-data artifacts (window.surfers.data).
    let liveCache: LiveDataCache
    /// What artifacts look like on their cards.
    let thumbs: ThumbCache
    /// The reply being written in the open chat, word by word.
    let writing = LiveReply()
    /// Bumps whenever a project's live data store updates (SSE/relay event, mutation, undo, or reconnect flush).
    private(set) var dataSignal: [String: Int] = [:]

    /// The Mac whose state is loaded, so switching Macs (or a Mac coming online) loads again.
    private var loadedFrom: String?
    /// Last cursor from `GET /api/state/delta` for this Mac. Nil until first delta sync.
    @ObservationIgnored private var deltaCursor: String?
    /// The Mac `deltaCursor` came from: it is asked for only from that Mac.
    @ObservationIgnored private var cursorMac: String?
    /// False when connected to an older Mac that answers 404 to `/api/state/delta` (falls back to `/api/state`).
    @ObservationIgnored private var supportsDelta = true

    /// The screen a notification asked to open. Home goes there and clears it.
    var openTarget: Push.Target?
    /// A device to show "Allow a new Mac?" for, from a tapped notification. ApproveHost opens it and clears this.
    var reviewDevice: String?
    /// The chat or task on top, as "p:<project>" or "t:<task>", so a notification about it shows no banner.
    @ObservationIgnored var onScreen: String?
    /// The group thread on top.
    @ObservationIgnored var openThread: String?
    /// The chat you wrote in last, as the Mac names it, since the app was opened: what you may be waiting for (LockWork).
    @ObservationIgnored var lastAsked: String?
    /// This iPhone's push token, as hex. Nil until iOS hands one over (never in the simulator).
    @ObservationIgnored private var pushToken = UserDefaults.standard.string(forKey: "pushToken")
    /// "<deviceId>|<token>|<env>" last registered with the relay, so it goes once per sign-in and token in each run.
    @ObservationIgnored private var pushSentTo: String?

    /// What the widget and the Share extension were last told (Shared.swift), so it is written only when it changes.
    @ObservationIgnored var lastGlance: Glance?
    /// True while what you shared from other apps is being sent, so two wake-ups don't send it twice.
    @ObservationIgnored var sendingShared = false

    /// Signed in at the last relay change: going from signed in to out forgets the account (forgetAccount).
    @ObservationIgnored private var wasSignedIn = false

    /// Another account of this phone is in front (Accounts): this one is out of sight and asks its computer for nothing.
    private(set) var resting = false
    /// Says a failure in the account in front.
    @ObservationIgnored var elsewhere: (Notice) -> Void = { _ in }
    /// Signed in, signed out, or its name became known: the list of accounts follows.
    @ObservationIgnored var accountChanged: (AppStore) -> Void = { _ in }
    /// This same iPhone's device ids on its other accounts, which keep getting notifications beside this one.
    @ObservationIgnored var otherPhones: () -> [String] = { [] }

    /// `asleep`: made while another account is in front. It reads what it kept, and connects once it is woken.
    init(place: AccountPlace = .first, asleep: Bool = false) {
        self.place = place
        relay = RelayLink(place: place)
        kept = Self.makeKept(place)
        liveCache = LiveDataCache(directory: place.caches.appendingPathComponent("surfers-live-data", isDirectory: true), defaults: place.defaults)
        thumbs = place.id.isEmpty ? .shared : ThumbCache(files: place.files)
        // Before anything reads the outbox or the folded briefs under their new names. The store is made at launch.
        if place.id.isEmpty { LegacyDefaults.migrate() }
        drafts = Self.loadDrafts(place.defaults)
        routines = Self.loadRoutines(place.defaults)
        outbox = Self.loadOutbox(place.defaults)
        recoverInFlight()
        wasSignedIn = relay.signedIn
        resting = asleep
        relay.onChange = { [weak self] in self?.relayChanged() }
        relay.onEvent = { [weak self] word in self?.macSaid(word) }
        relay.onLive = { [weak self] words in self?.writing.take(words) }
        writing.calm = { UIAccessibility.isReduceMotionEnabled }
        writing.ask = { [weak self] key in
            // Not connected: asked again once it is (relayChanged).
            guard let self, let api = self.api, self.reach == .live else { return [] }
            let got = try await api.watchLive(key)
            if self.place.id == AccountPlace.front.id { LockScreenWork.shared.can = got.work }
            return got.now
        }
        if asleep {
            restOnceSent()
        } else {
            if relay.signedIn {
                if let mac = relay.mac?.id { startFromKept(mac: mac) }
                relay.connect()
            }
            Task { await checkPrimer() }
        }
    }

    // MARK: Two accounts

    /// Another account came in front. What is open here closes; what is still on its way to this one's computer goes
    /// first, and then the connection closes.
    func rest() {
        guard !resting else { return }
        resting = true
        flushTaps()
        writing.reset()
        openArtifact = nil
        focusMessage = nil
        onScreen = nil
        openThread = nil
        shown = nil
        keptAt = loaded ? keptAt ?? Date().timeIntervalSince1970 * 1000 : nil
        restOnceSent()
    }

    /// Closes the connection once nothing is being sent and nothing waits to be. What waits for a computer that is asleep
    /// keeps it, so it goes the moment that one wakes, whichever account you are in.
    private func restOnceSent() {
        if nothingOnItsWay { return relay.rest() }
        relay.connect()
        Task { [weak self] in
            var pause = 2.0
            while let self, self.resting {
                if self.nothingOnItsWay { return self.relay.rest() }
                let waits = self.somethingWaits
                // The computer is there and it didn't go the first time: tried again, less and less often. One that is
                // asleep says so when it is back (relayChanged).
                if waits, self.reach == .live { await self.sendWaiting() }
                if self.nothingOnItsWay { continue }
                try? await Task.sleep(for: .seconds(waits ? pause : 0.3))
                if waits { pause = min(pause * 2, 30) }
            }
        }
    }

    /// Back in front, or needed for a moment to answer a notification: what it showed last is there at once, and what
    /// changed since is asked for.
    func wake() {
        guard resting else { return }
        resting = false
        reach = .connecting
        lastGlance = nil
        // A relay from before two accounts sends only to the one that registered last: the one you are in.
        pushSentTo = nil
        if !loaded, relay.signedIn, let mac = relay.mac?.id { startFromKept(mac: mac) }
        // It may have been asked for while this was out of sight (sendWaiting). That isn't how things are now.
        if loaded, keptAt == nil { keptAt = Date().timeIntervalSince1970 * 1000 }
        relay.wake()
        relayChanged()
        Task { await checkPrimer() }
    }

    private var nothingOnItsWay: Bool {
        relay.idle && sending.isEmpty && picks.isEmpty && !somethingWaits && !flushingOutbox && !sendingShared && !sendingKeptForms && !sendingWaiting
    }

    /// Something of yours waits for this computer to wake: messages, answers to a form, changes in an App. Not a message
    /// it said no to, nor what waits behind that one: those wait for you.
    private var somethingWaits: Bool { messagesWait || formsWait || !liveCache.queued().isEmpty }
    private var messagesWait: Bool {
        let stuck = Set(outbox.filter { refused.contains($0.id) }.map(\.key))
        return outbox.contains { here($0) && !stuck.contains($0.key) }
    }
    private var formsWait: Bool { !FormDrafts.none(place.defaults) && FormDrafts.all(place.defaults).values.contains { $0.send } }

    @ObservationIgnored private var sendingWaiting = false

    /// The computer is back while another account is in front: what waited for it goes.
    private func sendWaiting() async {
        guard !sendingWaiting else { return }
        sendingWaiting = true
        defer { sendingWaiting = false }
        await flushOutbox()
        await flushOfflineDataQueue()
        // Answers are checked against the computer's own state first, which is asked for only then.
        guard formsWait else { return }
        await loads.run()
        await sendKeptForms()
    }

    /// Set while the kept state (with its delta cursor) is being read at launch: the first fetch waits for it.
    @ObservationIgnored private var keptLoading = false
    /// How long the first fetch waits for the kept state before asking for everything anyway.
    nonisolated static let keptWait: TimeInterval = 2

    /// What the Mac last said, decoded off the main thread so launch never blocks, and drawn as soon as it's read.
    /// Its cursor goes with it: the first fetch asks only for what changed since (P06). That fetch waits for it,
    /// up to keptWait: the relay often answers before a big state is read, and the fetch then took everything again.
    func startFromKept(mac: String) {
        // Nothing to wait for without a cursor kept (no state, or a gap since).
        keptLoading = kept.keptCursor != nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.keptLoading = false }
            guard let saved = await self.kept.loadAsync(mac: mac), !self.loaded else { return }
            let cursor = saved.cursor
            let looks = self.index.watching
            let computed = await Task.detached(priority: .userInitiated) { StateIndex.compute(saved.snap, looks: looks) }.value
            guard !self.loaded else { return }
            self.show(saved.snap, computed)
            self.stateMac = mac
            self.placeWaiting()
            self.keptAt = saved.at
            if self.deltaCursor == nil, let cursor {
                self.deltaCursor = cursor
                self.cursorMac = mac
            }
        }
    }

    var signedIn: Bool { relay.signedIn }
    /// The widget was tapped: Home opens Catch up.
    var wantsCatchUp = false
    /// The Mac's name, for "Can't reach …".
    var macName: String { relay.mac?.name ?? "your \(Desktop.word)" }

    var api: MacAPI? {
        #if DEBUG
        if MacAPI.fake != nil { return MacAPI(relay: relay, mac: Self.fakeMac) }
        #endif
        return relay.mac.map { MacAPI(relay: relay, mac: $0.id) }
    }

    /// The Mac's id for the kept state and the delta cursor.
    private var macId: String? {
        #if DEBUG
        if MacAPI.fake != nil { return Self.fakeMac }
        #endif
        return relay.mac?.id
    }

    nonisolated private static func makeKept(_ place: AccountPlace) -> SnapshotCache {
        #if DEBUG
        // Tests against a fake Mac keep their state in a folder of their own, never the app's.
        if MacAPI.fake != nil {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("fake-kept-" + UUID().uuidString, isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return SnapshotCache(directory: dir, defaults: UserDefaults(suiteName: "fake-kept") ?? .standard)
        }
        #endif
        return SnapshotCache(directory: place.caches, defaults: place.defaults)
    }

    #if DEBUG
    nonisolated(unsafe) static var fakeMac = "d_fake"
    /// Tests only: the other computers on the account.
    static var fakeOthers: Set<String> = []
    /// Tests only: as if the relay said the Mac came or went.
    func setReachForTests(_ r: Reach) { reach = r }
    /// Tests only: as if the Mac said this word over the relay ("changed").
    func macSaidForTests(_ word: String) { macSaid(word) }
    #endif

    // MARK: Connection

    /// Connects to the relay again, after the app comes back to the front (iOS drops the connection in the background).
    func connect() {
        relay.cameBack()
        if reach == .live {
            Task {
                await load()
                await loadAgents()
            }
        }
    }

    /// The sidebar's face menu: talk to this computer from now on. What the last one showed goes; this one's copy kept on
    /// the phone (if any) shows until it answers. Its kept copy stays on disk, keyed by its id (SnapshotCache).
    func use(mac id: String) {
        guard id != relay.mac?.id else { return }
        relay.pick(mac: id)
        snap = Snapshot()
        live.take(snap)
        index.clear()
        deltaCursor = nil
        cursorMac = nil
        stateMac = nil
        supportsDelta = true
        agents = nil
        loaded = false
        loadFailed = nil
        loadedFrom = nil
        keptAt = nil
        reach = .connecting
        onScreen = nil
        lastAsked = nil
        LockScreenWork.shared.clear(place.id)
        writing.reset()
        startFromKept(mac: id)
        relayChanged()
    }

    /// The relay connected or dropped, or your Mac came online or went away.
    private func relayChanged() {
        guard relay.signedIn else {
            // Signed out here, from another device, or this iPhone was removed: nothing of that account stays.
            let left = wasSignedIn
            if left { forgetAccount() }
            wasSignedIn = false
            clear()
            if left { accountChanged(self) }
            return
        }
        wasSignedIn = true
        accountChanged(self)
        guard relay.connected else {
            if reach == .live { reach = .connecting }
            return
        }
        if resting {
            // Out of sight, only what waited for this computer goes.
            guard relay.macOnline else { return }
            reach = .live
            Task { await sendWaiting() }
            return
        }
        // Push tokens go to the relay, so register as soon as we're signed in and connected (even if the Mac is asleep).
        Task {
            await sendPushToken()
            await relay.sendCounts()
        }
        guard let mac = relay.mac, relay.macOnline else {
            reach = .down
            return
        }
        if reach != .live || loadedFrom != mac.id {
            // Another Mac than before: a cursor kept for this one (from the state kept on the phone) still holds.
            if loadedFrom != nil, loadedFrom != mac.id {
                supportsDelta = true
            }
            reach = .live
            loadedFrom = mac.id
            writing.again()
            Task {
                await flushOfflineDataQueue()
                await load()
                await loadAgents()
                await flushOutbox()
                await sendKeptForms()
            }
        }
    }

    /// A word from the Mac: something changed there.
    private func macSaid(_ word: String) {
        guard !resting else { return }
        if word.hasPrefix("data:") {
            let pid = String(word.dropFirst(5))
            if !pid.isEmpty { dataSignal[pid, default: 0] += 1 }
            return
        }
        switch word {
        case "changed": Task { await load() }
        case "agents": Task { await loadAgents() }
        default: break
        }
    }

    /// The Mac says "changed" up to 16 times a second while agents work, and each state is the whole of it
    /// (2 MB on a busy Mac). One fetch at a time: what's asked meanwhile becomes one more fetch after it.
    @ObservationIgnored private lazy var loads = Coalescer { [weak self] in await self?.fetchState() }

    /// Loads the Mac's latest state. Returns once a fetch that started after the call has finished.
    private func load() async {
        guard !resting else { return }
        await loads.run()
    }

    private func fetchState() async {
        guard let api, let mac = macId else { return }
        if keptLoading {
            let start = Date()
            while keptLoading, Date().timeIntervalSince(start) < Self.keptWait { try? await Task.sleep(for: .milliseconds(5)) }
        }
        if supportsDelta {
            let since = cursorMac == mac ? deltaCursor : nil
            let path = since.map { "/api/state/delta?" + MacAPI.query(["since": $0]) } ?? "/api/state/delta"
            do {
                let raw = try await api.data(path)
                let baseSnap = snap
                let looks = index.watching
                let before = index.last
                let generation = index.generation
                let parsed: (cursor: String, unchanged: Bool, full: Bool, snap: Snapshot, computed: StateIndex.Computed?, touched: StateIndex.Touched?)? = await Task.detached(priority: .userInitiated) {
                    guard let delta = try? JSONDecoder().decode(StateDeltaResponse.self, from: raw) else { return nil }
                    if !delta.full && delta.unchanged == true {
                        return (delta.cursor, true, false, baseSnap, nil, nil)
                    }
                    let next = baseSnap.applying(delta)
                    // A change is worked out from the index before it: what it leaves alone is kept, not made again.
                    let computed = StateIndex.compute(next, looks: looks, reusing: delta.full ? nil : before)
                    // What differs from the index in place, found here so the main thread only looks at those parts.
                    let touched = before.map { StateIndex.touched(from: $0, to: computed, base: generation) }
                    return (delta.cursor, false, delta.full, next, computed, touched)
                }.value
                // You picked another computer meanwhile: its own state is on the way.
                guard macId == mac else { return }
                guard let parsed else { return noState(Self.unreadable) }
                deltaCursor = parsed.cursor
                cursorMac = mac
                if parsed.unchanged {
                    if !loaded { loaded = true }
                    if loadFailed != nil { loadFailed = nil }
                    if keptAt != nil { keptAt = nil }
                    freshState(mac)
                    return
                }
                if let computed = parsed.computed { show(parsed.snap, computed, touched: parsed.touched) }
                // Only when it was set: setting it again, even to the same nil, redrew whoever reads it.
                if keptAt != nil { keptAt = nil }
                freshState(mac)
                if parsed.full {
                    // Extract `state` slice for SnapshotCache by saving the full JSON when available via full endpoint,
                    // or save the delta response's state if full.
                    if let fullStateData = await Task.detached(priority: .utility, operation: {
                        Self.extractStateJSON(from: raw)
                    }).value {
                        kept.saveAsync(fullStateData, mac: mac, cursor: parsed.cursor, force: true)
                    }
                } else {
                    kept.appendDeltaAsync(raw, mac: mac, cursor: parsed.cursor)
                }
                return
            } catch let err as APIError where err.status == 404 {
                // Older Mac without /api/state/delta: fall back cleanly to full /api/state.
                supportsDelta = false
                deltaCursor = nil
            } catch {
                return noState(MacAPI.why(error))
            }
        }
        let data: Data
        do {
            data = try await api.data("/api/state")
        } catch {
            return noState(MacAPI.why(error))
        }
        let looks = index.watching
        let decoded: (snap: Snapshot, computed: StateIndex.Computed)? = await Task.detached(priority: .userInitiated) {
            guard let state = try? JSONDecoder().decode(Snapshot.self, from: data) else { return nil }
            return (state, StateIndex.compute(state, looks: looks))
        }.value
        guard macId == mac else { return }
        guard let decoded else { return noState(Self.unreadable) }
        show(decoded.snap, decoded.computed)
        if keptAt != nil { keptAt = nil }
        freshState(mac)
        kept.saveAsync(data, mac: mac)
    }

    /// A try at the state failed. Only kept while there is no state to show: with one on screen, the next change
    /// from the Mac tries again and nothing needs saying.
    private func noState(_ why: String) {
        if !loaded, loadFailed != why { loadFailed = why }
    }

    /// The Mac answered with a state this app can't read.
    static var unreadable: String { MacAPI.why(DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: ""))) }

    /// Extracts the nested `"state"` JSON object from a `{ "full": true, "cursor": ..., "state": { ... } }` payload
    /// so `SnapshotCache` keeps the exact same `Snapshot` JSON format on disk.
    private nonisolated static func extractStateJSON(from raw: Data) -> Data? {
        // Cut out of the answer as bytes. Reading the whole answer into objects and writing the state out again took
        // seconds and several times the state's size in memory for a long history, on every launch.
        if let cut = StateJSON.slice("state", of: raw) { return cut }
        guard let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let stateObj = obj["state"] else { return nil }
        return try? JSONSerialization.data(withJSONObject: stateObj)
    }

    /// For tests and screenshots: show this state as if the Mac had sent it.
    func preview(_ state: Snapshot) {
        show(state, StateIndex.compute(state, looks: index.watching, reusing: index.last))
    }

    /// The same, with the Mac's AI list too (screenshot tests: cards that offer another AI).
    func preview(_ state: Snapshot, agents: AgentsView) {
        self.agents = agents
        preview(state)
    }

    /// Shows a new state, with its index worked out beforehand (off the main thread, when it came from the Mac).
    /// Only the parts that differ tell their screens.
    func show(_ state: Snapshot, _ computed: StateIndex.Computed, touched: StateIndex.Touched? = nil) {
        // Answers whose question has left the state are done: forget them, so a new question starts fresh.
        if !answering.isEmpty {
            let open = PendingAnswers.openQuestions(state)
            if answering.keys.contains(where: { !open.contains($0) }) { answering = answering.filter { open.contains($0.key) } }
        }
        // The state before is let go off the main thread, like the index before (StateIndex.apply).
        let before = snap
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.5) { _ = before }
        snap = state
        if !sending.isEmpty { dropArrived(state, computed) }
        live.take(state)
        index.apply(computed, touched: touched)
        LockScreenWork.shared.settle(self)
        if !loaded { loaded = true }
        if loadFailed != nil { loadFailed = nil }
        // Not against a test's fake Mac: its made-up crew has no place on the widget.
        #if DEBUG
        if MacAPI.fake == nil { saveGlance() }
        #else
        saveGlance()
        #endif
        // A chat opened while this update was worked out isn't in it: its look, made from the messages before, would
        // stay one update behind until the Mac changed again. Made again from these.
        for key in index.watching where ChatLook.isChat(key) && computed.chatLooks[key] == nil { relook(key) }
    }

    /// Works out a chat's look again off the main thread from the messages in place now, and takes it unless a newer
    /// update has come in meanwhile (that one has its own).
    private func relook(_ key: String) {
        let slice = index.chat(key)
        let id = String(key.dropFirst(2))
        let raw = slice.messages
        let busy = ChatLook.busy(key, task: task(id), project: project(id))
        let under = key.hasPrefix("p:") ? slice.threadsUnder : nil
        let tasks = key.hasPrefix("p:") ? index.project(id).ownTasks : nil
        let shape: CrewChat.Shape = key.hasPrefix("p:") && index.project(id).plain ? .plain : .work
        let generation = index.generation
        Task { @MainActor in
            let look = await Task.detached(priority: .userInitiated) { ChatLook.make(raw, busy: busy, threadsUnder: under, tasks: tasks, shape: shape) }.value
            if index.generation == generation, index.watching.contains(key) { slice.take(look) }
        }
    }

    /// Quiet on failure: an older Mac app has no agents yet, and the screens fall back to Claude only.
    func loadAgents() async {
        guard let api else { return }
        if let v: AgentsView = try? await api.get("/api/agents") { agents = v }
    }

    /// Asks the Mac to ask an AI for its models again (Try again under a model list that couldn't load).
    /// The Mac answers with its agents list once the AI has answered or failed.
    func refreshModels(_ agent: String) async {
        guard let api else { return }
        if let v: AgentsView = try? await api.call("POST", "/api/agents/\(agent)/models") { agents = v } else { await loadAgents() }
    }

    /// Pull to refresh. Quiet on failure: the connection loop notices when the Mac is gone.
    func refresh() async {
        await load()
        await loadAgents()
    }

    func signOut() async {
        guard !leaving else { return }
        leaving = true
        defer { leaving = false }
        await dropPushToken()
        await relay.signOut()
    }

    /// Deletes the Surfers account everywhere. Throws with words to show.
    func deleteAccount() async throws {
        guard !leaving else { return }
        leaving = true
        defer { leaving = false }
        try await relay.deleteAccount()
    }

    /// A tapped "Allow this Mac?" notification: read the devices, then ask.
    func review(device id: String) {
        reviewDevice = id
        Task { await relay.refreshDevices() }
    }

    // MARK: Joining from the Mac's QR code

    /// Claiming a code from the Mac's QR code. The welcome shows a spinner meanwhile, and stays up until the Mac is
    /// known, so "Now set up your Mac" never flashes by.
    private(set) var joining = false
    /// Why the last join didn't work, for the welcome. Cleared by the next try.
    var joinFailed: String?

    /// surfers://join?c=<code> opened the app. Only a signed-out phone joins: signed in, the link is ignored.
    func join(code: String) {
        guard !relay.signedIn, !joining else { return }
        joining = true
        joinFailed = nil
        Task {
            do {
                try await relay.join(code: code)
            } catch {
                joinFailed = MacAPI.why(error)
            }
            joining = false
        }
    }

    // MARK: Notifications primer

    static let primerKey = "surfers.notifyPrimerAnswered"

    /// Whether to show "Know when your crew needs you" once this iPhone is in: iOS hasn't asked yet and the primer
    /// wasn't answered. Nil until iOS says, a moment after launch.
    private(set) var primerDue: Bool? = UserDefaults.standard.bool(forKey: AppStore.primerKey) ? false : nil

    /// Asks iOS where notifications stand. Already decided (asked before this screen existed, or in iOS Settings)
    /// counts as answered, so the question is never put again.
    func checkPrimer() async {
        guard primerDue == nil else { return }
        if await AppDelegate.standing() == .notAsked {
            primerDue = true
        } else {
            primerAnswered()
        }
    }

    /// Turn on or Not now: never shown again.
    func primerAnswered() {
        UserDefaults.standard.set(true, forKey: Self.primerKey)
        primerDue = false
    }

    /// What the phone kept of an account, gone on sign-out, so a different account never sees it or replays its
    /// queued edits: drafts and attached files, messages waiting to go, Apps' pages, data and queued edits, downloaded
    /// files, which thread or task was open, folded briefs, and the email typed to sign in.
    func forgetAccount(_ own: UserDefaults? = nil) {
        let defaults = own ?? place.defaults
        drafts = [:]
        draftFiles = [:]
        modelTaps = [:]
        outbox = []
        sending = []
        picks = PickLock()
        sendKeys = [:]
        defaults.removeObject(forKey: Self.inFlightKey)
        routines = [:]
        routinesFailed = []
        defaults.removeObject(forKey: Self.outboxKey)
        defaults.removeObject(forKey: Self.routinesKey)
        liveCache.removeAll()
        place.files.removeAll()
        thumbs.removeAll()
        let tmp = FileManager.default.temporaryDirectory
        for sub in ["files", "chat"] { try? FileManager.default.removeItem(at: tmp.appendingPathComponent(sub, isDirectory: true)) }
        for key in [Self.draftsKey, FormDrafts.key, OpenMemory.key, RecentChats.key, FoldedBriefs.key, FoldedBriefs.openKey, "signInEmail"] { defaults.removeObject(forKey: key) }
        openArtifact = nil
        focusMessage = nil
        openTarget = nil
        tipsHidden = []
        dataSignal = [:]
        forgetShared()
        AppDelegate.clearAll(of: place.id)
    }

    static func loadDrafts(_ defaults: UserDefaults = .standard) -> [String: String] {
        defaults.dictionary(forKey: draftsKey) as? [String: String] ?? [:]
    }

    static func saveDrafts(_ drafts: [String: String], _ defaults: UserDefaults = .standard) {
        // Blank ones are no draft.
        let kept = drafts.filter { !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if kept.isEmpty { defaults.removeObject(forKey: draftsKey) } else { defaults.set(kept, forKey: draftsKey) }
    }

    private func clear() {
        writing.reset()
        kept.remove()
        keptAt = nil
        snap = Snapshot()
        live.take(snap)
        index.clear()
        deltaCursor = nil
        cursorMac = nil
        stateMac = nil
        supportsDelta = true
        agents = nil
        loaded = false
        loadFailed = nil
        loadedFrom = nil
        reach = .connecting
        pushSentTo = nil
        onScreen = nil
        lastAsked = nil
        LockScreenWork.shared.clear(place.id)
    }

    // MARK: Push notifications

    /// iOS gave a token, new or the same as before. The phone has one, whichever account is in front.
    func take(pushToken hex: String) {
        pushToken = hex
        UserDefaults.standard.set(hex, forKey: "pushToken")
    }

    /// Registers this iPhone's APNs token with the relay (PUT /v1/push). Quiet on failure: the next connection tries
    /// again. Says how it went, for Settings.
    /// `again`: even if it was sent before.
    @discardableResult
    func sendPushToken(again: Bool = false) async -> Push.Registered {
        if again { pushSentTo = nil }
        guard let token = pushToken else { return .noToken }
        guard relay.signedIn, let me = relay.deviceId else { return .failed("This iPhone isn't signed in.") }
        let env = Push.environment
        let also = otherPhones()
        let key = ([me, token, env] + also).joined(separator: "|")
        guard pushSentTo != key else { return .registered }
        do {
            try await relay.registerPush(token: token, environment: env, also: also)
            pushSentTo = key
            return .registered
        } catch {
            return .failed(MacAPI.why(error))
        }
    }

    /// How long Settings waits for iOS to hand over a token it was just asked for.
    nonisolated static let tokenWait: TimeInterval = 3

    /// Registers again even if this token was already sent (Settings, Notifications), and says how it really went:
    /// the row used to say "registered" whatever happened.
    func resendPushToken() async -> Push.Registered {
        pushSentTo = nil
        // iOS hands the token over a moment after it is asked (never in the simulator).
        let start = Date()
        while pushToken == nil, Date().timeIntervalSince(start) < Self.tokenWait { try? await Task.sleep(for: .milliseconds(200)) }
        return await sendPushToken()
    }

    /// Before signing out: tell the relay to stop sending notifications here.
    func dropPushToken() async {
        guard pushToken != nil else { return }
        await relay.clearPush()
        pushSentTo = nil
    }

    /// Waits for the Mac to be reachable, for a notification's button pressed while the app was closed.
    /// The Mac, once it can be reached: for work that starts as the app opens (Shared.swift).
    func liveAPI(seconds: Double = 15) async -> MacAPI? { await waitUntilLive(seconds: seconds) }

    /// Signed in, or a test's fake Mac stands in for the account.
    var signedInOrFake: Bool {
        #if DEBUG
        if MacAPI.fake != nil { return true }
        #endif
        return signedIn
    }

    private func waitUntilLive(seconds: Double = 15) async -> MacAPI? {
        connect()
        let end = Date().addingTimeInterval(seconds)
        while reach != .live || api == nil {
            if Date() > end { return nil }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return api
    }

    /// A tap or a button on a notification. True when it did what the button says.
    @discardableResult
    func perform(_ outcome: Push.Outcome, from payload: Push.Payload) async -> Bool {
        switch outcome {
        case .nothing:
            return true
        case .open(let target):
            openTarget = target
            return true
        case let .answer(task, ask, answer):
            // Checked again here (Push.route already drops them): the id goes into the path.
            guard Push.safeId(task), Push.safeId(ask) else { return false }
            if let why = await remote({ try await $0.send("POST", "/api/tasks/\(task)/answer", body: ["questionId": ask, "answer": answer]) }) {
                AppDelegate.tell("Couldn't answer", why, about: payload, in: place.id)
                return false
            }
            return true
        case .merge(let task):
            guard Push.safeId(task) else { return false }
            if let why = await remote({ try await $0.send("POST", "/api/tasks/\(task)/merge-task", patient: true) }) {
                AppDelegate.tell("Couldn't merge", why, about: payload, in: place.id)
                return false
            }
            return true
        case let .say(project, task, text):
            guard Push.safeId(project), task.map(Push.safeId) ?? true else { return false }
            return await sayInChat(text, project: project, task: task, about: payload)
        }
    }

    /// Words from a notification, to the chat it is about. They wait in the outbox from the first moment, which is on disk
    /// (iOS can end the app while it is still connecting), and go from there like any message that waited.
    private func sayInChat(_ text: String, project: String, task: String?, about payload: Push.Payload) async -> Bool {
        let mac = payload.mac ?? stateMac
        stuck = nil
        let raw = OfflineOutboxItem(id: UUID().uuidString, projectId: project, taskId: task, text: text, createdAt: Date().timeIntervalSince1970 * 1000, unplaced: task == nil ? nil : true)
        // In the chat they belong to, where you can see and take back what waits, when the phone knows which that is.
        let item = mac == stateMac ? place(raw) ?? raw : raw
        let id = item.id
        ends[id] = .some(nil)
        enqueueOffline(projectId: item.projectId, taskId: item.taskId, text: item.text, id: id, threadId: item.threadId, groupId: item.groupId, unplaced: item.unplaced == true, mac: mac)
        connect()
        // iOS gives about 30 seconds, and something should be said before they are over.
        let start = Date()
        var next = start
        while let waiting = outbox.first(where: { $0.id == id }) {
            let now = Date()
            if now.timeIntervalSince(start) > (reach == .live ? 25 : 15) { break }
            if reach == .live, api != nil {
                if !flushingOutbox, now >= next, here(waiting) {
                    next = now.addingTimeInterval(5)
                    Task { await flushOutbox() }
                }
            }
            // The phone talks to your other computer. Not before it has connected, which can find that it is this one.
            if reach != .connecting, !here(waiting), now.timeIntervalSince(start) > 1 { break }
            try? await Task.sleep(for: .milliseconds(200))
        }
        switch ends.removeValue(forKey: id) ?? nil {
        case .sent?:
            // What you wait for now (LockWork).
            lastAsked = task.map { id in self.task(id)?.threadId.map { "thread:" + $0 } ?? "task:" + id } ?? "lead:" + project
            return true
        case .back(let why)?:
            notice = nil
            AppDelegate.tell("Couldn't send", why, about: payload, in: place.id)
        case nil:
            // Taken back by you meanwhile, or signed out: nothing waits.
            guard let left = outbox.first(where: { $0.id == id }) else { return false }
            let name = relay.macs.first { $0.id == left.mac }?.name ?? macName
            let why = !here(left) ? "This is for \(name). Your words are kept here and go when you switch to it."
                : reach != .live ? "Can't reach \(name). Your words are kept here and go when it's back."
                : (stuck.map { $0 + " " } ?? "") + "Your words are kept here and go later."
            AppDelegate.tell("Not sent yet", why, about: payload, in: place.id)
        }
        return false
    }

    /// How words said from a notification ended (sayInChat). Only theirs are written down.
    private enum End { case sent, back(String) }
    @ObservationIgnored private var ends: [String: End?] = [:]
    /// Why the last message that waited didn't go, with the Mac there.
    @ObservationIgnored private var stuck: String?

    /// When the Mac last said how things are, and which computer what is shown came from.
    @ObservationIgnored private var saidAt = Date.distantPast
    @ObservationIgnored private var stateMac: String?

    /// Asks the Mac for its state. True when it came: what is shown can be from before the app was last put away, or
    /// from your other computer, which you picked meanwhile.
    private func askState(_ mac: String) async -> Bool {
        let was = Date()
        await loads.run()
        return saidAt >= was && stateMac == mac && macId == mac
    }

    /// Where words said from a notification go: they only know their task, which can be a hidden part of a group's thread
    /// or all of a plain crew member's chat. Nil while the phone doesn't know that task.
    private func place(_ item: OfflineOutboxItem) -> OfflineOutboxItem? {
        guard item.unplaced == true, let id = item.taskId else { return item }
        guard let t = task(id), let p = project(t.projectId) else { return nil }
        var out = item
        out.unplaced = nil
        if let th = t.threadId.flatMap({ thread($0) }) {
            return OfflineOutboxItem(id: item.id, projectId: th.groupId, text: Groups.stepMessage(p.name, item.text), createdAt: item.createdAt, threadId: th.id, groupId: th.groupId, mac: item.mac)
        }
        if CrewChat.plainTask(t, p) { out.taskId = nil }
        return out
    }

    /// They show in their chat as soon as the phone knows which that is, also while the Mac sleeps.
    private func placeWaiting() {
        var changed = false
        for (i, item) in outbox.enumerated() where item.unplaced == true && item.mac == stateMac {
            guard let now = place(item) else { continue }
            outbox[i] = now
            changed = true
        }
        if changed { saveOutbox() }
    }

    /// The same as it is about to go, asking the Mac when the phone doesn't know. Nil: not known yet, or given back.
    private func placed(_ waiting: OfflineOutboxItem, _ mac: String) async -> OfflineOutboxItem? {
        guard waiting.unplaced == true else { return waiting }
        var item = waiting
        var out = stateMac == mac ? place(item) : nil
        if out == nil {
            guard await askState(mac) else { return nil }
            // You may have changed it meanwhile, or taken it out of the outbox.
            guard let now = outbox.first(where: { $0.id == item.id }) else { return nil }
            item = now
            out = place(item)
        }
        guard let out else {
            giveBack(item)
            return nil
        }
        if let i = outbox.firstIndex(where: { $0.id == item.id }) {
            outbox[i] = out
            saveOutbox()
        }
        return out
    }

    /// Whether the chat it is for is still there.
    private func there(_ item: OfflineOutboxItem) -> Bool {
        if let id = item.threadId { return thread(id) != nil }
        if let id = item.groupId { return group(id) != nil }
        if let id = item.taskId { return task(id) != nil }
        return project(item.projectId) != nil
    }

    /// Whether it is for the computer the phone talks to now, or for none that is still on the account.
    private func here(_ item: OfflineOutboxItem) -> Bool {
        guard let its = item.mac, its != macId else { return true }
        #if DEBUG
        if MacAPI.fake != nil { return !Self.fakeOthers.contains(its) }
        #endif
        return !relay.macs.contains { $0.id == its }
    }

    /// Its chat is gone, as the Mac has just said: out of the outbox, and the words go in the message box of whose chat it
    /// was. With that one gone too they are kept all the same, and said in full.
    private func giveBack(_ item: OfflineOutboxItem) {
        outbox.removeAll { $0.id == item.id }
        saveOutbox()
        let box = item.groupId.map { "g:" + $0 } ?? "p:" + item.projectId
        let left = drafts[box] ?? ""
        let who = item.groupId.flatMap { group($0)?.name } ?? project(item.projectId)?.name
        // Before what you are writing there now. With nowhere to write, all of it in the order you wrote it, to copy.
        drafts[box] = (who == nil ? [left, item.text] : [item.text, left]).filter { !$0.isEmpty }.joined(separator: "\n")
        let why = who.map { "That chat is gone. What you wrote is in \($0)'s message box." }
        if ends[item.id] != nil { ends[item.id] = .some(.back(why ?? "That chat is gone, so this wasn't sent: “\(item.text)”")) }
        let words = item.text.count > 40 ? item.text.prefix(40) + "…" : item.text
        say(Notice(text: why ?? "That chat is gone, so this wasn't sent: “\(words)”", kind: .error, copy: why == nil ? drafts[box] : nil))
    }

    /// One call from a notification's button. Returns why it failed, in words for a notification, or nil when it worked.
    private func remote(_ work: (MacAPI) async throws -> Void) async -> String? {
        guard let api = await waitUntilLive() else { return "Can't reach \(macName). Open the app to try again." }
        do {
            try await work(api)
            return nil
        } catch {
            return MacAPI.why(error)
        }
    }

    // MARK: Actions

    /// Copies text and says so: Copy in a menu gave no sign it worked (P25).
    func copy(_ text: String?, said: String = "Copied") {
        guard let text, !text.isEmpty else { return }
        UIPasteboard.general.string = text
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        notice = said
    }

    /// Runs one call to the Mac and shows why if it failed. Returns whether it worked.
    @discardableResult
    func run(_ work: (MacAPI) async throws -> Void) async -> Bool {
        let (ok, why) = await attempt(work)
        if let why { fail(why) }
        return ok
    }

    /// The same, saying nothing: a message that couldn't go may be kept to go later, and then nothing has failed.
    private func attempt(_ work: (MacAPI) async throws -> Void) async -> (ok: Bool, why: String?) {
        guard let api else { return (false, nil) }
        do {
            try await work(api)
            return (true, nil)
        } catch {
            return (false, why(error))
        }
    }

    /// Whether an answer to this question is on its way, and which one. Set the moment you tap, so the button turns
    /// into a spinner at once, and kept until the question leaves the Mac's state: a second tap can't hit
    /// "already answered". Only a failed send gives the buttons back.
    func sendingAnswer(_ questionId: String) -> String? {
        guard let p = answering[questionId] else { return nil }
        return Date().timeIntervalSince(p.at) < PendingAnswers.staleAfter ? p.answer : nil
    }

    @discardableResult
    func answer(_ task: AgentTask, _ answer: String) async -> Bool {
        guard let q = task.question, sendingAnswer(q.id) == nil else { return false }
        answering[q.id] = (answer, Date())
        guard let api else {
            answering[q.id] = nil
            return false
        }
        do {
            try await api.send("POST", "/api/tasks/\(task.id)/answer", body: ["questionId": q.id, "answer": answer])
        } catch {
            // The first tap already got there: that's what you wanted, so it isn't a failure.
            if PendingAnswers.alreadyAnswered(error) { return true }
            answering[q.id] = nil
            fail(why(error))
            return false
        }
        // In case the question somehow never leaves the state, give the buttons back after a while.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(PendingAnswers.staleAfter + 0.1))
            guard let self, let p = self.answering[q.id], Date().timeIntervalSince(p.at) >= PendingAnswers.staleAfter else { return }
            self.answering[q.id] = nil
        }
        return true
    }

    /// Keeps a half-filled form on the Mac, so the Mac shows the same draft, and on the phone only until the Mac has
    /// it (FormDrafts), so nothing is lost while the Mac sleeps. Once the Mac took it the Mac's copy is the one: kept
    /// here too, it went again on every reconnect over what was filled in on the Mac since. Quiet on failure: the
    /// next change, or the Mac coming back, tries again.
    func saveForm(_ messageId: String, draft: [String: FormDraftAnswer], step: Int) async {
        var kept = FormDrafts.get(messageId, place.defaults) ?? FormDrafts.Kept(draft: draft, step: step)
        kept.draft = draft
        kept.step = step
        FormDrafts.set(messageId, kept, place.defaults)
        guard let api else { return }
        guard (try? await api.send("POST", "/api/forms/\(messageId)/draft", body: ["draft": draft.mapValues(\.json), "step": step])) != nil else { return }
        // Only if nothing newer was kept meanwhile (a later change, or Send while it went).
        if let now = FormDrafts.get(messageId, place.defaults), now.draft == draft, now.step == step, !now.send { FormDrafts.set(messageId, nil, place.defaults) }
    }

    /// Sends a form: the agent's next turn starts with the answers. With the Mac out of reach the answers wait on the
    /// phone and go when it is back (sendKeptForms); that counts as done here.
    @discardableResult
    func sendForm(_ messageId: String, draft: [String: FormDraftAnswer]) async -> Bool {
        if reach != .live {
            FormDrafts.set(messageId, FormDrafts.Kept(draft: draft, step: FormDrafts.get(messageId, place.defaults)?.step ?? 0, send: true), place.defaults)
            notice = "Saved on this iPhone. Your answers go when \(macName) is back."
            return true
        }
        let ok = await run { try await $0.send("POST", "/api/forms/\(messageId)/answer", body: ["draft": draft.mapValues(\.json)]) }
        if ok { FormDrafts.set(messageId, nil, place.defaults) }
        return ok
    }

    @ObservationIgnored private var sendingKeptForms = false

    /// A state fresh from the Mac is in: form answers kept on the phone can be checked against it and go.
    private func freshState(_ mac: String) {
        saidAt = Date()
        stateMac = mac
        placeWaiting()
        guard !FormDrafts.none(place.defaults), !sendingKeptForms else { return }
        Task { await sendKeptForms() }
    }

    /// The Mac is back: answers sent while it was away go now, drafts kept here go to it as drafts. Only against a
    /// state fresh from the Mac: with none yet (or only the copy kept on the phone) nothing is sent or thrown away.
    func sendKeptForms() async {
        guard reach == .live, loaded, keptAt == nil, !sendingKeptForms, let api else { return }
        sendingKeptForms = true
        defer { sendingKeptForms = false }
        for (id, kept) in FormDrafts.all(place.defaults) {
            // Gone from the Mac, or answered or withdrawn there: the Mac would take these as a second answer.
            guard let f = form(id)?.form, f.status == "open" else { FormDrafts.set(id, nil, place.defaults); continue }
            let path = kept.send ? "/api/forms/\(id)/answer" : "/api/forms/\(id)/draft"
            var body: [String: Any] = ["draft": kept.draft.mapValues(\.json)]
            if !kept.send { body["step"] = kept.step }
            do {
                try await api.send("POST", path, body: body)
                FormDrafts.set(id, nil, place.defaults)
            } catch let e as APIError where (400..<500).contains(e.status) {
                // The Mac said no to these (the form changed, say): sending them again won't change that.
                FormDrafts.set(id, nil, place.defaults)
            } catch {
                // Out of reach again: they wait for next time.
            }
        }
    }

    /// The newest version of an artifact in its chat: the latest artifact there with the same title.
    func newestVersion(of m: Message) -> Message {
        // An App's newer version can come from any of its bot's chats.
        if Apps.isApp(m) { return Apps.newest(of: m, in: snap.messages) ?? m }
        return snap.messages.last { $0.role == "artifact" && $0.projectId == m.projectId && $0.taskId == m.taskId && $0.text == m.text && $0.at >= m.at } ?? m
    }

    /// Sends your words about an artifact (with any notes) to the chat it came from: its task, or the lead.
    @discardableResult
    func message(about m: Message, _ text: String) async -> Bool {
        if let id = m.taskId, !id.isEmpty {
            guard let task = snap.tasks.first(where: { $0.id == id }) else { fail("That task is gone."); return false }
            // A bot's part of a group thread is hidden: say it in the thread, to that bot.
            if let thId = task.threadId, let th = thread(thId) {
                return await reply(in: th, Groups.stepMessage(project(task.projectId)?.name ?? "", text))
            }
            return await message(task: task, text)
        }
        guard let project = snap.projects.first(where: { $0.id == m.projectId }) else { fail("That chat is gone."); return false }
        return await message(project: project, text)
    }

    @discardableResult
    func message(project: Project, _ text: String, files: [Attachment] = [], mode: String? = nil, idempotencyKey: String? = nil) async -> Bool {
        lastAsked = "lead:" + project.id
        // One key for this message wherever it goes: if the connection drops mid-send and it falls back to the outbox,
        // the Mac takes it once even when the first try got there too. From the box, the key it was kept under.
        let key = idempotencyKey ?? sendKeys.removeValue(forKey: "p:" + project.id) ?? UUID().uuidString
        let mac = stateMac
        if reach != .live, files.isEmpty, mode == nil {
            enqueueOffline(projectId: project.id, taskId: nil, text: text, id: key, mac: mac)
            return true
        }
        var body: [String: Any] = ["text": text, "attachments": files.map(\.json), "idempotencyKey": key]
        if let mode { body["mode"] = mode }
        let (ok, why) = await attempt { try await $0.send("POST", "/api/projects/\(project.id)/messages", body: body) }
        if !ok, reach != .live, files.isEmpty, mode == nil {
            enqueueOffline(projectId: project.id, taskId: nil, text: text, id: key, mac: mac)
            return true
        }
        if let why { fail(why) }
        return ok
    }

    @discardableResult
    func message(task: AgentTask, _ text: String, files: [Attachment] = [], mode: String? = nil, idempotencyKey: String? = nil) async -> Bool {
        lastAsked = "task:" + task.id
        let key = idempotencyKey ?? sendKeys.removeValue(forKey: "t:" + task.id) ?? UUID().uuidString
        let mac = stateMac
        if reach != .live, files.isEmpty, mode == nil {
            enqueueOffline(projectId: task.projectId, taskId: task.id, text: text, id: key, mac: mac)
            return true
        }
        var body: [String: Any] = ["text": text, "attachments": files.map(\.json), "idempotencyKey": key]
        if let mode { body["mode"] = mode }
        let (ok, why) = await attempt { try await $0.send("POST", "/api/tasks/\(task.id)/messages", body: body) }
        if !ok, reach != .live, files.isEmpty, mode == nil {
            enqueueOffline(projectId: task.projectId, taskId: task.id, text: text, id: key, mac: mac)
            return true
        }
        if let why { fail(why) }
        return ok
    }

    // MARK: Pull requests

    /// When the phone last asked the Mac to check pull requests.
    @ObservationIgnored private var prsCheckedAt: Date?
    nonisolated static let prsCheckEvery: TimeInterval = 60

    /// Whether it's time to ask again: at most once a minute.
    nonisolated static func checksPRs(last: Date?, now: Date = Date()) -> Bool {
        last.map { now.timeIntervalSince($0) >= prsCheckEvery } ?? true
    }

    /// Asks the Mac to check open pull requests on GitHub or Bitbucket now, so checks and merged state aren't stale
    /// (the Mac asks the phone to call this). On opening a task or its pull requests, at most once a minute; quiet.
    func refreshPRs() {
        guard reach == .live, let api, Self.checksPRs(last: prsCheckedAt) else { return }
        prsCheckedAt = Date()
        Task { try? await api.send("POST", "/api/prs/refresh") }
    }

    // MARK: Routines

    /// Each crew member's routines as the Mac last listed them, by its id, kept on the phone: with the Mac out of
    /// reach the list still shows, and its switches wait.
    var routines: [String: [Routine]] = [:] {
        didSet { Self.saveRoutines(routines, place.defaults) }
    }
    nonisolated static let routinesKey = "surfers.routines"
    /// Crew members whose list didn't load the last time it was asked for.
    var routinesFailed: Set<String> = []
    /// The Mac's app is older than routines (no such route): the list says so once, not as an error.
    var routinesMissing = false
    /// A switch or Run now on its way, by routine id: its controls wait until the Mac answers.
    var routineBusy: Set<String> = []

    nonisolated static func loadRoutines(_ defaults: UserDefaults = .standard) -> [String: [Routine]] {
        guard let data = defaults.data(forKey: routinesKey) else { return [:] }
        return (try? JSONDecoder().decode([String: [Routine]].self, from: data)) ?? [:]
    }

    nonisolated static func saveRoutines(_ all: [String: [Routine]], _ defaults: UserDefaults = .standard) {
        if all.isEmpty { defaults.removeObject(forKey: routinesKey); return }
        if let data = try? JSONEncoder().encode(all) { defaults.set(data, forKey: routinesKey) }
    }

    /// Asks the Mac for a crew member's routines. Quiet: a list that doesn't come keeps the last one.
    func loadRoutines(of projectId: String) async {
        guard reach == .live, let api else { return }
        do {
            let list = try await api.get("/api/routines?" + MacAPI.query(["projectId": projectId]), as: Lossy<Routine>.self).items
            routinesFailed.remove(projectId)
            if routinesMissing { routinesMissing = false }
            if routines[projectId] != list { routines[projectId] = list }
        } catch let e as APIError where e.status == 404 {
            routinesFailed.remove(projectId)
            if !routinesMissing { routinesMissing = true }
        } catch {
            routinesFailed.insert(projectId)
        }
    }

    /// Turns a routine on or off. It shows the change once the Mac took it.
    @discardableResult
    func setRoutine(_ r: Routine, enabled: Bool) async -> Bool {
        guard reach == .live, !routineBusy.contains(r.id) else { return false }
        routineBusy.insert(r.id)
        defer { routineBusy.remove(r.id) }
        let ok = await run { try await $0.send("PATCH", "/api/routines/\(r.id)", body: ["enabled": enabled]) }
        if ok {
            if var list = routines[r.projectId], let at = list.firstIndex(where: { $0.id == r.id }) {
                list[at].enabled = enabled
                if enabled { list[at].pausedReason = nil }
                routines[r.projectId] = list
            }
            await loadRoutines(of: r.projectId)
        }
        return ok
    }

    /// Runs a routine now. Returns the task it started.
    func runRoutine(_ r: Routine) async -> String? {
        guard reach == .live, !routineBusy.contains(r.id), let api else { return nil }
        struct Started: Decodable { let id: String }
        routineBusy.insert(r.id)
        defer { routineBusy.remove(r.id) }
        do {
            // Patient: the Mac may make the task's worktree first. A timeout then a second tap ran it twice.
            let task: Started = try await api.call("POST", "/api/routines/\(r.id)/run", body: [:], patient: true)
            await loadRoutines(of: r.projectId)
            return task.id
        } catch {
            fail(why(error))
            return nil
        }
    }

    // MARK: Offers you tap (TapButton.swift)

    private var tapHold = TapHold()
    @ObservationIgnored private var tapsWaiting: [String: Tap] = [:]
    /// Where the pressed button of a chat is on the screen, for its message to slide in from.
    @ObservationIgnored var tapFrame: [String: CGRect] = [:]
    /// The rows of `sending` that came from a tap, with where the button was.
    private(set) var tapRows: [String: CGRect] = [:]
    /// Chats where a tapped message just landed: it says Sent for a moment.
    private(set) var tapSent: Set<String> = []
    /// What the crew was last asked about a pull request, by its id, until its task is done with it.
    private(set) var prAsked: [String: String] = [:]

    /// When this offer was pressed, while it waits out its two seconds.
    func tapAt(_ chat: String, _ label: String) -> Date? { tapHold.at(chat, label) }

    /// The same for one button: only the one that was pressed fills and has Undo.
    func tapAt(_ chat: String, _ label: String, by: UUID) -> Date? { tapHold.at(chat, label, by: by) }
    func tapFree(_ chat: String, _ label: String) -> Bool { tapHold.free(chat, label) }
    func claimTap(_ chat: String, _ label: String, by: UUID) { if tapHold.free(chat, label) { tapHold.claim(chat, label, by: by) } }
    func releaseTap(_ chat: String, by: UUID) { if tapHold.held[chat]?.by == by { tapHold.release(chat, by: by) } }

    /// Presses an offer: it waits two seconds with Undo, then goes once. In place of another one of its chat that waits.
    func tap(_ t: Tap) {
        guard picking(in: t.chat) == nil else { return }
        let now = Date()
        guard tapHold.begin(t.chat, t.label, now: now) else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        tapsWaiting[t.chat] = t
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(TapHold.seconds))
            self?.sendTap(t.chat, at: now)
        }
    }

    /// Undo: nothing was sent.
    func undoTap(_ chat: String) {
        tapHold.end(chat)
        tapsWaiting[chat] = nil
        tapFrame[chat] = nil
    }

    /// The app is about to leave the screen: what still waits goes now, rather than when you come back.
    func flushTaps() {
        for (chat, h) in tapHold.held { sendTap(chat, at: h.at) }
    }

    /// An offer whose key starts like this waits in the Mac's queue or in the outbox: it stands there, so not under the reply too.
    func tapWaits(_ key: String) -> Bool {
        live.queued.contains { $0.idempotencyKey?.hasPrefix(key) == true } || outbox.contains { $0.id.hasPrefix(key) }
    }

    /// The id of your newest message in a task's chat ("t:" key) or a thread ("th:" key), for an offer's key.
    func lastOfYours(in chat: String) -> String? {
        let id = String(chat.drop { $0 != ":" }.dropFirst())
        let thread = chat.hasPrefix("th:")
        return snap.messages.last { $0.role == "user" && (thread ? $0.threadId == id : $0.taskId == id) }?.id
    }

    private func sendTap(_ chat: String, at: Date) {
        guard tapHold.end(chat, at: at), let t = tapsWaiting.removeValue(forKey: chat) else { return }
        let frame = tapFrame.removeValue(forKey: chat)
        if t.stale?() == true {
            notice = "That suggestion is out of date, so nothing was sent"
            return
        }
        guard picks.begin(t.label, in: chat) else { return }
        // While the crew member works it lands in the queue above the box, and one about a pull request in a chat you
        // aren't looking at: neither shows as a message here.
        let id = String(chat.drop { $0 != ":" }.dropFirst())
        let busy = chat.hasPrefix("p:") ? project(id)?.leadBusy == true : chat.hasPrefix("t:") ? task(id)?.busy == true : false
        let row = busy || chat.hasPrefix("pr:") ? nil : beginSending(t.shown ?? t.label, files: [], in: chat)
        if let row { tapRows[row] = frame ?? .null }
        Task { @MainActor in
            let ok = await t.send(t.key)
            if ok {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                if chat.hasPrefix("pr:") { prAsked[id] = t.label }
                if let row { await sent(row) } else { await load() }
                if row != nil, !outbox.contains(where: { $0.id == t.key }) {
                    tapSent.insert(chat)
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.6))
                        tapSent.remove(chat)
                    }
                }
            } else if let row {
                notSent(row)
            }
            if let row { tapRows[row] = nil }
            picks.end(in: chat)
        }
    }

    // MARK: Showing what you send at once

    /// A message on its way to the Mac, shown in its chat at once with one tick (P08). Before, it showed only after
    /// the Mac answered the send and then sent the chat again: two trips over the relay before you saw your words.
    struct Sending: Identifiable, Equatable {
        let id: String
        /// The chat's draft key: "p:<bot>", "t:<task>", "th:<thread>" or "g:<group>".
        let key: String
        /// Drawn as your message would be once the Mac has it.
        let message: Message
        /// How many of your messages with these words its chat must hold before this one is the Mac's too: those
        /// there when it was sent, and the same words still on their way before it.
        var after = 0
        var words: String { message.text.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    private(set) var sending: [Sending] = []

    /// What is on its way in one chat.
    func sending(in key: String) -> [Sending] { sending.filter { $0.key == key } }

    /// Shows a message as on its way. Nil while the Mac can't be reached: the message then waits in the outbox,
    /// which shows it already.
    func beginSending(_ text: String, files: [Attachment], in key: String) -> String? {
        guard reach == .live else { return nil }
        let id = "sending-" + UUID().uuidString
        let rest = String(key.drop { $0 != ":" }.dropFirst())
        let owner = key.hasPrefix("t:") ? task(rest)?.projectId : key.hasPrefix("th:") ? thread(rest)?.groupId : nil
        guard let m = Self.sendingMessage(id: id, text, files: files, in: key, owner: owner) else { return nil }
        var row = Sending(id: id, key: key, message: m)
        row.after = Self.mine(index.last.map { Self.messages(of: key, in: snap, $0) } ?? snap.messages, in: key, words: row.words) + sending.filter { $0.key == key && $0.words == row.words }.count
        sending.append(row)
        return id
    }

    /// Your messages with these words in one chat ("p:", "t:", "th:" or "g:" key).
    nonisolated static func mine(_ messages: [Message], in key: String, words: String) -> Int {
        let rest = String(key.drop { $0 != ":" }.dropFirst())
        let kind = String(key.prefix { $0 != ":" })
        var n = 0
        for m in messages where m.role == "user" {
            let here: Bool
            switch kind {
            case "p": here = m.projectId == rest && (m.taskId ?? "").isEmpty && m.threadId == nil
            case "t": here = m.taskId == rest
            case "th": here = m.threadId == rest
            default: here = (m.groupId ?? m.projectId) == rest
            }
            if here, said(m.text, words) { n += 1 }
        }
        return n
    }

    /// Whether a message's text, trimmed, is these words. Told from the lengths and the ends first: trimming every
    /// message of yours in a long chat, on each update while one was on its way, held the main thread.
    nonisolated static func said(_ text: String, _ words: String) -> Bool {
        let a = text.utf8.count, b = words.utf8.count
        if a == b { return text == words }
        guard a > b, let first = text.unicodeScalars.first, let last = text.unicodeScalars.last else { return false }
        let space = CharacterSet.whitespacesAndNewlines
        guard space.contains(first) || space.contains(last) else { return false }
        return text.trimmingCharacters(in: space) == words
    }

    /// The messages one chat's key can hold ("p:", "t:", "th:"), from the index: far fewer than every message there
    /// is. A group's key ("g:") has no list of its own, so everything is looked through, as before.
    nonisolated static func messages(of key: String, in state: Snapshot, _ computed: StateIndex.Computed) -> [Message] {
        let rest = String(key.drop { $0 != ":" }.dropFirst())
        switch String(key.prefix { $0 != ":" }) {
        case "p", "t": return computed.chatMessages[key] ?? []
        case "th": return computed.threads[rest]?.messages ?? []
        default: return state.messages
        }
    }

    /// A state from the Mac holds your message: its "sending" row goes in the same update, so the message never
    /// shows twice. Before, the row waited for the send's own fetch, and every update meanwhile showed both (P08).
    private func dropArrived(_ state: Snapshot, _ computed: StateIndex.Computed) {
        var counts: [String: Int] = [:]
        var arrived: Set<String> = []
        for s in sending {
            let k = s.key + "\u{1}" + s.words
            let n = counts[k] ?? Self.mine(Self.messages(of: s.key, in: state, computed), in: s.key, words: s.words)
            counts[k] = n
            if n > s.after { arrived.insert(s.id) }
        }
        if !arrived.isEmpty { sending.removeAll { arrived.contains($0.id) } }
    }

    /// Your message as the chat will draw it once the Mac has it. `owner`: a task's bot, or a thread's group.
    nonisolated static func sendingMessage(id: String, _ text: String, files: [Attachment], in key: String, owner: String?) -> Message? {
        var raw: [String: Any] = ["id": id, "role": "user", "text": text, "at": Date().timeIntervalSince1970 * 1000,
                                  "attachments": files.map(\.json)]
        let rest = String(key.drop { $0 != ":" }.dropFirst())
        switch String(key.prefix { $0 != ":" }) {
        case "p": raw["projectId"] = rest
        case "t": raw["projectId"] = owner ?? ""; raw["taskId"] = rest
        case "th": raw["projectId"] = owner ?? ""; raw["groupId"] = owner ?? ""; raw["threadId"] = rest
        default: raw["projectId"] = rest; raw["groupId"] = rest
        }
        guard let data = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        return try? JSONDecoder().decode(Message.self, from: data)
    }

    /// The Mac took it: shown until the chat it is in has come back with it, so it never blinks out and back.
    func sent(_ id: String) async {
        guard let s = sending.first(where: { $0.id == id }) else { return }
        // It went to the outbox after all (the Mac went away meanwhile): the outbox shows it.
        if !outbox.contains(where: { $0.text == s.message.text.trimmingCharacters(in: .whitespacesAndNewlines) }) {
            await load()
        }
        sending.removeAll { $0.id == id }
    }

    // MARK: Picks on their way

    /// The choice or Next chip you tapped in each chat, until the chat shows it went (PickLock).
    private var picks = PickLock()

    /// The pick on its way in a chat ("p:", "t:" or "th:" key): its row shows a spinner and its card takes no more taps.
    func picking(in key: String) -> String? { picks.pick(in: key) }

    /// A tapped choice, Next chip or Continue: sent like a typed message. It shows in the chat at once as on its way
    /// (beginSending), and its card is locked until the chat has it, so a second tap can't send it again. A send that
    /// failed gives the card back at once (the notice says why). `shown`: the words the chat shows, when they differ
    /// from the option's own (in a thread: "@Name the option").
    func pick(_ text: String, in key: String, shown: String? = nil, send: @escaping @MainActor () async -> Bool) {
        guard picks.begin(text, in: key) else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        let row = beginSending(shown ?? text, files: [], in: key)
        Task { @MainActor in
            let ok = await send()
            if ok {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                if let row {
                    await sent(row)
                } else {
                    // Waiting in the outbox (the Mac is out of reach): the chat won't show it yet, so the card stays
                    // locked for a while, as an answered question does.
                    try? await Task.sleep(for: .seconds(PendingAnswers.staleAfter))
                }
            } else if let row {
                notSent(row)
            }
            picks.end(in: key)
        }
    }

    // MARK: A send the app might not live through

    /// A message the box let go of before the Mac had it, kept on disk until the send ends: if iOS kills the app
    /// meanwhile, it isn't lost. Next launch it goes in the outbox, with the same idempotency key so the Mac takes it
    /// once even if the first try got there; in a group or thread, where an older Mac could take it twice, it goes back
    /// in the box.
    struct InFlight: Codable, Equatable {
        let id: String
        let draftKey: String
        let text: String
        /// The bot a task belongs to, for its outbox row.
        var projectId: String?
        /// The computer it was going to.
        var mac: String?
    }

    nonisolated static let inFlightKey = "surfers.inFlight"
    /// The idempotency key the next send from a box uses, by draft key: the one its InFlight was kept under.
    @ObservationIgnored private var sendKeys: [String: String] = [:]

    nonisolated static func loadInFlight(_ defaults: UserDefaults = .standard) -> [InFlight] {
        guard let data = defaults.data(forKey: inFlightKey) else { return [] }
        return (try? JSONDecoder().decode([InFlight].self, from: data)) ?? []
    }

    nonisolated static func saveInFlight(_ all: [InFlight], _ defaults: UserDefaults = .standard) {
        if all.isEmpty { defaults.removeObject(forKey: inFlightKey); return }
        if let data = try? JSONEncoder().encode(all) { defaults.set(data, forKey: inFlightKey) }
    }

    /// Keeps a message on disk before the box clears. Returns its id, which is also the send's idempotency key.
    func hold(_ text: String, in draftKey: String) -> String? {
        let defaults = place.defaults
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return nil }
        let id = UUID().uuidString
        let rest = String(draftKey.drop { $0 != ":" }.dropFirst())
        let owner = draftKey.hasPrefix("t:") ? task(rest)?.projectId : draftKey.hasPrefix("p:") ? rest : nil
        Self.saveInFlight(Self.loadInFlight(defaults) + [InFlight(id: id, draftKey: draftKey, text: clean, projectId: owner, mac: stateMac)], defaults)
        sendKeys[draftKey] = id
        return id
    }

    /// The send ended, either way: what it held is the Mac's now, or back in the box.
    func release(_ id: String?) {
        guard let id else { return }
        let defaults = place.defaults
        Self.saveInFlight(Self.loadInFlight(defaults).filter { $0.id != id }, defaults)
        for (k, v) in sendKeys where v == id { sendKeys[k] = nil }
    }

    /// At launch: sends cut short by the app being killed go to the outbox, or back in their box.
    func recoverInFlight() {
        let defaults = place.defaults
        let left = Self.loadInFlight(defaults)
        guard !left.isEmpty else { return }
        for h in left {
            let rest = String(h.draftKey.drop { $0 != ":" }.dropFirst())
            if h.draftKey.hasPrefix("p:") {
                enqueueOffline(projectId: rest, taskId: nil, text: h.text, id: h.id, mac: h.mac)
            } else if h.draftKey.hasPrefix("t:"), let owner = h.projectId {
                enqueueOffline(projectId: owner, taskId: rest, text: h.text, id: h.id, mac: h.mac)
            } else {
                let now = drafts[h.draftKey] ?? ""
                if !now.contains(h.text) { drafts[h.draftKey] = now.isEmpty ? h.text : h.text + "\n" + now }
            }
        }
        Self.saveInFlight([], defaults)
    }

    /// It didn't go: taken away (the words go back in the box). The same words sent after it wait for one fewer.
    func notSent(_ id: String) {
        guard let at = sending.firstIndex(where: { $0.id == id }) else { return }
        let gone = sending.remove(at: at)
        for i in sending.indices[at...] where sending[i].key == gone.key && sending[i].words == gone.words {
            sending[i].after = max(0, sending[i].after - 1)
        }
    }

    // MARK: Offline outbox & Run later

    private static func loadOutbox(_ defaults: UserDefaults) -> [OfflineOutboxItem] {
        guard let data = defaults.data(forKey: outboxKey) else { return [] }
        return (try? JSONDecoder().decode([OfflineOutboxItem].self, from: data)) ?? []
    }

    private func saveOutbox() {
        if let data = try? JSONEncoder().encode(outbox) {
            place.defaults.set(data, forKey: Self.outboxKey)
        }
    }

    func outboxItems(projectId: String, taskId: String? = nil) -> [OfflineOutboxItem] {
        outbox.filter { $0.projectId == projectId && $0.taskId == taskId && $0.groupId == nil }
    }

    /// What waits for the Mac in one chat ("p:", "t:", "th:" or "g:" key), in the order it goes.
    func waiting(in key: String) -> [OfflineOutboxItem] {
        guard !outbox.isEmpty else { return [] }
        return outbox.filter { $0.key == key && !outboxGoing.contains($0.id) }
    }

    /// `id`: the send's idempotency key when it was already tried, so the Mac takes it once.
    func enqueueOffline(projectId: String, taskId: String?, text: String, id: String = UUID().uuidString, threadId: String? = nil, groupId: String? = nil, models: [String: ModelPick] = [:], unplaced: Bool = false, mac: String? = nil) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, !outbox.contains(where: { $0.id == id }) else { return }
        let item = OfflineOutboxItem(id: id, projectId: projectId, taskId: taskId, text: clean, createdAt: Date().timeIntervalSince1970 * 1000, threadId: threadId, groupId: groupId, models: models.isEmpty ? nil : models, unplaced: unplaced ? true : nil, mac: mac ?? stateMac)
        Motion.flows { outbox.append(item) }
        saveOutbox()
    }

    func editOutbox(_ id: String, text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, let i = outbox.firstIndex(where: { $0.id == id }) else { return }
        outbox[i].text = clean
        refused.remove(id)
        saveOutbox()
        Task { await flushOutbox() }
    }

    func cancelOutbox(_ id: String) {
        outbox.removeAll { $0.id == id }
        saveOutbox()
        // It may have held up the ones after it.
        if refused.remove(id) != nil { Task { await flushOutbox() } }
    }

    /// Undo on a message taken out of the outbox: back where it was, to go when the Mac wakes.
    func restoreOutbox(_ item: OfflineOutboxItem, at index: Int?) {
        guard !outbox.contains(where: { $0.id == item.id }) else { return }
        outbox.insert(item, at: min(index ?? outbox.count, outbox.count))
        saveOutbox()
        Task { await flushOutbox() }
    }

    /// Undo on a message taken out of the Mac's queue: queued again as it was. One that waited for a time, a task or
    /// Resume is scheduled again; one that waited behind the running turn goes as a message, which queues the same way.
    @discardableResult
    func requeue(_ q: QueuedPrompt) async -> Bool {
        let files = q.attachments ?? []
        let kind = q.paused == true ? "paused" : q.kind
        if ["scheduled", "after_task", "paused"].contains(kind) {
            return await schedulePrompt(projectId: q.projectId, taskId: q.taskId, text: q.text, files: files, kind: kind, runAt: q.runAt, afterTaskId: q.afterTaskId)
        }
        if let id = q.taskId {
            guard let t = task(id) else { fail("That task is gone."); return false }
            return await message(task: t, q.text, files: files)
        }
        guard let p = project(q.projectId) else { fail("That chat is gone."); return false }
        return await message(project: p, q.text, files: files)
    }

    /// The waiting message you are changing. It doesn't go with its old words meanwhile.
    @ObservationIgnored private var changing: String?

    func change(waiting id: String?) {
        guard changing != id else { return }
        changing = id
        if id == nil { Task { await flushOutbox() } }
    }

    /// What the Mac said no to. It stays in its chat, where you can change it or take it back.
    @ObservationIgnored private var refused: Set<String> = []
    /// Asked for while one was running: what came since, or another computer's.
    @ObservationIgnored private var flushAgain = false

    /// Sends what waits for this computer, in order, using each item's UUID as idempotencyKey. Out of reach, everything
    /// waits. One it says no to keeps what you wrote after it in that chat waiting, and the other chats' go on.
    func flushOutbox() async {
        guard !flushingOutbox else { flushAgain = true; return }
        guard reach == .live, let api, !outbox.isEmpty else { return }
        flushingOutbox = true
        var rows: [String] = []
        var stays: Set<String> = []
        for id in outbox.map(\.id) {
            // Looked up again each time: while one goes you can take the next back, change it or pick another computer.
            guard macId == api.mac else { break }
            guard let waiting = outbox.first(where: { $0.id == id }), here(waiting) else { continue }
            if id == changing {
                stays.insert(waiting.key)
                continue
            }
            guard let item = await placed(waiting, api.mac) else {
                // Given back, or taken out meanwhile: on to the next. Not known yet: nothing goes before it, or the order changes.
                if outbox.contains(where: { $0.id == id }) { break }
                continue
            }
            if stays.contains(item.key) { continue }
            // Its outline fills in: from here on it is a message on its way, like any other.
            var row: String?
            Motion.flows {
                outboxGoing.insert(id)
                row = beginSending(item.text, files: [], in: item.key)
            }
            defer { outboxGoing.remove(id) }
            var body: [String: Any] = ["text": item.text, "idempotencyKey": id]
            if let models = item.models { body["models"] = models.mapValues(\.json) }
            do {
                try await api.send(item.call.method, item.call.path, body: body)
                outbox.removeAll { $0.id == id }
                saveOutbox()
                refused.remove(id)
                if ends[id] != nil { ends[id] = .some(.sent) }
                if let row { rows.append(row) }
            } catch {
                let why = MacAPI.why(error)
                stuck = why
                if let row { Motion.flows { notSent(row) } }
                guard let no = error as? APIError, no.refusal else { break }
                // Kept by an app from before it was written down which computer it is for: it can be your other one's.
                let others = item.mac == nil && relay.macs.count > 1
                if no.status == 404, !others, await askState(api.mac), !there(item) {
                    // As it is now: you may have changed it meanwhile, or taken it back.
                    if let now = outbox.first(where: { $0.id == id }) { giveBack(now) }
                    continue
                }
                stays.insert(item.key)
                if refused.insert(id).inserted, ends[id] == nil { fail(why + " Your message waits in its chat.") }
            }
        }
        await load()
        sending.removeAll { rows.contains($0.id) }
        flushingOutbox = false
        if flushAgain {
            flushAgain = false
            await flushOutbox()
        }
    }

    /// Schedules a prompt on the Mac: at a time, after another task finishes, or saved paused.
    @discardableResult
    func schedulePrompt(projectId: String, taskId: String? = nil, text: String, files: [Attachment] = [], kind: String, runAt: Double? = nil, afterTaskId: String? = nil) async -> Bool {
        var body: [String: Any] = ["text": text, "attachments": files.map(\.json), "kind": kind]
        if let runAt { body["runAt"] = runAt }
        if let afterTaskId { body["afterTaskId"] = afterTaskId }
        let path = taskId.map { "/api/tasks/\($0)/queued" } ?? "/api/projects/\(projectId)/queued"
        return await run { try await $0.send("POST", path, body: body) }
    }

    /// Prompts queued for a chat (lead when taskId is nil, or a task).
    func queued(projectId: String, taskId: String? = nil) -> [QueuedPrompt] {
        live.queued.filter { $0.projectId == projectId && $0.taskId == taskId && $0.yoursToSee }
    }

    @discardableResult
    func editQueued(_ id: String, text: String) async -> Bool {
        await run { try await $0.send("PATCH", "/api/queued/\(id)", body: ["text": text]) }
    }

    @discardableResult
    func cancelQueued(_ id: String) async -> Bool {
        await run { try await $0.send("DELETE", "/api/queued/\(id)") }
    }

    @discardableResult
    func sendQueuedNow(_ id: String) async -> Bool {
        await run { try await $0.send("POST", "/api/queued/\(id)/send-now") }
    }

    @discardableResult
    func resumeQueue(projectId: String, taskId: String? = nil) async -> Bool {
        let path = taskId.map { "/api/tasks/\($0)/queue/resume" } ?? "/api/projects/\(projectId)/queue/resume"
        return await run { try await $0.send("POST", path) }
    }

    func jobs(of taskId: String) -> [BackgroundJob] {
        live.jobs.filter { $0.taskId == taskId }
    }

    /// What runs in a crew member's own chat. A plain chat has no task to open, so what its work runs is here too.
    func runningJobs(inChatOf p: Project) -> [BackgroundJob] {
        let plain = CrewChat.chatShape(p) == .plain
        return live.jobs.filter { $0.projectId == p.id && $0.status == "running" && ($0.taskId.isEmpty || (plain && task($0.taskId)?.threadId == nil)) }
    }

    func runningJobs(inThread id: String) -> [BackgroundJob] {
        live.jobs.filter { $0.status == "running" && task($0.taskId)?.threadId == id }
    }

    @discardableResult
    func stopJob(_ id: String) async -> Bool {
        await run { try await $0.send("POST", "/api/jobs/\(id)/stop") }
    }

    /// Clears the unread badge. Quiet on failure: it is tried again the next time the screen shows.
    /// From the count the index worked out off the main thread: counting here read every message on the main thread,
    /// as the chat opened and on every new reply.
    func seen(project: Project) {
        let slice = index.project(project.id)
        // A plain chat's finished tasks count as seen with it: they have no page to open, so nothing else would.
        guard slice.leadUnread > 0 || Unread.chatSeesTasks(project, slice.ownTasks), let api else { return }
        Task { try? await api.send("POST", "/api/projects/\(project.id)/seen") }
    }

    func seen(task: AgentTask) {
        guard index.task(task.id).new > 0 || Unread.task(task) else { return }
        tellSeen(task)
    }

    /// You opened this task. One resolved long ago gets its chat back from the Mac this way, with nothing new in it.
    func opened(task: AgentTask) {
        if task.archived == true { tellSeen(task) } else { seen(task: task) }
    }

    private func tellSeen(_ task: AgentTask) {
        guard let api else { return }
        Task { try? await api.send("POST", "/api/tasks/\(task.id)/seen") }
    }

    /// Mark as read on a row of the sidebar: the crew member's chat and every task of its with something new.
    func markRead(project: Project) {
        seen(project: project)
        for t in index.project(project.id).ownTasks { seen(task: t) }
    }

    /// Mark as read on a group's row: the group and its threads with something new.
    func markRead(group: ChatGroup) {
        seen(group: group)
        for t in live.threads where t.groupId == group.id { seen(thread: t) }
    }

    // MARK: Bring your own AI

    /// Tips hidden here at once, before the Mac's state comes back with them.
    private(set) var tipsHidden: Set<String> = []

    /// Whether a one-time tip still shows. Seen on the Mac counts too.
    func showsTip(_ id: String) -> Bool { !live.tipsSeen.contains(id) && !tipsHidden.contains(id) }

    /// Got it on a one-time tip: hidden for good, on the Mac too.
    func seenTip(_ id: String) {
        tipsHidden.insert(id)
        guard let api else { return }
        Task { try? await api.send("POST", "/api/tips", body: ["id": id]) }
    }

    /// Sends a project's waiting messages again now, or retries a stalled lead turn.
    @discardableResult
    func retry(project: Project) async -> Bool {
        await run { try await $0.send("POST", "/api/projects/\(project.id)/retry") }
    }

    /// Starts the AI's own sign-in again on the Mac (Terminal or its browser), after its sign-in expired. The card
    /// follows the Mac's agents list, which the Mac pushes again as the sign-in moves on.
    @discardableResult
    func signInAgain(_ agent: String) async -> Bool {
        let ok = await run { api in
            let v: AgentsView = try await api.call("POST", "/api/agents/\(agent)/sign-in-again")
            await MainActor.run { self.agents = v }
        }
        if !ok { await loadAgents() }
        return ok
    }

    /// Retries a task (answers an error card or aborts a stalled turn and continues).
    @discardableResult
    func retry(task: AgentTask) async -> Bool {
        await run { try await $0.send("POST", "/api/tasks/\(task.id)/retry") }
    }

    /// Switches a task to another AI and immediately retries/continues it.
    @discardableResult
    func continueTask(_ task: AgentTask, on agent: String) async -> Bool {
        await set(task: task, agent: agent)
        return await retry(task: task)
    }

    /// Moves a project to another AI. Its next turn picks up the conversation so far, and waiting messages go.
    @discardableResult
    func move(_ project: Project, to agent: String) async -> Bool {
        await update(project, ["agent": agent])
    }

    /// The AIs connected on the Mac, in the Mac's order.
    var readyAgents: [String] { agents?.agents.filter(\.ready).map(\.id) ?? [] }

    // MARK: Making, changing, removing

    /// Makes a bot. Returns its id once it is in the state, so the screen can open it. Agent, model and effort are left
    /// to the Mac's defaults when nil.
    func create(name: String, job: String, avatar: String, avatarAccessory: String? = nil, folders: [String] = [], agent: String? = nil, model: String? = nil, effort: String? = nil) async -> String? {
        var id: String?
        await run { api in
            var body: [String: Any] = ["name": name, "kind": "bot", "avatar": avatar, "folders": folders]
            if let avatarAccessory { body["avatarAccessory"] = avatarAccessory }
            if !job.isEmpty { body["job"] = job }
            if let agent { body["agent"] = agent }
            if let model { body["model"] = model }
            if let effort { body["effort"] = effort }
            let made: Project = try await api.call("POST", "/api/projects", body: body, patient: true)
            id = made.id
        }
        if id != nil { await load() }
        return id
    }

    /// Changes a project or bot. Only what is in the patch changes.
    @discardableResult
    func update(_ project: Project, _ patch: [String: Any]) async -> Bool {
        await run { try await $0.send("PATCH", "/api/projects/\(project.id)", body: patch, patient: true) }
    }

    /// Like update, but a refusal only because open tasks use a repo it removes comes back as those tasks (no notice),
    /// so the screen can ask Remove anyway. nil: it worked. An empty list: it failed for another reason, with a notice.
    func updateFolders(_ project: Project, _ patch: [String: Any]) async -> [FolderInUse]? {
        guard let api else { return [] }
        do {
            try await api.send("PATCH", "/api/projects/\(project.id)", body: patch, patient: true)
            return nil
        } catch let e as APIError where e.code == "folder_in_use" && !e.inUse.isEmpty {
            return e.inUse
        } catch {
            fail(why(error))
            return []
        }
    }

    /// Stops the lead and every running task.
    @discardableResult
    func stop(project: Project) async -> Bool {
        await run { try await $0.send("POST", "/api/projects/\(project.id)/stop") }
    }

    @discardableResult
    func delete(project: Project) async -> Bool {
        let ok = await run { try await $0.send("DELETE", "/api/projects/\(project.id)", patient: true) }
        if ok { await load() }
        return ok
    }

    @discardableResult
    func stop(task: AgentTask) async -> Bool {
        await run { try await $0.send("POST", "/api/tasks/\(task.id)/stop") }
    }

    /// Mark as resolved: closed without merging and without an agent turn. A working task stops first (Macs from
    /// 2026-11-22; older ones refuse it with "Stop it first", which shows as the error).
    @discardableResult
    func resolve(task: AgentTask) async -> Bool {
        // The Mac may stop the task first, which takes a while: its board card waits meanwhile (BoardCard), and a
        // second tap is dropped.
        guard !resolving.contains(task.id) else { return false }
        resolving.insert(task.id)
        defer { resolving.remove(task.id) }
        let ok = await run { try await $0.send("POST", "/api/tasks/\(task.id)/done", patient: true) }
        if ok { await load() }
        return ok
    }

    /// Tasks being marked as resolved right now.
    private(set) var resolving: Set<String> = []

    @discardableResult
    func delete(task: AgentTask) async -> Bool {
        let ok = await run { try await $0.send("DELETE", "/api/tasks/\(task.id)", patient: true) }
        if ok { await load() }
        return ok
    }

    func set(task: AgentTask, agent: String? = nil, model: String? = nil, effort: String? = nil, handover: String? = nil) async {
        var body: [String: Any] = [:]
        if let handover { body["handover"] = handover }
        if let agent { body["agent"] = agent }
        if let model { body["model"] = model }
        if let effort { body["effort"] = effort }
        await run { try await $0.send("PATCH", "/api/tasks/\(task.id)", body: body) }
    }

    @discardableResult
    func merge(_ task: AgentTask) async -> Bool {
        await run { try await $0.send("POST", "/api/tasks/\(task.id)/merge", patient: true) }
    }

    /// Update from main: brings the base branch's newer commits into the task's copy. On a clash the Mac asks the task to sort it out.
    func updateFromBase(_ task: AgentTask) async -> UpdateBaseResult? {
        var out: UpdateBaseResult?
        await run { out = try await $0.call("POST", "/api/tasks/\(task.id)/update-base", patient: true) }
        return out
    }

    func copySettings(_ project: Project) async -> CopySettingsView? {
        guard let api else { return nil }
        return try? await api.get("/api/projects/\(project.id)/copy-settings")
    }

    func commitAs(_ project: Project) async -> CommitAsView? {
        guard let api else { return nil }
        return try? await api.get("/api/projects/\(project.id)/commit-as")
    }

    /// Changes who the project's commits are by. Returns the new view, or nil with a notice when the Mac refused it.
    func setCommitAs(_ project: Project, use: String, name: String = "", email: String = "") async -> CommitAsView? {
        var out: CommitAsView?
        var body: [String: Any] = ["use": use]
        if use == "custom" {
            body["name"] = name
            body["email"] = email
        }
        await run { out = try await $0.call("PUT", "/api/projects/\(project.id)/commit-as", body: body) }
        return out
    }

    // MARK: Access

    /// Answers a bot's access card: what it asked for ({} for images, {path, canChange}, {mcp}, {computer}), or
    /// {give: false} for Not now.
    @discardableResult
    func answerAccess(_ m: Message, _ body: [String: Any]) async -> Bool {
        let ok = await run { try await $0.send("POST", "/api/access/\(m.id)", body: body, patient: true) }
        if ok { await load() }
        return ok
    }

    // MARK: Groups

    /// Makes a group, or changes one. Returns it once the state has it.
    func saveGroup(_ group: ChatGroup?, name: String, about: String, members: [String]) async -> ChatGroup? {
        var out: ChatGroup?
        await run { api in
            let body: [String: Any] = ["name": name, "about": about, "members": members]
            out = try await api.call(group == nil ? "POST" : "PATCH", group.map { "/api/groups/\($0.id)" } ?? "/api/groups", body: body)
        }
        if out != nil {
            await load()
            // A group with nobody in it takes no messages: one that waited for that goes now.
            if !refused.isEmpty { Task { await flushOutbox() } }
        }
        return out
    }

    @discardableResult
    func delete(group: ChatGroup) async -> Bool {
        let ok = await run { try await $0.send("DELETE", "/api/groups/\(group.id)", patient: true) }
        if ok { await load() }
        return ok
    }

    /// Emoji you have just tapped, by message id ("" takes one off), until the Mac's own word is in.
    private(set) var reacting: [String: String] = [:]

    /// Puts your emoji on an agent's reply, or takes it off (""). The agent hears of it with your next message.
    func react(to id: String, with emoji: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        reacting[id] = emoji
        Task {
            await run { let _: Message = try await $0.call("POST", "/api/messages/\(id)/react", body: ["emoji": emoji]) }
            await load()
            if reacting[id] == emoji { reacting[id] = nil }
        }
    }

    /// Reply in thread / Move to a thread in a bot's chat: the task working on that message of yours, new or already
    /// there. Returns its id, to open it.
    func threadFrom(messageId: String) async -> String? {
        // One at a time for a message, and said at once: the menu closes and nothing else shows until the Mac answers.
        guard !threading.contains(messageId) else { return nil }
        threading.insert(messageId)
        defer { threading.remove(messageId) }
        notice = Self.startingThread
        var made: AgentTask?
        await run { made = try await $0.call("POST", "/api/messages/\(messageId)/thread") }
        if made != nil {
            await load()
            if notice == Self.startingThread { notice = nil }
        }
        return made?.id
    }

    static let startingThread = "Starting a thread…"
    /// Messages a thread is being started from.
    @ObservationIgnored private var threading: Set<String> = []

    /// Posts in a group: every message starts a thread. Returns the new thread's id, to open it.
    func post(in group: ChatGroup, _ text: String, files: [Attachment] = [], models: [String: ModelPick] = [:]) async -> String? {
        let key = sendKeys.removeValue(forKey: "g:" + group.id) ?? UUID().uuidString
        if reach != .live, files.isEmpty {
            enqueueOffline(projectId: group.id, taskId: nil, text: text, id: key, groupId: group.id, models: models)
            return ""
        }
        var made: GroupThread?
        var body: [String: Any] = ["text": text, "attachments": files.map(\.json), "idempotencyKey": key]
        if !models.isEmpty { body["models"] = models.mapValues(\.json) }
        await run { made = try await $0.call("POST", "/api/groups/\(group.id)/messages", body: body) }
        if made != nil { await load() }
        return made?.id
    }

    @discardableResult
    func reply(in thread: GroupThread, _ text: String, files: [Attachment] = [], models: [String: ModelPick] = [:], idempotencyKey: String? = nil) async -> Bool {
        lastAsked = "thread:" + thread.id
        let key = idempotencyKey ?? sendKeys.removeValue(forKey: "th:" + thread.id) ?? UUID().uuidString
        let mac = stateMac
        func wait() -> Bool {
            enqueueOffline(projectId: thread.groupId, taskId: nil, text: text, id: key, threadId: thread.id, groupId: thread.groupId, models: models, mac: mac)
            return true
        }
        if reach != .live, files.isEmpty { return wait() }
        var body: [String: Any] = ["text": text, "attachments": files.map(\.json), "idempotencyKey": key]
        if !models.isEmpty { body["models"] = models.mapValues(\.json) }
        let (ok, why) = await attempt { try await $0.send("POST", "/api/threads/\(thread.id)/messages", body: body) }
        // The connection went during the send: the Mac takes a thread's message once, by its key.
        if !ok, reach != .live, files.isEmpty { return wait() }
        if let why { fail(why) }
        return ok
    }

    /// The taps to send with a draft: only for the bots its text @mentions, since the row shows only those.
    func tapsToSend(_ draftKey: String, text: String, bots: [Project]) -> [String: ModelPick] {
        let named = Set(Groups.mentions(text, bots: bots))
        return (modelTaps[draftKey] ?? [:]).filter { named.contains($0.key) }
    }

    /// The group's own question in a thread ("Keep going?").
    @discardableResult
    func answer(thread: GroupThread, _ answer: String) async -> Bool {
        await run { try await $0.send("POST", "/api/threads/\(thread.id)/answer", body: ["answer": answer]) }
    }

    @discardableResult
    func stop(thread: GroupThread) async -> Bool {
        await run { try await $0.send("POST", "/api/threads/\(thread.id)/stop") }
    }

    /// Mark as resolved: closes every bot's part of the thread.
    @discardableResult
    func resolve(thread: GroupThread) async -> Bool {
        let ok = await run { try await $0.send("POST", "/api/threads/\(thread.id)/resolve") }
        if ok { await load() }
        return ok
    }

    /// Clears a group's unread count. Quiet on failure, as for a chat. From the index's count, as for a chat (it took
    /// 47 ms on the main thread to count on a quarter of a busy Mac's state).
    func seen(group: ChatGroup) {
        guard index.group(group.id).unread > 0, let api else { return }
        Task { try? await api.send("POST", "/api/groups/\(group.id)/seen") }
    }

    func seen(thread: GroupThread) {
        guard index.thread(thread.id).unread > 0, let api else { return }
        Task { try? await api.send("POST", "/api/threads/\(thread.id)/seen") }
    }

    @discardableResult
    func openPullRequest(_ task: AgentTask) async -> Bool {
        await run { try await $0.send("POST", "/api/tasks/\(task.id)/open-pr", patient: true) }
    }

    @discardableResult
    func addNote(projectId: String, _ text: String) async -> Bool {
        await run { try await $0.send("POST", "/api/notes", body: ["projectId": projectId, "text": text]) }
    }

    /// Change a note's words. The Mac refuses words already in memory.
    @discardableResult
    func edit(note: Note, _ text: String) async -> Bool {
        await run { try await $0.send("PATCH", "/api/notes/\(note.id)", body: ["text": text]) }
    }

    /// Memory was opened: the New tags go.
    func seenNotes(projectId: String) async {
        guard let api else { return }
        try? await api.send("POST", "/api/projects/\(projectId)/memory/seen")
    }

    /// What was added to, changed in and removed from memory, newest first. Nil when it couldn't be read.
    func memoryChanges(projectId: String) async -> [MemoryChange]? {
        guard let api else { return nil }
        let got: MemoryChanged? = try? await api.get("/api/projects/\(projectId)/memory/changes")
        return got?.changes
    }

    /// Undo in Recent changes.
    func undoMemory(_ change: MemoryChange) async {
        await run { try await $0.send("POST", "/api/memory/changes/\(change.id)/undo") }
    }

    /// Undo on a live-data update line in chat.
    func undoData(_ step: DataStep, projectId: String) async {
        let ok = await run { try await $0.send("POST", "/api/messages/\(step.id)/undo-data") }
        if ok { dataSignal[step.change.store ?? projectId, default: 0] += 1 }
    }

    // MARK: Live-data artifacts (window.surfers.data)

    /// Loads this bot's live JSON store: live from Mac when online (refreshing cache), or disk cache when Mac is asleep.
    func loadProjectData(_ projectId: String) async -> (json: Data, cached: Bool, queued: Int) {
        let q = liveCache.queued(for: projectId).count
        if reach == .live, let api {
            do {
                let data = try await api.readData(project: projectId)
                liveCache.saveStore(projectId: projectId, data: data)
                return (data, false, q)
            } catch {
                // Fall back to disk cache when the Mac just went to sleep.
            }
        }
        let cached = liveCache.loadStore(projectId: projectId) ?? LiveDataCache.emptyStoreJSON
        return (cached, true, q)
    }

    /// Applies a direct edit from an artifact. Online: writes to Mac immediately. Offline: applies optimistically and queues FIFO.
    func mutateProjectData(_ projectId: String, payload: [String: Any]) async throws -> (json: Data, queued: Bool, queueCount: Int) {
        if reach == .live, let api {
            var body = payload
            if body["idempotencyKey"] == nil { body["idempotencyKey"] = UUID().uuidString }
            let raw = try JSONSerialization.data(withJSONObject: body)
            do {
                let updated = try await api.mutateData(project: projectId, rawBody: raw)
                liveCache.saveStore(projectId: projectId, data: updated)
                dataSignal[projectId, default: 0] += 1
                return (updated, false, liveCache.queued(for: projectId).count)
            } catch let err as APIError {
                throw err
            } catch {
                // Mac became unreachable mid-call; fall through to offline queue.
            }
        }
        let next = LiveDataCache.applyOptimistic(storeJSON: liveCache.loadStore(projectId: projectId), mutation: payload)
        liveCache.saveStore(projectId: projectId, data: next)
        _ = liveCache.enqueue(projectId: projectId, payload: payload)
        dataSignal[projectId, default: 0] += 1
        return (next, true, liveCache.queued(for: projectId).count)
    }

    /// Replays queued offline artifact edits in FIFO order once the Mac comes back online.
    func flushOfflineDataQueue() async {
        guard reach == .live, let api else { return }
        let items = liveCache.queued()
        guard !items.isEmpty else { return }
        var touched = Set<String>()
        for entry in items {
            do {
                let updated = try await api.mutateData(project: entry.projectId, rawBody: entry.payloadJSON)
                liveCache.saveStore(projectId: entry.projectId, data: updated)
                liveCache.remove(idempotencyKey: entry.idempotencyKey)
                touched.insert(entry.projectId)
            } catch let err as APIError where (400..<500).contains(err.status) {
                // Invalid mutation won't succeed on retry; drop so later edits aren't blocked.
                liveCache.remove(idempotencyKey: entry.idempotencyKey)
            } catch {
                break
            }
        }
        for pid in touched { dataSignal[pid, default: 0] += 1 }
    }

    @discardableResult
    func delete(note: Note) async -> Bool {
        await run { try await $0.send("DELETE", "/api/notes/\(note.id)") }
    }

    // MARK: Lookups

    // MARK: Order

    /// The sidebar's rows: bots and groups in one list, pinned first then latest worked on top (matching Mac's latestFirst).
    var sideRows: [SideRow] { SideOrder.latestFirst(projects: live.projects, groups: live.groups) }

    /// Bots in display order, for pickers and filters (including hidden bots at the end so pickers stay complete).
    var projects: [Project] {
        let shown = sideRows.compactMap { row -> Project? in
            if case .bot(let p) = row { return p }
            return nil
        }
        let seen = Set(shown.map(\.id))
        return shown + live.projects.filter { !seen.contains($0.id) }
    }

    /// Pins or unpins a bot or group on the Mac, matching the Mac sidebar's Pin to top / Unpin.
    func setPinned(_ row: SideRow, _ pinned: Bool) {
        guard let api else { return }
        Task {
            do {
                switch row {
                case .bot(let p): try await api.send("PATCH", "/api/projects/\(p.id)", body: ["pinned": pinned])
                case .group(let g): try await api.send("PATCH", "/api/groups/\(g.id)", body: ["pinned": pinned])
                }
                await load()
            } catch {
                fail(why(error))
            }
        }
    }

    /// Mutes or unmutes notifications for a bot on the Mac.
    func setMuted(_ project: Project, _ muted: Bool) {
        guard let api else { return }
        Task {
            do {
                try await api.send("PATCH", "/api/projects/\(project.id)", body: ["muted": muted])
                await load()
            } catch {
                fail(why(error))
            }
        }
    }

    // One bot, group, thread or task: a screen that reads one redraws only when that one changed.
    func project(_ id: String) -> Project? { index.project(id).project }
    func group(_ id: String) -> ChatGroup? { index.group(id).group }
    func thread(_ id: String) -> GroupThread? { index.thread(id).thread }
    func task(_ id: String) -> AgentTask? { index.task(id).task }
    /// The bots of a group that still exist, in the group's order.
    func members(_ g: ChatGroup) -> [Project] { g.members.compactMap { project($0) } }
    /// The bots that have spoken or worked in a thread, in order of first showing up.
    func bots(in threadId: String) -> [Project] { index.thread(threadId).botIds.compactMap { project($0) } }

    /// Tasks waiting on you, newest first.
    var needsYou: [AgentTask] { index.needsYou }

    /// Whether its lead or any of its tasks is running.
    func busy(_ p: Project) -> Bool {
        index.project(p.id).busy
    }

    /// Why its messages are waiting for an AI, if they are.
    func blocked(_ p: Project) -> AgentBlock? {
        index.project(p.id).blocked
    }

    /// What a thread's screen shows. The index keeps it for threads you have opened; the first time, it is worked out
    /// here from the state as it is, and handed to the index a moment later so the screen keeps getting it.
    func threadLook(_ id: String) -> ThreadLook? {
        let slice = index.thread(id)
        if let look = slice.look { return look }
        index.watching.insert(id)
        guard let look = StateIndex.look(of: id, in: snap) else { return nil }
        Task { @MainActor in if slice.look == nil { slice.look = look } }
        return look
    }

    /// What a chat's screen lays out ("t:<task>" or "p:<bot>"). The index keeps it for chats you have opened; the first
    /// time it is worked out off the main thread (nil meanwhile, while the screen slides in), and from then on with
    /// every update.
    func chatLook(_ key: String) -> ChatLook? {
        let slice = index.chat(key)
        if let look = slice.look { return look }
        guard !index.watching.contains(key) else { return nil }
        index.watch(chat: key)
        let id = String(key.dropFirst(2))
        let raw = slice.messages
        let busy = ChatLook.busy(key, task: task(id), project: project(id))
        let under = key.hasPrefix("p:") ? slice.threadsUnder : nil
        let tasks = key.hasPrefix("p:") ? index.project(id).ownTasks : nil
        let shape: CrewChat.Shape = key.hasPrefix("p:") && index.project(id).plain ? .plain : .work
        if raw.count <= 2 {
            // Nothing to wait for: drawn at once, as before.
            Redraws.note("ChatLayoutOnMain")
            let look = ChatLook.make(raw, busy: busy, threadsUnder: under, tasks: tasks, shape: shape)
            Task { @MainActor in if slice.look == nil { slice.take(look) } }
            return look
        }
        Task { @MainActor in
            let look = await Task.detached(priority: .userInitiated) { ChatLook.make(raw, busy: busy, threadsUnder: under, tasks: tasks, shape: shape) }.value
            if slice.look == nil { slice.take(look) }
        }
        return nil
    }

    /// A form card, by its message id.
    func form(_ id: String) -> Message? { index.forms[id] }
}
