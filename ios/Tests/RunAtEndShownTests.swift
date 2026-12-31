import XCTest
@testable import Surfers

/// A chat shows one working indicator for a turn: the working line, or the live run's own row (RunAtEnd.shown).
final class RunAtEndShownTests: XCTestCase {
    /// How many indicators the chat draws for a normal turn: the run's spinner when it ends the chat, and the line.
    private func count(_ s: RunAtEnd.Shown, runAtEnd: Bool) -> Int { (runAtEnd ? 1 : 0) + (s.line == nil ? 0 : 1) }

    func testTheRunAtTheEndIsTheOnlyIndicator() {
        // Nothing else to say: the run's row keeps its phase title.
        var s = RunAtEnd.shown(runAtEnd: true, special: false, live: nil, working: nil)
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: nil))
        XCTAssertEqual(count(s, runAtEnd: true), 1)
        // The newest progress note goes into the run's live row, not under it.
        s = RunAtEnd.shown(runAtEnd: true, special: false, live: "Unit tests pass. Now trying it on real containers…", working: nil)
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: "Unit tests pass. Now trying it on real containers"))
        XCTAssertEqual(count(s, runAtEnd: true), 1)
        // A label the screen passed anyway doesn't bring the line back.
        s = RunAtEnd.shown(runAtEnd: true, special: false, live: nil, working: "Thinking")
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: nil))
        XCTAssertEqual(count(s, runAtEnd: true), 1)
    }

    func testTheMacsOwnStepGoesIntoTheRunsRowBeforeTheNote() {
        var s = RunAtEnd.shown(runAtEnd: true, special: false, live: "Checking the tests", working: "Wrapping up…", appStep: "Wrapping up")
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: "Wrapping up"))
        XCTAssertEqual(count(s, runAtEnd: true), 1)
        s = RunAtEnd.shown(runAtEnd: true, special: false, live: nil, working: "Wrapping up…", appStep: "Wrapping up")
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: "Wrapping up"))
        // The turn is over, or the agent wrote since its last step: the step is the working line, as before.
        s = RunAtEnd.shown(runAtEnd: false, special: false, live: nil, working: "Wrapping up…", appStep: "Wrapping up")
        XCTAssertEqual(s, RunAtEnd.Shown(line: "Wrapping up…", runLabel: nil))
        XCTAssertEqual(count(s, runAtEnd: false), 1)
    }

    func testTheWorkingLineShowsWhenTheRunIsNotAtTheEnd() {
        var s = RunAtEnd.shown(runAtEnd: false, special: false, live: nil, working: "Thinking")
        XCTAssertEqual(s, RunAtEnd.Shown(line: "Thinking", runLabel: nil))
        XCTAssertEqual(count(s, runAtEnd: false), 1)
        // The note comes before the screen's own label, whole.
        let long = String(repeating: "word ", count: 30)
        s = RunAtEnd.shown(runAtEnd: false, special: false, live: long, working: "Thinking")
        XCTAssertEqual(s, RunAtEnd.Shown(line: long, runLabel: nil))
        XCTAssertEqual(count(s, runAtEnd: false), 1)
        // Nobody at work: nothing.
        s = RunAtEnd.shown(runAtEnd: false, special: false, live: nil, working: nil)
        XCTAssertEqual(s, RunAtEnd.Shown())
        XCTAssertEqual(count(s, runAtEnd: false), 0)
    }

    /// Retrying, slow or stalled: the working line says so and holds Retry, so it shows, and the run's row is left alone.
    func testATurnInTroubleKeepsItsWorkingLine() {
        XCTAssertEqual(RunAtEnd.shown(runAtEnd: true, special: true, live: nil, working: nil), RunAtEnd.Shown(line: "Working", runLabel: nil))
        XCTAssertEqual(RunAtEnd.shown(runAtEnd: true, special: true, live: "Reading the logs", working: nil, appStep: "Wrapping up"), RunAtEnd.Shown(line: "Reading the logs", runLabel: nil))
        XCTAssertEqual(RunAtEnd.shown(runAtEnd: false, special: true, live: nil, working: "Thinking"), RunAtEnd.Shown(line: "Thinking", runLabel: nil))
    }

    /// As the Mac's liveRunTitle (app/src/ui/runs.tsx): up to 72 characters, trailing dots and punctuation off.
    func testTheRunsLabelIsShortAndTrimmed() {
        XCTAssertEqual(RunAtEnd.label("  Wrapping up… "), "Wrapping up")
        XCTAssertEqual(RunAtEnd.label("Now the pane UI."), "Now the pane UI")
        XCTAssertEqual(RunAtEnd.label("Next: , ;..."), "Next")
        XCTAssertEqual(RunAtEnd.label("v1.2 is out"), "v1.2 is out", "only the end is trimmed")
        XCTAssertNil(RunAtEnd.label(" … "))
        XCTAssertNil(RunAtEnd.label(""))
        XCTAssertEqual(RunAtEnd.label(String(repeating: "a", count: 72) + "…")?.count, 72)
        XCTAssertNil(RunAtEnd.label(String(repeating: "a", count: 73)))
        XCTAssertEqual(RunAtEnd.label("Both apps are read. " + String(repeating: "a", count: 73)), "Both apps are read", "the first sentence, when the whole is too long")
        // A note too long for the row: the run keeps its phase title, and still no second line.
        let s = RunAtEnd.shown(runAtEnd: true, special: false, live: String(repeating: "a", count: 73), working: nil)
        XCTAssertEqual(s, RunAtEnd.Shown(line: nil, runLabel: nil))
        // A step that is too long falls back to the note.
        XCTAssertEqual(RunAtEnd.shown(runAtEnd: true, special: false, live: "Short note", working: nil, appStep: String(repeating: "a", count: 73)).runLabel, "Short note")
    }
}
