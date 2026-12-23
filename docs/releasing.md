# Checks and releases

## On every pull request

`.github/workflows/ci.yml` runs on every pull request and every push to main:

| Job | Runs on | When | What |
| --- | --- | --- | --- |
| App | macOS | always | `npm ci`, typecheck, tests, build in `app/` |
| App on Windows | Windows | always | `npm ci`, typecheck, build and tests in `app/`. Tests that only make sense on a Mac skip there |
| Relay | Linux | always | typecheck, tests, and a dry-run bundle of the Worker |
| Mac shell | macOS | `app/src-tauri/**`, `Makefile` | `cargo clippy`, then `make app` with its bundle checks |
| Windows shell | Windows | `app/src-tauri/**`, `Makefile`, `app/src/ui/**`, `app/src/shared/**`, `app/src/server/**` (the app's own text can have changed), or a manual run (`gh workflow run ci.yml --ref <branch>`) | `cargo clippy`, then the NSIS installer (`node app/src-tauri/scripts/build-windows.mjs`), then installs and starts it and fails on Mac-only words in the window (`scripts/windows-smoke.mjs`). The unsigned installer stays on the run for a week as **Surfers-windows-installer**, to try on a PC |
| iPhone | macOS (Apple Silicon) | `ios/**` | `make -C ios build-tests` on PRs; full simulator tests run on `main` and nightly in `ios-tests.yml` |
| Sandbox image | Linux | Dockerfile, server code | `docker build` of `scripts/Dockerfile.node`, no push |
| **CI ok** | Linux | always | passes when every job above passed or was skipped |

Require only **CI ok** on main (see setup below), so the folder-only jobs never block a merge when they're skipped.
On your Mac the same checks are `make check`, `make app` and `make ios-test`. `make check` also runs the browser tests for the screens you changed; every browser test runs each night on GitHub (`browser-tests.yml`), not on pull requests.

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
4. Open the draft, read the notes, press **Publish**. Installed apps see it within 6 hours (or at once with Check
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
