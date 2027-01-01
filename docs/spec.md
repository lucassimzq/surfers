# Product spec

Status: base agreed 10 Nov 2026. Built: the Mac app (`app/`, also builds for Windows), the iPhone app (`ios/`) and the relay (`relay/`).

## What it is

A Mac app for agentic development. Each project has a **lead** you chat with. The lead offloads work to **tasks**. A task is its own isolated session in its own git worktree. Everything runs on your Mac. A project keeps a shared **memory** that every session starts from.

## Why build it

What already works well in the tool this replaces:

1. A main session you talk to, which offloads work to sub sessions.
2. Shared memory with isolated sessions. The model gets better at knowing what you want over time, and context does not overflow because each session only carries what it needs.

What does not work, and what this app must fix:

| # | Pain | Answer in this app |
|---|---|---|
| 1 | Only GitHub. No GitLab or Bitbucket | A project is a local git repo. The host is only used to open reviews. GitHub, GitLab, Bitbucket, any git URL, or a plain folder |
| 2 | Hard to navigate once tasks pile up | A board per project, plus a row of pills above the message box showing what is open right now |
| 3 | Only one thread open at a time | A task opens in the lead chat's place, with a back button to the lead. Tasks run in parallel in separate worktrees |
| 4 | No quick way to drop an idea | Just message the lead, from the Mac or the iPhone |
| 5 | Cloud only | Runs on this Mac |

## Words

| Word | Meaning |
|---|---|
| Project | One codebase. Has a lead, tasks, memory and a face |
| Lead | The main chat of a project. Splits work into tasks, reports back, asks you when a task needs you |
| Task | One piece of work. Own session, own worktree, own branch. Starts from project memory plus a brief from the lead. Does not see the lead's full chat |
| Brief | The short instruction the lead hands a task |
| Memory | A library of short files the project keeps across sessions, plus one library shared by all projects. Sessions start with a short index and open the files they need |
| Review | A finished task waiting for you to look at the change |

## Status words

These four words are fixed and used everywhere, with the same spelling:

- **Working**: the task is running.
- **Needs you**: the task is blocked on an answer from you.
- **Ready**: the task finished. Its change waits to be merged, or it is settled (merged, closed, or finished with nothing to merge) and waits for you to look.
- **Resolved**: it's over (stored as "done"). There is no Mark done button (2026-11-21), only Mark as resolved tucked in the task's ⋯ menu (2026-11-22), and Mark it done among its next steps. Writing to a Resolved task reopens it.

How a task ends:

- A task that changes code is Ready until all its work is merged: its pull requests merged on the host (the app checks), or merged here. It then stays Ready, settled as merged ("Merged here.", "Merged on github."), so it stays easy to find and follow up.
- A task with no repo, or one that finishes with nothing to merge, also stays Ready, settled as finished. If it says part of the work is missing, it stays Ready and unsettled.
- A pull request closed without merging, with nothing else open or unmerged: Ready, settled as closed, "Closed without merging."
- A settled task resolves itself after a few quiet days with nothing new, or when you say it's done (Mark it done, or Mark as resolved). One you wrote to after it settled stays until you close it. Routine runs resolve at once.
- You can drop a task by asking the lead or bot ("close that task"): it calls close_task.

Each task keeps a short Fixed and left list (2 to 8 items) that it writes from the brief, ticks off and adds to as it goes. It may only finish when every item is done; if it is blocked it asks you (Needs you). When it finishes it suggests up to three next steps; the app checks them (no Merge with nothing to merge, no second pull request) and shows them under its final reply. Tapping one sends it as your message and the agent does it.

## v1 scope

In:

- Projects from a local folder, GitHub, GitLab, Bitbucket or any git URL
- Lead chat per project
- Tasks in separate worktrees, several at once
- Answering a task's question from the lead chat or from the task itself
- Review: summary, files, diff, then open a pull request, merge locally, or send back
- A list of tasks per project, beside its chat
- Memory per project as a library of files, plus one library shared by all projects
- Light and dark, following macOS
- An iPhone app (`ios/`) that reaches the Mac through the relay

Out for v1:

- A Telegram bot
- Running while the Mac is asleep
- Cloud or a second always on machine
- A view across all projects at once

## Flows

### The lead splits work

1. You message the lead.
2. The lead replies in one line and starts the tasks, one per job. They show in the Work column beside the chat, and under the reply that started them.
3. Each row shows its mark, the title and one plain line about what is happening.

The lead routes and reports (decided 2026-11-22, docs/decisions.md "Lead routes, tasks think"). It does only quick answers, one or two file reads, one-off actions (merge, open a pull request, close a task, push the app to your phone), progress questions and passing messages to tasks. Planning, design, mocks, research, investigations and anything needing more than a few reads go to a task straight away, with a short brief: your words plus what the lead knows. The task shows its plan or mock in its own chat, ends on a choice card or a form, shows **Needs you** until you pick, then builds it in the same session. The lead's chat keeps only one line per task started and short reports on updates; when you answer a task's design question in the lead chat, the lead passes it on with message_task.

### A bot goes first

1. **An offer.** When a reply finished real work, it may end with one next step the result made possible, in the bot's words, with a small button under it. Tap it or type yes and the work starts. Write anything else and it is over for good.
2. **Writing first.** Tell a bot about a bill, a renewal or a reply you wait for, and it may note the day ("I'll check on the 12th that it's paid"). That morning it looks quietly, with what only reads, and writes to you only if you'd want to know. Three such messages a day at most, from all bots together, between 9 AM and 9 PM, while your computer is awake.
3. Anything that spends, sends, cancels, deletes or that others can see waits for your yes. Say "don't write to me first" and that bot stops.

