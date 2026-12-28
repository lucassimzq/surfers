// Talks to the sidecar. The per-launch token comes from the link the app prints.
import type { Attachment, Snapshot } from '../shared/types';
import { applyDelta, DeltaMismatch, type StateDelta } from './state-apply';
import { clearLive, takeLive } from './live-text';
import { answeredFor, getActiveRemote, getRemoteSignal, readsFrom, runAs, setActiveRemote, writesTo, type ProfileId } from './active-remote';

// While one is set, API calls, uploads, file URLs and state sync go through this computer's E2E proxy to that account.
export { getActiveRemote, runAs, setActiveRemote };
export type { ProfileId };

function readToken(): string {
  const url = new URL(location.href);
  const t = url.searchParams.get('t');
  if (t) {
    try {
      sessionStorage.setItem('surfers-token', t);
    } catch {}
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    return t;
  }
  try {
    return sessionStorage.getItem('surfers-token') || '';
  } catch {
    return '';
  }
}

export const token = readToken();

const LOCAL_ONLY_API = /^\/api\/(remote-accounts|relay|daemon|app-update|shell|pages)(\/|$)/;

/** Rewrites `/api/...` to `/api/r/<remoteId>/...` for a remote account, leaving local-only management routes untouched. */
export function apiPath(path: string, profile: ProfileId = readsFrom()): string {
  if (!profile || !path.startsWith('/api/') || LOCAL_ONLY_API.test(path)) return path;
  return `/api/r/${profile}` + path.slice(4);
}

