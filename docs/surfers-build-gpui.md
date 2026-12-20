# Two apps, one shared brain: Surfers & Surfers Build (GPUI)

Status: decided 20 Dec 2026 (see [decisions.md](decisions.md), "Two separate apps: Surfers (Tauri personal) and Surfers Build (Rust + GPUI developer cockpit)").

## Why split into two apps

Everyday life and software engineering pull the interface in opposite directions:

1. **Personal use (`Surfers`)** targets a much wider audience. People want a calm, breathable chat experience (like WhatsApp or Grok Bot), quick access to ongoing trackers (**My Apps**), routine digests, and zero mention of Git, branches, worktrees, diffs, or terminal CLIs.
2. **Coding work (`Surfers Build`)** targets developers. Engineers want repo-and-worktree navigation, 120fps syntax diffs with inline line comments, CI check logs, live background test output, `/skills`, `@file` context, and browser/computer verification—without holding back to look like a casual messenger.
3. **Why Rust + GPUI for `Surfers Build` (and Tauri + WebKit for `Surfers`)**:
   - Personal `Surfers` relies heavily on live HTML/JS **Apps** (`window.surfers.data` iframes), PDFs, and rich conversational bubbles where Tauri + WebKit already excels.
   - `Surfers Build` spends its life scrolling large diffs, file trees, and streaming terminal/tool traces—where GPUI delivers 120fps GPU-rendered text and ~80 MB window memory instead of running a second 500–700 MB WebKit process alongside `Surfers.app`.
   - Because `app/src/server/daemon.ts` already runs as a detached local server discovered via `runtime.json`, `Surfers Build` needs **zero backend rewrite**: it is a native Rust GPUI client speaking HTTP + SSE to the existing daemon.

---

## Architecture: shared local core, standalone installs

```text
┌───────────────────────────────┐   ┌──────────────────────────────────────┐
│          Surfers.app          │   │          Surfers Build.app           │
│     (Tauri 2 + React UI)      │   │      (Rust + GPUI 0.3 Cockpit)       │
│  • Personal chats & groups    │   │  • Repo & worktree left rail         │
│  • My Apps shelf (live data)  │   │  • Compact agent trace & checklist   │
│  • 60s consumer onboarding    │   │  • 120fps diff, file tree & terminal │
└───────────────┬───────────────┘   └──────────────────┬───────────────────┘
                │  HTTP + SSE (/api/state/window,      │
                │  /api/events, /api/shell/events)     │
                └──────────────────┬───────────────────┘
                                   ▼
             ┌───────────────────────────────────────────┐
             │   Shared Local Daemon (daemon.ts / Node)  │
             │   ~/Library/Application Support/Surfers   │
             │  • 5 AI engines & shared plan-usage pool  │
             │  • Shared "About you" + per-crew memory   │
             │  • Git worktrees, PR polling & webhooks   │
             │  • Bot → Build delegation & deep links    │
             └─────────────────────┬─────────────────────┘
                                   ▼
             ┌───────────────────────────────────────────┐
             │        Surfers Relay (1 Account)          │
             │  • Surfers iOS (personal chat & Apps)     │
             │  • Surfers Build iOS (PR triage & Merge)  │
             └───────────────────────────────────────────┘
```

### Standalone & together

- **Only `Surfers` installed (non-developer):** Ships and runs its bundled `daemon.ts` as today. Zero coding UI, zero git dependency required to chat or use Apps.
- **Only `Surfers Build` installed (developer):** Ships and runs the same `daemon.ts` sidecar (`runtime.json`); boots straight into repo discovery (`~/code`, GitHub CLI, Connected AIs).
- **Both installed on the same computer:** Whichever app launches first starts (or drain-swaps to the newer `buildId` of) the single shared daemon in the Surfers data directory; the second app attaches over `runtime.json`. Sign into Claude, ChatGPT, Grok, or Antigravity once, see one shared plan-usage pool in both apps, share *About you* memory automatically, and delegate repo requests from any personal crew straight into `Surfers Build` (`surfers-build://task/<id>`).

---

## Product & visual design contrast

