import XCTest
@testable import Surfers

/// A burst of "changed" from the Mac becomes one fetch plus one more, never one per word.
@MainActor
final class CoalescerTests: XCTestCase {
    func testABurstBecomesTwoRuns() async {
        var runs = 0
        let c = Coalescer {
            runs += 1
            try? await Task.sleep(for: .milliseconds(50))
        }
        // One fetch under way, then fifteen more asks while it runs.
        let first = Task { await c.run() }
        while runs == 0 { await Task.yield() }
        let burst = (0..<15).map { _ in Task { await c.run() } }
        for t in burst { await t.value }
        await first.value
        XCTAssertEqual(runs, 2)
        // Asked again after all that: a fresh run.
        await c.run()
        XCTAssertEqual(runs, 3)
    }

    func testEveryCallerSeesARunThatStartedAfterIt() async {
        var started = 0
        var seen: [Int] = []
        let c = Coalescer {
            started += 1
            try? await Task.sleep(for: .milliseconds(30))
        }
        let first = Task { await c.run() }
        while started == 0 { await Task.yield() }
        // Asked while the first runs: it returns only after the rerun, so it sees the newer state.
        await c.run()
        seen.append(started)
        await first.value
        XCTAssertEqual(seen, [2])
    }
}
