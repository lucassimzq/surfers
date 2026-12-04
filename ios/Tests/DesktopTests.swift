import XCTest
@testable import Surfers

/// The computer your crew works on is a Mac or a Windows PC, and every sentence names the one you have.
@MainActor
final class DesktopTests: XCTestCase {
    private let key = "surfers.desktop.os"
    private var before: String?

    override func setUp() async throws {
        before = UserDefaults.standard.string(forKey: key)
        Desktop.forget()
    }

    override func tearDown() async throws {
        Desktop.forget()
        Desktop.note(os: before)
    }

    func testNamesTheComputerByItsSystem() {
        XCTAssertEqual(Desktop.word(os: "macOS 27.1"), "Mac")
        XCTAssertEqual(Desktop.word(os: "Windows 11 Pro"), "PC")
        XCTAssertEqual(Desktop.word(os: "Windows_NT 10.0.26100"), "PC", "what older Windows builds of the app reported")
        XCTAssertEqual(Desktop.word(os: nil), "computer")
        XCTAssertEqual(Desktop.word(os: "Linux 6.8"), "computer")
    }

    func testSaysComputerUntilOneJoinsThenRemembersWhichKind() {
        XCTAssertEqual(Desktop.word, "computer")
        XCTAssertEqual(Desktop.title, "Computer")
        XCTAssertEqual(MacAsleep.headline(nil), "Your computer is asleep")

        Desktop.note(os: "Windows 11 Pro")
        XCTAssertEqual(Desktop.word, "PC")
        XCTAssertEqual(MacAsleep.headline(nil), "Your PC is asleep")
        XCTAssertEqual(RelayError.macOffline.message, "Your PC is asleep or the app is closed there.")
        XCTAssertEqual(AccessWords.title(AccessAsk(kind: "folder"), bot: "Books"), "Books would like to use a folder on your PC")
        Desktop.note(os: nil)
        XCTAssertEqual(Desktop.word, "PC", "a device list that came without the system changes nothing")

        Desktop.note(os: "macOS 27.1")
        XCTAssertEqual(Desktop.word, "Mac")
        XCTAssertEqual(MacAPI.why(RelayError.macOffline), "Your Mac is asleep or the app is closed there.")
    }

    func testAWindowsPCAskingToJoinIsCalledAPC() throws {
        let json = #"[{"id":"d_9","name":"DESKTOP-7","kind":"mac","publicKey":"k","createdAt":1,"state":"waiting","model":"Windows PC","osVersion":"Windows 11 Pro","number":"07"}]"#
        let d = try JSONDecoder().decode([RelayDevice].self, from: Data(json.utf8))[0]
        XCTAssertEqual(d.kindName, "PC")
    }
}
