# Screens

The agreed screens (1 to 5), plus four that started as proposals (6 to 9).

Every app screen shares the same frame (decided 2026-11-21, "Cleaner Mac layout" in decisions.md; details in DESIGN.md, Layout).

- **Sidebar** (darker ground): one column. Its top row has the traffic lights and the button that closes the sidebar, on the same line as the chat's header, and nothing else. Under it one list: Pinned (open with ⌘1 to ⌘9), Crews (crew with no repo, and groups), Projects (each crew that has a repo) and Apps. All but Pinned fold, and Apps starts folded. At the bottom is you, which opens Settings (⌘,), then Search (⌘K) and New (crew member ⌘N, group ⇧⌘N, project). With several accounts you is the one you are in, and its menu has the others and Settings. The button beside the traffic lights (or ⌘\) closes the sidebar completely and opens it again; closed, a mark on it says when something needs you or how much is new.
- **Rows**: a face and a name on one line, ending in the yellow mark when something needs you, else a count of what is new, else nothing. Point at a row for when it last said something, its last words and its pin. The project you are in lists its jobs under it, one line each: what needs you, ready, working, then one line for what is idle and resolved. Other projects list only the jobs that need you. What needs you further down is named by a small pill under the list. Pinned chats keep the order you pinned them in; the rest are latest worked first.
- **Several accounts**: each one stays as you left it while the window is open (chat, folded sections, panel, the message you were at, unsent text), so switching (⌃⌘1, ⌃⌘2) shows it at once and only what is new comes in. After a restart the other accounts load by themselves and open at their first chat.
- **Sheet**: the chat sits on a lighter, flat sheet flush to the window, with one 1px line against the sidebar. No line under the header.
- **Header**: one pill in the middle: the avatar and the name (in a task, the task name and its status icon). Click it, or ⌘I, to open the side panel. When you are somewhere other than the chat, a back button (arrow + project avatar) sits on the left. In a task that isn't Resolved, a quiet ⋯ on the right opens a menu with Mark as resolved (a Working task asks "Stop and resolve?" first).
- **Side panel**: full height on the right, on the sidebar's ground, one page (2026-12-21): a one-line header (the face, the name, Project or Crew member and its folders), the computer with its routines (Take control lets your clicks through, Open large shows it in the chat's place), then Setup as one folded row with what it holds (memory, usage); open, Setup is the project or bot settings, with Memory as one of its rows. ⌥⌘1 is the computer, ⌥⌘2 and ⌘I open Setup. Esc closes it. It stays open or closed, with Setup open or folded, as you move between chats.

## 1 Home

The lead chat of the open project. This is where the app opens.

| Element | Behavior |
|---|---|
| Your message | Solid bubble, right aligned |
| Lead reply | Plain text, no bubble |
| Task card | Title, status pill, one sentence. Click to open the task in the chat's place |
| Needs you card | Shows the question and one button per answer. Clicking a button answers the task |
| Ready card | Shows an Open button that opens the task. While a task works, its strip shows "3 of 4" from its Fixed and left list, quietly |
| Pill row | Tasks, PRs, Artifacts with a count each. Click a pill to float a short list above it. Click again to close. A yellow dot on Tasks means one needs you. Counts are for the open project only |
| Message box | One field, an attach button, a send button. Sends to the lead |

## 2 Task (full window)

Opens when you click a task (a card, a line of an updates card, or its row under its project in Projects). The task takes the lead chat's place on the sheet. Projects still lists the project's jobs, with this one marked.

| Element | Behavior |
|---|---|
| Back button | Quiet: arrow + project avatar, top left. The avatar shows the lead's unread count. Click, ⌘[ or Esc returns to the lead. Hover shows the lead's last reply |
| Header pill | The task's name, then its status icon (the word is its tooltip). Opens the side panel like in the chat |
| Brief | The instruction the lead gave this task |
| Fixed and left | One card under the brief that the agent keeps current: ✓ in `add` for done items, ○ in `ink3` for open ones, "3 of 4" on the right. It changes in place, never a new message |
| Steps | What the task has done, in plain words, one line each |
| Question block | Same answer buttons as on the card |
| Next | Under the task's final reply: up to three steps the agent suggests, in the decision card's style, the recommended one filled (`ink`, `onInk` text). A tap sends the step as your message. After you write anything it goes quiet like an answered choice |
| Reopened | A quiet centred line when a Resolved task is reopened: "Reopened", or "Reopened · new branch fix/x-2 from main" |
| Message box | Sends to this task only. On a Resolved task it reads "Add to this task. It picks up where it left off" and sending reopens it |

Not designed yet: more than one task open at once.

## 3 Review (removed)

Removed on 2026-11-20 at the owner's ask. The Ready box that replaced it (Open pull request, Merge here, Update from main, Mark done, Ask for changes) was removed on 2026-11-21: the agent suggests next steps under its final reply (the Next card) and does them when you tap one or ask. Once merged, a task stays Ready (settled) and resolves itself after a quiet while. The task's pull requests (status, link, branch) open from the PRs pill over the message box.

## 4 Board

Gone (2026-12-21): the Projects list in the sidebar lists each project's jobs by status, so the side panel has no Board tab and there is no full board view.

## 5 Memory

A library of short files (decided 2026-11-21, mock "Memory library mock"). The Memory row in the side panel's Details opens this view in the chat's place, with the pill reading "· Memory" and a back button to the chat. When the sheet is narrower than 480px (a small window with the panel open) the tree steps aside and a small bar above the file keeps + New and Export in reach.

| Element | Behavior |
|---|---|
| Tree, left | Groups **This project** and **Shared by all projects**. Folders fold. A file an agent saved into shows a blue New until you open it. **+ New** on a group makes a file there: type a path like `design/rules.md` |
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

Nine pages: General (theme, staying awake, notifications, Surfers' own version), Account (your Surfers account, ways to sign in, devices, other accounts), AI (each AI with its account, version and updates, what new crew and images use, image models), Usage (warnings, each AI's plan limits with reset times, and where the last 7 days' tokens went by crew member or task), Git (GitHub, Bitbucket, pull requests), Apps, Computers (the browser on this Mac, sandboxes, servers), Routines, Storage (task copies, export, delete everything). Older links to About, Devices and Advanced still open the page that has it now.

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

Now the side panel's Setup: click the name pill and open Setup (or press ⌘I). Every section is stacked as boxes with gaps between, with Delete last. Same fields as New project. Model and effort are the default for new tasks.

### 9 Task with its model

The task's model and effort sit in its message box, beside +, as a quiet button. Click to change; the menu opens upward. The lead and bot chats have the same button, which changes the project's model (also the default for new tasks).
