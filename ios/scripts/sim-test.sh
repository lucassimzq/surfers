#!/bin/bash
# Runs `xcodebuild test` on a simulator that is known to be healthy, and always shuts it down afterwards.
# Usage: scripts/sim-test.sh <extra xcodebuild args...>   (from ios/; make test calls it)
#
# Why: a simulator whose system data went bad (killed while booting, or shut down by one run while another was
# booting it) crash-loops iOS's wallpaper process, PosterBoard. launchd restarts it every couple of minutes for as
# long as the simulator runs, and macOS shows a "PosterBoard quit unexpectedly" report each time. One such simulator
# left running made about 2,800 of them in a week. So:
#   - By default the tests get their own simulator, "Surfers test (iOS <version>)", made on first use from the newest
#     runtime and the same iPhone model as the newest iPhone simulator there. Nobody else boots it.
#   - Before the tests, it boots and checks that PosterBoard and SpringBoard stay up. If they crash, it wipes the
#     simulator (simctl erase) and boots it again. A SIM_ID you pick is never wiped; it only gets a warning.
#   - One run at a time per simulator (a lock), so a second run can't shut it down mid-boot.
#   - It shuts the simulator down when the run ends: pass, fail, Ctrl-C or kill. (A SIM_ID that was already running
#     when the run started is left running.) Simulators left on for hours also stop the Mac's speakers.
set -u

lock_dir=/tmp/surfers-ios-sim-locks
own=0

if [ -z "${SIM_ID:-}" ]; then
	own=1
	# The newest iPhone simulator, as make test always picked: simctl lists runtimes oldest first, and Xcode 27 would
	# not run tests on older ones (17.5 was refused, 26.5 hung at launch).
	read -r runtime devtype version < <(xcrun simctl list devices available -j | python3 -I -c '
import json, sys
best = None
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime:
        continue
    version = tuple(int(p) for p in runtime.rsplit(".iOS-", 1)[1].split("-"))
    for d in devices:
        if d["name"].startswith("iPhone") and (best is None or version >= best[0]):
            best = (version, runtime, d["deviceTypeIdentifier"])
if best:
    print(best[1], best[2], ".".join(map(str, best[0])))
')
	if [ -z "${runtime:-}" ]; then
		echo "sim-test: no iPhone simulator found. Install an iOS simulator runtime in Xcode, Settings, Components." >&2
		exit 1
	fi
	name="Surfers test (iOS $version)"
	SIM_ID=$(xcrun simctl list devices available | grep -F "    $name (" | head -1 | grep -oE '[0-9A-F-]{36}')
	if [ -z "$SIM_ID" ]; then
		SIM_ID=$(xcrun simctl create "$name" "$devtype" "$runtime") || exit 1
		echo "sim-test: made the test simulator $name ($SIM_ID)."
	fi
	export SIM_ID
fi

# One run at a time on this simulator. lockf runs this script again holding the lock.
if [ -z "${SURFERS_SIM_LOCKED:-}" ]; then
	mkdir -p "$lock_dir"
	SURFERS_SIM_LOCKED=1 SURFERS_SIM_OWN=$own exec lockf -t 3600 "$lock_dir/$SIM_ID.lock" "$0" "$@"
fi
own=${SURFERS_SIM_OWN:-0}

booted() { xcrun simctl list devices booted | grep -q "$SIM_ID"; }

# PosterBoard or SpringBoard that crashed shows a nonzero last exit status (like -5) or no pid in launchd's list.
# Watch for a while: the bad data makes PosterBoard crash within seconds of starting, and again on each restart.
healthy() {
	local i line
	for i in 1 2 3 4 5 6 7 8 9 10; do
		sleep 2
		for job in com.apple.SpringBoard com.apple.PosterBoard; do
			line=$(xcrun simctl spawn "$SIM_ID" launchctl list 2>/dev/null | awk -v j="$job" '$3 == j')
			[ -z "$line" ] && continue # not started yet, or not on this iOS
			if [ "$(echo "$line" | awk '{print $2}')" != 0 ]; then
				echo "sim-test: $job crashed on simulator $SIM_ID ($line)." >&2
				return 1
			fi
		done
	done
	return 0
}

boot() {
	xcrun simctl boot "$SIM_ID" 2>/dev/null
	xcrun simctl bootstatus "$SIM_ID" >/dev/null
}

was_booted=0
booted && was_booted=1

shutdown_after() {
	if [ "$own" = 1 ] || [ "$was_booted" = 0 ]; then
		xcrun simctl shutdown "$SIM_ID" 2>/dev/null
	fi
}
trap shutdown_after EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

if [ "$own" = 1 ] && [ "$was_booted" = 1 ]; then
	# Left running by a run that was killed. Start it fresh.
	xcrun simctl shutdown "$SIM_ID" 2>/dev/null
fi
if ! booted; then
	boot
	if ! healthy; then
		if [ "$own" = 1 ]; then
			echo "sim-test: wiping the test simulator and booting it again." >&2
			xcrun simctl shutdown "$SIM_ID" 2>/dev/null
			xcrun simctl erase "$SIM_ID" || exit 1
			boot
			healthy || echo "sim-test: it still crashes after a wipe; running the tests anyway." >&2
		else
			echo "sim-test: SIM_ID $SIM_ID has bad system data. Wipe it with: xcrun simctl erase $SIM_ID (or leave out SIM_ID to use the test simulator)." >&2
		fi
	fi
fi

xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination "platform=iOS Simulator,id=$SIM_ID" "$@" test CODE_SIGNING_ALLOWED=NO