/** Builds a URL with the local auth token in the query string, routed to the active remote account when one is selected. */
export function withTokenUrl(path: string): string {
  const full = apiPath(path);
  return full + (full.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(token);
}

/**
 * What a request says when the server didn't answer at all. The browser's own words for that are "Load failed"
 * (Safari, the Mac app's web view) or "Failed to fetch" (Chrome), which tell you nothing. The Mac app starts the
 * background server again by itself within seconds when it stops (daemon.rs), so trying again soon works.
 */
export const UNREACHABLE = "Can't reach Surfers' background server, so that didn't go through. It starts again by itself; try again in a few seconds.";
export const TIMED_OUT = "Surfers' background server took too long to answer. Try again in a few seconds.";

/**
 * Waits between tries of a read (GET) the server didn't answer: about 4 seconds in all, long enough for the Mac app
 * to bring a stopped server back. Writes (sending a message) are never sent twice: they say so at once instead.
 */
export const READ_RETRY_MS = [400, 1200, 2500];

export interface ApiOptions {
  /** Give up after this long with TIMED_OUT, instead of waiting for as long as the server takes. */
  timeoutMs?: number;
  /** Stops it when you say so, instead of when you switch accounts (followState). */
  signal?: AbortSignal;
}

/** Why a read was dropped: its account isn't on screen any more. Never shown (setToaster in menu.tsx leaves it out). */
export const SWITCHED = 'Switched accounts.';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rawApi<T = any>(method: string, path: string, body?: unknown, opts: ApiOptions = {}, remoteSignal?: AbortSignal): Promise<T> {
  const read = method === 'GET' || method === 'HEAD';
  for (let attempt = 0; ; attempt++) {
    if (remoteSignal?.aborted) throw apiError(SWITCHED, 0, { aborted: true });
    const needCtl = !!opts.timeoutMs || !!remoteSignal;
    const ctl = needCtl ? new AbortController() : null;
    let timedOut = false;
    const timer = ctl && opts.timeoutMs ? setTimeout(() => ((timedOut = true), ctl.abort()), opts.timeoutMs) : undefined;
    const onRemoteAbort = ctl ? () => ctl.abort() : undefined;
    if (remoteSignal && onRemoteAbort) remoteSignal.addEventListener('abort', onRemoteAbort, { once: true });
    try {
      let r: Response;
      try {
        r = await fetch(path, {
          method,
          headers: { 'x-surfers-token': token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          ...(ctl ? { signal: ctl.signal } : {}),
        });
      } catch {
        if (remoteSignal?.aborted) throw apiError(SWITCHED, 0, { aborted: true });
        if (timedOut) throw apiError(TIMED_OUT, 0, { timeout: true });
        if (read && !remoteSignal && attempt < READ_RETRY_MS.length) {
          await sleep(READ_RETRY_MS[attempt]);
          continue;
        }
        throw apiError(UNREACHABLE, 0, { unreachable: true });
      }
      if (remoteSignal?.aborted) throw apiError(SWITCHED, 0, { aborted: true });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw apiError(j.error || 'Something went wrong (' + r.status + ')', r.status, j);
      return j as T;
    } finally {
      clearTimeout(timer);
      if (remoteSignal && onRemoteAbort) remoteSignal.removeEventListener('abort', onRemoteAbort);
    }
  }
}

export type Api = <T = any>(method: string, path: string, body?: unknown, opts?: ApiOptions) => Promise<T>;

/**
 * Requests of one profile, whichever is on screen by the time they go. A read of another computer stops when you switch
 * away: its screen is gone. A write never does: you asked for it, so it goes through, and is not said to have failed.
 */
export function apiFor(profile: ProfileId): Api {
  return async <T = any>(method: string, path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> => {
    const full = apiPath(path, profile);
    const read = method === 'GET' || method === 'HEAD';
    const signal = opts.signal || (read && full !== path && profile === getActiveRemote() ? getRemoteSignal() : undefined);
    try {
      return await rawApi<T>(method, full, body, opts, signal);
    } finally {
      // You may have left meanwhile: whoever waits for this carries on for its own profile, not the one on screen now.
      await answeredFor(profile);
    }
  };
}

/** A request of the profile it is made in: the one on screen, or the one something carries on for (active-remote.ts). */
export const api: Api = (method, path, body, opts) => apiFor(method === 'GET' || method === 'HEAD' ? readsFrom() : writesTo())(method, path, body, opts);

/** Always talks to this computer's own sidecar, even while viewing a remote account. */
export function localApi<T = any>(method: string, path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  return rawApi<T>(method, path, body, opts);
}

function apiError(message: string, status: number, body: Record<string, any>): ApiError {
  return Object.assign(new Error(message), { status, body }) as ApiError;
}

/** True when the request never got an answer: the server is down or restarting, not refusing it. */
export const isUnreachable = (e: unknown) => !!(e as ApiError | undefined)?.body?.unreachable || !!(e as ApiError | undefined)?.body?.timeout;

/** True when an in-flight remote read was cancelled because the user switched accounts. */
export const isAborted = (e: unknown) => !!(e as ApiError | undefined)?.body?.aborted;

/** A refused request: its status, and the server's whole reply (some say more than the words, like what a 409 is about). */
export type ApiError = Error & { status: number; body: Record<string, any> };

/**
 * The server says "changed" for app state, "computers" when sandboxes change, "relay" when your account, devices or
 * iPhone notifications change, "open {projectId, taskId}" when you clicked a notification, and "remote-changed <id>"
 * when something changed in another account of yours that isn't on screen.
 */
export function subscribe(onChange: () => void, onDown: (down: boolean) => void): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  const open = () => {
    es = new EventSource('/api/events?t=' + encodeURIComponent(token));
    es.onmessage = (e) => {
      onDown(false);
      if (e.data === 'relay') return void window.dispatchEvent(new CustomEvent('surfers-relay'));
      if (e.data === 'remote-accounts') return void window.dispatchEvent(new CustomEvent('surfers-remote-accounts'));
      if (e.data === 'swapping') return void onDown(true);
      if (e.data.startsWith('remote-changed ')) return void window.dispatchEvent(new CustomEvent('surfers-remote-changed', { detail: e.data.slice(15) }));
      // A reply being written (M06): drawn by its chat alone, never a state fetch. Taken while you view another account
      // too, so a chat you come back to mid-reply has its words at once.
      if (e.data.startsWith('live ')) return takeLive(JSON.parse(e.data.slice(5)));
      if (e.data === 'changed') return onChange();
      if (e.data.startsWith('open ')) return void window.dispatchEvent(new CustomEvent('surfers-open', { detail: JSON.parse(e.data.slice(5)) }));
      // While viewing a remote account, this computer's other events don't touch the remote view.
      if (getActiveRemote()) return;
      if (e.data === 'computers') window.dispatchEvent(new CustomEvent('surfers-computers'));
      else if (e.data === 'agents') window.dispatchEvent(new CustomEvent('surfers-agents'));
      else if (e.data === 'accounts') window.dispatchEvent(new CustomEvent('surfers-accounts'));
      else if (e.data.startsWith('data:')) window.dispatchEvent(new CustomEvent('surfers-data', { detail: { projectId: e.data.slice(5) } }));
      else onChange();
    };
    es.onerror = () => {
      onDown(true);
      // What is still being written comes again when the stream opens again.
      clearLive();
      es?.close();
      if (!stopped) setTimeout(open, 1500);
    };
  };
  open();
  return () => {
    stopped = true;
    es?.close();
  };
}

/** Subscribes to live events from a remote account's host computer via this sidecar's E2E proxy. */
export function subscribeRemote(remoteId: string, onChange: () => void, onOffline: (off: boolean) => void): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  const open = () => {
    es = new EventSource(`/api/r/${remoteId}/events?t=` + encodeURIComponent(token));
    es.onmessage = (e) => {
      if (getActiveRemote() !== remoteId) return;
      if (e.data === 'offline') {
        clearLive(remoteId);
        onOffline(true);
        return;
      }
      onOffline(false);
      if (e.data === 'computers') window.dispatchEvent(new CustomEvent('surfers-computers'));
      else if (e.data === 'agents') window.dispatchEvent(new CustomEvent('surfers-agents'));
      else if (e.data === 'accounts') window.dispatchEvent(new CustomEvent('surfers-accounts'));
      else if (e.data.startsWith('data:')) window.dispatchEvent(new CustomEvent('surfers-data', { detail: { projectId: e.data.slice(5) } }));
      else if (e.data.startsWith('live ')) takeLive(JSON.parse(e.data.slice(5)), remoteId);
      else onChange();
    };
    es.onerror = () => {
      clearLive(remoteId);
      es?.close();
      if (!stopped) setTimeout(open, 2000);
    };
  };
  open();
  return () => {
    stopped = true;
    es?.close();
  };
}

/**
 * Keeps the window's snapshot up to date with only what changed (/api/state/window, M01): a full copy first, then
 * small changes since the last cursor, applied keeping every unchanged object (state-apply.ts). A full copy again
 * whenever the server doesn't know the cursor (restart, another launch) or a change doesn't fit. Changes that arrive
 * together are shown together: at most one new snapshot per frame. poke() after every "changed" (and on reconnect);
 * a poke while a request is out asks once more when it's back.
 *
 * One of these follows one profile for as long as the window keeps it (profiles.ts), on screen or not: its requests go
 * to that profile whatever else is open, and its copy and cursor stay, so coming back only asks for what is new.
 */
/** How many of each chat's newest messages the window's first copy of the state has. */
const FIRST_RECENT = 200;
/** From another computer everything crosses the internet: the server sends only what the first screen needs (firstState). */
const FIRST_FAR = '?recent=60&first=1';

export interface Feed {
  /** Asks for what changed. */
  poke: () => void;
  /** Up to date now, shown at once (after you made or deleted something and want to go to it). */
  now: () => Promise<void>;
  /** Forgets its copy and starts over, for another computer of the same account. */
  reset: () => void;
  /** Follows again after stop() (React runs an effect's cleanup and the effect again in dev mode). */
  start: () => void;
  stop: () => void;
}

/** onAnswer: the server answered, also when nothing changed (then there is no onSnap). */
export function followState(onSnap: (s: Snapshot, partial: boolean) => void, onError: (e: Error) => void, profile: ProfileId = null, onAnswer?: () => void): Feed {
  const get = apiFor(profile);
  let ctl = new AbortController();
  let partial = false;
  let snap: Snapshot | null = null;
  let cursor: string | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let shown: Snapshot | null = null;
  let gen = 0;
  let bootBuildId: string | undefined;
  let frame = 0;
  let timer = 0;
  const show = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = timer = 0;
    if (stopped || !snap || snap === shown) return;
    // Only auto-reload on daemon build swap for the local computer, never for a remote host's buildId, and only once
    // you are back on it: a reload lets go of the other account's copy and what you typed there.
    if (!profile && !getActiveRemote()) {
      const bid = snap.daemon?.buildId;
      if (bid) {
        if (!bootBuildId) bootBuildId = bid;
        else if (bootBuildId !== bid) {
          // The persistent daemon swapped to a newer build: reload so the window gets the matching UI bundle.
          window.location.reload();
          return;
        }
      }
    }
    shown = snap;
    onSnap(snap, partial);
  };
  // A hidden window gets no frames: the timer shows it anyway.
  const soon = () => {
    if (frame || timer) return;
    frame = requestAnimationFrame(show);
    timer = window.setTimeout(show, 250);
  };
  // For speed checks only (nothing sets it in the app): sees each new snapshot and how long applying it took.
  const hook = () => (window as unknown as { __surfersStateHook?: (s: Snapshot, d: { ms: number; full: boolean }) => void }).__surfersStateHook;
  const run = async () => {
    const myGen = gen;
    try {
      do {
        again = false;
        // Nothing yet: a small copy first (each chat's newest messages), so the window draws without waiting for a
        // long history; everything follows right after.
        const since = snap && cursor ? '?since=' + encodeURIComponent(cursor) : snap ? '' : profile ? FIRST_FAR : '?recent=' + FIRST_RECENT;
        const opts: ApiOptions = { signal: ctl.signal, ...(profile ? { timeoutMs: since ? 16_000 : 32_000 } : {}) };
        // Only fall back to /api/state when /api/state/window returns 404 (a server from before it, or a mock that
        // only serves /api/state). Never fall back on timeouts, offline/tooOld 503s, or account-switch aborts.
        const d = await get<StateDelta>('GET', '/api/state/window' + since, undefined, opts).catch(async (err): Promise<StateDelta> => {
          if ((err as ApiError)?.status !== 404) throw err;
          cursor = null;
          return { full: true, cursor: '', state: await get<Snapshot>('GET', '/api/state', undefined, { ...opts, ...(profile ? { timeoutMs: 32_000 } : {}) }) };
        });
        if (stopped || myGen !== gen) return;
        const t = performance.now();
        partial = !!d.partial;
        try {
          snap = applyDelta(snap, d);
          cursor = d.cursor;
        } catch (e) {
          if (!(e instanceof DeltaMismatch)) throw e;
          // Our copy and the server's went apart: start over from a full copy.
          cursor = null;
          again = true;
          continue;
        }
        hook()?.(snap, { ms: performance.now() - t, full: d.full });
        onAnswer?.();
        if (d.partial) {
          // Shown now; the whole state is asked for at once.
          show();
          cursor = null;
          again = true;
          continue;
        }
        soon();
      } while (again && !stopped && myGen === gen);
    } catch (e) {
      if (myGen === gen && !isAborted(e)) onError(e as Error);
    } finally {
      if (myGen === gen) running = null;
    }
  };
  const poke = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) return (again = true), running;
    return (running = run());
  };
  return {
    poke: () => void poke(),
    now: async () => {
      await poke();
      show();
    },
    reset: () => {
      gen++;
      ctl.abort();
      ctl = new AbortController();
      snap = null;
      cursor = null;
      shown = null;
      running = null;
      again = false;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = timer = 0;
      clearLive(profile);
    },
    start: () => {
      stopped = false;
      shown = null;
    },
    stop: () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    },
  };
}

