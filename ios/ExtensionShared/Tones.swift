import SwiftUI
import UIKit

/// The few colours the widget and the Share extension draw with: the same tokens as the app's Theme
/// (Sources/UI/Theme.swift, from design/tokens.json). Theme itself needs the whole app, so these are named again here.
/// Keep the values in step.
enum Tones {
    static let bg = pair(0xFFFFFF, 0x121212)
    static let raised = pair(0xF1F1EE, 0x1E1E1E)
    static let ink = pair(0x1A1B1E, 0xEDEDED)
    static let ink2 = pair(0x565960, 0xA6A6A6)
    static let ink3 = pair(0x6B6E76, 0x8A8A8A)
    static let work = pair(0x2F5BFF, 0x8FA8FF)
    /// Yellow only ever means "needs you".
    static let signal = pair(0xFFD60A, 0xFFD60A)
    static let del = pair(0xB42318, 0xFF8B82)

    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }

    private static func rgb(_ hex: UInt32) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}
