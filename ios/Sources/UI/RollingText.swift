import SwiftUI

/// A number that rolls when it changes, as on the Mac (Num in app/src/ui/num.tsx): only the digits that differ move, up
/// when it grew and down when it fell. The room it takes is the new number's at once, so nothing around it slides. It
/// plays only what you see: a number is simply there when its screen opens, and with Reduce Motion it just changes.
struct RollingText: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    private let words: String
    private let value: Double
    /// Every digit as wide as the next, so numbers under each other line up. Off in a badge, where a 1 would stand loose.
    private let fixed: Bool

    /// "42%", "3/5", "99+": it goes up or down by its first number.
    init(_ words: String, fixed: Bool = true) {
        self.words = words
        self.fixed = fixed
        value = Self.value(words)
    }

    init(_ number: Int) { self.init("\(number)") }

    static func value(_ words: String) -> Double { Double(words.prefix { $0.isNumber || $0 == "." }) ?? 0 }

    var body: some View {
        (fixed ? Text(words).monospacedDigit() : Text(words))
            .contentTransition(calm ? .identity : .numericText(value: value))
            .animation(calm ? nil : Motion.move, value: words)
    }
}
