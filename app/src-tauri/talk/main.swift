import AppKit
import AVFoundation
import Speech

// The part of Surfers.app that listens. The shell (src/talk.rs) starts it when the window asks and passes lines of JSON
// both ways: what the window wants comes in, words and levels go out. It has no address, writes no sound to disk, and
// ends when the shell does. The microphone is open only between "listen" and "stop" or "drop", and only while the window
// keeps saying it is still showing that it listens ("beat").
//
//   in   {"do":"status"} {"do":"listen","id":1,"lang":"en-SG","names":["Surfers"],"fix":true} {"do":"beat"}
//        {"do":"stop","id":1} {"do":"drop","id":1} {"do":"names-get"} {"do":"names-stop"} {"do":"names-delete"} {"do":"settings"}
//   out  status, asking, getting, on, level, words, said, better, off, names (see app/src/ui/talk.ts)

/// The window says every 2 seconds that it still shows the listening. Without that for this long, the microphone closes.
let beatEvery: TimeInterval = 7
/// With nothing to do for this long it ends, and gives back the memory.
let idleFor: TimeInterval = 60

setvbuf(stdout, nil, _IOLBF, 0)
func tell(_ m: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: m), let s = String(data: d, encoding: .utf8) else { return }
    print(s)
}

@available(macOS 26, *)
@MainActor final class Helper {
    private let names: Names
    private var now: (id: Int, listen: Listen, fix: Bool, hints: [String], lang: String)?
    /// Asked for, and waiting for your answer or a language. A stop in the meantime ends it before it began.
    private var opening: Int?
    private var beat = Date()
    private var used = Date()
    private var looking = 0
    private let sound = ProcessInfo.processInfo.environment["SURFERS_TALK_FILE"]

    init(folder: URL) {
        names = Names(folder: folder, tell: tell)
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in MainActor.assumeIsolated { self.look() } }
    }

    private func look() {
        if let now, Date().timeIntervalSince(beat) > beatEvery { stop(now.id, why: "window") }
        if now != nil || opening != nil || looking > 0 || names.busy { used = Date() }
        if Date().timeIntervalSince(used) > idleFor { _exit(0) }
    }

    func take(_ m: [String: Any]) {
        used = Date()
        beat = Date()
        let id = m["id"] as? Int ?? 0
        switch m["do"] as? String {
        case "status": Task { await status() }
        case "listen": Task { await listen(id, m) }
        case "stop": stop(id, why: nil)
        case "drop": drop(id)
        case "leave":
            opening = nil
            if let now { drop(now.id) }
        case "names-get": names.get()
        case "names-stop": names.giveUp()
        case "names-delete": names.delete()
        case "settings": NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!)
        default: break
        }
    }

    private func status() async {
        let all = await Listen.languages()
        let mine = await Listen.language(for: Locale.preferredLanguages)
        let list = all.map { ["id": $0.identifier(.bcp47), "name": Locale.current.localizedString(forIdentifier: $0.identifier) ?? $0.identifier] }.sorted { $0["name"]! < $1["name"]! }
        tell(["is": "status", "ok": !all.isEmpty, "langs": list, "lang": mine?.identifier(.bcp47) ?? ""])
        names.news()
    }

    private func listen(_ id: Int, _ m: [String: Any]) async {
        if let now { drop(now.id) }
        opening = id
        let off = { (why: String) in tell(["is": "off", "id": id, "why": why]) }
        defer { if opening == id { opening = nil } }
        if sound == nil {
            guard AVCaptureDevice.default(for: .audio) != nil else { return off("no-microphone") }
            switch AVCaptureDevice.authorizationStatus(for: .audio) {
            case .authorized: break
            case .notDetermined:
                tell(["is": "asking", "id": id])
                guard await AVCaptureDevice.requestAccess(for: .audio) else { return off("not-allowed") }
            default: return off("not-allowed")
            }
        }
        let wanted = (m["lang"] as? String).map { [$0] } ?? []
        guard let lang = await Listen.language(for: wanted + Locale.preferredLanguages) else { return off("no-language") }
        do {
            var got = false
            try await Listen.prepare(lang) { p in got = true; tell(["is": "getting", "id": id, "pct": Int(p * 100)]) }
            // A language took its time to arrive. Listening starts with a press, never by itself later.
            if got { return off("got-language") }
        } catch { return off("language-failed") }
        guard opening == id else { return }
        let fix = m["fix"] as? Bool == true && names.have
        let l = Listen(locale: lang, keepsAudio: fix,
                       onWords: { done, live in tell(["is": "words", "id": id, "done": done, "live": live]) },
                       onLevel: { tell(["is": "level", "id": id, "v": (Double($0) * 100).rounded() / 100]) },
                       onEnd: { why in MainActor.assumeIsolated { self.stop(id, why: why.rawValue) } })
        do { try await l.start(path: sound) } catch {
            await l.drop()
            return off((error as? Listen.Trouble) == .noMicrophone ? "no-microphone" : "failed")
        }
        // Stopped or cancelled while the microphone was opening.
        guard opening == id else { return await l.drop() }
        beat = Date()
        now = (id, l, fix, m["names"] as? [String] ?? [], lang.language.languageCode?.identifier ?? "en")
        tell(["is": "on", "id": id])
        if fix { names.warm() }
    }

    private func stop(_ id: Int, why: String?) {
        if opening == id { opening = nil; return tell(["is": "off", "id": id, "why": "stopped"]) }
        guard let n = now, n.id == id else { return }
        now = nil
        looking += 1
        Task {
            let (text, audio) = await n.listen.stop()
            tell(["is": "said", "id": id, "text": text, "fix": n.fix && !audio.isEmpty && !text.isEmpty, "why": why ?? "stopped"])
            guard n.fix, !audio.isEmpty, !text.isEmpty else { looking -= 1; return }
            names.hear(audio, names: n.hints, language: n.lang) { better in
                tell(["is": "better", "id": id, "text": better ?? ""])
                MainActor.assumeIsolated { self.looking -= 1 }
            }
        }
    }

    private func drop(_ id: Int) {
        if opening == id { opening = nil }
        guard let n = now, n.id == id else { return }
        now = nil
        Task { await n.listen.drop() }
        tell(["is": "off", "id": id, "why": "dropped"])
    }
}

if #available(macOS 26, *) {
    let folder = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSTemporaryDirectory())
    let helper = MainActor.assumeIsolated { Helper(folder: folder) }
    Thread.detachNewThread {
        while let line = readLine() {
            guard let m = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
            DispatchQueue.main.async { MainActor.assumeIsolated { helper.take(m) } }
        }
        _exit(0) // the shell went away. Not exit(): the speech library's own clean-up fails with a model loaded
    }
    RunLoop.main.run()
} else {
    tell(["is": "status", "ok": false])
}
