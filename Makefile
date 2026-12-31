# Commands for Surfers. Run `make` to list them.
# The Mac app is the main way to run it: `make app-dev` pulls, builds and reopens it in one go.
# Needs Node 22+ and git. The Mac app also needs Rust and Xcode tools, and sandboxes need Docker (see app/README.md).

APP := app
NPM := npm --prefix $(APP)
SIDECAR := $(APP)/.sidecar
# One token for the whole dev run, so the page keeps working when the server reloads.
# `=` (not `:=`) so Node only runs when `make dev` needs it.
DEV_TOKEN = $(shell node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))")
# Vite has to know the server's port before it starts. A task's copy takes one of its own.
DEV_PORT = $(shell node -e "process.stdout.write(String(4400 + process.pid % 500))")

# The Mac app (Tauri 2). Node is downloaded from nodejs.org and shipped inside the app.
NODE_VERSION := 22.23.5
MAC_ARCH := $(shell uname -m)
# UNIVERSAL=1 builds one app for Apple chips and Intel (both Rust targets, both Node builds joined with lipo).
# Releases use it; everyday builds stay this Mac's chip only, which is faster.
UNIVERSAL ?=
export UNIVERSAL
TRIPLE := $(if $(filter 1,$(UNIVERSAL)),universal-apple-darwin,$(if $(filter arm64,$(MAC_ARCH)),aarch64-apple-darwin,x86_64-apple-darwin))
BUILD_ARCH := $(if $(filter 1,$(UNIVERSAL)),universal,$(MAC_ARCH))
NODE_BIN := $(APP)/src-tauri/binaries/node-$(TRIPLE)
# The bundle script runs from app/src-tauri, so it gets the path made absolute.
export BUNDLE_NODE := $(abspath $(NODE_BIN))
# The library that gets names right in Talk instead of type (app/src-tauri/talk).
WHISPER := $(APP)/src-tauri/binaries/whisper.version
export BUNDLE_WHISPER := $(abspath $(APP)/src-tauri/binaries)
APP_BUNDLE := $(APP)/src-tauri/target/release/Surfers.app
# Surfers Dev, what `make app-dev` builds and opens: apart from the Surfers you use (name, id, data folder, port, Keychain,
# logs; app/src/server/channel.ts), so both can be open and nothing here can close, replace or change the real one.
# In a task's copy of the repo it is Surfers Task, on a throwaway data folder and any free port.
TASK_COPY := $(findstring /.surfers/worktrees/,$(CURDIR)/)
DEV_CHANNEL := $(if $(TASK_COPY),task,dev)
DEV_NAME := $(if $(TASK_COPY),Surfers Task,Surfers Dev)
DEV_BUNDLE := $(APP)/src-tauri/target/release/$(DEV_NAME).app
TMP_ROOT := $(patsubst %/,%,$(or $(TMPDIR),/tmp))
DEV_DATA := $(if $(TASK_COPY),$(TMP_ROOT)/surfers-task-data,$(HOME)/Library/Application Support/Surfers Dev)
# What a task's copy runs with. Its keys go in a file, since the folder is thrown away.
TASK_ENV := $(if $(TASK_COPY),SURFERS_DATA_DIR='$(DEV_DATA)' SURFERS_PORT=0 SURFERS_FILE_SECRETS=1 SURFERS_SCRATCH_DIR='$(TMP_ROOT)/surfers-task-scratch')
APP_VERSION = $(shell node -p "require('./$(APP)/src-tauri/tauri.conf.json').version")
DMG = $(APP)/src-tauri/target/release/Surfers-$(APP_VERSION)-$(BUILD_ARCH).dmg

.DEFAULT_GOAL := help
.PHONY: talk-e2e side-classic-e2e my-browser-e2e work-e2e places-e2e grow-e2e frost-e2e work-mark-e2e task-branch-e2e relay-dev relay-e2e join-wait-e2e profile-switch-e2e relay-check relay-deploy relay-push-key relay-github-app relay-github-client help app-dev dev-app dev-data app dmg release version app-open app-stop app-debug start demo dev check style-check local-models-e2e devices-e2e offline-e2e screen-e2e scroll-e2e page-items-e2e chat-scroll-e2e wide-code-e2e job-reports-e2e talk-while-e2e long-chat-scroll-e2e chat-jump-e2e window-e2e speed-e2e scale-e2e live-reply-e2e review-e2e panel-perf-e2e box-grow-e2e box-room-e2e chat-send-e2e tap-e2e chat-pin-e2e group-squeeze-e2e upload-e2e e2e e2e-browsers tooltips-e2e highlight-e2e choices-e2e code-copy-e2e artifact-window-e2e artifact-close-e2e pdf-artifact-e2e md-artifact-e2e pr-workspace-e2e pr-link-e2e find-e2e thread-artifact-split-e2e progress-e2e plain-chat-e2e lifecycle-e2e memory-e2e quiet-lines-e2e usage-e2e usage-tab-e2e icon-centre-e2e pins-e2e updates-e2e native-feel-e2e settings-e2e accounts-e2e side-e2e corners-e2e dropdowns-e2e control-scale-e2e handoff-wait-e2e message-buttons-e2e spacing-e2e reactions-e2e server-down-e2e plus-menu-e2e drop-e2e attach-e2e connect-e2e third-party-e2e ai-account-e2e setup-e2e icons icons-refresh clean turn-timing ios-test phone \
	install build typecheck test sidecar mac-tools

