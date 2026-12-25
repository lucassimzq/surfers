import SwiftUI
import XCTest
@testable import Surfers

/// Markdown artifacts and .md files read as documents (DocFormat, DocumentText), the same blocks the Mac draws.
/// TEST_RUNNER_SURFERS_SHOTS=<folder> keeps shots of the open document and its chat card, light and dark.
@MainActor
final class DocumentTests: XCTestCase {
    /// The fake engine's document (FAKE_DOC in app/src/server/engine.ts), with a picture made here.
    static func sample(picture: String) -> String {
        """
        # Launch plan

        A short plan with **bold**, *italic*, `inline code` and a [link to the docs](https://example.com/docs).

        ## Steps

        1. Build the release
        2. Run the checks
           - Mac tests
           - iPhone tests
        3. Ship it

        - [x] Write the notes
        - [ ] Tell the team

        ## Numbers

        | Area | Owner | Status |
        | --- | --- | ---: |
        | Mac app | Ana | 92% |
        | iPhone app | Ben | 80% |

        > Quotes stand out from the text around them.

        ### Code

        ```ts
        export function greet(name: string): string {
          // Say hello
          return `Hello, ${name}!`;
        }
        ```

        ---

        ![Chart](\(picture))
        """
    }

    static var png: String {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 90)).image { ctx in
            UIColor(red: 0.23, green: 0.51, blue: 0.96, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 90))
            UIColor.white.setFill()
            for (x, f) in [(24.0, 0.45), (64.0, 0.75), (104.0, 0.6)] { ctx.fill(CGRect(x: x, y: 76 - 62 * f, width: 28, height: 62 * f)) }
        }
        return "data:image/png;base64," + image.pngData()!.base64EncodedString()
    }

    func testEveryBlockKeepsItsShape() {
        let blocks = DocFormat.blocks(Self.sample(picture: "data:image/png;base64,AAAA"))
        XCTAssertEqual(blocks[0], .heading(level: 1, text: "Launch plan"))
        XCTAssertEqual(blocks[1], .paragraph("A short plan with **bold**, *italic*, `inline code` and a [link to the docs](https://example.com/docs)."))
        XCTAssertEqual(blocks[2], .heading(level: 2, text: "Steps"))
        XCTAssertEqual(blocks[3], .list([
            DocItem(depth: 0, number: 1, checked: nil, text: "Build the release"),
            DocItem(depth: 0, number: 2, checked: nil, text: "Run the checks"),
            DocItem(depth: 1, number: nil, checked: nil, text: "Mac tests"),
            DocItem(depth: 1, number: nil, checked: nil, text: "iPhone tests"),
            DocItem(depth: 0, number: 3, checked: nil, text: "Ship it"),
        ]))
        XCTAssertEqual(blocks[4], .list([
            DocItem(depth: 0, number: nil, checked: true, text: "Write the notes"),
            DocItem(depth: 0, number: nil, checked: false, text: "Tell the team"),
        ]))
        XCTAssertEqual(blocks[6], .table(rows: [["Area", "Owner", "Status"], ["Mac app", "Ana", "92%"], ["iPhone app", "Ben", "80%"]], aligns: [.leading, .leading, .trailing]))
        XCTAssertEqual(blocks[7], .quote([.paragraph("Quotes stand out from the text around them.")]))
        XCTAssertEqual(blocks[8], .heading(level: 3, text: "Code"))
        guard case let .code(lang, code) = blocks[9] else { return XCTFail("code block: \(blocks[9])") }
        XCTAssertEqual(lang, "ts")
        XCTAssertTrue(code.hasPrefix("export function greet"))
        XCTAssertEqual(blocks[10], .rule)
        XCTAssertEqual(blocks[11], .image(alt: "Chart", url: "data:image/png;base64,AAAA"))
        XCTAssertEqual(blocks.count, 12)
    }

    func testSmallerShapes() {
        // Lazy numbering ("1. 1. 1.") counts up; a numbered list may start anywhere.
        XCTAssertEqual(DocFormat.blocks("1. a\n1. b\n1. c"), [.list([DocItem(depth: 0, number: 1, text: "a"), DocItem(depth: 0, number: 2, text: "b"), DocItem(depth: 0, number: 3, text: "c")])])
        XCTAssertEqual(DocFormat.blocks("4) four\n5) five"), [.list([DocItem(depth: 0, number: 4, text: "four"), DocItem(depth: 0, number: 5, text: "five")])])
        // A rule is never a list item, in any of its spellings.
        XCTAssertEqual(DocFormat.blocks("***\n\n- - -\n\n___"), [.rule, .rule, .rule])
        // Headings drop closing #s; "#tag" isn't one.
        XCTAssertEqual(DocFormat.blocks("## Notes ##\n#tag"), [.heading(level: 2, text: "Notes"), .paragraph("#tag")])
        // A table without outer pipes, and a "\|" inside a cell.
        XCTAssertEqual(DocFormat.blocks("a | b\n:-: | -\n1 \\| 2 | 3"), [.table(rows: [["a", "b"], ["1 | 2", "3"]], aligns: [.center, .leading])])
        // A callout's mark becomes its bold title.
        XCTAssertEqual(DocFormat.blocks("> [!WARNING] Careful\n> It breaks."), [.quote([.paragraph("**Careful**"), .paragraph("It breaks.")])])
        // A picture inside running text reads as a link to it.
        XCTAssertEqual(DocFormat.blocks("See ![the chart](https://x.io/c.png) here"), [.paragraph("See [the chart](https://x.io/c.png) here")])
        // So does one on a line of its own when it is on another site; one in the text itself is drawn.
        XCTAssertEqual(DocFormat.blocks("![The chart](https://x.io/c.png \"Title\")"), [.paragraph("[The chart](https://x.io/c.png)")])
        XCTAssertEqual(DocFormat.blocks("![](http://x.io/c.png)"), [.paragraph("[picture](http://x.io/c.png)")])
        XCTAssertEqual(DocFormat.blocks("![Card](data:image/png;base64,AAAA)"), [.image(alt: "Card", url: "data:image/png;base64,AAAA")])
        // Two spaces at a line's end keep the break; one break alone is a space.
        XCTAssertEqual(DocFormat.blocks("one  \ntwo\nthree"), [.paragraph("one\ntwo three")])
        // An unclosed fence runs to the end.
        XCTAssertEqual(DocFormat.blocks("```\ncode"), [.code(lang: "", text: "code")])
    }

    func testCodeIsColouredInTheMacsSixKinds() throws {
        let lines = try XCTUnwrap(CodeColour.lines("export function greet(name: string): string {\n  // Say hello\n  return `Hi ${name}` + 42;\n}", lang: "ts"))
        XCTAssertEqual(lines.count, 4)
        XCTAssertTrue(lines[0].contains(CodeColour.Run(text: "export", kind: "kw")))
        XCTAssertTrue(lines[0].contains(CodeColour.Run(text: "greet", kind: "fn")))
        XCTAssertEqual(lines[1].last, CodeColour.Run(text: "// Say hello", kind: "com"))
        XCTAssertTrue(lines[2].contains(CodeColour.Run(text: "`Hi ${name}`", kind: "str")))
        XCTAssertTrue(lines[2].contains(CodeColour.Run(text: "42", kind: "num")))
        XCTAssertEqual(lines.flatMap { $0 }.map(\.text).joined(), "export function greet(name: string): string {  // Say hello  return `Hi ${name}` + 42;}")
        // A block comment over lines, and shell's # comments.
        let c = try XCTUnwrap(CodeColour.lines("a /* one\ntwo */ b", lang: "swift"))
        XCTAssertEqual(c[0].last, CodeColour.Run(text: "/* one", kind: "com"))
        XCTAssertEqual(c[1].first, CodeColour.Run(text: "two */", kind: "com"))
        XCTAssertEqual(try XCTUnwrap(CodeColour.lines("npm ci # fresh", lang: "sh"))[0].last, CodeColour.Run(text: "# fresh", kind: "com"))
        // Languages the phone doesn't know stay plain, as on the Mac.
        XCTAssertNil(CodeColour.lines("anything", lang: "brainfuck"))
        XCTAssertNil(CodeColour.lines("anything", lang: ""))
    }

    func testPicturesOnlyDecodeRealImages() {
        XCTAssertNotNil(DocImage.inline(Self.png))
        XCTAssertNil(DocImage.inline("data:image/svg+xml;base64,PHN2Zz4="))
        XCTAssertNil(DocImage.inline("data:text/html;base64,PGI+"))
        XCTAssertNil(DocImage.inline("card.png"))
    }

    /// The open document and its card in the chat, in a real window, light and dark.
    func testShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let json = #"{"id":"d1","projectId":"p","role":"artifact","text":"Launch plan","at":1700000000000,"attachments":[{"id":"doc1","name":"launch-plan.md","size":2048}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        ThumbCache.shared.put("doc1", .text(Self.sample(picture: Self.png)))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let name = style == .dark ? "dark" : "light"
            let store = AppStore()
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Here is the document.").padding(12).background(Theme.raised, in: RoundedRectangle(cornerRadius: 18))
                    ArtifactCard(message: m)
                }
                .padding(16)
            }
            .screenBackground()
            .overlay { ArtifactLayer() }
            .environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(2))
            save(w, dir, "doc-card-\(name)")
            store.openArtifact = m
            try await Task.sleep(for: .seconds(2))
            save(w, dir, "doc-full-\(name)")
            if let scroll = Self.scrollViews(in: w).max(by: { $0.contentSize.height < $1.contentSize.height }) {
                scroll.setContentOffset(CGPoint(x: 0, y: max(0, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)), animated: false)
                try await Task.sleep(for: .seconds(1))
                save(w, dir, "doc-full-end-\(name)")
            }
            store.openArtifact = nil
            w.isHidden = true
        }
    }

    private func save(_ w: UIWindow, _ dir: String, _ name: String) {
        let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    private static func scrollViews(in v: UIView) -> [UIScrollView] {
        ((v as? UIScrollView).map { [$0] } ?? []) + v.subviews.flatMap { scrollViews(in: $0) }
    }
}