### A task needs you

1. Its row moves to **Needs you**, on top, and shows the question with answer buttons.
2. The project's row in the sidebar gets the yellow mark, which opens the task.
3. You answer with a button on the row, or open the task and type something else.

### Work on a task directly

1. Click a task. Its thread takes the lead chat's place, and the list stays beside it; the back arrow (or ⌘[, Esc) returns to the lead.
2. The thread shows the brief, the steps so far in plain words, and the task's messages.
3. Message the task directly. Close it with the ✕.

### Review

1. A finished task with something to merge shows **Ready**. Its final reply says what it did; under it, a **Next** card holds the steps the agent suggests (like "Merge PR #12", "Take screenshots"), its recommendation filled. There is no Review page (removed 2026-11-20) and no box of fixed buttons (removed 2026-11-21).
2. Tap a step, or just type what you want ("open a pull request", "merge it", "update from main", "change the label"). The agent does it with its tools: open_pr, merge, git in its own copy.
3. Once its work is merged it stays **Ready**, settled as merged, and resolves itself after a few quiet days. Writing to it picks it up again on a new branch ("Picked up again · new branch <name> from <base>").

### Reopening a Resolved task

1. A Resolved task keeps its message box: "Add to this task. It picks up where it left off".
2. Sending a message reopens it: Working, line "Reopened.", and a quiet centred line "Reopened" in the chat. The same agent session carries on with its whole history.
3. Its copy comes back. If its branch still exists and wasn't merged, on that branch. If its work was merged (or the branch is gone), on a new branch `<old>-2` (then -3…) from the latest base, and the chat line says "Reopened · new branch <name> from <base>". The agent is told which branch it is on.
4. The lead does the same: when you ask for more on something a Resolved task did, it sends it to that task instead of starting a new one.

### Memory

Memory is a library of folders and short markdown files, so a session's starting context stays small as memory grows. In the owner's words: "as the memory grows, it will slowly take up more and more context ... we have some sort of library ... we just pluck those that we need from the folder".

1. **Two libraries.** One per project (bots included) and one shared by all projects. Each file (like `git/rules.md`, `design/rules.md`, `product/mochi.md`) has a title, a one-line summary and its notes. A project file wins over a shared file at the same path, and the index says so.
2. **Agents choose what to open.** Nobody sets when a file loads; there are too many cases to cover with settings (the owner, 2026-11-21: "the agent should be smart enough to look for them"). A session starts with one index line per file (library, path, summary), then "Use read_memory to open a file; search_memory to find something". Agents are told nothing is loaded for them: before they work on something they open the files whose summary bears on it, like the owner's preferences, rules for the area they change, or anything about pull requests before they open one. Notes not sorted into files yet follow the index, in full.
3. **Agent tools** for the lead, bots and tasks: `read_memory(path, library?)`, `search_memory(words)`, `remember(text, path, library?, summary?, replaces?)` and `forget(id)`. remember saves into the file the agent picks from the index, preferring existing files; a new path makes a file and needs a summary that says when to open it. Saves happen straight away. A task's finish notes name a file too, and can name the note they correct. One that says a note of that file again takes its place, unless it is about somebody or something else. What the owner said, wrote, decided or put back (`Note.yours`) is only replaced or removed by something newer they said (`asked`); remember points the agent at close notes in any file, so the older one can go. Passwords, keys and other secrets are never saved (`looks-secret.ts`).
4. **The lead attaches memory**: `start_task` takes `memory`, a list of paths. Those files load in full into the task's prompt, so a task starts with what it needs.
5. **Memory looks after itself.** The chat says nothing about what is saved, changed or removed: no line, no step, no New mark on the way in. When the owner asked for it, the agent confirms it in its own words, and if it failed the app says so in the chat. Memory's **Recent changes** lists every change with Edit and Undo (the newest 1,000, in `memory-changes.json`). Reading memory still shows as a quiet step. Once a week an AI cleans up each library with at least 12 notes (`memory-tidy.ts`): it reads the files that changed since the last time, and the app checks and does what it hands back. It waits while that crew works or its AI is out of usage, tries again a day after a failure, and has a switch in Recent changes (`Settings.memoryTidy`). A file whose summary is only its title shows sessions the words its notes keep using instead.
6. **Moving over.** Notes from before the library keep loading in full. On Memory, **Sort into files** has an agent group them into files with summaries (the owner's general preferences suggested for the shared library); the owner checks and edits the result, and only **Use these files** replaces the flat list.
7. You can add a note to the open file with the box at the bottom, change a file's title or summary, and make, rename, move or delete files and folders from the tree.

### Add a project

1. Press + in the sidebar.
2. Pick where the code is: Folder, GitHub, GitLab, Bitbucket, Any git URL.
3. Fill in the host and repository, or the folder path. Add project.

## The clean rule

The whole UI follows one rule that came out of design review: **super clean, no clutter, no guessing needed.**

- Two regions: projects on the left, one conversation on the right.
- One card pattern for every task state.
- Words over icons for anything that navigates.
- Branch names, file paths and diff counts stay out of sight until Review.
- One loud color, yellow, and it only ever means "needs you".

Details are in [DESIGN.md](../DESIGN.md).

## Open questions

See [decisions.md](decisions.md) for the full list. The big ones:

1. How many tasks can be open side by side? The mock shows the lead plus one.
2. What stops two tasks from fighting over the same port, simulator or database?
3. Who prunes memory, and when?
