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

## When you decide something

Add a row to `docs/decisions.md` with the question, the owner's answer and what it means.
