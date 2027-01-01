import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// Opening the app: iOS's launch picture, the app's first one, and the logo that becomes the cat you were talking to.
@MainActor
final class OpeningTests: XCTestCase {
    /// The two pictures must be the same one, or the logo jumps as the app takes over from iOS.
    func testTheLaunchScreenIsTheAppsFirstPicture() throws {
        let launch = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "UILaunchScreen") as? [String: Any])
        let logo = try XCTUnwrap(UIImage(named: try XCTUnwrap(launch["UIImageName"] as? String)))
        XCTAssertEqual(logo.size, CGSize(width: Opening.logo, height: Opening.logo))
        XCTAssertEqual(launch["UIImageRespectsSafeAreaInsets"] as? Bool, false, "in the middle of the screen, as the app draws it")
        let ground = try XCTUnwrap(UIColor(named: try XCTUnwrap(launch["UIColorName"] as? String)))
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let (a, b) = (rgb(ground.resolvedColor(with: traits)), rgb(UIColor(Theme.bg).resolvedColor(with: traits)))
            for (x, y) in zip(a, b) { XCTAssertEqual(x, y, accuracy: 0.004, "the ground is the chat's, \(style == .dark ? "dark" : "light")") }
        }
    }

    private func rgb(_ c: UIColor) -> [CGFloat] {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        return [r, g, b]
    }

    func testItIsOneCatAllTheWay() {
        XCTAssertEqual(LogoWay.cat(0), 0, "it leaves as the logo")
        XCTAssertEqual(LogoWay.cat(0.2), 0)
        XCTAssertGreaterThan(LogoWay.cat(0.5), 0)
        XCTAssertEqual(LogoWay.cat(0.75), 1, "and is the cat well before it lands")
        XCTAssertLessThan(Motion.left(Opening.way.seconds * Motion.flowSeconds / 0.45), 0.003, "under a point left when the header's own cat takes over")
    }

    func testOnceALaunch() {
        let o = Opening()
        XCTAssertFalse(o.on)
        o.begin()
        XCTAssertTrue(o.on)
        o.end()
        XCTAssertFalse(o.on)
        o.begin()
        XCTAssertFalse(o.on, "the app's first screen can be made again; the opening isn't")
    }

    // MARK: A chat that is drawn stays drawn

    @Observable final class Talk { var list: [Message] = [] }

    private struct Chat: View {
        let talk: Talk
        var body: some View { NavigationStack { MessageList(messages: talk.list) } }
    }

    /// A chat of two messages draws without waiting. Its third used to send it back to its shapes for a moment: it
    /// blinked, and the message box under it was made again, which closed the keyboard.
    func testTheThirdMessageDoesNotStartTheChatAgain() async throws {
        func message(_ i: Int) -> [String: Any] { ["id": "m\(i)", "projectId": "p", "role": i % 2 == 0 ? "user" : "assistant", "at": Double(i), "text": "Message \(i), long enough to be a line of a chat."] }
        func messages(_ n: Int) throws -> [Message] {
            try JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: (0..<n).map(message)))
        }
        let talk = Talk()
        talk.list = try messages(2)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        w.rootViewController = UIHostingController(rootView: Chat(talk: talk).environment(AppStore()))
        w.makeKeyAndVisible()
        defer { w.isHidden = true }
        let first = await Wait.chat(in: w)
        let before = try XCTUnwrap(first)
        let height = before.contentSize.height
        talk.list = try messages(4)
        await Wait.until { before.contentSize.height > height + 20 }
        XCTAssertGreaterThan(before.contentSize.height, height, "the same chat has the new messages")
        XCTAssertNotNil(before.window, "and it is still the one on screen")
    }
}

private extension Duration {
    var seconds: Double { Double(components.seconds) + Double(components.attoseconds) / 1e18 }
}
