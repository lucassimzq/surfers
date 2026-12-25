# Relay

A small server on Cloudflare that lets your Mac and iPhone reach each other without Tailscale. It does three things:

- **Accounts.** People sign in with Apple, Google or a 6-digit email code. Ways in that share a verified email are one account. Each sign-up is one account, which gives the owner growth numbers.
- **Devices.** Each account has a list of devices (Mac, iPhone). The first device is in at once. With `DEVICE_APPROVAL=1`, every later one waits until a device already in allows it (a 2-digit number shows on both). Any device can remove the others, or delete the account.
- **One room per account.** Every device keeps a WebSocket open to its account's room (a Cloudflare Durable Object), and the room passes messages between them. The apps seal messages end to end, so the room can't read them.

**Address: https://relay.heysurfers.com** (worker `surfers-relay` on the owner's Cloudflare account).

The contract for the apps is [docs/relay-api.md](../docs/relay-api.md). The plan behind it: https://claude.ai/artifact/67UrZ44bTQ6uVoEqUAyutc

## Commands

| Command | What it does |
|---|---|
| `make relay-dev` | Runs the relay on this computer at http://localhost:8787 with a **test sign-in** (type any email, no Google). Also makes `relay/.dev.vars` the first time, with admin password `admin` |
| `make relay-check` | Typecheck and tests (part of `make check`) |
| `make relay-deploy` | Updates the database tables and puts the relay live. First time: see below |
| `make relay-push-key P8=… TEAM_ID=…` | Gives the live relay the app's APNs key for iPhone notifications, once |
| `make relay-github-app` | Gives the live relay the Surfers GitHub App's webhook secret for instant E2E-sealed PR updates. It asks you to paste it |
| `make relay-github-client` | Gives the live relay the same App's client secret, for linking an install. It asks you to paste it |

