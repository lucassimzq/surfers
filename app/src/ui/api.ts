// Talks to the sidecar. The per-launch token comes from the link the app prints.
import type { Attachment, Snapshot } from '../shared/types';
import { applyDelta, DeltaMismatch, type StateDelta } from './state-apply';
import { clearLive, takeLive } from './live-text';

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
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function api<T = any>(method: string, path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  const read = method === 'GET' || method === 'HEAD';
  for (let attempt = 0; ; attempt++) {
    const ctl = opts.timeoutMs ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeoutMs) : undefined;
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
        if (ctl?.signal.aborted) throw apiError(TIMED_OUT, 0, { timeout: true });
        if (read && attempt < READ_RETRY_MS.length) {
          await sleep(READ_RETRY_MS[attempt]);
          continue;
        }
        throw apiError(UNREACHABLE, 0, { unreachable: true });
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw apiError(j.error || 'Something went wrong (' + r.status + ')', r.status, j);
      return j as T;
    } finally {
      clearTimeout(timer);
    }
  }
}

function apiError(message: string, status: number, body: Record<string, any>): ApiError {
  return Object.assign(new Error(message), { status, body }) as ApiError;
}

/** True when the request never got an answer: the server is down or restarting, not refusing it. */
export const isUnreachable = (e: unknown) => !!(e as ApiError | undefined)?.body?.unreachable || !!(e as ApiError | undefined)?.body?.timeout;

/** A refused request: its status, and the server's whole reply (some say more than the words, like what a 409 is about). */
export type ApiError = Error & { status: number; body: Record<string, any> };

/**
 * The server says "changed" for app state, "computers" when sandboxes change, "relay" when your account, devices or
 * iPhone notifications change, and "open {projectId, taskId}" when you clicked a notification.
 */
export function subscribe(onChange: () => void, onDown: (down: boolean) => void): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  const open = () => {
    es = new EventSource('/api/events?t=' + encodeURIComponent(token));
    es.onmessage = (e) => {
      onDown(false);
      if (e.data === 'computers') window.dispatchEvent(new CustomEvent('surfers-computers'));
      else if (e.data === 'relay') window.dispatchEvent(new CustomEvent('surfers-relay'));
      else if (e.data === 'agents') window.dispatchEvent(new CustomEvent('surfers-agents'));
      else if (e.data === 'accounts') window.dispatchEvent(new CustomEvent('surfers-accounts'));
      else if (e.data === 'swapping') onDown(true);
      else if (e.data.startsWith('data:')) window.dispatchEvent(new CustomEvent('surfers-data', { detail: { projectId: e.data.slice(5) } }));
      else if (e.data.startsWith('open ')) window.dispatchEvent(new CustomEvent('surfers-open', { detail: JSON.parse(e.data.slice(5)) }));
      // A reply being written (M06): drawn by its chat alone, never a state fetch.
      else if (e.data.startsWith('live ')) takeLive(JSON.parse(e.data.slice(5)));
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

/**
 * Keeps the window's snapshot up to date with only what changed (/api/state/window, M01): a full copy first, then
 * small changes since the last cursor, applied keeping every unchanged object (state-apply.ts). A full copy again
 * whenever the server doesn't know the cursor (restart, another launch) or a change doesn't fit. Changes that arrive
 * together are shown together: at most one new snapshot per frame. poke() after every "changed" (and on reconnect);
 * a poke while a request is out asks once more when it's back.
 */
/** How many of each chat's newest messages the window's first copy of the state has. */
const FIRST_RECENT = 200;

export function followState(onSnap: (s: Snapshot) => void, onError: (e: Error) => void): { poke: () => void; now: () => Promise<void>; start: () => void; stop: () => void } {
  let snap: Snapshot | null = null;
  let cursor: string | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let shown: Snapshot | null = null;
  let bootBuildId: string | undefined;
  let frame = 0;
  let timer = 0;
  const show = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = timer = 0;
    if (stopped || !snap || snap === shown) return;
    const bid = snap.daemon?.buildId;
    if (bid) {
      if (!bootBuildId) bootBuildId = bid;
      else if (bootBuildId !== bid) {
        // The persistent daemon swapped to a newer build: reload so the window gets the matching UI bundle.
        window.location.reload();
        return;
      }
    }
    shown = snap;
    onSnap(snap);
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
    try {
      do {
        again = false;
        // Nothing yet: a small copy first (each chat's newest messages), so the window draws without waiting for a
        // long history; everything follows right after.
        const since = snap && cursor ? '?since=' + encodeURIComponent(cursor) : snap ? '' : '?recent=' + FIRST_RECENT;
        // No answer from the small-change route (a server from before it, or a test that serves its own state at
        // /api/state): the whole state, as the window used to, still keeping every object that didn't change.
        const d = await api<StateDelta>('GET', '/api/state/window' + since).catch(async (): Promise<StateDelta> => {
          cursor = null;
          return { full: true, cursor: '', state: await api<Snapshot>('GET', '/api/state') };
        });
        if (stopped) return;
        const t = performance.now();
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
        if (d.partial) {
          // Shown now; the whole state is asked for at once.
          show();
          cursor = null;
          again = true;
          continue;
        }
        soon();
      } while (again && !stopped);
    } catch (e) {
      onError(e as Error);
    } finally {
      running = null;
    }
  };
  const poke = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) return (again = true), running;
    return (running = run());
  };
  return {
    poke: () => void poke(),
    /** Up to date now, shown at once (after you made or deleted something and want to go to it). */
    now: async () => {
      await poke();
      show();
    },
    /** Follows again after stop() (React runs an effect's cleanup and the effect again in dev mode). */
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
    x.open('POST', `/api/projects/${projectId}/uploads`);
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
  return `/api/projects/${projectId}/files/${a.id}/${encodeURIComponent(a.name)}?t=${encodeURIComponent(token)}`;
}
