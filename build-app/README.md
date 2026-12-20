# Surfers Build

The coding cockpit (`com.heysurfers.build`): a native Rust app on [GPUI](https://gpui.rs) 0.3 (Metal on macOS, DirectX on Windows). It has no server of its own. It attaches to the same local daemon as Surfers (`app/src/server`), so both apps share one sign-in, one set of connected AIs, one plan-usage pool and one memory. The plan is in [docs/surfers-build-gpui.md](../docs/surfers-build-gpui.md).

```sh
make build-app-dev   # run from source (attaches to Surfers' daemon, or starts app/dist)
make build-app       # target/release/Surfers Build.app, with its own copy of the daemon
make build-check     # cargo fmt --check, build, and every test (run by make check)
make build-shots SHOTS=/tmp/shots   # pictures of the window for design checks (STEPS=main,palette,checks,newjob,run THEME=dark)
```

For a demo without an AI plan, start it on a scratch data folder and the fake engine: `SURFERS_DATA_DIR=/tmp/sb SURFERS_ENGINE=fake SURFERS_PORT=4391 make build-app-dev`. Then give a crew a git repo and ask it for a change.

## Crates

| Crate | What it is |
|---|---|
| `crates/daemon-client` | Everything about the daemon, with no UI: `runtime.json`, attaching or starting the daemon, HTTP, the `/api/events` and `/api/shell/events` streams, `/api/state/window` deltas, the space rules, the diff parser, the syntax highlighter, reply marks (`[!CHOOSE]`, `[!NEXT]`) and the note messages |
| `crates/surfers-build` | The GPUI app: rail, top bar, session, composer, inspector, ⌘K palette |
| `crates/preview` | `surfers-build-preview`: an HTML artifact in its own wry window, with comment pins that go back to the job |

## How it talks to the daemon

1. Reads `<dataDir>/runtime.json` (port and token) and checks `GET /api/daemon/status`. If nothing answers, it stages its bundled sidecar under `<dataDir>/daemon/builds/<buildId>/` and starts it detached, the same way Surfers does, so the daemon outlives either window. It only asks a running daemon to swap when its own copy is a newer version.
2. Follows the state off the UI thread: one full copy (`?recent=200` first), then `?since=<cursor>` after every `changed` event, with the same rules as the Mac's `state-apply.ts`. A copy that doesn't fit is thrown away and fetched again in full.
3. Streams live words (`live` events, every 80 ms at most) into the open job's log.
4. Listens on `/api/shell/events?app=build`. The daemon sends a notification to the app its crew belongs to (`space`), or to whichever app is open.

The JSON it reads is frozen in `app/test/fixtures/daemon/`. Those files are written from typed TypeScript (`fixtures.ts`, checked by `tsc`), compared against the running daemon by `app/test/daemon-contract.test.ts`, and read with serde by `crates/daemon-client/tests/fixtures.rs`. Each object also has to deserialize with only the keys in `contract.json`. If you change a shape, run `UPDATE_FIXTURES=1 npx vitest run test/daemon-contract.test.ts` in `app/`, then `make build-check`.

## Design

The colours come from `design/tokens.json` at compile time: slate surfaces under `build`, and the shared status, diff and syntax colours. `--signal` yellow means Needs you and nothing else. Every clickable thing is round. The app gets depth from tone steps, not lines. The cat is the Surfers logo geometry, drawn as a vector, and the icon is `examples/make-icon.rs`.

Actions such as Open PR, Auto-merge, Merge, Next steps and `[!CHOOSE]` picks are sent to the job in words, so the crew carries them out. HTML artifacts open in the preview window, never inside the GPUI window. Markdown and images render natively.
