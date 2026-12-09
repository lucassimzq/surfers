import XCTest
@testable import Surfers

/// The same cases as the Mac app's test/reply-format.test.ts.
final class ReplyFormatTests: XCTestCase {
    func testAnswerLineOnlyWhenMoreFollows() {
        XCTAssertEqual(ReplyFormat.blocks("**Not usually.**\n\nMore here."), [.answer("Not usually."), .paragraph("More here.")])
        XCTAssertEqual(ReplyFormat.blocks("**Done.**"), [.paragraph("**Done.**")])
        XCTAssertEqual(ReplyFormat.blocks("Text first.\n\n**Bold later.**"), [.paragraph("Text first."), .paragraph("**Bold later.**")])
    }

    func testLabelsAShortLineBeforeAList() {
        XCTAssertEqual(
            ReplyFormat.blocks("Intro.\n\nThese look strongest:\n\n1. Kami\n2. Serko"),
            [.paragraph("Intro."), .label("These look strongest:"), .numbered(start: 1, items: ["Kami", "Serko"])]
        )
    }

    func testHeadingsAndBullets() {
        XCTAssertEqual(
            ReplyFormat.blocks("## Why you can pitch staff\nPanels ask:\n- one\n- **two** things\n  that wrap"),
            [.heading("Why you can pitch staff"), .label("Panels ask:"), .bullets(["one", "**two** things that wrap"])]
        )
    }

    func testWarningWithTitle() {
        XCTAssertEqual(
            ReplyFormat.blocks("> [!WARNING] Catch for your visa\n> Hard numbers matter more for you."),
            [.warning(title: "Catch for your visa", body: "Hard numbers matter more for you.")]
        )
        XCTAssertEqual(ReplyFormat.blocks("> [!WARNING]\n> Careful."), [.warning(title: "Watch out", body: "Careful.")])
    }

    func testNoteIsAPlainQuote() {
        XCTAssertEqual(ReplyFormat.blocks("> [!NOTE]\n> Just so you know."), [.quote("Just so you know.")])
    }

    func testNextStepsAtMostThree() {
        XCTAssertEqual(
            ReplyFormat.blocks("Done.\n\n> [!NEXT]\n> - Add a level column\n> - Start the forms\n> - B\n> - C"),
            [.paragraph("Done."), .next(["Add a level column", "Start the forms", "B"])]
        )
    }

    func testUncheckedParts() {
        let parts = ReplyFormat.uncheckedParts("So :unchecked[INZ is strict] for now.")
        XCTAssertEqual(parts.map(\.text), ["So ", "INZ is strict", " for now."])
        XCTAssertEqual(parts.map(\.unchecked), [false, true, false])
    }

    func testCodeStaysAsTyped() {
        XCTAssertEqual(ReplyFormat.blocks("```\n## not a heading\n```"), [.code("## not a heading")])
    }

    /// The copy button on a code block (CodeBlock) copies this: no fence, no language tag, indents kept.
    func testCodeBlockCopiesRawCode() {
        let blocks = ReplyFormat.blocks("Run this:\n\n```sh\ncd app\n  npm ci && npm run build\n```\n\nThen open it.")
        XCTAssertEqual(blocks.compactMap { if case let .code(c) = $0 { return c } else { return nil } }, ["cd app\n  npm ci && npm run build"])
    }

    // Bubbles: the same rules as the Mac (replyBubbles).

    func testShortReplyIsOneBubble() {
        let g = ReplyFormat.bubbles(ReplyFormat.blocks("Done.\n\nI saved all 6."))
        XCTAssertEqual(g.bubbles, [ReplyBubble(kind: .plain, blocks: [.paragraph("Done."), .paragraph("I saved all 6.")])])
        XCTAssertEqual(g.next, [])
    }

    func testHeadingsTablesAndWarningsSplit() {
        let md = "**Six found.**\n\nTop three:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## Things to check\n\n- one\n\n> [!WARNING] Pay\n> Not listed.\n\n> [!NEXT]\n> - Save them"
        let g = ReplyFormat.bubbles(ReplyFormat.blocks(md))
        XCTAssertEqual(g.bubbles.map(\.kind), [.plain, .wide, .plain, .warn])
        XCTAssertEqual(g.bubbles[2].blocks.first, .heading("Things to check"))
        XCTAssertEqual(g.next, ["Save them"])
    }

    func testShortCodeStaysLongCodeGetsItsOwn() {
        XCTAssertEqual(ReplyFormat.bubbles(ReplyFormat.blocks("Run this:\n\n```\nmake app-dev\n```")).bubbles.count, 1)
        let wide = ReplyFormat.bubbles(ReplyFormat.blocks("Run this:\n\n```\n" + String(repeating: "x", count: 80) + "\n```")).bubbles
        XCTAssertEqual(wide.map(\.kind), [.plain, .wide])
    }

