# Checks and releases

## On every pull request

`.github/workflows/ci.yml` runs on every pull request and every push to main. On a pull request it runs what the change can
affect; on main it runs everything, every time. Which is which is decided by `scripts/ci-plan.mjs` from the changed files:

| Job | Runs on | On a pull request | What |
| --- | --- | --- | --- |
| App tests (2 parts) | Linux | always | every unit test in `app/` that doesn't need a Mac |
| App | Linux | always | typecheck and build of `app/` |
| App on Windows (3 parts) | Windows | always | the build, and every unit test. Tests that only make sense on a Mac skip there |
| Relay | Linux | always | typecheck, tests, and a dry-run bundle of the Worker |
| App tests on a Mac | macOS | code only a Mac can check: the Keychain, Codex's sandbox, the privacy rules, Mac programs, the shell's scripts, and any server line that names the Mac | the test files in `MAC_TESTS`. On main, every test |
| Mac shell | macOS | `app/src-tauri/**`, and the `Makefile` unless only browser tests changed in it | `cargo clippy`, then `make app` with its bundle checks |
| Windows shell | Windows | the same, or a manual run (`gh workflow run ci.yml --ref <branch>`) | `cargo clippy`, then the NSIS installer (`node app/src-tauri/scripts/build-windows.mjs`), then installs and starts it and fails on Mac-only words in the window (`scripts/windows-smoke.mjs`). The unsigned installer stays on the run for a week as **Surfers-windows-installer**, to try on a PC |
| Sandbox image | Linux | Dockerfile, server and shared code | `docker build` of `scripts/Dockerfile.node`, no push |
| **CI ok** | Linux | always | passes when every job the plan asked for passed and, when `ios/**` changed, the newest commit has a pass from `make ios-check` (below) |

Changed packages, test settings, `ci.yml`, the plan itself, or a file the plan has no rule for run everything. The run's
page says why each extra job ran. A test that only runs on a Mac goes in `MAC_TESTS`; a unit test fails if it isn't there.

Require only **CI ok** on main (see setup below). A job that was skipped passes only when the plan left it out, so a
mistake in a condition turns it red instead of green. On main nothing may be skipped, and a release needs that to pass.

What a pull request can miss until it is on main: a break only a Mac shows in code the plan doesn't count as Mac code, and
a problem in the packed Windows app (its installer, or Mac-only words in its window) from a change outside `app/src-tauri/`.

**After CI** (`ci-after.yml`, `scripts/ci-after.mjs`) looks at each run that ended:

- A job GitHub never found a machine for starts again by itself, up to four tries in all.
- When main fails, the pull request that brought the fail in gets a comment, and one issue, **Main is failing**, opens for
  the owner. The next merges are only blamed for something new. The issue closes by itself when main passes.

On your Mac the same checks are `make check` and `make app`. `make check` also runs the browser tests for the screens you changed; every browser test runs each night on GitHub (`browser-tests.yml`), not on pull requests.

## The iPhone app is tested on a Mac of ours

GitHub's Apple-chip Macs are often all taken, so a pull request that changes `ios/` is tested on your Mac instead:

```sh
make ios-check     # after pushing; about as long as make ios-test
```

It builds the app, runs its tests on the test simulator and posts **iPhone tests (Mac)** on that commit with your GitHub
sign-in (`gh`). **CI ok** needs that pass on the pull request's newest commit, so a new push needs a new run.

- It refuses when there are uncommitted changes, when the commit isn't the newest one pushed, or when either stops
  being true while it tests. A build or simulator problem on the Mac posts nothing.
- A commit that has a pass isn't tested again. Checks from several tasks on one Mac take turns.
- A failed test gets a second try. Tests listed in `app/test/known-bad.mjs` don't fail it.
- **CI ok** waits up to 30 minutes for the result, then goes red and says what to run. A result that comes later
  starts it again by itself (`ios-result.yml`). The newest result counts, so a later fail takes a pass back.
- A Release pull request changes the iPhone app's version, so it needs a run too.

It tests the branch as pushed, not merged with main; `ios-tests.yml` runs the full tests on main after each merge that
touches `ios/`, and every night, as a report.

**iPhone (build; report only)** (`ios-build.yml`) still compiles the app on GitHub, and can't block a merge. Red means
the code doesn't compile on GitHub's older Xcode: read it. Cancelled after 15 minutes means no Mac was free, and says
nothing about the code.

### Pull requests from outside

A result only counts from someone who can write to this repo, so an outside pull request can't pass itself. You run it,
and that runs their code on your Mac with your account, so read all of it first: `ios/` (also `Makefile`,
`project.yml` and `scripts/`, which run while building), `scripts/`, the root `Makefile`, `app/test/known-bad.mjs` and
`.github/`. A change to `.github/workflows`, `scripts/ios-gate.mjs` or `scripts/ci-plan.mjs` can switch the gate off for that pull request, so don't
merge one you don't understand. Then:

```sh
gh pr checkout 151 && make ios-check
```

## Putting out a release

