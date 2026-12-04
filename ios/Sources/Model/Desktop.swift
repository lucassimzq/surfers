import Foundation

/// What to call the computer your crew works on. It is a Mac or a Windows PC; the relay passes on which system each
/// device said it runs ("macOS 27.1", "Windows 11 Pro"), and the phone remembers it, so sentences read "your Mac" or
/// "your PC" even before the device list loads. Until a computer has joined, it is just "your computer".
enum Desktop {
    private static let key = "surfers.desktop.os"

    /// "Mac", "PC" or "computer", from a system's name.
    static func word(os: String?) -> String {
        let os = (os ?? "").lowercased()
        if os.hasPrefix("windows") { return "PC" }
        if os.hasPrefix("mac") || os.hasPrefix("darwin") { return "Mac" }
        return "computer"
    }

    /// For the computer on your account.
    static var word: String { word(os: UserDefaults.standard.string(forKey: key)) }

    /// The same word where it stands alone as a name: "Mac", "PC" or "Computer".
    static var title: String { word == "computer" ? "Computer" : word }

    /// Remembers which system the computer on your account runs. Nothing to remember when it didn't say.
    static func note(os: String?) {
        guard let os, !os.isEmpty, os != UserDefaults.standard.string(forKey: key) else { return }
        UserDefaults.standard.set(os, forKey: key)
    }

    /// Signed out: the next account may have another kind of computer.
    static func forget() { UserDefaults.standard.removeObject(forKey: key) }
}
