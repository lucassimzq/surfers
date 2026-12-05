import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// Times a very long chat (1,000, 10,000 and 100,000 messages; BigChat) through everything the phone does with it:
/// reading the Mac's state, the index, one change from the Mac, the copy kept on the phone, and the real chat in a
/// window (opening, scrolling up, a reply streaming in). It prints numbers and checks nothing: the checks with budgets
/// are in LongChatTests. Skipped unless asked for, since 100,000 messages take minutes in a debug build:
///
///   TEST_RUNNER_SURFERS_PERF=1 xcodebuild test -only-testing:SurfersTests/BigChatPerfTests …
///   TEST_RUNNER_SURFERS_PERF_SIZES=1000,10000 for other sizes; TEST_RUNNER_SURFERS_PERF_OUT=<file> also appends the lines there.
@MainActor
final class BigChatPerfTests: XCTestCase {
    private static var sizes: [Int] {
        (ProcessInfo.processInfo.environment["SURFERS_PERF_SIZES"] ?? "1000,10000,100000").split(separator: ",").compactMap { Int($0) }
    }

    override func setUp() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SURFERS_PERF"] == "1", "set TEST_RUNNER_SURFERS_PERF=1 to time long chats")
    }

    override func tearDown() async throws {
        MacAPI.fake = nil
        Redraws.on = false
    }

    private func say(_ line: String) {
        print("PERF " + line)
        guard let path = ProcessInfo.processInfo.environment["SURFERS_PERF_OUT"], !path.isEmpty else { return }
        let data = Data((line + "\n").utf8)
        if let h = FileHandle(forWritingAtPath: path) {
            h.seekToEndOfFile()
            h.write(data)
            try? h.close()
        } else {
            try? data.write(to: URL(fileURLWithPath: path))
        }
    }

    private func ms(_ work: () -> Void) -> Double {
        let t = CACurrentMediaTime()
        work()
        return (CACurrentMediaTime() - t) * 1000
    }

    private func median(_ xs: [Double]) -> Double { xs.isEmpty ? 0 : xs.sorted()[xs.count / 2] }
    private func f(_ x: Double) -> String { x >= 100 ? String(Int(x.rounded())) : String(format: "%.2f", x) }

    /// The app's memory as iOS counts it against its limit (phys_footprint), in MB.
    static func footprint() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let ok = withUnsafeMutablePointer(to: &info) { p in
            p.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return ok == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : 0
    }

    // MARK: (a) reading the state, (b) the index, one change piece by piece, (d) the copy kept on the phone

    func testReadingIndexingAndKeeping() throws {
        say("build: \(Self.optimized ? "optimized" : "debug (unoptimized)"), a Message in a list is \(MemoryLayout<Message>.size) bytes, its fields \(MemoryLayout<MessageFields>.size) bytes kept once")
        for n in Self.sizes {
            let state = BigChat.state(messages: n)
            let data = BigChat.json(state)
            let all = (state["messages"] as! [[String: Any]]).count
            say("n=\(n) state: \(data.count) bytes of JSON, \(all) messages in all, \(data.count / all) bytes a message")

            var snap = Snapshot()
            let decode = median((0..<3).map { _ in ms { snap = try! JSONDecoder().decode(Snapshot.self, from: data) } })
            say("n=\(n) (a) read the whole state from JSON: \(f(decode)) ms")

            var base: StateIndex.Computed?
            let cold = median((0..<3).map { _ in ms { base = StateIndex.compute(snap, looks: [BigChat.chat]) } })
            say("n=\(n) (b) index, cold, the long chat open: \(f(cold)) ms")
            let closed = median((0..<3).map { _ in ms { _ = StateIndex.compute(snap) } })
            say("n=\(n) (b) index, cold, no chat open: \(f(closed)) ms")

            // One change: the reply at the end grows. Each piece of what AppStore.fetchState does with it.
            let firstRaw = BigChat.delta(cursor: "c:1", upsert: [BigChat.streaming(0)])
            let step1 = PerfPipeline.advance(from: snap, index: base!, raw: firstRaw, looks: [BigChat.chat], base: 0)
            var parts: [String: [Double]] = [:]
            var prev = step1
            let store = AppStore()
            store.index.watch(chat: BigChat.chat)
            store.show(prev.snap, prev.index)
            for step in 1...7 {
                let raw = BigChat.delta(cursor: "c:\(step + 1)", upsert: [BigChat.streaming(step)])
                let next = PerfPipeline.advance(from: prev.snap, index: prev.index, raw: raw, looks: [BigChat.chat], base: store.index.generation)
                for (k, v) in next.times { parts[k, default: []].append(v) }
                parts["main thread: show"] = (parts["main thread: show"] ?? []) + [ms { store.show(next.snap, next.index, touched: next.touched) }]
                prev = next
            }
            for k in parts.keys.sorted() { say("n=\(n) (b/c) one change, \(k): \(f(median(parts[k]!))) ms") }
            let off = parts.filter { !$0.key.hasPrefix("main") }.values.map { median($0) }.reduce(0, +)
            say("n=\(n) (b/c) one change, off the main thread in all: \(f(off)) ms")

            // (d) The copy kept on the phone.
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("perf-kept-" + UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: dir) }
            let suite = "perf-kept-\(n)"
            let cache = SnapshotCache(directory: dir, defaults: UserDefaults(suiteName: suite)!, every: 0)
            say("n=\(n) (d) kept copy, write the whole state: \(f(ms { cache.save(data, mac: "mac", cursor: "c:0", force: true) })) ms")
            say("n=\(n) (d) kept copy, read it back: \(f(ms { _ = cache.load(mac: "mac") })) ms")
            let small = BigChat.delta(cursor: "c:1", upsert: [BigChat.streaming(3)])
            say("n=\(n) (d) kept copy, add one change (\(small.count) bytes): \(f(ms { cache.appendDeltaAsync(small, mac: "mac", cursor: "c:1"); cache.settle() })) ms")
            // A reply streaming in: each change carries the whole reply so far, so the log passes its fold size often.
            let big = BigChat.delta(cursor: "c:2", upsert: [BigChat.streaming(80)])
            var worst = 0.0
            var total = 0.0
            let many = SnapshotCache.foldAt / big.count + 3
            for i in 0..<many {
                let t = ms { cache.appendDeltaAsync(big, mac: "mac", cursor: "c:\(i + 2)"); cache.settle() }
                worst = max(worst, t)
                total += t
            }
            say("n=\(n) (d) kept copy, \(many) changes of \(big.count) bytes (one fold of the log): \(f(total)) ms in all, the slowest \(f(worst)) ms")
            say("n=\(n) (d) kept copy, read back after the fold: \(f(ms { _ = cache.load(mac: "mac") })) ms")
            UserDefaults().removePersistentDomain(forName: suite)
        }
    }

    // MARK: (c) one change, from the Mac saying "changed" to the open chat having it

    func testOneChangeEndToEnd() async throws {
        for n in Self.sizes {
            let mac = DeltaMac(BigChat.state(messages: n))
            mac.install()
            let store = AppStore()
            store.macSaidForTests("changed")
            let loaded = await Wait.until(120, every: .milliseconds(5)) { store.loaded }
            XCTAssertTrue(loaded)
            _ = store.chatLook(BigChat.chat)
            let looked = await Wait.until(120, every: .milliseconds(5)) { store.index.chat(BigChat.chat).look != nil }
            XCTAssertTrue(looked)
            var latency: [Double] = []
            var blocked: [Double] = []
            for step in 0..<12 {
                let m = BigChat.streaming(step)
                let want = (m["text"] as! String).utf8.count
                mac.push(upsert: [m])
                let start = CACurrentMediaTime()
                var last = start
                var worst = 0.0
                store.macSaidForTests("changed")
                while PerfPipeline.lastText(store, BigChat.chat) != want, CACurrentMediaTime() - start < 60 {
                    await Task.yield()
                    let now = CACurrentMediaTime()
                    worst = max(worst, now - last)
                    last = now
                }
                // The first one adds the message; the rest grow it.
                if step > 0 {
                    latency.append((CACurrentMediaTime() - start) * 1000)
                    blocked.append(worst * 1000)
                }
            }
            say("n=\(n) (c) one change end to end (the Mac says changed -> the open chat has it): \(f(median(latency))) ms, the slowest \(f(latency.max() ?? 0)) ms")
            say("n=\(n) (c) one change, longest the main thread was held: \(f(median(blocked))) ms, the slowest \(f(blocked.max() ?? 0)) ms")
            MacAPI.fake = nil
        }
    }

    // MARK: (e) the real chat in a window, (f) memory, (g) rows drawn per change

    /// Every gap between two screen refreshes: the longest, and how many refreshes were missed.
    final class Frames: NSObject {
        private var link: CADisplayLink?
        private var last: CFTimeInterval = 0
        private(set) var worst: CFTimeInterval = 0
        private(set) var dropped = 0
        private(set) var frames = 0
        func start() {
            last = 0
            worst = 0
            dropped = 0
            frames = 0
            link = CADisplayLink(target: self, selector: #selector(tick))
            link?.add(to: .main, forMode: .common)
        }
        @objc private func tick(_ l: CADisplayLink) {
            if last > 0 {
                let gap = l.timestamp - last
                worst = max(worst, gap)
                frames += 1
                let every = max(l.duration, 1.0 / 120)
                dropped += max(0, Int((gap / every).rounded()) - 1)
            }
            last = l.timestamp
        }
        func stop() { link?.invalidate(); link = nil }
        var line: String { "longest frame \(Int((worst * 1000).rounded())) ms, \(dropped) dropped of \(frames + dropped)" }
    }

    func testTheChatInAWindow() async throws {
        for n in Self.sizes {
            let mac = DeltaMac(BigChat.state(messages: n))
            mac.install()
            let store = AppStore()
            store.macSaidForTests("changed")
            let loaded = await Wait.until(120, every: .milliseconds(5)) { store.loaded }
            XCTAssertTrue(loaded)
            try await Task.sleep(for: .seconds(0.5))
            say("n=\(n) (f) memory with the state loaded, before the chat opens: \(Int(Self.footprint())) MB")

            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let w = UIWindow(windowScene: scene)
            w.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
            let start = CACurrentMediaTime()
            w.makeKeyAndVisible()
            w.layoutIfNeeded()
            say("n=\(n) (e) open: first frame (the screen, before its rows) in \(f((CACurrentMediaTime() - start) * 1000)) ms")
            let chat = await Wait.chat(in: w, timeout: 120)
            let s = try XCTUnwrap(chat, "the chat drew")
            say("n=\(n) (e) open: the latest page drawn after \(f((CACurrentMediaTime() - start) * 1000)) ms")
            let ok = await Wait.settled(s, 60)
            XCTAssertTrue(ok, "the chat never finished opening")
            say("n=\(n) (f) memory after the chat opened: \(Int(Self.footprint())) MB")

            // A reply streams in at the end: a change every 100 ms.
            let atEnd = try await stream(mac, store, from: 0, count: 30)
            say("n=\(n) (e) a reply streaming in, at the end of the chat: \(atEnd.frames), \(f(atEnd.blocked)) ms the longest the main thread was held")
            say("n=\(n) (g) rows drawn per change, at the end: \(atEnd.rows)")
            _ = await Wait.settled(s, 60)

            // Up through older pages, half a screen at a time, as ChatRealOpenTests does.
            let scrolling = Frames()
            scrolling.start()
            let height = s.contentSize.height
            var steps = 0
            while s.contentOffset.y > -s.adjustedContentInset.top + 1, steps < 40 {
                s.setContentOffset(CGPoint(x: 0, y: max(-s.adjustedContentInset.top, s.contentOffset.y - 400)), animated: false)
                try await Task.sleep(for: .seconds(0.15))
                _ = await Wait.settled(s, 30)
                steps += 1
            }
            scrolling.stop()
            say("n=\(n) (e) scrolling up \(steps) half screens (\(Int(s.contentSize.height - height)) pt of older pages went in): \(scrolling.line)")

            // The same reply goes on streaming while you read further up, with all those pages drawn.
            let up = try await stream(mac, store, from: 30, count: 30)
            say("n=\(n) (e) a reply streaming in, scrolled up with the older pages drawn: \(up.frames), \(f(up.blocked)) ms the longest the main thread was held")
            say("n=\(n) (g) rows drawn per change, scrolled up: \(up.rows)")
            say("n=\(n) (f) memory at the end: \(Int(Self.footprint())) MB")
            w.isHidden = true
            w.rootViewController = nil
            MacAPI.fake = nil
            try await Task.sleep(for: .seconds(0.5))
        }
    }

    /// `count` changes 100 ms apart, each growing the reply at the end. What the screen did meanwhile.
    private func stream(_ mac: DeltaMac, _ store: AppStore, from: Int, count: Int) async throws -> (frames: String, blocked: Double, rows: String) {
        let frames = Frames()
        Redraws.reset()
        Redraws.on = true
        frames.start()
        var want = 0
        for step in from..<(from + count) {
            let m = BigChat.streaming(step)
            want = (m["text"] as! String).utf8.count
            mac.push(upsert: [m])
            store.macSaidForTests("changed")
            try await Task.sleep(for: .milliseconds(100))
        }
        let got = await Wait.until(60, every: .milliseconds(5)) { PerfPipeline.lastText(store, BigChat.chat) == want }
        XCTAssertTrue(got, "the last change never reached the chat")
        try await Task.sleep(for: .milliseconds(300))
        frames.stop()
        Redraws.on = false
        let rows = Redraws.counts.sorted { $0.key < $1.key }.map { "\($0.key) \(String(format: "%.1f", Double($0.value) / Double(count)))" }.joined(separator: ", ")
        return (frames.line, frames.worst * 1000, rows.isEmpty ? "none" : rows)
    }

    private static var optimized: Bool {
        #if DEBUG
        // -Onone defines DEBUG here too; an optimized test build passes SURFERS_OPTIMIZED.
        return ProcessInfo.processInfo.environment["SURFERS_OPTIMIZED"] == "1"
        #else
        return true
        #endif
    }
}

