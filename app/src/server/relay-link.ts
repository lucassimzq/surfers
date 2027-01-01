/**
 * Your account and devices, through the relay (relay/ in this repo, contract in docs/relay-api.md).
 *
 * Signing in (Apple, Google or an email code) adds this Mac to your account; Surfers needs an account, so a Mac
 * that isn't signed in shows the welcome screen first. When the account already has a device, this Mac waits until
 * you allow it there (the same 2-digit number on both screens). Your iPhone signs in with the same account and
 * reaches this Mac from anywhere: both keep a WebSocket open to the account's room on the relay, and every
 * request and answer between them is sealed end to end (relay-crypto.ts), so the relay passes them along unread.
 *
 * Trust: a request is answered only when it opens with the key of a Mac or iPhone on your account (the relay lists
 * them and their keys, so this holds against everyone but the relay itself), only once (relay-crypto.ts, Replays),
 * and only for the routes in PHONE_ROUTES. A remote computer (surfers-node) is never answered: it only answers this
 * Mac. Signing in is optional; nothing listens until you do.
 */
import { isDev } from './channel.js';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import { type BackHere, BrowserStep, POLL_MS } from './browser-step.js';
import { PhoneLive } from './phone-live.js';
import type { LiveWork, WorkPush, WorkSent } from './live-work.js';
import { HttpError } from './store.js';
import type { Secrets } from './secrets.js';
import { type KeyPair, type KnownKeys, type PrNudge, Parts, Replays, firstKeys, newKeyPair, open, openPrNudge, seal, sharedKey, split } from './relay-crypto.js';
import { keepPulse, PULSE } from './relay-pulse.js';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { type ScreenSource, ScreenStreams, deviceWho, fileFor } from './screen-relay.js';
import { screenPath } from './sandbox-proxy.js';
import type { GitHubAppInstallation, GitHubAppStatus, LiveText, RelayCounts, RelayDeviceView, RelayMethod, RelayView, RemoteAccountSummary } from '../shared/types.js';
import { MAC } from './platform.js';

export const RELAY_URL = process.env.SURFERS_RELAY_URL || 'https://relay.heysurfers.com';

/**
 * What another device of yours may call on the app's API: most of what the Mac window does day to day.
 * Everything else answers 404. Left on the Mac on purpose: keys and sign-ins (Accounts), the MCP server
 * library and its secrets, installing or removing sandboxes, and your account and devices. A phone can never
 * read a secret.
 */
export const PHONE_ROUTES: [string, RegExp][] = [
  ['GET', /^\/api\/state$/],
  // The chat a phone has open, for the words being written there: answered right here (answer()), since it is about the phone.
  ['POST', /^\/api\/live\/watch$/],
  // The work it shows on its Lock Screen: answered there too.
  ['POST', /^\/api\/live\/work$/],
  // A page a crew member is writing, as far as it is (PhoneLive names it).
  ['GET', /^\/api\/pages\/writing\/[\w-]+$/],
  ['GET', /^\/api\/state\/delta$/],
  ['GET', /^\/api\/state\/window$/],
  ['GET', /^\/api\/usage\/days$/],
  // Main agents: who can do the work and which models each offers, and the default for new projects.
  // Connecting an agent (sign-ins, keys, installs) stays on the Mac, where it runs.
  ['GET', /^\/api\/agents$/],
  ['POST', /^\/api\/agents\/default$/],
  // Ask an AI for its models again (Try again under a list that couldn't load); the Mac's own route checks the name.
  ['POST', /^\/api\/agents\/[\w-]+\/models$/],
  // Sign in again after a sign-in expired: the phone only starts it; it opens on the Mac (Terminal or browser).
  ['POST', /^\/api\/agents\/[\w-]+\/sign-in-again$/],
  // The update card: its buttons. The computer does the updating.
  ['POST', /^\/api\/updates\/(install|later|undo-later|close)$/],
  // Avatars: the faces on offer.
  ['GET', /^\/api\/avatars$/],
  // Projects and bots: make, change, stop, delete, talk to.
  ['POST', /^\/api\/projects$/],
  ['PUT', /^\/api\/projects\/order$/],
  ['PATCH', /^\/api\/projects\/[\w-]+$/],
  ['DELETE', /^\/api\/projects\/[\w-]+$/],
  ['POST', /^\/api\/projects\/[\w-]+\/(messages|seen|unread|stop|uploads|retry|computer\/open|queue\/resume|queued)$/],
  // A bot's access card: give it what it asked for, or not now.
  ['POST', /^\/api\/access\/[\w-]+$/],
  // Groups and their threads: make, change, delete, post, answer "keep going?", stop, mark seen.
  ['POST', /^\/api\/groups$/],
  ['PATCH', /^\/api\/groups\/[\w-]+$/],
  ['DELETE', /^\/api\/groups\/[\w-]+$/],
  ['POST', /^\/api\/groups\/[\w-]+\/(messages|seen|unread)$/],
  ['POST', /^\/api\/threads\/[\w-]+\/(messages|answer|stop|seen|resolve)$/],
  // Reply in thread / Move to a thread in a bot's chat: starts (or finds) the task under that message.
  ['POST', /^\/api\/messages\/[\w-]+\/thread$/],
  // Your emoji on an agent's reply.
  ['POST', /^\/api\/messages\/[\w-]+\/react$/],
  // Queued prompts: edit, cancel, promote to send now.
  ['PATCH', /^\/api\/queued\/[\w-]+$/],
  ['DELETE', /^\/api\/queued\/[\w-]+$/],
  ['POST', /^\/api\/queued\/[\w-]+\/send-now$/],
  // Routines: list, create, update, delete, run now, global safeguards.
  ['GET', /^\/api\/routines$/],
  ['POST', /^\/api\/routines$/],
  ['PATCH', /^\/api\/routines\/[\w-]+$/],
  ['DELETE', /^\/api\/routines\/[\w-]+$/],
  ['POST', /^\/api\/routines\/[\w-]+\/run$/],
  ['PATCH', /^\/api\/routine-settings$/],
  // App-managed background jobs: read log tail or stop a running job.
  ['GET', /^\/api\/jobs\/[\w-]+\/log$/],
  ['POST', /^\/api\/jobs\/[\w-]+\/stop$/],
  // Workflows: write, change, delete. Projects and bots pick one through PATCH /api/projects.
  ['POST', /^\/api\/workflows$/],
  ['PATCH', /^\/api\/workflows\/[\w-]+$/],
  ['DELETE', /^\/api\/workflows\/[\w-]+$/],
  // One-time tips you've seen, shared with the Mac.
  ['POST', /^\/api\/tips$/],
  ['GET', /^\/api\/projects\/[\w-]+\/files\/f_[\w-]+\/[^/]+$/],
  // Picking a project's folders: the folders inside your home folder, by name.
  ['GET', /^\/api\/folders$/],
  ['POST', /^\/api\/folders\/describe$/],
  // Tasks: talk to, answer, change model, stop, delete, review, merge, open a pull request, send back.
  ['PATCH', /^\/api\/tasks\/[\w-]+$/],
  ['DELETE', /^\/api\/tasks\/[\w-]+$/],
  ['POST', /^\/api\/tasks\/[\w-]+\/(messages|answer|seen|stop|retry|merge|merge-task|open-pr|send-back|done|update-base|queue\/resume|queued)$/],
  // Task copies: Project settings and Settings, Storage.
  ['GET', /^\/api\/projects\/[\w-]+\/copy-settings$/],
  // Details, Commits as: who the project's commits are by (a name and email, never a secret; agents can set it too).
  ['GET', /^\/api\/projects\/[\w-]+\/commit-as$/],
  ['PUT', /^\/api\/projects\/[\w-]+\/commit-as$/],
  ['GET', /^\/api\/copies$/],
  ['POST', /^\/api\/copies\/remove$/],
  // Forms an agent asked: the draft is shared with the Mac, then sent.
  ['POST', /^\/api\/forms\/[\w-]+\/(draft|answer)$/],
  ['GET', /^\/api\/tasks\/[\w-]+\/review$/],
  // The PR workspace: a task's or a pull request's changes, all their diffs or one file's, checks, reviews, a CI log, re-run, untrack.
  ['GET', /^\/api\/tasks\/[\w-]+\/changes(\/(file|diffs))?$/],
  ['GET', /^\/api\/prs\/[\w-]+\/(changes|file|diffs|details)$/],
  ['GET', /^\/api\/pr-card$/],
  ['GET', /^\/api\/prs\/[\w-]+\/checks\/[\w-]+\/log$/],
  ['POST', /^\/api\/prs\/[\w-]+\/(untrack|autofix|fix|checks\/[\w-]+\/rerun)$/],
  // Settings, Pull requests: autofix on or off for every pull request (not the rest of PATCH /api/settings).
  ['PATCH', /^\/api\/settings\/pr-autofix$/],
  // The files a task wrote, for the viewer: text, diff, or an image or PDF.
  ['GET', /^\/api\/tasks\/[\w-]+\/files\/(text|raw)$/],
  ['GET', /^\/api\/tasks\/[\w-]+\/diff$/],
  ['GET', /^\/api\/chat-file\/(info|text|raw)$/],
  // Skills library (SKILL.md playbooks per crew and shared).
  ['GET', /^\/api\/projects\/[\w-]+\/skills$/],
  ['POST', /^\/api\/projects\/[\w-]+\/skills$/],
  ['PATCH', /^\/api\/skills\/[\w-]+$/],
  ['DELETE', /^\/api\/skills\/[\w-]+$/],
  ['POST', /^\/api\/skills\/[\w-]+\/seen$/],
  ['POST', /^\/api\/prs\/refresh$/],
  // Memory and live bot data stores.
  ['GET', /^\/api\/projects\/[\w-]+\/data$/],
  ['POST', /^\/api\/projects\/[\w-]+\/data\/mutate$/],
  ['POST', /^\/api\/messages\/[\w-]+\/undo-data$/],
  ['POST', /^\/api\/notes$/],
  ['POST', /^\/api\/notes\/[\w-]+\/keep$/],
  ['DELETE', /^\/api\/notes\/[\w-]+$/],
  ['PATCH', /^\/api\/notes\/[\w-]+$/],
  ['POST', /^\/api\/projects\/[\w-]+\/memory\/seen$/],
  ['POST', /^\/api\/messages\/[\w-]+\/undo-memory$/],
  // The memory library: files and folders of both libraries, and sorting older notes into files.
  ['GET', /^\/api\/projects\/[\w-]+\/memory(\/(markdown|changes))?$/],
  ['POST', /^\/api\/projects\/[\w-]+\/memory\/(files|folders\/move|folders\/delete|sort|sort\/accept)$/],
  ['DELETE', /^\/api\/projects\/[\w-]+\/memory\/sort$/],
  ['GET', /^\/api\/memory\/files\/[\w-]+$/],
  ['PATCH', /^\/api\/memory\/files\/[\w-]+$/],
  ['DELETE', /^\/api\/memory\/files\/[\w-]+$/],
  ['POST', /^\/api\/memory\/files\/[\w-]+\/(seen|notes)$/],
  ['POST', /^\/api\/memory\/(restore|tidy)$/],
  ['POST', /^\/api\/memory\/changes\/[\w-]+\/undo$/],
  // Sandboxes that exist: see, rename, start, stop. Their screens are answered in RelayLink.answer (screen-relay.ts).
  ['GET', /^\/api\/computers$/],
  ['PATCH', /^\/api\/computers\/[\w-]+$/],
  ['PATCH', /^\/api\/computers\/remote\/[\w-]+$/],
  ['POST', /^\/api\/computers\/[\w-]+\/(start|stop)$/],
  // Docker isn't running: open Docker Desktop on the Mac, then start that sandbox once it is up.
  ['POST', /^\/api\/computers\/docker\/open$/],
];

