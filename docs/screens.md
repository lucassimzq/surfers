# Screens

Seven agreed screens, plus four proposed ones (8 to 11) that are not agreed yet. Each has a screenshot in `design/screens/` (dark and light).

Every app screen shares the same frame (decided 2026-11-21, "Cleaner Mac layout" in decisions.md; details in DESIGN.md, Layout). The PNGs in `design/screens/` were made before it and still show the old header and hairlines.

- **Sidebar** (300px, darker ground): window controls, search and + (new project or bot), bots and projects, and at the bottom one status line (how many things are working, or plan usage) and a gear for Settings (⌘,). A task row says the same status word as everywhere else (Ready, not Review) and a number badge for unread.
- **Project row**: avatar, name, time of last activity, last line. A yellow dot means that project needs you. The open project's row is one step lighter. Rows stay in your own order: drag one (a ⋮⋮ grip shows on hover) or press ⌥↑/⌥↓ on a focused row; new projects and bots go on top.
- **Sheet**: the chat sits on a lighter sheet with rounded corners, inset from the window. No lines between the sidebar, the header and the chat.
- **Header**: one pill in the middle: the avatar and the name (in a task, the task name and its status icon). Click it, or ⌘I, to open the side panel. When you are somewhere other than the chat, a back button (arrow + project avatar) sits on the left. In a task that isn't Resolved, a quiet ⋯ on the right opens a menu with Mark as resolved (a Working task asks "Stop and resolve?" first).
- **Side panel**: full height on the right, on the sidebar's ground. Avatar, name, a quiet line, then tabs: Details (the project or bot settings), Board, Memory, Computer (the sandbox's live screen; Take control lets your clicks through, Open large shows it in the chat's place). Esc closes it. It stays open or closed, on its last tab, as you move between chats.

## 1 Home

![Home](../design/screens/home-dark.png)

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

Pill row open: ![Pills open](../design/screens/home-dark-prs.png)

## 2 Task (full window)

![Task](../design/screens/task-dark.png)

Opens when you click a task (a card, the Tasks pill, the panel's Board, or its row in the sidebar). The task takes the lead chat's place on the sheet. The sidebar still lists every task with its status icon and badges. *(The screenshot above still shows the old side-by-side layout.)*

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

Removed on 2026-11-20 at the owner's ask. The Ready box that replaced it (Open pull request, Merge here, Update from main, Mark done, Ask for changes) was removed on 2026-11-21: the agent suggests next steps under its final reply (the Next card) and does them when you tap one or ask, and the task is Resolved by itself once merged. The task's pull requests (status, link, branch) open from the PRs pill over the message box.

## 4 Board

![Board](../design/screens/board-dark.png)

The side panel's Board tab lists every task of the project grouped Working, Needs you, Ready, Resolved; a click opens the task. "Open full board" shows the columns below in the chat's place (the pill reads "· Board", the back button returns to the chat).

| Element | Behavior |
|---|---|
| Column head | Status icon, the word, the count |
| Card | Title (up to 2 lines) and one short meta line: what it's doing and for how long, the question, the pull request, or how and when it ended. No status pill. Click to open the task |
| Resolved cards | Outline only, so finished work recedes. The 10 newest, then "Show all N" |

Not designed yet: dragging cards, starting an idea from the board, filtering.

## 5 Memory

A library of short files (decided 2026-11-21, mock "Memory library mock"). The PNG in `design/screens` still shows the older flat list. The side panel's Memory tab lists the files (This project, Shared by all projects) with New marks; clicking one opens this view in the chat's place, with the pill reading "· Memory" and a back button to the chat. When the sheet is narrower than 480px (a small window with the panel open) the tree steps aside and the panel's list stands in for it.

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

## 6 Quick capture

![Quick capture](../design/screens/capture-dark.png)

A small window opened with ⌥Space from anywhere on the Mac.

| Element | Behavior |
|---|---|
| Field | The idea, focused on open |
| Project rows | Pick one. ⌘1 to ⌘4 pick by position. The last used project is preselected |
| Park for later | Adds it to Ideas |
| Start now | Hands it to the project's lead |

## 7 Add project

![Add project](../design/screens/connect-dark.png)

| Element | Behavior |
|---|---|
| Where is the code? | Folder, GitHub, GitLab, Bitbucket, Any git URL |
| Fields | Change with the source. Folder asks for a path. Any git URL asks for the URL. The others ask for host and repository. GitLab accepts a self hosted host |
| Runs on | Always "This Mac" in v1 |
| Reviews | Says what review will do for that source: pull request, merge request, or local only |

## Proposed, not agreed (10 Nov 2026)

From [plan-projects.md](plan-projects.md). Shown to the owner for a decision.

### 8 Settings

Six sections: General (About is here, including updates), AI & Usage (connected AIs and Add another AI), Apps (six popular, then Browse all), Routines, Account, Advanced (sandboxes and storage). The picture below is the earlier proposal.

![Settings](../design/screens/settings-dark.png)

| Element | Behavior |
|---|---|
| Git accounts | GitHub and Bitbucket. Sign in opens the host in the browser. The row waits with Cancel until you return ([signing in](../design/screens/settings-dark-signing-in.png)) |
| Claude | API key, saved in Keychain. Change replaces it |

### 9 New project

![New project](../design/screens/newproject-dark.png)

Option A, grouped rows (my pick). Option B, open with no blocks and the name as the title: [newprojectb-dark.png](../design/screens/newprojectb-dark.png).

| Element | Behavior |
|---|---|
| Name | Required |
| Folders | Optional. Add folder opens the folder picker. Each row: name, path, where reviews go, ✕ to remove ([empty](../design/screens/newproject-dark-empty.png)) |
| Model | Opus 5.5 by default, a small pop-up button |
| Effort | A slider with five stops: Low, Medium, High, Extra high, Max. Medium by default. Drag it, click a word, or use the arrow keys. It snaps to a stop with a short spring. Open the HTML mock to try it |
| Create project | Opens the new project's lead chat |

### 10 Project settings

![Project settings](../design/screens/projectsettings-dark.png)

**Usage** (since 2026-11-22): one row in the first list, after Sandbox (and Job for a bot), once the agent has reported any usage. Its value is one cost at API prices, like $5.57. It is about the task open in the chat when there is one, else about the lead or the bot. It opens a page: the cost and "What this task has used so far, at API prices. Your plan counts usage its own way.", three rows (Read again from its session, Added to its session, Written by the agent) in tokens, then Session: a bar and "Holds 137k tokens now. It summarises its older work before it reaches 500k, to stay quick and cheap." (500k for a task, 150k for the lead or a bot, or the model's own window when smaller) Nothing about usage shows in the chat.

Now the side panel's Details tab: click the name pill (or press ⌘I). Every section is stacked as boxes with gaps between, with Delete last. Same fields as New project. Model and effort are the default for new tasks.

### 11 Task with its model

![Task with its model](../design/screens/taskmodel-dark.png)

The task's model and effort sit in its message box, beside +, as a quiet button. Click to change; the menu opens upward. The lead and bot chats have the same button, which changes the project's model (also the default for new tasks).

## Sample data

Project names in the mocks are real projects of the owner. Every task, note, pull request number and code line is invented to make the screens look lived in.