help:
	@awk 'BEGIN {FS = ":.*## "} \
		/^##@ / {printf "\n%s\n", substr($$0, 5)} \
		/^[a-z0-9-]+:.*## / {printf "  make %-10s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@echo ""

##@ Mac app

# Pull first, then hand over to a fresh make, so a Makefile change that came with the pull is used.
# Stops instead of building when GitHub has changes this code is missing and they can't be pulled in cleanly.
app-dev: mac-tools ## Pull latest, build Surfers Dev and open it, beside the Surfers you use (demo data of its own)
	@sh scripts/pull-latest.sh; pulled=$$?; \
	if [ $$pulled -eq 2 ]; then exit 2; fi; \
	$(MAKE) --no-print-directory dev-app app-open || exit $$?; \
	if [ $$pulled -ne 0 ]; then echo ""; echo "!! Note: this build is from your local code, not the latest. The reason is printed near the top."; fi; \
	branch=$$(git symbolic-ref --short -q HEAD); \
	if [ -n "$$branch" ] && [ "$$branch" != main ]; then echo ""; echo "!! Note: this build is from branch $$branch, not main."; fi

# $(1) is a bundle: Node where it belongs, Claude Code left out, and both chips when UNIVERSAL=1.
define check-bundle
	@test -x "$(1)/Contents/Frameworks/Surfers Helper.app/Contents/MacOS/node" || { echo "Node is missing from the app bundle"; exit 1; }
	@test ! -e "$(1)/Contents/MacOS/node" || { echo "Node next to the shell shows dev servers in the Dock; it belongs in Surfers Helper.app"; exit 1; }
	@test -z "$$(find "$(1)/Contents/Resources/sidecar/node_modules/@anthropic-ai" -path '*claude-agent-sdk-darwin-*/claude')" || { echo "Claude Code should not be inside the app bundle (it's downloaded when needed)"; exit 1; }
	@if [ "$(UNIVERSAL)" = 1 ]; then for f in "$(1)/Contents/MacOS/$$(basename "$(1)" .app)" "$(1)/Contents/Frameworks/Surfers Helper.app/Contents/MacOS/node" "$(1)/Contents/Helpers/surfers-talk"; do \
		a=$$(lipo -archs "$$f"); case "$$a" in *arm64*x86_64*|*x86_64*arm64*) ;; *) echo "Not universal ($$a): $$f"; exit 1;; esac; done; fi
	@test -x "$(1)/Contents/Helpers/surfers-talk" && test -e "$(1)/Contents/Frameworks/whisper.framework/whisper" || { echo "The part that listens (surfers-talk) is missing from the app bundle"; exit 1; }
	@echo "Built: $(1)$(if $(filter 1,$(UNIVERSAL)), (universal: Apple chips and Intel),)"
endef

app: mac-tools sidecar $(NODE_BIN) $(WHISPER) ## Build the real Surfers.app only, for a release (to try changes: make app-dev)
	SURFERS_BUILD_CHANNEL= $(APP)/src-tauri/scripts/build.sh release
	$(call check-bundle,$(APP_BUNDLE))

dev-app: mac-tools sidecar $(NODE_BIN) $(WHISPER) ## Build Surfers Dev only (no pull, no open)
	SURFERS_BUILD_CHANNEL=$(DEV_CHANNEL) $(APP)/src-tauri/scripts/build.sh release
	$(call check-bundle,$(DEV_BUNDLE))

# The app is signed in the staging copy, so the everyday ad-hoc build in target/release stays as is.
# SIGN_ID= picks the certificate, NOTARY_PROFILE= the saved notary sign-in (default surfers), NOTARIZE=0 skips Apple.
dmg: app ## Build the app, sign it with your Developer ID, notarize it and pack it in a .dmg for other Macs (this Mac's chip; UNIVERSAL=1 for every Mac)
	@rm -rf "$(APP)/src-tauri/target/dmg" "$(DMG)"
	@mkdir -p "$(APP)/src-tauri/target/dmg"
	ditto "$(APP_BUNDLE)" "$(APP)/src-tauri/target/dmg/Surfers.app"
	$(APP)/src-tauri/scripts/sign-macos.sh "$(APP)/src-tauri/target/dmg/Surfers.app"
	ln -s /Applications "$(APP)/src-tauri/target/dmg/Applications"
	hdiutil create -volname "Surfers" -srcfolder "$(APP)/src-tauri/target/dmg" -ov -format UDZO "$(DMG)" >/dev/null
	@rm -f "$(APP)/src-tauri/target/dmg/Applications"
	codesign --force --timestamp --sign "$${SIGN_ID:-Developer ID Application}" "$(DMG)"
	@if [ "$(NOTARIZE)" = 0 ]; then echo "Skipped notarizing (NOTARIZE=0): other Macs will warn before opening it."; \
	else $(APP)/src-tauri/scripts/notarize-macos.sh "$(DMG)" && xcrun stapler staple -q "$(APP)/src-tauri/target/dmg/Surfers.app"; fi
	@echo "Built: $(DMG)"