    func testLongReplyCutsBetweenParagraphsAndRulesEndABubble() {
        let para = String(repeating: "A sentence that goes on for a while. ", count: 7).trimmingCharacters(in: .whitespaces)
        XCTAssertEqual(ReplyFormat.bubbles(ReplyFormat.blocks([para, para, para, para].joined(separator: "\n\n"))).bubbles.count, 2)
        XCTAssertEqual(ReplyFormat.bubbles(ReplyFormat.blocks("One.\n\n---\n\nTwo.")).bubbles.count, 2)
    }

    func testPlainCopy() {
        XCTAssertEqual(ReplyFormat.plain("Done.\n\n> [!WARNING] Pay\n> Not listed.\n\n> [!NEXT]\n> - Save them"), "Done.\n\n> **Pay**\n> Not listed.")
        XCTAssertEqual(ReplyFormat.plain("So :unchecked[INZ checks] now."), "So INZ checks (not checked) now.")
    }

    func testStamps() {
        let now = Calendar.current.date(from: DateComponents(year: 2027, month: 1, day: 15, hour: 12))!
        XCTAssertTrue(Stamp.label(now.addingTimeInterval(-60), now: now).hasPrefix("Today "))
        XCTAssertTrue(Stamp.label(now.addingTimeInterval(-30 * 86_400), now: now).contains(", "))
    }
}

/// Choice cards and the plain-words helper; the same cases as the Mac app's test/choose-render.test.ts.
final class ChooseRenderTests: XCTestCase {
    static let block = """
    > [!CHOOSE] How should I go ahead?
    > - Build all six: Mac and iPhone, split into a few parallel tasks. (recommended)
    > - Build some: Tell me which numbers.
    > - Something to change: Tell me what to adjust first.
    """

    private func choose(_ text: String) -> (question: String, choices: [ReplyChoice])? {
        for b in ReplyFormat.blocks(text) { if case let .choose(q, c) = b { return (q, c) } }
        return nil
    }

    func testExactBlock() {
        let c = choose(Self.block)
        XCTAssertEqual(c?.question, "How should I go ahead?")
        XCTAssertEqual(c?.choices.map(\.name), ["Build all six", "Build some", "Something to change"])
        XCTAssertEqual(c?.choices[0].line, "Mac and iPhone, split into a few parallel tasks.")
        XCTAssertEqual(c?.choices.map(\.recommended), [true, false, false])
        XCTAssertEqual(ReplyFormat.blocks(Self.block).count, 1)
    }

    func testKeys() {
        let c = choose("> [!CHOOSE] Which?\n> - A · Build it: Now. (recommended)\n> - B · Wait: Later.")
        XCTAssertEqual(c?.choices.map(\.key), ["A", "B"])
        XCTAssertEqual(c?.choices[0].text, "A · Build it")
        XCTAssertEqual(c?.choices[0].recommended, true)
    }

    func testTolerantOptions() {
        let c = choose("> [!CHOOSE]    Which   way?  \n> -   Plain option\n> - Other  (Recommended)  \n> - C. Third: with line")
        XCTAssertEqual(c?.question, "Which way?")
        XCTAssertEqual(c?.choices, [
            ReplyChoice(name: "Plain option"),
            ReplyChoice(name: "Other", recommended: true),
            ReplyChoice(key: "C", name: "Third", line: "with line"),
        ])
    }

    func testWindowsLineEndingsAndMissingBlankLine() {
        XCTAssertEqual(choose(Self.block.replacingOccurrences(of: "\n", with: "\r\n"))?.choices.count, 3)
        let b = ReplyFormat.blocks("Some text here.\n" + Self.block)
        XCTAssertEqual(b.first, .paragraph("Some text here."))
        XCTAssertEqual(choose("Some text here.\n" + Self.block)?.choices.count, 3)
    }

    func testNoQuoteMarkAndPlainLines() {
        XCTAssertEqual(choose("[!CHOOSE] Which?\n- One\n- Two")?.choices.count, 2)
        XCTAssertEqual(choose("Intro\n[!CHOOSE] Which?\n- One")?.choices.count, 1)
        XCTAssertEqual(choose("> [!CHOOSE] Which?\n> One: a\n> Two: b")?.choices.map(\.name), ["One", "Two"])
    }

    func testEveryCardOfAReplyComesBackInOrder() {
        let md = "Two things.\n\n> [!CHOOSE] 1 · Open task?\n> - C1 · Rail\n> - C2 · Line\n\n> [!CHOOSE] 2 · Bubbles?\n> - D · Tint\n> - E · White\n> - F · Messages"
        let g = ReplyFormat.bubbles(ReplyFormat.blocks(md))
        XCTAssertEqual(g.cards.map(\.question), ["1 · Open task?", "2 · Bubbles?"])
        XCTAssertEqual(g.cards.map(\.choices.count), [2, 3])
        XCTAssertEqual(g.bubbles.count, 1)
    }

