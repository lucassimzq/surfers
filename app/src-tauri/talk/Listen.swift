import AVFoundation
import Speech

/// Listens to the microphone and gives back words as you speak, with Apple's own speech engine on this device (macOS 26,
/// iOS 26). Nothing it hears is saved or sent: with `keepsAudio` (the Mac's second look at names, Names.swift) the sound
/// is in memory until you stop, and gone after that.
///
/// One file for both apps: the Mac's helper (main.swift beside it) and the iPhone app (ios/project.yml) compile it.
@available(macOS 26, iOS 26, *)
final class Listen: @unchecked Sendable {
    /// Why it stopped by itself.
    enum Ended: String { case quiet, device, failed }
    enum Trouble: Error { case noMicrophone, noLanguage }

    /// Without a new word for this long it stops: nobody is talking to it any more.
    static let quietAfter: TimeInterval = 60
    /// The most sound it keeps for the second look (64 KB a second). Longer talk keeps Apple's words.
    static let mostAudio = 16_000 * 60 * 10

    private let locale: Locale
    private let keepsAudio: Bool
    /// What is settled, and the words that may still change, a word at a time. On the main queue, like the others.
    private let onWords: (String, String) -> Void
    /// How loud it is, 0 to 1, about 12 times a second.
    private let onLevel: (Float) -> Void
    private let onEnd: (Ended) -> Void

    private let engine = AVAudioEngine()
    private var analyzer: SpeechAnalyzer?
    private var feed: AsyncStream<AnalyzerInput>.Continuation?
    private var reading: Task<Void, Never>?
    private var watching: NSObjectProtocol?
    private var file: Task<Void, Never>?
    private var quiet: Timer?
    private var hears: Ears?
    private var microphone = ""
    // Only on the main queue.
    private var settled = ""
    private var live = ""
    private var over = false
    private var coming: [(String, String)] = []
    private var showing = false

    init(locale: Locale, keepsAudio: Bool, onWords: @escaping (String, String) -> Void, onLevel: @escaping (Float) -> Void, onEnd: @escaping (Ended) -> Void) {
        self.locale = locale
        self.keepsAudio = keepsAudio
        self.onWords = onWords
        self.onLevel = onLevel
        self.onEnd = onEnd
    }

    // MARK: What this device can do

    static func languages() async -> [Locale] {
        guard SpeechTranscriber.isAvailable else { return [] }
        return await SpeechTranscriber.supportedLocales
    }

    /// The language to listen for: yours, in the nearest accent Apple has. Malaysian English has no model of its own, and
    /// Apple's pick for it is Indian English; Singapore's is the closer one.
    static func language(for wanted: [String]) async -> Locale? {
        guard SpeechTranscriber.isAvailable else { return nil }
        for id in wanted {
            let l = Locale(identifier: id)
            let near = l.language.languageCode?.identifier == "en" && ["MY", "BN"].contains(l.region?.identifier ?? "") ? Locale(identifier: "en-SG") : l
            if let found = await SpeechTranscriber.supportedLocale(equivalentTo: near) { return found }
        }
        return nil
    }

    private static func transcriber(_ locale: Locale) -> SpeechTranscriber {
        SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    }

    /// Gets Apple's model for the language if it isn't here yet. `progress` runs only while something is downloading.
    static func prepare(_ locale: Locale, progress: @escaping (Double) -> Void) async throws {
        guard let get = try await AssetInventory.assetInstallationRequest(supporting: [transcriber(locale)]) else { return }
        let watch = get.progress.observe(\.fractionCompleted, options: [.initial]) { p, _ in progress(p.fractionCompleted) }
        defer { watch.invalidate() }
        try await get.downloadAndInstall()
    }

    // MARK: Listening

