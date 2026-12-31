# Screens

The agreed screens (1 to 5), plus four that started as proposals (6 to 9).

Every app screen shares the same frame: who you talk to, the talk, a project's work (decided 2026-12-28, "Who, talk, work" in decisions.md; details in DESIGN.md, Layout).

- **Sidebar** (its own ground): one column. Its top row has the traffic lights and the button that closes the sidebar, on the same line as the chat's header, and nothing else. Under it the list, in the look you pick in Settings, General. **Classic**, the one everyone starts with: your pins and the latest chats as big rows with their last words, then one line for the rest ("7 more") and one for the Apps, which unfold right there. **Compact**: Pinned (open with ⌘1 to ⌘9, as in Classic), Crews (crew with no repo, and groups), Projects (each crew that has a repo) and Apps. All but Pinned fold, and Apps starts folded. At the bottom is you, which opens Settings (⌘,), then Search (⌘K) and New (crew member ⌘N, group ⇧⌘N, project). With several accounts you is the one you are in, and its menu has the others and Settings. The button beside the traffic lights (or ⌘\) closes the sidebar completely and opens it again; closed, a mark on it says when something needs you or how much is new.
- **Rows**: a face and a name on one line (in Classic a bigger face, and under the name what the chat asks you or said last), ending in the yellow mark when something needs you, else a count of what is new, else nothing. Point at a row for when it last said something, its last words and its pin. On a project the yellow mark is a button: it opens the task that waits, the row opens the project. Tasks aren't listed here. What needs you further down is named by a small pill under the list. Pinned chats keep the order you pinned them in; the rest are latest worked first.
- **Several accounts**: each one stays as you left it while the window is open (chat, folded sections, panel, the message you were at, unsent text), so switching (⌃⌘1, ⌃⌘2) shows it at once and only what is new comes in. After a restart the other accounts load by themselves and open at their first chat.
- **Chat**: one centred column, 720px at most, with a 1px line against the sidebar. No line under the header.
- **Header**: the face and the name in the middle (in a task, its status mark and name). Click it, or ⌘I, for Details. In a task a back arrow sits on the left and ⋯ on the right, with Mark as resolved (a Working task asks "Stop and resolve?" first).
- **Work and Details**: a 352px column on the right with those two words on top. **Work** (⌥⌘1) lists the project's tasks: Needs you with its answers, Ready (with Merge and Changes when its pull request can go in), Working with what it does now, then one line for what is over. **Details** (⌥⌘2, ⌘I) is the settings in plain rows, with the computer, memory and usage as pages, and More settings for the rest. A crew member with no repo has only Details, when you ask for it. The column stays out or put away as you move between chats; in a small window it folds, and **Work** at the top right slides it over the chat. An artifact or a pull request's changes stand in its place while they are open.

## 1 Home

The lead chat of the open project. This is where the app opens.

| Element | Behavior |
|---|---|
| Your message | Solid bubble, right aligned |
| Lead reply | Quiet bubbles on the left. “Worked for 2m” shows under one with the pointer on it |
| Tasks | Listed in the Work column beside the chat. The ones a message started also hang under the reply to it as a small branch (mark and name) that opens them. The chat ends with one quiet line for what else waits |
| Artifacts pill | Over the message box in a chat with an artifact. Click it to float a short list above it |
| Message box | One field, an attach button, a send button. Sends to the lead |
| Microphone | Left of Send, on macOS 26 and iOS 26 or newer. Tap it (or ⌘D) and your words come into the box as you say them, at the caret; hold it to talk only while you hold. While it listens the row under the words has × (take out what you said), how loud it is, for how long, Pause, Done and Send. Nothing goes until you send it. Settings, General has the language, the file that gets names right, and "send it" |

## 2 Task