/** Headers a phone may pass to the app's API. The rest are dropped. */
const PASS_HEADERS = ['content-type', 'x-surfers-name', 'x-ao-name']; // x-ao-name: phones from before the rename
/** Answers bigger than this aren't sent (a huge file). The phone says so. */
const MAX_ANSWER = 25 * 1024 * 1024;
/** How often the app asks whether a sign-in went through. The tests ask far more often (vite.config.ts), so they don't sit it out. */
/** JSON and text answers at least this big go deflated to a phone that asks for it (accept-encoding: deflate). */
const DEFLATE_FROM = 1024;
const deflateRaw = promisify(zlib.deflateRaw);

/**
 * The answer as it goes to the phone: deflated (raw DEFLATE, RFC 1951, what Apple's COMPRESSION_ZLIB reads) with
 * content-encoding: deflate when the phone asked for it and it is JSON or text worth squeezing; otherwise as it is.
 * GET /api/state shrinks about 4x. Older phones never ask, so they keep getting plain answers.
 */
export async function encodeAnswer(answer: LocalAnswer, acceptEncoding: string | undefined): Promise<LocalAnswer> {
  const type = answer.headers['content-type'] || '';
  if (!/(^|[\s,])deflate([\s,;]|$)/i.test(acceptEncoding || '') || answer.body.length < DEFLATE_FROM || !/json|^text\//i.test(type)) return answer;
  const body = await deflateRaw(answer.body);
  return { status: answer.status, headers: { ...answer.headers, 'content-encoding': 'deflate' }, body };
}

export interface LocalAnswer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

interface Saved {
  account?: { id: string; email: string | null; name: string | null; methods?: string[]; logins?: { provider: string; email: string | null }[] };
  deviceId?: string;
  /** Signed in, but another device of the account hasn't allowed this Mac yet. */
  waiting?: boolean;
  /** "Use offline" on the welcome: the app works on this Mac alone, and stays that way after a restart until you sign in. */
  local?: boolean;
  /** Devices that got in without your Allow and that you said are yours ("It's mine"). */
  mine?: string[];
  /** The key each device was first seen with (firstKeys). */
  known?: KnownKeys;
}
interface RelayDevice {
  id: string;
  name: string;
  kind: string;
  publicKey: string;
  createdAt: number;
  lastSeenAt: number | null;
  /** The phone signed up for notifications with the relay (PUT /v1/push). */
  push?: boolean;
  /** approved, waiting (asks to join) or denied. Older relays leave it out: every device is in. */
  state?: string;
  model?: string | null;
  osVersion?: string | null;
  place?: string | null;
  /** Waiting: when it gets in without your other device, if nobody says no. */
  waitUntil?: number | null;
  /** In: it got in that way. */
  letInAt?: number | null;
}
/** What the relay answers when a way in worked (docs/relay-api.md, "Signed in"). */
interface SignedIn {
  status?: string;
  token?: string;
  account?: Saved['account'];
  device?: { id: string };
  message?: string;
}
/** How soon to ask again whether you're in: quickly while someone may be about to click Allow, less over a day. */
export const waitPoll = (until: number | null) => (until && until - Date.now() > 60_000 ? 5000 : POLL_MS);
const isMethod = (m: string): m is RelayMethod => m === 'apple' || m === 'google' || m === 'email';
/** A device that may hear from this Mac: allowed on the account (an older relay has no states, so all are). */
const allowed = (d: RelayDevice) => !d.state || d.state === 'approved';
/**
 * Kinds of device that may use this Mac's API through the room: your iPhone, another Mac of yours, or a remote
 * desktop viewer ('viewer'). A remote computer (kind "computer", surfers-node) runs pages a bot opened and keeps
 * its key in a file on a server, so it is a tool this Mac drives, never the other way round.
 */
const DRIVES_THIS_MAC = new Set(['iphone', 'mac', 'viewer']);
/** A way in open in the browser (browser-step.ts). */
interface InBrowser {
  method: 'apple' | 'google';
  step: { url: string; cancel(): void };
}
/** Proof that this app started a browser sign-in: the relay gets the challenge first and the verifier at the end. */
function proof() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

export class RelayLink {
  private saved: Saved = {};
  private token: string | undefined;
  private keys: KeyPair | undefined;
  private devices: RelayDevice[] = [];
  private online = new Set<string>();
  private ws: WebSocket | null = null;
  private connected = false;
  private retry: NodeJS.Timeout | null = null;
  /** Stops watching the connection (relay-pulse.ts). */
  private quiet: (() => void) | null = null;
  /** Shorter in tests. */
  pulse = PULSE;
  private backoff = 1000;
  private signingIn: InBrowser | null = null;
  /** Settings, "Link": a way in open in the browser to join this account, and what went wrong last time. */
  private linking: InBrowser | null = null;
  private linkProblem: { method: 'apple' | 'google'; message: string } | null = null;
  private problem = '';
  private stopped = false;
  private parts = new Parts();
  /** Requests already answered, so one the relay recorded can't be run again. */
  private replays = new Replays();
  private keyCache = new Map<string, Buffer>();
  /** Outbound E2E RPC calls waiting for a remote computer's sealed node_res reply. */
  private pending = new Map<string, { deviceId: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** What the relay offers (GET /), or null before it answered. */
  private offers: string[] | null = null;
  /** The relay answered lately. False: offline, so the welcome can't sign in yet. */
  private reachable: boolean | null = null;
  private checker: NodeJS.Timeout | null = null;
  /** An email code was sent and the welcome asks for it. */
  private email: { address: string; testCode?: string } | null = null;
  /** Waiting for another device of yours to allow this Mac: the number both screens show. */
  private waitNumber: string | null = null;
  /** It gets in by itself at this time if nobody says no (askToWait). */
  private waitUntil: number | null = null;
  private waitTimer: NodeJS.Timeout | null = null;
  /** Another device said no (denied) or nobody answered in 30 minutes (expired). */
  private refused: 'denied' | 'expired' | null = null;
  /** "Use offline" on the welcome: the app opens without an account. Kept in relay.json (local) until you sign in. */
  private skipped = false;
  /** What was last sent with PUT /v1/me, so it goes again only when it changes. */
  private reported = '';

  /** Last badge summary pushed to connected viewer devices, re-sent when a new viewer joins. */
  private lastSummary: RemoteAccountSummary | null = null;
  private lastLiveSent = new Map<string, number>();
  /** What every chat's crew is writing right now. Set by the server. */
  liveNow: () => LiveText[] = () => [];
  /** The replies being written, for a phone that has their chat open. */
  private phoneLive = new PhoneLive((to, ev) => void this.sealTo(to, { t: 'live', ev }), () => this.liveNow());

  /** What the relay does beyond its first version, from GET /v1/me. An older one says nothing. */
  private can = new Set<string>();
  /** Work your phones show on their Lock Screen. Set by the server. */
  work: LiveWork | null = null;

  /** Called when something Settings, Devices shows has changed. */
  onChange = () => {};
  /** Called when one of your devices comes online (the phone app opened or came back to the front). Set by the server. */
  onDeviceOnline = () => {};
  /** Opens a link in the browser. Set by the server. */
  openUrl: (url: string) => void = () => {};
  /** One call to the app's own API, after this file's checks. Set by the server. */
  local: (method: string, path: string, headers: Record<string, string>, body: Buffer | null) => Promise<LocalAnswer> = async () => ({ status: 404, headers: {}, body: Buffer.alloc(0) });
  /** The Mac's own /api/accounts, trimmed to yes or no for the phone. Set by the server. */
  accounts: () => Promise<unknown> = async () => ({});
  /** What Surfers counts about this Mac (app and macOS versions, model, the AIs you connected). Set by the server. */
  counts: () => Promise<RelayCounts> = async () => ({});
  /** The Mac's sandboxes, for their screens. Set by the server. */
  screens: ScreenSource | null = null;
  /** Sandbox screens your devices are watching, through the room. */
  private streams = new ScreenStreams(
    () => this.screens,
    (to, msg) => void this.sealTo(to, msg),
    () => this.ws?.bufferedAmount ?? 0,
  );
  /** Surfers needs an account before the app opens. Off on the fake engine, so demos and tests skip the welcome. */
  required = true;

  constructor(
    private dataDir: string,
    private secrets: Secrets,
    private base = RELAY_URL,
    private fetcher: typeof fetch = fetch,
  ) {
    try {
      this.saved = JSON.parse(fs.readFileSync(this.file(), 'utf8'));
    } catch {
      /* never signed in */
    }
    this.skipped = !!this.saved.local;
  }

  private file() {
    return path.join(this.dataDir, 'relay.json');
  }
  private save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.file(), JSON.stringify(this.saved), { mode: 0o600 });
  }

  /** Picks up a sign-in from an earlier run and connects. */
  async start() {
    this.stopped = false;
    const [token, key] = await Promise.all([this.secrets.get('relay-token'), this.secrets.get('relay-key')]);
    const [publicKey, privateKey] = (key || '').split('.');
    if (!token || !publicKey || !privateKey || !this.saved.deviceId) return void this.checkRelay();
    this.token = token;
    this.keys = { publicKey, privateKey };
    if (this.saved.waiting) return this.wait();
    this.onChange();
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.cancelSignIn();
    this.cancelLink();
    this.installing?.cancel();
    this.hangUp();
    if (this.checker) clearTimeout(this.checker);
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.checker = this.waitTimer = null;
  }

  /**
   * Asks the relay what it offers (GET /). Signed out, it asks again every 15 seconds while it can't be reached,
   * so the welcome's buttons come back by themselves when the Mac is online again.
   */
  async checkRelay(): Promise<void> {
    if (this.checker) clearTimeout(this.checker);
    this.checker = null;
    if (this.stopped) return;
    let offers: string[] | null = null;
    try {
      const r = await this.fetcher(this.base + '/', { signal: AbortSignal.timeout(8000) });
      const b = (await r.json().catch(() => ({}))) as { signIn?: unknown };
      if (r.ok) offers = Array.isArray(b.signIn) ? b.signIn.filter((x): x is string => typeof x === 'string') : ['google'];
    } catch {
      /* offline */
    }
    const changed = (offers !== null) !== this.reachable || JSON.stringify(offers || this.offers) !== JSON.stringify(this.offers);
    this.reachable = offers !== null;
    if (offers) this.offers = offers;
    if (changed) this.onChange();
    if (!this.reachable && !this.token && !this.stopped) this.checker = setTimeout(() => void this.checkRelay(), 15_000);
  }

  view(): RelayView {
    const me = this.saved.deviceId;
    const signedIn = !!this.token && !this.waitNumber && !this.refused;
    const a = this.saved.account;
    return {
      signedIn,
      required: this.required,
      reachable: this.reachable ?? undefined,
      // The local relay's test sign-in stands in for Apple and Google (provider()), so both buttons show there.
      offers: (this.offers?.includes('test') ? ['apple', 'google', ...this.offers] : this.offers || ['apple', 'google', 'email']).filter(
        (m, i, all): m is RelayMethod => (m === 'apple' || m === 'google' || m === 'email') && all.indexOf(m) === i,
      ),
      skipped: this.skipped || undefined,
      signingIn: this.signingIn ? { url: this.signingIn.step.url, method: this.signingIn.method } : undefined,
      email: this.email && !this.token ? { ...this.email } : undefined,
      waiting: this.waitNumber ? { number: this.waitNumber, ...(this.waitUntil ? { until: this.waitUntil } : {}) } : undefined,
      refused: this.refused || undefined,
      account: this.token && a ? { id: a.id, email: a.email, name: a.name, methods: (a.methods || []).filter(isMethod), logins: (a.logins || []).flatMap((l) => (isMethod(l.provider) ? [{ method: l.provider, email: l.email ?? null }] : [])) } : undefined,
      linking: this.linking ? { url: this.linking.step.url, method: this.linking.method } : undefined,
      linkProblem: this.linkProblem && signedIn ? { ...this.linkProblem } : undefined,
      connected: this.connected,
      problem: this.problem || undefined,
      devices: signedIn
        ? this.devices
            .filter((d) => d.state !== 'denied')
            .map((d): RelayDeviceView => ({
              id: d.id,
              name: d.name,
              kind: d.kind === 'iphone' ? 'iphone' : d.kind === 'mac' ? 'mac' : d.kind === 'viewer' ? 'viewer' : 'computer',
              me: d.id === me,
              online: d.id === me ? this.connected : allowed(d) && this.online.has(d.id),
              lastSeenAt: d.lastSeenAt,
              push: d.id !== me && !!d.push,
              ...(d.state === 'waiting' ? { waiting: true, number: pairNumber(d.publicKey), ...(d.waitUntil ? { waitUntil: d.waitUntil } : {}) } : {}),
              ...(this.gotIn(d) ? { gotIn: true } : {}),
              ...(d.model ? { model: d.model } : {}),
              ...(d.place ? { place: d.place } : {}),
              createdAt: d.createdAt,
            }))
        : [],
    };
  }

  /** A device got in while this Mac was already on the account, nobody said no, and you haven't said it's yours. */
  private gotIn(d: RelayDevice): boolean {
    if (!d.letInAt || d.id === this.saved.deviceId || !allowed(d)) return false;
    const me = this.devices.find((x) => x.id === this.saved.deviceId);
    return !!me && d.letInAt > me.createdAt && !this.saved.mine?.includes(d.id);
  }

  /** "It's mine": no more warnings about this one here. */
  knowDevice(id: string) {
    if (!this.devices.some((d) => d.id === id)) throw new HttpError(404, 'That device is gone.');
    this.saved.mine = [...new Set([...(this.saved.mine || []), id])].filter((x) => this.devices.some((d) => d.id === x));
    this.save();
    this.onChange();
  }

  /* ───────────── Signing in ───────────── */

  /** Opens Apple or Google in the browser; the relay sends it back here when you're done (browser-step.ts). */
  async signIn(method: 'apple' | 'google' = 'google'): Promise<void> {
    if (this.token) throw new HttpError(400, `This ${MAC} is already signed in.`);
    this.cancelSignIn();
    this.email = null;
    const { verifier, challenge } = proof();
    const keys = newKeyPair();
    const step = await BrowserStep.start<SignedIn>({
      start: (back) =>
        this.call('POST', '/v1/auth/start', { provider: this.provider(method), challenge, ...back }).catch((e: HttpError) => {
          throw new HttpError(e.status === 400 ? 400 : 502, e.message);
        }) as Promise<{ flow: string; url: string; expiresAt: number }>,
      collect: async (flow, code) => {
        const got = (await this.call('POST', '/v1/auth/finish', { flow, verifier, code, device: await this.device(keys) })) as SignedIn;
        if (got.status === 'waiting') return undefined;
        if (!got.token || !got.device) throw new Error('Sign-in didn’t finish. Try again.');
        return got;
      },
      done: (got) => this.signedIn(got, keys),
      failed: (message) => {
        this.problem = message;
        this.signingIn = null;
        this.onChange();
      },
      title: 'You’re signed in',
      timedOut: 'The sign-in ran out of time. Try again.',
    });
    this.cancelSignIn();
    this.signingIn = { method, step };
    this.problem = '';
    this.openUrl(step.url);
    this.onChange();
  }

  /** The way in asked for, or the local test sign-in when SURFERS_RELAY_URL points at `make relay-dev`. */
  private provider(method: 'apple' | 'google') {
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(this.base) ? 'test' : method;
  }

  /**
   * This computer, as it introduces itself when signing in. The kind stays 'mac' on Windows too: to the relay and
   * the iPhone it means "the desktop app" (the phone looks for it by that word), and 'computer' is a sandbox server.
   */
  private async device(keys: KeyPair) {
    const c = await this.counts().catch((): RelayCounts => ({}));
    return { name: macName(), kind: 'mac', publicKey: keys.publicKey, ...(c.model ? { model: c.model } : {}), ...(c.appVersion ? { appVersion: c.appVersion } : {}), ...(c.osVersion ? { osVersion: c.osVersion } : {}) };
  }

  /** Emails a 6-digit code (Continue with email). The code is typed on the next screen. */
  async emailStart(address: string): Promise<void> {
    if (this.token) throw new HttpError(400, `This ${MAC} is already signed in.`);
    const email = address.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'That doesn’t look like an email address.');
    this.cancelSignIn();
    const r = (await this.call('POST', '/v1/auth/email/start', { email })) as { testCode?: string };
    this.email = { address: email, ...(typeof r?.testCode === 'string' ? { testCode: r.testCode } : {}) };
    this.problem = '';
    this.onChange();
  }

  /** Checks the code from the email. Right: signed in (or waiting for approval). Wrong: says how many tries are left. */
  async emailVerify(code: string): Promise<void> {
    const e = this.email;
    if (!e) throw new HttpError(400, 'Ask for a code first.');
    const keys = newKeyPair();
    let r: Response;
    try {
      r = await this.fetcher(this.base + '/v1/auth/email/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: e.address, code: code.replace(/\D/g, ''), device: await this.device(keys) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Can’t reach the sign-in server. Check your internet connection.');
    }
    const body = (await r.json().catch(() => ({}))) as SignedIn & { error?: string; triesLeft?: number };
    if (r.status === 410) throw new HttpError(410, 'That code ran out. Send a new one.');
    if (body.error === 'wrong_code') throw new HttpError(400, `That code isn’t right.${typeof body.triesLeft === 'number' ? ` ${body.triesLeft} ${body.triesLeft === 1 ? 'try' : 'tries'} left.` : ''}`);
    if (!r.ok || !body.token || !body.device) throw new HttpError(r.status >= 500 ? 502 : 400, body.message || 'Sign-in didn’t finish. Try again.');
    if (this.email !== e) return;
    this.email = null;
    await this.signedIn(body, keys);
  }

  /** "Use a different email": back to the buttons. */
  emailCancel() {
    this.email = null;
    this.onChange();
  }

  /** Keeps what a way in gave (the token is a secret), then connects, or waits for another device to allow this Mac. */
  private async signedIn(body: SignedIn, keys: KeyPair) {
    await this.secrets.set('relay-token', body.token!);
    await this.secrets.set('relay-key', `${keys.publicKey}.${keys.privateKey}`);
    this.token = body.token;
    this.keys = keys;
    this.saved = { account: body.account, deviceId: body.device!.id, ...(body.status === 'waiting_for_approval' ? { waiting: true } : {}) };
    this.save();
    this.signingIn = null;
    this.skipped = false;
    if (this.checker) clearTimeout(this.checker);
    this.checker = null;
    if (this.saved.waiting) return this.wait();
    this.connect();
    this.onChange();
  }

  /** Waiting for approval: asks GET /v1/me every 2 seconds until another device of yours allows or refuses this Mac. */
  private wait() {
    if (!this.keys) return;
    this.waitNumber = pairNumber(this.keys.publicKey);
    this.refused = null;
    this.onChange();
    const ask = async () => {
      this.waitTimer = null;
      if (!this.token || this.stopped || !this.waitNumber) return;
      try {
        const me = (await this.call('GET', '/v1/me')) as { status?: string; account?: Saved['account']; device?: RelayDevice; devices?: RelayDevice[] };
        if (!this.waitNumber) return;
        const until = me.device?.waitUntil ?? null;
        if (until !== this.waitUntil) {
          this.waitUntil = until;
          this.onChange();
        }
        if (me.account) this.saved.account = me.account;
        if (me.status === 'denied' || me.status === 'expired') {
          this.waitNumber = null;
          this.refused = me.status;
          return this.onChange();
        }
        if (me.status === 'approved' || me.devices) {
          this.waitNumber = null;
          delete this.saved.waiting;
          if (me.devices) this.takeDevices(me.devices);
          this.save();
          this.connect();
          return this.onChange();
        }
      } catch {
        // Offline for a moment, or signed out (call() forgets the sign-in on 401): ask again while still waiting.
      }
      if (this.token && this.waitNumber) this.waitTimer = setTimeout(() => void ask(), waitPoll(this.waitUntil));
    };
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => void ask(), POLL_MS);
  }

  /** "I don't have my other device": the relay tells the others, and this one is in after 24 hours if none says no. */
  async askToWait() {
    if (!this.token || !this.waitNumber) throw new HttpError(400, `This ${MAC} isn't waiting to be allowed.`);
    const got = (await this.call('POST', '/v1/me/wait', {})) as { waitUntil?: number };
    if (this.waitNumber && got.waitUntil) this.waitUntil = got.waitUntil;
    this.onChange();
  }

  /** "Try again" after a refusal, or "Use a different account" while waiting: signs this Mac out, back to the welcome. */
  async startOver() {
    await this.signOut();
  }

  /** "Use offline" on the welcome: no account, so no iPhone, until you sign in from Settings, Accounts. */
  skipOffline() {
    this.skipped = true;
    this.saved = { ...this.saved, local: true };
    this.save();
    this.onChange();
  }

  /** "Open it again", for when the browser window got lost. */
  reopen() {
    if (this.signingIn) this.openUrl(this.signingIn.step.url);
  }

  cancelSignIn() {
    if (!this.signingIn) return;
    this.signingIn.step.cancel();
    this.signingIn = null;
    this.onChange();
  }

  /* ───────────── Linking another way in (Settings, Account, Ways to sign in) ───────────── */

  /** Opens Google or Apple in the browser to join this account; the relay sends it back here when you're done. */
  async link(method: 'apple' | 'google'): Promise<void> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in first.');
    this.cancelLink();
    this.linkProblem = null;
    const { verifier, challenge } = proof();
    const step = await BrowserStep.start<{ account?: Saved['account'] }>({
      start: (back) => this.call('POST', '/v1/account/link/start', { provider: this.provider(method), challenge, ...back }) as Promise<{ flow: string; url: string; expiresAt?: number }>,
      collect: async (flow, code) => {
        const got = (await this.call('POST', '/v1/account/link/finish', { flow, verifier, code })) as { status?: string; account?: Saved['account'] };
        return got.status === 'waiting' ? undefined : got;
      },
      done: (got) => {
        if (got.account) this.saved.account = got.account;
        this.save();
        this.linking = null;
        this.onChange();
      },
      // Anything the relay said (taken, expired) shows in Settings.
      failed: (message) => {
        this.linkProblem = { method, message };
        this.linking = null;
        this.onChange();
      },
      title: 'Linked',
      timedOut: 'Linking ran out of time. Try again.',
    });
    this.cancelLink();
    this.linking = { method, step };
    this.openUrl(step.url);
    this.onChange();
  }

  linkReopen() {
    if (this.linking) this.openUrl(this.linking.step.url);
  }

  cancelLink() {
    if (!this.linking) return;
    this.linking.step.cancel();
    this.linking = null;
    this.onChange();
  }

  /** Takes a way in off the account. The relay refuses the last one. */
  async unlink(method: RelayMethod): Promise<void> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in first.');
    const out = (await this.call('DELETE', `/v1/account/logins/${method}`)) as { account?: Saved['account'] };
    if (out?.account) this.saved.account = out.account;
    this.linkProblem = null;
    this.save();
    this.onChange();
  }

  dismissLinkProblem() {
    this.linkProblem = null;
    this.onChange();
  }

  async signOut() {
    if (this.token) await this.call('POST', '/v1/signout').catch(() => undefined);
    await this.forget();
  }

  /** Delete account: every device is signed out and the account is erased on the relay. Projects stay here. */
  async deleteAccount() {
    if (!this.token) throw new HttpError(400, 'Sign in first.');
    await this.call('DELETE', '/v1/account');
    await this.forget();
  }

  /** Answers a device that asks to join your account (the approve dialog, or Review in Settings, Devices). */
  async answerDevice(id: string, allow: boolean) {
    if (!this.token || this.waitNumber) throw new HttpError(400, 'Sign in first.');
    await this.call('POST', `/v1/devices/${encodeURIComponent(id)}/${allow ? 'allow' : 'deny'}`);
    await this.refreshDevices();
  }

  get relayUrl(): string {
    return this.base;
  }

  signedInReady(): boolean {
    return !!this.token && !this.waitNumber && !this.refused;
  }

  /* Google sign-in for the Gmail, Calendar and Drive connectors (google-relay.ts, relay/src/google.ts). */

  async googleStart(scopes: string[], publicKey: string, back: BackHere): Promise<{ flow: string; url: string; expiresAt?: number }> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in to Surfers in Settings, Account first.');
    return (await this.call('POST', '/v1/google/start', { scopes, publicKey, ...back })) as { flow: string; url: string; expiresAt?: number };
  }

  async googleFinish(flow: string, code?: string): Promise<{ status: 'waiting' } | { status: 'done'; epk: string; sealed: string }> {
    return (await this.call('POST', '/v1/google/finish', { flow, code })) as { status: 'waiting' } | { status: 'done'; epk: string; sealed: string };
  }

  async googleRefresh(refreshToken: string): Promise<OAuthTokens> {
    return (await this.call('POST', '/v1/google/refresh', { refreshToken })) as OAuthTokens;
  }

  /** Called when a remote webhook delivery arrives from the Relay Room (live or queued while Mac slept). */
  onHook: (ev: { routineId: string; token?: string; event?: string; body?: string; at?: number }) => void = () => {};

  /** Called when an E2E-sealed GitHub App PR webhook nudge arrives from Relay (live or queued while Mac slept). */
  onPrNudge: (nudge: PrNudge) => void = () => {};

  /** Called when this account's GitHub App installations change (installed, repos updated, or removed). */
  onGitHubAppChange: () => void = () => {};

  /** Enable or Manage, open on GitHub. */
  private installing: BrowserStep<unknown> | null = null;
  private ghAppCache: { configured: boolean; slug?: string; installations: GitHubAppInstallation[] } = { configured: false, installations: [] };

  /** Fetches this account's linked GitHub App installations from Relay and caches them for poll scheduling. */
  async refreshGitHubApp(): Promise<GitHubAppStatus> {
    if (!this.signedInReady()) {
      this.ghAppCache = { configured: false, installations: [] };
      return { relaySignedIn: false, relayConnected: false, configured: false, installations: [] };
    }
    try {
      const res = (await this.call('GET', '/v1/github/app')) as { configured?: boolean; slug?: string; installations?: GitHubAppInstallation[] };
      this.ghAppCache = {
        configured: !!res?.configured,
        ...(res?.slug ? { slug: res.slug } : {}),
        installations: Array.isArray(res?.installations) ? res.installations : [],
      };
      this.onGitHubAppChange();
    } catch {
      // Relay unreachable or older relay without /v1/github/app: keep smart polling cleanly.
    }
    return {
      relaySignedIn: this.signedInReady(),
      relayConnected: this.connected,
      ...this.ghAppCache,
    };
  }

  /**
   * Starts the 1-click GitHub App installation and returns GitHub's link to open. The relay asks GitHub what you can
   * see of the install, then sends the browser back here to link it (browser-step.ts).
   */
  async startGitHubAppInstall(): Promise<{ url: string }> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in to Surfers in Settings, Account first.');
    const step = await BrowserStep.start<unknown>({
      start: async (back) => {
        const { state, url, expiresAt } = (await this.call('POST', '/v1/github/app/install', back)) as { state: string; url: string; expiresAt?: number };
        return { flow: state, url, expiresAt };
      },
      collect: async (state, code) => {
        const got = (await this.call('POST', '/v1/github/app/finish', { state, code })) as { status?: string };
        return got.status === 'waiting' ? undefined : got;
      },
      done: () => this.refreshGitHubApp(),
      // The page in the browser says why; Settings still offers Enable.
      failed: () => undefined,
      title: 'Instant PR updates are on',
      timedOut: '',
    });
    this.installing?.cancel();
    this.installing = step;
    return { url: step.url };
  }

  /** Unlinks a GitHub App installation from this Surfers account so Relay stops forwarding webhooks for it. */
  async removeGitHubAppInstall(installationId: string): Promise<GitHubAppStatus> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in to Surfers in Settings, Account first.');
    await this.call('DELETE', `/v1/github/app/${encodeURIComponent(installationId)}`);
    return this.refreshGitHubApp();
  }

  /** True only while Relay WS is connected AND this GitHub repo is covered by a linked GitHub App installation. */
  isRepoCoveredByWebhook(owner: string, repo: string): boolean {
    if (!this.connected || !this.ghAppCache.configured || !this.ghAppCache.installations.length) return false;
    const full = `${owner}/${repo}`.toLowerCase();
    return this.ghAppCache.installations.some((inst) => inst.repos === '*' || inst.repos.some((r) => r.toLowerCase() === full));
  }

  /** Registers a personal webhook URL for a routine on the Relay. Best effort; undefined if not signed in. */
  async registerWebhook(routineId: string, token: string): Promise<string | undefined> {
    if (!this.signedInReady()) return undefined;
    try {
      const res = (await this.call('PUT', '/v1/webhooks', { routineId, token })) as { url?: string };
      return res?.url;
    } catch {
      return undefined;
    }
  }

  /** Removes a routine's webhook registration from the Relay. */
  async deleteWebhook(routineId: string): Promise<void> {
    if (!this.signedInReady()) return;
    await this.call('DELETE', `/v1/webhooks/${encodeURIComponent(routineId)}`).catch(() => undefined);
  }

  /** Public base URL for webhook endpoints on this account's Relay, or undefined if not signed in. */
  webhookUrlFor(token: string): string | undefined {
    if (!this.signedInReady()) return undefined;
    return `${this.relayUrl.replace(/\/+$/, '')}/v1/hook/${token}`;
  }

  /** Mints a 10-minute single-use pairing code for a remote computer (BYO VPS or Surfers Cloud). */
  async createPairCode(name?: string): Promise<{ code: string; expiresAt: number }> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in to Surfers in Settings, Account first.');
    const body = name?.trim() ? { name: name.trim().slice(0, 80) } : {};
    return (await this.call('POST', '/v1/pair', body)) as { code: string; expiresAt: number };
  }

  /**
   * A single-use 10-minute code your iPhone joins this account with, as the link its Camera opens from the QR code in
   * Setup: <relay>/join#c=<code>. The code sits after #, so the page reads it and the relay never logs it.
   */
  async createPhoneCode(): Promise<{ url: string; expiresAt: number }> {
    if (!this.signedInReady()) throw new HttpError(400, 'Sign in to Surfers first.');
    const r = (await this.call('POST', '/v1/pair', { for: 'iphone' })) as { code: string; expiresAt: number };
    return { url: `${this.relayUrl.replace(/\/+$/, '')}/join#c=${encodeURIComponent(r.code)}`, expiresAt: r.expiresAt };
  }

  /** Every remote computer device on this account (approved or waiting for approval). */
  computerDevices(): Array<{ id: string; name: string; online: boolean; waiting: boolean; number?: string; place?: string | null; osVersion?: string | null; model?: string | null }> {
    return this.devices
      .filter((d) => d.kind === 'computer' && d.state !== 'denied')
      .map((d) => ({
        id: d.id,
        name: d.name,
        online: this.online.has(d.id),
        waiting: d.state === 'waiting',
        ...(d.state === 'waiting' ? { number: pairNumber(d.publicKey) } : {}),
        place: d.place,
        osVersion: d.osVersion,
        model: d.model,
      }));
  }

  /** Sends one E2E-sealed node_req to an approved online remote computer and awaits its sealed node_res. */
  async callDevice<T = unknown>(deviceId: string, payload: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
    if (!this.saved.deviceId || !this.connected || this.ws?.readyState !== WebSocket.OPEN) {
      throw new HttpError(503, 'Not connected to the Surfers Relay right now.');
    }
    const key = await this.keyFor(deviceId);
    if (!key) throw new HttpError(404, 'Remote server is not paired or not approved yet.');
    const id = 'nr_' + crypto.randomBytes(10).toString('base64url');
    // ts: the node refuses a request that is too old, so a recorded one can't be run again later (Replays).
    const sealed = seal(key, { t: 'node_req', ...payload, ts: Date.now() }, this.saved.deviceId, deviceId, id);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpError(504, 'The remote server did not answer in time.'));
      }, timeoutMs);
      this.pending.set(id, { deviceId, resolve: resolve as (v: unknown) => void, reject, timer });
      for (const part of split(sealed)) this.send({ t: 'send', to: deviceId, id, data: part });
    });
  }

  /** Sends what Surfers counts about this Mac (PUT /v1/me), when it changed since last time. */
  async report() {
    if (!this.token || this.waitNumber || this.refused || !this.connected) return;
    const c = await this.counts().catch(() => null);
    if (!c) return;
    const body = JSON.stringify(c);
    if (body === this.reported) return;
    try {
      await this.call('PUT', '/v1/me', c);
      this.reported = body;
    } catch {
      /* an older relay, or offline: sent again on the next connect */
    }
  }

  /** Takes another device (or this one) off your account. It's cut off at once. */
  async removeDevice(id: string) {
    if (!this.token) throw new HttpError(400, 'Sign in first.');
    await this.call('DELETE', `/v1/devices/${encodeURIComponent(id)}`);
    if (id === this.saved.deviceId) return this.forget();
    // Off this computer's own list and its key forgotten now, not only once the list could be read again.
    this.devices = this.devices.filter((d) => d.id !== id);
    this.online.delete(id);
    this.keyCache.delete(id);
    this.streams.keepOnly(this.online);
    await this.refreshDevices();
  }

  private async forget() {
    this.hangUp();
    this.cancelLink();
    this.linkProblem = null;
    this.token = undefined;
    this.keys = undefined;
    this.devices = [];
    this.online.clear();
    this.keyCache.clear();
    this.saved = {};
    this.waitNumber = null;
    this.waitUntil = null;
    this.refused = null;
    this.reported = '';
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.save();
    void this.checkRelay();
    await Promise.all([this.secrets.remove('relay-token'), this.secrets.remove('relay-key')]);
    this.onChange();
  }

  private async call(method: string, p: string, body?: unknown): Promise<unknown> {
    let r: Response;
    try {
      r = await this.fetcher(this.base + p, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Can’t reach the sign-in server. Check your internet connection.');
    }
    if (r.status === 401 && this.token) {
      await this.forget();
      throw new HttpError(401, `This ${MAC} was signed out. Sign in again.`);
    }
    if (r.status === 204) return null;
    const out = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) throw new HttpError(r.status >= 500 ? 502 : r.status, out.message || 'The sign-in server said no (' + (out.error || r.status) + ').');
    return out;
  }

  /** The relay's list, with each device's key as this computer first saw it. Saved with the rest. */
  private takeDevices(listed: RelayDevice[]) {
    const { devices, known } = firstKeys(listed, this.saved.known);
    this.devices = devices;
    this.saved.known = known;
  }

  private async refreshDevices() {
    try {
      const me = (await this.call('GET', '/v1/me')) as { account: Saved['account']; devices: RelayDevice[]; can?: unknown };
      this.takeDevices(me.devices);
      this.can = new Set(Array.isArray(me.can) ? me.can.filter((x) => typeof x === 'string') : []);
      if (me.account) this.saved.account = me.account;
      this.save();
      this.keyCache.clear();
      this.onChange();
    } catch {
      /* shown as not connected; tried again on the next change */
    }
  }

  /* ───────────── The room ───────────── */

  private connect() {
    if (!this.token || this.stopped) return;
    this.hangUp(false);
    const url = this.base.replace(/^http/, 'ws') + '/v1/connect';
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.token}` }, handshakeTimeout: 15_000 });
    this.ws = ws;
    this.quiet = keepPulse(ws, () => this.woke(), this.pulse);
    ws.on('open', () => (this.backoff = 1000));
    ws.on('message', (raw) => void this.onMessage(String(raw)));
    ws.on('unexpected-response', (_req, res) => {
      // 401: this device was removed while the Mac was away.
      if (res.statusCode === 401) void this.forget();
    });
    ws.on('error', () => undefined);
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.online.clear();
      this.streams.keepOnly(this.online);
      this.phoneLive.keepOnly(this.online);
      this.onChange();
      if (code === 4001) return void this.forget();
      if (code === 4002) {
        this.quiet?.();
        this.problem = `This ${MAC} connected from another copy of the app. Quit the other one.`;
        return;
      }
      if (this.token && !this.stopped) {
        this.retry = setTimeout(() => this.connect(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, 30_000);
      }
    });
  }

  /** This Mac slept: the connection from before is most likely gone, and so is the wait for the next try. */
  private woke() {
    this.backoff = 1000;
    this.connect();
  }

  /** Connects again now, after "connected from another copy". */
  reconnect() {
    this.problem = '';
    this.connect();
    this.onChange();
  }

  private hangUp(tell = true) {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.quiet?.();
    this.quiet = null;
    const ws = this.ws;
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected) this.onGitHubAppChange();
    this.streams.keepOnly(new Set());
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new HttpError(503, 'Connection to Surfers Relay dropped.'));
      this.pending.delete(id);
    }
    if (ws) ws.close(1000);
    if (tell) this.onChange();
  }

  private send(m: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private async onMessage(raw: string) {
    let m: { t?: string; online?: string[]; from?: string; to?: string; id?: string; data?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.t === 'hello' || m.t === 'presence') {
      const before = this.online;
      this.online = new Set(m.online || []);
      this.streams.keepOnly(this.online);
      this.phoneLive.keepOnly(this.online);
      const joined = [...this.online].filter((id) => id !== this.saved.deviceId && !before.has(id));
      if (joined.length) this.onDeviceOnline();
      if (m.t === 'hello') {
        this.connected = true;
        this.problem = '';
        this.reachable = true;
        await this.refreshDevices();
        void this.refreshGitHubApp();
        void this.report();
        if (this.hasViewers()) {
          const sum = this.summarySupplier?.() || this.lastSummary;
          if (sum) this.pushSummary(sum, true);
        }
      } else if (joined.length) {
        const viewers = joined.filter((id) => this.devices.some((x) => x.id === id && allowed(x) && x.kind === 'viewer'));
        if (viewers.length) {
          const sum = this.summarySupplier?.() || this.lastSummary;
          if (sum) {
            this.lastSummary = sum;
            for (const id of viewers) void this.sealTo(id, { t: 'summary', ...sum });
          }
        }
      }
      return this.onChange();
    }
    if (m.t === 'devices') return void this.refreshDevices();
    if (m.t === 'github_app') return void this.refreshGitHubApp();
    if (m.t === 'pr_nudge') {
      const n = m as unknown as { id?: unknown; epk?: unknown; sealed?: unknown };
      if (this.keys && typeof n.id === 'string' && typeof n.epk === 'string' && typeof n.sealed === 'string') {
        const plain = openPrNudge(this.keys, n.id, n.epk, n.sealed);
        if (plain) this.onPrNudge(plain);
      }
      return;
    }
    // A webhook the relay passes on is not sealed, so it must carry the hook's own token: the server starts the
    // routine that has that token and never goes by the routine id alone.
    if (m.t === 'hook' && typeof (m as { routineId?: unknown }).routineId === 'string' && typeof (m as { token?: unknown }).token === 'string') {
      return void this.onHook(m as unknown as { routineId: string; token?: string; event?: string; body?: string; at?: number });
    }
    if (m.t === 'offline' && m.id) {
      const p = this.pending.get(m.id);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(m.id);
        p.reject(new HttpError(503, 'That remote server is offline right now.'));
      }
      return;
    }
    if (m.t === 'msg' && m.from && typeof m.data === 'string') return this.onSealed(m.from, m.id || '', m.data);
  }

  /** The key shared with one of your devices, or null when the relay doesn't list it. */
  private async keyFor(deviceId: string): Promise<Buffer | null> {
    if (!this.keys || deviceId === this.saved.deviceId) return null;
    const cached = this.keyCache.get(deviceId);
    if (cached) return cached;
    // Only devices you allowed: one still asking to join (or refused) never gets an answer.
    let d = this.devices.find((x) => x.id === deviceId && allowed(x));
    if (!d) {
      await this.refreshDevices();
      d = this.devices.find((x) => x.id === deviceId && allowed(x));
    }
    if (!d) return null;
    const k = sharedKey(this.keys, d.publicKey);
    this.keyCache.set(deviceId, k);
    return k;
  }

  private async onSealed(from: string, id: string, data: string) {
    const whole = this.parts.add(`${from}\n${id}`, data);
    if (whole === null) return;
    const me = this.saved.deviceId!;
    const key = await this.keyFor(from);
    if (!key) return;
    const msg = open(key, whole, from, me, id) as {
      t?: string;
      method?: string;
      path?: string;
      headers?: Record<string, string>;
      body?: string | null;
      ok?: boolean;
      data?: unknown;
      error?: string;
      status?: number;
      ts?: unknown;
    } | null;
    if (!msg) return;
    const kind = this.devices.find((x) => x.id === from)?.kind || '';
    if (msg.t === 'node_res') {
      // An answer to a call this Mac made to a remote computer. Used once: the call is forgotten below.
      const p = this.pending.get(id);
      if (!p || p.deviceId !== from || kind !== 'computer') return;
      clearTimeout(p.timer);
      this.pending.delete(id);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new HttpError(msg.status || 502, msg.error || 'Remote server failed'));
      return;
    }
    const isScreen = typeof msg.t === 'string' && msg.t.startsWith('sbx_');
    const isRequest = msg.t === 'req' && typeof msg.method === 'string' && typeof msg.path === 'string';
    if (!isScreen && !isRequest) return;
    // Only your iPhone or another Mac of yours may ask this Mac for anything.
    if (!DRIVES_THIS_MAC.has(kind)) return;
    // Each request once, and not one sealed long ago. A phone from before `ts` existed sends none: still once.
    const fresh = this.replays.check(from, id, msg.ts);
    if (fresh === 'seen') return;
    if (fresh === 'stale') {
      if (!isRequest) return;
      const body = Buffer.from(JSON.stringify({ error: `This request is too old. Check that the clocks on your phone and your ${MAC} are set automatically.` }));
      const late = seal(key, { t: 'res', status: 400, headers: { 'content-type': 'application/json' }, body: body.toString('base64') }, me, from, id);
      for (const part of split(late)) this.send({ t: 'send', to: from, id, data: part });
      return;
    }
    if (isScreen) return this.streams.handle(from, msg);
    const plain = await this.answer(msg.method!, msg.path!, msg.headers || {}, msg.body ? Buffer.from(msg.body, 'base64') : null, from);
    const answer = await encodeAnswer(plain, (msg.headers || {})['accept-encoding']);
    const body = answer.body.length > MAX_ANSWER ? Buffer.from(JSON.stringify({ error: 'That file is too big to send to your phone.' })) : answer.body;
    const status = answer.body.length > MAX_ANSWER ? 413 : answer.status;
    const headers = answer.body.length > MAX_ANSWER ? { 'content-type': 'application/json' } : answer.headers;
    const sealed = seal(key, { t: 'res', status, headers, body: body.toString('base64') }, me, from, id);
    for (const part of split(sealed)) this.send({ t: 'send', to: from, id, data: part });
  }

  /** One request from a device of yours, already opened with its key. */
  async answer(method: string, rawPath: string, headers: Record<string, string>, body: Buffer | null, from = ''): Promise<LocalAnswer> {
    const json = (status: number, b: unknown): LocalAnswer => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(b)) });
    let url: URL;
    try {
      url = new URL(rawPath, 'http://mac');
    } catch {
      return json(400, { error: 'Bad request' });
    }
    // The apps never send a path that climbs. One that does (/sbx/<ticket>/../../api/state) would be read here as
    // the path it climbs to, so a page inside a sandbox's screen could reach the rest of the phone's routes.
    if (rawPath.split(/[?#]/)[0].split(/[\\/]/).some((part) => /^(\.|%2e){2}$/i.test(part))) return json(400, { error: 'Bad request' });
    const p = url.pathname;
    if (method === 'GET' && p === '/api/accounts') return json(200, await this.accounts());
    // A sandbox's screen: a ticket for this device, then the noVNC page's files; its stream comes as sbx_ messages.
    const screen = /^\/api\/computers\/([\w-]+)\/screen$/.exec(p);
    if (screen && method === 'POST') {
      if (!this.screens || !from) return json(404, { error: 'Not found' });
      try {
        const { ticket, password } = await this.screens.viewTicket(screen[1], deviceWho(from));
        return json(200, { url: screenPath(ticket, password), relay: true });
      } catch (e) {
        return json(e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
      }
    }
    const file = /^\/sbx\/([\w-]{10,})(\/.*)?$/.exec(p);
    if (file && method === 'GET') {
      if (!this.screens || !from) return json(404, { error: 'Not found' });
      return fileFor(this.screens, from, file[1], (file[2] || '/') + url.search);
    }
    // The chat this device has open (null: none): the words being written there come to it as they are written.
    if (method === 'POST' && p === '/api/live/watch') {
      if (!from) return json(404, { error: 'Not found' });
      let key: unknown = null;
      try {
        key = JSON.parse(body?.toString() || '{}').key;
      } catch {
        return json(400, { error: 'Bad request' });
      }
      // `work`: this computer and its relay can keep work on the phone's Lock Screen up to date.
      return json(200, { now: this.phoneLive.watch(from, key), ...(this.work && this.can.has('live') ? { work: true } : {}) });
    }
    // The work this device shows on its Lock Screen ({ id, key, token, environment, since }), or nothing any more ({}).
    if (method === 'POST' && p === '/api/live/work') {
      if (!from || !this.work) return json(404, { error: 'Not found' });
      let what: Record<string, unknown>;
      try {
        what = JSON.parse(body?.toString() || '{}') as Record<string, unknown>;
      } catch {
        return json(400, { error: 'Bad request' });
      }
      if (!what || typeof what !== 'object' || !what.id) {
        this.work.stop(from);
        return json(200, {});
      }
      if (!this.can.has('live')) return json(501, { error: 'The relay can’t do this yet.' });
      const look = this.work.start(from, what);
      return look ? json(200, look) : json(400, { error: 'Nothing to show' });
    }
    if (!PHONE_ROUTES.some(([m, re]) => m === method && re.test(p))) return json(404, { error: 'Not found' });
    const pass: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) if (PASS_HEADERS.includes(k.toLowerCase()) && typeof v === 'string') pass[k.toLowerCase()] = v;
    try {
      return await this.local(method, p + url.search, pass, method === 'GET' ? null : body);
    } catch (e) {
      console.error(e);
      return json(500, { error: `Something went wrong on the ${MAC}` });
    }
  }

  /* ───────────── Notifications ───────────── */

  /** Your other devices that signed up for notifications with the relay. */
  pushTargets(): string[] {
    if (!this.token) return [];
    return this.devices.filter((d) => d.push && allowed(d) && d.id !== this.saved.deviceId).map((d) => d.id);
  }

  /**
   * Hands one notification to the relay for a phone of yours, sealed with that phone's key like room messages
   * (docs/relay-api.md, "Notifications"). The relay sends it on with the app's APNs key and never reads it.
   * True when Apple took it.
   */
  async pushTo(deviceId: string, type: 'alert' | 'clear', inside: unknown, badge: number, collapseId?: string): Promise<boolean> {
    const key = await this.keyFor(deviceId);
    if (!key || !this.saved.deviceId) return false;
    const id = 'n' + crypto.randomBytes(9).toString('base64url');
    const sealed = seal(key, inside, this.saved.deviceId, deviceId, id);
    try {
      await this.call('POST', '/v1/push/send', { to: deviceId, type, id, sealed, badge, ...(collapseId ? { collapseId } : {}) });
      return true;
    } catch (e) {
      // 410: the phone stopped notifications or Apple dropped its token. The relay already forgot it.
      if ((e as HttpError).status === 410) void this.refreshDevices();
      else console.error('[push]', (e as Error).message);
      return false;
    }
  }

  /** Moves the work a phone of yours shows on its Lock Screen along. No names and no words: the relay and Apple can read it. */
  async workTo(to: string, push: WorkPush): Promise<WorkSent> {
    if (!this.token) return 'failed';
    if (!this.devices.some((d) => d.id === to && allowed(d))) return this.devices.length ? 'gone' : 'failed';
    try {
      await this.call('POST', '/v1/push/live', { to, ...push });
      return 'sent';
    } catch (e) {
      const status = (e as HttpError).status;
      // 410: swiped away, or iOS ended it. 404: that phone left the account.
      if (status === 410 || status === 404) return 'gone';
      console.error('[live-work]', (e as Error).message);
      return 'failed';
    }
  }

  /** Seals one message for a device of yours and hands it to the room, in parts when it is big. */
  private async sealTo(to: string, inside: Record<string, unknown>) {
    const me = this.saved.deviceId;
    const key = me && (await this.keyFor(to));
    if (!key) return;
    const id = 'x' + crypto.randomBytes(9).toString('base64url');
    for (const part of split(seal(key, inside, me, to, id))) this.send({ t: 'send', to, id, data: part });
  }

  /** True when at least one allowed desktop viewer is currently online (avoids scanning state when none are listening). */
  hasViewers(): boolean {
    if (!this.connected || !this.keys) return false;
    const me = this.saved.deviceId;
    for (const id of this.online) {
      if (id === me) continue;
      if (this.devices.some((x) => x.id === id && allowed(x) && x.kind === 'viewer')) return true;
    }
    return false;
  }

  /** Optional lazy summary supplier, used when a viewer connects after summary pushes were skipped while idle. */
  summarySupplier?: () => RemoteAccountSummary;

  /** Tells your other connected devices that something changed ("changed", "computers", "agents", "data:..."). */
  event(what: string) {
    if (!this.connected || !this.keys) return;
    const me = this.saved.deviceId!;
    for (const to of this.online) {
      if (to === me) continue;
      const dev = this.devices.find((x) => x.id === to);
      // Remote sandbox computer nodes don't consume state change events.
      if (dev?.kind === 'computer') continue;
      void this.keyFor(to).then((key) => {
        if (!key) return;
        const id = 'e' + crypto.randomBytes(6).toString('base64url');
        this.send({ t: 'send', to, id, data: split(seal(key, { t: 'event', what }, me, to, id))[0] });
      });
    }
  }

  /** Pushes lightweight working/needs/ready/unread counts to connected desktop viewers (never to iPhone). */
  pushSummary(summary: RemoteAccountSummary, force = false) {
    const prev = this.lastSummary;
    const same = prev && prev.working === summary.working && prev.needs === summary.needs && prev.ready === summary.ready && prev.unread === summary.unread;
    this.lastSummary = summary;
    if (!force && same) return;
    if (!this.connected || !this.keys) return;
    const me = this.saved.deviceId;
    for (const to of this.online) {
      if (to === me) continue;
      const d = this.devices.find((x) => x.id === to && allowed(x));
      if (d?.kind === 'viewer') void this.sealTo(to, { t: 'summary', ...summary });
    }
  }

  /** Forwards live reply text to the desktop viewers that are connected, throttled, and to a phone that has the chat open (PhoneLive). */
  pushLive(ev: LiveText) {
    if (!this.connected || !this.keys) return;
    this.phoneLive.take(ev);
    // A page being made is drawn on this computer only: the others get its name.
    if (ev.page) ev = { ...ev, page: { title: ev.page.title } };
    const me = this.saved.deviceId;
    const viewers = [...this.online].filter((id) => id !== me && this.devices.some((x) => x.id === id && allowed(x) && x.kind === 'viewer'));
    if (!viewers.length) return;
    const k = String(ev.key || '');
    const now = Date.now();
    const final = Boolean(ev.end || ev.clear || ev.replacedBy || ev.page !== undefined);
    if (!final && k && now - (this.lastLiveSent.get(k) || 0) < 150) return;
    if (final && k) this.lastLiveSent.delete(k);
    else if (k) this.lastLiveSent.set(k, now);
    for (const to of viewers) void this.sealTo(to, { t: 'live', ev });
  }
}

/**
 * The 2-digit number a device asking to join shows: the first two bytes of SHA-256(its raw public key), big-endian,
 * mod 100. Worked out here from the key, not taken from the relay. It helps you tell two requests apart and notice
 * one you didn't make. It does not prove the key is the right one: whoever picks the key (the relay included) can
 * try about 100 keys until one shows the number they want.
 */
export function pairNumber(publicKey: string): string {
  const h = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest();
  return String(((h[0] << 8) | h[1]) % 100).padStart(2, '0');
}

/** The name you gave this Mac ("Lucas's MacBook Pro"), as the device list shows it. */
export function macName(): string {
  // Surfers Dev signed in too is a computer of its own in the list.
  const dev = isDev() ? ' (Dev)' : '';
  if (process.platform === 'darwin') {
    try {
      const n = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim();
      if (n) return n.slice(0, 74) + dev;
    } catch {
      /* fall through */
    }
  }
  return (os.hostname().replace(/\.local$/, '').slice(0, 74) || `${MAC}`) + dev;
}