    /// Opens the microphone. `path`: a sound file played in at speaking speed instead, for tests, so none of them ever
    /// opens a real microphone.
    func start(path: String? = nil) async throws {
        let words = Self.transcriber(locale)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [words]) else { throw Trouble.noLanguage }
        let analyzer = SpeechAnalyzer(modules: [words])
        let (stream, feed) = AsyncStream<AnalyzerInput>.makeStream()
        self.analyzer = analyzer
        self.feed = feed
        reading = Task { [weak self] in
            // Its own name for it, because the closures below run beside this one.
            let me = self
            do {
                for try await r in words.results {
                    let text = String(r.text.characters), final = r.isFinal
                    await MainActor.run { me?.heard(text, final: final) }
                }
            } catch {
                await MainActor.run { me?.end(.failed) }
            }
        }
        try await analyzer.prepareToAnalyze(in: format)
        try await analyzer.start(inputSequence: stream)
        if let path {
            try play(path, into: format, feed: feed)
        } else {
            let from = engine.inputNode.outputFormat(forBus: 0)
            guard from.sampleRate > 0, from.channelCount > 0 else { throw Trouble.noMicrophone }
            hears = try Ears(from: from, to: format, keeps: keepsAudio ? Self.mostAudio : 0, feed: feed, onLevel: onLevel)
            microphone = Self.microphone(engine)
            watching = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in self?.changed() }
            try open(from)
        }
        await MainActor.run { stillQuiet() }
    }

    private func open(_ from: AVAudioFormat) throws {
        guard let ears = hears else { return }
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: from) { buffer, _ in ears.take(buffer) }
        engine.prepare()
        do { try engine.start() } catch { throw Trouble.noMicrophone }
    }

    /// Wireless headphones change how they send sound the moment their microphone opens, and the engine stops for it: the
    /// same microphone goes on. Headphones pulled out or another microphone picked: it stops, rather than going on with
    /// one you didn't choose.
    private func changed() {
        guard !over, hears != nil else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        let from = engine.inputNode.outputFormat(forBus: 0)
        guard from.sampleRate > 0, from.channelCount > 0, Self.microphone(engine) == microphone, (try? hears?.change(from: from)) != nil, (try? open(from)) != nil else { return end(.device) }
    }

    private static func microphone(_ engine: AVAudioEngine) -> String {
        #if os(macOS)
        String(engine.inputNode.auAudioUnit.deviceID)
        #else
        AVAudioSession.sharedInstance().currentRoute.inputs.first?.uid ?? ""
        #endif
    }

    /// Closes the microphone at once and gives the last words, and the sound when it was kept.
    func stop() async -> (text: String, audio: [Float]) {
        close()
        await MainActor.run { over = true; quiet?.invalidate() }
        try? await analyzer?.finalizeAndFinishThroughEndOfInput()
        await reading?.value
        let text = await MainActor.run { Self.join(settled, live) }
        let audio = hears?.sound() ?? []
        hears = nil
        return (text, audio)
    }

    /// Closes the microphone and forgets all of it.
    func drop() async {
        close()
        await MainActor.run { over = true; quiet?.invalidate() }
        reading?.cancel()
        await analyzer?.cancelAndFinishNow()
        hears = nil
    }

    private func close() {
        if let watching { NotificationCenter.default.removeObserver(watching) }
        watching = nil
        file?.cancel()
        if engine.isRunning { engine.stop() }
        if hears != nil, file == nil { engine.inputNode.removeTap(onBus: 0) }
        feed?.finish()
        feed = nil
    }

    @MainActor private func heard(_ text: String, final: Bool) {
        if final {
            settled = Self.join(settled, text)
            live = ""
        } else { live = text }
        stillQuiet()
        guard !over else { return }
        coming.append((settled, live.trimmingCharacters(in: .whitespacesAndNewlines)))
        if !showing { showNext() }
    }

    /// Apple's engine gives the words of the last second all at once, one step for each word. They are shown one after
    /// another, quicker when many wait, so they read as speech and not as a jump. None waits longer than the next group.
    @MainActor private func showNext() {
        guard !over, !coming.isEmpty else { return showing = false }
        showing = true
        let next = coming.removeFirst()
        onWords(next.0, next.1)
        DispatchQueue.main.asyncAfter(deadline: .now() + min(0.08, 0.6 / Double(coming.count + 1))) { MainActor.assumeIsolated { self.showNext() } }
    }

    @MainActor private func stillQuiet() {
        quiet?.invalidate()
        guard !over else { return }
        quiet = Timer.scheduledTimer(withTimeInterval: Self.quietAfter, repeats: false) { [weak self] _ in self?.end(.quiet) }
    }

    /// It can't go on, or has no reason to. Whoever started it then calls stop() for the words.
    private func end(_ why: Ended) {
        DispatchQueue.main.async { [self] in
            guard !over else { return }
            over = true
            quiet?.invalidate()
            onEnd(why)
        }
    }

    static func join(_ a: String, _ b: String) -> String {
        let a = a.trimmingCharacters(in: .whitespacesAndNewlines), b = b.trimmingCharacters(in: .whitespacesAndNewlines)
        // No space between Chinese or Japanese sentences.
        let tight = b.unicodeScalars.first.map { (0x2E80...0x9FFF).contains($0.value) || (0x3000...0x303F).contains($0.value) } ?? false
        return a.isEmpty ? b : b.isEmpty ? a : a + (tight ? "" : " ") + b
    }

    private func play(_ path: String, into format: AVAudioFormat, feed: AsyncStream<AnalyzerInput>.Continuation) throws {
        let sound = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        let ears = try Ears(from: sound.processingFormat, to: format, keeps: keepsAudio ? Self.mostAudio : 0, feed: feed, onLevel: onLevel)
        hears = ears
        let step = AVAudioFrameCount(sound.processingFormat.sampleRate / 12)
        file = Task {
            while !Task.isCancelled {
                guard let b = AVAudioPCMBuffer(pcmFormat: sound.processingFormat, frameCapacity: step) else { return }
                // After the last word a quiet room, as a microphone gives.
                if sound.framePosition >= sound.length {
                    b.frameLength = step
                    for c in 0..<Int(b.format.channelCount) { b.floatChannelData?[c].update(repeating: 0, count: Int(step)) }
                } else if (try? sound.read(into: b, frameCount: step)) == nil { return }
                ears.take(b)
                try? await Task.sleep(for: .milliseconds(83))
            }
        }
    }
}

