import CoreGraphics
import Foundation

/// A note you pinned on an artifact. Same as the Mac's ArtifactPin in app/src/shared/artifact-notes.ts.
struct ArtifactPin: Equatable, Identifiable {
    /// 1, 2, 3… in the order you dropped them.
    var n: Int
    /// Where on the artifact: 0 to 1 across its width.
    var x: Double
    /// Where on the artifact, in points from the top of the page (scrolled pages included).
    var y: Double
    /// What the page says is there, like `the "Continue" button`. Empty when there's nothing to name.
    var what: String
    var note: String

    var id: Int { n }
}

/// The one chat message your notes and words about an artifact become. Keep in step with the Mac's artifactMessage
/// (app/src/shared/artifact-notes.ts), so the agent reads the same thing from either app.
enum ArtifactNotes {
    /// "At 42% across, 380px down" for a pin with nothing to name.
    static func place(x: Double, y: Double) -> String {
        "At \(Int((min(1, max(0, x)) * 100).rounded()))% across, \(max(0, Int(y.rounded())))px down"
    }

    ///     Make it warmer overall
    ///
    ///     Notes on "Onboarding mock" (v2):
    ///     1. On the "Continue" button: say Get started
    ///     2. At 42% across, 380px down: too grey
    static func message(title: String, version: Int, pins: [ArtifactPin], text: String) -> String {
        let said = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let v = version > 1 ? " (v\(version))" : ""
        let notes = pins.filter { !$0.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if notes.isEmpty { return said.isEmpty ? "" : "About \"\(title)\"\(v): \(said)" }
        let lines = notes.enumerated().map { i, p in
            let note = p.note.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "\\s*\\n\\s*", with: " ", options: .regularExpression)
            return "\(i + 1). \(p.what.isEmpty ? place(x: p.x, y: p.y) : "On " + p.what): \(note)"
        }
        let block = (["Notes on \"\(title)\"\(v):"] + lines).joined(separator: "\n")
        return said.isEmpty ? block : said + "\n\n" + block
    }
}

/// Where the small picture-in-picture window rests: one of the four corners, or tucked into the left or right edge
/// with only a tab showing.
struct PipSpot: Equatable {
    var right = true
    var bottom = true
    var tucked = false

    static let size = CGSize(width: 132, height: 198)
    static let margin: CGFloat = 12
    /// How much of a tucked window still shows.
    static let tab: CGFloat = 26
    /// Kept clear at the bottom: a chat's message box and the pills over it (or the tab bar on Home).
    static let dock: CGFloat = 112

    /// Where the window may rest in a screen of this size: everywhere but the dock, so it never covers Send or Stop.
    /// The layer sits inside the keyboard's safe area, so it moves up with the keyboard too.
    static func area(_ size: CGSize) -> CGRect {
        CGRect(x: 0, y: 0, width: size.width, height: max(Self.size.height + 2 * margin, size.height - dock))
    }

    /// The window's frame in an area (the screen inside its safe area, minus the keyboard).
    func frame(in area: CGRect, size: CGSize = PipSpot.size) -> CGRect {
        let x: CGFloat = tucked
            ? (right ? area.maxX - Self.tab : area.minX + Self.tab - size.width)
            : (right ? area.maxX - Self.margin - size.width : area.minX + Self.margin)
        let y = bottom ? area.maxY - Self.margin - size.height : area.minY + Self.margin
        return CGRect(origin: CGPoint(x: x, y: y), size: size)
    }

    /// Where it settles after a drag: `center` is where the window's middle ended up, `predicted` where the fling
    /// would have carried it. Flung past a side edge, it tucks in on that side; otherwise it goes to the nearest corner.
    static func settle(center: CGPoint, predicted: CGPoint, in area: CGRect, size: CGSize = PipSpot.size) -> PipSpot {
        let right = predicted.x > area.midX
        let bottom = predicted.y > area.midY
        let past = predicted.x < area.minX + size.width * 0.15 || predicted.x > area.maxX - size.width * 0.15
        let flung = abs(predicted.x - center.x) > 40 || center.x < area.minX + size.width * 0.3 || center.x > area.maxX - size.width * 0.3
        return PipSpot(right: right, bottom: bottom, tucked: past && flung)
    }
}
