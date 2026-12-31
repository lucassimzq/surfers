# Design

The look is called **Clean**. It was picked on 10 Nov 2026 after three rejected attempts. The brief in the owner's words: "super clean, no clutter. idiot proof, no guessing needed".

## Rules

1. **Who, talk, work.** Three columns (owner's pick, 2026-12-28, “B”): who you talk to on the left, the talk in the middle, a project's tasks on the right. Each thing shows in one place: tasks listed only in the Work column (a reply that started one links to it, see Tasks in the chat), a pull request only on its task, a merge button once per screen. An open task takes the talk's place and the list stays beside it. See Layout.
2. **Rows, not cards.** A task is a row on the ground: its mark, its name, one plain line. Boxes are for what you must answer or what an agent made (a choice, a form, an artifact). A button appears only when you have to act.
3. **Words over icons.** Navigation is words (Work, Details, Files, Checks). Icons are only for universal actions: search, add, send, close, attach, and they have no ground until you point at them.
4. **Plain language first.** Chats and tasks say "Editing the route planner", not a file path. Branch names live in the task's pull request list.
5. **One loud color.** Yellow means "needs you" and nothing else. Saturated yellow only as a small dot or a thin line (the Needs you mark). Larger areas use the soft pair.
6. **Projects have a face.** Each project and bot gets one of the 12 floating Surfers cat breed avatars (British Shorthair, Calico, Maine Coon, Orange Tabby, Siamese, Tuxedo, Bombay, Ragdoll, Silver Tabby, Bengal, Abyssinian, Turkish Angora) with vertical pill eyes, tiny nose, and organic blinking, drawn as a clean flat SVG with no background, border, or accessories. The app's own face is the logo: the same cat head in solid ink with the eyes cut out, no hat and no colour (black in light mode, white in dark).
7. **Two grounds, one divider.** The sidebar has its own ground; the chat and the column on its right share the other. What sits on either is one step up. Regions meet at a single 1px `--divider` line down the left edge of each; no line under the header, no rounded or inset sheet. Other lines stay inside content (tables, the diff, the memory tree). Only floating things cast a shadow.
8. **Dark and light are equal.** Every color has both values. The app follows macOS.
9. **Never scroll sideways.** Long words, links, paths and answer choices wrap onto more lines. Code blocks and tables that can't fit may scroll sideways inside their own box, nothing else. One-line list rows (sidebar, headers) may end in … instead.

## Color

Values live in [`design/tokens.json`](design/tokens.json).

| Token | Dark | Light | Use |
|---|---|---|---|
| `bg` | `#0E0E0E` | `#FFFFFF` | Dark: the window and the sidebar. Light: the chat and the column beside it. Floating lists |
| `raised` | `#1E1E1E` | `#F1F1EE` | One step up: crew bubbles, the message box, fields, a row under the pointer. Light: the sidebar's ground |
| `hover` | `#282828` | `#E4E4DF` | Two steps up: hover on something raised, quiet buttons; the open row in the sidebar in dark |
| `line` | `#222222` | `#E7E7E3` | The divider between regions and hairlines inside content (tables, the memory tree) |
| `edge` | `#2E2E2E` | `#D8D8D3` | A 1px outline: the message box while you type, floating lists in dark |
| `ink` | `#EDEDED` | `#1A1B1E` | Text. Also the fill of primary buttons and your own chat bubble |
| `ink2` | `#A6A6A6` | `#565960` | Secondary text, names at rest |
| `ink3` | `#8A8A8A` | `#6B6E76` | Headings of lists, times and counts. At least 4.5:1 on every ground |
| `ink4` | `#6A6A6A` | `#82858C` | The quietest marks (idle, resolved). About 3.4:1, so never for words you need |
| `onInk` | `#121212` | `#FFFFFF` | Text on an `ink` fill |
| `work` | `#8FA8FF` | `#2F5BFF` | The Working ring and the keyboard focus ring |
| `signal` | `#FFD60A` | `#FFD60A` | The yellow dot on a card that needs you. 8px or smaller only |
| `need` | `#FFD60A` | `#C29700` | The "needs you" mark's thin line; a darker gold on light, where yellow fades away |
| `sigsoft` | `#3A3211` | `#FFF4C2` | Ground of the Needs you pill |
| `sigink` | `#FFE27A` | `#5C4600` | Text on `sigsoft` |
| `add` | `#5FD38D` | `#17753A` | Added lines, always with a plus. Also a ready to merge pull request's dot and words, and Signed in |
| `del` | `#FF8B82` | `#B42318` | Removed lines, always with a minus. Also a pull request that needs a fix or has conflicts |
| `wait` | `#F5A623` | `#E8930C` | Amber: a pull request waiting on checks or review. Its own colour, never `signal`, so yellow still only means needs you |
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

The window's frame (decisions.md, “Who, talk, work”, 2026-12-28). Sizes are CSS variables at the top of `app/src/ui/styles.css` (`--side-w` 272, `--panel-w` 352, `--top-h` 52, `--divider`, `--ground`); the header and the column are `Head` and `SidePanel` in `app/src/ui/frame.tsx`, the list of tasks is `work.tsx`.

**One set of sizes.** Six text sizes, three weights, seven gaps, two button heights, one family of greys, in `design/tokens.json`. Nothing else is used anywhere; `make style-check` fails on any other. New UI picks from the set, it never adds to it.

**Two grounds:**

| Region | Dark | Light | What sits on it |
|---|---|---|---|
| Sidebar, window | `bg` | `raised` | The open row two steps up, one under the pointer one |
| Chat, the column beside it | `#121212` (`sheet`) | `bg` | Bubbles, the message box, rows under the pointer: `raised`; what sits on those: `hover` |

This is done by shifting the surface tokens inside a region (`.side`, `.main`, `.panel`), so components keep writing `bg`, `raised` and `hover` and land one step above whatever ground they are on.

**Sheet.** The chat (or a task, Memory, the large sandbox) sits on a flat sheet flush to the window's top and bottom, with one 1px `--divider` (a `border-left`, so nothing inside paints over it) against the sidebar, and another against whatever stands on its right. The `.split-gutter` / `.aw-gutter` drag zone sits over that line (8px wide, no room of its own) and shows its grip only on hover. Messages fade out under the header as they do above the message box.

**Top band (one line, 2026-12-22; one button since 2026-12-28).** Everything in the window's top row centres on one line, 26px down in a 52px band (`--top-h`): the traffic lights, the sidebar's button, the chat's name pill, and every header to its right (side panel, task, thread, artifact, pull request). Over the sidebar there is only its button, 8px after the lights; the rest of the row drags the window. macOS draws the lights in two sizes, by its own version and by the SDK the app was built with (14px, or 12px and 4px lower for the same setting), so the app never assumes one: `src-tauri/src/lights.rs` asks macOS where it puts them, before the window opens, and centres that on the line, starting 20px in. Never put a fixed height back in `traffic_light_position`. There is no second band: two lines 6px apart was what made the buttons look crooked.

**Corners (2026-12-22).** A button in a corner sits as far from the side as from the top. In the top band that is 8px and 8px (a 36px button in 52px): New, Back, More, Close, Dock to right, in every pane. Dialogs keep one number of their own on both sides (Settings 14, New 22), the message box 7. Buttons beside each other are 8px apart. `make corners-e2e` measures every corner on every screen, and fails when anything you can press has a square ground.

**Header.** In the middle, the `.head-pill`: the avatar at 24px and the name in 15px 500, with no ground until you point at it (height 36, radius 999). In a task it reads the task's name and status icon. A click (or ⌘I) opens Details in the column; right-click gives the context menu. On the right only what belongs there: **Work** (14px 500 `ink3`, with the yellow mark or a count) while the column is put away, a live Computer chip, and in a task ⋯. The two sides of the header always have the same width, so the name is in the exact middle. In a crew or group chat the messages scroll up under the header and fade out at the very top of the sheet.

**The message box moves as one (2026-12-25).** When it grows or shrinks, its height, text, files and buttons run on one spring (`box-motion.ts`): about 260ms, whole pixels, keeping its speed when it turns around, at once with Reduce motion and when you change chats. Its corners are 22px at every height and never animate; one line caps them at its exact oval. Never give a box that changes height a 999px radius: animated to a smaller one it stays a balloon, then snaps. `make box-grow-e2e` checks every frame.

**The text in the message box comes first (2026-12-27).** It always has a comfortable width. When the buttons leave less than 160px beside it, or less than the words need, the text takes the whole box and +, the model, Stop, After this and Send go in one row under it, as on iPhone. That goes by the room really left, and holds for the draft: the box doesn't flip as you type, nor move your words because the agent finished. In a tight row only the model's name is cut short; the other buttons stay whole. `measureComposerExpand` in `ui.tsx`; `make box-room-e2e` checks it after every letter.

**The sidebar's foot is you, Search and New (2026-12-28).** Your face and “Captain” on the sidebar's own lines (face centred at x 28, name at 52), a click from Settings; then Search and New, 36px, 8px apart and 8px from the side and the bottom. With a second account (`AccountSwitcher` in `remote-accounts.tsx`) the row is the account you are in: its letter tile (`ink` for this computer, `work` for a remote one, `ink4` offline), its name, and one line with the computer and its state, or the yellow half ring and “Personal needs you” when another account waits on you. A click opens the accounts above it, with Settings under them. No plan usage here: every crew member and job can run on another AI. Usage is the small ring by the model name in each message box, and Settings, Usage. When a plan runs out there is one notification per AI (“Claude ran out”, with how many jobs wait and until when), a strip over the message box only in chats on that AI, and a pause mark on each job that waits. “Connect an AI” takes your place when none is ready.

**Update card (2026-12-24).** One card above your name, for the AI tools (Claude Code, Grok Build, the app's own copies) and Surfers itself: whose update and version in 600, what is new in a line, then Later (quiet) and Update. On `raised`, never yellow: yellow shows only when the installed version can't run any more and chats wait on it, and then a strip over those chats' message boxes has Update too. Several updates are one card with a row each and Update all. While it runs the card says so with a bar, a failure says why with Try again, and done goes away by itself. **Restart now (2026-12-31):** once Surfers itself is downloaded, the card and Settings, General both say “Installs when you quit.” with Restart now beside it, whichever way updates are set (Automatically shows the card only when you checked yourself). A press says Restarting… at once and counts once. On a Mac the server and its agents live through it, so it just restarts. Where they don't (Windows), the same card asks, never in yellow: how much is working, Restart anyway (quiet) or When done. With the sidebar closed it is a small button beside the sidebar's own; one click updates, the arrow opens the card. AI tools update by themselves when nothing runs on them (Settings, General, on by default), and the card then says in one line what changed. On iPhone the same card is above the sidebar's foot, with “on your Mac” in the title. The server writes the words (`app/src/shared/updates.ts`); `UpdateCard` (Mac) and `UpdateCardView` (iPhone) only draw them.

**One list (2026-12-28).** The sidebar is one 272px column (272 to 404 by dragging) and one list, like the iPhone's: Pinned, Crews (groups too), Projects, Apps (`shared/side.ts`, `side-list.tsx`). It lists who you talk to and nothing else: a project's tasks are in the Work column. All but Pinned fold, and what you folded is kept; Apps starts folded. A folded section keeps the chat you are in and carries the yellow mark, or a count, for what waits inside. A row is one line and says only what waits: it ends in the yellow mark or a count, never both, and in nothing when nothing waits. On a project the mark is a button of its own: it opens the task that waits, and the row opens the project. Pointing at a row shows the rest: when it last said something and its pin at its end, its last words in a tip beside it. A heading (12px `ink3`) shows + while the pointer is on it, for that section only. What needs you below the fold is named by a small pill under the list that goes there; it never covers a row. Lines: faces and your own face centre at x 28; names start at 52, headings at 16; marks, counts, pins, folds and New centre 26px from the right edge. Rows run from 8px to 8px before the edges. `make side-e2e` measures all of it.

**Closing the sidebar (2026-12-22).** The button beside the traffic lights (`panel-left`, 36px, x 88), ⌘\, or dragging the edge under 190px closes the sidebar completely: no rail, the chat takes the whole width, and only that button stays, in the same place. Whatever header is leftmost then starts 8px after it (`html.side-closed` and `--side-clear` in styles.css). A mark on the button's corner, clear of its icon, says what the sidebar would: the yellow half ring when something needs you anywhere or in another account, a count when something is only new; its tip says how many. It stays on top of a full screen artifact or pull request.

**The sidebar on iPhone (2026-12-27).** There is no Home: the app opens in the chat you were in last, with the sidebar behind it. A swipe right anywhere on a chat, or two lines at the top left, slides the chat off it; the chat stays in view beside the list, dimmed, and a tap on it or a swipe back closes it. Something that scrolls sideways (a table, code) keeps the finger, unless the swipe starts at the screen's edge. In a task or thread the same swipe goes back: one swipe, one step. Hold the two lines, or Back, for the last five chats. One list on `side` (one tone from the chat in light): Pinned, Crews (groups too), Projects, Apps; all but Pinned fold, and a folded one carries the yellow mark. A row is one line of 48pt: a 32pt face 20pt from the edge, 12pt, the name; it ends in the yellow mark or a count, never both, and in nothing when nothing waits. The open chat sits on `sideOn`, a highlight that slides to the chat you pick. A project shows its tasks that need you; the one you are in shows Ready and Working too, then All N tasks (its board). At the foot, within reach: you (computers, Settings), Search, +, their middles under the faces' middles. A chat that needs you below the fold is named by a small pill that scrolls there. Holding a row has Pin, Mark as read, Board and Mute.
What waits elsewhere is beside the two lines, inside the same glass, as Back has it in a task: the yellow mark, else a count. When something starts to need you, the name at the top says so for 3 seconds (a tap goes there), and the mark stays beside the lines; what waited before the app opened is only there. While the computer is asleep one line over the message box says so. Rules in `Sources/Model/Side.swift`; `SideDeck` slides, `SideView` lists, `SideButton` is the two lines.

**Active Chats sidebar (Model 1).** Crew members are reusable independent teammates, while the sidebar shows only active conversations: all groups plus direct DMs with messages/tasks or standalone crew (never 0-message group-only crew). Hidden crew remain reachable in Group Details, `+` menu (`Message crew`), and `⌘K`. Group rows display live working dots, active crew preview, and a parallel count badge when multiple threads run at once.

**Settings (nine pages, 2026-12-26).** Named after what's in them, in three quiet groups: General, Account; AI, Usage, Git, Apps, Computers, Routines; Storage (and Developer in dev builds). No intro lines and no search: ⌘K finds a single setting. Every setting is one row (`set-row.tsx`): 48px, a short label 14px in, its control ending 12px from the card's edge. A line of help under the label only where the choice has a consequence (in `waitink` when it's a risk); anything longer goes behind the small i (`Info`). A new setting is a new row on the page a person would guess. `make settings-e2e` measures every row. The iPhone's Settings uses the same names.

**An AI's version.** On its own row in Settings, AI: the installed version, then one of Up to date, Checking…, 2.1.354 available, Updating…, Couldn't check, and one button that keeps its place (`toolLine` in `shared/updates.ts` writes the words). When you can't get the maker's newest version, the i says why.

**The Work column (`work.tsx`, owner's pick 2026-12-28).** A project's tasks beside its chat, 352px, on the chat's own ground with the 1px divider down its left. On top two words, **Work** and **Details** (14px 500, the open one `ink`, the other `ink3`), and an × only under the pointer. Under them the tasks: **Needs you** with its answers right there, **Ready**, with Merge and Changes when its pull request can go in, **Working** with the one line of what it does now, then one quiet line, “2 resolved ›”, which opens Idle and Resolved. Headings are 12px `ink3`. A row is the mark, the name in 14px 500 (up to two lines) and one 13px `ink2` line; no box, `raised` under the pointer and while its task is open. The time is in the mark's tip. While the pointer is on the list no row changes place. One black button at most, on the first pull request that can go in; the others are quiet. A crew member with no repo has no Work column; its Details open there when you ask.

- **Opening a task** puts its talk in the chat's place and leaves the list beside it with the task marked, so the next one is one press away. Back is the arrow top left, Esc, or the project's name.
- **One thing on the right.** The changes of a pull request, or an artifact, stand where the column was, and it is back by itself when they close. Never four columns.
- **Small windows.** With no room for the talk and the list side by side the column folds; **Work**, top right, slides it in over the chat, and a press outside or Esc puts it away.
- **Opening** takes its room at once and slides in with a transform over `--d3` (see Motion, “Nothing animates a width”); closing over `--d2`. Out or put away and the last word are kept for the window, not per chat. ⌥⌘1 is Work, ⌥⌘2 Details, ⌘I Details; ⌘1 to ⌘9 belong to pinned chats.
- `make work-e2e` measures it.


- **Details.** Plain rows on the ground, 44px, with no boxes (`app/src/ui/details.tsx`): the setting in 14px `ink`, its value in `ink2`, › where there is a page behind it. First what you look at often (what it does, its AI, folders, pull requests, memory, routines, computer, usage), then **More settings** for the name and face, commands, skills, apps, where tasks work, who commits, and Delete, a quiet `del` link that asks first. Stop all work is in the project's right-click menu.
- **Computer.** A page of Details: the sandbox's live screen at the column's width with its routines under it. It only watches until Take control, which lets your clicks through (outlined in `work`) until Hand back. Open large shows it in the chat's place.

App Settings opens from your own row at the bottom of the sidebar (⌘, still opens it); with several accounts it is in that row's menu. Updates show as the card above it (Update card, above), never as a yellow dot. Yellow stays "needs you".

## Type

One family: **the computer's own** (owner's pick, 2026-12-29). San Francisco on a Mac, Segoe UI on Windows, the same as on the iPhone. The app asks the system for it and ships no text font: San Francisco may not be bundled, and there is nothing to load. It brings its own spacing for each size, so there is no `letter-spacing` on text. System mono only for code, branch names and paths; Pacifico only for the word Surfers in the motto.

| Use | Size | Weight |
|---|---|---|
| Document title, settings page title, the welcome motto | 24px | 600 |
| Dialog title, answer line, document section | 18px | 600 |
| Messages, the message box, the header's name | 15px | 400 / 500 |
| Rows, buttons, names in lists | 14px | 400 / 500 |
| The second line of a row, code, help | 13px | 400 |
| Times, counts, headings of lists | 12px | 400 |

`styles.css` uses only these six sizes, and three weights: 400 for text, 500 for names and buttons, 600 for titles. `make style-check` fails the build on any other. Bold marks what is new or a title, never decoration.

Line height 1.45; messages stand on 24px lines. Numbers under each other are `tabular-nums`. Sentence case everywhere. No all caps.

## Shape

| Radius | Used on |
|---|---|
| 10px | List rows inside a floating list |
| 12px | Fields, rows in the sidebar and the Work column |
| 14px | Small cards |
| 16px | Choice cards, artifacts, notes, floating lists |
| 18px | Trays over the message box |
| 20px | Chat bubbles, dialogs |
| 22px | Message box |
| 999px | Pills, round buttons |

`styles.css` uses only these radii (plus 0 and 50% for a square and a circle). `make style-check` fails the build on any other.

Gaps: 2, 4, 8, 12, 16, 20 between things, 28 between one message and the next, and 24 at the edge of a page or column. `make style-check` fails on any other `gap`.

**Room (2026-12-29).** What belongs together sits close, what doesn't stands clearly apart. In a chat that is three distances and one edge, as variables at the top of `styles.css`:

| Variable | Size | Between |
|---|---|---|
| `--near` | 8px | Messages in a row from the same side, quiet lines in a row, items of a list |
| `--apart` | 12px | Paragraphs, a message and the buttons or card that end it |
| `--new` | 28px | One thing and the next: an answer, the next turn, a line about something else (36px over your own message) |
| `--in` | 16px | From the edge of a bubble, a card, a table or code to its words. Quiet lines start there too, so all words share one left edge |

The parts of one reply stay 4px apart. The time and “Worked for…” show in the 28px under a message, 6px clear of both, on the left edge of whatever ends the message: its words, or Merge and Changes. In a row of messages only the last one says when. A name and the line under it are 2px apart everywhere (Work, Settings). Never set a one-off gap: pick one of these. `make spacing-e2e` measures them.

Shadow, floating things only: a 1px ring in `hover` plus `0 16px 40px rgba(0,0,0,0.35)`.

## Components

**Crew row.** 36px, one line, the same for a crew member, a group, a project and an App: a 24px face, 12px, the name in 14px 400 `ink2` (500 `ink` when something in it is new or needs you, and for the open one), then the yellow mark or a plain count. A group's face is two cats set apart. Selected: `raised` ground, 12px corners. Under the pointer the time (12px `ink3`) and a 28px pin button (`RowPin` in `ui.tsx`) show at its end, before the mark, which never moves: one click pins the chat or lets it go, without opening it. A muted crew member keeps its small bell mark; a pinned one carries no mark, the Pinned heading says it. Nothing says it is working: the Work column does. The iPhone's rows are the same with a finger's sizes.

**Pinned.** With anything pinned, the list starts with a "Pinned" heading and the pinned chats, whatever they are, in the order they were pinned. It scrolls with the rest, so many pins never push everything else out of reach, and it doesn't fold. ⌘1 to ⌘9 open the pins in order; the heading shows "⌘1 – ⌘3" on the right while the pointer is on the section. Pins come first in ⌘K before you type (group "Pinned"). The list always reserves the scroll bar's width (`--sbw`), so rows keep their edges whether or not it scrolls.

**Order of tasks.** What needs you, then Ready, then Working, the latest reply on top (`shared/task-sections.ts`); the Work column and the iPhone's lists use the same order and the same marks.

**Idle.** Merged and closed work, and anything that isn't working and hasn't replied for 14 days. Nothing closes by itself because of it: a task that waits for you keeps waiting, with its mark in grey, and stops counting in the yellow marks and the Dock. "Resolve 3 finished…" under Idle asks first and never includes one that waits for you or has unmerged work.

**Unread badge.** What you haven't looked at yet, as a number: each finished reply of a lead or crew member, and in a job each finished reply, open form and question (`taskNew` in `shared/unread.ts`, `Unread.new` on iPhone). Progress notes never count, and a question or a Ready mark that a reply already told counts once. A number on a soft circle (`Badge` in `ui.tsx`, `UnreadBadge` on iPhone; owner's pick, 2026-12-30): 12px 600 in `ink` on `count`, ink at 11% in light and 17% in dark, so it stays one step above whatever row it is on. 18px, as big as a status mark, growing to a capsule from two digits; 99+ is the most it says. Its digits are never fixed-width (a 1 stands loose), and what is drawn is centred, not its box. It sits at the end of a sidebar row, where the yellow half ring takes its place when something needs you, and at the end of a task's name in the Work column. Never yellow: yellow stays "needs you". The open project's row counts only lead replies, because its tasks carry their own number. Opening a chat clears its replies and shows an "N new" line above them; opening a task clears that task. The Dock does not count these: it shows how many things need you (see Notification). The mock is [Unread badges](https://claude.ai/artifact/S9x4iFpnQ4KA57gKXzi2jF).

**Avatar.** One of 12 floating Surfers cat breeds drawn as clean flat SVGs (`app/src/shared/avatars.ts` lists the 12 breeds; `app/src/ui/cat-svg.tsx` renders them on Mac and `Sources/UI/CatAvatar.swift` on iPhone). Every cat shares the same fixed 3/4-right round mochi silhouette, vertical pill eyes with organic staggered blinking (paused under reduced motion), tiny button nose, and clean flat edges with no background, border, or accessories. Needs you is the yellow half ring at the row's end. Widths: 24 in the sidebar, the header and group threads, 40 at the top of a page about someone. Picked in the New dialog (guessed from the name until you pick) or under Details, More settings (6×2 cat breed grid); a pick replays a small wobble. Projects made before the cat set get the least used breed when the Mac starts, so a dozen never repeat.

**Tasks in the chat (owner's pick, 2026-12-29).** The list of tasks is the Work column. What a message started also hangs under the crew's reply to it (`TaskBranch` in `crew-chat.tsx`), so you can open it where you read about it: a 1.5px `ink4` line comes out of the bubble where its words start, turns, and ends in the task's 12px mark, then its name in 13px `ink2`. Several tasks share the line. Each is one 20px row, 4px apart, whatever the task does, so nothing moves. Only a task that waits for you says so in words (`sigink`); one that is merged or resolved goes `ink3`. With no reply it stands under your message, with no line. A press opens the task; Esc or Back returns to the same place. A task's whole name in a reply opens it too, never a shortened one. The chat ends with one quiet line (13px `ink3`) for what else waits in the Work column, without the tasks the last reply already shows. “Worked for 2m” sits under a reply and shows with the pointer on it. The brief on a task's page is folded to “Brief from Surfers”.

**Start screen (Blink, 2026-12-22).** The 64px logo blinks every 3.6s over a 96x2px line with a 32px piece running along it. No words, unless it takes over 4 seconds, then “Starting…”. Drawn twice, in `src-tauri/loading/index.html` and `PaddleOut` in `surf.tsx`. Still with reduced motion.

**Status marks (owner's pick, 2026-12-24).** One set, `StatusIcon` in `ui.tsx` and `TaskMarks.swift`, wherever a task's status shows (the Work column, the task's name in the header, the palette). All are one 18px circle, told apart by how its line is drawn, not only by colour. Needs you: half a line, half dots, in `need`. Stopped with an error: a red ring with "!" in `del`. Ready: eight dots in `ink`. Working: a turning ring in `work`, still while it is paused. Idle: Ready's dots, or Needs you's half and half, in `ink4`. Resolved: an `ink4` disc with a check. Where something inside needs you (a project's row, the word Work, the sidebar's button) it is the same Needs you mark (`NeedMark`). Unread is always a number, never a dot, so the two can't be mixed up. Each has its word as its label and hover tip. On the Mac, a mark that changes in front of you turns into the next one (`mark-motion.ts`): the turning line slows into Needs you's half, or closes into a ring that breaks into Ready's dots, and Resolved's disc grows from the middle before its check is drawn. It is over in 480ms, follows a row that moves to another section, and at rest it is the plain drawing again. With reduced motion the ring is still and a new mark fades in over 100ms.

**Resolved.** The app sets it itself (merged, nothing to merge, or closed); there is no Mark done button, only Mark as resolved in the task's ⋯ menu at the top right of its chat. The stored status id stays `done`, so the phone and old data keep working.

**Message box outline.** Light: one 1px line in `line`, `edge` while you type. Dark: none, the box is a step up from the chat; `edge` while you type. No ring: the text cursor shows the focus. Every other control keeps the `--focus` ring. Dragging files over it keeps its 1.5px `ink3` outline.

**Artifacts pill.** The one pill over the message box, in any chat with an artifact: a 14px icon, the newest artifact's title (cut with …) and “+N” in `ink3`. Its list, “Artifacts in this chat”, is oldest at the top and latest at the bottom (scrolled to the bottom on open, right next to the pill) with a compact 72×46 preview thumbnail on each row, and a row opens the artifact window. Tasks and pull requests have no pill: they are in the Work column.

**Message box.** `raised`, 44px on one line, radius 22: attach, a 15px field, the model's name, a round send button in `ink`. Clicking anywhere on it (padding, empty toolbar gap, around the field) focuses the editor; buttons and popups stay interactive. A Resolved task keeps it, reading "Add to this task. It picks up where it left off".

**Talking (2026-12-31).** The microphone is a 28px icon button beside Send. While the box listens it has two rows, however few the words: × in the +'s place, 24 bars of 2px for the last two seconds of sound, “Listening” in 500 with the time in `ink2`, then Pause, Done and Send, all on the row's middle line, with Send where it always is. The model steps aside. Words that can still change are `ink3` and settle to `ink`; a corrected word fades out and in where it stands (`said-out`, `said-in`), and no other word moves. No colour says “recording”: yellow is Needs you, red is a failure. What stands in the way (no permission, no microphone, a language on its way) is one 44px strip over the box, in `raised`, radius 22, with its one button. The iPhone has the same row without the word “Listening”, which the empty box says.

**Plan usage.** Nothing by the message box while a plan is fine. When it runs close, a small ring joins the model's name (amber, red once out), and a strip over the box says when it is back. Settings, Usage has the rest. Never yellow.

**Buttons.** Two heights: S 28px inside a row, a card or the message box, M 36px in headers and for the one main action; all round, 8px apart. Primary: `ink` fill, `onInk` text. Quiet: `hover` fill, `ink` text. Icon buttons have no ground until you point at them. One primary per group, one Merge per screen. Labels say what happens.

**A task's one line.** Never a raw command. Working: what it is doing, from the live `set_plan` phase or a cleaned-up step ("Running tests", "Editing styles.css"). Needs you: the question. Ready: what it made, or what its pull request waits for ("Checks running", "1 failing" in `del`), and Merged once it is in. Resolved: how it ended. Rules in `lineOf` (`work.tsx`) and `app/src/shared/task-meta.ts`.

**Note.** `raised`, radius 16, text plus a source line, a New tag while unseen, and the replaced words struck through for a day.

**Memory library.** Opens in the chat's place from the Memory row in Details. Two columns under the header: a 260px tree on `bg` with a `line` hairline on its right, and the open file. Tree: group labels in 13px `ink3` (This project with "+ New", Shared by all projects with "+ New", Not sorted yet), folders in `ink2` 500 with a chevron that turns to fold, files as 14px rows (radius 10) with the `note` icon in `ink3`; the open one on `raised` in 600. A file an agent saved into shows "New" in 11.5px 600 `work` until opened (the approved mock's choice, not yellow). File: library · path in 13px `ink3`, title 18px 600, summary in `ink2` (both change in place on click), a quiet `ink3` line saying sessions open the file when its summary bears on their work, then Note cards; the message box at the bottom reads "Add to <path>". No setting for when a file loads (removed 2026-11-21: agents decide). Sort into files shows the agent's files as `raised` cards with fields on `bg`. Recent changes is the first row, with the `clock` icon: note cards with a line under the words (what happened, the file, who, when) and small quiet Edit and Undo at the right; removed and undone ones in `ink2`. Nothing in a chat, on a pill or in Details marks what memory did. Mock: "Memory library mock" (2026-11-21), without its Pinned group and Loads chip.

**Pull requests.** A pull request belongs to its task: Merge and Changes are on the task's row in the Work column and under its last reply, one Merge per screen. Status, first match wins (`prStage` in `app/src/shared/pr-status.ts`), with its tone from `prTone`: **Merged** (`merge` purple); Closed, Not opened yet or Draft (`ink3`, grey); Needs a fix, a check failed (`del`); Has conflicts (`del`); Checks running (`wait`, amber); Waiting for review, GitHub says it's blocked (`wait`); else **Ready to merge** (`add`): open, checks pass or none, and GitHub says clean or doesn't know yet (always on Bitbucket). The dot is the tone's colour and the words are too, in 600 (amber words in `waitink`); grey words stay `ink`, 500. The " · repo #12" after them stays `ink3`, 400. Green, amber and purple are only ever dots, icons and words, never a filled ground. **PR links in messages** (`pr-link.tsx`; iPhone `PrLinkViews.swift`): a 14px icon in front, `add` open (also before it is known), `merge` merged and final, `ink3` draft or closed; the other theme's green and purple in your own bubble (`--add-on-ink`, `--merge-on-ink`). Pointing at one for 250ms opens a 340px card (radius 16): title, repo and number, author, age, lines, files, state; `hover` bars while it loads, one line of why when it can't. iPhone: touch and hold. A bare PR or issue link shows as "repo #12"; issues have no icon. A click on any web link opens the browser; right-click has the rest. There is no Review page (removed 2026-11-20) and no Ready box of fixed buttons (removed 2026-11-21): the agent's Next card under its final reply holds what to do next, and a task whose work is merged stays Ready (settled) and resolves itself after a quiet while. Mock: [Task PRs and links](https://claude.ai/artifact/LVpBytzfSG2A5vxQk7LSfn).

**The changes view (2026-12-28).** Stands where the Work column was, about 600px, or full screen (`pr-workspace.tsx`). **Top row** (the 52px band): “‹ Work” on the left, ⋯ and one black S button on the right for what the pull request needs next (Merge; Fix checks, Fix conflicts, Open PR). ⋯ holds Wrap long lines, Full screen and Open another pull request. **One row of words:** Files, Checks, Reviews, About, the open one in `ink`; Checks says ✓, a spinner, or "1 failed" in `del`. With more than one pull request open there are tabs over it (`pr-tabs.tsx`), one per pull request with a dot for its state; ⌃Tab goes to the next. **The page:** up to six files are a row of names over the code; more get a 212px list beside it, with a field to find a file from 12 on. The list shows + and − only on the row you point at or have open, comments always, long names cut in the middle. ↑ ↓ and ← → go from file to file, Space scrolls the file. Code has one number column (the new number, the old one on a removed line), 20px rows, "33 lines unchanged · where" in place of git's `@@`, and comments as `raised` cards under their line. A file that is new or gone is plain code with a 3px edge in `add` or `del`, not a wall of one colour. Checks that need a look come first, open, and the ones that passed fold into one line. What isn't here yet says so only after a quarter of a second, so a quick answer never flashes a word. A diff that may be old steps back to 45% with "Updating…" until the new one is here. The iPhone's page follows the same rules, with ⌃ and ⌄ at the top for the file before and after.

**Fixed and left.** One card in the task's chat, under the brief, that the agent keeps with `update_checklist` and that changes in place. `raised`, radius 16, pad 14 by 18. "Fixed and left" in 600, the count ("3 of 4") right in `ink3` 13px. One row per item, 14.5px ink: ✓ in `add` for done, ○ in `ink3` for open. No buttons.

**Next.** The agent's suggested steps (up to three) under its final reply: one row of M buttons with their icon, the recommended one first and filled `ink`, the rest on `raised`; what a step does is its tooltip. A click waits two seconds, then sends the label as your message (Tapping an offer). Once you write anything they go quiet (disabled, 45%), and the one you picked keeps a check. `NextCard` in `task-cards.tsx`; group threads use it too.

**Talking while something runs.** Work that goes on beside the talk shows in one place: the strip over the message box (`RunningStrip` in `app-sent.tsx`, `AppSentViews.swift`), with the working dots, its name, how long and Stop, and its output one click away. It is grey, never `signal`. Send always sends now with an AI that reads while it works (`shared/live.ts`, `MidTurn.swift`), and **After this**, a small capsule by Send that is there only while something runs, waits until all of it is done. A message that isn't read within 3 seconds says why in one grey line under it. With an AI that can't read while it works, the tray's title says that. A pass on code that changed since shows a clock and "on older code", never the tick.

**An emoji instead of a reply.** An agent whose whole reply is one emoji puts it on your message: a 22px badge with a 13px emoji and a 2px ring in the chat's own colour, over the bubble's top left corner (9px out, 13px up), clear of the words and of the buttons beside the bubble. It takes no room, so nothing moves. Your own emoji sits the same way on the top right corner of an agent's reply. When a reply is still to come, a small line with a clock under your message says what it waits for ("Replies when CI on #178 finishes"); once it came further down, the line says "Replied below", and "No reply came" when it never did. A badge pops in once (0.35s, a short fade with Reduce Motion). `reaction.tsx` on the Mac, `ReactionViews.swift` on the iPhone.

**Tapping an offer.** Every button that sends something for you in one tap (a suggestion, a choice card's option, Continue, a pull request's Merge, Fix checks, Fix conflicts and Open PR) works the same on the Mac (`tap.tsx`) and the iPhone (`TapButton.swift`). It goes grey (`--tap-wait`) at once and fills back up from the left over two seconds, its words readable throughout, with Undo right beside it at the same height. Pressing it again does nothing; pressing another offer of the same chat switches to that one. Then the button slides into the chat as your message, with Sending under it if it takes longer than 0.4s and Sent for a moment after. A busy crew member's goes to the queue above the box, and the offer comes back if you take it out. Not sent stays on the message with Try again and Cancel on the Mac; the iPhone keeps it until the computer wakes. With reduced motion nothing fills or slides and Undo counts the seconds. Send in the message box, a button that sends several picks at once, and items in a menu don't wait: those were already a second step.

**Artifact card.** What an agent showed with `show_artifact`, as a preview card: up to 420px (never wider than the card width), radius 16, `raised` like the bubbles. On top a 170px thumbnail of the artifact's top that fades into the card; below it one row: the kind icon in a 30px rounded square on `bg`, the title in 600 with "Page · v2 · just now" in `ink3` under it, and "Open ↗" in `ink2` on the right. The whole card opens the artifact window (no Open button) and lifts 2px on hover. Pages run scaled down in the viewer's locked-down frame, a few at a time and only near the screen; pictures cover the box; documents show their first lines; PDFs and anything that fails show the kind icon on a calm ground. It sits at the end of the turn that made it, after the last reply; the steps keep "Made “title”". An older version updated in a later turn becomes one `ink3` line, "<title> · v1, updated below". Decided 2026-11-21 (decisions.md, "Artifact preview card").

**Made behind frost (2026-12-31).** The only glass in the app, and it has a reason: what your crew makes is behind it until it's ready. While an agent writes a page, its card already stands at the end of the chat ("Being made"), with the real page taking shape behind the frost as it is written (`page-writing.ts`, `making.ts`). The finished card takes its place in the same spot and the frost lifts once, over 0.7s. Pictures, documents and what other AIs make come in frosted and clear when they have loaded. The frost is a plain blur of the picture itself: no border, no rim of light, no shine (the owner found those "tryhard"), and nothing else in the app is glass. It never comes back once lifted, never shows on something you didn't see arrive, and with reduced motion it only fades. The phone clears a new card the same way (`Frost` in ArtifactViews.swift) but doesn't draw the page while it is written; with Reduce Transparency it has none. `make frost-e2e` checks every frame.

**Their coat (owner's pick, 2026-12-31).** Beside the words of what an agent is doing stands one small flat shape, 20px, in its own cat's fur: the cat's head while it thinks, a magnifier when it looks something up, a book when it reads, a page while it writes, a terminal while it runs something, a speech bubble while it waits for your answer, and the cat asleep when nothing has come for a while. A shape flows into the next one over about half a second and can turn round on the way; it stays at least 0.9s, so quick steps don't flicker. The agent's last real step picks the shape, whatever it writes meanwhile. Flat fur colours and one ink, no shading, no shadow, no outline (shaded frosted pieces "didn't gel" with the app). While it works the eyes look about or the lines are written, in CSS on the Mac, so it stops when the window is away; with reduced motion the shape only changes. Status marks elsewhere keep Working's ring. `job-look.ts` and `WorkMark` in `work-mark.tsx` on the Mac, `JobLook.swift` and `WorkMark.swift` on the iPhone, held in step by `test/job-look.test.ts`; `make work-mark-e2e` checks every frame.

**Artifact viewer.** A press opens an artifact full screen over the chat area (`artifact-window.tsx`); **Dock to right** (`dock` icon, spelled out) moves it into a resizable **split panel** on the right of the chat, on the same flat surface, split by a 1px divider that doubles as the drag handle (double-click resets to 50/50, width kept on this Mac). A new artifact never opens by itself. **Closing really closes (2026-12-29):** Close and Esc do the same thing in full screen and in the panel, and never move an artifact to the panel. What was docked before is still there, as you left it, and so is the Work column. Docking keeps the page running, with its scroll place and what you typed in it. Header: the kind icon, the title in 600 with "Page · v2" in `ink3`, then Comment, ⋯ (Open in another app, Show in Finder, Copy source or text), Picture in picture (pops out into a floating, draggable, 8-edge-resizable window over the full-width chat, with Dock to right), then Dock to right in full screen or its pair Full screen (`expand`) in the panel, and Close (Esc; in the panel only while it has focus). In split mode the artifact's reply bar stays hidden until Comment is on or pins are waiting (since the chat composer is right beside it); PiP and full screen keep the reply bar with the agent's latest reply line. **Comment** (filled `ink` while on) turns the cursor into a crosshair: a click drops a numbered `ink` pin and a small note box, which names what is there ("Note on the "Save" button"). Notes gather as chips over the reply box and go out with it as one message (`artifact-notes.ts`). Pins never use yellow. The split panel stands where the Work column was; the column is back when it closes. There is no Source switch for artifacts; the open artifact's card gets a 2px `ink3` outline, and a new version of the same title swaps into the open viewer.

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
4. **Only new things animate.** Messages already in a chat when it opens stay still. The arrow and Stop take each other's place with a small pop. A number rolls when it changes (`Num` in `num.tsx`: counts, percentages, 3/5): only the digits that differ move, up when it grew and down when it fell, over `--d4`. The badge or line around it never moves, a change you couldn't see isn't played back, and at rest it is plain text.
5. **Reduced motion keeps fades only.** No slides, scaling, springs or loops; fades of 100ms stay so changes are still noticed.
6. **Working ripples.** Working's three dots (`WorkDots` in `ui.tsx`, `.wdots`) rise 3px and go from .45 to full opacity and back, 1.2s ease-in-out, each .15s after the one before. Transform and opacity only, in a fixed 18 by 7px box, so the word, rows and cards never move. Needs you, Ready and Done stay still. With reduced motion the dots sit still at full opacity. They are hidden from screen readers; the label stays Working.
7. **Nothing animates a width.** A width that changes every frame rewraps the whole chat every frame. The column on the right takes its room at once (the chat lays out once and keeps your place), then slides in with a transform two frames later, once that layout is on screen; a strip in the sheet's colour slides with it so the sheet's edge still glides. Closing mirrors it: the column and the sheet's edge slide away, and the chat takes the room back once they are done. A sandbox's screen starts loading after the slide. Opening it doesn't render the chat again. `make panel-perf-e2e` checks it.
8. **Latest on top.** The sidebar lists bots and groups by when they last worked, newest first; there is no drag. When the order changes, rows slide from their old place to the new one (transforms only, `--d3` `--e-io`); with reduced motion the moved rows fade in over 100ms. `LatestList` in `latest-list.tsx`, order from `latestFirst` in `shared/order.ts`.

9. **One thing becomes the next (owner's pick 2026-12-30, "Flow").** In a chat nothing that is still about the same thing goes away for another to come. The message box becomes your bubble (`lift.ts`): it takes the bubble's colour, narrows from the left and lands on it. The working line is a bubble too (`WorkPill` in `working.tsx`): as tall as a one-line reply, in the reply's own place, with a small shape of what is being done in the cat's own fur ("Their coat", below); its words change inside it. The reply grows out of it, right and down, and its lines come up one after another (`useGrow`). The chat above makes room on the same spring.
   - **One spring**, `MOVE` in `motion.tsx`: 0.35s, fast first, soft at the end, never past its place. `left()` is the same curve for what is worked out frame by frame (the lift, the chat's glide).
   - **Everything has its place from the first frame.** Only what is drawn is on its way (a clip, a ground, a picture over the chat), so a long chat is laid out once and nothing waits: you can type and send again meanwhile.
   - **Pleasing, never annoying.** Moving between places (a task and back) swaps the words where they are with a short fade: nothing flies across and no pane slides. The only loop in a chat is the small shape of something that works.
   - **Where you go.** In the sidebar and the Work column the open row's ground goes from the row you were on to the one you picked (`travel.ts`), its front edge a little quicker than its back edge. Another crew member's chat comes 18px from the side its row is on, and the name at the top with it. Opening a task and Back only fade the words in where they are; the message box stays, and what you had read doesn't come in again (`playedAll`).
   - **A task that changes its state travels** to its new section and the others make room (`useRowsTravel`). A new one comes in from just above; one that is over fades where it was.
   - **What you press becomes what opens** (`grow.ts`). An artifact's card grows into its page over `OPEN` (0.45s) and the page goes back into the card over `MOVE`; closed on its way, it turns round where it is. The page is laid out once, at its full size, and what is under it takes presses the moment it starts to close. A menu grows out of the button you pressed, its rows a moment after each other. Work and Details come 24px from the side you went to. Something with no card in sight only fades.
   - **Nothing before the first picture.** A long chat needs about 10ms to get ready to move. That starts after the first frame is on the screen (`afterPicture`), so a press is answered as fast as with no motion at all.
   - With reduced motion all of it is simply there. `make places-e2e` checks where you go, `make grow-e2e` what opens, `make chat-send-e2e` checks the lift, `make chat-pin-e2e` the glide.

10. **iPhone speeds.** `Motion.swift` has the phone's own: `tap` 0.14s for what answers a finger, `move` a 0.36s spring for what finds a new place, `open` 0.44s for the sidebar, `flow` for one thing becoming the next in a chat (the Mac's 0.35s spring; `WorkPill.swift` has your bubble leaving the box and the reply growing out of the working line), `card` 0.45s for an artifact's card growing into its page (`CardGrow.swift`; the card's picture stands in until the page has drawn), and `pop`, the only one that bounces, for cats and status marks. A number that changes rolls (`RollingText`: counts, percentages, 3/5), and its bar or ring goes with it. A status mark turns into the next one with the Mac's own parts at the same moments (`MarkTurn` and `MarkArt`, in step with `mark-motion.ts`), in one Canvas. A tap acts at once and the picture follows, a finger can catch the sidebar halfway, and what changed while you were away is simply there, never played back.

The interactive reference is the [motion board](https://claude.ai/artifact/WEuWrHqvdniYCj3iwmeDBE) mock.

## Native feel

Surfers is a page in a window, and it should never show (owner, 2026-12-29: "which is something that a website does, not an app"). The rules below are each in one place, so a new screen has them without doing anything. `test/native-feel.test.ts` and `make native-feel-e2e` keep it so.

1. **The window never moves.** The app is pinned to the window. Only real scroll areas scroll, each with a small bounce at its own ends (the sidebar and other lists too), and they don't pass a swipe on to the window when they hit their end.
2. **Only content is selectable.** Messages, code, task notes, the diff, memory notes and text fields. Everything else can't be selected. The pointer is a Mac's (owner's pick, 2026-12-29, replacing a hand over everything you can click): the I-beam over text you can select, the hand only over a link in a message, the arrow over everything else, buttons and rows too. Boxes that only scroll sideways (code, tables, tab strips) contain overscroll on x only, so the up/down wheel always reaches the page.
3. **No browser menu.** Right-click on chrome or empty space does nothing. Text fields keep the Mac's own text menu.
4. **Right-click menus are the app's own** (`menu.tsx`): `onContextMenu={onMenu(() => items)}`. Destructive items are red, sit last, and ask first with `confirmFirst`. Selected text in a message gets Copy, Quote in reply and Search the web.
5. **Every bubble has its own buttons beside it** (`MessageActions`): Copy, Quote and …, right of a reply's bubble and left of yours, 8px off that bubble's own edge and level with its last line (in view beside a long one). A reply cut into several bubbles has a set on each, choice cards too, and Copy and Quote take that bubble alone. In …, over the line is the bubble (Copy, Quote) and under it the whole message (Copy whole reply when it was cut up, the thread action, Inspect); right-click has the same menu. Only the bubble under the pointer or with keyboard focus shows them. Their room (`--lane`: 92px, or 36px with … alone where the chat has less than 620px for messages) is always kept, so nothing moves. Shift+Tab in the message box goes to the newest bubble's buttons, arrows move, Escape goes back (`message-keys.ts`).
6. **Thin overlay scroll bars**, everywhere: an 8px hit area, a 4px round thumb, no track, quiet: `ink3` at 22% in dark and 28% in light (`--sb-thumb`), 40% with the pointer on the thumb. The thumb shows only while the area scrolls (or with the pointer on the thumb itself, never just because the pointer is over the list) and goes about 1s after scrolling stops. One passive listener (`app/src/ui/scrollbars.ts`) gives whatever scrolls the `scrolling` class; the rules are `::-webkit-scrollbar` at the top of `styles.css`. The 8px never change, so nothing moves when the thumb shows. Don't set `scrollbar-width` or `scrollbar-color`: Chrome then ignores the WebKit rules.

7. **A press** (`hands.ts`). What opens something acts as you press: rows in a list (`data-press`) and every button that says it has a menu or popover (`aria-haspopup`). What does something (Send, Merge, Delete) waits until you let go, and sliding off it takes the press back, so pressed looks are always `:active:hover`. A press on a button leaves the keyboard where it was, so Return still sends after a click. Pressing the title or the empty space of a pane Esc closes (`data-pane`: an artifact, a thread's or task's top row) does take it, so Esc is for that one. A field that saves when you leave it says `data-ends-on-press`; a button inside a row that does its own thing is a real button, or says `data-own-press`.
8. **Menus and popovers** (`pops.ts`) are anything with `role="menu"` or `data-pop`, their rows `role="menuitem"`, `role="option"` or `data-pop-row`. While one is open it has the keyboard: a letter goes to the row that starts with it, the arrows, Home and End move, Return picks, Esc closes. One filled row (`--hover`) shows where you are, whether the pointer or the keys brought you there. Press, slide to a row and let go picks it. Closing gives the keyboard back to where it was. Picking a model closes its menu; picking an effort doesn't. `useOutside` does all this for a new popover.
9. **The keyboard.** Tab follows the Mac's own Keyboard navigation setting: off, it goes from field to field and stays in the message box; on (or with ⌥Tab), it reaches every control, each with a clear ring (`--focus`). A list (`data-list`, its rows `data-list-item`, `lists.ts`) is one stop: ↑ ↓ Home End and letters move in it, ← → fold a heading, Return opens. Page Up, Page Down, Home and End read the chat, also from the message box (`page-keys.ts`). The text cursor is only drawn where the keyboard is.
10. **A row in the sidebar keeps its width.** Pointing at one shows when it last said something and the pin, but only on a row with no mark or count. Those keep just that, and their right-click menu starts with the time and has Pin.
11. **Tips** take a second for the first one, and none for the next while you move along (`tooltip.ts`).
12. **The window** (`src-tauri/src/feel.rs`, `menu_bar.rs`). Closing it hides it and the Dock icon brings it back; ⌘Q quits; ⌘W closes Settings or a dialog first. The menu bar has what the app can do, under the shortcuts it already has: an item presses the keys (`menu-bar.ts`), so the two can't drift apart. A new shortcut gets an item there, in Title Case. The first press on a window that is behind only brings it forward, and moves it when it is in the top row. While another app is in front the sidebar steps back a little (`html.in-back`).
13. **What you chose for your Mac** (`mac.ts`): your accent colour on the keyboard's ring (on Multicolour it stays ours), scroll bars that always show, and what a double-click on the top row does.
14. **Pictures and files drag out** of a chat as the real file (`dragsOut` in `drag-out.ts`).

Windows has the same rules where Windows apps do too (2, 7, 8, 9 without the setting, 10, 11); 12 to 14 are the Mac's.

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
5. **The app's own grey lines are news you can use, once.** One line per thing, changed in place as it goes (`#42 Opened` becomes `#42 Merged`), never a second line for the same thing. What the app does to itself, or what the screen shows already, isn't said. A problem goes to the end of the chat in one sentence; the rest opens under it.
6. **A message never leaves without a file you attached.** If a file failed, Send asks first, and the chip says why it failed.
6. **Stop stays in reach.** While the crew works and you type, a quiet Stop sits beside Send.
7. **Every copy says so** with `copyToast`.
8. **Draft text survives a restart** (`draft-keep.ts`); files don't.
9. **A card you can no longer answer says why** ("You replied instead"), and a task waiting on you says "Waiting for your answer", not what it was doing before.

## Agent replies

Long replies are laid out for skimming (`reply-format.ts`, `REPLY_LAYOUT` in `prompts.ts`). The mock is [Readable agent replies](https://claude.ai/artifact/WHTjtUDfiUU2jKp5E3jLmD).

**Chat width (2026-12-28).** One calm column: messages up to 720px, the message box 752px, so what you type starts on the bubbles' edge, both centred on the pane with 24px at its sides (the scrollbar's 8px comes out of the column's right padding). In it: running text up to 600px, about 75 characters; choice cards, forms and blocks 600px; artifact cards 420px; your bubble up to 560px. Tables and code may use the column up to the message buttons' room. Tasks, threads and crew chats use the same widths. Memory and Settings keep their own.

**Left and right (Classic Split + Right Rail, 2026-12-03).** Your messages sit on the right in the `ink` bubble (`--motto-on-ink` / `Theme.mottoOnInk` for `@mentions`, consecutive bubbles tighten their inner-right corner to 10px, no Captain face or name). Crew replies sit on the left in `raised` bubbles (15px on 24px lines, 8px over and under and 16px at the sides, so one line is a 40px pill; radius 20, 4px apart, inner-left corners 10px), split into a few short bubbles (`replyBubbles`), with a Copy button bar on code blocks. In 1-on-1 chats and single-crew task threads, repeated faces and names are left out because the header names the crew; in multi-crew group threads, each bot's burst shows its 28px cat face in the left gutter plus name, model mark and time once, and consecutive messages from the same bot group underneath cleanly. In main chats and group feeds, thread status, count pills and the replies line dock right-aligned directly under your bubble with a quiet 2px right rail (turning `work` blue when the thread is open on Mac); quiet lead turns (`Message.quiet`) stay hidden.

- Each message the agent sends is its own group of bubbles. Inside one, a heading starts a new bubble and becomes its small label; a table, or code over 12 lines or 60 characters wide, gets its own full-width bubble; a warning box gets its own `del`-tinted bubble; a horizontal rule ends a bubble. A bubble with 3+ blocks and about 700 characters ends before the next paragraph. Nothing is cut inside a paragraph, list, table or code block, and a short reply stays one bubble.
- Next-step buttons and choice cards sit under the last bubble. Work steps ("Worked for…") stay plain text outside bubbles. While the agent thinks, a small bubble stands where its reply will be, with a small shape in the cat's fur and what it is doing, and the reply grows out of it.
- What an agent says before long work, and when its plan moves on, is a normal bubble and stays (`Message.told`, `server/telling.ts`): one or two plain sentences, no badge, no mark of its own. The working line under it says what it does now in plain words (`shared/plain-step.ts`; the step as the agent named it is there when you open the line), and from a minute on for how long ("Reading files · 3m").
- Other progress notes (what an agent writes between its steps) are never bubbles. While it works, the newest is the line in that bubble (one line ending in …, fading in when it changes). After the turn they fold into "Worked for 27m · 9 updates" (the count in `ink3`); open, each note shows with its time (12px `ink3`) between the phases, on a 2px left rule in the bubble colour. So every bubble is worth reading.
- Hover Copy copies the whole reply. Right-click a bubble for Copy this part, Copy whole reply, Quote in reply. On iPhone, long-press a bubble for the same.
- A time line ("Today 2:41 PM") sits above the first message and above any message an hour or more after the one before.

1. **Line length**: running text stops at 600px, about 75 characters. Tables and code may use the column up to the message buttons' room (92px, 36px in a narrow chat).
2. **Answer line**: an all-bold first paragraph is shown at 18px semibold.
3. **Headings** are quiet section labels: 14px semibold `ink2`, a hairline above. Sentence case, never all caps.
4. **List labels**: a short line ending in ":" right before a list becomes a 14px semibold label.
5. **Warning box**: `> [!WARNING] Title` is a box tinted with `del`. Never yellow, which means needs you. NOTE and TIP stay plain quotes.
6. **Not checked**: `:unchecked[claim]` gets a dotted underline and a dashed "Not checked" tag.
7. **Next steps**: under the latest reply only, and only while the task isn't working. The step the pull request really needs (worked out by the app; one each when two pull requests need different fixes) and one idea of the agent's, never the same one twice. None is fine. A tap sends the step as your message and the buttons go.
8. **Choices**: `> [!CHOOSE] Question` with 2 to 5 lines `- key · name: one line` (key and line optional, `(recommended)` on one) become a card under the reply's bubbles: `raised`, radius 16, the question in 600 with the yellow half ring while it is the unanswered latest reply, one full-width button per option (key and name in 600, the line in `ink2`, a quiet Recommended tag on `hover`), then a quiet "Something else…" that focuses the message box. A tap sends "key · name" as your message. After you send anything, the option you sent keeps a check and a 1px `ink` border and the rest dim. Older cards never take taps. Use it when the agent waits on a pick; Next steps stay for optional follow-ups.

## What was tried and dropped

| Attempt | Why it was dropped |
|---|---|
| Soft beige, small type, orange accent | Flat, no hierarchy, the stock AI look |
| Three directions: Daylight (light, roomy), Console (dark, dense), Lines (tasks drawn as branches) | Daylight was picked as "ok" but still felt lame once every screen was built |
| Daylight on every screen | An average of the references with nothing specific. Too many regions, rows and chips |

What changed the outcome: picking one reference and naming the one thing that mattered about it, which was that nothing needs decoding.