# The signed app stays in target/dmg (stapled too), which release packs as the update. Needs the update key (update-key.mjs).
release: ## Put out a new version from this Mac: make release VERSION=0.2.0 [NOTES="…"]. Usually GitHub does it (see docs/releasing.md)
	@VERSION="$(VERSION)" NOTES="$(NOTES)" bash scripts/release.sh

version: ## Set the version in the Mac, iPhone and server files: make version VERSION=0.2.0. Merging that to main starts a release
	@test -n "$(VERSION)" || { echo "Current: $$(node scripts/set-version.mjs). Set it with: make version VERSION=0.2.0"; exit 1; }
	@node scripts/set-version.mjs "$(VERSION)" && echo "Set to $(VERSION). Commit it as \"Release v$(VERSION)\" in a pull request; once it's merged, GitHub builds the release and asks you to approve it."

app-open: mac-tools dev-data ## Reopen Surfers Dev as built (its running agents keep going; FORCE=1 swaps at once and picks them up again)
	@test -d "$(DEV_BUNDLE)" || { echo "No $(DEV_NAME) built yet. Run: make app-dev"; exit 1; }
	@if [ "$(FORCE)" = "1" ]; then touch "$(DEV_DATA)/force-restart.flag"; fi
	@sh scripts/app-quit.sh "$(CURDIR)/$(DEV_BUNDLE)" "$(DEV_DATA)"
	open $(foreach v,$(TASK_ENV),--env $(v)) "$(DEV_BUNDLE)"
	@echo "Opened $(DEV_NAME). Its data: $(DEV_DATA). Server log: ~/Library/Logs/com.heysurfers.mac.$(DEV_CHANNEL)/sidecar.log"

app-stop: mac-tools ## Quit Surfers Dev and stop its background server (never the Surfers you use)
	@STOP_DAEMON=1 sh scripts/app-quit.sh "$(CURDIR)/$(DEV_BUNDLE)" "$(DEV_DATA)"

app-debug: mac-tools build dev-data ## Debug build of Surfers Dev in this terminal, with the server's output shown here
	OUT="$$(SURFERS_BUILD_CHANNEL=$(DEV_CHANNEL) $(APP)/src-tauri/scripts/build.sh debug)" && EXE="$$(echo "$$OUT" | tail -1)" && test -n "$$EXE" && STOP_DAEMON=1 sh scripts/app-quit.sh "$(CURDIR)/$(DEV_BUNDLE)" "$(DEV_DATA)" && $(TASK_ENV) "$$EXE"

# Demo data, once: a crew member with a small repo and one to chat with. Delete the folder to start over.
dev-data:
	@node $(APP)/scripts/dev-data.mjs "$(DEV_DATA)"

##@ Browser version (no Mac app)

# These use Surfers Dev's data too (channel.ts), so only one of them and Surfers Dev runs at a time. SURFERS_DATA_DIR and
# SURFERS_PORT run another one.
start: build dev-data ## Build, run, and open it in your browser
	cd $(APP) && $(TASK_ENV) SURFERS_OPEN=1 npm start

demo: build dev-data ## Same, on the fake engine (no API key, no agent calls)
	cd $(APP) && $(TASK_ENV) SURFERS_ENGINE=fake SURFERS_OPEN=1 npm start

dev: install dev-data ## Hot reload while coding the UI or server (browser on 5173)
	cd $(APP) && $(if $(TASK_COPY),$(TASK_ENV) SURFERS_PORT=$(DEV_PORT)) SURFERS_DEV_TOOLS=1 SURFERS_TOKEN=$(DEV_TOKEN) SURFERS_UI_URL=http://localhost:5173 npm run dev

##@ Relay server (accounts and devices, replaces Tailscale; see relay/README.md)

relay-dev: relay/node_modules/.installed relay/.dev.vars ## Run the relay on this computer (localhost:8787) with a test sign-in (APPROVAL=1: new devices wait to be allowed)
	cd relay && npx wrangler d1 migrations apply DB --local && npx wrangler dev --ip 127.0.0.1 --port 8787 --local-upstream 127.0.0.1:8787 --var DEVICE_APPROVAL:$(or $(APPROVAL),0)

relay-e2e: build ## Mac and a stand-in iPhone through the relay running from `make relay-dev` (needs Playwright)
	cd $(APP) && node test/relay-e2e.mjs

join-wait-e2e: build relay/node_modules/.installed ## Getting in without your other device: two computers and a relay of its own, with screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/join-wait-e2e.mjs

remote-accounts-e2e: build relay/node_modules/.installed ## Multiple accounts (Work & Personal): two servers, real relay, sign-in, Allow, switch back/forth, offline, old version & timeout (needs Playwright)
	cd $(APP) && node test/remote-accounts-e2e.mjs

