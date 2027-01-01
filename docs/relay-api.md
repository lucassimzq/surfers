# Relay API

How the Mac and iPhone apps use the relay (`relay/`). The relay knows accounts, devices and who is online. The apps seal every message between devices end to end before sending it, so a relay that only passes messages along, its logs and its database never show what devices say to each other. The relay does hand out each device's public key, so the sealing is only as trustworthy as the relay is honest about those keys: see "What this protects, honestly" below.

All JSON. Errors are `{ "error": "<code>", "message"?: "…" }` with a matching status.

## Sign-in

Three ways in: Apple, Google and a 6-digit email code. Locally, `make relay-dev` also offers `provider: "test"`. `GET /` lists what this relay offers: `{ service, signIn: ["apple", "google", "email"] }`. Show only those buttons.

Every way in ends with the same answer (below, "Signed in"). Ways in that share an email the provider verified are one account; Apple's Hide My Email addresses match nothing else, so they make their own account.

### Browser flow (Google; Apple on the Mac)

1. Make a random `verifier` (32 random bytes, base64url, 43 characters) and keep it. `challenge` = base64url(SHA-256(verifier)).
2. `POST /v1/auth/start` `{ provider, challenge, returnTo, … }` → `{ flow, url, expiresAt }`. `returnTo` says where the browser comes back to: see "Back to the app". `429 slow_down` past 60 starts in 10 minutes from one IP.
3. Open `url` in the browser (Mac) or the sign-in sheet (iPhone).
4. `POST /v1/auth/finish` `{ flow, verifier, code, device: { name, kind, publicKey } }`, with the `code` the browser brought back.
   - `202 { status: "waiting" }`: not done in the browser yet, or done and `code` is missing.
   - `200`: signed in (below).
   - `403 wrong_verifier` or `wrong_code`, `410 expired` (10 minutes, or already used), `400 sign_in_failed`, `409 too_many_devices` (20 per account).

`provider: "apple"` sends the browser to Apple, which posts back to `/v1/auth/apple/callback`; the relay checks Apple's ID token with Apple's published keys and a nonce tied to the flow.

### Back to the app

Every browser step (signing in, linking another way in, a Google connector, the GitHub App) ends on the device that started it. When the step is done, the relay makes a one-time code and sends the browser to the app on that device with it. The finish call needs the code; until the app has it, the answer stays `202 waiting`. The relay keeps only the code's hash.

| The app | Start call carries | The browser ends at |
|---|---|---|
| Mac, Windows | `returnTo: "local", port` | `http://127.0.0.1:<port>/back?flow=<flow>&code=<code>`. The app listens there only while the step is open. `port` is 1024 to 65535, else `400 bad_port` |
| iPhone, in `ASWebAuthenticationSession` | `returnTo: "app", returnCode: true` | `surfers://signed-in?flow=<flow>&code=<code>` |

When the step didn't work, the browser comes back with `&error=1` instead of a code, and the finish call (without a code) says why. For the GitHub App, `flow` is the `state` its start call gave.

Apps before 0.4.0 send `returnTo: "page"` (the browser shows "You're signed in, go back to the app") or `returnTo: "app"` alone (`surfers://signed-in?flow=<flow>`), and finish without a code. With `SAME_DEVICE=1` on the relay their start calls answer `400 update_needed`.

### Sign in with Apple on the iPhone (native sheet)

Make a random `nonce` (16 to 128 characters), ask `ASAuthorizationAppleIDProvider` with `request.nonce = hex(SHA-256(nonce))` and scopes `.fullName, .email`, then:

`POST /v1/auth/apple` `{ identityToken, nonce, name?, device }`. `identityToken` is the credential's token as text; `name` is the full name Apple gives (only the first time). `200` signed in, `403 bad_token`, `429 slow_down`.

### Email code

