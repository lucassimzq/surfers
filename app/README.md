# Surfers for Mac

Smart Utility Robots For Everyday Routine Solutions. (Early builds were called Agent Orchestrator; a build moves that data to its Surfers names on first start, and older `AO_` settings still work.)

It runs as a small local server with a web UI on `127.0.0.1`, either in your browser or inside a Mac app (Tauri) that starts the server for you.

## Run it on your Mac

The Mac app is the main way to run it. Once you have the tools below, this is the only command you need, from the repo root:

```sh
make app-dev
```

It pulls the latest code for your branch, installs packages if they changed, builds "Surfers Dev", quits the Surfers Dev that is running and opens the new one. Run it again whenever you want the latest.

**Surfers Dev is not the Surfers you use.** Download that one from the [releases](https://github.com/lucassimzq/surfers/releases/latest), keep it in Applications and let it update itself. Both can be open at once, and nothing here closes, replaces or reads the real one:

| | Surfers | Surfers Dev | A task's copy of this repo (Surfers Task) |
|---|---|---|---|
| Comes from | a release, in Applications | `make app-dev` | `make app-dev` in the copy |
| Icon | black cat on white | white cat on black | white cat on black |
| Data | `~/Library/Application Support/Surfers` | `~/Library/Application Support/Surfers Dev`, starting with a demo crew and repo | a throwaway folder in the temp folder |
| Port | 4317 | 4327 | any free one |
| Keys and sign-ins | Keychain, `Surfers` | Keychain, `Surfers Dev` | a file in its data folder |
| Updates itself | yes | no | no |

Surfers Dev starts on "Use offline", so it isn't one of your computers on the iPhone. Sign in there and it shows as "(Dev)". Claude Code, Grok and Antigravity keep their sign-in on the Mac, not in the app, so both use the same one (and signing out in one signs out the other); ChatGPT, Gemini and API keys are set up in each. To start over with fresh demo data, run `make app-stop` and delete the Surfers Dev folder.

Three things guard the real one (`src/server/channel.ts`, `src/server/data-lock.ts`, `scripts/app-quit.sh`): a server run from a checkout is always Surfers Dev unless `SURFERS_DATA_DIR` says otherwise; a second server on a data folder stops before it reads anything; and once the Surfers in Applications has its server, no build from anywhere else can move or stop it. A branch from before this (0.4.0 and older) can still close the window: merge main into it first.

Then open Settings (bottom left, or ⌘,), choose how Claude is paid for (your Claude API key, or your own Claude Code sign-in on a Pro or Max plan), and make a project.

How the pull stays safe: it only fast-forwards (`git fetch`, then `git merge --ff-only`). It never merges, rebases, stashes or touches uncommitted changes. If GitHub has changes your code is missing and they can't be brought in that way (you have local commits GitHub does not, or an incoming change touches a file you edited), `make app-dev` stops before building and lists what is missing, so you never get an app that quietly lacks a merged fix. It prints the one command to run (`git merge origin/main`), or `make dev-app app-open` to build what you have anyway. If it simply can't check (offline, or the branch has no remote), it says so, builds what you have, and repeats the note at the end.

It pulls the branch you are on. On `main` that is the latest main. On any other branch it says so at the start and again at the end, so you know the app is not latest main; run `git switch main` first if that is what you want.

| Command | What it does |
|---|---|
| `make app-dev` | Pull, install, build Surfers Dev, quit the old one, open the new one |
| `make dev-app` | Build Surfers Dev only (no pull, no open) |
| `make app` | Build the real Surfers.app only, as a release does. Don't open it: it would use your real data |
| `make dmg` | Build the app, sign it with your Developer ID, notarize it and pack it in a .dmg for other Macs |
| `make app-open` | Quit the running Surfers Dev and open the one you built |
| `make app-stop` | Quit Surfers Dev and stop its background server |
| `make app-debug` | Debug build that runs in your terminal and shows the server's output there |
| `make start` | The browser version: build, run, open in your browser (no Mac app needed) |
| `make demo` | Same, on the fake engine: no API key, no agent calls |
| `make dev` | Hot reload while coding. Opens the browser on port 5173 |
| `make check` | Typecheck, unit tests, relay, design scale and the browser tests for the screens you changed, side by side. Run once before pushing |
| `make e2e` | Only the browser tests for the screens you changed. `NAMES="pins spaces"` picks some, `LIST=1` says which and why, `ALL=1` runs every one |
| `make clean` | Remove build output and installed packages |

`make start` prints the link (`http://127.0.0.1:4327/?t=…`) in case the browser does not open. The code at the end is a per-launch password, so other web pages in your browser cannot drive the app.

Run `make` alone to list them. Under the hood they call the npm scripts in `app/package.json` and the scripts in `scripts/` and `src-tauri/scripts/`.

## Build the Mac app

You need, once:

1. Xcode command line tools: `xcode-select --install`
2. Rust 1.95 or newer: install from [rustup.rs](https://rustup.rs), then open a new terminal
3. Node 22 or newer, as for `make start`
4. Docker (Docker Desktop or OrbStack), for the sandbox computers agents browse in

Then run `make app-dev` from the repo root.

The first build takes a few minutes while Rust compiles Tauri. Later builds only redo what changed. The app lands in `app/src-tauri/target/release/Surfers Dev.app`.

To put the app on another Mac, run `make dmg`. The .dmg (about 130 MB) lands next to the app and works only on Macs with the same chip as yours (Apple Silicon or Intel). It signs a copy of the app with your Developer ID Application certificate (hardened runtime, Node with `src-tauri/node.entitlements`), signs the .dmg, sends it to Apple's notary service and staples the ticket, so it opens on any Mac with no warning. The everyday `make app` build stays ad-hoc signed.

You need, once:

1. A Developer ID Application certificate in your Keychain (paid Apple Developer Program). `security find-identity -v -p codesigning` lists it.
2. An app-specific password, made at [account.apple.com](https://account.apple.com) under Sign-In and Security.
3. The notary sign-in saved in your Keychain: `xcrun notarytool store-credentials surfers --apple-id <your Apple ID> --team-id <your team id>` (it asks for the password from step 2).

Options: `SIGN_ID=` picks another certificate, `NOTARY_PROFILE=` another saved sign-in, and `NOTARIZE=0` skips Apple (signed only: other Macs warn, and right-click, Open gets past it). Check a finished .dmg with `spctl -a -vvv -t open --context context:primary-signature <file.dmg>`: it should say `source=Notarized Developer ID`.

## Build the Windows app

Windows support is new and has only been checked on GitHub's Windows machines so far (it builds, and the server's
tests run there), not yet by hand on a PC.

On Windows 10 or 11 with Node 22+, Rust (the MSVC toolchain) and [Git for Windows](https://git-scm.com/download/win):

```
node app/src-tauri/scripts/build-windows.mjs
```

That builds the server, downloads the official Node for Windows (checked against nodejs.org's checksums) and wraps
both in an installer: `app/src-tauri/target/release/bundle/nsis/Surfers_<version>_x64-setup.exe`. It installs for
your Windows account only, without administrator rights. The installer is not signed yet, so Windows SmartScreen
says "Windows protected your PC": choose **More info**, then **Run anyway**. Every pull request that touches the
shell also builds it on GitHub; it's on the run's page as **Surfers-windows-installer**.

What differs from the Mac, all in `app/src/server/platform.ts` and `app/src-tauri/src/win.rs`:

- Commands that agents, setup steps and background jobs run go through Git for Windows' bash when it's installed
  (agents write bash), and cmd.exe when it isn't. Claude Code, Codex and gh are found as `.exe` or npm's `.cmd`.
- A task's folder links to its repo copies with directory junctions, which need no special rights (Windows only
  lets administrators make symlinks).
- Keys and sign-ins are sealed with Windows' data protection for your account, in `secrets.win.json` in the data
  folder (`%USERPROFILE%\.surfers`). A Mac keeps them in the Keychain.
- Everything the app starts ends when the app does (a Windows job object), and stopping an agent ends what it
  started too.
- Notifications are Windows toasts with the same buttons, and a red dot on the taskbar button stands in for the
  Dock's number.
- Not there yet on Windows: local image models (they run on Apple's MLX). The app says so in Settings and offers
  OpenAI or your own image server instead.

### Updates

The app updates itself from GitHub Releases (Tauri's updater, `src-tauri/src/update.rs`). Settings, About picks how: **Auto** downloads and installs when you quit, then says "Updated" once; **Ask** puts a dot on the gear and downloads nothing until Update; **Download first** (the default) downloads in the background, then the card above your name offers Restart now, or it installs on the next quit. Settings, General has Restart now in every mode. On a Mac agents keep working through it; on Windows, where they can't, it asks first. The app checks a little after it starts, then every 6 hours, and Check now in About asks at once. The server decides when (`src/server/app-update.ts`) and the shell does the work; they talk in `Update: {json}` lines on the sidecar's stdout and stdin.

Each update is a `Surfers_<version>_<arch>.app.tar.gz` of the signed, notarized app, signed again with the update key, and a `latest.json` that points at it. The app reads `https://github.com/<owner>/surfers/releases/latest/download/latest.json` and installs only what the public key in `tauri.conf.json` (plugins.updater) checks out, for that exact version. **The repo must be public** for apps to read it.

To put out a version: `make release VERSION=0.2.0 NOTES="What changed"`. On main, level with GitHub, it sets the version, runs `make dmg`, packs and signs the update, commits "Release v0.2.0", tags and pushes it, and makes the GitHub release with the .dmg, the .tar.gz and latest.json. `DRY_RUN=1` builds everything and stops before git and GitHub.

The update key: `node src-tauri/scripts/update-key.mjs` keeps it in this Mac's Keychain as "Surfers update key" (`new` made it; `export` prints it for a backup, `import` brings a backup onto another Mac). Back it up in a password manager: without it no installed app can update again. On the fake engine, `SURFERS_FAKE_APP_UPDATE=1` (or `=fail`) shows the update card and About without a release, and `SURFERS_FAKE_UPDATES=one`, `many`, `fail`, `homebrew` or `needed` does the same for the AI tools (`SURFERS_FAKE_UPDATE_MS` is how long each takes).

Claude Code isn't inside the app. Claude on your plan uses the Claude Code you install. Claude on an API key uses that one too if it's there, otherwise the app downloads Claude Code (about 140 MB) when you save the key, into its data folder.

Quitting the old copy: `make app-open` (and so `make app-dev`) first asks Surfers Dev to quit the normal way, like ⌘Q. The first time, macOS may ask whether your terminal may control Surfers; either answer works. If the app is still running after 10 seconds, it is killed. Its background server and running agents keep going, and move to the new build when they are done.

`make app-debug` builds a debug window (a bare binary, not an .app) that runs the server straight from `app/dist` and prints its output in your terminal.

What is inside: the Tauri 2 window (the system web view, WebKit), a Node binary downloaded from nodejs.org (version pinned in the Makefile, checked against nodejs.org's SHA-256 list), and the built server with its production packages, including the Claude Code binary the Agent SDK runs. Most of the size is Node and the Claude Code binary (not measured on a Mac).

How it runs: the window starts the server, waits for the link it prints, and loads it. The server quits when the app quits, even if the app crashes. Server output goes to `~/Library/Logs/com.heysurfers.mac/sidecar.log` (Surfers Dev: `com.heysurfers.mac.dev`). Links that would open a new tab open in your default browser.

Good to know:

- Surfers Dev, `make start`, `make demo` and `make dev` share one data folder and port (4327), so only one of them runs at a time: a second one says which process has it and stops. Give it `SURFERS_DATA_DIR` and `SURFERS_PORT` to run apart. Before 0.4.1 they used the app's own folder; `SURFERS_DATA_DIR="$HOME/Library/Application Support/Surfers" make start` still opens that (with the app quit).
- `make app` is ad-hoc signed, which is fine on the Mac that built it. `make dmg` signs and notarizes it for other Macs.
- It builds for the Mac you are on (Apple silicon or Intel), not both.
- It needs macOS 11 or newer.
- Tauri's CLI is not used: `src-tauri/scripts/build.sh` runs cargo and `scripts/bundle-macos.sh` lays out the .app with Node and the server inside.

On the fake engine the lead starts a task when your message has a word like build, add or fix. The task writes a `FAKE_CHANGE.md` in each repo and finishes. Put "ask" in the message to see a question, or "shell" to see a permission prompt.

Settings: `SURFERS_GH=off` (no gh CLI, as in the tests), `SURFERS_PORT` (default 4317, from a checkout 4327), `SURFERS_DATA_DIR` (default `~/Library/Application Support/Surfers`, from a checkout `Surfers Dev` there), `SURFERS_ENGINE=fake`, `SURFERS_FILE_SECRETS=1` to store secrets in a 0600 file instead of the Keychain, `SURFERS_DOCKER` (the docker command, if it isn't on PATH).

## GitHub goes through the gh CLI

The app has no GitHub sign-in of its own. Pull requests (opening, checking with ETags, merging) and the GitHub MCP server use the GitHub CLI's sign-in, the same one your agents use when they run gh (`src/server/gh-cli.ts`). Settings, Account shows who gh is signed in as; when gh is signed out, **Sign in with GitHub** runs `gh auth login --web` (the code is copied and GitHub opens, you paste it and approve). Without gh it links to cli.github.com, and a pushed branch gets a link to open its pull request by hand.

On the fake engine (`make demo`) the sign-in is faked and finishes by itself after a few seconds.

## What it does

- **Projects** with zero, one or many folders. Default model Opus 5.5, effort Medium. Name, folders, model and effort can be changed later in the project's Settings tab.
- **The lead** is one long Claude session per project. It reads the folders (read only) and answers simple questions itself. For real work it calls `start_task`.
- **Tasks** run as their own sessions with their own model and effort. Each task gets its own copy of each repo (a git worktree in `<repo>/.surfers/worktrees/`, which git is told to ignore through `.git/info/exclude`), on a `type/slug` branch like `fix/login-button`. Commands that make a branch with another name, or that name your own folder, are blocked. New copies get your git-ignored `.env` files and the project's setup command (guessed from lock files, like `npm ci`). A copy is removed when its task ends; merged branches are deleted unless the project keeps them. Merge here leaves your folder alone when it's on another branch. Projects can switch to "Straight in my folder" (one task at a time). Settings, Storage lists copies and removes leftovers. Plain folders (not git) are readable but not writable. Shell commands need your approval: Allow, Allow for this task, or Deny.
- **Needs you**: a task can ask a question with options. The card turns yellow in the lead chat and on the board.
- **Review**: changed files per repo with diffs. Merge here (into the branch you were on, needs a clean checkout), Open pull request(s), or Send back with a note.
- **Pull requests** are stored by the app, checked every 5 minutes, and both the lead and the task can list them. When one merges the task stays Ready (settled as merged), the lead is told on its next turn, and the task resolves itself after three quiet days (or when you say it's done).
- **Memory**: notes from finished tasks wait for Keep or Drop. Kept notes go into every lead and task prompt.
- **Paying for Claude**: Settings, AI & Usage, Claude. *My Claude API key* runs the Agent SDK with your key (the default). *My Claude Code sign-in* runs the Claude Code you installed (`claude`, unchanged), so runs count against your own Pro or Max plan. Sign in opens Terminal on Claude Code's own sign-in (`claude auth login`); the app never sees the token, and any API key is removed from that process's environment. The app finds `claude` in the usual install places or your login shell's PATH (`SURFERS_CLAUDE_PATH` overrides it). Developer mode doesn't record these runs. When a newer Claude Code is out on your release channel (newest versions read from the npm registry's tags for `@anthropic-ai/claude-code`), the row shows "Update available" and an **Update** button, which runs `claude update` (Anthropic's installer or npm) or `brew upgrade --cask` (Homebrew).
- **MCP servers**: Settings is a large window with sections (General, AI & Usage, Apps, Routines, Account, Advanced); MCP servers are under Apps. Add a server once, by URL (with an optional token), by the command that starts it (with secrets passed as environment variables), or by pasting the usual `mcpServers` JSON. Secrets go to the Keychain. The app connects to check it and lists its tools; each tool is Allow (the default), Ask or Block. "Use by" picks who can call it: All, Tasks only or Lead only. Each project or bot switches servers on or off; new ones start with the servers marked "On by default". The lead can't ask you, so tools set to Ask only work in tasks. A repo's own `.mcp.json` and your `~/.claude` servers are never loaded.
- **One-click MCP servers**: Add opens a gallery of official hosted servers (Notion, Linear, Jira/Confluence, Sentry, Figma, Stripe, Supabase, Vercel and more, list in `src/server/mcp-catalog.ts`). Click one and your browser opens the service's sign-in (MCP OAuth with PKCE; the app registers itself with Dynamic Client Registration, or a Client ID Metadata Document if `SURFERS_MCP_CLIENT_ID_URL` is set). The browser comes back to `http://localhost:33418/callback` (33419 and 33420 if busy). Tokens go to the Keychain and are renewed before they run out. Agents never get the token: they talk to `/mcp-relay/<server>` on the app's own port, with a per-launch secret, and the relay adds a fresh token to every request and renews it on a 401. If renewing fails, the server turns yellow ("Sign in again") and agents skip it. GitHub uses your GitHub account from Account. Gmail, Calendar and Drive are a Google developer preview, so they need your own Google Cloud OAuth client (the page walks through it). Slack only lets Marketplace apps connect, so it says so. Any pasted URL that wants a sign-in gets a Sign in button too.
- **Sandbox computers**: small Linux desktops with Chromium in Docker, on this Mac or on a paired remote computer. Each project picks one; the button at the top right opens its live screen beside the chat, where you can click and type. The lead can look at it and open pages and files there; tasks can also click, type, download and copy files out. Links in replies have "Open in the sandbox". For plain web research agents use WebSearch and WebFetch.
- **Phone** ([phone-api.md](../docs/phone-api.md)): the iPhone app (`ios/` in this repo) reaches this Mac through the relay. Sign in under Settings, Account, sign in on the iPhone with the same account, and allow it here. A paired phone can do most of what this window does day to day: make and delete projects and bots, message, answer cards, merge, change a project's settings and watch a sandbox. Keys, sign-ins, the MCP library, sandbox installs and pairing stay on the Mac. Remove a phone and it is cut off at once.
- **Notifications** (`src/server/notify.ts`, `src/server/phone-push.ts`, the shell's `src-tauri/src/notify.rs`): on the Mac when something needs you (Allow, Deny, Open), a task is Ready (Review, Merge) or something is Resolved, and pushed to your iPhone through the relay while you're away from the Mac, sealed so the relay can't read it. Fixed rules, nothing for the chat you're looking at, grouped per project. The Dock badge counts things that need you. Nothing to set up; the relay holds the app's push key (see "iPhone notifications" in the root README). Mac notifications only show in the built .app, not in `make app-debug` (macOS needs an app bundle).
- **Git sign-in**: GitHub is the gh CLI's sign-in (Settings, Account can start `gh auth login --web`). Bitbucket sign-in says Coming soon; a Bitbucket token saved before stays usable, in the macOS Keychain, never sent to the UI.

## How it is built

| Part | File |
|---|---|
| HTTP API, token and Host checks, static UI | `src/server/main.ts` |
| Projects, tasks, review, merge, PRs, notes | `src/server/orchestrator.ts` |
| Claude Agent SDK calls, tools as an in-process MCP server | `src/server/sdk-engine.ts` |
| Runs on your own Claude Code sign-in: starts your `claude -p`, tools and permission prompts over a per-turn local MCP endpoint | `src/server/cli-engine.ts`, `src/server/turn-tools.ts` |
| Fake engine for tests and demos | `src/server/engine.ts` |
| Prompts for the lead and tasks, and the block for text from outside | `src/server/prompts.ts`, `src/shared/outside.ts` |
| What a folder's own AI settings and programs may do | `src/server/claude-folder.ts`, `src/server/folder-programs.ts` |
| Session size limit (auto-compact window) and tokens used per turn ([token-usage.md](../docs/token-usage.md)) | `src/server/token-use.ts` |
| Worktrees, commits, diffs, merge | `src/server/git.ts` |
| GitHub (through gh) and Bitbucket REST | `src/server/hosts.ts`, `src/server/gh-cli.ts` |
| Sign in with GitHub (runs `gh auth login --web`) | `src/server/github-auth.ts` |
| Sandboxes in Docker, agent actions, ticketed screen proxy | `src/server/sandboxes.ts`, `src/server/sandbox-proxy.ts` |
| What a sandbox can reach | `src/server/sandbox-network.ts` |
| The address pages, Apps and sandbox screens load from, and the policies pages run under | `src/server/frame-server.ts`, `src/shared/page-frame.ts` |
| Sandboxes on a paired remote computer | `src/server/remote-sandboxes.ts` |
| Your account and devices (the iPhone) through the relay | `src/server/relay-link.ts`, `src/ui/devices-settings.tsx` |
| Agent tools for the sandbox | `src/server/computer-tools.ts` |
| MCP server library, checks, rules | `src/server/mcp.ts` |
| MCP gallery list, browser sign-in, token relay | `src/server/mcp-catalog.ts`, `src/server/mcp-oauth.ts`, `src/server/mcp-relay.ts` |
| Gallery, sign-in sheet, Google and Slack pages | `src/ui/mcp-gallery.tsx` |
| Settings window, MCP screens, project switches | `src/ui/settings.tsx` |
| Sandbox settings, picker, screen pane | `src/ui/computers.tsx`, `src/ui/pane.tsx` |
| Keychain or file secrets | `src/server/secrets.ts` |
| State as one JSON file | `src/server/store.ts` |
| UI (React) | `src/ui/` |
| Mac window: starts the server, shows its UI | `src-tauri/src/main.rs` |
| Mac app build and bundle | `src-tauri/scripts/` |
| Mac app settings (name, icon, what ships inside) | `src-tauri/tauri.conf.json` |
| Screen shown while starting, or if the server fails | `src-tauri/loading/index.html` |

## Checked, and not checked

Checked:

- `npm test` (vitest, every `test/*.test.ts`) runs in CI on Linux and Windows for every pull request, and on macOS for changes that need a Mac and after every merge. The server tests include GitHub sign-in (through a stand-in gh), remote parsing, token and Host security, a two-repo task through review and merge, questions and shell permission, a project with no folders, folder removal while a task runs, opening a PR and polling it until it merges (with a faked host API and a local bare repo), secrets not leaking.
- MCP tests (`test/mcp.test.ts`): a real local server (a tiny test server in `test/fixtures/echo-mcp.mjs`) connects and lists its tools, a broken one shows why, JSON import, https only, secrets stay out of the state, Use by and Allow/Ask/Block reach the lead and tasks, and "Allow for this task" is remembered for any tool.
- MCP sign-in tests (`test/mcp-oauth.test.ts`) against a fake server with its own OAuth server (`test/fixtures/oauth-mcp.ts`): browser sign-in with registration and PKCE, tokens kept out of the state, agents get the relay (never the token), a token that runs out is renewed mid-run, a failed renewal turns into "Sign in again" and agents skip the server, cancel and deny, sign out, and the gallery's rules (Slack refused, Google needs a client, GitHub needs Account).
- Phone tests (`test/relay-link.test.ts`, `test/phone-routes.test.ts`) against a stand-in relay: sealing, a phone joins only once you allow it here, sealed requests and change events, a sandbox screen streamed to the phone, a removed phone cut off at once, pushes the relay can't read, and every call the iPhone app makes is one the Mac allows.
- Browser tests (`test/*-e2e.mjs`, the built app on the fake engine): `make e2e` runs the ones a change needs, five at a time. `test/e2e-list.mjs` says what each one covers; `test/e2e-run.mjs` runs them, tries a failed one again, and runs it on untouched main if it fails twice, so the answer is "your change broke it" or "it fails on main too". Tests known to be bad are in `test/known-bad.mjs`, each with a date to fix it by. Every test runs each night (`.github/workflows/browser-tests.yml`). Each one also has its own target, like `make pins-e2e`.
- `make devices-e2e`: the app with real Docker. You type in the sandbox from the app, the chat opens a page there, a task downloads a PDF, opens it and copies it out.
- `make local-models-e2e`: Image models on this Mac on the fake engine (installs are pretend). Opens Settings, AI & Usage, browses and searches, installs MiniMax H3-Image, adds a server, picks a Default, sets a project's Made by and checks the image caption in the chat.
- `make scroll-e2e`: the sandbox's scroll and find-text tools on a real Chromium under Xvfb, with a stand-in `docker` (no Docker needed). Checks half-screen and one-screen steps, panel vs page, the position text, and that found words land mid-screen.
- `make offline-e2e`: with a stand-in docker command, sees a sandbox, then "closes OrbStack" and checks the sandbox still shows by name as Offline in the pane, the picker and Settings, with an Open OrbStack button. Screenshots go to `app/sandbox-offline-shots`.
- `make chat-send-e2e`: sends from the very end of a long lead chat and a long task chat on the fake engine, in WebKit (`BROWSER=chrome` for Chrome), every way there is: Enter, the Send button with a tall message box, a Next step, a decision card, a second message while the agent still works, right after scrolling, under a "N new" line, and writing to a merged task. On every frame the chat must not move up, and it must end at the very end. `TRACE=1` prints each frame and what moved the chat.
- `make window-e2e`: small window behaviours on the fake engine in WebKit: New crew member opens at once while accounts are slow, accounts that failed are asked again and when the server says they changed, typing after a click in the chat goes to the chat's box with a task open beside it, and a message that went to the queue shows once.
- `make live-reply-e2e`: replies word by word on the fake engine ("long answer" makes it write slowly): the first words show long before the reply ends, the saved message takes the live bubble's place with the same text and no jump, Stop mid-reply, two chats at once, a window opened mid-reply, a task chat.
- `make review-e2e`: the review fixes of the speed sweep (a screen file that fails to load, rows that must redraw, windowing and the scroll bar, typing focus, group feeds); `PARTS="lazy rows"` runs some.
- `make speed-e2e`: how fast a 520-message chat (made up by the test, never your own) feels in WebKit: opening it, animations left running, frames while idle, typing, and typing while changes arrive ten times a second. Budgets are about three times the measured numbers, and it checks that only the newest part is drawn; `SPEED_STRICT=0` skips the time budgets only.
- `make scale-e2e`: a chat of 100,000 messages (made up by the test, never your own) feels like one of 1,000: it seeds both, then times loading, opening the chat, the worst frame while scrolling up, your message showing after Enter, a reply coming in, and how long the server takes to send a message and to answer one small change. It fails when the long chat takes more than three times the short one (plus a little). `SIZES=1000,10000,100000` picks the sizes, `SCALE_STRICT=0` only prints, `BROWSER=chrome` runs it in Chromium (what the Windows app uses).
- `make long-chat-scroll-e2e`: a 420-message chat (made up by the test) that draws only its newest part and adds earlier messages as you scroll up. Wheel notches up past the newest part and back down, with the pointer over the chat, must move the rows exactly as far as the wheel; nothing drifts, a new reply doesn't move you. `make chat-jump-e2e`: ⌘K jumps to old, middle and recent messages land on them, ⌘F finds words in old messages, and Find in this chat from ⌘K stays open.
- `make chat-scroll-e2e`: a long lead chat with eight task cards on the fake engine, in WebKit (what the Mac app runs in; `BROWSER=chrome` for Chrome). Scrolls halfway up, then changes task lines and statuses, unfolds and folds steps, adds messages at the end, comes back to the window with a new reply, lets a picture above load, and opens and closes the side panel (which rewraps every message); the row at the top of the view must stay within 2 px on every frame. Also checks that the end still follows replies and the side panel, a shrinking end doesn't pull you down, and sending goes to the end. `make chat-pin-e2e` covers the pinned case, also in WebKit (`BROWSER=chrome` for Chrome).
- `make usage-e2e`: Usage in the side panel's Details on the fake engine (which reports made-up token totals the way Claude Code does). No Usage row before the first turn; after a lead turn the row shows one cost and opens its page (the cost, three kinds of tokens, the session bar at 24k of 150k); with a task open the same row is about the task; back on the lead it is the lead's again. Run in Chrome (`BROWSER=chrome`) on this Mac, light and dark screenshots.
- `make panel-perf-e2e`: a lead chat of 120 messages (replies with code blocks, task cards) on the fake engine, in WebKit (`BROWSER=chrome` for Chrome). Opens and closes the side panel from the name pill, at the end of the chat and further up, and records every frame. Fails if the slide skips more than half the way in one frame, has more than 2 slow frames (over 25 ms) while moving, starts later than 250 ms after the click, renders the chat again, or moves the row you were reading; with reduced motion the panel must fade without sliding. `TRACE=1` prints each slide's frames.
- `make upload-e2e`: `computer_upload_file` on a real Chromium under Xvfb, with a stand-in `docker`. Copies files into the sandbox Downloads (reusing an identical copy), fills a hidden upload field and a plain one, checks the page read the right bytes, and refuses a file outside the working folder. Linux only: it writes to /home/agent/Downloads like the real sandbox.
- The Tauri 2 shell: CI runs clippy and `make app` on macOS, and builds the Windows installer, when the shell changes.

Not checked yet:

- The sandbox's shipped Debian image, and a real Claude agent driving it from screenshots.
- GitHub and Bitbucket against real accounts. The REST calls follow their docs but have only run against a fake.
- The macOS Keychain and the folder picker (both need a real Mac).
- A full real task run with the SDK (edits, permission prompts, finish) end to end.
- An agent calling a tool from a user-added MCP server through the real Agent SDK. The app hands the servers to the SDK as `mcpServers` with `strictMcpConfig`, but no real API call has been made with them.
- One-click sign-in against the real services. Only tested against the fake server: the test container can't reach mcp.notion.com and friends. Each service may differ on registration or redirect ports; a service that refuses shows why and you can still paste a token.
- Google (Gmail, Calendar, Drive) end to end. The flow follows Google's guide (checked: Gmail's server points to accounts.google.com and supports PKCE), but no real Google client has been tried.
- Local MCP servers started from the Mac app opened from Finder: it adds Homebrew's paths, but `npx` from other Node installs (nvm, Volta) may not be found.
- The Tauri 2 Mac app on a real Mac: `make app-dev` builds, the app opens from Finder, the Keychain and folder picker work from inside the app, and the unsigned app runs without Gatekeeper complaints.
- The app icon and logo are the black and white Surfers cat: the cat's head in solid ink with the eyes cut out, no hat (`design/icon/app-icon.png`, drawn by `app/scripts/app-icon.ts` from `app/src/shared/logo.ts`). Black on white in light mode, white on black in dark mode.

## Images with OpenAI

Projects and bots can switch on **Images** (Project settings). Their lead and tasks then get a `make_image` tool. Claude writes the prompt; OpenAI draws; the image shows in the chat (Copy, Show in Finder, Try again) and the agent gets its file path.

Two ways to pay, under Settings, AI & Usage, ChatGPT:

- **ChatGPT**: the app runs OpenAI's Codex CLI signed in with your ChatGPT plan, so images count against the plan, not an API bill. The first sign-in downloads Codex (pinned version, checked against npm's checksum) into the data folder; an installed `codex` on your PATH is used instead if there is one. Codex keeps its own folder (`<data>/codex/home`), so your own Codex sign-in is untouched; on a Mac the sign-in token goes in the Keychain. From Codex's source: its image tool is off on the Free plan and needs a ChatGPT sign-in.
- **API key**: calls the OpenAI Images API (`gpt-image-2`), billed per image. Used only when ChatGPT is not signed in.

Not yet run against real OpenAI (no account or key where this was built). Unknown: plan image limits, and whether the Go plan gets images.

## AI & Usage

Settings, **AI & Usage** lists models your agents can use, grouped by kind. Images is the only kind so far; each catalog entry has a `kind`, so another kind gets its own group. For images, it chooses who draws when an agent calls `make_image`. Agents never choose. A project uses the **Default** unless it picks another under Project settings, Images, **Made by**.

- **OpenAI**: set up as ChatGPT on the same page (above).
- **On this Mac**: Browse models shows the app's own list (`src/server/image-catalog.ts`) and searches Hugging Face as you type. A Hugging Face result installs only if a list entry covers it; otherwise it says there's no runner and offers "Add a server". Install asks for a size and the licence first.
- **Your servers**: anything that answers OpenAI's images API (`POST <address>/v1/images/generations`, `b64_json` or `url` back). Prompt and size only; reference images are left out.

What installing a model does, all inside `<data>/models` (your own Python and Homebrew are left alone):

1. **Python tools**: uv `0.13.9`, taken from its official wheel on PyPI and checked against PyPI's SHA-256.
2. **Runner**: a private Python 3.12 with the model's runner pinned (MiniMax H3-Image: `h3-image-mlx==0.1.0a9`, a community MLX port).
3. **Model files**: each file downloads to `.part`, resumes with an HTTP Range request after Pause, a crash or lost Wi-Fi, and is checked against its pinned size and SHA-256. Hugging Face first, ModelScope if that fails. The file list, sizes and hashes are the runner's own (`weights.json` in that package version).
4. **Test image**: one 512×512 image; Settings shows how long it took.

Each image is one run of the runner's command. h3-image-mlx already runs each stage in its own process and frees its memory when done, so nothing stays loaded between images.

MiniMax H3-Image sizes (from the runner's file list): 8-bit about 49 GB, full quality about 93 GB. Memory: the runner's README gives about 2.5 to 7 GB peak in stream mode and about 21 GB resident (measured on an M5 Pro). It needs macOS 14 or later (mlx's wheels).

Not yet run on a Mac: built in a Linux container, where MLX can't make images and Hugging Face is blocked. Checked there: the real uv download from PyPI, a real `uv` install of a stand-in runner, `h3-image-mlx 0.1.0a9` installs and accepts the exact arguments the app sends. Unknown: speed on an M1 Max, and whether a long first image runs past the agent tool timeout. `make local-models-e2e` runs the screens on the fake engine.

