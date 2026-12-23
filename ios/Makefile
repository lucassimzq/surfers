# One command each. `make dev` is the one you want.
# make test runs on its own simulator, "Surfers test (iOS <newest>)", made on first use (see scripts/sim-test.sh).
# Override with SIM_ID=<udid>.
export SIM_ID

# Your iPhone, for `make phone`: the first one plugged in or on the same Wi-Fi. Override with PHONE_ID=<udid>.
PHONE_ID ?= $(shell xcrun devicectl list devices 2>/dev/null | grep -E 'available.*iPhone.*physical' | head -1 | grep -oE '[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{40}')
# Your Apple signing team, for `make phone`: TEAM=<id>, or the id alone in a file named .team (not committed).
TEAM ?= $(shell cat .team 2>/dev/null)
BUNDLE_ID = com.heysurfers.ios

HOST_ARCH := $(shell uname -m)
DERIVED_DATA ?=
DERIVED_DATA_FLAGS := $(if $(DERIVED_DATA),-derivedDataPath "$(DERIVED_DATA)")
BUILD_FLAGS ?= -quiet
TEST_FLAGS ?= -quiet
# A failed test gets one more try, so a timing slip isn't a failure; a real break fails twice.
RETRY := -retry-tests-on-failure -test-iterations 2

.PHONY: help dev project build build-tests test test-only phone icon clean

help: ## Show this list
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

dev: project ## Make the Xcode project and open it. Pick your iPhone at the top, then press Run
	open Surfers.xcodeproj

project: ## Make the Xcode project from project.yml (installs XcodeGen with Homebrew the first time)
	@command -v xcodegen >/dev/null || brew install xcodegen
	xcodegen generate

build: project ## Build for the simulator, without opening Xcode
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination 'generic/platform=iOS Simulator' $(DERIVED_DATA_FLAGS) ARCHS=$(HOST_ARCH) ONLY_ACTIVE_ARCH=YES $(BUILD_FLAGS) build CODE_SIGNING_ALLOWED=NO

build-tests: project ## Build the app and tests once for the simulator (without booting one)
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination 'generic/platform=iOS Simulator' $(DERIVED_DATA_FLAGS) ARCHS=$(HOST_ARCH) ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO $(BUILD_FLAGS) build-for-testing CODE_SIGNING_ALLOWED=NO

# scripts/sim-test.sh checks the simulator first (a broken one crash-loops PosterBoard and fills the Mac with crash
# reports; the test simulator gets wiped then), runs one test run at a time on it, and shuts it down afterwards even
# when stopped: simulators left running for hours can also stop the Mac's speakers until coreaudiod restarts.
# TEST_FLAGS: CI passes -resultBundlePath <path> to keep the results, so failures can be listed afterwards.
test: project ## Run the tests on the test simulator (SIM_ID=<udid> for another)
	@scripts/sim-test.sh $(DERIVED_DATA_FLAGS) $(RETRY) $(TEST_FLAGS)

test-only: ## Run already-built tests on the simulator (after `make build-tests`)
	@SIM_ACTION=test-without-building scripts/sim-test.sh $(DERIVED_DATA_FLAGS) $(RETRY) $(TEST_FLAGS)

# Optimized, because the unoptimized build was 2 to 5 times slower at taking the Mac's updates and felt choppy while
# bots worked (2026-11-27). Still the Debug configuration, so signing, the APNs sandbox and the bundle stay as they
# were: only the compiler's optimization is turned on. Running from Xcode (`make dev`) stays unoptimized, for debugging.
PHONE_SPEED = SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule GCC_OPTIMIZATION_LEVEL=s
# Every install gets a newer build number (the time). With the same number each time, iOS keeps the app icon it saved
# first and goes on showing an old one on the notification badge and the Home Screen.
PHONE_BUILD := $(shell date +%Y%m%d%H%M)

phone: ## Build, install and open the app on your iPhone. Needs TEAM=<id> or a .team file
	@test -n "$(TEAM)" || { echo "No signing team. Run make phone TEAM=<your team id>, or put the id in a file named .team. Find it in Xcode > Settings > Accounts."; exit 1; }
	@test -n "$(PHONE_ID)" || { echo "No iPhone found. Plug it in with a cable or join the same Wi-Fi, unlock it, tap Trust, and turn on Settings > Privacy & Security > Developer Mode."; exit 1; }
	@$(MAKE) --no-print-directory project
	xcodebuild -project Surfers.xcodeproj -scheme Surfers -configuration Debug -destination 'platform=iOS,id=$(PHONE_ID)' -derivedDataPath build -allowProvisioningUpdates DEVELOPMENT_TEAM=$(TEAM) CODE_SIGN_STYLE=Automatic CURRENT_PROJECT_VERSION=$(PHONE_BUILD) $(PHONE_SPEED) -quiet build
	xcrun devicectl device install app --device $(PHONE_ID) build/Build/Products/Debug-iphoneos/Surfers.app
	@xcrun devicectl device process launch --device $(PHONE_ID) $(BUNDLE_ID) >/dev/null 2>&1 && echo "Open on your iPhone." || { echo "Installed, but the iPhone would not open it. Unlock it and tap Surfers. If it says the developer is not trusted: Settings > General > VPN & Device Management, trust your developer app."; exit 1; }

icon: ## Redraw the app icon (black and white Surfers cat: light, dark and tinted) with app/scripts/app-icon.ts (needs Playwright)
	cd ../app && npm ci --silent && npx tsx scripts/app-icon.ts ios $(CURDIR)/Sources/Assets.xcassets/AppIcon.appiconset

clean: ## Remove the generated project and build output
	rm -rf Surfers.xcodeproj Support/Info.plist Support/NotifyExtension-Info.plist Support/ShareExtension-Info.plist Support/WidgetExtension-Info.plist build