profile-switch-e2e: build ## Switching between two accounts: same place, nothing of one in the other, fast switching, sends, offline, removal (needs Playwright)
	cd $(APP) && node test/profile-switch-e2e.mjs

relay-check: relay/node_modules/.installed ## Typecheck and test the relay
	cd relay && npm run typecheck && npm test

relay-deploy: relay/node_modules/.installed ## Put the relay live on Cloudflare (first time: see relay/README.md)
	cd relay && npx wrangler d1 migrations apply DB --remote && npx wrangler deploy

# zsh leaves a ~ after P= unexpanded, so expand a leading ~ here
P8_PATH := $(patsubst ~/%,$(HOME)/%,$(P8))
PUSH_KEY_USAGE := Usage: make relay-push-key P8=path/to/AuthKey_<KeyID>.p8 TEAM_ID=<Team ID> [KEY_ID=<Key ID>]

relay-push-key: relay/node_modules/.installed ## Give the live relay the app's APNs key, once: make relay-push-key P8="$HOME/Downloads/AuthKey_ABC123DEFG.p8" TEAM_ID=XYZ987WVUT
	@test -n "$(P8)" || { echo "$(PUSH_KEY_USAGE)"; exit 1; }
	@case "$(P8)$(TEAM_ID)" in *"<"*|*">"*) echo "Replace the <...> placeholders with the real values (the .p8 file's path and your Team ID)."; exit 1;; esac
	@test -f "$(P8_PATH)" || { echo "Can't find the key file: $(P8_PATH)"; echo "$(PUSH_KEY_USAGE)"; exit 1; }
	@test -n "$(TEAM_ID)" || { echo "TEAM_ID is missing (Apple Developer, Membership)"; exit 1; }
	@KID="$(KEY_ID)"; [ -n "$$KID" ] || KID=$$(basename "$(P8_PATH)" | sed -n 's/^AuthKey_\([A-Z0-9]*\)\.p8$$/\1/p'); \
	test -n "$$KID" || { echo "KEY_ID is missing and the file name doesn't say it"; exit 1; }; \
	cd relay && npx wrangler secret put APNS_KEY < "$(P8_PATH)" && printf %s "$$KID" | npx wrangler secret put APNS_KEY_ID && printf %s "$(TEAM_ID)" | npx wrangler secret put APNS_TEAM_ID

relay-github-app: relay/node_modules/.installed ## Give the live relay the Surfers GitHub App's webhook secret (it asks you to paste it)
	cd relay && npx wrangler secret put GITHUB_WEBHOOK_SECRET

relay-github-client: relay/node_modules/.installed ## Give the live relay the Surfers GitHub App's client secret (it asks you to paste it)
	cd relay && npx wrangler secret put GITHUB_CLIENT_SECRET

relay/node_modules/.installed: relay/package-lock.json
	cd relay && npm ci --no-audit --no-fund
	@touch $@

relay/.dev.vars:
	printf 'ALLOW_TEST_SIGN_IN=1\nADMIN_PASSWORD=admin\n' > $@

##@ Checks

# Everything side by side, one summary at the end (scripts/check.mjs). The browser tests are only the ones for the screens
# you changed; E2E=0 leaves them out.
check: install relay/node_modules/.installed ## Typecheck, tests, relay, design scale and the browser tests for what you changed, run once before pushing
	@node scripts/check.mjs

# Playwright comes with `npm ci`; its browsers are downloaded the first time (about a second when they're there already).
e2e-browsers: install
	@cd $(APP) && npx playwright install webkit chromium-headless-shell >/dev/null

e2e: e2e-browsers relay/node_modules/.installed ## Browser tests for the screens you changed, side by side (NAMES="pins side" picks some, ALL=1 runs every one, LIST=1 only says which)
	@cd $(APP) && node test/e2e-run.mjs --build $(NAMES) $(if $(ALL),--all) $(if $(LIST),--list) $(if $(FRESH),--fresh) $(ARGS)

style-check: ## Fail if styles.css uses a font size, radius or hex colour outside the design scale
	node scripts/style-scale-check.mjs

local-models-e2e: build ## Image models on this Mac on the fake engine: browse, install, pick for a project, image in chat (needs Playwright)
	cd $(APP) && node test/local-models-e2e.mjs

devices-e2e: build ## Sandboxes end to end: real Docker, screen, agents using it (needs Docker, Playwright)
	cd $(APP) && node test/computers-e2e.mjs

my-browser-e2e: build ## My browser (experimental): turn it on, give it to crew, open it, live pane (needs Chrome, Playwright; Chrome runs headless)
	cd $(APP) && node test/my-browser-e2e.mjs

offline-e2e: build ## Sandboxes stay listed as Offline when Docker or OrbStack is closed, with a stand-in docker (needs Playwright, no Docker)
	cd $(APP) && node test/sandbox-offline-e2e.mjs

screen-e2e: build ## A sandbox screen that dies: the pane stops retrying, Restart screen, Restart sandbox, in a test container of its own; BROWSER=chrome, IMAGE= (needs Docker, Playwright)
	cd $(APP) && node test/sandbox-screen-e2e.mjs

