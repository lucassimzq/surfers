import Foundation

/// Settings kept on this iPhone under their old "ao." names, from before the app was called Surfers. Moved once to
/// their "surfers." names at launch, so nobody loses unsent messages or how they left their briefs.
enum LegacyDefaults {
    static let renamed = [
        "ao.offlineOutbox": "surfers.offlineOutbox",
        "ao.openBriefs": "surfers.openBriefs",
        "ao.foldedBriefs": "surfers.foldedBriefs",
    ]

    /// Copies each old value to its new name unless the new name already has one, then removes the old one.
    static func migrate(_ d: UserDefaults = .standard) {
        for (old, new) in renamed {
            guard let value = d.object(forKey: old) else { continue }
            if d.object(forKey: new) == nil { d.set(value, forKey: new) }
            d.removeObject(forKey: old)
        }
    }
}