| Area | `Surfers` (Personal) | `Surfers Build` (Developer · GPUI) |
|---|---|---|
| **Bundle ID & icon** | `com.heysurfers.mac` · Classic white tile with ink Surfers cat | `com.heysurfers.build` · Slate-cobalt tile (`#161E31`) with `#8FA8FF` cat |
| **Surface palette** | Warm obsidian (`#0E0E10` / `#141416` / `#1E1E21`) & daylight (`#EFEFEC` / `#FFFFFF`) | Crisp slate-obsidian (`#0A0C10` / `#101319` / `#181C24`, light `#EAECEF` / `#FAFBFC`); `--signal` `#FFD60A` stays **Needs you** only |
| **Left navigation** | **My Apps** quick shelf (`Spending`, `Subscriptions`), then **Pinned** & **Conversations** (48pt/38px cat faces, breathable padding) | **Repositories & Worktrees** rail grouped by project/repo, showing branch names, active job status (`2/4`), and PR checks (`#134 ✓`) |
| **Center canvas** | Airy iMessage/Grok-Bot split bubbles, daily quiet routine digests, inline live-App widgets | **Engineering Top Bar** (`branch → base`, test status, `Open PR` / `Merge`) over a compact Linear/Cursor-style **Agent Session** trace + `Fixed and left` checklist |
| **Right canvas** | Clean single column by default; full-area viewer when you press an App or document | Persistent **Inspector** pane with tabs for **Changes diff** (inline line-review pins), **File tree**, and **Checks & Terminal** (`run_background` logs) |
| **HTML `show_artifact`** | Inline / full-area sandboxed WebKit iframe with live `window.surfers.data` | Dedicated native OS preview window (`wry` secondary window) or Ego Lite tab so an embedded child webview never clips GPUI popovers and menus |
| **iPhone app** | **Surfers** (`com.heysurfers.ios`): personal chats, voice/photo drop, My Apps | **Surfers Build** (`com.heysurfers.build.ios`, sharing `group.com.heysurfers.ios` Keychain): Needs-you inbox, CI checks, diff reader, 1-tap `Merge` |

---

## Five-phase build roadmap (6–10 weeks)

### Phase 1 · Shared daemon space contract & Bot → Build bridge (~1 week)

- Add `space?: 'personal' | 'build'` on `Project` and `Group` in `app/src/shared/types.ts`, defaulting via `spaceOf(project)` (`folders.some(f => f.isGit)` → `'build'`, else `'personal'`, overridable via `PATCH /api/projects/:id`).
- Freeze and document the local daemon HTTP + SSE wire schema (`runtime.json`, `/api/state/window?since=`, `/api/events`, `/api/shell/events`, `/api/prs/*`, `/api/tasks/:id/diff`) with JSON Schema / Rust `serde` fixture tests in `app/test/` so the Rust GPUI client and TypeScript daemon never drift.
- Route macOS/Windows native notifications and iPhone sealed pushes with `space` metadata so personal alerts open `Surfers` and repo/PR alerts open `Surfers Build`.
- Add cross-app delegation (`delegate_to_build` / `hand_to_lead` across spaces) rendering an `Open Surfers Build ↗` (`surfers-build://task/<id>`) card when a personal crew hands coding work to a repo project.

### Phase 2 · Personal `Surfers.app` streamlining (~1 week)

- Filter `Surfers.app` and `Surfers` iOS to `personal` crew and groups (with a quiet banner to open or install `Surfers Build` if existing `build` projects exist in `state.json`).
- Promote **My Apps** (`botApps`) to a 1-tap shelf at the top of the `Surfers` sidebar and iPhone Home.
- Remove developer chrome from personal `Surfers`: no `JobStrip` tabs, no `pr-workspace.tsx`, no `Commits as` or worktree settings, and replace repo-first first-launch setup (`setup.tsx`) with a 60-second consumer onboarding (Sign in → Connect AI → Pick or name your first crew).

### Phase 3 · `Surfers Build` Rust + GPUI foundation (`build-app/`, ~2–3 weeks)

- Create Cargo workspace `build-app/` on `gpui 0.3` with macOS Metal and Windows DirectX targets (`Makefile` targets `make build-app`, `make build-app-dev`, `make build-check`).
- Implement `daemon_client` in Rust: reads `<dataDir>/runtime.json` (spawning the bundled `daemon.ts` sidecar if not running), authenticates with `SURFERS_TOKEN`, applies `/api/state/window` incremental deltas + `/api/events` live token streams (`80ms` streaming deltas) off the UI thread.
- Build the core GPUI design system (`theme.rs`, `tokens.json` compile-time import, vector Surfers cat renderer, status icons, keyboard focus/shortcut map) and the **3-pane cockpit shell**:
  1. Left **Repo & Worktree Rail** (`⌘N` new worktree job, `⌘K` project/job/file palette, bottom-left shared Plan Usage pill).
  2. Center **Agent Session** (streaming Markdown blocks, collapsible tool/command trace, `Fixed and left` checklist, `[!CHOOSE]` & permission cards, `Next` steps).
  3. Multi-line rich GPUI **Composer** (auto-expanding input, CJK/IME composition support verified on macOS & Windows, `/skills` & `@file` completion, inline model + 14px usage ring picker, queued message tray & Stop/Interject).

