# Phone access

What the iPhone app can ask the Mac app. Both sign in with the same Google account and meet at the relay; every call below travels sealed end to end inside a room message (see `docs/relay-api.md`, "What the apps put inside data"). The Mac side is `app/src/server/relay-link.ts`; the tests are `app/test/relay-link.test.ts`.

Tailscale, the pairing code and the `x-ao-device` token are gone. A call's path, method, JSON body and answer are the same as before.

**Smaller answers (since 2026-11-22).** Send `accept-encoding: deflate` in a request's headers and big JSON answers, like `GET /api/state`, come deflated with `content-encoding: deflate` (docs/relay-api.md, "Deflated answers"). It's optional both ways: inflate only when the answer says so.

## What your phone can call

Most of what the Mac window does day to day, with the same paths and JSON. Types are in `app/src/shared/types.ts`. The list itself is `PHONE_ROUTES` in `relay-link.ts`; `app/test/phone-routes.test.ts` checks every call the iPhone app makes against it (and scans the iPhone sources when that repo sits next to this one). Macs before 2026-11-30 answer 404 to four of the calls below: `POST /api/messages/:id/thread`, `POST /api/threads/:id/resolve`, `GET`/`PUT /api/projects/:id/commit-as` and `POST /api/computers/docker/open`.

