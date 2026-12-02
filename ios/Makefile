# One command each. `make dev` is the one you want.
# The iPhone simulator on the newest runtime, by id. simctl lists runtimes oldest first, and Xcode 27 would not run
# tests on older ones (17.5 was refused, 26.5 hung at launch), so take the last one. Override with SIM_ID=<udid>. No parentheses in the patterns: make would read them as the end of $(shell).
SIM_ID ?= $(shell xcrun simctl list devices available 2>/dev/null | grep -E '^ +iPhone ' | tail -1 | grep -oE '[0-9A-F-]{36}')

# Your iPhone, for `make phone`: the first one plugged in or on the same Wi-Fi. Override with PHONE_ID=<udid>.
PHONE_ID ?= $(shell xcrun devicectl list devices 2>/dev/null | grep -E 'available.*iPhone.*physical' | head -1 | grep -oE '[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{40}')
# Your Apple signing team, for `make phone`: TEAM=<id>, or the id alone in a file named .team (not committed).
TEAM ?= $(shell cat .team 2>/dev/null)
BUNDLE_ID = com.heysurfers.ios

.PHONY: help dev project build test phone icon clean

help: ## Show this list
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-9s %s\n", $$1, $$2}'

dev: project ## Make the Xcode project and open it. Pick your iPhone at the top, then press Run
	open Surfers.xcodeproj

project: ## Make the Xcode project from project.yml (installs XcodeGen with Homebrew the first time)
	@command -v xcodegen >/dev/null || brew install xcodegen
	xcodegen generate

build: project ## Build for the simulator, without opening Xcode
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination 'generic/platform=iOS Simulator' -quiet build CODE_SIGNING_ALLOWED=NO

# Shuts the simulator down afterwards (pass or fail) if the test run booted it: simulators left running for hours
# can stop the Mac's speakers until coreaudiod restarts.
# TEST_FLAGS: CI passes -resultBundlePath <path> to keep the results, so failures can be listed afterwards.
TEST_FLAGS ?= -quiet
test: project ## Run the tests on a simulator
	@was=$$(xcrun simctl list devices booted | grep -c '$(SIM_ID)'); \
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination 'platform=iOS Simulator,id=$(SIM_ID)' $(TEST_FLAGS) test CODE_SIGNING_ALLOWED=NO; \
	code=$$?; \
	if [ "$$was" = 0 ]; then xcrun simctl shutdown '$(SIM_ID)' 2>/dev/null; fi; \
	exit $$code

# Optimized, because the unoptimized build was 2 to 5 times slower at taking the Mac's updates and felt choppy while
# bots worked (2026-11-27). Still the Debug configuration, so signing, the APNs sandbox and the bundle stay as they
# were: only the compiler's optimization is turned on. Running from Xcode (`make dev`) stays unoptimized, for debugging.
PHONE_SPEED = SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule GCC_OPTIMIZATION_LEVEL=s

phone: ## Build, install and open the app on your iPhone. Needs TEAM=<id> or a .team file
	@test -n "$(TEAM)" || { echo "No signing team. Run make phone TEAM=<your team id>, or put the id in a file named .team. Find it in Xcode > Settings > Accounts."; exit 1; }
	@test -n "$(PHONE_ID)" || { echo "No iPhone found. Plug it in with a cable or join the same Wi-Fi, unlock it, tap Trust, and turn on Settings > Privacy & Security > Developer Mode."; exit 1; }
	@$(MAKE) --no-print-directory project
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -configuration Debug -destination 'platform=iOS,id=$(PHONE_ID)' -derivedDataPath build -allowProvisioningUpdates DEVELOPMENT_TEAM=$(TEAM) CODE_SIGN_STYLE=Automatic $(PHONE_SPEED) -quiet build
	xcrun devicectl device install app --device $(PHONE_ID) build/Build/Products/Debug-iphoneos/Surfers.app
	@xcrun devicectl device process launch --device $(PHONE_ID) $(BUNDLE_ID) >/dev/null 2>&1 && echo "Open on your iPhone." || { echo "Installed, but the iPhone would not open it. Unlock it and tap Surfers. If it says the developer is not trusted: Settings > General > VPN & Device Management, trust your developer app."; exit 1; }

icon: ## Redraw the app icon (black and white Surfers cat, light and dark) with the Mac repo's app/scripts/app-icon.ts (needs Playwright)
	cd ../app && npm ci --silent && npx tsx scripts/app-icon.ts ios $(CURDIR)/Sources/Assets.xcassets/AppIcon.appiconset/icon-1024.png
	cd ../app && npx tsx scripts/app-icon.ts ios $(CURDIR)/Sources/Assets.xcassets/AppIcon.appiconset/icon-1024-dark.png dark

clean: ## Remove the generated project and build output
	rm -rf Surfers.xcodeproj Support/Info.plist Support/NotifyExtension-Info.plist build
