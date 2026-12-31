import XCTest
@testable import Surfers

/// Progress notes: the Mac's flag, which turn's worked row each note folds into, the live line, and "9 updates".
final class ProgressNotesTests: XCTestCase {
    private func decode(_ json: String) throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(json.utf8))
    }

    private func msg(_ id: String, _ role: String, _ text: String = "", at: Double = 0, progress: Bool? = nil, live: Bool? = nil, phases: [(String, Double)] = []) -> Message {
        var o: [String: Any] = ["id": id, "projectId": "p", "role": role, "text": text, "at": at]
        if let progress { o["progress"] = progress }
        if let live {
            o["run"] = ["live": live, "startedAt": at, "endedAt": at + 60_000,
                        "phases": phases.map { ["title": $0.0, "state": live ? "live" : "done", "steps": ["Ran make test"], "startedAt": $0.1] }]
        }
        return try! JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: o))
    }

    // MARK: Decoding

    func testDecodesWithAndWithoutTheFlag() throws {
        let old = try decode(#"{"id":"a","projectId":"p","role":"assistant","text":"Done.","at":1}"#)
        XCTAssertNil(old.progress)
        XCTAssertFalse(old.isProgressNote, "older Macs never send it: a normal message")
        let note = try decode(#"{"id":"b","projectId":"p","role":"assistant","text":"Now the pane UI.","at":1,"progress":true}"#)
        XCTAssertEqual(note.progress, true)
        XCTAssertTrue(note.isProgressNote)
        let off = try decode(#"{"id":"c","projectId":"p","role":"assistant","text":"Done.","at":1,"progress":false}"#)
        XCTAssertFalse(off.isProgressNote)
        // A wrong shape doesn't break the snapshot.
        let odd = try decode(#"{"id":"d","projectId":"p","role":"assistant","text":"Done.","at":1,"progress":"yes"}"#)
        XCTAssertNil(odd.progress)
    }

    func testNeverFoldsQuestionsAndCards() {
        XCTAssertFalse(msg("q", "assistant", "Which port should it use?", progress: true).isProgressNote)
        XCTAssertFalse(msg("n", "assistant", "Built it.\n\n> [!NEXT]\n> - Merge it", progress: true).isProgressNote)
        XCTAssertFalse(msg("c", "assistant", "> [!CHOOSE] Which way?\n> - A · Drag\n> - B · Button", progress: true).isProgressNote)
        XCTAssertFalse(msg("r", "run", "", progress: true, live: false).isProgressNote, "only replies fold")
        XCTAssertFalse(msg("f", "form", "", progress: true).isProgressNote)
        XCTAssertFalse(msg("a", "artifact", "Mock", progress: true).isProgressNote)
        XCTAssertFalse(msg("k", "card", "", progress: true).isProgressNote)
    }

    // MARK: Grouping

    /// You ask; it says what it is doing, runs a tool, says more, runs another, then answers.
    private func turn(live: Bool) -> [Message] {
        [
            msg("u", "user", "Build the pane", at: 1000),
            msg("r", "run", at: 1000, live: live, phases: [("Edited files", 2500), ("Ran commands", 4500)]),
            msg("t1", "assistant", "Now writing the server side.", at: 2000, progress: true),
            msg("t2", "assistant", "Unit tests pass. Now trying it on real containers…", at: 4000, progress: true),
        ] + (live ? [] : [msg("ans", "assistant", "Done: the pane works.", at: 6000)])
    }

    func testFoldsNotesIntoTheirTurnsRun() {
        let l = ProgressNotes.layout(turn(live: false), busy: false)
        XCTAssertEqual(l.shown.map(\.id), ["u", "r", "ans"], "notes aren't bubbles; the answer is")
        XCTAssertEqual(l.notes["r"]?.map(\.id), ["t1", "t2"])
        XCTAssertNil(l.live, "nothing runs")
    }

    func testEachTurnKeepsItsOwnNotes() {
        let second = [
            msg("u2", "user", "Again", at: 10_000),
            msg("r2", "run", at: 10_000, live: false, phases: [("Ran commands", 10_500)]),
            msg("t3", "assistant", "Checking once more.", at: 11_000, progress: true),
            msg("ans2", "assistant", "Still fine.", at: 12_000),
        ]
        let l = ProgressNotes.layout(turn(live: false) + second, busy: false)
        XCTAssertEqual(l.notes["r"]?.map(\.id), ["t1", "t2"])
        XCTAssertEqual(l.notes["r2"]?.map(\.id), ["t3"])
        XCTAssertEqual(l.shown.map(\.id), ["u", "r", "ans", "u2", "r2", "ans2"])
    }

    func testOlderMacsShowEverything() {
        let plain = turn(live: false).map { m in
            var m = m
            m.progress = nil
            return m
        }
        let l = ProgressNotes.layout(plain, busy: false)
        XCTAssertEqual(l.shown, plain)
        XCTAssertTrue(l.notes.isEmpty)
    }

    func testAFinishedTurnWithoutARunKeepsItsNotes() {
        let list = [msg("u", "user", "Hi", at: 1), msg("t", "assistant", "Looking.", at: 2, progress: true), msg("a", "assistant", "Hello.", at: 3)]
        XCTAssertEqual(ProgressNotes.layout(list, busy: false).shown.map(\.id), ["u", "t", "a"], "no row to fold into, so nothing is lost")
    }

    // MARK: Live line

    func testLiveLineIsTheNewestNoteOfTheRunningTurn() {
        let l = ProgressNotes.layout(turn(live: true), busy: true)
        XCTAssertEqual(l.live, "Unit tests pass. Now trying it on real containers…")
        XCTAssertEqual(l.shown.map(\.id), ["u", "r"])
    }

    func testNoLiveLineWithoutNotesOrWhenDone() {
        XCTAssertNil(ProgressNotes.layout(Array(turn(live: true).prefix(2)), busy: true).live, "none yet: today's label stays")
        XCTAssertNil(ProgressNotes.layout(turn(live: false), busy: false).live)
        // An older turn's notes never become the live line of a new one.
        let next = turn(live: false) + [msg("u2", "user", "More", at: 9000), msg("r2", "run", at: 9000, live: true, phases: [("Ran commands", 9100)])]
        XCTAssertNil(ProgressNotes.layout(next, busy: true).live)
    }

    func testLiveLineBeforeTheRunShows() {
        let list = [msg("u", "user", "Go", at: 1), msg("t", "assistant", "**Now** the `pane` UI.", at: 2, progress: true)]
        let l = ProgressNotes.layout(list, busy: true)
        XCTAssertEqual(l.shown.map(\.id), ["u"])
        XCTAssertEqual(l.live, "Now the pane UI.", "one plain line")
    }

    func testRunShowsAtEndIgnoresNotes() {
        XCTAssertTrue(Array(turn(live: true)).runShowsAtEnd, "a note after the last step doesn't hide the spinner")
    }

    func testNextCardSkipsNotes() {
        XCTAssertEqual(NextCard.place(turn(live: false)).replyId, "ans")
        XCTAssertNil(NextCard.place(turn(live: true)).replyId)
    }

    // MARK: Words for you

    /// What it does first stays where it was said, during the turn and after it, and is never the reply.
    func testToldNotesShowAndAreNeverTheReply() {
        for live in [true, false] {
            var list = turn(live: live)
            list[2].told = true
            let l = ProgressNotes.layout(list, busy: live)
            XCTAssertEqual(l.shown.map(\.id), live ? ["u", "r", "t1"] : ["u", "r", "t1", "ans"])
            XCTAssertEqual(l.notes["r"]?.map(\.id), ["t2"], "the others still fold")
            XCTAssertTrue(list[2].isProgressNote, "never unread, never notified")
            let look = ChatLook.make(list, busy: live)
            XCTAssertEqual(look.lastReply, live ? nil : "ans")
            XCTAssertEqual(look.latest, live ? nil : "ans")
        }
    }

    func testTheLineGoesBackToTheWorkAfterWordsForYou() {
        var list = turn(live: true)
        list[3].told = true
        XCTAssertNil(ProgressNotes.layout(list, busy: true).live, "older words aren't repeated under newer ones")
    }

    func testSaysHowLongFromAMinuteOn() {
        XCTAssertEqual(ProgressNotes.sofar(since: 0, now: 59_000), "")
        XCTAssertEqual(ProgressNotes.sofar(since: 0, now: 190_000), "3m")
        XCTAssertEqual(ProgressNotes.sofar(since: 0, now: 3_720_000), "1h 2m")
    }

    // MARK: Count and order

    func testUpdatesCount() {
        XCTAssertEqual(ProgressNotes.count(1), "1 update")
        XCTAssertEqual(ProgressNotes.count(9), "9 updates")
    }

    func testTimelineMixesNotesAmongPhases() {
        let list = turn(live: false)
        let run = list[1].run!
        let notes = ProgressNotes.layout(list, busy: false).notes["r"]!
        XCTAssertEqual(ProgressNotes.timeline(phases: run.phases, notes: notes),
                       [.note(notes[0]), .phase(0), .note(notes[1]), .phase(1)])
        XCTAssertEqual(ProgressNotes.timeline(phases: [], notes: notes), notes.map { .note($0) })
    }
}
