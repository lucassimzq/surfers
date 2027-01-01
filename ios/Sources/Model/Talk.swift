import AVFoundation
import SwiftUI

/// What listens: Apple's engine on this iPhone (Listen.swift, shared with the Mac), or a stand-in in tests, which never
/// open a microphone.
@MainActor protocol TalkEars: AnyObject {
    func begin() async throws
    /// Closes the microphone and gives the last words.
    func end() async -> String
    func drop() async
}

/// Talk instead of type (owner's pick 2026-12-31): words come into the message box as you say them, on this iPhone, and
/// nothing is sent until you tap Send. One microphone and one session at a time, for one box, and only while that box is
/// on screen. Below iOS 26, or where Apple has no words for the phone's language, there is no button.
@MainActor @Observable final class Talk {
    static let shared = Talk()

    enum Phase { case off, opening, on, paused }
    enum Note: Equatable { case notAllowed, noMicrophone, language(String, Int), languageReady(String) }

    /// How the box takes part. Its draft stays its own, also after you go to another chat.
    struct Box {
        let key: String
        let text: () -> String
        let put: (String) -> Void
        /// Where the caret is, or what is selected.
        let caret: () -> NSRange?
        let moveCaret: (Int) -> Void
        /// Whether the box can be seen right now.
        let shows: () -> Bool
        /// Your crew and projects, for their spelling.
        let names: [String]
        let say: (Notice) -> Void
        /// Which box on screen it is: one that closes late must not stop the same chat's new one.
        weak var owner: AnyObject?
    }

    private(set) var can = false
    private(set) var key: String?
    private(set) var phase = Phase.off
    private(set) var note: (key: String, what: Note)?
    /// The last moments of sound, newest last.
    private(set) var levels = [Float](repeating: 0, count: bars)
    private(set) var seconds = 0
    /// The words that can still change, in the box's text.
    private(set) var quiet: NSRange?
    /// The finger is still on the microphone: letting go after a while stops it.
    var held = false { didSet { if oldValue, !held { letGo() } } }
    /// Counts starts and stops, for their haptic.
    private(set) var turns = 0

    static let bars = 18
    /// A press longer than this is a hold.
    static let hold: TimeInterval = 0.38
    static let sendWait: TimeInterval = 3

    /// Makes what listens. Swapped in tests.
    @ObservationIgnored var make: (@escaping (String, String) -> Void, @escaping (Float) -> Void, @escaping (String) -> Void, @escaping (Int) -> Void) async throws -> any TalkEars = Talk.apple
    @ObservationIgnored var allowed: () async -> Bool = { await AVAudioApplication.requestRecordPermission() }

    @ObservationIgnored private var box: Box?
    @ObservationIgnored private var take: Take?
    @ObservationIgnored private var closing: [Task<Void, Never>] = []
    @ObservationIgnored private var origin = ""
    @ObservationIgnored private var last = ""
    @ObservationIgnored private var pieces: [String] = []
    @ObservationIgnored private var pressed: Date?
    @ObservationIgnored private var asking = false
    @ObservationIgnored private var spoken: TimeInterval = 0
    @ObservationIgnored private var since: Date?
    @ObservationIgnored private var clock: Timer?
    @ObservationIgnored private var asked = false

    /// One listening, from a press to its last word.
    private final class Take {
        var ears: (any TalkEars)?
        var before = "", after = ""
        var piece = ""
        var over = false
    }

    enum Trouble: Error { case noMicrophone, language(String), gotLanguage(String), failed }

    /// Once per launch: whether this iPhone can, in its language.
    func ready() async {
        guard !asked else { return }
        asked = true
        guard #available(iOS 26, *) else { return }
        can = await Listen.language(for: Locale.preferredLanguages) != nil
    }

    // MARK: From outside the app

    /// The Action button, Control Center, the Lock Screen or Siri asked to talk (TalkIntent): the box in front starts to
    /// listen once it is on screen (Composer.talkAsAsked).
    private(set) var wanted: Date?
    /// Asked longer ago than this, the app took too long to open: a microphone that opens late would only surprise you.
    static let wantedFor: TimeInterval = 20

    /// Asked again while it listens, it stops, as a second press of the same button should.
    func want(now: Date = Date()) {
        if key != nil, phase == .on || phase == .opening { done() } else { wanted = now }
    }

    /// The box in front takes it: one box only, and not after too long.
    func takeWanted(now: Date = Date()) -> Bool {
        guard let at = wanted else { return false }
        wanted = nil
        return now.timeIntervalSince(at) < Self.wantedFor
    }

    /// For tests and pictures.
    func pretend(can: Bool) { asked = true; self.can = can }

    // MARK: Pressing

    /// The microphone: a tap starts and stops, a hold talks while you hold.
    func press(_ b: Box) {
        guard pressed == nil else { return }
        pressed = Date()
        held = true
        start(b)
    }

