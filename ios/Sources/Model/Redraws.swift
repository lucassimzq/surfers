import Foundation

/// Counts how often the main screens and their rows draw again, for tests (StaySmoothTests): a bot working somewhere
/// else must not redraw the screen you are on. Off outside tests, and compiled out of the release build.
enum Redraws {
    nonisolated(unsafe) static var on = false
    nonisolated(unsafe) private(set) static var counts: [String: Int] = [:]

    @inline(__always)
    static func note(_ name: String) {
        #if DEBUG
        if on { counts[name, default: 0] += 1 }
        #endif
    }

    static func reset() { counts = [:] }
}

/// How many chats are putting an older page in right now, for tests (ChatRealOpenTests): a finger on the chat stops a
/// page from going in, a scroll by code doesn't, so a test waits for one to land before it scrolls again.
enum OlderPages {
    nonisolated(unsafe) private(set) static var loading = 0
    /// How many pages have gone in since the app started (NotificationOpenTests: none under another screen).
    nonisolated(unsafe) private(set) static var went = 0

    @inline(__always)
    static func began() {
        #if DEBUG
        loading += 1
        #endif
    }

    @inline(__always)
    static func wentIn() {
        #if DEBUG
        went += 1
        #endif
    }

    @inline(__always)
    static func ended() {
        #if DEBUG
        loading -= 1
        #endif
    }
}
