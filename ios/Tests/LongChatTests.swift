import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// A long chat costs what changed, not how long it is: the shortcuts that make it so give exactly what the long way
/// gives (the look of an open chat made from the one before, a change applied through the kept places, the index made
/// from the one before), and one change in a 20,000-message chat stays inside a loose budget and draws one row.
/// The numbers themselves are in BigChatPerfTests.
@MainActor
final class LongChatTests: XCTestCase {
    override func tearDown() async throws {
        MacAPI.fake = nil
        Redraws.on = false
    }

    // MARK: A made-up chat that changes the ways a real one does

    private var rng = BigChat.Seeded(state: 1)
    private var made = 0
    private var clock = 1_760_000_000_000.0

    private func message(_ role: String, _ extra: [String: Any] = [:]) -> [String: Any] {
        made += 1
        // Mostly seconds apart; sometimes past ten minutes (a new face) or an hour (a time line).
        clock += [5_000, 20_000, 20_000, 700_000, 4_000_000][rng.upTo(5)]
        var m: [String: Any] = ["id": "x\(made)", "projectId": "p", "role": role, "text": "Words \(made) about the page", "at": clock]
        for (k, v) in extra { m[k] = v }
        return m
    }

    private func random() -> [String: Any] {
        switch rng.upTo(12) {
        case 0, 1, 2: return message("user")
        case 3, 4: return message("assistant", ["progress": true])
        case 5: return message("run", ["text": "", "run": ["live": rng.upTo(3) == 0, "startedAt": clock, "phases": [["title": "Working", "state": "live", "steps": ["Read a.swift"]]]]])
        case 6: return message("artifact", ["text": ["Plan", "Report", "Chart"][rng.upTo(3)]])
        case 7: return message("card", ["text": "Task", "cardTaskId": "t\(rng.upTo(4))"])
        case 8: return message("system", ["text": "The app was closed."])
        case 9: return message("assistant", ["text": "Pick one.\n\n> [!CHOOSE] Which?\n> - **A**: first\n> - **B**: second"])
        case 10: return message("assistant", ["text": "👍", "react": ["to": "x\(max(1, made - 1 - rng.upTo(8)))", "later": ["what": "job", "line": "Replies when it ends"]]])
        default: return message("assistant")
        }
    }