Opens when you press a task in the Work column (or in ⌘K, or a project's yellow mark). Its talk takes the chat's place in the middle; the list stays beside it with this task marked, so the next one is one press away.

| Element | Behavior |
|---|---|
| Back | An arrow, top left. It, ⌘[, Esc, or the project's name in the sidebar goes back to the project's chat |
| Header | The task's status mark (the word is its tooltip) and its name |
| Brief | The instruction the lead gave this task |
| Fixed and left | One card under the brief that the agent keeps current: ✓ in `add` for done items, ○ in `ink3` for open ones, "3 of 4" on the right. It changes in place, never a new message |
| Steps | What the task has done, in plain words, one line each |
| Question block | Same answer buttons as on the card |
| Next | Under the task's final reply: up to three steps the agent suggests, as buttons, the recommended one filled (`ink`, `onInk` text). A tap sends the step as your message. After you write anything it goes quiet like an answered choice |
| Reopened | A quiet centred line when a Resolved task is reopened: "Reopened", or "Reopened · new branch fix/x-2 from main" |
| Message box | Sends to this task only. On a Resolved task it reads "Add to this task. It picks up where it left off" and sending reopens it |

Not designed yet: more than one task open at once.

## 3 Review (removed)

Removed on 2026-11-20 at the owner's ask. The Ready box that replaced it (Open pull request, Merge here, Update from main, Mark done, Ask for changes) was removed on 2026-11-21: the agent suggests next steps under its final reply (the Next card) and does them when you tap one or ask. Once merged, a task stays Ready (settled) and resolves itself after a quiet while. A task's pull request opens from Changes, on its row in the Work column or under its last reply.

## 4 Board

Gone (2026-12-21). Since 2026-12-28 the Work column beside a project's chat is the one list of its tasks.

## 5 Memory

A library of short files (decided 2026-11-21, mock "Memory library mock"). The Memory row in Details opens this view in the chat's place, with the pill reading "· Memory" and a back button to the chat. When the sheet is narrower than 480px (a small window with the panel open) the tree steps aside and a small bar above the file keeps + New and Export in reach.

| Element | Behavior |
|---|---|
| Recent changes | First row of the tree and of the panel's list: what was added, changed or removed, newest first, with the file, who did it and when. **Edit** corrects the note in place, **Undo** takes the change back (the newest change of a note first). Your own deletes are here too. The chats never show any of this |
| Tree, left | Groups **This project** and **Shared by all projects**. Folders fold. Nothing is marked New: Recent changes says what is. **+ New** on a group makes a file there: type a path like `design/rules.md` |
| Right-click a file | Open, Rename…, Move to shared library (or to this project), Copy as Markdown, Delete… (asks first; the toast has Undo) |
| Right-click a folder | New file here…, Rename…, Move to the other library, Delete… (asks first, Undo) |
| File, right | Library and path in `ink3`, the title and the one-line summary (click either to change it), a quiet line "Sessions see this summary and open the file when it bears on their work.", then the notes as cards with their source. There is no setting for when a file loads: agents decide |
| Replaced | A shared file this project has its own copy of says sessions here use the project's |
| Note cards | Text, source, New, struck-through "Replaced" words for a day. Edit (pencil, double-click, right-click) and Delete as before |
| Box, bottom | "Add to <path>": adds a note from you to the open file |
| Older notes | Under **Not sorted yet** while notes from before the library remain. They still load in full. **Sort into files** has an agent group them; the result shows as editable cards (path, library, summary, Move to per note) with **Use these files** and **Discard**. Nothing changes until Use these files |
| Export | Bottom of the tree: saves the project's memory to Downloads as Markdown |

Not designed yet: dragging files between folders, search inside Memory.

## Started as proposals (10 Nov 2026)

### 6 Settings

Nine pages: General (theme, the sidebar's look, staying awake, notifications, Surfers' own version), Account (your Surfers account, ways to sign in, devices, other accounts), AI (each AI with its account, version and updates, what new crew and images use, image models), Usage (warnings, each AI's plan limits with reset times, and where the last 7 days' tokens went by crew member or task), Git (GitHub, Bitbucket, pull requests), Apps (each app you connected; one with several accounts, like Grafana Non-prod and Prod, has them under its name with their address, limit and status, and + for one more), Computers (the browser on this Mac, sandboxes, servers), Routines, Storage (task copies, export, delete everything). Older links to About, Devices and Advanced still open the page that has it now.

### 7 New project

| Element | Behavior |
|---|---|
| Name | Required |
| Folders | Optional. Add folder opens the folder picker. Each row: name, path, where reviews go, ✕ to remove |
| Model | Opus 5.5 by default, a small pop-up button |
| Effort | A slider with five stops: Low, Medium, High, Extra high, Max. Medium by default. Drag it, click a word, or use the arrow keys. It snaps to a stop with a short spring |
| Create project | Opens the new project's lead chat |

### 8 Project settings

**Usage** (since 2026-11-22): one row in the first list, after Sandbox (and Job for a bot), once the agent has reported any usage. Its value is one cost at API prices, like $5.57. It is about the task open in the chat when there is one, else about the lead or the bot. It opens a page: the cost and "What this task has used so far, at API prices. Your plan counts usage its own way.", three rows (Read again from its session, Added to its session, Written by the agent) in tokens, then Session: a bar and "Holds 137k tokens now. It summarises its older work before it reaches 500k, to stay quick and cheap." (500k for a task, 150k for the lead or a bot, or the model's own window when smaller) Nothing about usage shows in the chat.

Now Details, beside the chat: click the name on top (or press ⌘I). Plain rows, the ones you look at often first; More settings has the rest, with Delete last. Same fields as New project. Model and effort are the default for new tasks.

### 9 Task with its model

The task's model and effort sit in its message box, as a quiet word left of Send. Click to change; the menu opens upward. The lead and bot chats have the same button, which changes the project's model (also the default for new tasks).