1. `POST /v1/auth/email/start` `{ email }` → `200 { sent: true, expiresAt }`. `400 bad_email`, `429 slow_down` (10 codes an hour per address, 5 per IP with an IPv6 /64 counted as one IP, or too many wrong codes today: see 2), `502 email_failed`, `503 email_not_set_up`, `503 email_busy` (500 codes a day for everyone, or the sending quota is used up; try later). Show the `message`. The test relay adds `testCode` and sends nothing. While a code is live, only the IP that asked for it gets a new one ("Send again"); the same request from anywhere else gets the same `200` but nothing is sent and the code stays, so a stranger can't cancel the code someone is typing.
2. `POST /v1/auth/email/verify` `{ email, code, device }` → `200` signed in. `400 wrong_code` with `triesLeft`; `410 expired` (10 minutes, 5 wrong tries, or used); `429 slow_down` until the day is over, after 15 wrong codes for the address from one IP, or 50 from everywhere. The code's 5 tries are for the IP that asked for it; tries from anywhere else share 5 of their own and leave the code alone. Send the code as soon as the 6th digit is typed. On the iPhone, mark the field `.oneTimeCode` so "From Mail" fills it.

### Signed in

`200 { status, newAccount, token, account, device, number? }`. Keep `token` in the Keychain. It is shown once.

- `status: "signed_in"`: in.
- `status: "waiting_for_approval"`: another device of the account must allow this one first. Show `number` (2 digits) and poll `GET /v1/me` every 2 seconds, or after a `{"t":"devices"}`-style nudge, until `status` changes.

`account` is `{ id, email, name, createdAt, methods, logins }`; `methods` lists the ways in linked to it (`apple`, `email`, `google`), and `logins` is each one as `{ provider, email }` (the email that way verified, or null), oldest first.

### Ways to sign in (Settings)

A signed-in, allowed device can add another way in to its account, whatever that way's email, or take one off.

- **Google, or Apple on the Mac:** the browser flow above, with the device's token: `POST /v1/account/link/start` `{ provider, challenge, returnTo, … }` → `{ flow, url }`, then `POST /v1/account/link/finish` `{ flow, verifier, code }` → `202` waiting, or `200 { account }`. A link flow can't be collected by `/v1/auth/finish`, nor by another account (`410 expired`).
- **Apple on the iPhone:** `POST /v1/account/link/apple` `{ identityToken, nonce }` → `200 { account }`, `403 bad_token`.
- **Already its own account:** `409 { error: "taken", provider, email, message }`. Nothing is merged; show `message`. (Never 401: apps treat 401 as signed out.)
- **Remove:** `DELETE /v1/account/logins/:provider` → `200 { account }`. `404 not_linked`, `409 last_login` (the only way in left). Ways in that share a verified email still join by email at the next sign-in, so the apps offer Remove only on a way in whose email no other one shares.

`device` may also carry `model` ("MacBook Air"), `appVersion` and `osVersion` (each optional, short text).

`kind` is `mac`, `iphone` or `computer`. `publicKey` is the device's X25519 public key, raw 32 bytes, base64url. Make the key pair once per install and keep the private half in the Keychain.

The relay asks Google for `openid email profile` and Apple for `name email` only, and keeps the provider's account id, the email (if verified) and the name. It never holds a Google or Apple token.

## Allowing a new device

With `DEVICE_APPROVAL=1` on the relay (`relay/wrangler.jsonc`), the first device of an account is in at once and every later one waits:

- **The new device** gets `waiting_for_approval` and a token that reaches only `GET /v1/me` and `POST /v1/signout` (everything else is `403 waiting_for_approval` or `403 denied`). `GET /v1/me` answers `{ status, account, device, number }` with `status` `waiting`, `approved`, `denied` (show "This Mac wasn't allowed" and Try again: sign out, then sign in again) or `expired` (nobody answered in time; same Try again).
- **Devices already in** hear `{"t":"devices"}` on the room and see it in `GET /v1/me` with `state: "waiting"`, `number`, `model` and `place` (a rough place like "Austin, US"). Phones with notifications on also get a plain alert from the relay: `{ aps: { alert: { title: "Allow this Mac?", body }, category: "ALLOW_DEVICE" }, ao: { allow: "<deviceId>" } }`, without `mutable-content`.
- **Answer** with `POST /v1/devices/:id/allow` or `/deny` → `204`. `404` not on your account, `409` already answered the other way, `410 expired`.

