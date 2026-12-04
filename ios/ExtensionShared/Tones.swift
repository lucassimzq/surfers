import SwiftUI
import UIKit

/// The few colours the widget and the Share extension draw with: the same tokens as the app's Theme
/// (Sources/UI/Theme.swift, from design/tokens.json). Theme itself needs the whole app, so these are named again here.
/// Keep the values in step.
enum Tones {
    static let bg = pair(0xFAFAF9, 0x16171A)
    static let raised = pair(0xEFEFEC, 0x212327)
    static let hover = pair(0xE2E2DE, 0x2B2E33)
    static let ink = pair(0x141518, 0xF2F3F5)
    static let ink2 = pair(0x50545C, 0xA9ADB6)
    static let ink3 = pair(0x666A73, 0x8A8F99)
    static let onInk = pair(0xFFFFFF, 0x141518)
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
