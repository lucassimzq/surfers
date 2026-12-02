import Foundation

/// Runs one piece of work at a time. Asked again while it runs, it runs once more afterwards, however many
/// times it was asked: a burst of "changed" from the Mac becomes two fetches, not sixteen.
@MainActor
final class Coalescer {
    private let work: @MainActor () async -> Void
    private var running: Task<Void, Never>?
    private var again = false

    init(_ work: @escaping @MainActor () async -> Void) {
        self.work = work
    }

    /// Returns once a run that started after this call has finished.
    func run() async {
        if let running {
            again = true
            await running.value
            return
        }
        let task = Task { @MainActor in
            repeat {
                again = false
                await work()
            } while again
            // No suspension between the check above and this, so a call can't slip in unseen.
            running = nil
        }
        running = task
        await task.value
    }
}
