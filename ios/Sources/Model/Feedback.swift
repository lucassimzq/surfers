import Foundation

// The rules behind what the app says back after a tap: the line at the bottom, a pick that is on its way, a message
// with a file that didn't attach, a message taken out of the queue. No UIKit, so they can be tested.

/// The short line at the bottom of the screen (NoticeBar).
struct Notice: Identifiable {
    enum Kind: Equatable { case info, error }

    let id = UUID()
    let text: String
    var kind: Kind = .info
    /// Takes back what the line says happened. Set, the line carries Undo.
    var undo: (@MainActor () -> Void)? = nil
    /// Words of yours that have no place left in the app. Set, the line carries Copy.
    var copy: String? = nil

    /// The mark before the words: a warning for a failure, none for the rest.
    var symbol: String? { kind == .error ? "exclamationmark.triangle.fill" : nil }

    /// Long enough to read: 4 seconds, and a second more for each 15 characters past 40, up to 10. With a button, at
    /// least 6: there is a button to reach.
    static func seconds(_ text: String, undo: Bool = false) -> Double {
        let read = min(10, 4 + Double(max(0, text.count - 40)) / 15)
        return undo ? max(6, read) : read
    }
}

/// The answers you tapped on choice cards and Next chips that are on their way, one per chat: while one is held, its
/// card takes no more taps, so a second tap can't send it again.
struct PickLock: Equatable {
    private(set) var held: [String: String] = [:]
    var isEmpty: Bool { held.isEmpty }

    /// The pick on its way in this chat, if any.
    func pick(in chat: String) -> String? { held[chat] }

    /// Holds a pick. False when this chat already has one on its way: that tap is dropped.
    mutating func begin(_ text: String, in chat: String) -> Bool {
        guard held[chat] == nil else { return false }
        held[chat] = text
        return true
    }

    /// The pick went (and the chat shows it), or it didn't: the card takes taps again.
    mutating func end(in chat: String) {
        held[chat] = nil
    }
}

/// Send with a file in the box that didn't attach: asked first, since the message would go without it.
enum AttachGate {
    /// How many files in the box failed. More than none: Send asks.
    static func failed(_ files: [PendingFile]) -> Int {
        files.filter { $0.error != nil }.count
    }

    /// Whether any of them can be tried again (its bytes are still here, and it isn't over a limit).
    static func canRetry(_ files: [PendingFile]) -> Bool {
        files.contains { $0.error != nil && $0.source != nil }
    }

    static func question(_ failed: Int) -> String {
        failed == 1 ? "1 file didn't attach. Send without it?" : "\(failed) files didn't attach. Send without them?"
    }

    static func without(_ failed: Int) -> String {
        failed == 1 ? "Send without it" : "Send without them"
    }
}

/// A message taken out of the queue: its words go back in the message box when the box is empty (and it had no
/// files, which the box can't take back); otherwise the line at the bottom offers Undo.
enum QueueRemove {
    static func backInBox(draft: String?, files: Int) -> Bool {
        files == 0 && (draft ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}