scroll-e2e: ## Sandbox scrolling and find-text on a real Chromium, no Docker (needs Xvfb, openbox, xdotool, scrot, Playwright)
	cd $(APP) && npx tsx test/scroll-e2e.ts

page-items-e2e: ## Sandbox read-page, click and fill by number, and waiting for pages, on a real Chrome via DevTools (no Docker or X; CHROME=path)
	cd $(APP) && npx tsx test/page-items-e2e.ts

chat-pin-e2e: build ## The chat stays at the newest line while replies stream in, unless you scroll away, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/chat-pin-e2e.mjs

group-squeeze-e2e: build ## A group's feed stays at the newest post when a thread panel opens or the window narrows, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/group-squeeze-e2e.mjs

tap-e2e: build ## Tapping a suggestion or a choice answers at once, waits two seconds with Undo and goes once: slow, offline, busy, reduced motion; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/tap-e2e.mjs

box-room-e2e: build ## The text in the message box is never squeezed by the buttons beside it: narrow windows, panels, long model names, files, larger text, idle and working, in crew and task chats, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/box-room-e2e.mjs

box-grow-e2e: build ## The message box grows and shrinks as one movement, every frame of it: typing, Shift+Return, paste, delete, send, files, drafts, Reduce motion, in crew, task and group chats, in WebKit; BROWSER=chrome for Chrome, TRACE=1 for every frame (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/box-grow-e2e.mjs

chat-send-e2e: build ## Sending from the end of a chat never moves it up, every way of sending, lead and task, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/chat-send-e2e.mjs

window-e2e: build ## Small window behaviours: dialogs open while accounts are slow and failed accounts are asked again, typing goes to the box of the column you clicked, a queued message shows once; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/window-e2e.mjs

live-reply-e2e: build ## Replies word by word on the fake engine: first words long before the end, the saved message takes the live bubble's place (same text, once, no jump), Stop mid-reply, two chats, a window opened mid-reply, a task chat, a long text folding before a tool call moves the chat 0 px; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/live-reply-e2e.mjs

review-e2e: build ## Review fixes of the speed sweep on a made-up long chat: a screen file that fails, rows that redraw, windowing, scroll bar, typing focus, group feeds; WebKit, BROWSER=chrome for Chrome; parts by name: make review-e2e PARTS="lazy rows" (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/review-e2e.mjs $(PARTS)

long-chat-scroll-e2e: build ## A 420-message chat scrolls exactly with the wheel past its newest part, up and down, and keeps your place, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/long-chat-scroll-e2e.mjs

chat-jump-e2e: build ## Jumps to old messages in a long chat land on them: ⌘K results, ⌘F, and Find in this chat from ⌘K, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/chat-jump-e2e.mjs

speed-e2e: build ## How fast a made-up 520-message chat feels: opening it, animations left running, idle frames, typing, typing while changes arrive; loose budgets, SPEED_STRICT=0 only prints; WebKit (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/speed-e2e.mjs

scale-e2e: build ## A made-up chat of 100,000 messages feels like one of 1,000: loading, opening, scrolling up, sending, a reply coming in, and the server's own answers; SIZES=1000,10000,100000, SCALE_STRICT=0 only prints; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/scale-e2e.mjs

chat-scroll-e2e: build ## The chat keeps your place while you read further up and tasks report back, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/chat-scroll-e2e.mjs

talk-while-e2e: build ## Write to a crew member while its long command runs: it answers, the command goes on in the strip over the box, and After this waits, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/talk-while-e2e.mjs

job-reports-e2e: build ## A background job's report joins the activity row and never looks like your message, and a running job is in the strip over the box, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/job-reports-e2e.mjs

wide-code-e2e: build ## A chat that ends on a long command shows all of it: the code block fits its bubble above the message box as the box grows and the window resizes, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/wide-code-e2e.mjs

panel-perf-e2e: build ## The column on the right slides in and out without dropped or skipped frames over a long chat, in WebKit; BROWSER=chrome for Chrome, TRACE=1 for every frame (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/panel-perf-e2e.mjs

choices-e2e: build ## Decision buttons and the Artifacts pill on the fake engine, with light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/choices-e2e.mjs

code-copy-e2e: build ## The copy button on code blocks in replies: hover, click, Copied, keyboard, light and dark screenshots in $$SHOTS; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && node test/code-copy-e2e.mjs

pdf-artifact-e2e: build ## PDFs a lead and a task make, shown as artifacts: pages draw, first-page card, zoom, page count, Download, centred icons, light and dark shots in $$SHOTS (needs Playwright; BROWSER=chrome for Chrome)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/pdf-artifact-e2e.mjs

md-artifact-e2e: build ## Markdown artifacts read as documents: heading ladder, coloured code, ruled table, task boxes, picture, in the panel, full screen and the card, light and dark shots in $$SHOTS (needs Playwright; BROWSER=chrome for Chrome)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/md-artifact-e2e.mjs