/// Takes the microphone's buffers on the audio thread: how loud, on to Apple's engine, and a copy at 16 kHz when kept.
@available(macOS 26, iOS 26, *)
private final class Ears: @unchecked Sendable {
    private var engineWay: AVAudioConverter
    private var keepWay: AVAudioConverter?
    private let format: AVAudioFormat
    private let keep: AVAudioFormat
    private let most: Int
    private let feed: AsyncStream<AnalyzerInput>.Continuation
    private let onLevel: (Float) -> Void
    private let lock = NSLock()
    private var kept: [Float] = []
    private var full = false

    init(from: AVAudioFormat, to: AVAudioFormat, keeps: Int, feed: AsyncStream<AnalyzerInput>.Continuation, onLevel: @escaping (Float) -> Void) throws {
        keep = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
        (engineWay, keepWay) = try Self.ways(from, to: to, keep: keeps > 0 ? keep : nil)
        format = to
        most = keeps
        self.feed = feed
        self.onLevel = onLevel
    }

    /// The microphone sends its sound another way from now on. Only while no tap is on it.
    func change(from: AVAudioFormat) throws {
        (engineWay, keepWay) = try Self.ways(from, to: format, keep: most > 0 ? keep : nil)
    }

    private static func ways(_ from: AVAudioFormat, to: AVAudioFormat, keep: AVAudioFormat?) throws -> (AVAudioConverter, AVAudioConverter?) {
        guard let a = AVAudioConverter(from: from, to: to) else { throw Listen.Trouble.noMicrophone }
        let k = keep.flatMap { AVAudioConverter(from: from, to: $0) }
        a.primeMethod = .none // no silence added at the start of every buffer
        k?.primeMethod = .none
        return (a, k)
    }

    func take(_ b: AVAudioPCMBuffer) {
        let v = Self.level(b)
        DispatchQueue.main.async { [onLevel] in onLevel(v) }
        if let out = Self.convert(b, engineWay, format) { feed.yield(AnalyzerInput(buffer: out)) }
        guard let keepWay, let out = Self.convert(b, keepWay, keep), let p = out.floatChannelData?[0] else { return }
        lock.lock(); defer { lock.unlock() }
        guard !full else { return }
        kept.append(contentsOf: UnsafeBufferPointer(start: p, count: Int(out.frameLength)))
        if kept.count > most { full = true; kept = [] }
    }

    /// What was kept, once. Empty when it got too long.
    func sound() -> [Float] {
        lock.lock(); defer { lock.unlock() }
        let out = kept
        kept = []
        return out
    }

    private static func convert(_ b: AVAudioPCMBuffer, _ way: AVAudioConverter, _ to: AVAudioFormat) -> AVAudioPCMBuffer? {
        let room = AVAudioFrameCount((Double(b.frameLength) * to.sampleRate / b.format.sampleRate).rounded(.up)) + 32
        guard b.frameLength > 0, let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: room) else { return nil }
        var given = false
        var error: NSError?
        way.convert(to: out, error: &error) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return b
        }
        return error == nil && out.frameLength > 0 ? out : nil
    }

    /// Quiet room to a raised voice, as 0 to 1.
    private static func level(_ b: AVAudioPCMBuffer) -> Float {
        guard let p = b.floatChannelData?[0], b.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(b.frameLength) { sum += p[i] * p[i] }
        let db = 10 * log10(max(sum / Float(b.frameLength), 1e-10))
        return min(1, max(0, (db + 55) / 40))
    }
}