/// What the app does with one change from the Mac, piece by piece with the time each took, for the tests that time it.
/// It follows AppStore.fetchState: keep the two in step.
enum PerfPipeline {
    struct Step {
        var snap: Snapshot
        var index: StateIndex.Computed
        var touched: StateIndex.Touched?
        var times: [String: Double] = [:]
    }

    static func advance(from snap: Snapshot, index: StateIndex.Computed, raw: Data, looks: Set<String>, base: Int) -> Step {
        func ms(_ work: () -> Void) -> Double {
            let t = CACurrentMediaTime()
            work()
            return (CACurrentMediaTime() - t) * 1000
        }
        var delta: StateDeltaResponse!
        var out = Step(snap: snap, index: index)
        out.times["1 read the change"] = ms { delta = try! JSONDecoder().decode(StateDeltaResponse.self, from: raw) }
        out.times["2 apply it to the state"] = ms { out.snap = snap.applying(delta) }
        out.times["3 index"] = ms { out.index = StateIndex.compute(out.snap, looks: looks, reusing: index) }
        out.times["4 find what differs"] = ms { out.touched = StateIndex.touched(from: index, to: out.index, base: base) }
        return out
    }

    /// How long the last row of an open chat is, in bytes: what a streaming reply changes.
    @MainActor
    static func lastText(_ store: AppStore, _ chat: String) -> Int? {
        store.index.chat(chat).look?.rows.last?.text.utf8.count
    }
}