**Without your other device.** Someone who lost or wiped their only device would otherwise never get back in.

- The waiting device calls `POST /v1/me/wait` → `{ waitUntil }` (ms), 24 hours from now. Calling it again answers the same time. `403 denied`, `409 already_allowed` or `already_answered`, `410 expired`, `429 slow_down` past 5 a day per account. A remote server (`computer`) can't: `403 not_for_computers`.
- Every device in hears `{"t":"devices"}` and sees `waitUntil` on it in `GET /v1/me`; phones get a plain alert ("A new Mac wants in", same category and collapse id as "Allow this Mac?"), and every email the account signs in with gets a message. Allow and deny work as above the whole time, and one deny ends it.
- Once `waitUntil` has passed, the device is in the next time it calls (any call). It has 7 days to do so, then it is `expired`. Until it calls, it can still be denied.
- A device that got in this way carries `letInAt`. Phones get "A new Mac got in", and each app shows it once with Remove it and It's mine.

**The number.** `number` = the first two bytes of SHA-256(raw public key), big-endian, mod 100, as two digits. The answering device should work it out from the waiting device's `publicKey` itself rather than trust the relay's `number`, so a relay that swapped the key would show a different number.

## Devices

Every call below sends `Authorization: Bearer <token>`. A removed device gets `401 signed_out`.

| Call | Answer |
|---|---|
| `GET /v1/me` | `{ status: "approved", account, device, devices: [...], can: [...] }`. `can` names what this relay does beyond the first version (`live`: `POST /v1/push/live`); an older relay leaves it out. Each device: `{ id, name, kind, publicKey, createdAt, lastSeenAt, push, state, model, appVersion, osVersion, place, waitUntil, letInAt }`, plus `number` when `state` is `waiting`. `push` is true once the device signed up for notifications (the token itself is never sent). Only talk to devices whose `state` is `approved`. A device not allowed yet sees only itself (above) |
| `PUT /v1/me` `{ appVersion?, osVersion?, model?, ais? }` | What Surfers counts about this device. Send at launch and when it changes. `ais` is the names of the AIs connected (`["claude", "codex"]`, up to 12). `204` |
| `DELETE /v1/account` | Delete the account from any device: every device is signed out (connections close with 4001) and the account, its ways in and its counts are erased. Projects and chats stay on the Mac. `204` |
| `DELETE /v1/devices/:id` | Remove a device of your account, from any of your devices (the phone can remove the Mac too). Its connection drops at once (close code 4001). `204` |
| `POST /v1/signout` | Remove this device. `204` |
| `POST /v1/pair` `{ name?, for? }` | Mint a single-use 10-minute code. Both kinds are 32 base64url characters (24 random bytes) that start with a letter or digit: `{ code, expiresAt }`. Without `for`: a code for pairing a remote computer (`surfers-node` on a BYO VPS or Surfers Cloud), pasted inside its install command, never typed. It was 6 digits (`"849-201"`) before, which could be guessed. With `for: "iphone"`: a code for your iPhone, which the Mac shows as a QR code of `<relay>/join#c=<code>` |
| `POST /v1/pair/claim` `{ code, device }` | Unauthenticated. Consumes the code once and adds `device` to the account; each code adds only the kind it was made for (`computer` or `iphone`, else `400 bad_device`, and the code stays). Returns the same `{ status, token, account, device, number? }` shape as sign-in. A computer gets `waiting_for_approval` when `DEVICE_APPROVAL=1`; an iPhone is in at once, because a device that is in made its code. `429 slow_down` past 20 claims an hour per IP (an IPv6 /64 is one IP). A 6-digit code made before codes were long is still accepted until it expires, but only 100 such claims an hour are taken from all addresses together |
| `GET /join` | Public page the iPhone Camera opens from the Mac's QR code. Its own script reads `#c=<code>` (never sent to the relay) and its Open Surfers button hands it to the app as `surfers://join?c=<code>`; it links `IPHONE_APP_URL` (TestFlight, later the App Store) when set |

