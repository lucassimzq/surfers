# For agents working in this repo

This repo is the Surfers Mac app in `app/` (it also builds for Windows), the iPhone app in `ios/`, the relay in `relay/`, and their spec and design.

## Before you write anything

1. Read `docs/spec.md`, then `docs/screens.md`, then `DESIGN.md`.
2. Read `docs/decisions.md`. If something is listed under Open or Assumed, ask the owner. Do not guess.
3. `docs/architecture.md` marks what is decided and what is only a proposal. Treat a proposal as a starting point, not a requirement.

## Rules

- The UI rule is: super clean, no clutter, no guessing needed. When unsure, remove.
- Use the tokens in `design/tokens.json`. Do not invent colors.
- Use the four status words exactly: Working, Needs you, Ready, Resolved. (The stored status id for Resolved stays `done`.)
- Yellow means "needs you" and nothing else.
- Sentence case. No all caps labels. Plain verbs on buttons.
- New UI is mocked first and shown to the owner before it is built.
- Decided stack: Tauri, TypeScript sidecar, agents run on this computer (Claude Agent SDK, Claude Code, Codex or ACP agents), one git worktree per task.

## Git and scripts

- Branch names are `type/short-slug`: `feature/…`, `fix/…`, `chore/…`, also `docs/…`, `refactor/…`, `test/…`.
- Every command someone needs goes behind a short `make` target in the root `Makefile` (`make app-dev`, `make start`, `make check`). When you add a step, add or update the target and the README, so nobody has to remember a chain of commands.
- Run `make check` before pushing.
- The owner uses the released Surfers in Applications while you work, often to run you. Never quit, open, replace or write to it, its data folder or port 4317. Try the app with `make app-dev`: in a task's copy that is Surfers Task, on throwaway data. Don't open the `Surfers.app` that `make app` builds, and give a server you start by hand its own `SURFERS_DATA_DIR` and `SURFERS_PORT`.
- A Makefile recipe line with `$(MAKE)` in it runs even under `make -n`.

## How much testing is enough

- While you work, run only what covers your change: one unit test file (`cd app && npx vitest run test/<name>.test.ts`), or `make e2e`, which picks the browser tests for the screens you changed.
- At the end, run `make check` once. It runs the typecheck, unit tests, relay, design scale and those browser tests side by side. When it says "All good", stop testing.
- Don't run every browser test (`make e2e ALL=1`), and don't check screens your change doesn't touch. All of them run every night.
- A failed browser test gets a second try and a comparison with main by itself. Don't rerun it to see how often it fails, and don't trace it, unless the summary says it passes on main and fails with your change.
- "Fails on main too": add a line to `app/test/known-bad.mjs` and move on. The same goes for a test you see fail now and then.
- Changed `ios/`? The pull request can't merge without a pass from `make ios-check` on its newest commit. Push first (open or update the pull request), then run it once, in the background: it builds, runs the iPhone tests and posts the result on GitHub, which "CI ok" picks up by itself. Push again and it has to run again, so do it last, after `make check` and any merge from main.
- Don't also run `make ios-test` on that commit: it's the same tests. Use `make ios-test` only to try something before it's pushed. A failed test gets a second try, and the known ones are in the same list.
- `make ios-check` waits its turn when another task is using the simulator. Let it wait. Never post the result by hand.
- "iPhone (build; report only)" on GitHub can't block a merge. Red means the code doesn't compile on GitHub's older Xcode, so fix it. Cancelled means GitHub had no free Mac: leave it, don't rerun it.
- A new browser test or screen gets a line in `app/test/e2e-list.mjs`.
- Unit tests run on Linux and Windows for a pull request, so don't count on Mac paths or programs being there. One that can only run on a Mac skips elsewhere and goes in `MAC_TESTS` in `scripts/ci-plan.mjs`, with the code it is about in `MAC`.
- A GitHub job that never got a machine starts again by itself (`ci-after.yml`): leave it.
- Tests never open a page or app on the computer they run on. Unit tests pass `openUrl` to `startApp`; browser tests import `test-port.mjs` (or `stand-in-apps.mjs`) and fake the route. One that tries anyway fails and says what it tried to open.

## When you decide something

Add a row to `docs/decisions.md` with the question, the owner's answer and what it means.
