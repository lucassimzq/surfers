import Foundation
import Observation
import SwiftUI

/// The reply being written in the open chat, word by word, and the page being made there (owner's pick, 2027-01-01).
///
/// The phone tells the Mac which chat it has open and gets only what is new there. The words come a few times a
/// second and show at an even pace. When the reply is saved, its message takes the bubble's place in the same frame.
/// A Mac from before this answers 404: nothing shows until the message comes, as always.
@MainActor @Observable
final class LiveReply {
    /// What the chat itself reads. It changes only when a bubble comes, is saved or goes, not with every word.
    struct Look: Equatable {
        var on = false
        /// The message it became: the bubble waits until the chat shows that one.
        var saved: String?
    }

    struct Making: Equatable {
        /// Which page this is: a turn can make more than one.
        let n: Int
        var title: String
        var id: String?
        var written = false
    }

    /// Text this short on one line may still turn out to be a step's note: it isn't shown until it is longer than one.
    /// As on the Mac (NOTE_MAX in app/src/ui/live-text.ts).
    nonisolated static let noteMax = 160
    /// Seconds a saved text waits for its message, and one that hears nothing more stays.
    nonisolated static let savedFor = 5.0, quietFor = 15.0
    /// The same for a page: how long a written one waits for its card, and the Mac says it again every 5 seconds.
    nonisolated static let landsIn = 6.0, pageQuiet = 30.0

    /// The chat in front ("p:…" or "t:…").
    private(set) var chat: String?
    private(set) var look = Look()
    private(set) var making: Making?
    /// The words shown so far. Only the bubble reads them.
    private(set) var shown = ""

    /// Asks the Mac for the words of a chat (nil: of none any more), and gets what is being written there right now.
    @ObservationIgnored var ask: ((String?) async throws -> [LiveWords])?
    /// Every word at once, for Reduce Motion.
    @ObservationIgnored var calm: () -> Bool = { false }

    @ObservationIgnored private var turn = ""
    @ObservationIgnored private var text = ""
    /// How far `shown` goes, in UTF-8 units of `text`.
    @ObservationIgnored private var end = 0
    @ObservationIgnored private var asking: UUID?
    /// What came while the Mac was asked: it goes after the answer.
    @ObservationIgnored private var early: [LiveWords] = []
    /// This Mac can't do it. Asked again once the phone has connected again.
    @ObservationIgnored private var tooOld = false
    @ObservationIgnored private var pacing: Task<Void, Never>?
    @ObservationIgnored private var quiet: Task<Void, Never>?
    @ObservationIgnored private var pageTimer: Task<Void, Never>?
    @ObservationIgnored private var pages = 0

    // MARK: Which chat

    /// A chat came on screen, or left it.
    func open(_ chat: String, _ on: Bool) {
        if on {
            guard self.chat != chat else { return }
            self.chat = chat
        } else {
            guard self.chat == chat else { return }
            self.chat = nil
        }
        forget()
        askMac()
    }

    /// The phone has connected to its Mac again: the Mac starts from nothing with every connection.
    func again() {
        tooOld = false
        if chat != nil { askMac() }
    }

    /// Signed out, or another Mac.
    func reset() {
        chat = nil
        tooOld = false
        asking = nil
        early = []
        forget()
    }

    private func askMac() {
        guard let ask, !tooOld else { return }
        let key = chat.flatMap(LiveWords.key(of:))
        let id = UUID()
        asking = id
        early = []
        Task { [weak self] in
            var now: [LiveWords] = []
            var old = false
            do { now = try await ask(key) } catch { old = (error as? APIError)?.status == 404 }
            guard let self, self.asking == id else { return }
            self.asking = nil
            if old { self.tooOld = true }
            let rest = self.early
            self.early = []
            for w in now + rest { self.take(w) }
        }
    }

    // MARK: What the Mac says

    func take(_ w: LiveWords) {
        guard let chat, w.key == LiveWords.key(of: chat) else { return }
        if asking != nil { return early.append(w) }
        switch w.what {
        case .gone:
            if w.turn == turn { gone(softly: true) }
        case .page(let page): take(page)
        case .words(let at, let add, let saved):
            if at == 0 {
                // A new text, or all of it again after a new connection: then the words on screen stay.
                let same = w.turn == turn && !shown.isEmpty && look.saved == nil && add.hasPrefix(shown)
                turn = w.turn
                text = add
                if !same { end = 0; if !shown.isEmpty { shown = "" } }
            } else {
                // Something was missed (the connection dropped a message): all of it again.
                guard w.turn == turn, at == text.utf16.count else { return askMac() }
                text += add
            }
            let on = look.on && end > 0 || Self.isReply(text)
            let next = Look(on: on, saved: saved)
            if look != next { look = next }
            wait(saved == nil ? Self.quietFor : Self.savedFor)
            if on { pace() }
        }
    }

    /// Longer than a step's note, so it is a reply.
    nonisolated static func isReply(_ text: String) -> Bool {
        text.utf16.count > noteMax || text.trimmingCharacters(in: .whitespacesAndNewlines).contains("\n")
    }

    /// The chat shows the message it became.
    func landed(_ id: String) {
        if look.saved == id { gone() }
    }