artifact-close-e2e: build ## Close and Esc from full screen really close a page, document, picture, PDF and App, what was docked comes back, and docking never reloads (needs Playwright; BROWSER=chrome for Chrome)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/artifact-close-e2e.mjs

artifact-window-e2e: build ## The artifact viewer (opens full screen on press, Dock to right, PiP, pinned notes, send, new version) on the fake engine, screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/artifact-window-e2e.mjs

pr-workspace-e2e: build ## The PR workspace beside a task (checks and a failed log, files from the copy with review comments, untrack, full screen) on the fake engine; BROWSER=chrome, screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/pr-workspace-e2e.mjs

pr-link-e2e: build ## Pull request links in chats: icon colours, the hover card and its 5 minute memory, click and right-click, one Merge on screen, in WebKit; BROWSER=chrome for Chrome; light and dark shots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/pr-link-e2e.mjs

find-e2e: build ## ⌘F find bar in the chat and in an HTML artifact on the fake engine, screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/find-e2e.mjs

thread-artifact-split-e2e: build ## Group and crew task threads promote to the left pane beside a split artifact on the fake engine, screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/thread-artifact-split-e2e.mjs

progress-e2e: build ## Progress notes fold away on the fake engine: never a bubble mid-turn, the live line, "Worked for … · 5 updates", lead and task, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/progress-e2e.mjs

plain-chat-e2e: build ## One crew, two chat shapes on the fake engine: a crew with no repo has a plain chat (one quiet line, the work's reply in the chat, nothing opens, no Work column), a crew with a repo has its tasks in the Work column, and an open task takes the chat's place (same pill and message box position, crew name, Back and Esc go back); in WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/plain-chat-e2e.mjs

lifecycle-e2e: build ## Ready with Fixed and left and the Next card, merging (stays Ready), picking it up again and Mark as resolved on the fake engine, with light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && node test/lifecycle-e2e.mjs


tooltips-e2e: build ## Fails if a tooltip is drawn behind the chat or anything else (needs Playwright)
	cd $(APP) && node test/tooltips-e2e.mjs

highlight-e2e: build ## The selected row's highlight sits exactly on its row right after Settings opens, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && node test/highlight-e2e.mjs

upload-e2e: ## Sandbox file uploads into web forms on a real Chromium, no Docker (Linux; needs Xvfb, openbox, xdotool, scrot, Playwright)
	cd $(APP) && npx tsx test/upload-e2e.ts

attach-e2e: build ## A pasted picture has its chip and ring within a frame, before its upload has gone anywhere, and the sent bubble draws it from the local copy at once; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/attach-e2e.mjs

drop-e2e: build ## Files dropped anywhere in the window attach to the message box, never open in place of the app; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && node test/drop-e2e.mjs

server-down-e2e: build ## The server stops under an open window: sending and AI & Usage say so clearly (never "Load failed") and recover when it is back, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/server-down-e2e.mjs

usage-e2e: build ## Usage in Details on the fake engine: no row before a turn, the lead's cost and page, the open task's, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/usage-e2e.mjs

usage-tab-e2e: build ## Settings, Usage on the fake engine: the Usage tab next to AI, Claude's limits card, a close warning, where the tokens went by crew member and task, icons centred; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/usage-tab-e2e.mjs

side-classic-e2e: build ## The sidebar's Classic look on the fake engine: pins and the latest chats as big rows with their last words, the rest behind one line, measured to the pixel, and the switch to Compact in Settings (light and dark shots; SHOTS=<dir> keeps them)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/side-classic-e2e.mjs

side-e2e: build ## The sidebar's Compact look, one line per chat, on the fake engine: one button in the top row, you, Search and New at the foot, Pinned, Crews, Projects and Apps with folds, one-line rows, a project's yellow mark that opens the task that waits, no tasks in the list, the pill for what needs you further down, ⌘\ closing and opening the sidebar, every sidebar icon centred from pixels; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/side-e2e.mjs

frost-e2e: build ## A page your crew makes takes shape behind frost and clears when it's ready, every frame on the fake engine: chat, task, a stopped turn, reduced motion; WebKit, BROWSER=chrome for Chrome, SHOTS=<dir> for pictures (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/frost-e2e.mjs

work-mark-e2e: build ## What an agent is doing, as a shape in its cat's fur, every frame on the fake engine: a lead turn, a task, reduced motion; WebKit, BROWSER=chrome for Chrome, SHOTS=<dir> for pictures (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/work-mark-e2e.mjs

talk-e2e: build ## Talk instead of type, with a stand-in for the Mac shell (no microphone is opened): live words, the second look, pause, cancel, sending, hold, switching chats, first-use lines, alignment (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/talk-e2e.mjs

grow-e2e: build ## What you press becomes what opens, every frame on the fake engine: an artifact out of its card and back, turned round halfway, menus out of their button, reduced motion; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/grow-e2e.mjs

places-e2e: build ## Moving between places on the fake engine, every frame: the open row's ground goes from row to row, a chat comes in from the side you went to, opening a task and coming back only fade the words, a task travels to its new section, reduced motion; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/places-e2e.mjs