1. Ask an agent for "release 0.2.0", or run `make version VERSION=0.2.0` yourself. That sets the version in the
   Mac app, `app/package.json`, Cargo and the iPhone app. Write what's new in plain words in
   `docs/releases/0.2.0.md`. Open a pull request named **Release v0.2.0** and merge it once CI is green.
2. CI runs again on main. When it passes, **Release** (`.github/workflows/release.yml`) sees that the merge changed
   the version (ordinary merges never release) and that it has no tag yet, and waits for you: GitHub shows **Review deployments** on the run and sends you a notice. Approve it.
3. It builds the universal app (Apple chips and Intel), signs it with the Developer ID, notarizes and staples it,
   signs the update archive, tags `v0.2.0` and makes a **draft** release with the `.dmg`, the `.app.tar.gz`,
   `latest.json` and `SHA256SUMS.txt`. Notes come from `docs/releases/<version>.md`, or from the merged
   pull requests when there is none.
4. Open the draft, read the notes, press **Publish**. Installed apps see it within an hour (or at once with Check
   now), the download links serve the new installers, and **Sandbox image** pushes `surfers-node` `:0.2.0` and `:latest`.

Every release also carries `Surfers-mac.dmg` and `Surfers-windows-setup.exe`, copies under names that never change,
so the website links `https://github.com/lucassimzq/surfers/releases/latest/download/Surfers-mac.dmg` (and the
`.exe`) once and always serves the newest published version.

The same run also builds the Windows installer (`Surfers_0.2.0_x64-setup.exe`) on a Windows machine, signs it with
the update key and adds it to the draft and to `latest.json` (as `windows-x86_64`), so Windows PCs update from it.
The installer is not code signed during the beta (a choice, to keep it free of cost and setup): Windows SmartScreen
shows "Windows protected your PC" on install, and people get past it with **More info**, then **Run anyway**. Say so
next to the download link. Updates are still checked against the update key, so an installed app only takes updates
from this repo's releases. To sign later, add the certificate's signing step to the **Windows installer** job in
`release.yml`.

A failed run can be retried from Actions, Release, Run workflow. A release that's out can't be taken back from
installed apps: fix it with the next version (0.2.1). Turn a bad release back into a draft so new downloads skip it.

Your own daily Surfers is a release too: it takes the update like everyone's. What is merged but not released yet runs in
Surfers Dev (`make app-dev`), which has its own data.

`make release VERSION=0.2.0` still works from your Mac with the Keychain's keys, if GitHub is ever not an option.

Relay changes deploy on their own: `.github/workflows/deploy-relay.yml` runs the relay tests, the D1 migrations and
`wrangler deploy` when a change to `relay/` lands on main. Migrations go first, so keep them additive.

## One-time setup (the owner)

### Secrets for releases

Settings, Environments, New environment **release**. Turn on **Required reviewers** (yourself) and limit it to the
`main` branch. Add these environment secrets:

| Secret | Where it comes from |
| --- | --- |
| `MAC_CERT_P12` | Keychain Access, My Certificates, *Developer ID Application: …*, Export as .p12 with a password. Then `base64 -i cert.p12 \| pbcopy` and paste. |
| `MAC_CERT_PASSWORD` | The password you gave the .p12 |
| `ASC_KEY_P8` | App Store Connect, Users and Access, Integrations, Team Keys, new key with the **Developer** role. Paste the whole `.p8` file. |
| `ASC_KEY_ID` | That key's Key ID |
| `ASC_ISSUER_ID` | The Issuer ID on the same page |
| `UPDATE_KEY` | `node app/src-tauri/scripts/update-key.mjs export` on your Mac |

The Developer ID also signs another project, so keep these only in the environment (not repository secrets),
where they need your approval and never reach pull requests or forks.

### Relay deploys

Environment **relay** (no reviewers needed) with `CLOUDFLARE_API_TOKEN` (Cloudflare, My Profile, API Tokens,
template *Edit Cloudflare Workers*, plus D1 Edit) and `CLOUDFLARE_ACCOUNT_ID`. Without them the workflow only warns
and still shows green, so check the Deploy step says `Uploaded surfers-relay`, not the "wasn't deployed" warning.

### Sandbox image

The image goes to `ghcr.io/heysurfers/node`, which remote sandboxes pull. Pushing to the heysurfers organization
needs a classic token with `write:packages` as the repository secret `GHCR_TOKEN`. To keep it under your own
account instead, set the repository variable `SANDBOX_IMAGE` (like `ghcr.io/lucassimzq/surfers-node`) and change
the image in `app/src/server/remote-sandboxes.ts` to match; then no token is needed.

### Protect main

Settings, Rules, Rulesets, New branch ruleset for `main`: require a pull request, require the status check
**CI ok**, block force pushes and deletions.

### Minutes

Actions minutes are free on public repos, macOS included. While the repo is private, macOS minutes count ten times
against the plan's monthly allowance (2,000 on Free), so one app job is about 60 of them. The folder filters keep
most pull requests to the App and Relay jobs.
