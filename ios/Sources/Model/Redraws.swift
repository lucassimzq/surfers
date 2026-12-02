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
