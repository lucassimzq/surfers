# Architecture

Part of this is decided, part is a proposal nobody has tested. Each section says which.

## Decided

| Topic | Decision |
|---|---|
| Platform | Mac app, plus a Windows build of the same app, and an iPhone app that reaches it through the relay |
| Shell | Tauri, with a TypeScript sidecar process |
| Agent engine | In the sidecar: the Claude Agent SDK (`sdk-engine.ts`), your own Claude Code (`cli-engine.ts`), ChatGPT through Codex (`codex-engine.ts`; newer versions are tested by `codex-check.ts` before `codex-copies.ts` uses them), and Grok, Gemini and Antigravity through ACP (`acp-engine.ts`), all in `app/src/server/` |
| Where it runs | The computer running the app (sandboxes can also be on a paired remote computer) |
| Isolation | One git worktree per task |
| Git hosts | Host neutral. GitHub, GitLab, Bitbucket, any git URL, plain folder |
| Theme | Light and dark, following macOS |

## What the MVP does today

The MVP in [app/](../app/README.md) is the sidecar plus the web UI. The UI talks to the sidecar over HTTP on 127.0.0.1 with a per-launch token, and the sidecar refuses any Host header that is not local.

The Tauri shell (`app/src-tauri/`, built with `make app`) is thin on purpose. It starts the sidecar with a Node binary shipped inside the app, waits for the link the sidecar prints, and loads that link in its web view. After that the UI talks to the sidecar directly over HTTP, the same way it does in a browser, so there is one code path instead of two. The diagram below, with the Tauri core in the middle, is the original proposal; the core only launches and stops the sidecar for now.

## Why a sidecar

The Claude Agent SDK ships for TypeScript and Python. Tauri's core is Rust and its UI is a web view, so the SDK needs its own Node process. The UI talks to the Tauri core, the core talks to the sidecar.

```
┌────────────┐      ┌────────────┐      ┌──────────────────────┐
│  Web UI    │ ───▶ │ Tauri core │ ───▶ │ Node sidecar         │
│ (screens)  │ ◀─── │ (Rust)     │ ◀─── │ Claude Agent SDK     │
└────────────┘      └────────────┘      │ one session per lead │
                                        │ one session per task │
                                        └──────────┬───────────┘
                                                   │
                                        git worktrees on disk
```

## Proposal, not decided

### Sessions

- One SDK session per lead.
- One **top level** SDK session per task, not an SDK subagent of the lead.

Reason: you need to message a task directly, and a task should survive an app restart. The SDK supports resuming a session later, which is what makes this workable. The lead only receives a short result from the task, never its full transcript, so the lead's context stays small.

Decided 2026-11-22 ("Lead routes, tasks think"): the lead only routes and reports. Every lead turn re-reads the whole lead chat, so planning, mocks (about 10k tokens of HTML each), code reading and research happen in a task, which shows them in its own chat and waits there for your pick (`PLAN_FIRST` in `app/src/server/prompts.ts`). A task turn that ends on a `[!CHOOSE]` card, or `finish` with `waiting_on_owner`, leaves the task `needs` with no question instead of Ready or Resolved (`Orchestrator.waitOnOwner`).

Not tested: how the lead learns that a task changed state. Likely the sidecar posts a short system message into the lead's session.

### Tasks and git

- Creating a task makes a branch and a worktree outside the main checkout.
- The task's session runs with that worktree as its working directory.
- Review reads the diff between the task branch and the base branch.
- **Open pull request** pushes the branch, then calls the host through a small adapter.
- **Merge here** merges locally and removes the worktree. Agents do the same, and merge pull requests on the host, with `merge` (task) and `merge_task` (lead) when asked.

### Host adapters

One interface, one implementation per host:

| Method | GitHub | GitLab | Bitbucket | Any git URL | Folder |
|---|---|---|---|---|---|
| Push branch | git | git | git | git | none |
| Open review | pull request | merge request | pull request | none, user opens it | none |
| Read review status | yes | yes | yes | no | no |

Everything else is plain git, which is why the host barely matters.

### Memory

- A library of short files per project, plus one shared by all projects, kept as structured data in the app's state (`memoryFiles`, notes with a `fileId`) and exported as Markdown. See `app/src/server/memory.ts`.
- Sessions start with a one-line index of the files (path and summary); agents decide which to open with `read_memory`, and find things with `search_memory`. Nobody sets when a file loads.
- The lead attaches the files a task needs with `start_task`'s `memory`; those load in full into the task's prompt.
- A finishing task's notes go straight into the file it names, marked New.
- Every save, change and removal is kept in `memory-changes.json` next to the state (`memory-log.ts`), for Recent changes and Undo. It is not in the state, so it is only sent when that screen asks. Memory lines of older chats moved there.

### State

Decided: projects, tasks, their status, messages and pending notes live in one JSON state file (`state.json` in the data folder), read and written by `app/src/server/store.ts`.

## Known risks

1. **Clashes between parallel tasks.** Worktrees separate files. They do not separate ports, simulators, emulators or databases. Two tasks starting a dev server will collide. Needs a per project rule, such as one "runner" slot that tasks take turns on.
2. **Machine limits.** Several agents plus builds on one laptop. Needs a cap on how many tasks work at once.
3. **Memory quality.** Keep or Drop helps, but nobody has run this for months.
4. **Sleep.** A lid close stops everything. Tasks must resume cleanly.

## Reference

- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk.md)
- [Subagents in the SDK](https://platform.claude.com/docs/en/agent-sdk/subagents)