    private func letGo() {
        let long = pressed.map { Date().timeIntervalSince($0) > Self.hold } ?? false
        pressed = nil
        // The question about the microphone takes the finger's place.
        if long, !asking, phase == .on || phase == .opening { done() }
    }

    func start(_ b: Box) {
        if let box, box.key != b.key { done() }
        note = nil
        if box == nil {
            origin = b.text()
            pieces = []
            spoken = 0
            seconds = 0
        }
        box = b
        key = b.key
        phase = .opening
        turns += 1
        let text = b.text() as NSString
        let r = b.caret() ?? NSRange(location: text.length, length: 0)
        let at = NSRange(location: min(r.location, text.length), length: min(r.length, max(0, text.length - r.location)))
        let t = Take()
        t.before = text.substring(to: at.location)
        t.after = text.substring(from: NSMaxRange(at))
        last = b.text()
        take = t
        Task { await open(t, b) }
    }

    private func open(_ t: Take, _ b: Box) async {
        asking = AVAudioApplication.shared.recordPermission == .undetermined
        let ok = await allowed()
        asking = false
        guard take === t, !t.over else { return }
        guard ok else { return fail(.notAllowed) }
        do {
            let ears = try await make(
                { [weak self] done, live in self?.heard(t, b, done, live) },
                { [weak self] v in self?.level(t, v) },
                { [weak self] why in self?.stopped(t, b, why) },
                { [weak self] pct in self?.getting(t, b, pct) }
            )
            guard take === t, !t.over else { return }
            t.ears = ears
            try await ears.begin()
            guard take === t, !t.over else { return await ears.drop() }
        } catch {
            guard take === t || note?.key == b.key else { return }
            switch error as? Trouble {
            case .noMicrophone: fail(.noMicrophone)
            case .gotLanguage(let name):
                if note?.key == b.key { ready(name, b.key) }
            case .language(let name):
                off()
                note = nil
                b.say(Notice(text: "Couldn't get \(name) from Apple. Check your internet and tap the microphone again.", kind: .error))
            default:
                off()
                b.say(Notice(text: "Couldn't start listening. Tap the microphone again.", kind: .error))
            }
            return
        }
        since = Date()
        phase = .on
        clock?.invalidate()
        clock = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
    }

    private func fail(_ what: Note) {
        let k = key
        off()
        if let k { note = (k, what) }
    }

    private func getting(_ t: Take, _ b: Box, _ pct: Int) {
        guard !t.over else { return }
        // Listening starts with a tap, never by itself once the language is here.
        if take === t { off() }
        note = (b.key, .language(Self.language, pct))
    }

    private func ready(_ name: String, _ key: String) {
        note = (key, .languageReady(name))
        Task {
            try? await Task.sleep(for: .seconds(6))
            if note?.key == key, note?.what == .languageReady(name) { note = nil }
        }
    }

    func closeNote() { note = nil }

    static var language: String {
        let code = Locale.preferredLanguages.first.map { Locale(identifier: $0).language.languageCode?.identifier ?? $0 } ?? "en"
        return Locale.current.localizedString(forLanguageCode: code) ?? "your language"
    }

    // MARK: Words

    private func heard(_ t: Take, _ b: Box, _ done: String, _ live: String) {
        guard !t.over || t.ears != nil else { return }
        write(t, b, Said.join(done, live), sure: done)
    }

    private func write(_ t: Take, _ b: Box, _ words: String, sure: String?) {
        let all = Said.spell(words, crew: b.names)
        let next = Said.fit(before: t.before, said: all, after: t.after, names: b.names)
        // Nothing yet: what you had selected stays until there is something to put there.
        if next.isEmpty, t.piece.isEmpty { return }
        t.piece = next
        last = t.before + next + t.after
        b.put(last)
        guard let sure else { return quiet = nil }
        let settled = sure.isEmpty ? "" : Said.fit(before: t.before, said: Said.spell(sure, crew: b.names), after: t.after, names: b.names)
        let same = (next.commonPrefix(with: settled) as NSString).length
        let from = (t.before as NSString).length + same
        quiet = same < (next as NSString).length ? NSRange(location: from, length: (next as NSString).length - same) : nil
    }

    private func level(_ t: Take, _ v: Float) {
        guard take === t, phase == .on else { return }
        levels.removeFirst()
        levels.append(v)
    }

    private func tick() {
        guard let box, phase == .on else { return }
        // A sheet, the sidebar or another screen lies over it: nothing would show that it listens.
        if !box.shows() { return done(saying: "Stopped listening") }
        let s = Int(spoken + (since.map { Date().timeIntervalSince($0) } ?? 0))
        if s != seconds { seconds = s }
    }

    // MARK: Stopping