Connected devices are told when the list changes (`{"t":"devices"}` on the room) so their lists update.

**What the relay counts.** Sign-ups, days used (per account, per UTC day), devices with model and app and system versions, and the AIs connected. Never chats, files, prompts or projects.

## The room

`GET /v1/connect` with WebSocket upgrade. One connection per device; connecting again closes the old one (code 4002).

Text messages, JSON:

| Direction | Message | Meaning |
|---|---|---|
| → | `{"t":"ping"}` | Send every 20 seconds. Answered `{"t":"pong"}` without waking the room, so idle connections cost nothing. No answer means nobody is there any more: close it and connect again. The Mac waits 10 seconds with no bytes moving, the iPhone 20 (iOS doesn't show the bytes of a message still arriving) |
| → | `{"t":"send","to":"<deviceId>","id":"…","data":"…"}` | Pass `data` (sealed, any string) to one device. `id` (64 characters max) comes back with it, to match answers to requests |
| → | `{"t":"send","to":"*","data":"…"}` | Pass `data` to every other connected device of the account |
| ← | `{"t":"hello","you":"<deviceId>","online":[…]}` | Right after connecting |
| ← | `{"t":"msg","from":"<deviceId>","id":"…","data":"…"}` | A message from another device |
| ← | `{"t":"offline","to":"<deviceId>","id":"…"}` | That device isn't connected (the Mac is asleep or closed) |
| ← | `{"t":"presence","online":[…]}` | Someone connected or left |
| ← | `{"t":"devices"}` | The device list changed: fetch `GET /v1/me` |
| ← | `{"t":"error","code":"too_big"\|"bad_message"\|"text_only"}` | |

A message is at most 512 KB. The apps split bigger things (files) into parts.

## What the apps put inside `data`

The phone makes the same calls it made over Tailscale (`docs/phone-api.md`), sealed so the relay only sees the envelope above. Mac: `app/src/server/relay-link.ts` and `relay-crypto.ts`. iPhone: `Sources/Net/RelayCrypto.swift` and `RelayLink.swift`.

**The key two devices share.** `shared = X25519(myPrivate, theirPublic)`, then `key = HKDF-SHA256(ikm: shared, salt: "ao-relay-v1", info: min(pubA, pubB) ‖ max(pubA, pubB), 32 bytes)`. The public keys are the raw 32 bytes from `GET /v1/me`; min and max compare bytes.

**Sealing.** ChaCha20-Poly1305 (RFC 8439) with a random 12-byte nonce and associated data `"ao1\n" + fromDeviceId + "\n" + toDeviceId + "\n" + id`, so the relay can't bounce a message back or relabel it. The sealed text is base64url(nonce ‖ ciphertext ‖ tag), which is CryptoKit's `ChaChaPoly.SealedBox.combined`.

**Parts.** `data` is `"<part>/<parts>/<text>"`, counting from 1. Sealed text over 256 KB is split into several room messages with the same `id`; the receiver joins them in order.

**Inside**, JSON:

| From | Message |
|---|---|
| Phone → Mac | `{ "t": "req", "method": "GET", "path": "/api/state", "headers": { "content-type": "…", "x-surfers-name": "…" }, "body": "<base64>" \| null }` |
| Mac → phone | `{ "t": "res", "status": 200, "headers": { "content-type": "…" }, "body": "<base64>" }`, same `id` as the request |
| Mac → each connected device | `{ "t": "event", "what": "changed" \| "computers" \| "agents" }`, in place of the old event stream |

**Deflated answers.** A request whose `headers` carry `"accept-encoding": "deflate"` may get its answer deflated: `body` is then raw DEFLATE (RFC 1951; Apple's `COMPRESSION_ZLIB`, Node's `deflateRaw`) of the real body, and the answer's `headers` carry `"content-encoding": "deflate"`. The Mac does it for JSON and text answers of 1 KB or more (`encodeAnswer` in `app/src/server/relay-link.ts`); `GET /api/state` shrinks about 4x (1.9 MB to 0.5 MB on a real Mac, 3.5 MB to 0.9 MB on the wire). Always check `content-encoding`: a Mac from before 2026-11-22 ignores the header and answers plain, and phones that don't ask always get plain answers.

The Mac answers only requests that open with the key of an `iphone` or `mac` device the relay lists for the account, and only for the phone's routes (`PHONE_ROUTES`); everything else is 404. A `computer` device (surfers-node) is never answered; it only answers the Mac's `node_req` messages, and only when the sender is a `mac`.

**Once only (`ts`).** A sealed message still opens if the relay sends it a second time, so the sender puts its clock inside the seal: `"ts": <milliseconds since 1970>` next to `"t"` in every `req` and `sbx_*` message (phone → Mac) and every `node_req` (Mac → surfers-node). The receiver refuses one whose `ts` is more than 2 minutes from its own clock (a `req` gets `400` with why; a `node_req` gets `ok: false, status: 400`) and drops one whose `id` it already saw from that sender. Apps from before `ts` send none; those are still taken, once per `id` for 10 minutes. To do: refuse a missing `ts` once every app in use sends it. Code: `Replays` in `app/src/server/relay-crypto.ts`. Answers over 25 MB are refused with 413.

**Sandbox screens** (since 2026-11-27, `app/src/server/screen-relay.ts`). `POST /api/computers/:id/screen` answers `{ url: "/sbx/<ticket>/vnc.html?…", relay: true }`; the ticket works only for the device that asked, and never on the Mac's own local server. The phone gets the noVNC page and its files with ordinary sealed `GET /sbx/<ticket>/…` requests, and noVNC's websocket rides sealed room messages, each with a fresh `id`:

| From | Message |
|---|---|
| Phone → Mac | `{ "t": "sbx_open", "sid": "…", "ticket": "…", "protocols": ["binary"] }`, `{ "t": "sbx_send", "sid", "data": "<base64>" }`, `{ "t": "sbx_close", "sid" }` |
| Mac → phone | `{ "t": "sbx_opened", "sid", "protocol" }`, `{ "t": "sbx_data", "sid", "data": "<base64>" }`, `{ "t": "sbx_closed", "sid", "reason"? }` |

The Mac gathers screen data for 25 ms (or 160 KB) before sending, so a busy screen is at most ~40 messages a second (the relay bills messages coming in, 20 to a request). A device that leaves the room has its screens closed. The relay needed no change for this.

## Notifications

The relay sends iPhone notifications with the app's own APNs key (relay secrets `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, set once with `make relay-push-key`; topic `APNS_TOPIC`, the iPhone app's bundle id). Users set nothing up. What a notification says is sealed by the Mac for the phone with the same keys as room messages, so the relay passes along a blob it can't read. Code: `relay/src/push.ts`; Mac side `app/src/server/phone-push.ts`; when the Mac sends one: `docs/phone-api.md`, "Notifications".

