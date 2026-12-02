import SwiftUI
import XCTest
@testable import Surfers

/// Picking a bot's model by words, the same cases as the Mac's app/test/model-words.test.ts, on its FAKE_MODELS
/// (app/src/server/agents.ts).
final class ModelWordsTests: XCTestCase {
    private static let e5 = ["low", "medium", "high", "xhigh", "max"]
    private static let fakeModels: [String: [AgentModel]] = [
        "claude": [
            AgentModel(id: "claude-opus-5-5", label: "Opus 5.5", efforts: e5, defaultEffort: "medium", alias: "opus", isDefault: true),
            AgentModel(id: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts: e5, defaultEffort: "medium", alias: "sonnet"),
            AgentModel(id: "claude-haiku-5-5", label: "Haiku 5.5", efforts: e5, defaultEffort: "medium", alias: "haiku"),
        ],
        "codex": [
            AgentModel(id: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: e5 + ["ultra"], defaultEffort: "low", isDefault: true),
            AgentModel(id: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium"),
        ],
        "grok": [AgentModel(id: "grok-4.6", label: "Grok 4.6", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium")],
        "gemini": [AgentModel(id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", efforts: [])],
        "antigravity": [
            AgentModel(id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: []),
            AgentModel(id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: []),
        ],
    ]

    private let sources = ["claude", "codex", "antigravity"].map { ModelSource(agent: $0, models: fakeModels[$0]!) }
    private let bots: [(id: String, name: String)] = [
        (id: "dev", name: "Surfers Dev"),
        (id: "soc", name: "Surfers Social Media Manager"),
        (id: "qa", name: "QA"),
    ]
    private func words(_ t: String) -> ModelWordsResult { ModelWords.read(t, bots: bots, sources: sources) }

    func testGivesEachBotTheModelSaidAfterItsName() {
        let w = words("@Surfers Dev on opus high fix the switch, @Surfers Social Media Manager on sonnet draft a post, @QA test it")
        XCTAssertEqual(w.picks["dev"], ModelPick(agent: "claude", model: "claude-opus-5-5", effort: "high"))
        XCTAssertEqual(w.picks["soc"], ModelPick(agent: "claude", model: "claude-sonnet-5-5"))
        XCTAssertNil(w.picks["qa"])
        XCTAssertNil(w.all)
        XCTAssertEqual(w.spans.count, 2)
    }

    func testReadsBothOrEveryoneOnAsEveryBotAndANamedOneWins() {
        let w = words("@Surfers Dev @Surfers Social Media Manager everyone on sonnet, dev on haiku")
        XCTAssertEqual(w.all, ModelPick(agent: "claude", model: "claude-sonnet-5-5"))
        XCTAssertEqual(w.picks["dev"]?.model, "claude-haiku-5-5")
        XCTAssertEqual(ModelWords.pickFor("soc", words: w)?.model, "claude-sonnet-5-5")
        XCTAssertEqual(ModelWords.pickFor("dev", words: w)?.model, "claude-haiku-5-5")
        XCTAssertEqual(words("@Surfers Dev @QA both on gpt-6 luna").all, ModelPick(agent: "codex", model: "gpt-6-luna"))
    }

    func testNeedsAWordLikeOnOrUseSoNamingModelsIsNotAPick() {
        XCTAssertEqual(words("@Surfers Dev compare sonnet and opus prices").picks, [:])
        XCTAssertEqual(words("@Surfers Dev compare sonnet and opus prices").spans, [])
    }

    func testTreatsAModelSaidBeforeAnyMentionAsEveryone() {
        XCTAssertEqual(words("On opus: @Surfers Dev fix it and @QA test it").all?.model, "claude-opus-5-5")
        XCTAssertEqual(words("ship it using sonnet").all?.model, "claude-sonnet-5-5")
    }

    func testKnowsAINamesIdsAndLabelsAndPicksTheAIDefaultForAnAIName() {
        XCTAssertEqual(words("@QA use chatgpt").picks["qa"], ModelPick(agent: "codex", model: ""))
        XCTAssertEqual(words("@QA use claude").picks["qa"], ModelPick(agent: "claude", model: ""))
        XCTAssertEqual(words("@QA on claude-sonnet-5-5").picks["qa"]?.model, "claude-sonnet-5-5")
        XCTAssertEqual(words("@QA switch to gemini 4 neon").picks["qa"], ModelPick(agent: "antigravity", model: "gemini-4-neon"))
    }

    func testIgnoresAIsThatAreNotConnected() {
        XCTAssertEqual(ModelWords.read("@QA on sonnet", bots: bots, sources: sources.filter { $0.agent != "claude" }).picks, [:])
    }

    func testTagsShortenNamesByTheWordsBotsShare() {
        let names = ["Surfers Dev", "Surfers Social Media Manager", "QA"]
        XCTAssertEqual(Groups.shortName("Surfers Dev", among: names), "Dev")
        XCTAssertEqual(Groups.shortName("Surfers Social Media Manager", among: names), "Social Media Manager")
        XCTAssertEqual(Groups.shortName("QA", among: names), "QA")
        XCTAssertEqual(Groups.shortName("Surfers Dev", among: ["Surfers Dev", "Designer"]), "Surfers Dev")
    }

    func testPutsTheWordsAheadOfATapAndATapAheadOfTheDefault() {
        let taps = ModelWords.cleanPicks(["dev": ["agent": "codex", "model": "gpt-6-luna"], "qa": ["agent": "nope"]])
        XCTAssertNil(taps["qa"])
        XCTAssertEqual(ModelWords.pickFor("dev", words: words("@Surfers Dev fix it"), taps: taps)?.model, "gpt-6-luna")
        XCTAssertEqual(ModelWords.pickFor("dev", words: words("@Surfers Dev on sonnet fix it"), taps: taps)?.model, "claude-sonnet-5-5")
        XCTAssertNil(ModelWords.pickFor("soc", words: words("@Surfers Dev fix it"), taps: taps))
    }

    func testFindsMentionsToPaintOrange() {
        let text = "Ask @surfers-dev and @Surfers Social\u{00A0}now, me@surfers.dev"
        let ns = text as NSString
        let got = Groups.mentionRanges(text, names: ["Surfers Dev", "Surfers Social"]).map { ns.substring(with: $0) }
        XCTAssertEqual(got, ["@surfers-dev", "@Surfers Social"])
        XCTAssertEqual(Groups.mentionRanges("no names here", names: []), [])
    }

    /// Typing after an orange "@Name" in the box: the new words are plain, the caret stays at the end, and a message
    /// that starts with a mention doesn't turn bold all over.
    @MainActor
    func testTypingAfterAMentionIsPlainAndKeepsTheCaret() {
        var text = ""
        let box = ComposerText(placeholder: "", text: Binding(get: { text }, set: { text = $0 }), mentionNames: ["Surfers Dev"])
        let coordinator = box.makeCoordinator()
        let v = PasteTextView()
        v.font = .preferredFont(forTextStyle: .body)
        v.delegate = coordinator
        v.insertText("@Surfers Dev")
        v.insertText(" fix it")
        let ns = v.text as NSString
        XCTAssertEqual(text, "@Surfers Dev fix it")
        XCTAssertEqual(v.selectedRange.location, ns.length, "the caret stays after what you typed")
        func rgb(_ c: Any?) -> [CGFloat] {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            (c as? UIColor)?.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light)).getRed(&r, green: &g, blue: &b, alpha: &a)
            return [r, g, b, a].map { ($0 * 255).rounded() }
        }
        let orange = rgb(UIColor(Theme.motto))
        let mention = rgb(v.textStorage.attribute(.foregroundColor, at: 3, effectiveRange: nil))
        let typed = rgb(v.textStorage.attribute(.foregroundColor, at: ns.length - 1, effectiveRange: nil))
        let typedFont = v.textStorage.attribute(.font, at: ns.length - 1, effectiveRange: nil) as? UIFont
        XCTAssertEqual(mention, orange)
        XCTAssertNotEqual(typed, orange)
        XCTAssertFalse(typedFont?.fontDescriptor.symbolicTraits.contains(.traitBold) ?? true, "plain words after the mention")
        XCTAssertNotEqual(rgb(v.typingAttributes[.foregroundColor]), orange)
    }
}
