import SwiftUI
import XCTest
@testable import Surfers

/// The phone and the Mac draw with one set of colours: every colour both have is the one in design/tokens.json.
final class ThemeTokensTests: XCTestCase {
    func testTheColoursAreTheMacs() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../design/tokens.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("the design folder isn't on this machine") }
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let colours = try XCTUnwrap((all["color"] ?? all["colors"]) as? [String: [String: Any]])
        // The phone's chat ground is the Mac's sheet. The sidebar behind it is grey in the light, so the chat reads as on top.
        let mine: [(String, Color)] = [
            ("sheet", Theme.bg), ("raised", Theme.raised), ("crew", Theme.crew), ("hover", Theme.hover), ("line", Theme.line), ("edge", Theme.edge),
            ("ink", Theme.ink), ("ink2", Theme.ink2), ("ink3", Theme.ink3), ("ink4", Theme.ink4), ("onInk", Theme.onInk), ("work", Theme.work),
            ("signal", Theme.signal), ("need", Theme.need), ("sigsoft", Theme.sigSoft), ("sigink", Theme.sigInk), ("add", Theme.add), ("del", Theme.del),
            ("wait", Theme.wait), ("waitink", Theme.waitInk), ("merge", Theme.merge), ("motto", Theme.motto),
        ]
        for (name, colour) in mine {
            for (look, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
                XCTAssertEqual(hex(colour, style), (colours[look]?[name] as? String)?.uppercased(), "\(name) in the \(look)")
            }
        }
    }

    private func hex(_ colour: Color, _ style: UIUserInterfaceStyle) -> String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(colour).resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02X%02X%02X", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }
}
