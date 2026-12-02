import Foundation

/// Rules for answers you tapped that the Mac's state hasn't caught up with yet (AppStore.sendingAnswer).
/// No UIKit, so they can be tested.
enum PendingAnswers {
    /// After a send went through, the question should be gone with the next state. If it somehow isn't, give the buttons back.
    static let staleAfter: TimeInterval = 30

    /// The Mac said the question was already answered: the first tap got there, so it isn't a failure.
    static func alreadyAnswered(_ error: Error) -> Bool {
        guard let e = error as? APIError else { return false }
        return e.status == 409 || e.message.localizedCaseInsensitiveContains("already answered")
    }

    /// Every question still open in this state, by id.
    static func openQuestions(_ s: Snapshot) -> Set<String> {
        Set(s.tasks.compactMap { $0.question?.id })
    }
}