work-e2e: build ## The Work column beside a project's chat on the fake engine: its place and sizes, needs you with its answers, ready, working and what is over behind one line, one black button, opening a task and three ways back, the changes in its place, Details, put away and after a restart, a narrow window, a crew member with no repo, icons centred; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/work-e2e.mjs

task-branch-e2e: build ## The tasks a message started, under the reply in a project's chat on the fake engine: where the line and mark sit, several on one line, nothing moves when a task changes, a press opens it and Esc and Back return to the same place, names in a reply, after a restart; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/task-branch-e2e.mjs

corners-e2e: build ## Every corner button on every screen sits as far from the side as from the top, no square hovers, and the sidebar closes completely, in WebKit; screenshots in $$SHOTS; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/corners-e2e.mjs

dropdowns-e2e: build ## A press on an open dropdown's own button closes it, for every dropdown on every screen, in WebKit; BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/dropdowns-e2e.mjs

control-scale-e2e: build ## Every button, icon button, chip and tab is S 28 or M 36 and round, side by side 8px apart, icons centred from pixels; tasks are rows in the Work column, never cards in the chat; WebKit, BROWSER=chrome for Chrome; shots in $SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/control-scale-e2e.mjs

accounts-e2e: build ## Several accounts of one app: adding, naming, limiting, renaming and removing one leaves the other alone; crew switches and access cards name the account; WebKit, BROWSER=chrome for Chrome; screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/accounts-e2e.mjs

settings-e2e: build ## Settings: every page's rows and controls line up to the half pixel, light and dark; old links open the right page; Check for updates asks again, for one AI and for all, and a failed check says so; WebKit, BROWSER=chrome for Chrome; screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/settings-e2e.mjs

updates-e2e: build ## The update card on the fake engine: one click, several, a failure and Try again, Later and Undo, an update a job waits on, the sidebar closed, Settings; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/updates-e2e.mjs

native-feel-e2e: build ## The window acts like a Mac app on the fake engine, on every main screen: a press leaves the keyboard in the message box and does nothing if you slide off, rows and menus open on the press, an open menu has the keyboard, lists are one Tab stop, page keys, the menu bar's items and ⌘W, tips, dragging a file out; WebKit, BROWSER=chrome for Chrome; screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/native-feel-e2e.mjs

pins-e2e: build ## Pinned chats in the sidebar on the fake engine: one click on the pin a row shows under the pointer, the Pinned block that stays put while the list scrolls, ⌘1 to ⌘9, ⌥⌘1 and ⌥⌘2 for Work and Details, pins first in ⌘K, rows the same width with and without a scroll bar, the pin centred from pixels; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/pins-e2e.mjs

icon-centre-e2e: build ## Every icon is exactly centred in its button or box, measured from pixels on 26 screens in light and dark (icons, icon buttons, badges, status marks, icon+text rows; within 0.5px); WebKit at 2x, BROWSER=chrome for Chrome; SHOTS=<dir> saves crops of any that are off, REPORT=<file> every measurement (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/icon-centre-e2e.mjs

handoff-wait-e2e: build ## A task's request waits while its lead's AI is out of usage: the waiting card in the task and the lead, then one tap runs the lead on another AI; WebKit, BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/handoff-wait-e2e.mjs

reactions-e2e: build ## An emoji instead of a reply: on the bubble's corner, clear of words and buttons, the promised reply under it, and your own from the … menu; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/reactions-e2e.mjs

spacing-e2e: build ## Room between messages (8, 12, 28), words on one left edge, the time clear of the buttons over it, and the system's font, in a crew chat and a task; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/spacing-e2e.mjs

message-buttons-e2e: build ## Copy, Quote and … beside every message: 8px off the bubble, level with its last line, nothing moves, long replies, narrow windows, menu and keyboard, in a crew chat, a task and a group thread; WebKit, BROWSER=chrome for Chrome (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/message-buttons-e2e.mjs

plus-menu-e2e: build ## The one-line message box: + holds only Attach and Run later (no usage ring, no Model row or plan limits), the model chip and its usage ring open the model menu, no plan usage at the bottom left, in a chat and a task, plain, close and limited plans; Chrome, BROWSER=webkit for WebKit (needs Playwright)
	cd $(APP) && node test/plus-menu-e2e.mjs

connect-e2e: build ## The Connect sheet on the fake engine: above Settings and New project, busy the moment Sign in is clicked, waiting, connected (closes by itself), errors with Try again, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/connect-e2e.mjs

ai-account-e2e: build ## Settings > AI on the fake engine: who each AI is signed in with, sign in again as another organization, Cancel, sign out, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/ai-account-e2e.mjs

third-party-e2e: build ## OpenCode, OpenRouter and Your own API on the fake engine: the Settings rows, OpenRouter's sign-in with OpenCode's download, Add endpoint (Test, failure, Add), free models, and the model picker's search, prices, stars and credit, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/third-party-e2e.mjs

quiet-lines-e2e: build ## Quieter chats on the fake engine: one line per pull request and per turn's data changes, older chats tidied the same way, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	@cd $(APP) && node test/quiet-lines-e2e.mjs

