# Design

The look is called **Clean**. It was picked on 10 Nov 2026 after three rejected attempts. The brief in the owner's words: "super clean, no clutter. idiot proof, no guessing needed".

## Rules

1. **Two regions, one panel.** Projects on the left, one conversation on the right, on a lighter sheet. Everything else about the agent (Details, with Memory as one of its rows, Board, Computer) lives in the side panel, closed until you click the name pill. An open task takes the conversation's place, with a back button (arrow + project avatar) to return to the lead. See Layout.
2. **One card pattern.** Every task is a raised card: title, status pill, one plain sentence. A button appears only when you have to act.
3. **Words over icons.** Navigation is words (the panel's Details, Board, Computer). Icons are only for universal actions: search, add, send, close, attach.
4. **Plain language first.** Chats and tasks say "Editing the route planner", not a file path. Branch names live in the task's pull request list.
5. **One loud color.** Yellow means "needs you" and nothing else. Saturated yellow only as a small dot or a thin line (the Needs you mark). Larger areas use the soft pair.
6. **Projects have a face.** Each project and bot gets one of the 12 floating Surfers cat breed avatars (British Shorthair, Calico, Maine Coon, Orange Tabby, Siamese, Tuxedo, Bombay, Ragdoll, Silver Tabby, Bengal, Abyssinian, Turkish Angora) with vertical pill eyes, tiny nose, and organic blinking, drawn as a clean flat SVG with no background, border, or accessories. The app's own face is the logo: the same cat head in solid ink with the eyes cut out, no hat and no colour (black in light mode, white in dark).
7. **Depth from grounds, one divider.** The sidebar and side panel sit on the darker ground, the chat on a lighter sheet, and what sits on either is one step up. Regions meet at a single 1px `--divider` line down the left edge of each (flat since 2026-12-05, owner's pick); no line under the header, no rounded or inset sheet. Other lines stay inside content (tables, the diff, the memory tree). Only floating things cast a shadow.
8. **Dark and light are equal.** Every color has both values. The app follows macOS.
9. **Never scroll sideways.** Long words, links, paths and answer choices wrap onto more lines. Code blocks and tables that can't fit may scroll sideways inside their own box, nothing else. One-line list rows (sidebar, headers) may end in … instead.

## Color

Values live in [`design/tokens.json`](design/tokens.json).

| Token | Dark | Light | Use |
|---|---|---|---|
| `bg` | `#08080A` | `#FAFAF9` | Dark: obsidian window, sidebar and side panel. Light: the chat sheet. Floating lists |
| `raised` | `#17171A` | `#EFEFEC` | Dark: selected sidebar rows and boxes on `bg` (chat sheet sits on `sheet` `#101012`). Light: window, sidebar and side panel. Cards, selected row, message box, fields, pills |
| `hover` | `#212126` | `#E2E2DE` | Hover and pressed, neutral status pills, quiet buttons. Dark chat sheet: bubbles/composer sit on `#19191D` with `#242429` hover |
| `line` | `#1C1C21` | `#E6E6E2` | Hairlines inside content (tables, the memory tree). Never between regions |
| `edge` | `#2A2A30` | `#D6D6D1` | The 1px edge around a task card (on dark sheet `#2B2B31`) |
| `ink` | `#F3F3F5` | `#141518` | Text. Also the fill of primary buttons and your own chat bubble |
| `ink2` | `#A1A2AA` | `#50545C` | Secondary text |
| `ink3` | `#80828C` | `#666A73` | Times and counts. Keep it off `hover` |
| `ink4` | `#63656E` | `#7E828B` | The quietest text. About 3.4:1, so only for words you can do without |
| `onInk` | `#0B0B0D` | `#FFFFFF` | Text on an `ink` fill |
| `work` | `#8FA8FF` | `#2F5BFF` | The Working pill |
| `signal` | `#FFD60A` | `#FFD60A` | The yellow dot on a card that needs you. 8px or smaller only |
| `need` | `#FFD60A` | `#C29700` | The "needs you" mark's thin line; a darker gold on light, where yellow fades away |
| `sigsoft` | `#3A3211` | `#FFF4C2` | Ground of the Needs you pill |
| `sigink` | `#FFE27A` | `#5C4600` | Text on `sigsoft` |
| `add` | `#5FD38D` | `#17753A` | Added lines, always with a plus. Also a ready to merge pull request's dot and words, and Signed in |
| `del` | `#FF8B82` | `#B42318` | Removed lines, always with a minus. Also a pull request that needs a fix or has conflicts |
| `wait` | `#F5A623` | `#E8930C` | Amber: a pull request waiting on checks or review (its dot and the PRs pill icon). Its own colour, never `signal`, so yellow still only means needs you |
| `waitink` | `#FFC266` | `#8A4B00` | Words in amber (`wait` is too light for text) |
| `merge` | `#A371F7` | `#8250DF` | Purple, as on GitHub: a merged pull request's dot, words and icon |
| `sea` | `#58A6D6` | `#2F8FCB` | Waits only: the glow over loading lines (`app/src/ui/surf.tsx`) |
| `backdrop` | `#0B0C0E` | `#D6D6D2` | Behind dialogs in the mocks. In the app this is the desktop or a dimmed window |

Faces carry their own background, so they look the same in both themes; a 1px inset hairline keeps the light ones from melting into the ground.

A full yellow card was tried and rejected as too strong. Do not bring it back.

### Code in the file viewer

Six syntax colours, only inside code shown in the file viewer (`syntax` in `design/tokens.json`). Each is at least 4.5:1 on `raised` and on the added and removed row tints. They avoid yellow (needs you) and green or red (added and removed), so the row colour still says what changed.

| Token | Dark | Light | Used for |
|---|---|---|---|
| `keyword` | `#C4A2FF` | `#6A2FC2` | Keywords, tag names |
| `string` | `#FFAE80` | `#8F3E0C` | Strings, regexes |
| `number` | `#8FA8FF` | `#2448D6` | Numbers, true / false / null |
| `function` | `#8FA8FF` | `#2448D6` | Function names, headings |
| `type` | `#5ED6BC` | `#0B6A5D` | Types, classes, built-ins, attributes, keys |
| `comment` | `#9AA0AA` | `#575B63` | Comments, in italic |

Files in a language the viewer doesn't know stay plain ink, rather than guessed.

## Layout

The window's frame (decisions.md, "Cleaner Mac layout", 2026-11-21: mock 1, with a full-height panel that has no rounded corners on its left side). Sizes are CSS variables at the top of `app/src/ui/styles.css` (`--side-w`, `--panel-w`, `--top-h`, `--divider`, `--ground`); the header and panel are `Head` and `SidePanel` in `app/src/ui/frame.tsx`. The owner is trying it out, so expect changes.

**Grounds, no lines.** Three regions told apart by their ground, never by a hairline:

| Region | Dark | Light | What sits on it |
|---|---|---|---|
| Sidebar, side panel, window | `bg` | `raised` | Selected rows and setting boxes one step up (dark `raised`, light `hover`) |
| Chat sheet | `raised` | `bg` | Bubbles, the message box, pills, cards, code one step up (dark `hover`, light `raised`); quiet buttons and chips inside them on `edge` in dark |

This is done by shifting the surface tokens inside a region (`.side, .panel` in light, `.main` in dark), so components keep writing `bg`, `raised` and `hover` and land one step above whatever ground they are on. No new colours. In dark, `ink3` on a bubble (`hover`) is about 4.1:1, so keep times and counts outside bubbles as before.

**Sheet.** The chat (or a task, Memory, the full Board, the large sandbox) sits on a flat sheet flush to the window's top, right and bottom, with one 1px `--divider` (a `border-left`, so nothing inside paints over it) against the sidebar. Split thread, task, and artifact panes share that surface, split by the same 1px line; the `.split-gutter` / `.aw-gutter` drag zone sits over the line (8px wide, no room of its own) and shows its grip only on hover. Messages fade out under the header as they do above the message box.

**Top band (one line, 2026-12-22; one button since 2026-12-28).** Everything in the window's top row centres on one line, 26px down in a 52px band (`--top-h`): the traffic lights, the sidebar's button, the chat's name pill, and every header to its right (side panel, task, thread, artifact, pull request). Over the sidebar there is only its button, 8px after the lights; the rest of the row drags the window. macOS draws the lights in two sizes, by its own version and by the SDK the app was built with (14px, or 12px and 4px lower for the same setting), so the app never assumes one: `src-tauri/src/lights.rs` asks macOS where it puts them, before the window opens, and centres that on the line, starting 20px in. Never put a fixed height back in `traffic_light_position`. There is no second band: two lines 6px apart was what made the buttons look crooked.

**Corners (2026-12-22).** A button in a corner sits as far from the side as from the top. In the top band that is 8px and 8px (a 36px button in 52px): New, Back, More, Close, Minimize, in every pane. Dialogs keep one number of their own on both sides (Settings 14, New 22), the message box 7. Buttons beside each other are 8px apart. `make corners-e2e` measures every corner on every screen, and fails when anything you can press has a square ground.

**Header.** In the middle, a frosted `.head-pill` (always a soft tinted capsule with a backdrop blur, one step brighter on hover or when details are open; in a crew or group chat the messages scroll up under the header and fade out at the very top of the sheet), height 36, radius 999: the avatar at 26px, the name in 15px 600, and a subtle chevron that turns when the right-hand Details panel is open (crew `SidePanel` or group `GroupSidePanel`). In a task it reads the task's name and status icon. A click (or ⌘I) toggles Details. Right-click gives the context menu (without redundant "Open"). On the right: only active chips (like live Computer use) or task-level `⋯` when actionable.

**The message box moves as one (2026-12-25).** When it grows or shrinks, its height, text, files and buttons run on one spring (`box-motion.ts`): about 260ms, whole pixels, keeping its speed when it turns around, at once with Reduce motion and when you change chats. Its corners are 22px at every height and never animate; one line caps them at its exact oval. Never give a box that changes height a 999px radius: animated to a smaller one it stays a balloon, then snaps. `make box-grow-e2e` checks every frame.

**The text in the message box comes first (2026-12-27).** It always has a comfortable width. When the buttons leave less than 160px beside it, or less than the words need, the text takes the whole box and +, the model, Stop, After this and Send go in one row under it, as on iPhone. That goes by the room really left, and holds for the draft: the box doesn't flip as you type, nor move your words because the agent finished. In a tight row only the model's name is cut short; the other buttons stay whole. `measureComposerExpand` in `ui.tsx`; `make box-room-e2e` checks it after every letter.

**The sidebar's foot is you, Search and New (2026-12-28).** Your face and “Captain” on the sidebar's own lines (face centred at x 28, name at 52), a click from Settings; then Search and New, 36px, 8px apart and 8px from the side and the bottom. With a second account (`AccountSwitcher` in `remote-accounts.tsx`) the row is the account you are in: its letter tile (`ink` for this computer, `work` for a remote one, `ink4` offline), its name, and one line with the computer and its state, or the yellow half ring and “Personal needs you” when another account waits on you. A click opens the accounts above it, with Settings under them. No plan usage here: every crew member and job can run on another AI. Usage is the small ring by the model name in each message box, and Settings, Usage. When a plan runs out there is one notification per AI (“Claude ran out”, with how many jobs wait and until when), a strip over the message box only in chats on that AI, and a pause mark on each job that waits. “Connect an AI” takes your place when none is ready.

**Update card (2026-12-24).** One card above your name, for the AI tools (Claude Code, Grok Build, the app's own copies) and Surfers itself: whose update and version in 600, what is new in a line, then Later (quiet) and Update. On `raised`, never yellow: yellow shows only when the installed version can't run any more and chats wait on it, and then a strip over those chats' message boxes has Update too. Several updates are one card with a row each and Update all. While it runs the card says so with a bar, a failure says why with Try again, and done goes away by itself. With the sidebar closed it is a small button beside the sidebar's own; one click updates, the arrow opens the card. AI tools update by themselves when nothing runs on them (Settings, General, on by default), and the card then says in one line what changed. On iPhone the same card is above the sidebar's foot, with “on your Mac” in the title. The server writes the words (`app/src/shared/updates.ts`); `UpdateCard` (Mac) and `UpdateCardView` (iPhone) only draw them.

**One list (2026-12-28, "Quiet top").** The sidebar is one 302px column (302 to 404 by dragging) and one list, like the iPhone's: Pinned, Crews (groups too), Projects, Apps (`shared/side.ts`, `side-list.tsx`). All but Pinned fold, and what you folded is kept; Apps starts folded. A folded section keeps the chat you are in and carries the yellow mark, or a count, for what waits inside. A row is one line and says only what waits: it ends in the yellow mark or a count, never both, and in nothing when nothing waits. Pointing at it shows the rest: when it last said something and its pin at its end, its last words in a tip beside it. A heading shows + while the pointer is on it, for that section only. What needs you below the fold is named by a small pill under the list that goes there; it never covers a row. Lines: faces, status marks and your own face centre at x 28; names and titles start at 52, headings at 14; marks, counts, pins, folds and New centre 26px from the right edge. Rows run from 8px to 8px before the edges. `make side-e2e` measures all of it. The Crews and Projects switch it replaces, its glass slide and the gear are gone.

**Closing the sidebar (2026-12-22).** The button beside the traffic lights (`panel-left`, 36px, x 88), ⌘\, or dragging the edge under 190px closes the sidebar completely: no rail, the chat takes the whole width, and only that button stays, in the same place. Whatever header is leftmost then starts 8px after it (`html.side-closed` and `--side-clear` in styles.css). A mark on the button's corner, clear of its icon, says what the sidebar would: the yellow half ring when something needs you anywhere or in another account, a count when something is only new; its tip says how many. It stays on top of a full screen artifact or pull request.

**The sidebar on iPhone (2026-12-27).** There is no Home: the app opens in the chat you were in last, with the sidebar behind it. A swipe right anywhere on a chat, or two lines at the top left, slides the chat off it; the chat stays in view beside the list, dimmed, and a tap on it or a swipe back closes it. Something that scrolls sideways (a table, code) keeps the finger, unless the swipe starts at the screen's edge. In a task or thread the same swipe goes back: one swipe, one step. Hold the two lines, or Back, for the last five chats. One list on `side` (one tone from the chat in light): Pinned, Crews (groups too), Projects, Apps; all but Pinned fold, and a folded one carries the yellow mark. A row is one line of 48pt: a 32pt face 20pt from the edge, 12pt, the name; it ends in the yellow mark or a count, never both, and in nothing when nothing waits. The open chat sits on `sideOn`, a highlight that slides to the chat you pick. A project shows its tasks that need you; the one you are in shows Ready and Working too, then All N tasks (its board). At the foot, within reach: you (computers, Settings), Search, +, their middles under the faces' middles. A chat that needs you below the fold is named by a small pill that scrolls there. Holding a row has Pin, Mark as read, Board and Mute.
What waits elsewhere is beside the two lines, inside the same glass, as Back has it in a task: the yellow mark, else a count. When something starts to need you, the name at the top says so for 3 seconds (a tap goes there), and the mark stays beside the lines; what waited before the app opened is only there. While the computer is asleep one line over the message box says so. Rules in `Sources/Model/Side.swift`; `SideDeck` slides, `SideView` lists, `SideButton` is the two lines.

**Active Chats sidebar (Model 1).** Crew members are reusable independent teammates, while the sidebar shows only active conversations: all groups plus direct DMs with messages/tasks or standalone crew (never 0-message group-only crew). Hidden crew remain reachable in Group Details, `+` menu (`Message crew`), and `⌘K`. Group rows display live working dots, active crew preview, and a parallel count badge when multiple threads run at once.

**Settings (nine pages, 2026-12-26).** Named after what's in them, in three quiet groups: General, Account; AI, Usage, Git, Apps, Computers, Routines; Storage (and Developer in dev builds). No intro lines and no search: ⌘K finds a single setting. Every setting is one row (`set-row.tsx`): 48px, a short label 14px in, its control ending 12px from the card's edge. A line of help under the label only where the choice has a consequence (in `waitink` when it's a risk); anything longer goes behind the small i (`Info`). A new setting is a new row on the page a person would guess. `make settings-e2e` measures every row. The iPhone's Settings uses the same names.

**An AI's version.** On its own row in Settings, AI: the installed version, then one of Up to date, Checking…, 2.1.354 available, Updating…, Couldn't check, and one button that keeps its place (`toolLine` in `shared/updates.ts` writes the words). When you can't get the maker's newest version, the i says why.

**Side panel.** Full height on the right, flush to the window's edge, on the sidebar's ground, with the 1px divider down its left. Closed, it has no width; open, `--panel-w` (320 to 400px, 28% of the window), and the sheet narrows to make room. Opening animates the width over `--d3` with `--e-out`, closing over `--d2` with `--e-in`; with reduced motion only the content fades. From the top: a close button (top right, Esc), the avatar at 72px, the name in 18px 600, a quiet `ink3` line ("Crew member · 2 folders · in 1 group"), then the tabs as words (14px 500 `ink2`, the open one on `raised` in 600, an `ink` dot for something new, the shortcut in each one's hover tip): Details, Board, Computer. Open or closed and the last tab are kept for the window, not per chat. ⌥⌘1 to ⌥⌘3 open the tabs in that order (the same tab again closes the panel); ⌘1 to ⌘9 belong to pinned chats.

- **Details.** The project's or bot's settings (`app/src/ui/details.tsx`). The avatar and name on top are the look and name settings: hovering the avatar shows a soft "Change", a click opens the faces under it (the New dialog's grid, in a `raised` box), and a pick saves at once with the wobble; the name looks like text, gets a `raised` ground on hover and turns into a field on click (Enter or leaving saves, Esc undoes, an empty name goes back). Five rows: What it does, Agent ("Opus 5.5 · Medium"), Folders as `raised` chips with "+ Add", Memory, and Usage. Everything else (Commands, Sandbox, Skills, Repos & PRs, Apps, where tasks work, commits as) is under Advanced, closed until you open it. Delete is a quiet `del` text link at the bottom and still asks first. Rows inside a box are split by the ground showing through (a 1px inset in the panel's `bg`), never a hairline. Stop all work lives in the project's right-click menu. There is no workflow screen (removed 2026-11-21; existing workflows keep running).
- **Board.** A short list grouped Working, Needs you, Ready, Resolved (newest first), each group headed like a full board column: title in 600 (up to 2 lines) and the card's meta line, Resolved titles in `ink2`. A click opens the task. "Open full board" shows today's Board in the chat's place.
- **Computer.** The sandbox's live screen at the panel's width. It only watches until Take control, which lets your clicks through (outlined in `work`) until Hand back. Open large shows it in the chat's place, and the panel closes so it never shows twice. With no sandbox, today's empty state.

App Settings opens from your own row at the bottom of the sidebar (⌘, still opens it); with several accounts it is in that row's menu. Updates show as the card above it (Update card, above), never as a yellow dot. Yellow stays "needs you".

## Type

One family: **Instrument Sans**, falling back to the system font. System mono only for code, branch names and paths.

| Use | Size | Weight |
|---|---|---|
| Welcome motto | 34px | 400 |
| Document title (h1 in a Markdown artifact) | 24px | 700 |
| Answer line, document section (h2) | 19px | 600 to 650 |
| Dialog title, capture field | 18px | 600 / 400 |
| Lead replies, message box, header title | 16px | 400 / 600 |
| Body, card titles, project names | 15px | 400 / 600 |
| Secondary lines, buttons, nav words | 14px | 400 to 600 |
| Pills, code | 13px | 500 to 600 |
| Times | 12px | 400 |
| Badges | 11px | 600 |

`styles.css` uses only these nine sizes. `make style-check` fails the build on any other.

Line height 1.45. Sentence case everywhere. No all caps.

## Shape

| Radius | Used on |
|---|---|
| 10px | Buttons, nav words, list rows inside a floating list |
| 12px | Search field, form fields, capture rows |
| 14px | Project rows, board cards |
| 16px | Task cards, notes, floating lists |
| 18px | Agent reply bubbles |
| 22px | Your chat bubble |
| 20px | Message box, dialogs |
| 999px | Pills, round buttons |

`styles.css` uses only these radii (plus 0 and 50% for a square and a circle). `make style-check` fails the build on any other.

Spacing steps: 2, 8, 10, 12, 14, 16, 24. Cards pad 16 by 18. Content pads 24.

Shadow, floating things only: a 1px ring in `hover` plus `0 16px 40px rgba(0,0,0,0.35)`.

## Components

**Crew row.** 40px, one line: a 28px face, 10px, the name in 14px 500 (600 when something in it is new or needs you, and for the open one), then the yellow mark or a count. A group's face is two cats set apart, and a small green dot on a face means it is working. Selected: `raised` background, 12px corners. Under the pointer the time (12px `ink3`) and a 28px pin button (`RowPin` in `ui.tsx`) show at its end, before the mark, which never moves: one click pins the chat or lets it go, without opening it. A muted crew member keeps its small bell mark; a pinned one carries no mark, the Pinned heading says it. The iPhone's rows are the same with a finger's sizes.

**Pinned.** With anything pinned, the list starts with a "Pinned" heading and the pinned chats, whatever they are, in the order they were pinned. It scrolls with the rest, so many pins never push everything else out of reach, and it doesn't fold. ⌘1 to ⌘9 open the pins in order; the heading shows "⌘1 – ⌘3" on the right while the pointer is on the section. Pins come first in ⌘K before you type (group "Pinned"). The list always reserves the scroll bar's width (`--sbw`), so rows keep their edges whether or not it scrolls.

**Project and task rows (2026-12-28).** A project is a row like a crew member's, with its tasks under it, one 32px line each: the mark centred under the face, the title in 13px under the name, and how much is new. When it last replied (12px `ink3`) and what it asks, its pull request or what it made (in a tip) show under the pointer. The project you are in lists what needs you, then Ready, then Working, the latest reply on top (`shared/task-sections.ts`, `task-list.tsx`), with no headings: the marks say it. What rests is one quiet line under them, "26 idle and resolved", which says how many of those still wait for you and opens the Idle and Resolved rows. Any other project lists only what needs you; its fold (a 28px round button at the row's end under the pointer, or ← and →) opens the rest. When a task's own line shows a mark or a count, its project's row doesn't repeat it; folded, the project speaks for them all. The open task keeps the blue tint and 3px rail. While the pointer is on the list no row changes place.

**Idle.** Merged and closed work, and anything that isn't working and hasn't replied for 14 days. Nothing closes by itself because of it: a task that waits for you keeps waiting, with its mark in grey, and stops counting in the yellow marks and the Dock. "Resolve 3 finished…" under Idle asks first and never includes one that waits for you or has unmerged work.

**Unread badge.** What you haven't looked at yet, as a number: each finished reply of a lead or crew member, and in a job each finished reply, open form and question (`taskNew` in `shared/unread.ts`, `Unread.new` on iPhone). Progress notes never count, and a question or a Ready mark that a reply already told counts once. 18px pill, `ink` fill, `onInk` text, 11px in 600. It sits at the end of a sidebar row, where the yellow half ring takes its place when something needs you. Never yellow: yellow stays "needs you". The open project's row counts only lead replies, because its tasks carry their own badge. Opening a chat clears its replies and shows an "N new" line above them; opening a task clears that task. The Dock does not count these: it shows how many things need you (see Notification). The mock is [Unread badges](https://claude.ai/artifact/S9x4iFpnQ4KA57gKXzi2jF).

**Avatar.** One of 12 floating Surfers cat breeds drawn as clean flat SVGs (`app/src/shared/avatars.ts` lists the 12 breeds; `app/src/ui/cat-svg.tsx` renders them on Mac and `Sources/UI/CatAvatar.swift` on iPhone). Every cat shares the same fixed 3/4-right round mochi silhouette, vertical pill eyes with organic staggered blinking (paused under reduced motion), tiny button nose, and clean flat edges with no background, border, or accessories. Running (lead or any task working) shows a green dot (`add`) on the bottom right in sidebar rows; Needs you is the yellow half ring at the row's end. Widths: 40 in the Crews list, 24 on a project's heading, 28 in the header pill, 72 at the top of the side panel, 26 in the activity line. Picked in the New dialog (guessed from the name until you pick) or by clicking the avatar at the top of the side panel (6×2 cat breed grid); a pick replays a small wobble. Projects made before the cat set get the least used breed when the Mac starts, so a dozen never repeat.

**Cards of jobs (2026-12-22).** In a project's chat the jobs a request started are one card under the reply, as wide as the message box, one line per job (`JobLine` in `crew-chat.tsx`): status mark, title (14px 500, 600 when something is new) over one line of what it asks, does or got done, then its pull request (Merge #140 when it can go in, else its number and state, which opens the changes), the time and the count, each in its own column. It changes in place. News about a job further up goes on one “Updates · 3 jobs” card with the same lines; a job on the card right above is not said twice. The brief on a job's page is folded to “Brief from Surfers”.

**Text weights.** Three only: 400 for text, 500 for buttons and quiet titles, 600 for titles and what is new. `make style-check` fails on any other. Small text is `ink3` or darker, never `ink4`, so it keeps 4.5:1.

**Start screen (Blink, 2026-12-22).** The 64px logo blinks every 3.6s over a 96x2px line with a 32px piece running along it. No words, unless it takes over 4 seconds, then “Starting…”. Drawn twice, in `src-tauri/loading/index.html` and `PaddleOut` in `surf.tsx`. Still with reduced motion.

**Task card.** No fill, a 1px `edge`, radius 16, max width 640 (560 until the column passes 760px), so it never reads as an agent bubble. On top, a `raised` strip: “Task” in 600, the AI and model in `ink2`, and the status pill on the right. Below, on the chat ground: title in 600, then one sentence in `ink2`, or the question plus answer buttons, or a line plus an Open button. While it works, "3 of 4" from its Fixed and left list sits before the pill in `ink3`, 12.5px (left out when Resolved). Resolved: the strip loses its fill and the edge becomes `line`, with a grey title. The open task gets a 2px `ink3` outline. Mock: [Task cards vs chat bubbles](https://claude.ai/artifact/FR736CGAc1xahdPy4ZKPg4).

**Status marks (owner's pick, 2026-12-24).** One set, `StatusIcon` in `ui.tsx` and `TaskMarks.swift`, wherever a task's status shows (sidebar rows, the task's name pill, cards in the chat, the palette). All are one 18px circle, told apart by how its line is drawn, not only by colour. Needs you: half a line, half dots, in `need`. Stopped with an error: a red ring with "!" in `del`. Ready: eight dots in `ink`. Working: a turning ring in `work`, still while it is paused. Idle: Ready's dots, or Needs you's half and half, in `ink4`. Resolved: an `ink4` disc with a check. Where something inside needs you (a project's heading, the switch, the sidebar's button) it is the same Needs you mark (`NeedMark`). Unread is always a number, never a dot, so the two can't be mixed up. Each has its word as its label and hover tip. On the Mac, a mark that changes in front of you turns into the next one (`mark-motion.ts`): the turning line slows into Needs you's half, or closes into a ring that breaks into Ready's dots, and Resolved's disc grows from the middle before its check is drawn. It is over in 480ms, follows a row that moves to another section, and at rest it is the plain drawing again. With reduced motion the ring is still and a new mark fades in over 100ms.

**Status pill.** Only on task cards in the chat, which have room for the word: the icon, then the word. Working: `hover` ground, `work` text. Needs you: `sigsoft` ground, `sigink` text. Ready: `hover` ground, `ink` text. Resolved: no fill, a 1px `line` ring, `ink2` text. The app sets Resolved itself (merged, nothing to merge, or closed); there is no Mark done button, only Mark as resolved in the task's ⋯ menu at the top right of its chat. The stored status id stays `done`, so the phone and old data keep working.

**Message box outline (2026-12-23).** The thinnest line the screen can draw (`--box-w`: 0.5px on sharp screens, 1px on others) in a soft `ink3` mix (`--box-edge`), one small step stronger while you type (`--box-edge-on`). No ring: the text cursor shows the focus. Every other control keeps the `--focus` ring. Dragging files over it keeps its 1.5px `ink3` outline.

**Pill row.** Sits right above the message box. Each pill: a 14px icon in `ink2`, label in `ink2`, count in `ink`, one step above the sheet (`raised` in light, `hover` in dark), one more step when open. Opens a floating list above itself. Max three pills: Tasks (`board`) and PRs (`pr`) in a lead or bot chat, PRs in a task, and Artifacts (`page`) in any chat with an artifact. The Artifacts pill reads the newest artifact's title (cut with …) and "+N" in `ink3`; its list, "Artifacts in this chat", is oldest at the top and latest at the bottom (scrolled to the bottom on open, right next to the pill) with a compact 72×46 preview thumbnail on each row, title in 600 (with a quiet `Latest` tag on the bottom item when there are several), and "Kind · vN · time" in `ink3`, and a row opens the artifact window.

**Message box.** `raised`, radius 20. Round attach button on `hover`, a 16px field, round send button in `ink`. Clicking anywhere on the card (padding, empty toolbar gap, around the field) focuses the editor; buttons and popups stay interactive. No chips, no options. A Resolved task keeps it, reading "Add to this task. It picks up where it left off".

**Plan usage.** Just left of Send, in chats whose AI reports its plan limits (Claude on Claude Code, ChatGPT on a ChatGPT plan): a 16px ring (`ink` on `edge`) for the fuller window and its percent in `ink3`, 13px. "92% · resets 4:10 PM" in `ink2` when the AI says you're close, "Back at 4:10 PM" in `ink` 600 while out. Click for a floating card with each limit (bar, percent, reset) and Settings. Never yellow.

**Buttons.** Primary: `ink` fill, `onInk` text. Quiet: `hover` fill, `ink` text. One primary per group. Labels say what happens.

**Header pill.** See Layout. There are no tabs or buttons in the header any more.

**Board column head.** The status icon, the word in 600, the count in `ink3`.

**Board card.** `raised`, radius 14, pad 12 by 14. Title in 600, up to 2 lines then …, and one meta line in `ink3`, 12px. No status pill (the column says it), no summary, never a raw command. Working: what it is doing, from the live `set_plan` phase or a cleaned-up step ("Running tests", "Reading files", "Editing styles.css"), then the time since it started, "· 12m". Needs you: the question, short ("Allow a command?"). Ready: its pull request as a chip in its PR colour ("#111 ready to merge" in `add`), else "Ready for review". Resolved: "Merged · yesterday", "Closed without merging · Fri" or "Resolved · 2h"; no fill, 1px `line` outline, `ink2` title. Resolved shows the 10 newest, then a quiet "Show all N". Rules in `app/src/shared/task-meta.ts`.

**Note.** `raised`, radius 16, text plus a source line, a New tag while unseen, and the replaced words struck through for a day.

**Memory library.** Opens in the chat's place from the Memory row in the side panel's Details. Two columns under the header: a 260px tree on `bg` with a `line` hairline on its right, and the open file. Tree: group labels in 13px `ink3` (This project with "+ New", Shared by all projects with "+ New", Not sorted yet), folders in `ink2` 500 with a chevron that turns to fold, files as 14px rows (radius 10) with the `note` icon in `ink3`; the open one on `raised` in 600. A file an agent saved into shows "New" in 11.5px 600 `work` until opened (the approved mock's choice, not yellow). File: library · path in 13px `ink3`, title 18px 600, summary in `ink2` (both change in place on click), a quiet `ink3` line saying sessions open the file when its summary bears on their work, then Note cards; the message box at the bottom reads "Add to <path>". No setting for when a file loads (removed 2026-11-21: agents decide). Sort into files shows the agent's files as `raised` cards with fields on `bg`. Mock: "Memory library mock" (2026-11-21), without its Pinned group and Loads chip.

**Pull requests.** A task's PRs open from a PRs pill, first in the row over its message box (the task header shows no branch, PR chip or Changes button; the header's Merge hides while the next steps under the reply offer it). Each row: title, a status dot and words, the PR link and the branch, each with Copy. Merged PRs sit below a line. Status, first match wins (`prStage` in `app/src/shared/pr-status.ts`), with its tone from `prTone`: **Merged** (`merge` purple); Closed, Not opened yet or Draft (`ink3`, grey); Needs a fix, a check failed (`del`); Has conflicts (`del`); Checks running (`wait`, amber); Waiting for review, GitHub says it's blocked (`wait`); else **Ready to merge** (`add`): open, checks pass or none, and GitHub says clean or doesn't know yet (always on Bitbucket). The dot is the tone's colour and the words are too, in 600 (amber words in `waitink`); grey words stay `ink`, 500. The " · repo #12" after them stays `ink3`, 400. Green, amber and purple are only ever dots, icons and words, never a filled ground. The PRs pill (task and lead) colours its PR icon from all its PRs (`prPillTone`), grey ones not counting: any red → `del`; else any amber → `wait`; else all ready to merge (merged ones aside) → `add`; else all merged → `merge`, with the merged icon; only grey ones → plain. Its words come from `prPillSays`: one PR shows its number and state ("PR #147" in `ink` 600, "Ready to merge" in its tone, 600), several the count and what matters most ("3 PRs", "1 failing"), and work in no PR yet says Changes. The lead's PRs list shows the same dot and words. **PR links in messages** (`pr-link.tsx`; iPhone `PrLinkViews.swift`): a 14px icon in front, `add` open (also before it is known), `merge` merged and final, `ink3` draft or closed; the other theme's green and purple in your own bubble (`--add-on-ink`, `--merge-on-ink`). Checks stay on the pill. Pointing at one for 250ms opens a 340px card (radius 16): title, repo and number, author, age, lines, files, state; `hover` bars while it loads, one line of why when it can't. iPhone: touch and hold. A bare PR or issue link shows as "repo #12"; issues have no icon. A click on any web link opens the browser; right-click has the rest. There is no Review page (removed 2026-11-20) and no Ready box of fixed buttons (removed 2026-11-21): the agent's Next card under its final reply holds what to do next, and a task whose work is merged stays Ready (settled) and resolves itself after a quiet while. Mock: [Task PRs and links](https://claude.ai/artifact/LVpBytzfSG2A5vxQk7LSfn).

**The PR viewer (owner's pick, 2026-12-28).** Three parts, top to bottom, beside the chat or full screen (`pr-workspace.tsx`). **Tabs** (`pr-tabs.tsx`), one per pull request, like a browser's, on the `ground` in the 52px top band: a dot for its state and its title, fading at the end; the open one is on the page's own tone and joins it, with 12px corners and an 8px curve at each foot. A draft and work in no pull request yet have a ring for a dot. Open ones first, then work in no pull request, then ones added with +, merged ones last and dimmer. Pointing at a tab says its full title, number and state; ⌃Tab goes to the next one. + (there only when the project or group has other open pull requests) lists them, and one you add gets an ×. From five tabs on, the count at the end lists them all with full titles. A single pull request has no tab shape, just its title and number. **One row** (40px): Files, Checks, Reviews and About as S capsules, the open one on `raised`, then the one S button for what the pull request needs next (Merge in `add`; Fix checks, Fix conflicts and Open PR in `ink`; Auto-merge quiet) and ⋯ for the rest, its middle under Close's. Checks says ✓, a spinner, or "1 failed" in `del`. **The page:** Files has a 212px list and the open file. The list shows + and − only on the row you point at or have open, comments always, long names cut in the middle, and a field to find a file from 12 files on. ↑ and ↓ go from file to file, Space scrolls the file. Code has one number column (the new number, the old one on a removed line), 20px rows, the faint zebra, "33 lines unchanged · where" in place of git's `@@`, and comments as `raised` cards under their line. A file that is new or gone is plain code with a 3px edge in `add` or `del`, not a wall of one colour. Checks that need a look come first, open, and the ones that passed fold into one line. What isn't here yet says so only after a quarter of a second, so a quick answer never flashes a word. A diff that may be old steps back to 45% with "Updating…" until the new one is here. The iPhone's page follows the same rules, with ⌃ and ⌄ at the top for the file before and after.

**Fixed and left.** One card in the task's chat, under the brief, that the agent keeps with `update_checklist` and that changes in place. `raised`, radius 16, pad 14 by 18. "Fixed and left" in 600, the count ("3 of 4") right in `ink3` 13px. One row per item, 14.5px ink: ✓ in `add` for done, ○ in `ink3` for open. No buttons.

**Next.** The agent's suggested steps (up to three) under its final reply: one row of M buttons with their icon, the recommended one first and filled `ink`, the rest on `raised`; what a step does is its tooltip. A click waits two seconds, then sends the label as your message (Tapping an offer). Once you write anything they go quiet (disabled, 45%), and the one you picked keeps a check. `NextCard` in `task-cards.tsx`; group threads use it too.

**Talking while something runs.** Work that goes on beside the talk shows in one place: the strip over the message box (`RunningStrip` in `app-sent.tsx`, `AppSentViews.swift`), with the working dots, its name, how long and Stop, and its output one click away. It is grey, never `signal`. Send always sends now with an AI that reads while it works (`shared/live.ts`, `MidTurn.swift`), and **After this**, a small capsule by Send that is there only while something runs, waits until all of it is done. A message that isn't read within 3 seconds says why in one grey line under it. With an AI that can't read while it works, the tray's title says that. A pass on code that changed since shows a clock and "on older code", never the tick.

**An emoji instead of a reply.** An agent whose whole reply is one emoji puts it on your message: a 22px badge with a 13px emoji and a 2px ring in the chat's own colour, over the bubble's top left corner (9px out, 13px up), clear of the words and of the buttons beside the bubble. It takes no room, so nothing moves. Your own emoji sits the same way on the top right corner of an agent's reply. When a reply is still to come, a small line with a clock under your message says what it waits for ("Replies when CI on #178 finishes"); once it came further down, the line says "Replied below", and "No reply came" when it never did. A badge pops in once (0.35s, a short fade with Reduce Motion). `reaction.tsx` on the Mac, `ReactionViews.swift` on the iPhone.

**Tapping an offer.** Every button that sends something for you in one tap (a suggestion, a choice card's option, Continue, a pull request's Merge, Fix checks, Fix conflicts and Open PR) works the same on the Mac (`tap.tsx`) and the iPhone (`TapButton.swift`). It goes grey (`--tap-wait`) at once and fills back up from the left over two seconds, its words readable throughout, with Undo right beside it at the same height. Pressing it again does nothing; pressing another offer of the same chat switches to that one. Then the button slides into the chat as your message, with Sending under it if it takes longer than 0.4s and Sent for a moment after. A busy crew member's goes to the queue above the box, and the offer comes back if you take it out. Not sent stays on the message with Try again and Cancel on the Mac; the iPhone keeps it until the computer wakes. With reduced motion nothing fills or slides and Undo counts the seconds. Send in the message box, a button that sends several picks at once, and items in a menu don't wait: those were already a second step.

**Artifact card.** What an agent showed with `show_artifact`, as a preview card: up to 420px (never wider than the card width), radius 16, `raised` like the bubbles. On top a 170px thumbnail of the artifact's top that fades into the card; below it one row: the kind icon in a 30px rounded square on `bg`, the title in 600 with "Page · v2 · just now" in `ink3` under it, and "Open ↗" in `ink2` on the right. The whole card opens the artifact window (no Open button) and lifts 2px on hover. Pages run scaled down in the viewer's locked-down frame, a few at a time and only near the screen; pictures cover the box; documents show their first lines; PDFs and anything that fails show the kind icon on a calm ground. It sits at the end of the turn that made it, after the last reply; the steps keep "Made “title”". An older version updated in a later turn becomes one `ink3` line, "<title> · v1, updated below". Decided 2026-11-21 (decisions.md, "Artifact preview card").

**Artifact viewer.** An artifact opens by default in a resizable **split panel** on the right of the chat (`artifact-window.tsx`), on the same flat surface, split by a 1px divider that doubles as the drag handle (double-click resets to 50/50, width kept on this Mac). A new artifact slides into the split panel without stealing focus from the chat composer, and never covers the chat. Header: the kind icon, the title in 600 with "Page · v2" in `ink3`, then Comment, ⋯ (Open in another app, Show in Finder, Copy source or text), Picture in picture (pops out into a floating, draggable, 8-edge-resizable window over the full-width chat, with Dock to side panel), Full screen (covers the entire Mac window edge-to-edge; Esc exits full screen first, then closes) and Close (Esc while focused). In split mode the artifact's reply bar stays hidden until Comment is on or pins are waiting (since the chat composer is right beside it); PiP and full screen keep the reply bar with the agent's latest reply line. **Comment** (filled `ink` while on) turns the cursor into a crosshair: a click drops a numbered `ink` pin and a small note box, which names what is there ("Note on the "Save" button"). Notes gather as chips over the reply box and go out with it as one message (`artifact-notes.ts`). Pins never use yellow. Opening the split panel closes the Details/Board side panel and vice versa. There is no Source switch for artifacts; the open artifact's card gets a 2px `ink3` outline, and a new version of the same title swaps into the open viewer.

**Artifact on the phone.** Full screen with × on the left and the picture-in-picture button (`pip.enter`) on the right. The bottom bar has ⋯ (Copy, Share) on the left, Comment, and Send when notes are waiting. Picture in picture shrinks it into a small live window over the chat: drag it, it snaps to the nearest corner, a fling to the side tucks it into an edge tab, a tap opens it full screen again, and it moves up for the keyboard. Swiping the full screen down also shrinks it. Comment works as on the Mac (tap to pin, same message); after sending, it drops to picture in picture so you see the reply.

**Reopened line.** When a Resolved task is reopened by a message, a centred `ink3` 13px line: "Reopened", or "Reopened · new branch fix/x-2 from main".

**Form card.** When an agent needs three or more answers it opens a form (`ask_form`) instead of a numbered list. `raised`, radius 16, max width 640. One section per step, with step tabs that show answered counts, and Back / Next, then Send answers on the last step (⌘↩ sends from anywhere). Fields sit on `bg` with a `hover` hairline. The agent's guesses are filled in with a dashed outline and a "Guess" tag naming the source, and turn solid once you change them. Every question has Skip; "Prefer not to say" only where the agent offers it. Nothing blocks Send: empty fields go back as not answered. After sending, the card folds to a summary with Change answers. Your draft is saved on the Mac as you type, so the phone opens the same form on the same step. Mock: [Agent question forms](https://claude.ai/artifact/3xAvgt1WDfhEvU2d5y31gQ).

**Dialog.** `bg` fill, radius 20, floating shadow. Title, fields, actions bottom right.

**Notification.** macOS's own banner, and the same on the iPhone. Title: the task, project or bot. Body: one line starting with a status word, "Needs you: npm publish", "Ready: Added the stop list", "Resolved: Merged on github". Buttons: Allow, Deny, Open on a permission prompt; Open on other questions and choice cards; Review and Merge when Ready; none on Resolved (a click opens it). A task that finishes with nothing to merge goes straight to Resolved, so its notification is a Resolved one; one kept Ready for the files it made or for changes you're still sending gets Open instead of Review and Merge. Several from one project in a few seconds are one notification, "3 tasks are ready", with no buttons. One thread per project. Nothing for the chat open in the focused window. The Dock badge and the iPhone badge count things that need you. No settings and nothing to set up: Settings, Devices only adds "Notifications on" to a phone's line once it signed up. Rules in `app/src/server/notify.ts`, contract in [docs/phone-api.md](docs/phone-api.md).

## Motion

Tokens live at the top of `app/src/ui/styles.css`. Helpers are in `app/src/ui/motion.tsx`.

| Token | Value | Use |
|---|---|---|
| `--d1` | 120ms | Hover color, anything leaving |
| `--d2` | 180ms | Menus, fades, toggles |
| `--d3` | 260ms | Panels, rows, height changes |
| `--d4` | 420ms | The effort slider's snap, a number's roll |
| `--e-out` | `cubic-bezier(.2,.8,.2,1)` | Things appearing |
| `--e-io` | `cubic-bezier(.65,0,.35,1)` | Things moving, color changes |
| `--e-spring` | `cubic-bezier(.22,1.2,.36,1)` | Things snapping into place |
| `--e-in` | `cubic-bezier(.4,0,1,1)` | Things leaving |

1. **Lists glide.** Sidebar rows, header icons, menu rows and Settings lists share one hover highlight that flows to the item under the pointer. Wrap the list in `Glide`. In a small switch (Theme, Format, Schedule or Webhook) the picked part slides to the one you pick over `--d3`; `slide.ts` watches them all, so a new one only has to be in its `SWITCHES`. The words and buttons never move, and it stops inside its track, with no bounce.
2. **Buttons fade and press.** Hover fades over `--d2`. Pressing scales to .97 (buttons), .985 (rows) or .92 (icon buttons).
3. **Leaving is faster than arriving.** Menus, dialogs, Settings, toasts and side panes animate out. Use `usePresence` to keep them mounted while they do.
4. **Only new things animate.** Messages already in a chat when it opens stay still. What you send lifts out of the message box and into its bubble in 320ms (`lift.ts`), while the arrow and Stop take each other's place with a small pop: the message has its place from the first frame, so the chat never waits for it or moves with it. A number rolls when it changes (`Num` in `num.tsx`: counts, percentages, 3/5): only the digits that differ move, up when it grew and down when it fell, over `--d4`. The badge or line around it never moves, a change you couldn't see isn't played back, and at rest it is plain text.
5. **Reduced motion keeps fades only.** No slides, scaling, springs or loops; fades of 100ms stay so changes are still noticed.
6. **Working ripples.** Working's three dots (`WorkDots` in `ui.tsx`, `.wdots`) rise 3px and go from .45 to full opacity and back, 1.2s ease-in-out, each .15s after the one before. Transform and opacity only, in a fixed 18 by 7px box, so the word, rows and cards never move. Needs you, Ready and Done stay still. With reduced motion the dots sit still at full opacity. They are hidden from screen readers; the label stays Working.
7. **Nothing animates a width.** A width that changes every frame rewraps the whole chat every frame. The side panel takes its room at once (the chat lays out once and keeps your place), then slides in with a transform two frames later, once that layout is on screen; a strip in the sheet's colour slides with it so the sheet's edge still glides. Closing mirrors it: the panel and the sheet's edge slide away, and the chat takes the room back once they are done. The Computer tab's screen starts loading after the slide. Opening it doesn't render the chat again. `make panel-perf-e2e` checks it.
8. **Latest on top.** The sidebar lists bots and groups by when they last worked, newest first; there is no drag. When the order changes, rows slide from their old place to the new one (transforms only, `--d3` `--e-io`); with reduced motion the moved rows fade in over 100ms. `LatestList` in `latest-list.tsx`, order from `latestFirst` in `shared/order.ts`.

9. **iPhone speeds.** `Motion.swift` has the phone's own: `tap` 0.14s for what answers a finger, `move` a 0.36s spring for what finds a new place, `open` 0.44s for the sidebar, and `pop`, the only one that bounces, for cats and status marks. A number that changes rolls (`RollingText`: counts, percentages, 3/5), and its bar or ring goes with it. A status mark turns into the next one with the Mac's own parts at the same moments (`MarkTurn` and `MarkArt`, in step with `mark-motion.ts`), in one Canvas. A tap acts at once and the picture follows, a finger can catch the sidebar halfway, and what changed while you were away is simply there, never played back.

The interactive reference is the [motion board](https://claude.ai/artifact/WEuWrHqvdniYCj3iwmeDBE) mock.

## Native feel

1. **The window never moves.** The app is pinned to the window. Only real scroll areas scroll, and they don't pass a swipe on to the window when they hit their end.
2. **Only content is selectable.** Messages, code, task notes, the diff, memory notes and text fields. Everything else can't be selected. Cursors follow what the pointer can do: the I-beam over text you can select, the hand over anything you can click (buttons, links, rows, tabs, chips, menu items, switches), the arrow everywhere else and over anything disabled. A new clickable `div` gets the `tap` class (or a `role`) so it gets the hand too. Boxes that only scroll sideways (code, tables, tab strips) contain overscroll on x only, so the up/down wheel always reaches the page.
3. **No browser menu.** Right-click on chrome or empty space does nothing. Text fields keep the Mac's own text menu.
4. **Right-click menus are the app's own** (`menu.tsx`): `onContextMenu={onMenu(() => items)}`. Destructive items are red, sit last, and ask first with `confirmFirst`. Selected text in a message gets Copy, Quote in reply and Search the web.
5. **Every bubble has its own buttons beside it** (`MessageActions`): Copy, Quote and …, right of a reply's bubble and left of yours, 8px off that bubble's own edge and level with its last line (in view beside a long one). A reply cut into several bubbles has a set on each, choice cards too, and Copy and Quote take that bubble alone. In …, over the line is the bubble (Copy, Quote) and under it the whole message (Copy whole reply when it was cut up, the thread action, Inspect); right-click has the same menu. Only the bubble under the pointer or with keyboard focus shows them. Their room (`--lane`: 92px, or 36px with … alone where the chat has less than 732px for messages) is always kept, so nothing moves. Shift+Tab in the message box goes to the newest bubble's buttons, arrows move, Escape goes back (`message-keys.ts`).
6. **Thin overlay scroll bars**, everywhere: an 8px hit area, a 4px round thumb, no track, quiet: `ink3` at 22% in dark and 28% in light (`--sb-thumb`), 40% with the pointer on the thumb. The thumb shows only while the area scrolls (or with the pointer on the thumb itself, never just because the pointer is over the list) and goes about 1s after scrolling stops. One passive listener (`app/src/ui/scrollbars.ts`) gives whatever scrolls the `scrolling` class; the rules are `::-webkit-scrollbar` at the top of `styles.css`. The 8px never change, so nothing moves when the thumb shows. Don't set `scrollbar-width` or `scrollbar-color`: Chrome then ignores the WebKit rules.

The mock is [Right-click menus](https://claude.ai/artifact/UccaxSYEW86sczNWKu4eSm).

## Asking before deleting

One pattern everywhere (`menu.tsx`). The mock is [Ask before deleting](https://claude.ai/artifact/3dmyDM1WfqrEhDYep68PmQ).

1. **Anything that deletes asks first** with `confirmFirst`: projects, bots, tasks, kept memory notes, memory files and folders (their toast then offers Undo, which puts them back), MCP servers and their saved secrets, sandbox computers, and signing out.
2. **Title** is the verb and the thing: “Delete this note?”, “Remove Linear?”. Never “Are you sure?”.
3. **Body** says what goes and what stays, in one or two lines. Bold the part people worry about (“Your folders and git branches stay.”).
4. **The red button** uses the title's verb, never OK or Yes. While it runs it reads “Deleting…”. If it fails, the error shows in the dialog and the button offers Try again. Pass `done` for a toast after it worked.
5. **Keys**: Cancel starts focused, so a stray Return is safe. Esc or a click outside cancels. ⌘⌫ again confirms. Tab stays on the two buttons.
6. **Small removals that lose nothing don't ask.** An always-allowed command, a folder taken out of a project, a suggested note you Drop: they go at once with `withUndo`, a toast with Undo for 6 seconds (paused while hovered) and ⌘Z. A dropped note only reaches the server when the toast leaves.
7. **No confirm** for Stop, Cancel install, or a file chip in the message box. No “Don't ask again”.

## Saying what happened

Every tap gets an answer, and a failure never looks like a success.

1. **Failures use `toastError`** (or `ctx.run`, which does it for you): red, a warning icon, `role="alert"`, and it stays until closed, with words you can select and copy. Plain `toast` is for things that worked and leaves after 6 seconds. Only say it worked when it did: `ctx.run(...).then((ok) => ok && toast(...))`.
2. **Toasts sit above the message box**, never on it.
3. **A lost connection always shows** as the amber "Reconnecting…" row over the dock (`side-dock.tsx`), whatever else the dock says. A start that never gets its state says so on the start screen with Try again.
4. **A button that asks the crew for something shows it asked** ("Asked the crew…", "Stopping…", "Sending…") and can't be pressed twice meanwhile. A disabled button's tooltip says why.
5. **A message never leaves without a file you attached.** If a file failed, Send asks first, and the chip says why it failed.
6. **Stop stays in reach.** While the crew works and you type, a quiet Stop sits beside Send.
7. **Every copy says so** with `copyToast`.
8. **Draft text survives a restart** (`draft-keep.ts`); files don't.
9. **A card you can no longer answer says why** ("You replied instead"), and a task waiting on you says "Waiting for your answer", not what it was doing before.

## Agent replies

Long replies are laid out for skimming (`reply-format.ts`, `REPLY_LAYOUT` in `prompts.ts`). The mock is [Readable agent replies](https://claude.ai/artifact/WHTjtUDfiUU2jKp5E3jLmD).

**Chat width.** The chat column and the message box (with its pill row) grow with the window up to 1180px, centred on the whole pane, with 24px side padding measured from the pane's edges (the scrollbar's 8px comes out of the column's right padding, so both sides match), and always line up. Thread and task panes use the same 24px. In it: running text up to 820px, task, decision and block cards up to 640px and artifact cards up to 420px (left-aligned with the reply), forms 640px, your bubble about 70% of the column but never wider than the text. Below a 760px column everything keeps its old size (text 640, cards 560, your bubble 520), less the room for the message buttons (at most 36px off the text). The task view and bot chats use the same widths (there the brief stops with the text and the question, review and report boxes stay at 712px); with the side panel open the column fits the sheet that is left. Memory, Settings and the inspector keep their own widths. Decided 2026-11-21 (decisions.md, "Chat width").

**Left and right (Classic Split + Right Rail, 2026-12-03).** Your messages sit on the right in the `ink` bubble (`--motto-on-ink` / `Theme.mottoOnInk` for `@mentions`, consecutive bubbles tighten their inner-right corner to 6px, no Captain face or name). Crew replies sit on the left in `raised` bubbles (radius 18, 4px apart, inner-left corners 6px), split into a few short bubbles (`replyBubbles`), with a Copy button bar on code blocks. In 1-on-1 chats and single-crew task threads, repeated faces and names are omitted because the centred header pill names the crew; in multi-crew group threads, each bot's burst shows its 28px cat face in the left gutter plus name, model mark and time once, and consecutive messages from the same bot group underneath cleanly. In main chats and group feeds, thread status, count pills and the replies line dock right-aligned directly under your bubble with a quiet 2px right rail (turning `work` blue when the thread is open on Mac); quiet lead turns (`Message.quiet`) stay hidden.

- Each message the agent sends is its own group of bubbles. Inside one, a heading starts a new bubble and becomes its small label; a table, or code over 12 lines or 60 characters wide, gets its own full-width bubble; a warning box gets its own `del`-tinted bubble; a horizontal rule ends a bubble. A bubble with 3+ blocks and about 700 characters ends before the next paragraph. Nothing is cut inside a paragraph, list, table or code block, and a short reply stays one bubble.
- Next-step buttons and choice cards sit under the last bubble. Work steps ("Worked for…") stay plain text outside bubbles. While the agent thinks, three dots in a small bubble with what it is doing beside them.
- Progress notes (what an agent writes between its steps) are never bubbles. While it works, the newest is the line beside the dots (14px `ink2`, one line ending in …, fading in when it changes). After the turn they fold into "Worked for 27m · 9 updates" (the count in `ink3`); open, each note shows with its time (12px `ink3`) between the phases, on a 2px left rule in the bubble colour. So every bubble is worth reading.
- Hover Copy copies the whole reply. Right-click a bubble for Copy this part, Copy whole reply, Quote in reply. On iPhone, long-press a bubble for the same.
- A time line ("Today 2:41 PM") sits above the first message and above any message an hour or more after the one before.

1. **Line length**: running text stops at 820px on a wide window (640px, about 80 characters, until the column passes its old 760px), even in the wide task view. Tables and code may use the column up to the message buttons' room (92px, 36px in a narrow chat); job cards use the whole column.
2. **Answer line**: an all-bold first paragraph is shown at 19px semibold.
3. **Headings** are quiet section labels: 14px semibold `ink2`, a hairline above. Sentence case, never all caps.
4. **List labels**: a short line ending in ":" right before a list becomes a 14px semibold label.
5. **Warning box**: `> [!WARNING] Title` is a box tinted with `del`. Never yellow, which means needs you. NOTE and TIP stay plain quotes.
6. **Not checked**: `:unchecked[claim]` gets a dotted underline and a dashed "Not checked" tag.
7. **Next steps**: under the latest reply only, and only while the task isn't working. At most two: the step the pull request really needs (worked out by the app) and one idea of the agent's. None is fine. A tap sends the step as your message and the buttons go.
8. **Choices**: `> [!CHOOSE] Question` with 2 to 5 lines `- key · name: one line` (key and line optional, `(recommended)` on one) become a card under the reply's bubbles: `raised`, radius 16, the question in 600 with the yellow half ring while it is the unanswered latest reply, one full-width button per option (key and name in 600, the line in `ink2`, a quiet Recommended tag on `hover`), then a quiet "Something else…" that focuses the message box. A tap sends "key · name" as your message. After you send anything, the option you sent keeps a check and a 1px `ink` border and the rest dim. Older cards never take taps. Use it when the agent waits on a pick; Next steps stay for optional follow-ups.

## What was tried and dropped

| Attempt | Why it was dropped |
|---|---|
| Soft beige, small type, orange accent | Flat, no hierarchy, the stock AI look |
| Three directions: Daylight (light, roomy), Console (dark, dense), Lines (tasks drawn as branches) | Daylight was picked as "ok" but still felt lame once every screen was built |
| Daylight on every screen | An average of the references with nothing specific. Too many regions, rows and chips |

What changed the outcome: picking one reference and naming the one thing that mattered about it, which was that nothing needs decoding.