Growth numbers: open `/admin` on the relay. Counts only: accounts, new and active accounts, days used, accounts with a Mac and an iPhone, sign-ups per day and by way in, app and system versions, and the AIs connected. Behind Cloudflare Access when `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are set (see below); otherwise any user name and the password `ADMIN_PASSWORD` (10 wrong passwords in 10 minutes from one IP, then `429` for the rest of the 10 minutes).

## Put it live the first time

You need a Cloudflare account (the free plan is enough to start) and a Google Cloud project. I wrote these steps from memory of both dashboards, so menu names may have moved.

1. **Cloudflare.** Add the domain (heysurfers.com) to the Cloudflare account, so its DNS is on Cloudflare. In `relay/`: `npx wrangler login`, then `npx wrangler d1 create surfers-relay`. Put the `database_id` it prints into `wrangler.jsonc`.
2. **First deploy.** `make relay-deploy`. Wrangler puts the relay on `relay.heysurfers.com` (the `routes` entry makes the DNS record and certificate). That is its only address: `workers_dev` is off. Sign-in doesn't work yet.
3. **Google sign-in key.** In Google Cloud Console:
   - APIs & Services, OAuth consent screen: External, app name, support email. Scopes: `openid`, `email`, `profile` only. While it says Testing, only the test users you add can sign in; switch it to In production to let anyone in. (I believe these three scopes don't need Google's review. Not checked.)
   - Credentials, Create credentials, OAuth client ID, type **Web application**. Authorised redirect URI: `<relay address>/v1/auth/google/callback`.
4. **Give the relay the key.** Put the client ID in `wrangler.jsonc` under `vars.GOOGLE_CLIENT_ID`. Then `npx wrangler secret put GOOGLE_CLIENT_SECRET` and `npx wrangler secret put ADMIN_PASSWORD`.
5. `make relay-deploy` again. `GET /` on the relay should now list `"signIn": ["google"]`.

The test sign-in never works on a live address: it needs `ALLOW_TEST_SIGN_IN=1` and a localhost or `.test` host.

## Gmail, Calendar and Drive connectors

The gallery's Google servers sign in with the same Google client as Surfers sign-in, through the relay (`src/google.ts`, contract in `docs/relay-api.md`, "Google connectors"). Once, in the same Google Cloud project:

1. APIs & Services, Library: turn on Gmail API, Gmail MCP API, Google Calendar API, Calendar MCP API, Google Drive API and Drive MCP API.
2. Google Auth Platform, Clients, the Web client: tick **Use this client for an AI-powered agent**. The redirect URI is the one already there.
3. Google Auth Platform, Data access: add the Gmail, Calendar and Drive scopes listed in `app/src/server/mcp-catalog.ts`.
4. `make relay-deploy` (it adds the `google_links` table).

Gmail and Drive read access are restricted scopes: until Google verifies the app (with a yearly security assessment), only test users added under Audience can connect, and they see an unverified-app warning. To keep that review apart from sign-in, make a second Web client and set `GOOGLE_MCP_CLIENT_ID` (var) and `GOOGLE_MCP_CLIENT_SECRET` (secret); add `<relay address>/v1/auth/google/callback` to it.

## iPhone notifications

The relay sends them with the app's APNs key (`src/push.ts`). Once, with the `.p8` key from Apple Developer, Keys (tick Apple Push Notifications service):

`make relay-push-key P8="$HOME/Downloads/AuthKey_<KeyID>.p8" TEAM_ID=<Team ID>`, then `make relay-deploy` (it adds the push token columns). Dragging the .p8 file into Terminal pastes its full path (quote it if it has spaces); `~` works too.

It stores `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID` as secrets. The topic is `APNS_TOPIC` in `wrangler.jsonc`, the iPhone app's bundle id. Without the key, `POST /v1/push/send` answers 503 and nothing else changes. One key works for development and App Store builds; the phone says which Apple server to use when it signs up.

## Email codes

The relay emails 6-digit sign-in codes (`src/email.ts`) through Cloudflare Email Service; the `send_email` binding `EMAIL` is on in `wrangler.jsonc`. Codes last 10 minutes and allow 5 tries; one address gets at most 10 codes an hour, one IP 5 (an IPv6 /64 counts as one IP), and everyone together 500 a day (`vars.EMAIL_DAILY_LIMIT` changes it). Past that, or when Cloudflare says its own daily quota is used up, the apps show "busy" (`503 email_busy`).

Once, before the first deploy with the binding:

1. **Workers Paid** (Workers & Pages, Plans). The free plan only emails verified destination addresses, so strangers would get nothing. Paid includes 3,000 emails a month, then $0.35 per 1,000.
2. Compute, Email Service, Email Sending, **Onboard Domain**, pick the domain, Done. It adds MX and SPF on `cf-bounce.<domain>`, DKIM on `cf-bounce._domainkey.<domain>`, and `_dmarc` (`p=reject`) if there's none. The root MX and SPF (forwarding) stay as they are.
3. `make relay-deploy`. `GET /` now lists `email`. Codes come from `vars.EMAIL_FROM` (`"Surfers <hello@heysurfers.com>"`).

No secret is needed. Fallback: `npx wrangler secret put RESEND_API_KEY` sends through Resend when there's no binding (still needs a domain verified there). Locally (`make relay-dev`) and in tests, the test relay answers `testCode` instead of sending, even with the binding.

## Sign in with Apple

In Apple Developer, Certificates, Identifiers & Profiles:

1. The iPhone app's App ID (`com.heysurfers.ios`): tick **Sign in with Apple**. Set `vars.APPLE_BUNDLE_ID` to `"com.heysurfers.ios"`. The phone uses the native sheet and posts Apple's token to `POST /v1/auth/apple`.
2. For the Mac's browser flow: Identifiers, **Services IDs**, new one (`com.heysurfers.web`), tick Sign in with Apple, primary App ID above, domain `relay.heysurfers.com`, return URL `https://relay.heysurfers.com/v1/auth/apple/callback`. Set `vars.APPLE_SERVICE_ID` to it.
3. `make relay-deploy`. `GET /` now lists `apple`.

