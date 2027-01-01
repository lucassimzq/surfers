import Foundation
import Security

/// Secrets kept on this phone only: the relay token and this iPhone's private key.
enum Keychain {
    #if DEBUG
    /// Tests only: kept in here instead. The Keychain takes nothing from an app that isn't signed, as in the tests.
    nonisolated(unsafe) static var fake: [String: String]?
    #endif

    static func read(service: String, account: String) -> String? {
        #if DEBUG
        if let fake { return fake[account] }
        #endif
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ value: String, service: String, account: String) {
        #if DEBUG
        if fake != nil { return fake![account] = value }
        #endif
        delete(service: service, account: account)
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(value.utf8),
            // Readable after the first unlock, so the app can reconnect when it wakes. Never leaves this phone.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func delete(service: String, account: String) {
        #if DEBUG
        if fake != nil { fake![account] = nil; return }
        #endif
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(q as CFDictionary)
    }
}
