import SwiftUI
import XCTest
@testable import Surfers

/// Autofix on the phone, mirroring the Mac (pr-view.ts autofixLabel, pr-status.ts prPillNote/prPillTone): the new
/// fields read leniently, the chip and PRs pill say the Mac's words, and the spinner sits exactly centred in its chip.
@MainActor
final class AutofixTests: XCTestCase {
    private func pr(_ extra: String = "", id: String = "pr_1", state: String = "open") throws -> PullRequest {
        let json = #"{"id":"\#(id)","taskId":"t_1","folderName":"slowjar","number":214,"url":"https://github.com/o/slowjar/pull/214","state":"\#(state)""# + extra + "}"
        return try JSONDecoder().decode(PullRequest.self, from: Data(json.utf8))
    }

    private func autofix(_ state: String, tries: Int = 1, why: String? = nil, failed: [String]? = nil) -> PrAutofix {
        PrAutofix(state: state, tries: tries, sha: "abc", failed: failed, why: why, at: 1)
    }

    func testReadsAutofixAndToleratesMissingOrOddFields() throws {
        let p = try pr(#","checks":"fail","autofix":{"state":"fixing","tries":2,"sha":"abc","failed":["app tests"],"at":1},"autofixOff":true"#)
        XCTAssertEqual(p.autofix?.state, "fixing")
        XCTAssertEqual(p.autofix?.tries, 2)
        XCTAssertEqual(p.autofix?.failed, ["app tests"])
        XCTAssertEqual(p.autofixOff, true)
        XCTAssertTrue(p.autofixing)
        // Older Macs send neither; a newer Mac's odd shape is nil, never a broken pull request.
        let old = try pr(#","checks":"fail""#)
        XCTAssertNil(old.autofix)
        XCTAssertNil(old.autofixOff)
        XCTAssertFalse(old.autofixing)
        let odd = try pr(#","autofix":"soon","autofixOff":"yes""#)
        XCTAssertNil(odd.autofix)
        XCTAssertNil(odd.autofixOff)
        // Fixing on a merged one isn't fixing.
        XCTAssertFalse(try pr(#","autofix":{"state":"fixing","tries":1,"at":1}"#, state: "merged").autofixing)
    }

    func testSettingReadsAndMissingMeansOn() throws {
        func snap(_ settings: String) throws -> Snapshot {
            try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"settings":\#(settings)}"#.utf8))
        }
        XCTAssertNil(try snap(#"{"tipsSeen":["a"]}"#).prAutofix)
        XCTAssertEqual(try snap(#"{"prAutofix":false}"#).prAutofix, false)
        // A wrong shape only loses the switch, not the tips next to it.
        let odd = try snap(#"{"tipsSeen":["a"],"prAutofix":"off"}"#)
        XCTAssertNil(odd.prAutofix)
        XCTAssertEqual(odd.tipsSeen, ["a"])
        // And a delta carries it.
        let base = try snap(#"{}"#)
        let d = try JSONDecoder().decode(StateDeltaResponse.self, from: Data(#"{"full":false,"cursor":"1:2","settings":{"prAutofix":false}}"#.utf8))
        XCTAssertEqual(base.applying(d).prAutofix, false)
        let p = try pr()
        XCTAssertTrue(PRView.autofixOff(p, setting: false))
        XCTAssertFalse(PRView.autofixOff(p, setting: nil))
        XCTAssertTrue(PRView.autofixOff(try pr(#","autofixOff":true"#), setting: true))
    }

    func testChipWordsMatchTheMac() {
        let fixing = PRView.autofixLabel(autofix("fixing", failed: ["app tests", "lint"]))
        XCTAssertEqual(fixing.text, "Autofix · try 1 of 3")
        XCTAssertEqual(fixing.tone, "wait")
        XCTAssertEqual(fixing.tip, "Fixing app tests, lint")
        XCTAssertNil(PRView.autofixLabel(autofix("fixing")).tip)

        let pushed = PRView.autofixLabel(autofix("pushed", tries: 1))
        XCTAssertEqual(pushed.text, "Autofix pushed a fix · try 1 of 3")
        XCTAssertEqual(pushed.tone, "quiet")

        let after = PRView.autofixLabel(autofix("stopped", tries: 3, why: "Checks still fail after 3 tries."))
        XCTAssertEqual(after.text, "Autofix stopped after 3 tries")
        XCTAssertEqual(after.tone, "fail")
        XCTAssertEqual(after.tip, "Checks still fail after 3 tries.")

        let flaky = PRView.autofixLabel(autofix("stopped", tries: 1, why: "The test is flaky; nothing to fix in the code."))
        XCTAssertEqual(flaky.text, "Autofix stopped")
        XCTAssertEqual(flaky.tip, "The test is flaky; nothing to fix in the code.")
    }

    func testMenuWordsMatchTheMac() throws {
        XCTAssertEqual(PRView.autofixMenuTitle(try pr()), "Turn off autofix for this PR")
        XCTAssertEqual(PRView.autofixMenuTitle(try pr(#","autofixOff":true"#)), "Turn on autofix for this PR")
    }

    func testPillSaysFixingInAmberAndFailingInRed() throws {
        let fixing = try pr(#","checks":"fail","autofix":{"state":"fixing","tries":1,"at":1}"#, id: "a")
        let off = try pr(#","checks":"fail","autofixOff":true"#, id: "b")
        let ready = try pr(#","checks":"pass","mergeable":"clean""#, id: "c")

        XCTAssertEqual(PullRequest.pillNote([fixing, ready])?.text, "· 1 fixing")
        XCTAssertEqual(PullRequest.pillNote([fixing, ready])?.tone, "wait")
        XCTAssertEqual(PullRequest.pillTone([fixing, ready]), "wait")
        // One autofix isn't on stays red, and red wins.
        XCTAssertEqual(PullRequest.pillNote([fixing, off])?.text, "· 1 failing")
        XCTAssertEqual(PullRequest.pillNote([fixing, off])?.tone, "fail")
        XCTAssertEqual(PullRequest.pillTone([fixing, off]), "fail")
        // Pushed or stopped is failing again until checks pass.
        let stopped = try pr(#","checks":"fail","autofix":{"state":"stopped","tries":3,"at":1}"#, id: "d")
        XCTAssertEqual(PullRequest.pillNote([stopped])?.text, "· 1 failing")
        XCTAssertEqual(PullRequest.pillNote([ready])?.text, "· 1 ready")
        XCTAssertEqual(PullRequest.pillNote([ready])?.tone, "ready")
        XCTAssertNil(PullRequest.pillNote([try pr(#","checks":"pending""#)]))
    }

    // MARK: Centred

    private struct Box { var minX = Int.max, maxX = -1, minY = Int.max, maxY = -1; let w: Int, h: Int }

    /// Pixels of `view` rendered at 3x for which `hit(r, g, b, a)` holds, and the render's size.
    private func box<V: View>(_ view: V, name: String, hit: (Int, Int, Int, Int) -> Bool) throws -> Box {
        let renderer = ImageRenderer(content: view.environment(\.colorScheme, .light))
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage?.cgImage, "\(name) didn't render")
        if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], let png = UIImage(cgImage: image).pngData() {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("autofix-\(name).png"))
        }
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        var b = Box(w: w, h: h)
        for y in 0..<h { for x in 0..<w {
            let i = (y * w + x) * 4
            guard hit(Int(px[i]), Int(px[i + 1]), Int(px[i + 2]), Int(px[i + 3])) else { continue }
            b.minX = min(b.minX, x); b.maxX = max(b.maxX, x)
            b.minY = min(b.minY, y); b.maxY = max(b.maxY, y)
        }}
        return b
    }

    /// The spinner's ring alone is centred in its own frame, both ways.
    func testSpinnerRingIsCentredInItsFrame() throws {
        let b = try box(AutofixSpin(arc: 1).foregroundStyle(.black).padding(4).background(.white), name: "spin") { r, _, _, a in a > 200 && r < 100 }
        XCTAssertGreaterThanOrEqual(b.maxX, 0, "no ring pixels found")
        let dx = Double(b.minX + b.maxX + 1) / 2 - Double(b.w) / 2
        let dy = Double(b.minY + b.maxY + 1) / 2 - Double(b.h) / 2
        XCTAssertEqual(dx, 0, "ring is \(dx) px off centre across")
        XCTAssertEqual(dy, 0, "ring is \(dy) px off centre down")
    }

    /// In the amber chip, the ring sits on the chip's middle line, and as far from the chip's left edge as its padding.
    func testSpinnerIsCentredDownTheChip() throws {
        let chip = AutofixChip(autofix: autofix("fixing"), arc: 1)
        // Theme.wait in light mode is E8930C: strong amber. The chip's 14% fill and the darker words don't match.
        let b = try box(chip, name: "chip-fixing") { r, g, bl, a in a > 200 && r > 200 && g > 110 && g < 180 && bl < 70 }
        XCTAssertGreaterThanOrEqual(b.maxX, 0, "no ring pixels found")
        let dy = Double(b.minY + b.maxY + 1) / 2 - Double(b.h) / 2
        XCTAssertEqual(dy, 0, "spinner is \(dy) px off the chip's middle")
        // 9pt padding and a 10pt ring: its centre 14pt in, give or take its 1.6pt stroke's antialiasing.
        let cx = Double(b.minX + b.maxX + 1) / 2
        XCTAssertEqual(cx, 14 * 3, accuracy: 0.5, "spinner centre is at \(cx / 3)pt, not 14pt")
        XCTAssertEqual(b.h, 22 * 3)
    }

    /// The pull request's page with autofix fixing, pushed and stopped, and the PRs pill, light and dark, for a look.
    func testAutofixShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        AutofixSpin.still = true
        defer { AutofixSpin.still = false }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let cases: [(String, String)] = [
            ("fixing", #","checks":"fail","branch":"fix/login","base":"main","title":"Fix the login button","autofix":{"state":"fixing","tries":1,"failed":["app tests"],"at":1}"#),
            ("pushed", #","checks":"pending","branch":"fix/login","base":"main","title":"Fix the login button","autofix":{"state":"pushed","tries":1,"at":1}"#),
            ("stopped", #","checks":"fail","branch":"fix/login","base":"main","title":"Fix the login button","autofix":{"state":"stopped","tries":3,"why":"Checks still fail after 3 tries.","at":1}"#),
        ]
        for style in [UIUserInterfaceStyle.dark, .light] {
            for (name, extra) in cases {
                let p = try pr(extra)
                let store = AppStore()
                var snap = Snapshot()
                snap.prs = [p]
                store.preview(snap)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { PRDetailView(pr: p) }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(1.2))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("pr-\(style == .dark ? "dark" : "light")-\(name).png"))
                w.isHidden = true
            }
        }
    }
}
