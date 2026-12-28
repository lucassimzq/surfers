# Surfers

**Smart Utility Robots For Everyday Routine Solutions.** A Mac and iPhone app for running AI coding agents across your projects. Say what you need in one chat; your crew member splits it into tasks, each runs on its own in a separate copy of the repo, and everything a project learns goes into a shared memory. The Mac does the work; the iPhone reaches it from anywhere.

It runs on your own AI plan or key: Claude (Claude Code sign-in or API key), ChatGPT (Codex), Gemini, Grok or Antigravity, plus OpenCode (free models or a Console key), OpenRouter and any OpenAI- or Anthropic-format API you add (run through OpenCode).

## What's here

| Folder | What it is |
|---|---|
| [app/](app/README.md) | The Mac app: a local Node server with a web UI, inside a Tauri window |
| [ios/](ios/README.md) | The iPhone app (SwiftUI) |
| [relay/](relay/README.md) | The relay on Cloudflare: sign-in, devices and an end-to-end sealed channel between the Mac and the iPhone, plus push notifications |
| [docs/](docs/) | Spec, screens, architecture, decisions, the phone and relay APIs |
| [design/](design/) | The colour tokens and the app icon |

## Run it

On a Mac with Node 22+, git, Rust and the Xcode command line tools:

```sh
make app-dev     # build Surfers Dev and open it, beside the Surfers you use (demo data of its own)
make app-stop    # quit Surfers Dev and stop its background server
make start       # or run it in your browser
make demo        # the same on a fake engine: no AI plan, no agent calls
make check       # typecheck, tests, style scale, and the browser tests for the screens you changed
```

To use Surfers, [download the release](https://github.com/lucassimzq/surfers/releases/latest); these commands are for changing it and never touch that copy ([how they differ](app/README.md#run-it-on-your-mac)).

The iPhone app: `make -C ios dev` opens it in Xcode, `make phone TEAM=<your team id>` installs it on your iPhone. After pushing a change to `ios/`, run `make ios-check`: it tests the app on your Mac and posts the result the pull request needs to merge ([how](docs/releasing.md#the-iphone-app-is-tested-on-a-mac-of-ours)). Run `make` to list every command.

On a Windows PC (Node 22+) you want to pair as a remote test sandbox in **Settings → Computers**:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\windows-node.ps1 -Pair <code-from-Mac> -Name "Windows Test PC"
```

Pass `-InstallStartup` after pairing to auto-start it in your interactive desktop session on logon.

## Read more

| File | What it is |
|---|---|
| [docs/spec.md](docs/spec.md) | What the product is and why |
| [docs/screens.md](docs/screens.md) | Every screen and what each control does |
| [DESIGN.md](DESIGN.md) | The look: rules, colours, type, components |
| [docs/architecture.md](docs/architecture.md) | How it's built |
| [docs/decisions.md](docs/decisions.md) | Decisions so far, and what's still open |
| [docs/phone-api.md](docs/phone-api.md), [docs/relay-api.md](docs/relay-api.md) | The contracts between the Mac, the iPhone and the relay |
| [docs/token-usage.md](docs/token-usage.md) | Where the tokens go, and how the app keeps them down |
| [AGENTS.md](AGENTS.md) | Ground rules for a coding agent working in this repo |

## iPhone notifications

Users set nothing up: allow notifications on the iPhone and it signs up with the relay. The pushes go out from the relay with the app's own Apple push key, put on the relay once by whoever runs it:

1. In [Apple Developer](https://developer.apple.com/account/resources/authkeys/list), go to Keys, add a key with **Apple Push Notifications service (APNs)**, and download the `.p8` file. Your **Team ID** is under Membership.
2. Run `make relay-push-key P8="$HOME/Downloads/AuthKey_<KeyID>.p8" TEAM_ID=<Team ID>`, then `make relay-deploy`.

The Mac seals what each notification says for the phone, so the relay only passes along a blob it can't read. Details in [docs/relay-api.md](docs/relay-api.md).

## License

[Apache 2.0](LICENSE). Third-party code and artwork: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