| Call | For |
|---|---|
| `GET /api/state` | Everything: projects, bots, tasks, messages, notes, MCP servers, and plan limits per AI (`usage`, only for AIs whose program reports them) (`Snapshot`). `updateCard` (since 2026-12-24, `UpdateCard` in `app/src/shared/updates.ts`) is what there is to update on the Mac, ready to draw; missing means nothing. `updates` is for the Mac's Settings only |
| `GET /api/state/delta?since=` | Incremental state sync (since 2026-11-27). Without `since` (or when the cursor is unknown or too old), answers `{ full: true, cursor, state }`. With a recent `since`, answers `{ full: false, cursor, unchanged?: true, collections?, settings?, usage?, sideOrder?, updateCard? }` (`updateCard: null` when the card went away) containing only changed/removed items. Older Macs answer 404; fall back to `GET /api/state`. Since 2026-11-30 a cursor outlives a Mac restart (quit normally, not a crash): the Mac keeps its epoch and last 60 steps, so a phone that reconnects gets a delta instead of everything. The cursor's shape (`epoch:seq`) is unchanged; treat it as opaque |
| `POST /api/live/watch` `{ key }` | The words being written in the chat you have open (since 2027-01-01). `key` is `lead:<project id>` or `task:<task id>`; `null` when no chat is open. Answers `{ now: [...] }`, what is being written there already, and from then on the Mac sends this phone sealed messages `{ t: "live", ev }`: `{ key, turn, at, add }` are words to put at `at` (UTF-16 units into that turn's text), `replacedBy` the message they were saved as, `clear` that they are gone (a step's note, or the turn ended), and `page: { title, id? }` a page being made (`null`: written). One chat at a time, for as long as the phone is connected: ask again after a reconnect. Older Macs answer 404 |
| `POST /api/live/work` `{ id, key, token, environment, since }` | The work this phone shows on its Lock Screen (below). `{}`: none any more. Answers how it stands, `{ state, step?, of? }`; `400` nothing to follow, `501` the relay can't do it. Older Macs answer 404 |
| `GET /api/pages/writing/:id` | The page named by `page.id` as far as it is written: `{ html, done }`. 404 once it is gone |
| Events | No stream: the Mac sends a sealed `{ t: "event", what: "changed" }` to each connected device. Fetch the state again on each. Ignore other words. When the Mac isn't in the room's `online` list, it is asleep or the app is closed |
| `POST /api/updates/install`, `/later`, `/undo-later`, `/close` | The update card's buttons: update what it offers (or try again), put it off, take that back, close or cancel. No body, except for a card with `alt` (`kind: "ask"`, since 2026-12-31: restarting would stop work on a Windows PC): its second button sends `install` with `{ anyway: true }`, and `install` without it waits for the work. The Mac does the updating and the card follows in the state. Macs before 2026-12-24 send no card |
| `GET /api/accounts` | `{ claude: { set }, github: { set, login }, bitbucket: { set, login } }`: whether a Claude key and Git sign-ins exist, and the Git login names. Never the values. The Mac's own, longer answer (how Claude is paid for, OpenAI, image makers, sign-ins in progress) is not sent to a phone |
| `POST /api/projects` `{ name, kind, job, avatar, avatarAccessory?, folders, agent, model, effort, mcp }` | Make a project or a bot (`kind: "bot"`). `agent` is one of `AGENT_IDS` (`claude`, `codex` = ChatGPT, `grok`, `gemini`, `antigravity`; Macs before 2026-11-23 have no `antigravity`); left out, the Mac's default agent. A model or effort that agent doesn't offer is swapped for its nearest one. `folders` are paths on the Mac. `avatar` is a cat breed id from `GET /api/avatars` (left out, the Mac guesses it from the name); optional `avatarAccessory` picks any surfer accessory or `"none"` (left out, uses the breed's default) |
| `PUT /api/projects/order` `{ ids: ["p_…", "g_…", …] }` | Your own order of the one list of bots and groups, mixed, the same as the Mac's sidebar. The listed ids go first, in that order; ids left out keep their order after them; unknown and repeated ids are ignored. Answers `{ ids }`, the whole new mixed order, also kept as `Snapshot.sideOrder`. Show the list as `sideIds(projects, groups, sideOrder)` (`app/src/shared/order.ts`): ids not in `sideOrder` yet (groups, then bots, each in snapshot order) go on top, then `sideOrder`. Don't sort it yourself. `projects` and `groups` also come in this order, for phones that only know one of them. A Mac from before 2026-11-21 answers 404: keep the order on the phone then, with ones it hasn't seen on top, and say nothing |
| `PATCH /api/projects/:id` | Rename, job, avatar (`avatar`, one of the cat breed ids; `avatarAccessory`, one of the accessory ids or `null` to reset to the breed default), folders, main agent (`agent`), model, effort, sandbox (`computer`), MCP servers (`mcp`), command setting (`commands`), always-allowed commands (`allowCommands`). Taking out `folders` that open tasks use answers 409 with `code: "folder_in_use"` and `tasks: [{ id, title, only }]` (`only`: the task has no other folder). Send the same change again with `removeAnyway: true` to go ahead: tasks with `only` close, the rest go on without those repos (a working one stops and carries on). Their copies' work is saved on their branches first, and each agent is told at the start of its next turn (`Task.notices`, cleared once told) |
| `DELETE /api/projects/:id`, `POST /api/projects/:id/stop` | Delete, or stop the lead and every running task of that crew member |
| `GET /api/folders?path=` | The folders inside one folder of your home, by name, for picking a project's folders. Nothing outside your home folder, and no hidden folders |
| `POST /api/folders/describe` `{ path }` | Whether a folder is a repo, and where its remote is |
| `POST /api/projects/:id/messages` `{ text, attachments }` | Message a lead or a bot. If the project's AI isn't connected, or hit its usage limit, the message is kept with `waiting: true`, and one `system` message carries `blocked: { agent, why: 'off' \| 'limit', resetAt? }`. Show it as a card: switch to a connected AI with `PATCH /api/projects/:id` `{ agent }` (that sends the waiting messages), or Try again. Waiting messages also go by themselves once that AI is ready or `resetAt` passes |
| `POST /api/projects/:id/retry` | Try the waiting messages again now |
| `POST /api/tips` `{ id }` | A one-time tip was seen (`first-task`, `first-ask`, `memory`, or a new id). `settings.tipsSeen` in the state lists them, shared with the Mac |
| `POST /api/projects/:id/uploads`, `GET /api/projects/:id/files/:fileId/:name` | Attach a file (the body is the file, its name in `x-surfers-name`), and read one back |
| `POST /api/workflows` `{ name, steps, copyOf? }`, `PATCH /api/workflows/:id` `{ name?, steps?, isDefault? }`, `DELETE /api/workflows/:id` | Workflows from Settings (`Snapshot.workflows`, `Workflow` in types.ts). `steps` is the whole ordered list of `{ id?, title, text?, proof?: { screenshots?, command?, link?, custom? } }`; empty titles are dropped. The first workflow made becomes the default (`settings.defaultWorkflow`); new projects and bots start on it. Pick one per project with `PATCH /api/projects/:id` `{ workflow: id \| null }` |
| Artifacts (messages with role `artifact`) | A page, document or picture an agent showed you with `show_artifact`. `text` is its title, `attachments[0]` the kept copy (read it with `GET /api/projects/:id/files/:fileId/:name`, always sent as `application/octet-stream`), `artifact.old` is true once a newer one with the same title came in that chat. Show it as a card; open a new one (not old, under 20 seconds old) by itself when its chat is on screen. Which viewer comes from the file name (`html`, `markdown`, `image`, `pdf`, see `file-kinds.ts`). Run HTML with JavaScript but with the policy and link script in `app/src/shared/page-frame.ts` before anything of its own (`framedPage`), in a web view with no cookies or storage shared with the app. A page that reads live data (`readsLiveData`) gets the tighter policy there, and gives nothing to other sites |
| Apps (artifacts with `artifact.app`) | An artifact you come back to: a page that keeps its own data in the bot's live store. It belongs to the bot, not one chat: `artifact.old` is set on every older version with the same title in any of the bot's chats (lead and tasks, never group messages), and `artifact.icon` is the emoji on its icon (empty: the title's first letter; an update without one keeps the last). List a bot's Apps with `botApps(messages, projectId)` in `app/src/shared/apps.ts` (newest version per title, newest first; icon colour from `appTint(title)`). Show them in an Apps pill next to Artifacts (Artifacts lists only non-App artifacts of the chat) and on the bot's page; opening one from either shows it over the chat you're in, so notes go to that chat |
| Group Apps (`artifact.groupId`) | An App made in a group thread belongs to the group, not its bot: `artifact.groupId` is set, and the message's `projectId` is the bot that made it (notes on it go to that bot in the thread). Its page reads the group's live store: use `appOwner(m)` (`artifact.groupId` or `projectId`) as the id in `GET /api/projects/:id/data` and `POST /api/projects/:id/data/mutate` (both take a group id too), and `Group.dataRev` for refreshes. Versions and `old` are counted per owner and title (`sameApp`), so any crew member updating it makes the next version. `botApps` leaves group Apps out; `groupAppList(messages, groupId, members)` gives a thread's Apps pill: `own` (the group's) and `crew` (each member's Apps, shared while in the group). A `data` line's `dataChange.store` names the store it changed when it isn't the message's bot; Undo uses it. Deleting a group drops its store and turns its Apps into plain artifacts |
| `POST /api/tasks/:id/messages` `{ text, idempotencyKey? }` | Message a task. Sent to a Done task, it reopens it, the same as on the Mac: see [Done, reopening, Fixed and left, Next](#done-reopening-fixed-and-left-next) |
| `POST /api/tasks/:id/answer` `{ questionId, answer }` | Answer a question or a permission card. `answer` is one of the question's `options`. A question with `step: true` is about a workflow step the task couldn't finish; its options include `Skip this step` |
| `POST /api/messages/:id/thread` | Reply in thread (your message) or Move to a thread (a bot reply: the message of yours it answered) in a bot's chat. Starts a task that hangs under that message, or returns the one already there. Returns the `Task` |
| `POST /api/forms/:messageId/draft` `{ draft, step }` | Save a half-filled form (a message with role `form`), so the Mac and the phone show the same draft and step. `draft` is `{ [questionId]: { value?, status?: 'skipped' \| 'prefer_not', detail?, guess? } }` |
| `POST /api/forms/:messageId/answer` `{ draft }` | Send a form. The agent's next turn starts with the answers. Sending a sent form again sends only what changed; 400 if nothing did |
| `PATCH /api/tasks/:id` `{ agent, model, effort }`, `POST /api/tasks/:id/stop`, `DELETE /api/tasks/:id` | Change a task's agent or model, stop it, delete it. A new agent picks up the conversation so far on its next turn |
| `GET /api/avatars` | The faces and accessories: `{ avatars: [{ id, name, about, defaultAccessory }], accessories: [{ id, name }], app: "british-shorthair" }`. Every project carries `avatar` (one of the 12 cat breed ids; older ones get the least used cat when the Mac starts) and optional `avatarAccessory` (missing uses the breed's default; `"none"` is bare). Rendered as standard vector cats in each app. An `avatarColor` from an older phone is ignored |
| `GET /api/agents` | Main agents: `AgentsView` (default agent, and per agent its state line, tone, and models). The SSE stream sends `agents` when it changes |
| `POST /api/agents/default` `{ agent }`, `POST /api/agents/:agent/models` | Pick the default agent for new projects; ask an agent for its newest models. Installing an agent, signing in and API keys stay on the Mac |
| `POST /api/agents/:agent/sign-in-again` | After an AI's sign-in expired: starts its own sign-in on the Mac (Claude Code's or Grok Build's in Terminal, ChatGPT's or Google's in the browser) and answers with the agents list. `AgentView.expired` (`plan` or `key`) says a sign-in stopped working; `AgentView.account` (`email`, `org`, `plan`, each optional) is who the plan is signed in with, when the AI's program says; signing out (`/sign-out`) stays on the Mac; a lead chat's waiting message gets `blocked: { agent, why: 'signin' }`, and a task's error question carries `signIn: agent`. Nothing is sent again by itself: the phone offers Try again (`POST /api/projects/:id/retry`) or Continue (the question's answer) once the agent is back. A key (and Gemini) is changed on the Mac |
| `GET /api/tasks/:id/review` | A task's changes, for the Ready rules (RepoPlan). Slow: it looks for pull requests and fetches first |
| `GET /api/tasks/:id/changes`, `GET /api/tasks/:id/changes/file?folder=&path=` | The PR workspace: a task's changes per repo straight from its copy, uncommitted and new files included (`TaskChanges`: `repos: [{ folderName, branch, baseBranch, files: [{ path, added, removed, status: A\|M\|D }], uncommitted, behind, merged, inPlace }]`; each file also has `v`, which changes when its diff may have, and `binary` or `big` when it is one), and one file's diff (`DiffText`: `{ diff, binary, truncated }`, unified). Local only, so quick: no fetch, no commit, no host call |
| `GET /api/tasks/:id/changes/diffs?folder=&max=`, `GET /api/prs/:id/diffs?max=` | Every file's diff in one go, so going from file to file never waits: `{ files: [{ path, diff, truncated }] }`. Binary and big ones are left out, and so is what's past `max` characters (8 million when left out); those come one at a time. A Mac from before 2026-12-28 answers 404: ask file by file |
| `GET /api/prs/:id/changes`, `GET /api/prs/:id/file?path=` | A pull request's files: from its task's copy (`source: "copy"`, then each file's diff from `/file`), or from the host with each file's `patch` when there is no copy (`source: "host"`, merged ones) |
| `GET /api/prs/:id/details` (`?fresh=1`) | What the host knows (`PrDetails`): `checks: [{ id, name, app, state: queued\|running\|pass\|fail\|skipped\|neutral, startedAt, finishedAt, url, summary, job }]` (newest run of each), `reviews: [{ user, state: approved\|changes\|commented\|dismissed, at, body }]`, `comments: [{ user, body, at, path, line, side: old\|new, outdated }]` (line comments and the conversation), `body`, `author`, `commits`, `additions`, `deletions`, `behindBy`, or `error` (no gh sign-in, rate limited). Kept 15 s on the Mac |
| `GET /api/pr-card?url=` | What a GitHub or Bitbucket pull request link shows when you hold it, tracked or not: `{ card: { title, state: open\|draft\|closed\|merged, author, avatar, createdAt, added, removed, files }, age }` (`age` in ms), or `{ error: signin\|access\|busy\|unreachable }`. The Mac keeps a card 5 minutes, a merged one for good, a failure not at all. Links found merged are in `settings.mergedPrs` (`github:owner/repo#12`, lower case), so they are purple before any hold |
| `GET /api/prs/:id/checks` | Lighter CI-only poll (`{ checks, summary, at }`): fetches only check runs and commit statuses (2 GitHub calls instead of 7) and updates `PullRequest.checks` |
| `POST /api/prs/:id/auto-merge` `{ method? }`, `DELETE /api/prs/:id/auto-merge` | Hybrid auto-merge (`method`: `squash` default, `merge`, or `rebase`). Tries GitHub native auto-merge first (`mode: "host"`), falling back to a Surfers watcher pinned to `headSha` (`mode: "app"`, works on Bitbucket and repos without branch rules). Stored on `PullRequest.autoMerge` (`{ mode, method, headSha?, armedAt, paused? }`) |
| `GET /api/prs/:id/checks/:job/log`, `POST /api/prs/:id/checks/:job/rerun` | A GitHub Actions job (a check with `job`): the end of its log around its first error (`{ text }`), or run it again |
| `POST /api/prs/:id/autofix` `{ off }`, `POST /api/prs/:id/fix` | Autofix (fix failing CI automatically, on unless `Settings.prAutofix` is `false`). `autofix` with `off: true` turns it off for one pull request (`PullRequest.autofixOff`), `off: false` back on; answers `{ note }`. `fix` is Fix checks: the task gets the failing checks and their logs now and autofix's count starts over; `{ started: false }` when no copy of its branch is left on the Mac, so ask the crew in words instead |
| `PATCH /api/settings/pr-autofix` `{ on }` | Settings, Pull requests: autofix on or off for every pull request (`Settings.prAutofix`; missing means on). Answers `{ prAutofix }`. The rest of `PATCH /api/settings` stays on the Mac |
| `POST /api/prs/:id/untrack` | Stop following a pull request: it leaves `Snapshot.prs`, stays on the host as it is, and isn't picked up again (`Snapshot.prIgnore`) until a task opens one from that branch again. Merge, close, update from main, fixing a check or answering a review go to the crew as a message in the task (or its thread), in the words of `PRView.Ask` / pr-workspace.tsx |
| `GET /api/tasks/:id/files/text?path=&colour=1` | A file the task wrote, as text for the viewer: `{ text, size, truncated, binary }` (first 2 MB). With `colour=1`, also `lines`: one HTML string per line using only `<span class="sx-kw|str|num|fn|type|com">` and the entities `&amp; &lt; &gt; &quot;`, or null when it stays plain. Which viewer to use comes from the name, see `app/src/shared/file-kinds.ts` |
| `GET /api/tasks/:id/files/raw?path=` | A task's file itself. Images (png, jpg, gif, webp, svg) and PDFs come inline with their type; anything else as `application/octet-stream`, for Quick Look or Share |
| `POST /api/tasks/:id/merge`, `/open-pr`, `/send-back` `{ note }`, `POST /api/prs/refresh` | Merge here (into the Mac's folder), open a pull request, send back with a note. `POST /api/prs/refresh` checks open pull requests on GitHub or Bitbucket now; call it when the app opens or comes back to the front |
| Pull requests (`Snapshot.prs`, `PullRequest` in types.ts) | `state` (`open`, `merged`, `closed`, `untracked`), `checks` (`pass`, `fail`, `pending`, `none`), `draft`, and `mergeable?: 'clean' \| 'conflicts' \| 'blocked' \| 'unknown'`: whether GitHub would merge it (behind or with optional checks failing counts as `clean`; `unknown` while GitHub works it out). Only on open GitHub pull requests; not set for Bitbucket. `taskId` is the task that opened it; `alsoTasks?: string[]` lists other tasks that pushed to its branch, and a task's list should include those too (one pull request, several tasks). `autofix?: { state: 'fixing' \| 'pushed' \| 'stopped', tries, sha?, failed?, why?, at }`: where autofix stands (up to 3 tries in a row, one per failing commit); the PRs pill counts a failing one with `state: 'fixing'` as fixing (amber) rather than failing |
| `POST /api/tasks/:id/merge-task` | Merge on a Ready notification: the same as the lead's `merge_task`. Pull requests are merged on GitHub or Bitbucket (opened first when missing, squash), repos without a remote are merged into the Mac's folder, and the task is Done. Nothing more is asked. Answers `{ said }`, one line on what happened |
| `POST /api/tasks/:id/update-base` | Update from main: bring the base branch's newer commits into the task's copy. Answers `{ updated, clashes }`; on clashes the task is asked to sort them out |
| `GET /api/projects/:id/copy-settings` | Project settings, "Set up each copy": `CopySettingsView`. Change it with `PATCH /api/projects/:id` `{ workIn: 'copy' \| 'folder', setup: { [folderPath]: command \| null }, copyFiles: string[] \| null, keepMergedBranches }` |
| `GET /api/projects/:id/commit-as` | Details, "Commits as": who the project's commits are by, `CommitAsView` (`setting`, `git`, `github?`, `current`, `warn?`, `hint?`). Change it with `PUT` `{ use: 'git' \| 'github' \| 'custom', name?, email? }`. `Project.commitAs` and `Project.commitRefused` are in the snapshot |
| `GET /api/copies?sizes=1`, `POST /api/copies/remove` `{ paths }` | Settings, Storage: every task copy (`CopyView[]`), and removing left-behind ones (branches stay) |
| `POST /api/tasks/:id/done` | Mark as resolved: the task turns `done` with the line "Marked resolved.", without merging and without an agent turn. A working task stops first (Macs before 2026-11-22 answer 409 "This task is still working. Stop it first." instead). Its branch stays, and a message reopens it. Show it as "Mark as resolved" in the task's ⋯ menu, not as a button; hide it on `done` tasks |
| `POST /api/projects/:id/seen`, `POST /api/tasks/:id/seen` | Clear unread |
| `POST /api/projects/:id/unread`, `POST /api/groups/:id/unread` | Mark as unread (since 2026-12-04): sets `unread: true` on the crew member or group, a dot on its row until `…/seen` is called for it again. Older Macs answer 404 |
| `PATCH /api/projects/:id` `{ pinned?, muted? }`, `PATCH /api/groups/:id` `{ pinned? }` | Pin to the top of the sidebar (`pinnedAt`, pinned rows sort first by that time) and mute a crew member's notifications (`muted`). `Snapshot.settings.notify` `{ needs?, ready?, done? }` says which kinds notify at all (a missing one is on); it is set on the Mac with `PATCH /api/settings` `{ notify }` |
| Memory | A library of files since 2026-11-21: see [Memory library](#memory-library) below. The older calls in the next rows still work for older phone builds |
| `POST /api/notes` `{ projectId, text, fileId? }`, `POST /api/notes/:id/keep`, `DELETE /api/notes/:id` | Memory: add (into a file with `fileId`; without it, among the older notes not in a file), keep (old state only), delete |
| `PATCH /api/notes/:id` `{ text?, fileId?, projectId? }` | Memory: change a note's words (409 if the same words are already there), or move it with `fileId` (another file's id, or `null` to take it out of files; `projectId` says which project a shared note lands in) |
| `POST /api/projects/:id/memory/seen` `{ unsorted? }` | Memory was opened. No body: clears New on every note and file of the project (what older builds send). `{ unsorted: true }`: only the older notes; files clear one by one with `POST /api/memory/files/:id/seen` |
| `POST /api/messages/:id/undo-memory` | The old address of Undo, for phones from before 2026-12-31 (they had it on a chat line). Now `POST /api/memory/changes/:id/undo` |
| `GET /api/computers`, `PATCH /api/computers/:id`, `POST /api/computers/:id/start`, `/stop` | Sandboxes that exist (with optional `sizeBytes`, `waking`, `active`, `shell`, `localhostBridge`, `viewport`, `attached`; `networkError` says why "Reach apps on this Mac" couldn't be turned off), configuring one (`{ name?, shell?, localhostBridge?, viewport? }`), and starting or stopping one |
| `POST /api/computers/docker/open` `{ start? }` | Docker (or OrbStack) is closed on the Mac: opens it there, and starts sandbox `start` once it is up. 400 when the Mac has no Docker app to open |
| `POST /api/computers/:id/screen` | `{ url, relay: true }`: the sandbox's live screen, a noVNC page whose files and websocket go through the relay (docs/relay-api.md, "Sandbox screens"). Macs from before 2026-11-27 answer 404 |
| `POST /api/projects/:id/computer/open` `{ url }` | Open a link in the project's sandbox |

Left on the Mac on purpose, and answered 404 from this side:

- Accounts: the Claude key, Git sign-ins and tokens.
- The MCP server library, its secrets and its browser sign-ins. (A phone can switch a project's servers on and off.)
- Installing and removing sandboxes.
- Developer mode and its recordings of raw requests to Claude.
- Image makers: OpenAI sign-in, image models on the Mac, your own image servers.
- Paying for Claude with a Claude Code sign-in.
- Your account and devices: signing in or out on the Mac, and the Mac's device list. (The phone has its own sign-in and can remove devices through the relay.)
- Things that only make sense at the Mac: the folder picker window, Show in Finder, opening a link in the Mac's browser.

Your phone can already ask an agent to run a command and then allow it, so this list is about keeping secrets on the Mac, not about making the phone harmless. Treat a signed-in phone like the Mac itself.

**Less history in the state (since 2026-11-30).** `Task.steps` keeps only the latest tool step while a task works (every step is in its runs, `run.phases[].steps`), and resolved tasks with runs have none. `Worktree.changed` lists at most 300 names. Older Macs send the full lists; read both shapes.

## Notifications

The Mac decides when (`app/src/server/notify.ts`), seals what to say for each phone and hands it to the relay, which sends it to Apple with the app's own APNs key (`docs/relay-api.md`, "Notifications"). Nobody sets up a key: the phone signs itself up with the relay (`PUT /v1/push`) once notifications are allowed on it, and Settings, Devices on the Mac shows "Notifications on" for it. The tests are `app/test/notify.test.ts`, `app/test/phone-push.test.ts`, `app/test/relay-link.test.ts` and `relay/test/push.test.ts`.

**When.** Fixed, no settings. Only while the owner is away from the Mac: no keyboard or mouse for 5 minutes, or the screen locked. A notification that came up while the owner was at the Mac is pushed once they've been away 5 minutes, if it's still open. Never for the chat open in the Mac's focused window.

- Needs you: a task asks to run a command or use a tool (permission prompt), asks a question (`ask_user`) or opens a form (`ask_form`), a lead or bot opens a form, or any of them ends a reply with a `> [!CHOOSE]` card.
- Needs you: a turn whose AI said nothing for 10 minutes with no command running ("no response for 10 minutes. Retry it or stop it."), and a background job still running past its limit ("Still running after 2h: <label>", until the task is opened).
- Ready: a task became Ready and hasn't been opened since.
- Ready: a task with nothing to merge that the Mac keeps Ready (files it made, or changes still coming) uses category `NEEDS` (Open only), not `READY`'s Review and Merge.
- Done: a task's work was merged, a routine run finished with a result, or a lead or bot finished a reply that hasn't been seen. Since 2026-12-30 a task that is closed or resolved sends nothing.
- A plain crew (no repo) has no tasks to its owner, so since 2026-12-30 it notifies like a person texting: `title` is the crew's name and `body` its own words, with no "Ready:". Its replies, what its work said in the chat, and what a routine run or group job found all come as `kind: "done"`, `category: "DONE"` (the Replies switch), each once. A job being closed or resolved sends nothing. Needs you is the same, under the crew's name. Several at once read "2 new messages" or "1 needs you, 1 new message".
- Several from one project within about 2.5 seconds come as one: "3 tasks are ready", "2 things need you", "2 need you, 1 is ready". A group has no `taskId` or `askId`, and its category is `NEEDS` when anything in it needs you, else `DONE` (no buttons).

**What the phone opens** (sealed inside the push, `t: "notify"`):

```json
{"t": "notify", "title": "Fix the login button", "body": "Needs you: npm publish", "category": "NEEDS_PERMISSION", "threadId": "p_…",
 "ao": {"kind": "needs", "projectId": "p_…", "taskId": "t_…", "askId": "q_…", "id": "needs:t_…:q_…"}}
```

- `title`: the task's title, or the project or bot name for a lead or bot (and for a group). At most 100 characters.
- `sender` (newer Macs): `{ "name", "avatar" }`, the bot it's from and its cat id (`avatarOf`). The phone shows the notification as a message from that bot (communication notification, `INSendMessageIntent`): its cat is the face on the left with the app icon as a small badge, its name is the title, and `title` moves to the subtitle when it differs. The conversation is `threadId`. Left out by older Macs; then the plain notification shows.
- `body`: "Needs you: " plus the command, question, form title or choice question; "Ready: " plus the task's one-line summary; for `done`, just the words: how the work was merged, the routine's result, or the reply's first line (before 2026-12-30 they started "Resolved: "). Several `done` at once read "2 updates". One line, at most 140 characters.
- `category`: set it as the notification's category. `NEEDS_PERMISSION` (buttons Allow, Deny, Open), `NEEDS` (Open), `READY` (Review, Merge), `DONE` (none; a tap opens it). `threadId`: set it as the thread, one per project.
- The push's own `badge` is how many things need the owner (the Mac's Dock shows the same number), not unread messages.
- `ao.kind`: `needs`, `ready` or `done`. `taskId` is there for tasks, left out for a lead or bot. `askId` is there for questions: the task's `question.id` for a task (permission prompt, question or form), the form message's id for a lead or bot form. Left out for choice cards.
- `ao.id`: the notification's id, stable for one thing. Keep it in the notification's `userInfo` so a clear can find it. Treat it as opaque. An update to the same thing replaces the old alert (the relay gets a hash of it as `apns-collapse-id`).

- `ao.answers` (Macs since 2027-01-01): what can be picked as the answer, at most five or so and 600 bytes together; left out for permission prompts, forms and sign-ins, for a reply with several choice cards, and when they are longer than that. With an `askId`, one of them answers the question; without, it is what a tap on the choice card in the chat says ("A · Drag only").
- `ao.reply`: whether words typed on the notification make sense. `false` for permission prompts, forms, sign-ins, a paused routine and several things at once. An older Mac sends neither; the phone then goes by `ao.id` (`Push.Payload.olderCanReply`).

**Taking one back.** Once it's answered or seen anywhere (the Mac window, a Mac notification, the phone), a background push carries `{"t": "clear", "ids": ["needs:t_…:q_…"]}` and the badge. Remove delivered notifications whose `ao.id` is in `ids`, and set the badge. iOS may hold back background pushes, so the next alert's badge and fetching `/api/state` on open put things right too.

**Buttons.** All through calls already listed above:

- Allow, Deny: `POST /api/tasks/:taskId/answer` `{ questionId: askId, answer: "Allow" | "Deny" }`. 409 means it was already answered.
- An answer: with `askId`, `POST /api/tasks/:taskId/answer` with that answer. Without, a message in its chat, like a typed reply.
- Type an answer, Reply: `POST /api/tasks/:taskId/messages`, or `/api/projects/:projectId/messages` without a `taskId`; for a crew member's part of a group thread, `/api/threads/:id/messages` with its @name in front; for a plain crew's work, its chat. The answers' buttons are a category of their own, made by the notification service extension as it opens the push (`ios/Sources/Model/NoteButtons.swift`), because iOS only shows buttons it knows beforehand.
- Merge: `POST /api/tasks/:taskId/merge-task`.
- Review: open the task (its Next card is under its final reply). Open, or a tap: open the task, or the project's chat when there is no `taskId`. Opening marks it seen as usual (`POST /api/tasks/:id/seen`, `POST /api/projects/:id/seen`).

### Work on the Lock Screen

Since 2027-01-01. When you leave the app while something is being worked on, the phone starts a Live Activity and the Mac moves it along, with the app closed.

- **Whether it can.** `POST /api/live/watch` answers `work: true` when this Mac and its relay can do it (`can: ["live"]` in the relay's `GET /v1/me`). Without it the phone starts nothing.
- **Starting.** The phone starts the activity itself, with the title, the crew member and the cat, which stay on the phone. Then it sends `POST /api/live/work`: `id` is the phone's own id for it, `key` the chat (`task:<id>`, `lead:<project id>` or `thread:<id>`), `token` the activity's push token in hex, `environment` `sandbox` or `production`, and `since` when the work started (ms). Sending the same `id` again renews the token. A phone shows one at a time: a new one replaces the last.
- **Moving along** (`app/src/server/live-work.ts`). `state` is `working`, `needs`, `ready`, `done` or `stopped`; `step` and `of` come from the crew member's plan for the turn (`set_plan`, or a group thread's plan) and are left out without one. A new step goes out at most every 10 seconds; a question, an answer and the end go at once; with nothing new, "still going" every 10 minutes, and after 25 minutes without a word the phone says so. `lead:` follows the crew member's own turn and then the tasks it started since.
- **The end.** Two and a half seconds after the work is over (a queued message may carry it on), with `took` in seconds. It leaves the Lock Screen after 30 minutes, or when you open the app. iOS ends one after 8 hours, and so does the Mac. Swiping it away stops the pushes (the relay answers `410`).
- **What the relay and Apple see**: `docs/relay-api.md`, "Work on the Lock Screen".

## Memory library

Memory is a library of short markdown files, so a session starts with a small index instead of every note (docs/spec.md, Memory). Types are in `app/src/shared/types.ts`: `MemoryFile`, `MemoryFileView`, `MemoryTree`, `MemorySort`, `SortedFile`, `Note`. The Mac's screen is `app/src/ui/memory.tsx`; the shared logic (what a project sees, which file wins) is `app/src/shared/memory.ts`, so the phone can copy it or just call the tree.

**The model.**

- Two libraries. Each project's own (a file's `projectId` is the project) and one shared by every project and bot (`projectId` is `"shared"`, `SHARED_MEMORY`).
- A file: `{ id, projectId, path, title, summary, unseen?, createdAt, updatedAt }`. `path` is lower case folders and a name ending in `.md`, like `design/rules.md`; folders exist only as path prefixes. Paths you send are cleaned the same way (`" Design/Rules "` becomes `design/rules.md`).
- A note sits in a file when it has `fileId`. A note without one is an older note from before the library: sessions still get those in full until the owner accepts Sort into files. Notes keep `source`, `unseen` (New), `was` and `changedAt` (the struck-through old words, for `WAS_FOR`).
- There is no setting for when a file loads: sessions see every file's path and summary and agents open what they need. So the summary is the one thing that decides whether a file gets read; show it under the title and let the owner change it.
- A project file wins over a shared file at the same path. The tree marks the shared one `replaced: true`; show "This project has its own <path>, so sessions here use that one instead."
- New: a file shows New while `unseen` is true or any of its notes is `unseen`. Opening the file clears both (`POST /api/memory/files/:id/seen`). No dot or count anywhere outside Memory.
- `Snapshot.memoryFiles` (in `GET /api/state`) holds every file of every project and the shared library, so the phone can build the tree itself; `GET /api/projects/:id/memory` builds it for you.

**Calls.** All JSON. Errors are `{ error }` with 400 (bad input), 404 (gone) or 409 (that path, or those words, are already there).

| Call | For |
|---|---|
| `GET /api/projects/:id/memory` | The tree, `MemoryTree`: `project`, `shared` (each a `MemoryFileView`: the file plus `shared`, `notes` (count) and `replaced?`), `unsorted` (older notes) and `sort` while a Sort into files is working, ready or failed. Show the groups as This project, Shared by all projects, and Not sorted yet ("Older notes") when `unsorted` isn't empty |
| `GET /api/memory/files/:id` | One file: `{ file, notes }` |
| `POST /api/projects/:id/memory/files` `{ path, shared?, title?, summary? }` | Make a file in this project's library (or the shared one with `shared: true`). Title defaults from the path (`git/rules.md` is "Git rules") |
| `PATCH /api/memory/files/:id` `{ path?, title?, summary?, shared?, projectId? }` | Rename (a new `path` may change its folder), retitle, change the summary, or move it to the other library (`shared: true`, or `shared: false` plus the `projectId` it moves into). Notes go with it |
| `DELETE /api/memory/files/:id` | Delete a file and its notes. Answers `{ file, notes }`: keep it for Undo. Ask first, like every delete |
| `POST /api/memory/restore` `{ files: [{ file, notes }] }` | Undo a delete: puts the files and notes back as they were (409 if the path was taken since) |
| `POST /api/memory/files/:id/notes` `{ text }` | Add a note from you to a file ("Add to <path>"). 400 when it looks like a password or key, as for every note |
| `GET /api/projects/:id/memory/changes` | Recent changes, `{ changes: MemoryChangeView[] }`, newest first: `kind` (`saved`, `updated`, `removed`), `text`, `was?`, `path?`, `shared?`, `from`, `at`, `undone?`, and whether Undo (`canUndo`) and Edit (`canEdit`) would work. Ask again when `notes` changes |
| `POST /api/memory/tidy` `{ on }` | The weekly clean-up, on or off (`settings.memoryTidy`, missing means on) |
| `POST /api/memory/changes/:id/undo` | Takes one back. 409 when the note changed again since. Undoing a save that made a new file removes the file too, if nothing else went in |
| `POST /api/memory/files/:id/seen` | The file was opened: clears its New and its notes' New |
| `POST /api/projects/:id/memory/folders/move` `{ shared, folder, to, toShared? }` | Rename a folder (`to` is the new folder path, `""` for the top) or move it to the other library (`toShared`). Every file under it moves |
| `POST /api/projects/:id/memory/folders/delete` `{ shared, folder }` | Delete a folder: answers `{ files: [{ file, notes }] }` for Undo with `/api/memory/restore` |
| `GET /api/projects/:id/memory/markdown` | The project's memory as Markdown, `{ name, text }`, for Share. (The Mac's Export button saves the same to Downloads.) |
| `POST /api/projects/:id/memory/sort` | Sort into files: an agent groups the older notes. `project.memorySort` (and the tree's `sort`) goes `working`, then `ready` with `files` (`SortedFile[]`: `{ shared, path, title, summary, noteIds }`) or `failed` with `error`. Nothing changes until accepted |
| `POST /api/projects/:id/memory/sort/accept` `{ files? }` | Use the grouping, as the owner edited it (same shape; leave out `files` to take it as it is). Files are made (or reused at the same path) and the notes move in. Notes in no file stay older notes |
| `DELETE /api/projects/:id/memory/sort` | Discard the grouping |

**In chat.**

- Agents' steps read "Read memory design/rules.md" and "Searched memory for “…”", grouped under "Used memory" when there is no plan. They come in `run.phases[].steps` like every step.
- Saves, changes and removals never show in a chat (2026-12-31). Leave out any `role: 'memory'` message: only a Mac from before then still sends them. Something the owner asked for that wasn't saved comes as an ordinary `system` line.

## Done, reopening, Fixed and left, Next

Since 2026-11-21 (docs/decisions.md). Two fields are new on `Task`. Types are `ChecklistItem` and `NextStep` in `app/src/shared/types.ts`; the Mac's cards are `app/src/ui/task-cards.tsx`, and where the Next card sits is `nextCardPlace` in `app/src/shared/next-steps.ts` (small enough to copy).

**Merging doesn't resolve a task.** Since 2026-12-05, the Mac sets `status` itself like this. A task with work to merge is `ready`. When all its pull requests are merged (on the host or with Merge here), or closed, it **stays** `ready` with `task.settled = { kind: "merged" | "closed", at }`, the line "Merged on github." (or "Closed without merging.") and one next step, "Mark it done". A task that finishes with nothing to merge stays `ready` with `settled.kind: "finished"`. A settled task's copies are gone. Writing to it brings them back (a new branch `<old>-2` from the latest base when its work was merged), and `settled` is cleared until it settles again. A question alone puts it back as it was. It resolves (`done`) when the owner taps Mark it done (resolved at once, no agent turn) or Mark as resolved, or by itself after 3 days with nothing new (`task.autoResolved: true`, no notification). A task the owner reopened never resolves by itself. Routine runs and `finish({ resolve: true })` still go straight to `done`. On the board, a settled card's line reads "Merged #47 #48 #51" (newest three, then "+N"), "Closed" or "Finished" with the merge, ✕ or ✓ symbol, unless a follow-up PR is open, which shows first. A merge notifies once (`merged:<taskId>:<at>`, category DONE) instead of Ready or Resolved. Older phones ignore `settled` and show a plain Ready card.

**Waiting on your pick.** Since 2026-11-22, a task that shows a plan or a mock and ends its reply on a `> [!CHOOSE]` card (or finishes with `waiting_on_owner`) is `needs` with **no** `task.question`, and `task.line` is the choice question. No new fields. Show Needs you as usual; the choice card in its chat is the question, and a tap (or any message) goes through `POST /api/tasks/:id/messages` and starts its next turn, where it builds what you picked. Don't expect a question card for it, and don't offer Stop (it isn't running). The notification is the existing choice-card one (`needs:choose:<messageId>`, no `askId`).

**`task.checklist?: { text: string; done: boolean }[]`.** The task's "Fixed and left" list. The agent replaces the whole list each time, so draw it fresh from the state: one card under the brief titled "Fixed and left", "N of M" on the right in `ink3`, then a row per item, ✓ in `add` for done and ○ in `ink3` for open. It is not a chat message and has no buttons. A task card may show "N of M" quietly while the task isn't Done.

**`task.nextSteps?: { label: string; line?: string; recommended?: boolean }[]`.** What to do next, worked out by the Mac (since 2026-12-23): the step for the task's pull requests, from their real state (`shipSteps` in `app/src/shared/next-steps.ts`; two when one failed its checks and another has conflicts), and one idea of the agent's. Macs up to 0.5.0 could send the same step twice: show it once (`NextStep.unique`). The first is `recommended`. Show them as a "Next" card, the recommended one filled (`ink` ground, `onInk` text), with no yellow dot.

- Where: under the task's last agent reply (`role: "assistant"`, not a progress note: skip messages with `progress: true`). With no agent reply at all, at the end of the chat.
- Sent once: a tap goes with an `idempotencyKey` made the same way on the Mac and the iPhone (`tapKey` in `app/src/shared/next-steps.ts`, `TapKey` in `ios/Sources/UI/TapButton.swift`). The Mac takes a key once, on the project, task and thread `messages` routes, from any device and after a restart (it is kept as `message.idempotencyKey`, and as `idempotencyKey` on a queued prompt). Taking the prompt out of the queue frees the key.
- When: only while `takesSteps` holds: `task.busy` is false, there is no `task.question`, and the status is `ready`, `done` or `needs`. Never dimmed: not shown at all otherwise. A tap sends the label through `POST /api/tasks/:id/messages` `{ text: label }`, as if typed.
- The Mac takes them away as soon as you write or a turn starts, works them out again when the turn ends, and updates them when the pull request changes (checks, conflicts, auto-merge, autofix, a merge).

**`message.next?: { label }[]`** on `role: "assistant"` messages in a bot's own chat: its one suggestion, checked by the Mac. Show it under the last reply; it goes once you write. The Mac takes `> [!NEXT]` blocks out of the words, so never draw one found in an older message.

**`message.first?: true`** on `role: "assistant"` messages in a bot's own chat (since 2027-01-01): nobody asked, the bot wrote first (docs/decisions.md, "Bots go first"). Show it as any other reply; it counts as unread and notifies the same way. What a bot watches is `project.first`, which the phone doesn't show.

**Reopening.** `POST /api/tasks/:id/messages` to a `done` task reopens it: `status` goes to `working`, `line` to "Reopened.", and its copy comes back (on its branch, or a new branch `<old>-2` from the latest base when its work was merged). A `system` message "Reopened" or "Reopened · new branch <name> from <base>" follows your message; show it as a quiet centred line. The message box stays on Done tasks, reading "Add to this task. It picks up where it left off". Forms in a Done task stay closed.

## Not there yet

- Nothing asks again (Face ID, a second confirm) before the phone merges, deletes or allows a command. That is the iPhone app's job, and still an open question.

## Showing what is running

Show the same as the Mac, from `GET /api/state` alone:

- A task or lead is at work while `task.busy` or `project.leadBusy` is true.
- While it is, the chat's last message is a live run (`role: "run"`, `run.live`) with a phase whose `state` is `live`, or the chat shows a working line at the bottom ("Thinking", or `project.leadStep` for a lead). The Mac keeps the live run last in its chat while steps arrive.
- One working indicator per chat. Messages that aren't somebody speaking (`card`, `image`, `form`, `artifact`, `memory`, `routine`, `data`, `access`, `talk`) don't end the live run's place: with only those after it, the run still counts as the chat's last item and no working line shows under it. The Mac also puts such a message above the live run when it is made mid-turn. While the run is last, a progress note or `task.appStep` is the label of the run's live row, not a second line.
- `task.liveHealth` / `project.leadHealth` (`phase`: `active`, `slow` after 45 s, `stalled` after 3 min, `retrying`) count silence from the AI only: while a tool call is open (a long command), the turn stays `active` for up to 30 minutes. `long: true` on a stalled turn means 10 minutes of silence, and a Needs you notification went out.
- A task that reads `working` with nothing behind it (no turn, no background job, no check-in, no app step) for 90 seconds becomes Needs you with a Continue card ("Nothing is running on this task…").
- Background jobs (`Snapshot.jobs`): `lastOutputAt` is when the job last printed anything. A running job that has printed nothing for 10 minutes shows "quiet 12m" (`now - lastOutputAt`). After 30 quiet minutes, and again past `maxMinutes` (default 120), the Mac wakes the task once to look at it (`quietToldAt`, `lateToldAt`); past the limit you also get a Needs you notification until the task is opened.
- A run with `run.cut` (`closed`, `stopped`, `failed`) did not finish on its own: its fold reads "Stopped after …" instead of "Worked for …".
- A `system` message with `resume: true` means the Mac app closed mid-turn. When it is the last message in a lead or bot chat and nothing is running, offer Continue, which sends "Continue where you left off." as a normal message. A task cut off this way is simply Needs you with a Continue option.

## Plan usage

`Snapshot.usage` is `PlanUsage` per AI id (`app/src/shared/types.ts`, filled by `app/src/server/plan-usage.ts`), only for AIs whose program reports limits: `session` and `week` windows (`pct` 0 to 100, `resetsAt` ms), `models` (per-model or per-group windows with `name` and `window: 'session' | 'week'`), `warnUntil`, `limitedUntil` (the whole AI waits), `limits` (one model group reached, `{ name, until }`, only a warning) and `checkedAt`. A window whose `resetsAt` has passed counts as 0%.

The phone shows it in two places, never in the message box or the sidebar: a Plan usage group in Settings (behind your face at the foot of the sidebar, one row per AI with session and week bars) and a "Plan usage · 67%" item in each chat's ⋯ menu for that chat's AI. Both open the same sheet with every limit (`Sources/UI/UsageViews.swift` in the iPhone repo).

## Tokens used

Since 2026-11-22 (docs/token-usage.md, "Built so far"). New optional fields, only when the agent's program reports usage (Claude Code does): **`Run.tokens`**, **`Task.tokens`** and **`Project.leadTokens`** are `TokenUse` (`input`, `cacheWrite`, `cacheRead`, `output`, and `cost?` at API prices); **`Task.context`** and **`Project.leadContext`** are how many tokens the session holds now, and **`Task.modelWindow`** and **`Project.leadModelWindow`** the context window Claude Code reports for its model (the meter's size is the smaller of that and 500k for a task, 150k for a lead). `sessionTokens` and `leadSessionTokens` are the server's own bookkeeping. The Mac shows it in one place only: a Usage row in Details with a page behind it (docs/screens.md, "Usage"; `app/src/ui/token-usage.tsx`, labels in `app/src/shared/token-use.ts`). Nothing in the chat. The phone can do the same, or leave it out.

## Messages the app sends an agent

Since 2026-12-24 (docs/decisions.md, "Messages the app sends an agent"). Rules in `app/src/shared/app-sent.ts`, mirrored in `ios/Sources/Model/AppSent.swift`.

- **`Message.app?: { kind: job | note | followup, job?, from?, words?, at? }`** on `role: "system"`: the app sent this, not you. `text` is one plain line of it ("Full check failed after 1s."), which is what an app that doesn't know the field shows.
- **Job reports** (`app.job: { id, label, state: passed | failed | stopped | running, ms, exitCode?, tail?, byYou?, runId? }`): with a `runId` whose run is in the chat, draw it in that run's worked row and not as a message; otherwise on a row of its own. Such a run is kept even with no phases.
- **`app.kind: "note"`** (the main chat wrote to a task) counts as you writing for choice cards and next steps. Jobs and follow-ups don't.
- **`Message.scheduled?: { at?, after? }`** on `role: "user"`: a prompt you scheduled.
- **Writing while it works (2026-12-25).** `POST /api/projects/:id/messages` and `/api/tasks/:id/messages` take `mode: "after"`: the message waits for the turn and for running background jobs. With no mode, Claude, ChatGPT, Grok and Antigravity get it in the running turn at once, and the other AIs after their turn (`queued`), as before. `mode: "interrupt"`, an older iPhone's Send now, stops the turn only for those others. **`Message.midTurn?: "sent" | "held" | "read"`** is on your message until it is answered: `sent` or `held` for more than 3 seconds, or `read` for more than 15, gets a line saying why (`MidTurn.waitLine`). Since 2027-01-01 `read` stays until a real answer: words about later steps don't count.
- **Emoji on messages (2026-12-28).** An `assistant` message with `react: { to, later? }` is an emoji on your message `to`; its `text` is the emoji. Draw it on that message and count it nowhere: not a row, a reply, unread or found in search. `later: { what, line, when?, came?, over? }` is a reply it promised: show `line` ("Replies at …" from `when`, in ms) until `came` (the reply's id) or `over` (`lost` or `closed`) is set. `yours` on an `assistant` message is your emoji; set it with `POST /api/messages/:id/react { emoji }`, `""` takes it off. An older app shows `react` messages as short replies.
- **`jobs[].moved`, `jobs[].noStop`**: a command of the agent's own that moved aside when you wrote (its `tail` comes when it ends), and one that stops only with the whole turn. `taskId` is empty for a job in a crew member's own chat. **`app.job.old`**: the code changed after the job started, so its result reads "on older code".
- **`queued[].app`**: put there by the app or an agent. Leave out `job`, and the others while `kind` is `next` and not paused.
- **`GET /api/jobs/:id/log?full=1`**: the log file (last 1 MB), there until the task is resolved. Without `full`, the newest lines from memory, as before.

## Progress notes

Since 2026-11-22 (docs/decisions.md, "Progress notes"). One new field: **`Message.progress?: true`**, on `role: "assistant"` messages only. The rule lives in `app/src/shared/progress.ts`; the Mac's chat is `progressLayout` there and `RunBlock` in `app/src/ui/runs.tsx`.

- **What it means.** Within one turn, text the agent wrote that was followed by more tool calls is a progress note ("Now writing the server side."). Text after the turn's last tool call is the answer, and has no `progress`. The Mac sets it the moment the next tool call starts, so a running turn's notes arrive marked within a second or so. Old chats are marked too (once, when the Mac loads them).
- **Never notes.** Text with a `> [!CHOOSE]`, `> [!NEXT]` or `> [!WARNING]` block, and text written just before the agent asks you (a question or a form) or finishes. Questions, permission cards, forms, artifacts, the checklist, task cards and system lines are other roles and are never touched.
- **Hide them from the bubble list.** A message with `progress: true` is never a bubble, in lead chats, bot chats and tasks alike.
- **Which turn.** A note belongs to the next `role: "run"` message after it in the same chat: the Mac keeps a turn's run below everything it writes before its next step, so its notes always come before it. A note with no run after it (shouldn't happen) shows as a normal bubble.
- **While a turn runs** (`task.busy` and no open `task.question`, or `project.leadBusy`): the live line next to the working dots shows the newest note of the live run (`run.live`), on one line ending in …, fading in when it changes. With no note yet, show what you show today ("Thinking", or `project.leadStep`). The plan (the run's phases) stays as it is. Assistant text from this turn (`at` ≥ `run.startedAt`) without `progress`, with nothing from you (`role: "user"` or `"form"`) after it, may still become a note: show it as the live line too, not a bubble, and as a bubble once the turn ends. That way nothing ever folds away under the reader. Text with a `[!CHOOSE]`, `[!NEXT]` or `[!WARNING]` block shows at once.
- **When the turn is done:** the run's fold row reads "Worked for 27m · 9 updates" ("1 update"), the count in `ink3`. Opened, it shows the notes in order with their times (12px `ink3`), mixed with the phases (each note before the first phase whose `startedAt` is after its `at`), on a 2px left rule in the bubble colour. Closed by default; remember open or closed per run.
- **Elsewhere.** Notifications, unread counts, the sidebar line (`project.lastLine`), a task's `summary`, the Next card and choice cards all go by the answer: a note never notifies, counts as unread, closes a choice card or carries the Next card. Copying a reply copies the answer only, since notes are their own messages.

### Words for you

Since 2026-12-31 (docs/decisions.md, "Say what's happening"). One new field: **`Message.told?: true`**, only ever beside `progress: true`. It marks the few notes that are for you: a long turn's first words, what the agent says as its plan moves on, and its answer to something you wrote while it worked. The Mac sets it (`app/src/server/telling.ts`), the first one about eight seconds into the turn.

- **Draw it as a normal bubble where it was said**, while the turn runs and after it. It does not fold and is not counted in "9 updates".
- **It is still a note everywhere else**: never unread, never a notification, never the last reply, and it carries no Next card.
- **The live line** drops notes older than it and goes back to what the agent is doing now. A note too long for the line gives its first sentence.
- **How long:** from a minute on, the live row says how long the turn has run ("3m"). It is the time so far, never an estimate.
- `task.line` and `project.leadStep` now come in plain words ("Looking through the code"). The run's `steps` stay as the agent named them.

An older phone ignores the field and folds the note, as before.

## Quiet turns

Since 2026-12-03. One new field: **`Message.quiet?: true`**, on `role: "run"` and `role: "assistant"` messages in a lead or bot chat. The Mac sets it when a lead turn ends having only started tasks that hang under your message (`quietTurn` in `app/src/shared/bot-threads.ts`): the task card under your message already says what happened, so the turn's "Worked for …" row and its "I started a task …" line stay out of the chat. A turn keeps everything when it also asks something, warns, offers a choice or next steps, or shows an artifact or form. Chats saved before the flag are marked once when the Mac loads them (`markOldQuiet`).

- **Leave out** their `run` rows and progress notes, and never count them as unread. The Mac doesn't notify them either. Since 2026-12-07 the turn's reply itself **shows** (see Crew chats below); only `hushed` messages stay out.

## Crew chats talk like a friend

Since 2026-12-07 (docs/decisions.md, "Crew chats talk like a friend"). Rules in `app/src/shared/crew-chat.ts`, mirrored in `ios/Sources/Model/CrewChat.swift`.

- **The crew's reply always shows**, with its face in a left gutter on the first message of each burst. Work it started from your message (`botThreads.under`) is drawn as rows inside that reply, not under your bubble; with no reply to sit in, the rows get a crew bubble of their own after your message.
- **`Message.news?: { kind: "done" | "ask" | "said", ask? }`**, on `role: "assistant"` messages in a bot chat, always with `fromTask`. The Mac writes them (not the AI) when work that hangs under your message finishes (`done`, text is its summary) or waits on you (`ask`, for a question, form or sign-in; `ask` is the question id, or `"pick"` when it waits on your pick). An ask still waits while `stillAsks` is true: draw it with the question's answers, and the task's row says "Waiting on your answer below". News never counts as unread and never notifies on its own: the task's state does. Done news carries the task's next steps while it is Ready and it's the task's newest done news; a tap sends the step to the task.
- **One crew, two chat shapes.** A crew's own chat is `plain` while none of `Project.folders` is a git repo, and `work` otherwise (`chatShape`). A plain chat has no task to open: work rows are one quiet line (live step, "Waiting on your answer below", or the title once over), the task's artifact, image and form messages are drawn in the chat by time (`plainExtras`, `withExtras`), and the Mac posts each task turn's last reply there in full as news kind `said` (drawn as an ordinary crew reply, with its choice card and, under the task's newest word while it is Ready, its next steps without "Mark it done"). A tap on a choice or a step is sent as your message in the crew chat. In a plain chat `said` and `done` news count as unread replies and Ready tasks don't; opening a task that speaks there (`plainTask`) opens the chat. Older Macs never send `said`.
- **Routine runs speak as the crew.** A run card (`role: "card"` of a task with `routineId`) is a crew message: while it works, one typing line; when it waits, the question; when done, its routine name and time over its summary. A quiet run (`quiet: true`, done) is not drawn alone: each day's quiet runs fold into one digest where that day's last one is ("Quiet routines", `digestLine`, one row per run).

## Requests a task passes to the lead

Since 2026-11-22 (docs/decisions.md, "Tasks hand requests to the lead"). When you ask a task for something outside its brief or folders, it passes your request to its lead (or bot) with the `hand_to_lead` tool, and the lead decides what to do. The Mac does all of it; the phone only shows the result. Two new optional fields:

- **`Message.handoff?: { kind, taskId? }`**, on `role: "system"` messages in a task chat. Show them as quiet centred lines, like "Reopened", with the message's `text` as it is:
  - `kind: "passed"`: "Passed to the lead: <your request, shortened>" (a bot's name instead of "the lead" in a bot). Not tappable.
  - `kind: "started"`, with `taskId`: "The lead started "<title>"". A tap opens that task.
  - `kind: "replied"`: "The lead replied". A tap opens the lead or bot chat of the task's project.
  When the lead sends the request back to the same task, that shows as the lead's message in the task chat as usual, with no extra line. A phone that ignores `handoff` still shows the text, as any `system` line.
  Since 2026-12-11: a `passed` line can carry **`wait?: AgentBlock`** (`{ agent, why, resetAt? }`) while the lead's AI can't take the request (out of usage, signed out, not connected). Show it as the yellow card: "<lead> is waiting on <AI>", when it goes by itself (`resetAt`), and Run <lead> on <another AI> (`PATCH /api/projects/:id` `{ agent }`), the task's own AI first. `wait` goes away once the request reaches the lead. Words and the AI order: `HandoffWait` (Sources/Model/HandoffWait.swift), the Mac's app/src/shared/handoff-wait.ts. The lead chat's limit card then has **`blocked.requests?: [{ taskId, title }]`**: say "The request from "<title>" is saved" instead of "Your message is saved" when none of your messages wait. The waiting requests themselves are `Project.heldHandoffs`.
- **`Message.fromTask?: { id, title }`**, on `role: "assistant"` messages in a lead or bot chat: the reply answers a request that task passed on. Optional: show a small quiet "From <title>" above the reply, a tap opens the task. The hand-off itself is never a message in the lead chat; the lead's reply and any new task card cover it.
- **Notifications.** A lead reply with `fromTask` doesn't notify on its own (you asked the task, and its chat says what happened). It still does when it ends in a choice card, or the lead opens a form.

## One kind of bot

From 2026-11-25 there are no projects and bots, only bots: `POST /api/projects` always makes `kind: "bot"` (whatever `kind` you send) and every bot keeps a `job` ("What it does"). Older records may still say `kind: "project"`; show them the same way, in one Bots list. A bot with no job asks for one in its first reply and saves it itself. `Folder.canChange?: true` marks a plain (non-git) folder its tasks may change; leave it out for read only. Change it with `PATCH /api/projects/:id` `{ canChange: { [folderPath]: boolean } }`.

## Access cards

A bot asks for what its work needs with a `role: "access"` message in its chat, `access: AccessAsk`:

- `kind`: `folder`, `app` (an MCP server, `app` is its name, like Google Sheets), `computer` (a sandbox) or `images`. `why` is one short line to show under the title. `path` may hint at a folder.
- `status`: `open`, `given` (with `given`, what it got, like "Finance 2026 (can change files)") or `declined`.

Show an open one as a card with a give button and Not now. Answer with `POST /api/access/:id`:

| Body | Meaning |
| --- | --- |
| `{ give: false }` | Not now |
| `{ path, canChange? }` | A folder on the Mac (the phone can't pick one, so offer this only from a list the Mac knows, or say "Choose it on your Mac") |
| `{ mcp }` | Turn on an app the Mac already has, by `McpServer.id` |
| `{ computer }` | Use a sandbox computer, by id |
| `{}` | Images |

The bot is told and carries on by itself.

## Crew talk

From 2026-11-28 any bot can ask any other bot of yours a question (`ask_crew`), from its chat or a task outside a group thread: when you @tag one in its chat, or when it thinks the other one knows. The asked bot answers in one quick, read-only turn from its memory, files, live data and recent chat; it never starts work. Each talk is two `role: "talk"` messages with `talk: CrewTalk`:

- `id` (the same in both), `side`: `asker` (in the chat or task that asked) or `asked` (in the other bot's chat), `fromId`/`fromName`, `toId`/`toName`, `ask`, `answer?`, `state`: `asking`, `answered` or `failed`, `doneAt?`.

Show the `asker` side as a closed card ("Asked Job Searcher · answered") and the `asked` side as a quiet centred line; both open to the question and the answer. They never count as unread. In a bot chat, the "@" list offers the other bots and their names show as orange tags.

## Bot chat threads

A bot's own chat works like a group (2026-11-27): quick answers stay in the chat, and a task the bot starts hangs under your message that asked for it, as a thread (status pill, count pills, replies line) instead of a card. `Task.fromMessageId` names that message; an older task without one hangs under your message right before its `role: "card"` message, and a task with `routineId` or `handedFrom` keeps its card. The card message is still sent; `botThreads(messages, tasks)` in `app/src/shared/bot-threads.ts` says which cards to hide and what hangs where.

## Groups and threads

`Snapshot.groups?: Group[]` and `Snapshot.threads?: Thread[]` (types.ts); both are left out by Macs before 2026-11-25. A group is a set of member bots (`members`, bot ids). Every message you post in a group starts a thread. A message that @mentions bots by name ("@Surfers dev …", see `mentionsIn` in `app/src/shared/groups.ts`) goes straight to them. Anything else goes to the group's router, which never posts in the thread itself: it hands the message to one, several or all bots, or plans who does what (`Thread.plan: PlanItem[]`, each `{ botId, text, after?, taskId?, state }`). Only bots reply. `Thread.summarized` is set once every plan step is done (Macs before 2026-12-02 also posted a group summary then).

Each bot's part is one of its own tasks, with `Task.threadId` (and `planItemId`). Group and thread messages carry `groupId`/`threadId`, and `botId` when a bot said it (no `botId` and `role: "assistant"` is the group itself). A thread's one status comes from `threadStatus(thread, tasks)`.

Which model wrote what (2026-11-26): a lead or task reply (`role: "assistant"`), and its copy in a thread, carries `by: { agent, model, effort?, label? }`, the AI and model that ran that turn (`label` is the model's name then). Older replies have none. Changing a task's model (`PATCH /api/tasks/:id` with `agent`, `model`, `effort`, and `handover: "summary" | "full"`) adds a `role: "system"` message with `switched: { botId, taskId, from, to }` (both stamps) to its thread, or its own chat outside groups. Picking again before the task's next reply updates that same message; picking back removes it. `Task.handover: "full"` means its first turn on the new AI gets the whole conversation instead of the short handover. `Task.context` is the tokens its session carries (Claude only), for the cost note.

Those tasks stay hidden (2026-11-25): a task with `threadId` shows in no bot chat, task list or board, and opening one (a notification, a link) opens its thread. Macs since then add no `role: "card"` message for them, in the thread or in the bot's own chat; hide older ones (`cardTaskId` set). Everything the task makes shows in the thread instead, laid out by `threadLayout(thread, messages, tasks)`: the task's own `artifact`, `image` and `form` messages (`THREAD_EXTRA_ROLES`) go under the next reply its bot posted in the thread, or at the end while it has none; an artifact shown again under the same reply shows once, at its newest version. A bot's pull requests (`Snapshot.prs` of its task) go under its last reply, and its Next steps under the reply `threadNext` picks; a tapped step posts `stepMessage(botName, label)` ("@Surfers dev Merge PR #42") to the thread. Notes and pins on an artifact go back the same way, as a thread reply to that bot.

| Call | What it does |
| --- | --- |
| `POST /api/groups` `{ name, about?, members }`, `PATCH /api/groups/:id`, `DELETE /api/groups/:id` | Make, change or delete a group. Deleting keeps the bots' tasks |
| `POST /api/groups/:id/messages` `{ text }` | Post: answers the new `Thread` |
| `POST /api/threads/:id/messages` `{ text, idempotencyKey? }` | Reply in a thread (an @mention asks that bot; otherwise the group reads it) |
| `POST /api/threads/:id/answer` `{ answer }` | Answer `Thread.question`. Bots asking each other count toward `Thread.stepLimit` (`steps` so far); past it the thread asks "Keep going" or "Stop here" (`MORE_STEPS`/`STOP_STEPS`) |
| `POST /api/threads/:id/stop` | Stop the whole thread |
| `POST /api/threads/:id/resolve` | Mark done: closes every bot's part of the thread (stops it first if working) |
| `POST /api/groups/:id/seen`, `POST /api/threads/:id/seen` | Clear unread (`seenAt`; counts from `threadUnread`; a group's is the sum over its threads) |

## Live-data artifacts (`window.surfers.data`)

Each bot/project can keep a lightweight JSON collections store outside `state.json` (`<dataDir>/stores/<projectId>/data.json`), surfaced to sandboxed HTML artifacts through the injected `window.surfers.data` bridge on Mac and iPhone. A page that uses it loads libraries (jsDelivr, unpkg, cdnjs, esm.sh, Tailwind's CDN) and Google Fonts, and nothing else from the web. `window.surfers.prompt(text)` sends a message only on a press in the page.

- `Project.dataRev?: number`: revision counter bumped on every store write (keeps `GET /api/state` small).
- `Message.role = "data"` with `dataChange?: { entryId, collection, summary, rev, undone? }`: what a turn changed in the live data. Chats draw a turn's changes as one line on the first of them ("Updated launch, 2 changes"), which opens to each with its Undo.
- `Message.role = "system"` with `pr?: { id, head, more?, needs? }`: a pull request's one line in a task's chat. The Mac rewrites it as the pull request moves on ("#42 Opened", "#42 Merged"); a problem goes to the end of the chat. `head` is the bolder start of `text`, `more` the whole reason it opens to, `needs` makes `head` red. An app that doesn't know `pr` shows `text`.
- `Message.role = "system"` with `quiet: true`: an old line that said nothing you needed. Leave it out.
- `GET /api/projects/:id/data`: returns `{ rev, updatedAt, collections }` (deflated over the relay when `accept-encoding: deflate` is sent).
- `POST /api/projects/:id/data/mutate`: applies `{ collection, op, items?, id?, patch?, value?, summary?, idempotencyKey? }` from an artifact (or flushed iPhone offline queue), bumps `dataRev`, notifies the bot via `project.pending`, and returns the updated snapshot. Duplicate `idempotencyKey` retries are ignored safely.
- `POST /api/messages/:id/undo-data`: reverts the collection from that `role: "data"` message's history entry and marks `dataChange.undone = true`.
- Relay event `data:<projectId>`: sent whenever that project's live store changes so open artifacts refresh in place without reloading their HTML.

## Groups: files and the computer (since 2026-11-25)

- **Files in groups.** A group takes files like a bot's chat: upload to `POST /api/projects/:groupId/uploads` (the group's id in place of a project id), then send `{ text, attachments }` to `POST /api/groups/:id/messages` or `POST /api/threads/:id/messages`. `text` may be empty when there are files; the message then reads "Sent crash.log". Your messages in a thread carry `attachments`, shown from `/api/projects/:groupId/files/…` like any chat. The bots that pick up the thread get their own copy.
- **"Using <computer>".** `Task.computerAt` is when a task last used its computer (a `computer_` tool). Show a bot as using its computer only while `usingComputer(task)` in `app/src/shared/groups.ts` is true: it's working and `computerAt` is under `COMPUTER_LIVE_MS` (90 s) old. Having a computer, or being at work, is not enough.