memory-e2e: build ## Memory on the fake engine: nothing about it in the chat (no line, row, gap or count), Recent changes with Edit and Undo, the word when a save fails, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	@cd $(APP) && node test/memory-e2e.mjs

setup-e2e: build ## First-run setup on the fake engine (SURFERS_SETUP=1): the one screen filled in from made-up repos, Start opens the crew working, the sidebar ring and its iPhone QR code, no AI yet, Skip, in WebKit; BROWSER=chrome for Chrome; light and dark screenshots in $$SHOTS (needs Playwright)
	cd $(APP) && npx playwright install webkit >/dev/null && node test/setup-e2e.mjs

##@ Timing

turn-timing: build ## How long Claude turns take to start: spawned, ready, first reply, from the Mac app's log (LOG= another log file)
	cd $(APP) && node dist/server/turn-timing.js $(LOG)


##@ iPhone app (ios/, its own Makefile: `make -C ios` lists everything)

ios-test: ## Run the iPhone app's tests on a simulator (SIM_ID=<udid> to pick one)
	$(MAKE) -C ios test

.PHONY: ios-check
ios-check: ## Test the iPhone app at the pushed commit and post the result on GitHub (a pull request that changes ios/ needs it to merge)
	@node scripts/ios-check.mjs

phone: ## Build, install and open the iPhone app on your iPhone (TEAM=<id> or ios/.team)
	$(MAKE) -C ios phone

##@ Other

icons: install ## Redraw every app icon (Mac, Windows, iPhone light/dark/tinted) from the logo with app/scripts/app-icon.ts (needs Playwright)
	cd $(APP) && npx tsx scripts/app-icon.ts all

icons-refresh: ## Make this Mac show the current icon: forget every other Surfers copy, clear icon caches, restart the Dock (KEEP=<app> to keep another copy)
	sh $(APP)/src-tauri/scripts/icon-refresh.sh "$${KEEP:-/Applications/Surfers.app}"

clean: ## Remove build output and installed packages
	rm -rf $(APP)/dist $(APP)/node_modules $(SIDECAR) $(APP)/src-tauri/target relay/node_modules relay/.wrangler

# Steps the commands above run for you. They still work on their own.

# Reinstall only when package-lock.json changes.
$(APP)/node_modules/.installed: $(APP)/package-lock.json
	@command -v node >/dev/null || { echo "Node is not installed. Get Node 22 or newer from nodejs.org"; exit 1; }
	cd $(APP) && npm ci
	@touch $@

install: $(APP)/node_modules/.installed

# Builds from source get developer mode (Settings, Developer) and a content-hashed buildId for daemon drain-swap.
build: install
	$(NPM) run build
	node scripts/build-id.mjs $(APP)/dist --dev-tools >/dev/null

typecheck: install
	$(NPM) run typecheck

test: install
	$(NPM) test

# The server as it ships inside the app: built files plus production packages only.
# The packages are reinstalled only when package-lock.json changes; the built files are copied every time.
sidecar: build $(SIDECAR)/node_modules/.installed
	find $(SIDECAR) -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
	cp -R $(APP)/dist/. $(SIDECAR)/
	cp $(APP)/package.json $(APP)/package-lock.json $(SIDECAR)/
	# Claude Code (300 MB) is left out: the app uses yours, or downloads it when you connect Claude with a key.
	rm -rf $(SIDECAR)/node_modules/@anthropic-ai/claude-agent-sdk-*/

$(SIDECAR)/node_modules/.installed: $(APP)/package-lock.json
	rm -rf $(SIDECAR)
	mkdir -p $(SIDECAR)
	cp $(APP)/package.json $(APP)/package-lock.json $(SIDECAR)/
	cd $(SIDECAR) && npm ci --omit=dev --no-bin-links --ignore-scripts --no-audit --no-fund
	@touch $@

$(WHISPER): scripts/fetch-whisper.sh
	sh scripts/fetch-whisper.sh $(APP)/src-tauri/binaries

$(APP)/src-tauri/binaries/node-aarch64-apple-darwin:
	sh scripts/fetch-node.sh $(NODE_VERSION) arm64 $@

$(APP)/src-tauri/binaries/node-x86_64-apple-darwin:
	sh scripts/fetch-node.sh $(NODE_VERSION) x64 $@

$(APP)/src-tauri/binaries/node-universal-apple-darwin: $(APP)/src-tauri/binaries/node-aarch64-apple-darwin $(APP)/src-tauri/binaries/node-x86_64-apple-darwin
	lipo -create -output $@ $^

mac-tools:
	@[ "$$(uname)" = Darwin ] || { echo "The Mac app builds on macOS only. Use make start elsewhere."; exit 1; }
	@xcode-select -p >/dev/null 2>&1 || { echo "Xcode command line tools are missing. Run: xcode-select --install"; exit 1; }
	@command -v cargo >/dev/null || { echo "Rust is missing. Install it from https://rustup.rs, then open a new terminal"; exit 1; }