    private func decode(_ raw: [[String: Any]]) throws -> [Message] {
        try JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: raw))
    }

    // MARK: The look made from the one before

    /// Whatever happens to a chat, its look made from the look before is the look made from scratch.
    func testALookMadeFromTheOneBeforeIsTheWholeLayout() throws {
        var short = 0
        var whole = 0
        for seed in 1...12 {
            rng = BigChat.Seeded(state: UInt64(seed))
            var raw = (0..<(60 + rng.upTo(200))).map { _ in random() }
            // Decoded once and edited as values, so what didn't change is the very same message, as in the app.
            var msgs = try decode(raw)
            var busy = false
            var under: [String: [String]]? = seed % 3 == 0 ? nil : [:]
            var look = ChatLook.make(msgs, busy: busy, threadsUnder: under)
            for step in 0..<120 {
                let before = ChatLook.Before(raw: msgs, look: look, threadsUnder: under)
                switch rng.upTo(11) {
                case 0, 1, 2:
                    let more = (0...rng.upTo(3)).map { _ in random() }
                    raw += more
                    msgs += try decode(more)
                case 3, 4:
                    // The newest message grows, as a reply does while it streams in.
                    raw[raw.count - 1]["text"] = (raw[raw.count - 1]["text"] as! String) + " and more"
                    msgs[msgs.count - 1] = try decode([raw[raw.count - 1]])[0]
                case 5:
                    let i = raw.count - 1 - rng.upTo(min(10, raw.count))
                    raw[i]["text"] = (raw[i]["text"] as! String) + "!"
                    msgs[i] = try decode([raw[i]])[0]
                case 6:
                    // A live run stays last.
                    if let i = raw.indices.suffix(10).last(where: { raw[$0]["role"] as? String == "run" }) {
                        raw.append(raw.remove(at: i))
                        msgs.append(msgs.remove(at: i))
                    }
                case 7:
                    let i = raw.count - 1 - rng.upTo(min(6, raw.count))
                    raw.remove(at: i)
                    msgs.remove(at: i)
                case 8:
                    busy.toggle()
                case 9:
                    if step % 4 == 0 {
                        // Far back: an old message changes.
                        let i = rng.upTo(raw.count)
                        raw[i]["text"] = (raw[i]["text"] as! String) + "?"
                        msgs[i] = try decode([raw[i]])[0]
                    } else if under != nil, let mine = msgs.last(where: { $0.role == "user" }) {
                        under = under?[mine.id] == nil ? [mine.id: ["t1"]] : [:]
                    }
                default:
                    let more = [message("user"), message("assistant")]
                    raw += more
                    msgs += try decode(more)
                }
                let want = ChatLook.make(msgs, busy: busy, threadsUnder: under)
                if ChatLook.tail(msgs, busy: busy, threadsUnder: under, before: before) != nil { short += 1 } else { whole += 1 }
                look = ChatLook.make(msgs, busy: busy, threadsUnder: under, from: before)
                XCTAssertEqual(look.rows.map(\.id), want.rows.map(\.id), "rows, seed \(seed) step \(step)")
                XCTAssertEqual(look.stamps, want.stamps, "time lines, seed \(seed) step \(step)")
                XCTAssertEqual(look.heads, want.heads, "faces, seed \(seed) step \(step)")
                XCTAssertEqual(look.threadable, want.threadable, "threads, seed \(seed) step \(step)")
                XCTAssertEqual(look.notes, want.notes, "notes, seed \(seed) step \(step)")
                XCTAssertEqual(look, want, "seed \(seed) step \(step)")
                if look != want { return }
            }
        }
        XCTAssertGreaterThan(short, whole, "most changes are laid out from the look before (\(short) of \(short + whole))")
    }

    /// The open choice card found from the end is the one the old rule found (the newest card, if you haven't written since).
    func testTheOpenCardFromTheEndIsTheNewestUnanswered() throws {
        for seed in 20...30 {
            rng = BigChat.Seeded(state: UInt64(seed))
            let msgs = try decode((0..<80).map { _ in random() })
            for n in 1...msgs.count {
                let part = Array(msgs[..<n])
                let newest = part.last { $0.role == "assistant" && $0.progress != true && ChoiceCards.asks($0.text) }
                let old = newest.flatMap { ChoiceCards.isOpen($0, in: part) ? $0.id : nil }
                XCTAssertEqual(ChoiceCards.open(in: part), old, "seed \(seed), \(n) messages")
            }
        }
    }

    // MARK: A change applied through the kept places

    /// The rules of a change, the plain way: remove, then replace or add, then move to the end, then the whole order.
    private func plain(_ list: [Message], _ d: CollectionDelta<Message>) -> [Message] {
        var out = list.filter { !(d.remove ?? []).contains($0.id) }
        for m in d.upsert ?? [] {
            if let i = out.lastIndex(where: { $0.id == m.id }) { out[i] = m } else { out.append(m) }
        }
        if let move = d.moveToEnd {
            let moved = move.compactMap { id in out.first { $0.id == id } }
            out = out.filter { !move.contains($0.id) } + moved
        }
        if let order = d.order { out = order.compactMap { id in out.first { $0.id == id } } }
        return out
    }

    func testChangesThroughTheKeptPlacesMatchThePlainRules() throws {
        rng = BigChat.Seeded(state: 99)
        var snap = Snapshot()
        snap.messages = try decode((0..<40).map { _ in random() })
        var want = snap.messages
        for step in 0..<300 {
            var d = CollectionDelta<Message>()
            let ids = want.map(\.id)
            func some() -> String { ids.isEmpty ? "none" : ids[rng.upTo(ids.count)] }
            switch rng.upTo(8) {
            case 0, 1, 2: d.upsert = try decode((0...rng.upTo(2)).map { _ in random() })
            case 3:
                var m = random()
                m["id"] = some()
                d.upsert = try decode([m])
            case 4: d.remove = [some(), "missing"]
            case 5: d.moveToEnd = Array(Set([some(), some(), "missing"])).sorted()
            case 6:
                var m = random()
                m["id"] = some()
                d.upsert = try decode([m, random()])
                d.remove = [some()]
                d.moveToEnd = [some()]
            default: if step % 10 == 0 { d.order = ids.shuffled().dropLast(1) + ["missing"] } else { d.upsert = try decode([random()]) }
            }
            want = plain(want, d)
            let raw = Data(#"{"full":false,"cursor":"c"}"#.utf8)
            var delta = try JSONDecoder().decode(StateDeltaResponse.self, from: raw)
            delta.collections = StateDeltaCollections(messages: d)
            let base = snap
            snap = snap.applying(delta)
            XCTAssertEqual(snap.messages, want, "step \(step)")
            // An older state applied again (another line from the same state) is right too: it makes its own places.
            if step % 7 == 0 { XCTAssertEqual(base.applying(delta).messages, want, "from the state before, step \(step)") }
            if snap.messages != want { return }
        }
    }

    // MARK: The index made from the one before

    func testTheIndexMadeFromTheOneBeforeIsTheIndexFromScratch() throws {
        var state = BigChat.state(messages: 700)
        var snap = BigChat.snapshot(state)
        let looks: Set<String> = [BigChat.chat, "t:t_0"]
        var index = StateIndex.compute(snap, looks: looks)
        var msgs = state["messages"] as! [[String: Any]]
        let last = msgs.count - 1
        for step in 0..<24 {
            var upsert: [[String: Any]] = []
            var move: [String]?
            var projects: [[String: Any]]?
            switch step % 6 {
            case 0: upsert = [BigChat.streaming(step)]
            case 1: upsert = [BigChat.streaming(step)]; projects = [["id": BigChat.bot, "kind": "bot", "name": "Builder", "face": "k", "leadBusy": step % 4 == 1, "lastActivity": Double(step), "lastLine": "step \(step)"]]
            case 2: upsert = [["id": "n\(step)", "projectId": BigChat.bot, "role": "user", "text": "And now \(step)?", "at": 1_995_000_000_000.0 + Double(step)]]
            case 3: upsert = [["id": "n\(step)", "projectId": BigChat.bot, "role": "assistant", "progress": true, "text": "Looking at \(step).", "at": 1_995_000_000_000.0 + Double(step)]]
            case 4:
                msgs[last - 3]["text"] = "Changed \(step)"
                upsert = [msgs[last - 3], ["id": "n\(step)", "projectId": BigChat.bot, "taskId": "t_0", "role": "assistant", "text": "In the task \(step).", "at": 1_995_000_000_000.0 + Double(step)]]
            default: upsert = [["id": "n\(step)", "projectId": BigChat.other, "role": "assistant", "text": "Elsewhere \(step).", "at": 1_995_000_000_000.0 + Double(step)]]; move = ["n\(step - 3)"]
            }
            let delta = try JSONDecoder().decode(StateDeltaResponse.self, from: BigChat.delta(cursor: "c:\(step)", upsert: upsert, moveToEnd: move, projects: projects))
            snap = snap.applying(delta)
            let fresh = StateIndex.compute(snap, looks: looks)
            index = StateIndex.compute(snap, looks: looks, reusing: index)
            XCTAssertEqual(index.chatMessages, fresh.chatMessages, "chats, step \(step)")
            XCTAssertEqual(index.chatLooks, fresh.chatLooks, "looks, step \(step)")
            XCTAssertEqual(index.chatThreads, fresh.chatThreads, "threads under messages, step \(step)")
            XCTAssertEqual(index.chatArtifactVersions, fresh.chatArtifactVersions, "step \(step)")
            XCTAssertEqual(index.threads, fresh.threads, "step \(step)")
            XCTAssertEqual(index.tasks, fresh.tasks, "tasks, step \(step)")
            XCTAssertEqual(index.projects, fresh.projects, "bots, step \(step)")
            XCTAssertEqual(index.forms, fresh.forms, "step \(step)")
            XCTAssertEqual(index.searchRev, fresh.searchRev, "search, step \(step)")
            XCTAssertEqual(index.board, fresh.board, "step \(step)")
        }
        state = [:]
    }

    // MARK: Small parts

    func testTheStateIsCutOutOfTheAnswerAsBytes() throws {
        let state: [String: Any] = ["projects": [["id": "p", "name": "A \"quoted\" } name \\"]], "messages": [["id": "m", "text": "braces { [ \" ] } and \\\" quotes"]], "n": 1.5]
        let whole = try JSONSerialization.data(withJSONObject: ["full": true, "cursor": "c:1", "state": state, "after": [1, 2]])
        let cut = try XCTUnwrap(StateJSON.slice("state", of: whole))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: cut) as? NSDictionary, state as NSDictionary)
        XCTAssertEqual(StateJSON.slice("cursor", of: whole), Data(#""c:1""#.utf8))
        XCTAssertNil(StateJSON.slice("missing", of: whole))
        XCTAssertNil(StateJSON.slice("state", of: Data("[1,2]".utf8)))
        XCTAssertNil(StateJSON.slice("state", of: Data(#"{"state":{"a":"#.utf8)), "cut short")
        XCTAssertEqual(StateJSON.slice("state", of: Data(" { \"a\" : null , \"state\" : [ 1 , {\"b\":\"]\"} ] } ".utf8)), Data(#"[ 1 , {"b":"]"} ]"#.utf8))
    }

    func testYourWordsAreToldWithoutTrimmingEveryMessage() {
        for (text, words, same) in [("Fix it", "Fix it", true), (" Fix it\n", "Fix it", true), ("Fix it now", "Fix it", false), ("Fix", "Fix it", false),
                                    ("Fix  it", "Fix it", false), ("\n\nFix it", "Fix it", true), ("x Fix it ", "Fix it", false), ("", "", true), (" ", "", true)] {
            XCTAssertEqual(AppStore.said(text, words), same, "\"\(text)\"")
            XCTAssertEqual(AppStore.said(text, words), text.trimmingCharacters(in: .whitespacesAndNewlines) == words, "\"\(text)\"")
        }
    }

    /// The kept copy's log is folded in when it is half as big as the state, not every 384 KB: a long history was
    /// read and written whole every few seconds of a reply streaming in.
    func testALongHistorysLogIsFoldedLessOften() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("long-kept-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let suite = "long-kept-test"
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let cache = SnapshotCache(directory: dir, defaults: UserDefaults(suiteName: suite)!, every: 0)
        let data = BigChat.json(BigChat.state(messages: 4000))
        XCTAssertGreaterThan(data.count, SnapshotCache.foldAt * 4)
        cache.save(data, mac: "mac", cursor: "c:0", force: true)
        let log = dir.appendingPathComponent("surfers-last-deltas.jsonl")
        let one = BigChat.delta(cursor: "c:1", upsert: [BigChat.streaming(60)])
        var sent = 0
        var step = 0
        while sent < SnapshotCache.foldAt * 2 {
            step += 1
            cache.appendDeltaAsync(BigChat.delta(cursor: "c:\(step)", upsert: [BigChat.streaming(60 + step % 3)]), mac: "mac", cursor: "c:\(step)")
            sent += one.count
        }
        cache.settle()
        let size = ((try? FileManager.default.attributesOfItem(atPath: log.path))?[.size] as? Int) ?? 0
        XCTAssertGreaterThan(size, SnapshotCache.foldAt, "the log grew past the old fold size without being folded")
        let kept = try XCTUnwrap(cache.load(mac: "mac"))
        XCTAssertEqual(kept.cursor, "c:\(step)")
        XCTAssertEqual(kept.snap.messages.last?.id, "m_stream", "the changes are read back from the log")
        XCTAssertEqual(kept.snap.messages.last?.text, BigChat.streaming(60 + step % 3)["text"] as? String)
    }

    // MARK: One change in a long chat

    /// A reply growing at the end of a 20,000-message chat: worked out and shown well inside a frame's worth of the
    /// main thread, and far quicker than working the chat out again. Loose budgets (many times what a debug build
    /// on the simulator takes), so they catch the work going back to "as long as the chat", not a slow machine.
    func testOneChangeInALongChatIsQuick() throws {
        let snap = BigChat.snapshot(BigChat.state(messages: 20_000))
        let looks: Set<String> = [BigChat.chat]
        let cold = CACurrentMediaTime()
        let base = StateIndex.compute(snap, looks: looks)
        let whole = (CACurrentMediaTime() - cold) * 1000
        let store = AppStore()
        store.index.watch(chat: BigChat.chat)
        var prev = PerfPipeline.advance(from: snap, index: base, raw: BigChat.delta(cursor: "c:0", upsert: [BigChat.streaming(0)]), looks: looks, base: 0)
        store.show(prev.snap, prev.index)
        var off: [Double] = []
        var main: [Double] = []
        for step in 1...9 {
            let next = PerfPipeline.advance(from: prev.snap, index: prev.index, raw: BigChat.delta(cursor: "c:\(step)", upsert: [BigChat.streaming(step)]), looks: looks, base: store.index.generation)
            off.append(next.times.values.reduce(0, +))
            let t = CACurrentMediaTime()
            store.show(next.snap, next.index, touched: next.touched)
            main.append((CACurrentMediaTime() - t) * 1000)
            XCTAssertEqual(store.index.chat(BigChat.chat).look?.rows.last?.text, BigChat.streaming(step)["text"] as? String)
            XCTAssertEqual(next.touched?.chats, [BigChat.chat], "only the chat that changed is touched")
            prev = next
        }
        let offMid = off.sorted()[off.count / 2]
        let mainMid = main.sorted()[main.count / 2]
        print("LONG one change in 20,000 messages: \(String(format: "%.1f", offMid)) ms off the main thread, \(String(format: "%.2f", mainMid)) ms on it; the whole index \(Int(whole)) ms")
        // Measured on the simulator, debug build (2026-12-05): 1.2 ms off the main thread and 0.09 ms on it, with the
        // whole index at 67 ms. Before the fixes: about 380 ms and 100 ms.
        XCTAssertLessThan(mainMid, 2, "showing one change held the main thread \(mainMid) ms")
        XCTAssertLessThan(offMid, 12, "working out one change took \(offMid) ms")
        XCTAssertLessThan(offMid, whole / 8, "one change costs too much of what the whole chat does (\(offMid) ms of \(whole) ms)")
    }

    /// The same in a real window: each change draws the reply that grew, not the rows around it.
    func testAStreamingReplyInALongChatDrawsOneRow() async throws {
        let mac = DeltaMac(BigChat.state(messages: 20_000))
        mac.install()
        let store = AppStore()
        store.macSaidForTests("changed")
        let loaded = await Wait.until(60) { store.loaded }
        XCTAssertTrue(loaded)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
        w.makeKeyAndVisible()
        let chat = await Wait.chat(in: w, timeout: 60)
        let s = try XCTUnwrap(chat, "the chat drew")
        let ok = await Wait.settled(s, 60)
        XCTAssertTrue(ok)
        // The reply arrives, then grows ten times.
        mac.push(upsert: [BigChat.streaming(0)])
        store.macSaidForTests("changed")
        let first = await Wait.until(30) { PerfPipeline.lastText(store, BigChat.chat) == (BigChat.streaming(0)["text"] as! String).utf8.count }
        XCTAssertTrue(first)
        await Wait.quiet(10, still: 0.5) { Redraws.counts }
        Redraws.reset()
        Redraws.on = true
        for step in 1...10 {
            let want = (BigChat.streaming(step)["text"] as! String).utf8.count
            mac.push(upsert: [BigChat.streaming(step)])
            store.macSaidForTests("changed")
            let got = await Wait.until(30, every: .milliseconds(5)) { PerfPipeline.lastText(store, BigChat.chat) == want }
            XCTAssertTrue(got, "change \(step) reached the chat")
        }
        await Wait.quiet(10, still: 0.5) { Redraws.counts }
        Redraws.on = false
        w.isHidden = true
        print("LONG redraws over 10 changes in 20,000 messages: \(Redraws.counts)")
        XCTAssertLessThanOrEqual(Redraws.counts["MessageRow"] ?? 0, 10, "each change draws the reply that grew: \(Redraws.counts)")
        XCTAssertGreaterThan(Redraws.counts["MessageRow"] ?? 0, 0, "the reply drew")
        XCTAssertEqual(Redraws.counts["ChatLayoutOnMain"] ?? 0, 0, "the chat was laid out on the main thread")
    }

    /// A reply coming in word by word (LiveReply) is drawn by its own bubble: the rows of the long chat above it stay as
    /// they are, and the chat keeps up with the screen while it follows the words down.
    func testAReplyBeingWrittenLeavesTheRowsOfALongChatAlone() async throws {
        let mac = DeltaMac(BigChat.state(messages: 20_000))
        mac.install()
        let store = AppStore()
        store.writing.ask = { _ in [] }
        store.writing.calm = { false }
        store.macSaidForTests("changed")
        let loaded = await Wait.until(60) { store.loaded }
        XCTAssertTrue(loaded)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
        w.makeKeyAndVisible()
        let chat = await Wait.chat(in: w, timeout: 60)
        let s = try XCTUnwrap(chat, "the chat drew")
        let ok = await Wait.settled(s, 60)
        XCTAssertTrue(ok)
        XCTAssertEqual(store.writing.chat, "p:" + BigChat.bot, "the Mac was asked for this chat's words")

        let words = "The trains are earlier in the morning, so the temples come first and the river after lunch. "
        var at = 0
        func say(_ add: String) {
            store.writing.take(LiveWords(key: "lead:" + BigChat.bot, turn: "lt1", what: .words(at: at, add: add, saved: nil)))
            at += add.utf16.count
        }
        // The bubble comes, which may draw the working line's row once.
        say(words + words + "\n\n")
        let came = await Wait.until(10) { store.writing.look.on && store.writing.shown.count > 150 }
        XCTAssertTrue(came)
        await Wait.quiet(10, still: 0.3) { Redraws.counts }
        let from = s.contentSize.height
        Redraws.reset()
        Redraws.on = true
        // Four times a second, as the Mac sends them.
        for i in 0..<16 {
            say(i % 4 == 3 ? words + "\n\n" : words)
            try await Task.sleep(for: .milliseconds(250))
        }
        let all = await Wait.until(10) { store.writing.shown.utf16.count >= at - 2 }
        XCTAssertTrue(all, "every word shows")
        Redraws.on = false
        let end = await Wait.until(10) { abs(s.contentSize.height + s.adjustedContentInset.bottom - s.bounds.height - s.contentOffset.y) < 2 }
        print("LONG a reply word by word in 20,000 messages: \(Redraws.counts), \(Int(s.contentSize.height - from)) pt longer")
        XCTAssertGreaterThan(s.contentSize.height - from, 200, "the bubble grew")
        XCTAssertTrue(end, "the chat followed the words")
        XCTAssertEqual(Redraws.counts["MessageRow"] ?? 0, 0, "no row was drawn again: \(Redraws.counts)")
        XCTAssertEqual(Redraws.counts["ProjectView"] ?? 0, 0, "the screen wasn't either")
        XCTAssertEqual(Redraws.counts["ChatLayoutOnMain"] ?? 0, 0)
        store.writing.open("p:" + BigChat.bot, false)
        w.isHidden = true
    }
}
