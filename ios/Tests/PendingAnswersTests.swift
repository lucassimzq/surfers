import XCTest
@testable import Surfers

/// A tapped answer stays "sending" until the question leaves the Mac's state; these are the rules behind that.
final class PendingAnswersTests: XCTestCase {
    func testAlreadyAnsweredIsNotAFailure() {
        XCTAssertTrue(PendingAnswers.alreadyAnswered(APIError(status: 409, message: "That question was already answered")))
        XCTAssertFalse(PendingAnswers.alreadyAnswered(APIError(status: 500, message: "Something went wrong")))
        XCTAssertFalse(PendingAnswers.alreadyAnswered(URLError(.timedOut)))
    }

    func testListsOnlyOpenQuestions() throws {
        let url = try XCTUnwrap(Bundle(for: PendingAnswersTests.self).url(forResource: "state", withExtension: "json"))
        var snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        let asked = snap.tasks.compactMap { $0.question?.id }
        XCTAssertFalse(asked.isEmpty)
        XCTAssertEqual(PendingAnswers.openQuestions(snap), Set(asked))
        // Once answered, the question leaves the state, and with it the pending answer.
        for i in snap.tasks.indices { snap.tasks[i].question = nil }
        XCTAssertTrue(PendingAnswers.openQuestions(snap).isEmpty)
    }
}