    /// `softly`: nothing takes its place, so it fades. Its words stay until the next ones, for as long as it does.
    private func gone(softly: Bool = false) {
        quiet?.cancel()
        pacing?.cancel()
        pacing = nil
        turn = ""
        text = ""
        end = 0
        guard look != Look() else { return }
        if softly { Motion.flows { look = Look() } } else { look = Look() }
    }

    private func forget() {
        gone()
        if !shown.isEmpty { shown = "" }
        pageTimer?.cancel()
        if making != nil { making = nil }
    }

    private func wait(_ seconds: Double) {
        quiet?.cancel()
        quiet = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { self?.gone(softly: true) }
        }
    }

    // MARK: The pace

    /// The words come a few times a second and go in at an even pace: each step shows a part of what is left, whole
    /// words at a time, so a batch is read in by the time the next one comes.
    private func pace() {
        if calm() { return show(text.utf8.count) }
        guard pacing == nil, end < text.utf8.count else { return }
        pacing = Task { [weak self] in
            while let self, !Task.isCancelled, self.end < self.text.utf8.count {
                self.show(Self.step(self.text, from: self.end, share: self.look.saved == nil ? 0.16 : 0.4))
                try? await Task.sleep(for: .milliseconds(50))
            }
            if !Task.isCancelled { self?.pacing = nil }
        }
    }

    private func show(_ to: Int) {
        guard to > end || shown.isEmpty, to <= text.utf8.count else { return }
        end = to
        shown = String(text[..<text.utf8.index(text.startIndex, offsetBy: to)])
    }

    /// The end of the next step, in UTF-8 units: past the word it falls in. Never inside a letter, for words written
    /// without spaces.
    nonisolated static func step(_ text: String, from: Int, share: Double) -> Int {
        let units = text.utf8
        let all = units.count
        // The first step fills a line, so the bubble doesn't start narrower than the working line it takes over from.
        let to = min(all, from + max(from == 0 ? 40 : 1, Int((Double(all - from) * share).rounded(.up))))
        var i = units.index(text.startIndex, offsetBy: to)
        var past = 0
        while i < units.endIndex, past < 24, units[i] != 0x20, units[i] != 0x0A {
            i = units.index(after: i)
            past += 1
        }
        if past == 24 { i = units.index(text.startIndex, offsetBy: to) }
        while i < units.endIndex, i.samePosition(in: text) == nil { i = units.index(after: i) }
        return units.distance(from: text.startIndex, to: i)
    }

    // MARK: The page

    private func take(_ page: LiveWords.Page?) {
        guard let page else {
            guard var m = making, !m.written else { return }
            m.written = true
            making = m
            return waitPage(Self.landsIn, for: m.n)
        }
        if let m = making, !m.written {
            let now = Making(n: m.n, title: page.title, id: page.id)
            if now != m { making = now }
        } else {
            pages += 1
            Motion.flows { making = Making(n: pages, title: page.title, id: page.id) }
        }
        waitPage(Self.pageQuiet, for: pages)
    }

    private func waitPage(_ seconds: Double, for n: Int) {
        pageTimer?.cancel()
        pageTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { Motion.flows { self?.pageLanded(n) } }
        }
    }

    /// The chat shows its card.
    func pageLanded(_ n: Int) {
        guard making?.n == n else { return }
        pageTimer?.cancel()
        making = nil
    }

    // MARK: Half-written words

    /// Half-written Markdown made to look right while it grows, as the Mac does (tidyPartial): a bold or code mark
    /// that isn't closed yet is closed for now, and a mark that has only begun (a list's dash, a special block's
    /// first line) waits until there are words after it.
    nonisolated static func tidy(_ text: String) -> String {
        var out = text
        let last = out.lastIndex(of: "\n").map { out[out.index(after: $0)...] } ?? out[...]
        let bare = last.trimmingCharacters(in: .whitespaces)
        if !bare.isEmpty, bare.allSatisfy({ "-*+#>|`~=_".contains($0) }) || (bare.hasPrefix(">") && bare.contains("[!") && !bare.contains("]")) || bare.wholeMatch(of: /\d+[.)]?/) != nil {
            out = String(out[..<last.startIndex])
        }
        var fences = 0
        for line in out.split(separator: "\n", omittingEmptySubsequences: true) {
            let t = line.drop { $0 == " " || $0 == "\t" }
            if t.hasPrefix("```") || t.hasPrefix("~~~") { fences += 1 }
        }
        // Inside a code block nothing is a mark, and one that isn't closed runs to the end.
        if fences % 2 == 1 { return out }
        let tail = out.range(of: "```", options: .backwards).map { out[$0.upperBound...] } ?? out[...]
        if tail.count(of: "`") % 2 == 1 { return out + "`" }
        if tail.count(of: "**") % 2 == 1 {
            // "**" with nothing in it yet would show as stars.
            let trimmed = out.hasSuffix("*") ? String(out.dropLast(out.hasSuffix("**") ? 2 : 1)) : out
            return trimmed.count(of: "**") % 2 == 1 ? trimmed + "**" : trimmed
        }
        return out
    }
}

private extension StringProtocol {
    func count(of mark: String) -> Int {
        var n = 0
        var from = startIndex
        while let r = range(of: mark, range: from..<endIndex) {
            n += 1
            from = r.upperBound
        }
        return n
    }
}
