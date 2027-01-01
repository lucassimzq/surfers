# Surfers for iPhone

The phone companion to the Surfers Mac app in [../app](../app/README.md). It shows the same projects, bots, tasks and sandboxes in a phone layout, and does most of what the Mac window does: make and change projects and bots, answer when an agent needs you, review and merge. The Mac does the work; the phone reaches it from anywhere through the relay, after you sign in with the same Google account on both.

**Status:** in daily use on a real iPhone with the Mac app. `make test` runs the tests on its own simulator, "Surfers test", which it makes, checks, wipes if broken and shuts down afterwards (see `scripts/sim-test.sh`; `SIM_ID=<udid>` picks another).

## Run it

You need a Mac with Xcode 15 or newer, and [Homebrew](https://brew.sh).

```
make dev
```

That installs XcodeGen the first time, makes `Surfers.xcodeproj` from `project.yml`, and opens it. Then in Xcode:

1. Click the project, the **Surfers** target, **Signing & Capabilities**, and pick your Team.
2. Pick your iPhone at the top and press Run.

Or without Xcode's window, with your iPhone plugged in (or on the same Wi-Fi) and unlocked:

```
make phone TEAM=<your team id>
```

That builds, installs and opens the app on the first iPhone it finds (`PHONE_ID=<udid>` picks another). Your team id is in Xcode, Settings, Accounts. Put it alone in a file named `.team` to leave out `TEAM=`; that file is not committed.

Push notifications need a paid Apple Developer Program team (a free team can't sign the Push Notifications capability) and an APNs key put on the relay (see "iPhone notifications" in the [root README](../README.md), and [docs/phone-api.md](../docs/phone-api.md)). Debug builds register with Apple's sandbox push service and release builds with production; the app tells the Mac which. Without a paid team, remove the `CODE_SIGN_ENTITLEMENTS` lines from `project.yml` to build; everything else works, without notifications.

Other commands: `make build` (build for the simulator), `make build-tests` (build app and tests without booting a simulator; run on PRs in CI), `make test` (run the tests), `make test-only` (run already-built tests; run on `main` and nightly in CI), `make clean`, `make help`.

## Link it to your Mac

1. Mac app: Settings, Account, **Continue with Google**.
2. iPhone app: **Continue with Google** with the same account. It goes straight to your projects; there is no code to scan and nothing to allow.

Or, with the Mac set up first: scan the QR code in its Setup with the iPhone Camera. The relay's page opens `surfers://join?c=<code>`, and the app joins the Mac's account at once (`POST /v1/pair/claim`), with no sign-in and no number to check. The code is read by `Sources/Model/JoinLink.swift`; a link that comes while signed in is ignored.

Two accounts: your face in the sidebar, **Add account**, then sign in as above (or scan the other computer's QR code there). Switch in the same menu. Each account has its own crew, computer and place on the phone; see `Sources/App/Accounts.swift` and `Sources/Model/AccountPlace.swift`.

Both apps keep a connection to the relay, and every call between them is sealed end to end, so the relay can't read it. How it works and what it protects against: [docs/relay-api.md](../docs/relay-api.md). Remove a device under Settings, Account on the Mac; the phone's Settings (your face at the foot of the sidebar) has only Notifications and Sign out.

To try it against a relay on your Mac (`make relay-dev` from the repo root), point the simulator at it: `xcrun simctl spawn booted defaults write com.heysurfers.ios relayURL http://localhost:8787`. Against that relay the button opens its test sign-in (type any email) instead of Google.

## What it does

- **Chats and the sidebar**: the app opens in the chat you were in last. Swipe right, or tap the two lines at the top left, for the sidebar: pinned chats, crews and groups, projects with the tasks that need you, and Apps, then you, Search and **+** at the bottom. Hold the two lines (or Back in a task) to jump to one of your last chats. A yellow mark on them means a chat needs you, a number how much is new; when something starts to need you, the name at the top says so first. Hold a row to pin it, mark it as read or mute it.
- **Catch up**: when something is new in another chat, the mark beside the two lines opens it: one thing at a time, what needs you first. Answer, read, tap a next step or reply right there; swipe or tap the arrow for the next. The same is over the sidebar's list.
- **While your Mac sleeps** the cat at the top sleeps too. What you send, in any kind of chat, stands there as an outline and goes once when the Mac wakes. Tap it to change it, hold it to take it back.
- **New project / New bot**: name, the bot's job, its face (one of 12), folders, model and effort. The face is guessed from the name until you pick one, as on the Mac. **Add folder** browses the folders inside your home folder on the Mac, by name.
- **Statuses** are the Mac's four words, each with one icon used everywhere: **Working** (three rippling dots, still with Reduce Motion), **Needs you** (a small yellow dot), **Ready** (an ink ring) and **Resolved** (a green check). The Mac still stores Resolved as "done". The task list under a task's title shows the icon only; a task's header shows its name and the icon, with the word as the icon's label for VoiceOver.
- **Chat** with a lead or a bot (and in each task's thread), with the agent's steps grouped per turn, task cards, and a message box that keeps your draft per chat. An artifact shows as a preview card: the top of the page (rendered small, untouchable) or the picture, then its title and "Page · v2 · just now"; tap anywhere on it to open the viewer. Artifacts made in a turn sit after that turn's last reply, and an updated one shows once, at the end of the newest turn. Long replies are laid out as on the Mac: a bold answer line, quiet section labels, a red-tinted warning box, a "Not checked" tag on claims the agent didn't verify, and next-step buttons under the latest reply. Progress notes (lines the agent writes between steps, like "Now the pane UI.", flagged by the Mac) never show as bubbles: while a turn runs, the newest one is the line beside the working dots, and when it's done they fold into the turn's row, "Worked for 4m 12s · 9 updates"; tap it to see the notes in order among the steps, with their times. Questions, choice cards, next steps, artifacts and task cards always show. Older Macs don't send the flag, so their chats look as before.
- **Project and bot settings** (tap the avatar and name at the top of a chat), one short screen: tap the big avatar to pick another look right there, tap the name to edit it in place (Return saves; it can't be empty), a bot's job, then one **Agent** row ("Opus 5.5 · Medium", the same menu as the message box), **Commands**, **Sandbox**, folders as chips (× removes, **Add** browses the Mac), and **More** for MCP servers, always allowed commands and worktrees. **Delete** is the red text at the bottom and asks first. Each change goes to the Mac as you make it. Workflows aren't picked here any more; ones already set keep running on the Mac.
- **Task**: its brief, its steps, its question (Allow, Always allow, Deny), and the agent's **Fixed and left** list (✓ fixed, ○ left), updated in place above its latest reply. The Mac decides when a task is resolved; there is no Mark done. When it finishes, a **Next** card under its latest reply offers up to three steps the agent suggests (the recommended one filled); tap one to send it, and the card goes quiet once you write. A Resolved task's message box stays open ("Add to this task. It picks up where it left off"): sending reopens it, and a quiet **Reopened** line marks where. The **…** menu stops it or deletes it, and holds Open pull request, Merge here and Update from main when its branch has them.
- **Task report**: a finished task lists the files it wrote. Tap one to view it full screen, as on the Mac: markdown laid out (Source switch), code in Review's colours, CSV as a table, JSON, text, images (pinch to zoom) and PDF. Swipe for the task's other files; links between them work. Other kinds get Quick Look and Share.
- **Pull requests**: the PRs pill over a task's message box opens the pull request, or a list when there is more than one or work without one: each PR's status, link and branch. Status follows the Mac: grey for merged, closed, draft, not opened yet or waiting for review; red for **Needs a fix** or **Has conflicts**; blue for **Checks running**; and a green dot and **Ready to merge** when checks pass (or there are none) and GitHub reports nothing in the way. The pill adds "· N ready" in green, or "· N failing" in red, which wins. There are no fixed buttons above the message box and no Review screen, same as the Mac: ask the agent, tap its next step, or use the task's **…** menu. Merge asks first. Bare PR links in messages show as "repo #12".
- **Board**: Working, Needs you, Ready and Resolved, each headed by its icon, word and count. A card is the title (two lines at most) and one short line: what it's doing in plain words or when it started, the question shortened, the PR ("#111 ready to merge" in green when it is), or "Merged · yesterday". Resolved shows the newest ten, then **Show all N**.
- **Memory** (add a note, keep or drop one a task suggests, delete a kept one).
- **Sandbox**: start a stopped sandbox. Its live screen doesn't come through the relay yet; watch it on the Mac.

- **Notifications**, sent by the Mac through Apple's push service. Once, right after this iPhone is in, a short screen says what they bring ("Know when your crew needs you") with **Turn on notifications** and **Not now**. Only Turn on puts iOS's question (alerts, badges and sounds); either way the screen never comes back, and it isn't shown when iOS already asked. When they're on, the app sends this iPhone's push token to your Mac. You get one when a task needs you, when one is ready, and when one is resolved; they group per project. A permission question has **Allow** and **Deny** right on the notification, answered without opening the app; a ready task has **Review** and **Merge** (Merge asks you to unlock first). Tapping one opens its chat, its task, or a ready task's buttons. Answered or seen on the Mac, it disappears here too, and the badge follows. While the app is open you get a banner for anything except the chat you're looking at. Settings (your face at the foot of the sidebar) has a Notifications row: On, Off in iOS or Not asked yet. Tapping it asks when it never has, registers this iPhone again when it's on, and opens iOS Settings when it was turned off. The token is also sent again every time the app opens while signed in.

Everything that deletes or merges asks first.

Left on the Mac on purpose, and the Mac refuses them from a phone: your Claude key and sign-ins, the MCP server library (adding, removing, signing in), installing or removing a sandbox, and the Mac's own sign-in.

## Share to Surfers, and the widget

- **Share from another app.** In Photos, Safari or Files, tap Share, then Surfers. Pick a crew member or a group, add a note, Send. The Share extension can't reach your Mac itself (the connection and its keys live in the app), so it keeps what you shared on the phone and the app sends it the next time you open it, the same way as a file attached with "+". Up to 10 files, 30 MB each.
- **Widget.** A small Home Screen widget and two Lock Screen ones show "2 need you · 3 working", counting everything that waits for you (questions, forms, sign-ins); a tap opens Catch up. The app updates the numbers while it is open; iOS decides when the widget redraws, so it can be a little behind.
- **Talk to your crew.** A button for the Action button (iPhone's Settings, Action Button, Shortcut or Controls), Control Center and the Lock Screen's corners (iOS 18 and later), and a phrase for Siri: "Talk to Surfers". It opens the chat you were in last, already listening. Nothing is recorded outside the app.
- **Work on the Lock Screen.** Leave the app while something is being worked on and it goes on there and in the Dynamic Island, step by step, until it ends with a tick. iOS asks once whether Surfers may show these; the switch is in iPhone's Settings, Surfers, Live Activities. The task's name stays on the phone: the relay and Apple see only “step 2 of 3”. It needs a Mac and a relay from 2027 or later. With notification previews set to Never it says "Surfers" in place of the name. In the simulator it goes away after 20 seconds, because iOS gives it no push token there.

The first two read a small file the app keeps in an App Group (`group.com.heysurfers.ios`): three counts and the names of your crew members and groups, nothing else. Signing out removes it. `make phone` needs a paid Apple Developer team that can make the App Group and the two new bundle ids (`com.heysurfers.ios.share`, `com.heysurfers.ios.widget`); Xcode's automatic signing sets them up.

## Not there yet

- Face ID before Allow, merge or delete.
- Stopping a sandbox, and seeing every sandbox outside a project.
- Undo after a delete. The Mac has it; here each delete asks first instead.
- Attaching files, and showing attached images.
- Tables and headings in replies are shown as typed; bold, code and links are styled.
- The app's own font (Instrument Sans). It uses the system font for now.

## Avatars

Faces are the 12 Surfers cat breeds, drawn natively as clean vectors in `Sources/UI/CatAvatar.swift`. The list, the guess from a name and the pick for a project without a face match the Mac's `app/src/shared/avatars.ts`. There are no colours to pick. Faces don't move; while a lead works its face gets a soft blue ring (steady with Reduce Motion).

The app icon is the black and white Surfers cat (solid head, eyes cut out, no hat), the same as the Mac app: black on white, with a white-on-black version for dark mode (iOS 18+). `make icon` redraws both with `app/scripts/app-icon.ts` in this repo.

## Not checked

- Everything about the relay on a real iPhone: Google sign-in in the sheet, the connection, calls and files through it. The Mac side and the sealing were tested against the real relay with a script acting as the phone; the Swift sealing is only checked by `Tests/RelayCryptoTests.swift`, against the same fixed values as the Mac's tests.
- Xcode versions other than 27.1, and iOS 17 and 18 (the deployment target is iOS 17).
- The tests on iOS 26.5: under Xcode 27.1 they hung at launch there, so `make test` uses the newest runtime.
- The sandbox screen (noVNC in a web view) under touch.
- Notifications on a real iPhone: the permission question, the token reaching the Mac, a push arriving, its buttons (from the lock screen too), taps opening the right screen, and silent pushes clearing them. Only the reading of pushes, where taps and buttons lead, and the token's hex are checked, by `Tests/PushTests.swift`.

## How it is built

| Part | File |
|---|---|
| The Mac's data, as its API sends it | `Sources/Model/Types.swift` |
| Unread rules, same as the Mac | `Sources/Model/Unread.swift` |
| Calls to the Mac, through the relay | `Sources/Net/MacAPI.swift` |
| The reply being written, word by word, and the page being made | `Sources/Model/LiveReply.swift`, `Sources/UI/LiveBubble.swift` |
| Sign-in, devices and the relay connection | `Sources/Net/RelayLink.swift` |
| Sealing (X25519, HKDF, ChaCha20-Poly1305) | `Sources/Net/RelayCrypto.swift` |
| Secrets on the phone (Keychain) | `Sources/Net/Keychain.swift` |
| Sign-in, waiting, notifications primer and set up your Mac screens | `Sources/UI/SignInView.swift` |
| Settings (Mac pill): Notifications, Account, Sign out | `Sources/UI/SettingsSheet.swift` |
| State, connection loop, actions | `Sources/App/AppStore.swift` |
| Push notifications: permission, token, buttons, clearing | `Sources/App/Notifications.swift`, `Sources/Model/Push.swift`, `Sources/Model/NoteButtons.swift` |
| Talk from the Action button, Control Center, Shortcuts and Siri | `ExtensionShared/TalkIntent.swift`, `Sources/App/Shortcuts.swift` |
| Colours (the Mac app's tokens), buttons, chips | `Sources/UI/Theme.swift` |
| Which face a project wears, the thinking ring and the picker | `Sources/Model/Avatars.swift`, `Sources/UI/AvatarView.swift` |
| New project or bot, settings, the Mac folder browser | `Sources/UI/ProjectForm.swift` |
| The other screens | `Sources/UI/*.swift` |

iOS 17 or newer. SwiftUI, no third-party packages.
