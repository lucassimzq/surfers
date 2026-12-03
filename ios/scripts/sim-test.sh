#!/bin/bash
# Runs `xcodebuild test` (or `SIM_ACTION=test-without-building`) on a simulator.
# Usage: scripts/sim-test.sh <extra xcodebuild args...>   (from ios/; make test / make test-only calls it)
#
# On a local Mac: a simulator whose system data went bad (killed while booting, or shut down by one run while another
# was booting it) crash-loops iOS's wallpaper process, PosterBoard. launchd restarts it every couple of minutes for as
# long as the simulator runs, and macOS shows a "PosterBoard quit unexpectedly" report each time. One such simulator
# left running made about 2,800 of them in a week. So locally:
#   - By default the tests get their own simulator, "Surfers test (iOS <version>)", made on first use from the newest
#     runtime and the same iPhone model as the newest iPhone simulator there. Nobody else boots it.
#   - Before the tests, it boots (with a timeout) and checks that PosterBoard and SpringBoard stay up. If they crash,
#     it wipes the simulator (simctl erase) and boots it again. A SIM_ID you pick is never wiped; it only gets a warning.
#   - One run at a time per simulator (a lock), so a second run can't shut it down mid-boot.
#   - It shuts the simulator down when the run ends: pass, fail, Ctrl-C or kill. (A SIM_ID that was already running
#     when the run started is left running.) Simulators left on for hours also stop the Mac's speakers.
#
# On CI (CI=true/1, unless SURFERS_SIM_LOCAL=1): the VM is ephemeral, single-job and has no speakers. Creating a brand-
# new simulator and waiting indefinitely on bootstatus + PosterBoard polling cost 6-9+ minutes (and could hang until the
# job timeout) on GitHub's Intel runners. Instead CI reuses an existing pre-installed iPhone simulator on the newest
# runtime, skips the lock / PosterBoard check / shutdown, and bounds bootstatus so a stalled boot never hangs the job.
set -u

action=${SIM_ACTION:-test}
ci=0
if [ "${SURFERS_SIM_LOCAL:-}" != 1 ] && { [ "${CI:-}" = true ] || [ "${CI:-}" = 1 ]; }; then
	ci=1
fi

run_with_timeout() {
	local secs="$1"; shift
	python3 -I -c '
import signal, subprocess, sys
secs = float(sys.argv[1])
p = subprocess.Popen(sys.argv[2:])
def stop(sig, _):
    p.terminate()
    sys.exit(128 + sig)
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    sys.exit(p.wait(timeout=secs))
except subprocess.TimeoutExpired:
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
    sys.exit(124)
' "$secs" "$@"
}

if [ "$ci" = 1 ]; then
	if [ -z "${SIM_ID:-}" ]; then
		read -r SIM_ID version sim_name < <(xcrun simctl list devices available -j | python3 -I -c '
import json, sys
best_ver = None
candidates = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime:
        continue
    version = tuple(int(p) for p in runtime.rsplit(".iOS-", 1)[1].split("-"))
    iphones = [d for d in devices if d.get("isAvailable", True) and d["name"].startswith("iPhone")]
    if not iphones:
        continue
    if best_ver is None or version > best_ver:
        best_ver = version
        candidates = iphones
if candidates:
    # Prefer an already-booted simulator, then a lighter non-Pro model (faster software rendering on Intel CI).
    def rank(d):
        n = d["name"]
        booted = 0 if d.get("state") == "Booted" else 1
        light = 0 if ("SE" in n or "16e" in n or "17e" in n) else (1 if ("Pro" not in n and "Max" not in n and "Plus" not in n) else 2)
        return (booted, light, n)
    pick = sorted(candidates, key=rank)[0]
    print(pick["udid"], ".".join(map(str, best_ver)), pick["name"])
')
		if [ -z "${SIM_ID:-}" ]; then
			echo "sim-test: no available iPhone simulator found." >&2
			exit 1
		fi
		echo "sim-test: CI using existing simulator $sim_name (iOS $version) ($SIM_ID)."
	else
		echo "sim-test: CI using SIM_ID=$SIM_ID."
	fi

	boot_timeout=${SIM_BOOT_TIMEOUT:-240}
	if ! xcrun simctl list devices booted | grep -q "$SIM_ID"; then
		echo "sim-test: booting simulator $SIM_ID (timeout ${boot_timeout}s)..."
		boot_start=$(date +%s)
		xcrun simctl boot "$SIM_ID" 2>/dev/null || true
		if run_with_timeout "$boot_timeout" xcrun simctl bootstatus "$SIM_ID"; then
			echo "sim-test: simulator booted in $(( $(date +%s) - boot_start ))s."
		else
			echo "sim-test: bootstatus did not finish within ${boot_timeout}s; continuing to xcodebuild." >&2
		fi
	fi

	exec xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination "platform=iOS Simulator,id=$SIM_ID" "$@" "$action" CODE_SIGNING_ALLOWED=NO
fi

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
	local boot_timeout=${SIM_BOOT_TIMEOUT:-180}
	xcrun simctl boot "$SIM_ID" 2>/dev/null || true
	if ! run_with_timeout "$boot_timeout" xcrun simctl bootstatus "$SIM_ID" >/dev/null; then
		echo "sim-test: simulator $SIM_ID did not finish booting within ${boot_timeout}s." >&2
		return 1
	fi
	return 0
}

was_booted=0
booted && was_booted=1

shutdown_after() {
	if [ "$own" = 1 ] || [ "$was_booted" = 0 ]; then
		run_with_timeout 30 xcrun simctl shutdown "$SIM_ID" 2>/dev/null || true
	fi
}
trap shutdown_after EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

if [ "$own" = 1 ] && [ "$was_booted" = 1 ]; then
	# Left running by a run that was killed. Start it fresh.
	run_with_timeout 30 xcrun simctl shutdown "$SIM_ID" 2>/dev/null || true
fi
if ! booted; then
	if ! boot || ! healthy; then
		if [ "$own" = 1 ]; then
			echo "sim-test: wiping the test simulator and booting it again." >&2
			run_with_timeout 30 xcrun simctl shutdown "$SIM_ID" 2>/dev/null || true
			xcrun simctl erase "$SIM_ID" || exit 1
			boot && healthy || echo "sim-test: it still did not settle after a wipe; running the tests anyway." >&2
		else
			echo "sim-test: SIM_ID $SIM_ID has bad system data. Wipe it with: xcrun simctl erase $SIM_ID (or leave out SIM_ID to use the test simulator)." >&2
		fi
	fi
fi

xcodebuild -project Surfers.xcodeproj -scheme Surfers -destination "platform=iOS Simulator,id=$SIM_ID" "$@" "$action" CODE_SIGNING_ALLOWED=NO