| Call | Answer |
|---|---|
| `PUT /v1/push` `{ token, environment, also? }` | The phone signs itself up: its APNs device token in hex, and `sandbox` (development builds, api.sandbox.push.apple.com) or `production` (TestFlight and App Store). Registering again replaces it; a token another device had is moved to this one. `also` (up to 8 device ids) names the devices this same phone is on its other accounts: those keep the token, so a phone with a work and a personal account gets the notifications of both. A relay from before this ignores it, and the account that registered last gets them. `204`, or `400 bad_token` / `bad_environment` / `bad_also` |
| `DELETE /v1/push` | Stop notifications to this device. `204`. Removing the device or signing out drops the token too |
| `POST /v1/push/send` `{ to, type, id, sealed, badge, collapseId? }` | Send one to a device of the same account. `type` is `alert` or `clear`. `id` (1 to 64 of `A-Za-z0-9_-`) is the id the sender sealed with. `sealed` is base64url, at most 3000 characters. `badge` is a whole number. `collapseId` (same characters, 64 max) replaces an earlier alert with the same value. `200 { sent: true }`; `404 no_such_device` (not on your account); `410 no_push_token` (it never signed up, or Apple says the token is gone, and the relay forgot it); `502 apns_refused` with Apple's reason; `503 push_not_set_up` (no APNs key on this relay) |
| `POST /v1/push/live` `{ to, token, environment, event, state, step?, of?, took?, staleIn?, goneIn?, now? }` | How work shown on a phone's Lock Screen and Dynamic Island (a Live Activity) stands, below. `to` is an iPhone of the same account; `token` is that one Live Activity's own push token, which the phone gave the Mac. `200 { sent: true }`; `400 bad_push`; `404 no_such_device`; `410 no_push_token` (it is no longer on the Lock Screen: stop); `502 apns_refused`; `503 push_not_set_up` |