    func testPicksGoInOneMessageLikeTheMac() {
        let qs = ["1 · Open task?", "2 · Bubbles?"]
        XCTAssertEqual(ReplyFormat.picksText(qs, [0: "C1 · Rail", 1: "D · Tint"]), "1 · Open task? → C1 · Rail\n2 · Bubbles? → D · Tint")
        XCTAssertEqual(ReplyFormat.picksText(qs, [1: "E · White"]), "2 · Bubbles? → E · White")
    }

    func testAfterOtherBlocks() {
        let md = "# Plan\n\nIntro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> [!WARNING] Careful\n> Be sure.\n\n> [!NEXT]\n> - Later\n\n" + Self.block
        let blocks = ReplyFormat.blocks(md)
        XCTAssertNotNil(choose(md))
        XCTAssertTrue(blocks.contains(.next(["Later"])))
        let g = ReplyFormat.bubbles(blocks)
        XCTAssertEqual(g.cards.first?.choices.count, 3)
        XCTAssertEqual(g.next, ["Later"])
        XCTAssertEqual(choose(Self.block + "\n\n> [!NEXT]\n> - Later")?.choices.count, 3)
    }

    func testNoOptionsIsAPlainQuoteWithoutTheMark() {
        XCTAssertEqual(ReplyFormat.blocks("> [!CHOOSE] Which way?\n>\n> "), [.quote("Which way?")])
        XCTAssertEqual(ReplyFormat.blocks("> [!SOMETHING] Hello there"), [.quote("Hello there")])
    }

    func testCopyKeepsTheQuestionAndOptions() {
        let p = ReplyFormat.plain(Self.block)
        XCTAssertFalse(p.contains("[!"))
        XCTAssertTrue(p.hasPrefix("How should I go ahead?\n\n- Build all six"))
    }

    func testReplyWords() {
        XCTAssertEqual(ReplyWords.line(Self.block), "How should I go ahead?")
        XCTAssertEqual(ReplyWords.line("Done with the work.\n\n" + Self.block), "Done with the work. How should I go ahead?")
        XCTAssertEqual(ReplyWords.line("> [!CHOOSE]\n> - A\n> - B"), "Which one?")
        XCTAssertEqual(ReplyWords.line("> [!CHOOSE] Which?\r\n> - A · Build it: x\r\n> - B · Wait: y"), "Which?")
        XCTAssertEqual(ReplyWords.line("[!CHOOSE] Which?\n- A\n- B"), "Which?")
        XCTAssertEqual(ReplyWords.line("All set.\n\n> [!NEXT]\n> - Add a level column\n> - Start forms"), "All set.")
        XCTAssertEqual(ReplyWords.line("> [!NEXT]\n> - a"), "")
        XCTAssertEqual(ReplyWords.line("> [!WARNING] Catch for your visa\n> Hard numbers matter."), "Catch for your visa Hard numbers matter.")
        XCTAssertEqual(ReplyWords.line("> [!NOTE]\n> Just so you know."), "Just so you know.")
        XCTAssertEqual(ReplyWords.line("So :unchecked[INZ is strict] for now."), "So INZ is strict for now.")
        XCTAssertEqual(ReplyWords.line("## Heading\n\n**Not usually.** See `code` and [a link](https://x.y)."), "Heading Not usually. See code and a link.")
        XCTAssertEqual(ReplyWords.line("- one\n- two"), "one two")
        XCTAssertEqual(ReplyWords.chooseQuestion(Self.block), "How should I go ahead?")
        XCTAssertNil(ReplyWords.chooseQuestion("nothing"))
    }

    /// Links in a reply are blue and underlined; the words around them are not.
    @MainActor
    func testLinksLookLikeLinks() {
        let out = ReplyText.inline("See the [Lighthouse report](https://example.com/r) now.")
        let linked = out.runs.filter { $0.link != nil }
        XCTAssertEqual(linked.count, 1)
        XCTAssertEqual(linked.first?.underlineStyle, .single)
        XCTAssertNotNil(linked.first?.foregroundColor)
        XCTAssertTrue(out.runs.filter { $0.link == nil }.allSatisfy { $0.underlineStyle == nil })
    }

    @MainActor
    func testTableRowsDropTheRuleLine() {
        XCTAssertEqual(DocumentText.tableRows("| Page | LCP |\n|---|---|\n| /pricing | 2.6 s |"), [["Page", "LCP"], ["/pricing", "2.6 s"]])
    }
}