    /// Closes the microphone now; the last words still land where they belong.
    private func close() {
        guard let t = take, let b = box else { return }
        take = nil
        t.over = true
        turns += 1
        spoken += since.map { Date().timeIntervalSince($0) } ?? 0
        since = nil
        clock?.invalidate()
        levels = [Float](repeating: 0, count: Self.bars)
        guard let ears = t.ears else { return }
        closing.append(Task {
            let words = await ears.end()
            guard !words.isEmpty || t.piece.isEmpty else { quiet = nil; return pieces.append(t.piece) }
            t.ears = nil
            // You typed in the meantime: what is there stays.
            if b.text() == last || t.piece.isEmpty == false && b.text() == t.before + t.piece + t.after {
                write(t, b, words, sure: nil)
                if self.box?.key == b.key || self.box == nil { b.moveCaret(((t.before + t.piece) as NSString).length) }
            } else { quiet = nil }
            pieces.append(t.piece)
        })
    }

    func pause() {
        guard phase == .on || phase == .opening else { return }
        close()
        phase = .paused
    }

    func done(saying words: String? = nil) {
        guard let b = box else { return }
        close()
        off()
        if let words { b.say(Notice(text: words)) }
    }

    private func off() {
        clock?.invalidate()
        since = nil
        take = nil
        box = nil
        key = nil
        phase = .off
        levels = [Float](repeating: 0, count: Self.bars)
    }

    private func stopped(_ t: Take, _ b: Box, _ why: String) {
        guard take === t else { return }
        done(saying: why == "quiet" ? "Stopped listening. It was quiet for a minute." : why == "device" ? "Stopped listening. The microphone went away." : "Stopped listening")
    }

    /// Takes out what you said and closes the microphone. Undo brings the words back.
    func cancel() {
        guard let b = box else { return }
        let was = b.text()
        let t = take
        t?.over = true
        if let ears = t?.ears { Task { await ears.drop() } }
        t?.ears = nil
        quiet = nil
        turns += 1
        if was == last { b.put(origin) } else {
            // You typed as well: only the words you said go.
            var text = was
            for p in (pieces + [t?.piece ?? ""]).reversed() where !p.isEmpty {
                if let r = text.range(of: p, options: .backwards) { text.removeSubrange(r) }
            }
            b.put(text)
        }
        off()
        if b.text() != was { b.say(Notice(text: "Took out what you said", undo: { b.put(was) })) }
    }

    /// The box shows another chat or left the screen. The words stay in the chat you left.
    func left(_ key: String, _ owner: AnyObject? = nil) {
        guard box?.key == key, box?.owner === owner else {
            if box == nil, note?.key == key { note = nil }
            return
        }
        done(saying: phase == .paused ? nil : "Stopped listening. Your words are in the chat you left.")
    }

    /// Send while it listens: the last words go with the message, unless they take too long.
    func finish() async {
        done()
        let waiting = closing
        closing = []
        await withTaskGroup(of: Void.self) { g in
            g.addTask { for t in waiting { await t.value } }
            g.addTask { try? await Task.sleep(for: .seconds(Self.sendWait)) }
            await g.next()
            g.cancelAll()
        }
    }
}

// MARK: Apple's engine

extension Talk {
    private static func apple(_ words: @escaping (String, String) -> Void, _ level: @escaping (Float) -> Void, _ end: @escaping (String) -> Void, _ getting: @escaping (Int) -> Void) async throws -> any TalkEars {
        guard #available(iOS 26, *) else { throw Trouble.failed }
        guard let lang = await Listen.language(for: Locale.preferredLanguages) else { throw Trouble.failed }
        var got = false
        do {
            try await Listen.prepare(lang) { p in DispatchQueue.main.async { got = true; getting(Int(p * 100)) } }
        } catch { throw Trouble.language(language) }
        if got { throw Trouble.gotLanguage(language) }
        return AppleEars(lang, words, level, end)
    }
}

/// The microphone of this iPhone, with whatever else plays turned down only while it is open.
@available(iOS 26, *)
@MainActor private final class AppleEars: TalkEars {
    private let listen: Listen
    private let ended: (String) -> Void
    private var watching: [NSObjectProtocol] = []

    init(_ lang: Locale, _ words: @escaping (String, String) -> Void, _ level: @escaping (Float) -> Void, _ end: @escaping (String) -> Void) {
        ended = end
        listen = Listen(locale: lang, keepsAudio: false, onWords: words, onLevel: level, onEnd: { end($0.rawValue) })
    }

    func begin() async throws {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.record, mode: .default)
            try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
        } catch { throw Talk.Trouble.noMicrophone }
        guard session.isInputAvailable else { close(); throw Talk.Trouble.noMicrophone }
        // A call comes in, or you leave the app.
        for name in [AVAudioSession.interruptionNotification, UIApplication.didEnterBackgroundNotification] {
            watching.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [ended] _ in ended("away") })
        }
        do { try await listen.start() } catch {
            await drop()
            throw (error as? Listen.Trouble) == .noMicrophone ? Talk.Trouble.noMicrophone : Talk.Trouble.failed
        }
    }

    func end() async -> String {
        let out = await listen.stop()
        close()
        return out.text
    }

    func drop() async {
        await listen.drop()
        close()
    }

    private func close() {
        watching.forEach(NotificationCenter.default.removeObserver)
        watching = []
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