/**
 * Sends one file to the project's attachments folder. The body is the file itself.
 * onSent: how much of it has gone, 0 to 1, for the ring on its chip (fetch can't say, so this is XMLHttpRequest).
 */
export function uploadFile(projectId: string, file: File, name = file.name, onSent?: (part: number) => void): Promise<Attachment> {
  return new Promise<Attachment>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', apiPath(`/api/projects/${projectId}/uploads`));
    x.setRequestHeader('x-surfers-token', token);
    x.setRequestHeader('x-surfers-name', encodeURIComponent(name));
    x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    x.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onSent?.(e.loaded / e.total);
    };
    x.onerror = () => reject(apiError(UNREACHABLE, 0, { unreachable: true }));
    x.onload = () => {
      let j: { error?: string } = {};
      try {
        j = JSON.parse(x.responseText || '{}');
      } catch {
        // Not JSON: the status decides.
      }
      if (x.status >= 200 && x.status < 300) resolve(j as Attachment);
      else reject(new Error(j.error || 'Could not attach ' + name));
    };
    x.send(file);
  });
}

/** Where the chat shows an attached file from. */
export function fileUrl(projectId: string, a: Attachment): string {
  return withTokenUrl(`/api/projects/${projectId}/files/${a.id}/${encodeURIComponent(a.name)}`);
}