**What goes to Apple.** An alert, with `apns-push-type: alert`, priority 10 and `apns-collapse-id` when given:

```json
{"aps": {"alert": {"title": "Surfers", "body": "Open to see what’s new."}, "sound": "default", "badge": 2, "mutable-content": 1},
 "ao": {"from": "<sender deviceId>", "id": "<seal id>", "sealed": "<base64url>"}}
```

The iPhone's notification service extension opens `sealed` and replaces the title, body, category and thread before it shows. If it can't (no keys yet, out of time), the generic line above shows. A clear goes as `apns-push-type: background`, priority 5: `{"aps": {"content-available": 1, "badge": 1}, "ao": {"from", "id", "sealed"}}`.

**Work on the Lock Screen.** `GET /v1/me` lists `can: ["live"]` when this relay can send these (it has the route and an APNs key); the Mac offers it to phones only then, so with an older relay nothing starts that would stand still. Unlike notifications this part is not sealed, because iOS draws it straight from the push and no code of ours runs in between. So it carries no words: `event` is `update` or `end`, `state` is `working`, `needs`, `ready`, `done` or `stopped`, and the rest are whole numbers (`step`, `of`, `took` in seconds, at most 99, 99 and 48 hours). Anything else in the body is dropped. The task's name, the crew and its cat are put in by the phone when it starts the activity and never leave it. Sent with `apns-push-type: liveactivity`, topic `<bundle id>.push-type.liveactivity`, priority 10 with `now` (something changed) and 5 without ("still going"):

```json
{"aps": {"timestamp": 1800000000, "event": "update", "content-state": {"state": "working", "step": 2, "of": 3}, "stale-date": 1800001500}}
```

`staleIn` (an update) is when the phone says the computer went quiet, `goneIn` (an end) when it leaves the Lock Screen, both in seconds from now. The token is used for that one call and never stored or logged. What the relay and Apple see: that something on that phone is being worked on, how many steps it has, which one it is on, and how it ended.

**Opening it.** `open(key(from, me), sealed, from, me, id)` exactly like a room message, with the key shared with the `from` device (its public key is in `GET /v1/me`). The extension runs in its own process, so the phone's private key and the Mac's public key have to be where it can read them (an App Group keychain). Inside, JSON:

| `t` | Fields |
|---|---|
| `notify` | `title`, `body`, `category` (`NEEDS_PERMISSION`, `NEEDS`, `READY`, `DONE`, the notification category for the buttons), `threadId` (the project id), `sender?: { name, avatar }` (the bot and its cat, for the phone's message-style notification), `ao: { kind, projectId, taskId?, askId?, id }` |
| `clear` | `ids`: notification ids (`ao.id` of earlier alerts) to remove from Notification Center, at most 20 per push |

What the relay and Apple still see: that something was sent, when, to which device, the badge number and the collapse id (a hash of `ao.id`, nothing readable).

**What this protects, honestly.** Against a relay that only passes messages along, and against a leak of its logs or database, the sealing holds: nobody there can read or change what your devices say. It does not hold against the relay itself. Each device takes the other devices' public keys, and whether they are allowed, from the relay (`GET /v1/me`). It keeps the key it first saw for each device id and goes on using that one (`firstKeys`), so a key swapped later opens nothing: a device has one key for as long as it's on the account, and signing in again makes a new device. Someone who controlled the relay could still list a device of their own, which would show in the device list like any other. Device approval doesn't stop that either: the allowed state is the relay's word, and the 2-digit number is worked out from the new device's key alone, so whoever picks the key can try about 100 keys until one shows the number they want. What the number is good for: telling two requests apart, and noticing a request you didn't make when someone signed in with your email or Google account. With approval off, a new sign-in is in at once. Not built yet: each device deciding for itself about devices it hasn't seen before, and the Mac's key carried in the QR code and the pairing command.

**Device kinds.** A `computer` token (surfers-node) may only call `GET /v1/me`, `GET /v1/connect` and `POST /v1/signout`. Everything else that needs a token answers `403 not_for_computers` (never 401, which the apps read as signed out).

## Routine webhooks (`relay/src/webhooks.ts`)

| Call | Behaviour |
|---|---|
| `PUT /v1/webhooks` `{ routineId, token }` | Registers the hook's token (`hk_…`, 16 to 80 characters; only its hash is kept) for a routine. `200 { ok, url }`; 50 hooks per account |
| `DELETE /v1/webhooks/:routineId` | `204` |
| `POST /v1/hook/:token` | Public. `202 { ok, delivered, queued }`; `404` unknown token; `413` over 64 KB; `429 slow_down` past 60 posts a minute per hook |

A delivery reaches the room as `{ "t": "hook", routineId, token, event?, contentType?, body, at }`, sent only to the account's connected Macs. With no Mac connected it waits in the room (the 25 newest) until a Mac connects; a phone or a remote computer never takes it. **Not sealed:** unlike the GitHub nudges below, the relay reads a webhook's body, token and routine id, live and while they wait, and the token is part of the URL, so it can show in request logs. The Mac starts a routine only for a delivery that carries the routine's own token.

## Google connectors

Gmail, Google Calendar and Google Drive in the MCP gallery sign in with Surfers' own Google client, so nobody makes a Google Cloud project. Google's MCP servers don't let apps register themselves, and a Web client's secret can't ship in the Mac app, so the relay does the two steps that need the secret: trading the code and renewing. It keeps no Google tokens. The client is `GOOGLE_MCP_CLIENT_ID` / `GOOGLE_MCP_CLIENT_SECRET` when set, else the sign-in client (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`). Google sends the person back to the same `/v1/auth/google/callback` as Surfers sign-in. Code: `relay/src/google.ts`; Mac side `app/src/server/google-relay.ts`. People who saved their own Google Cloud client in the gallery keep signing in with it, on the Mac alone.

All three need an allowed device's token.

| Call | Answer |
|---|---|
| `POST /v1/google/start` `{ scopes, publicKey, returnTo: "local", port }` | `scopes`: ones the Gmail, Calendar and Drive connectors use (`SCOPES` in `relay/src/google.ts`). `publicKey`: a fresh X25519 public key (raw 32 bytes, base64url) for this one sign-in. `returnTo`, `port`: "Back to the app". `200 { flow, url, expiresAt }`: open `url` (offline access, so Google sends a refresh token). `400 bad_scopes` / `bad_key`; `503 google_not_set_up` |
| `POST /v1/google/finish` `{ flow, code }` | `202 { status: "waiting" }` until the browser is back with the code; then, once, `200 { status: "done", epk, sealed }`. Only the device that started it can collect it. `400 sign_in_failed` with why (cancelled, Google's error); `403 wrong_code`; `410 expired` after 10 minutes or once collected |
| `POST /v1/google/refresh` `{ refreshToken }` | `200 { access_token, expires_in?, scope?, token_type }`. `400 google_signed_out` when Google ended the sign-in (`invalid_grant`): sign in again. `502 google_error`; `429 slow_down` past 240 an hour per device |

**Sealing.** X25519 between `epk` and `publicKey`, then HKDF-SHA256 (salt `surfers-google-v1`, info the flow id) to an AES-256-GCM key. `sealed` is base64url(12-byte IV ‖ ciphertext ‖ 16-byte tag), with the flow id as additional data. Inside: `{ access_token, refresh_token, expires_in, scope, token_type }`.

**Google Cloud setup, once.** On the Google client the relay uses: tick "Use this client for an AI-powered agent"; in its project turn on `gmail.googleapis.com`, `gmailmcp.googleapis.com`, `calendar-json.googleapis.com`, `calendarmcp.googleapis.com`, `drive.googleapis.com` and `drivemcp.googleapis.com`; add the scopes from `app/src/server/mcp-catalog.ts` to the consent screen (Data access). Gmail and Drive read scopes are restricted: until Google verifies the app, only test users on the consent screen can connect, and they see an unverified-app warning.

## Instant GitHub PR webhooks (`relay/src/github-app.ts`)

Optional 1-click GitHub App webhooks so the Mac learns about CI checks, reviews and merges in under a second without users managing keys.

| Call | Behaviour |
|---|---|
| `GET /v1/github/app` | `200 { configured, slug?, installations: [{ installationId, accountLogin?, repos: "*" \| string[], updatedAt }] }` |
| `POST /v1/github/app/install` `{ returnTo: "local", port }` | `200 { state, url, expiresAt }`. Opens GitHub's 1-click App install page; `503 github_app_not_set_up` or `github_client_not_set_up` if unset on the relay; `400 update_needed` from an app that can't take the browser back |
| `GET /v1/github/callback?installation_id=&state=` | GitHub's Setup URL. Sends the person on to GitHub's "Authorize" page (PKCE) |
| `GET /v1/github/callback?code=&state=` | GitHub's Callback URL. Asks GitHub which repositories of the install this person can see, revokes the token, and sends the browser back to the app ("Back to the app") |
| `POST /v1/github/app/finish` `{ state, code }` | `202 waiting`, or `200` with the same body as `GET /v1/github/app`: the installation is linked and the Room told (`{ t: "github_app" }`). `400 link_failed` with why; `403 wrong_code`; `410 expired` |
| `DELETE /v1/github/app/:installationId` | `204`. Unlinks the installation and stops forwarding webhooks for this account |
| `POST /v1/webhooks/github` | Public GitHub webhook receiver verified via `X-Hub-Signature-256` (`GITHUB_WEBHOOK_SECRET`). Handles `installation`, `installation_repositories`, and PR/CI events (`pull_request`, `check_run`, `check_suite`, `status`, `pull_request_review`, `pull_request_review_comment`, `issue_comment`) |

**Which repositories.** A link covers what the person who made it can see: `"*"` for every repository of their own GitHub account, else a list. Webhooks for any other repository of the install don't reach their account. Someone's own account follows changes to the install; in an organisation a repository joins only the list of the person who added it, and Manage in Settings asks GitHub again.

**Sealing & offline queueing.** For each approved `mac` device on the account, Relay seals `{ repo, prNumber?, headSha?, event, action?, at }` with ephemeral X25519 → HKDF-SHA256 (salt `surfers-pr-nudge-v1`, info `id`) → AES-256-GCM (AAD `id`) and pushes `{ t: "pr_nudge", id, epk, sealed, at }` over the Room WebSocket. When a Mac is offline, the Room DO queues only the sealed ciphertexts coalesced by `sha256(accountId:repo:prNumber|headSha)` (up to 40 entries, 24h TTL) and flushes them on reconnect. Plaintext never enters the Room DO or storage.
