import CryptoKit
import Foundation
import whisper

/// The second look, when you stop: Whisper (an open model, on this Mac) hears the same sound again with your crew's and
/// project's names as hints, which Apple's engine takes no notice of. Off until you ask for its download.
final class Names: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    /// Pinned, so everyone gets the file that was tested: this commit of the repo, this size, this checksum.
    static let address = URL(string: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin")!
    static let bytes: Int64 = 574_041_195
    static let sum = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"

    private let folder: URL
    private let tell: ([String: Any]) -> Void
    private var model: OpaquePointer?
    private var getting: URLSessionDownloadTask?
    private var said = -1
    private var tries = 0
    private let work = DispatchQueue(label: "names")
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)

    init(folder: URL, tell: @escaping ([String: Any]) -> Void) {
        self.folder = folder
        self.tell = tell
    }

    var file: URL { folder.appendingPathComponent("names-\(Self.sum.prefix(12)).bin") }
    /// The right size is enough here: the checksum was checked before the file got its name.
    var have: Bool { ((try? FileManager.default.attributesOfItem(atPath: file.path)[.size]) as? Int64) == Self.bytes }
    var busy: Bool { getting != nil }

    func news(_ more: [String: Any] = [:]) {
        var m: [String: Any] = ["is": "names", "have": have]
        if getting != nil { m["pct"] = max(0, said) }
        tell(m.merging(more) { $1 })
    }

    // MARK: The download

    func get() {
        guard !have, getting == nil else { return news() }
        let room = (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage ?? .max
        guard room > Self.bytes * 2 else { return news(["error": "Not enough free space on this Mac."]) }
        tries = 0
        begin(nil)
    }

    private func begin(_ rest: Data?) {
        said = -1
        getting = rest.map { session.downloadTask(withResumeData: $0) } ?? session.downloadTask(with: Self.address)
        getting?.resume()
        news()
    }

    func giveUp() {
        getting?.cancel()
        getting = nil
        news()
    }

    func delete() {
        giveUp()
        work.sync { if let model { whisper_free(model) }; model = nil }
        try? FileManager.default.removeItem(at: file)
        news()
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didWriteData: Int64, totalBytesWritten n: Int64, totalBytesExpectedToWrite: Int64) {
        let pct = Int(n * 100 / Self.bytes)
        guard downloadTask === getting, pct != said else { return }
        said = min(99, pct)
        news()
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo at: URL) {
        guard downloadTask === getting else { return }
        getting = nil
        do {
            guard (downloadTask.response as? HTTPURLResponse).map({ (200..<300).contains($0.statusCode) }) ?? true, try Self.checksum(at) == Self.sum else { throw CocoaError(.fileReadCorruptFile) }
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: file)
            try FileManager.default.moveItem(at: at, to: file)
            // The Mac prepares a new model once, which takes some seconds: now, not after your first words.
            warm()
            news()
        } catch { news(["error": "The download didn’t arrive whole. Try again."]) }
    }

    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, task === getting else { return }
        getting = nil
        // The connection dropped: carry on from there, a few times.
        if tries < 3, let rest = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
            tries += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if self.getting == nil { self.begin(rest) } }
            return
        }
        news(["error": "The download stopped. Check your connection and try again."])
    }

    private static func checksum(_ url: URL) throws -> String {
        let f = try FileHandle(forReadingFrom: url)
        defer { try? f.close() }
        var h = SHA256()
        while let d = try f.read(upToCount: 1 << 22), !d.isEmpty { h.update(data: d) }
        return h.finalize().map { String(format: "%02x", $0) }.joined()
    }

    // MARK: The second look

    /// Reads the model into memory while you talk, so the wait after you stop is only the look itself.
    func warm() { work.async { self.load() } }

    private func load() {
        guard model == nil, have else { return }
        whisper_log_set({ _, _, _ in }, nil)
        var p = whisper_context_default_params()
        p.use_gpu = true
        p.flash_attn = true
        model = whisper_init_from_file_with_params(file.path, p)
    }

    /// The words it hears in the sound, or nil when it can't. `language`: two letters, so it never guesses another one.
    func hear(_ sound: [Float], names: [String], language: String, then: @escaping (String?) -> Void) {
        work.async {
            self.load()
            let done = { (t: String?) in DispatchQueue.main.async { then(t) } }
            // Shorter than this has no words in it, and Whisper makes some up.
            guard let model = self.model, sound.count > 16_000 / 2, whisper_lang_id(language) >= 0 else { return done(nil) }
            var p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY)
            p.print_progress = false
            p.print_realtime = false
            p.print_timestamps = false
            p.no_timestamps = true
            p.suppress_blank = true
            p.carry_initial_prompt = true
            p.n_threads = Int32(max(2, min(6, ProcessInfo.processInfo.activeProcessorCount - 2)))
            // Whisper wants at least a second.
            let sound = sound.count < 17_000 ? sound + [Float](repeating: 0, count: 17_000 - sound.count) : sound
            let ok = language.withCString { lang in
                (names.joined(separator: ", ") + ".").withCString { hint in
                    p.language = lang
                    p.initial_prompt = names.isEmpty ? nil : hint
                    return whisper_full(model, p, sound, Int32(sound.count)) == 0
                }
            }
            guard ok else { return done(nil) }
            let text = (0..<whisper_full_n_segments(model)).map { String(cString: whisper_full_get_segment_text(model, $0)) }.joined()
            done(text.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }
}
