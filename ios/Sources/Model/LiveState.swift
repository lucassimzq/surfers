import Foundation
import Observation

/// The Mac's lists that screens may watch whole: each one tells its screens only when that list itself changed.
/// Tasks and messages aren't here on purpose: they change many times a second while bots work, and a screen that
/// watched all of them redrew on every bot's every step. Screens read those through StateIndex's parts instead
/// (one chat, one task, one thread); only Search reads everything (AppStore.everything).
@MainActor
@Observable
final class LiveState {
    private(set) var projects: [Project] = []
    private(set) var prs: [PullRequest] = []
    private(set) var notes: [Note] = []
    private(set) var mcpServers: [McpServer] = []
    private(set) var tipsSeen: [String] = []
    /// Settings, Pull requests: autofix for every pull request. Missing means on.
    private(set) var prAutofix: Bool?
    /// Linked pull requests known to be merged (PrRef.key).
    private(set) var mergedPrs: Set<String> = []
    private(set) var usage: [String: PlanUsage] = [:]
    private(set) var queued: [QueuedPrompt] = []
    private(set) var jobs: [BackgroundJob] = []
    private(set) var groups: [ChatGroup] = []
    private(set) var threads: [GroupThread] = []
    /// What there is to update on the Mac, if anything.
    private(set) var updateCard: UpdateCard?
    /// Goes up on every update, whatever changed. Only for AppStore.everything.
    private(set) var rev = 0

    /// Takes a new state, touching only the lists that differ.
    func take(_ s: Snapshot) {
        if projects != s.projects { projects = s.projects }
        if prs != s.prs { prs = s.prs }
        if notes != s.notes { notes = s.notes }
        if mcpServers != s.mcpServers { mcpServers = s.mcpServers }
        if tipsSeen != s.tipsSeen { tipsSeen = s.tipsSeen }
        if prAutofix != s.prAutofix { prAutofix = s.prAutofix }
        let merged = Set(s.mergedPrs)
        if mergedPrs != merged { mergedPrs = merged }
        if usage != s.usage { usage = s.usage }
        if queued != s.queued { queued = s.queued }
        if jobs != s.jobs { jobs = s.jobs }
        if groups != s.groups { groups = s.groups }
        if threads != s.threads { threads = s.threads }
        if updateCard != s.updateCard { updateCard = s.updateCard }
        rev += 1
    }

    /// AIs with plan numbers, connected ones first in the Mac's order, then the rest by name.
    func usageAgents(ready: [String]) -> [String] {
        let have = usage.filter { $0.value.hasNumbers }.keys
        return ready.filter { have.contains($0) } + have.filter { !ready.contains($0) }.sorted()
    }
}