The relay checks Apple's ID token against Apple's published keys and never exchanges the code, so no Apple key file is needed.

## Device approval

`vars.DEVICE_APPROVAL` is `"1"`: a new device waits until one already on the account allows it. Devices signed in before stay in. Someone without their other device gets in after 24 hours if none of their devices says no (`src/wait.ts`); that button is in the apps from 0.2.0. To switch it off, take the line out and deploy. `make relay-dev` leaves it off unless you pass `APPROVAL=1`; the tests turn it on only where they check it.

## Back to the app

A browser step (signing in, linking another way in, a Google connector, the GitHub App) ends on the device that started it: the relay sends the browser to the app there with a one-time code, and only that code finishes the step (`src/same-device.ts`, contract in `docs/relay-api.md`). Apps ask for it from 0.4.0 on.

`vars.SAME_DEVICE: "1"` makes the code required. Turn it on once the first release that asks for the code is out: add it to `wrangler.jsonc` and deploy. From then on an older app that starts a browser step is told to update (signing in with an email code still works in it), and GitHub installs linked before 0.4.0 stop counting until someone presses Enable again, with the usual polling meanwhile. Devices already signed in stay in.

## Instant GitHub PR webhooks

Users can turn on instant (<1s) PR updates under Settings → Account → GitHub without setting up keys or webhook URLs (`src/github-app.ts`, contract in `docs/relay-api.md`). The relay verifies GitHub's HMAC signature, seals a compact nudge to each Mac's X25519 public key, and delivers it live (or coalesces it by hashed repo#pr while the Mac sleeps). Once, on GitHub:

1. Create a GitHub App at `https://github.com/settings/apps/new` (e.g. `Surfers PR`). Leave **Request user authorization (OAuth) during installation** unticked.
2. **Setup URL (required):** `https://relay.heysurfers.com/v1/github/callback` and tick **Redirect on update**. GitHub sends the install's `installation_id` and the Mac's `state` here.
   **Callback URL (required):** the same address. From the Setup URL the relay sends the person on to GitHub's "Authorize" page, and GitHub answers here. The relay then asks GitHub which repositories of that install this person can see, links only those, and revokes the token it asked with.
3. **Webhook:** Active, URL `https://relay.heysurfers.com/v1/webhooks/github`, with a strong random webhook secret (`openssl rand -hex 32`).
4. **Repository permissions (read-only):** Pull requests, Checks, Commit statuses, Issues (the `Issue comment` event needs it; GitHub sends PR conversation comments as issue comments), Metadata.
5. **Subscribe to events:** `Pull request`, `Pull request review`, `Pull request review comment`, `Issue comment`, `Check run`, `Check suite`, `Status`. Installation events come without ticking anything.
6. **Where can this GitHub App be installed:** Any account, so every Surfers user can install it.
7. **Client secret:** on the App's General page, Client secrets, **Generate a new client secret**. Run `make relay-github-client` and paste it. Put the App's Client ID (public) in `vars.GITHUB_CLIENT_ID`. Without them nobody can link a new install (`503 github_client_not_set_up`); installs already linked keep working.
8. Run `make relay-github-app` and paste the webhook secret, set `vars.GITHUB_APP_SLUG` in `relay/wrangler.jsonc` to the App's URL slug (`github.com/apps/<slug>`), and deploy (`make relay-deploy`, or merge to main). The relay needs both before Settings → Account → GitHub shows Enable. Check: `POST /v1/webhooks/github` with no signature answers 401 `invalid_signature` (503 means the secret isn't set).

## Cloudflare Access on /admin

Zero Trust, Access, Applications, add a self-hosted app for `<relay host>/admin` with a policy that only lets your email in. Put the team domain (`<team>.cloudflareaccess.com`) in `vars.ACCESS_TEAM_DOMAIN` and the app's AUD tag in `vars.ACCESS_AUD`, then deploy. The relay checks Access's signed token on every visit, and the password stops working.
