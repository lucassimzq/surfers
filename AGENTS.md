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

## How much testing is enough

- While you work, run only what covers your change: one unit test file (`cd app && npx vitest run test/<name>.test.ts`), or `make e2e`, which picks the browser tests for the screens you changed.
- At the end, run `make check` once. It runs the typecheck, unit tests, relay, design scale and those browser tests side by side. When it says "All good", stop testing.
- Don't run every browser test (`make e2e ALL=1`), and don't check screens your change doesn't touch. All of them run every night.
- A failed browser test gets a second try and a comparison with main by itself. Don't rerun it to see how often it fails, and don't trace it, unless the summary says it passes on main and fails with your change.
- "Fails on main too": add a line to `app/test/known-bad.mjs` and move on. The same goes for a test you see fail now and then.
- Run `make ios-test` only when you changed `ios/`. A failed test there gets a second try too, and the known ones are in the same list.
- A new browser test or screen gets a line in `app/test/e2e-list.mjs`.

## When you decide something

Add a row to `docs/decisions.md` with the question, the owner's answer and what it means.