### Phase 4 · 120fps Diff Inspector, Checks, Terminal & Artifact Preview (~2–3 weeks)

- **Virtualized Diff & PR Inspector** in GPUI: file tree + unified/word-wrapped syntax-highlighted diff (`tree-sitter` / `syntect` mapped to `design/tokens.json` syntax tokens), click-any-line review notes feeding `NotesTray` (batched into one agent message), branch `source → target` pill, GitHub/Bitbucket CI check logs, and 1-click `Open PR`, `Auto-merge`, and `Merge` (sending agent actions per product rule).
- **Live Terminal & Background Jobs tab**: streams `run_background` job output and worktree shell logs at 120fps with `Stop job`.
- **Artifact & Computer preview**: render Markdown documents and PNG/JPEG/WebP artifacts natively in GPUI; open HTML `show_artifact` mocks in a dedicated secondary `wry` preview window (supporting Comment pin postbacks to the daemon) or Ego Lite Task Space so no child webview ever overlaps GPUI menus.

### Phase 5 · Settings, Packaging, Auto-Update & `Surfers Build` iOS (~1–2 weeks)

- Port Build-relevant **Settings** sheets to GPUI: Connected AIs (plan sign-in flows & model refresh), Plan Usage ledger charts, Sandboxes / BYO VPS / Ego Lite (`My browser`), GitHub instant webhooks, and Remote Accounts viewer switching.
- Add `Surfers Build.app` signing, notarization, DMG/Windows installer, and GitHub Releases updater alongside `Surfers.app`.
- Add the **`Surfers Build` target** in `ios/Surfers.xcodeproj` sharing `Sources/Model`, `RelayCrypto`, and `group.com.heysurfers.ios` Keychain (instant sign-in when `Surfers` is already paired) focused on **Needs you**, **Ready to merge** PR cards, CI failure logs, diff viewing, and 1-tap `Merge`.

---

## Where it stands (first build, 20 Dec 2026)

**Built**

- **Daemon contract (Phase 1).** `space?: 'personal' | 'build'` on `Project` and `Group`, with `spaceOf` and `spaceOfGroup` in `app/src/shared/space.ts`. You can set it with `PATCH /api/projects/:id` or `/api/groups/:id` (`null` goes back to the guess). Notifications carry `space` and an `open` link (`surfers-build://task/<id>` or `project/<id>`), and the daemon sends each one to the app it belongs to (`noteApp`). An app says which one it is when it attaches: `/api/shell/events?app=build`. Surfers' own stdout pipe counts as `personal`. The wire contract is frozen in `app/test/fixtures/daemon/` and checked from both sides (`daemon-contract.test.ts`, `build-app/crates/daemon-client/tests/fixtures.rs`).
- **Surfers Build foundation (Phase 3).** `build-app/` is a Cargo workspace on gpui 0.3:
  - the runtime.json client, which attaches to the daemon or starts it, follows the state through deltas and SSE, and streams live words;
  - the token theme and the vector cat;
  - the three-pane cockpit (rail, top bar, session with Fixed and left, `[!CHOOSE]`, permission cards and Next, a growing IME composer with `/skills`, `@file`, the model chip with its usage ring, the queue, Stop and Interject);
  - the ⌘K palette and ⌘N new job;
  - the `surfers-build://` scheme in its Info.plist.
- **Inspector and preview (part of Phase 4).** Changes shows a file tree and a highlighted diff: virtualized in Scroll mode, full in Wrap mode. A press on a line leaves a note, and the notes go to the crew as one message. Checks & Terminal shows the PR's checks with their logs, and the job's `run_background` jobs with Stop. HTML artifacts open in `surfers-build-preview` (wry, its own process), and pinned notes post back to the job. Markdown and images render in GPUI.

**Still to do**

- Phase 1: the `Open Surfers Build ↗` card when a personal crew hands coding work over, and `space` routing in the iPhone's sealed pushes (the field is sent, but the phone doesn't read it yet).
- Phase 2: filter Surfers to `personal` crew, and add the My Apps shelf.
- Phase 4 polish: a grammar-based highlighter (the current one is a fast single-line lexer), and a live terminal for worktree shells.
- Phase 5: Settings in GPUI (Settings stay in Surfers for now), signing, notarizing, the DMG and Windows installer, updates, a CI job, and the iPhone target.
- Swap order: Surfers' shell still swaps the daemon whenever its `buildId` differs. Surfers Build only swaps when its version is newer.
