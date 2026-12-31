import { useSyncExternalStore } from 'react';
import { better, codeWords, hintNames, joinSaid, sendIt, spell } from '../shared/said';
import { openBox } from './box-focus';
import { toast, toastError, withUndo } from './menu';
import { isMac } from './platform';
import { recall, remember } from './storage';

/*
 * Talk instead of type (owner's pick 2026-12-31, "Live words plus the name fix, controls in the box"). The listening is
 * a small program inside the Mac app (src-tauri/talk), reached through the shell (src-tauri/src/talk.rs): Apple's engine
 * gives the words as you say them, and when you stop Whisper looks once more at the names. Both run on this Mac.
 *
 * One microphone, one session at a time, for one message box. It listens only between your press and your stop, and only
 * while that box can be seen: the program closes the microphone by itself when this page stops saying so.
 * Without the shell (a browser, Windows) or before macOS 26 there is no button at all.
 */

/** What a message box does for the session that is in it. Belongs to one draft, also after the box shows another. */
export interface TalkBox {
  key: string;
  el: () => HTMLElement | null;
  begin: (id: number) => void;
  write: (id: number, text: string, done: string) => void;
  finish: (id: number, text: string) => void;
  better: (id: number, text: string, atOnce: boolean) => void;
  /** Takes out what was said since `origin`. Gives back what stood there, or null when there was nothing. */
  cancel: (origin: string, edited: boolean) => string | null;
  forget: () => void;
  text: () => string;
  put: (text: string) => void;
  send: () => void;
}

export type Phase = 'off' | 'opening' | 'on' | 'paused';
export type Note =
  | { is: 'not-allowed' | 'no-microphone' | 'offer' }
  | { is: 'language'; name: string; pct: number }
  | { is: 'language-ready'; name: string };

interface Names { have: boolean; pct?: number; error?: string }
interface State {
  can: boolean;
  key: string | null;
  phase: Phase;
  /** Said and sent: waiting for the last words before it goes. */
  sending: string | null;
  note: (Note & { key: string }) | null;
  langs: { id: string; name: string }[];
  /** What this Mac speaks, when you haven't picked. */
  lang: string;
  names: Names;
}

const LANG = 'surfers-talk-lang';
const FIX = 'surfers-talk-fix';
const VOICE = 'surfers-talk-send';
const OFFERED = 'surfers-talk-offered';
const CAN = 'surfers-talk-can';

/** A press longer than this is a hold: it listens while you hold, and stops when you let go. */
const HOLD = 380;
/** Send waits this long for the last words, and no longer. */
const SEND_WAIT = 3000;
/** "Send it" is an order once nothing follows it. */
const VOICE_WAIT = 900;
const BEAT = 2000;
const NO_FILE = 'The download stopped. Try again in Settings, General.';

type Invoke = (cmd: string, args: unknown) => Promise<unknown>;
const shell = (): Invoke | undefined => (isMac && typeof window !== 'undefined' ? (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__?.invoke : undefined);

let state: State = { can: !!shell() && recall(CAN) === '1', key: null, phase: 'off', sending: null, note: null, langs: [], lang: '', names: { have: false } };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  subs.forEach((f) => f());
};
export const useTalk = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => state);

/** How loud it is, straight to the bars: many times a second, so not through React. */
const ears = new Set<(v: number) => void>();
export const onLevel = (f: (v: number) => void) => (ears.add(f), () => void ears.delete(f));

/** One listening, from a press to its last word. A pause ends one and Go on starts the next. */
interface Take {
  id: number;
  box: TalkBox;
  hints: string[];
  stopped: boolean;
  /** What stands in the box so far. */
  seen: string;
  raw: string;
  /** Waiting for the second look. */
  looking?: number;
}
const takes = new Map<number, Take>();
let session: { box: TalkBox; take: Take | null; origin: string; edited: boolean; ms: number; since: number } | null = null;
let last = 0;
let tick = 0;
let lastBeat = 0;
let voice = 0;
/** Your crew and projects, for the hints and their spelling (App.tsx keeps it). */
let crew: () => string[] = () => [];
export const talkNames = (f: () => string[]) => void (crew = f);
export const knownNames = () => crew();

const say = (m: Record<string, unknown>): Promise<unknown> => {
  const invoke = shell();
  return invoke ? invoke('talk', { m }) : Promise.reject(new Error('none'));
};

export const talkSettings = {
  lang: () => recall(LANG) || '',
  setLang: (id: string) => (remember(LANG, id), set({})),
  fix: () => recall(FIX) !== 'off',
  setFix: (on: boolean) => (remember(FIX, on ? null : 'off'), set({})),
  voice: () => recall(VOICE) === 'on',
  setVoice: (on: boolean) => (remember(VOICE, on ? 'on' : null), set({})),
};
const langName = () => (state.langs.find((l) => l.id === (talkSettings.lang() || state.lang))?.name || 'Your language').replace(/ \(.*\)$/, '');

export function getNames() {
  talkSettings.setFix(true);
  remember(OFFERED, '1');
  set({ names: { have: false, pct: 0 }, note: state.note?.is === 'offer' ? null : state.note });
  say({ do: 'names-get' }).catch(() => set({ names: { have: false, error: NO_FILE } }));
}
export const stopNames = () => void say({ do: 'names-stop' }).catch(() => undefined);
export const deleteNames = () => void say({ do: 'names-delete' }).catch(() => undefined);
export const openMicrophoneSettings = () => (closeNote(), void say({ do: 'settings' }).catch(() => undefined));
/** Asks again what this Mac can do and has (Settings opening). */
export const askTalk = () =>
  void say({ do: 'status' }).catch(() => {
    remember(CAN, null);
    if (state.can) set({ can: false });
  });

export function closeNote() {
  if (state.note?.is === 'offer') remember(OFFERED, '1');
  if (state.note?.is === 'language') for (const t of takes.values()) void say({ do: 'stop', id: t.id }).catch(() => undefined);
  if (state.note) set({ note: null });
}

/* The session */

export function start(box: TalkBox) {
  if (session && session.box !== box) done();
  if (!session) session = { box, take: null, origin: box.text(), edited: false, ms: 0, since: 0 };
  // Words from the press before may still get their second look: the box keeps their places.
  const id = ++last;
  const lately = [...(box.el()?.closest('.col')?.querySelectorAll('.reply, .user-msg') || [])].slice(-12).reverse().map((e) => e.textContent || '');
  const names = crew();
  const take: Take = { id, box, hints: codeWords(lately), stopped: false, seen: '', raw: '' };
  takes.set(id, take);
  session.take = take;
  box.begin(id);
  set({ phase: 'opening', key: box.key, note: null });
  say({ do: 'listen', id, lang: talkSettings.lang() || undefined, names: hintNames(names, lately), fix: talkSettings.fix() }).catch(() => {
    takes.delete(id);
    if (session?.take === take) off();
    toastError('Couldn’t start listening. Quit Surfers, open it again and press the microphone.');
  });
}

/** Stops the microphone now. The last words, and the names, still land where they belong. */
function stopTake() {
  const take = session?.take;
  if (!take || take.stopped) return;
  take.stopped = true;
  if (session!.since) (session!.ms += Date.now() - session!.since), (session!.since = 0);
  clearInterval(tick);
  clearTimeout(voice);
  void say({ do: 'stop', id: take.id }).catch(() => lost());
}

export function pause() {
  if (!session || state.phase === 'off' || state.phase === 'paused') return;
  stopTake();
  set({ phase: 'paused' });
}

function off() {
  if (session?.since) session.since = 0;
  clearInterval(tick);
  clearTimeout(voice);
  session = null;
  set({ phase: 'off', key: null });
}

export function done() {
  if (!session) return;
  stopTake();
  off();
}

/** Stops listening and waits, not for long, until the last words stand in the box: Surfers is about to restart. */
export async function finishTalk(ms = 1500): Promise<void> {
  done();
  const until = Date.now() + ms;
  // Words that only wait for their second look are in the box already.
  while ([...takes.values()].some((t) => t.looking === undefined) && Date.now() < until) await new Promise((r) => setTimeout(r, 30));
}

/** Takes out what you said and closes the microphone. Undo brings the words back. */
export function cancel() {
  if (!session) return;
  const { box, origin, edited } = session;
  for (const t of [...takes.values()]) {
    if (t.box !== box) continue;
    void say({ do: 'drop', id: t.id }).catch(() => undefined);
    drop(t);
  }
  off();
  const said = box.cancel(origin, edited);
  if (said !== null) withUndo('Took out what you said', { undo: () => box.put(said) });
}

/** Return or Send. What you said last is still on its way: it goes with the message, unless that takes too long. */
export function sendFrom(box: TalkBox) {
  if (session?.box === box) done();
  if (state.sending === box.key) return;
  if (!waiting(box)) return box.send();
  set({ sending: box.key });
  const until = Date.now() + SEND_WAIT;
  const look = () => {
    if (state.sending !== box.key) return;
    if (waiting(box) && Date.now() < until) return void window.setTimeout(look, 30);
    set({ sending: null });
    for (const t of [...takes.values()]) if (t.box === box) drop(t);
    box.forget();
    box.send();
  };
  look();
}
const waiting = (box: TalkBox) => [...takes.values()].some((t) => t.box === box);

function drop(t: Take) {
  clearTimeout(t.looking);
  takes.delete(t.id);
}

/** Its box shows another chat, or is gone: the microphone closes and the words stay in the chat you left. */
export function left(box: TalkBox) {
  if (state.note?.key === box.key && state.note.is !== 'offer') closeNote();
  // Sent, and then you went on: it doesn't wait for the names any more.
  if (state.sending === box.key) {
    set({ sending: null });
    for (const t of [...takes.values()]) if (t.box === box) drop(t);
    return box.send();
  }
  if (session?.box !== box) return;
  const listened = state.phase !== 'paused';
  done();
  if (listened) window.dispatchEvent(new CustomEvent('surfers-talk-left', { detail: { key: box.key } }));
}

/** You typed or pasted: the microphone stops, so what you say to someone else doesn't end up in it. */
export function touched(box: TalkBox) {
  if (session?.box !== box) return;
  session.edited = true;
  pause();
}

/** Something lies over the box, or it isn't on screen: nothing would show that it listens. */
const hidden = (box: TalkBox) => {
  const el = box.el();
  return !el || !el.isConnected || el.offsetParent === null || !!el.closest('[aria-hidden="true"]') || covered();
};
const covered = () => document.hidden || [...document.querySelectorAll<HTMLElement>('.backdrop, .mcp-scrim, .lightbox, .fv-dim, .aw-full')].some((e) => e.offsetWidth > 0 && !e.closest('.closing, .leaving'));

function beat() {
  if (!session) return;
  if (hidden(session.box)) return done(), toast('Stopped listening');
  if (Date.now() - lastBeat < BEAT) return;
  lastBeat = Date.now();
  void say({ do: 'beat' }).catch(() => lost());
}

export const talkedFor = () => (session ? session.ms + (session.since ? Date.now() - session.since : 0) : 0);

/** The program is gone: what stands in the box stays. */
function lost() {
  for (const t of [...takes.values()]) drop(t), t.box.forget();
  if (!session) return;
  const live = state.phase !== 'paused';
  off();
  if (live) toastError('It stopped listening. What you said so far is in the box.');
}

const polish = (t: Take, text: string) => spell(text, crew(), t.hints);

type Line = { is: string; id?: number; [k: string]: unknown };
function hear(m: Line) {
  const t = m.id === undefined ? undefined : takes.get(m.id);
  const mine = !!t && session?.take === t && !t.stopped;
  switch (m.is) {
    case 'status': {
      const can = !!m.ok;
      remember(CAN, can ? '1' : null);
      return set({ can, langs: (m.langs as State['langs']) || [], lang: String(m.lang || '') });
    }
    case 'names': {
      const was = state.names;
      const now: Names = { have: !!m.have, pct: m.pct as number | undefined, error: m.error as string | undefined };
      set({ names: now });
      if (now.have && was.pct !== undefined) toast('Names come out right from now on');
      if (now.error && was.pct !== undefined) toastError(now.error);
      return;
    }
    case 'getting':
      if (!t || t.stopped) return;
      if (session?.take === t) off();
      return set({ note: { is: 'language', name: langName(), pct: Number(m.pct) || 0, key: t.box.key } });
    case 'on':
      if (!t || !mine) return;
      session!.since = Date.now();
      lastBeat = 0;
      clearInterval(tick);
      tick = window.setInterval(beat, 250);
      set({ phase: 'on' });
      return beat();
    case 'level':
      if (mine) ears.forEach((f) => f(Number(m.v) || 0));
      return;
    case 'words': {
      if (!t) return;
      const first = polish(t, String(m.done || ''));
      t.seen = joinSaid(String(m.done || ''), String(m.live || '')) || t.seen;
      const all = polish(t, t.seen);
      if (all.trim()) t.box.write(t.id, all, first);
      clearTimeout(voice);
      if (mine && talkSettings.voice() && sendIt(all)) voice = window.setTimeout(() => session?.take === t && !t.stopped && sendFrom(t.box), VOICE_WAIT);
      return;
    }
    case 'said': {
      if (!t) return;
      t.raw = String(m.text || '') || t.seen;
      const own = !t.stopped;
      t.stopped = true;
      t.box.finish(t.id, order(polish(t, t.raw)));
      if (m.fix) t.looking = window.setTimeout(() => drop(t), 20_000);
      else drop(t);
      // It stopped by itself.
      if (own && session?.take === t) {
        off();
        if (m.why === 'quiet') toast('Stopped listening. It was quiet for a minute.');
        else if (m.why === 'device') toast('Stopped listening. The microphone went away.');
        else toast('Stopped listening');
      }
      if (t.raw.trim() && !state.names.have && state.names.pct === undefined && talkSettings.fix() && !recall(OFFERED) && !state.sending && session === null) set({ note: { is: 'offer', key: t.box.key } });
      return;
    }
    case 'better': {
      if (!t) return;
      const text = String(m.text || '');
      if (text) t.box.better(t.id, order(polish(t, better(t.raw, text))), state.sending === t.box.key);
      return drop(t);
    }
    case 'off': {
      if (!t) return;
      const key = t.box.key;
      drop(t);
      t.box.finish(t.id, '');
      if (session?.take === t && state.phase !== 'paused') off();
      const why = String(m.why);
      if (why === 'not-allowed' || why === 'no-microphone') return set({ note: { is: why, key } });
      if (why === 'got-language') {
        const note: State['note'] = { is: 'language-ready', name: langName(), key };
        set({ note });
        return void window.setTimeout(() => state.note === note && set({ note: null }), 6000);
      }
      if (state.note?.is === 'language') set({ note: null });
      if (why === 'no-language') toastError('Apple has no words for this language yet. Pick another in Settings, General.');
      if (why === 'language-failed') toastError(`Couldn’t get ${langName()} from Apple. Check your internet and press the microphone again.`);
      if (why === 'failed') toastError('Couldn’t start listening. Press the microphone again.');
      return;
    }
    case 'gone':
      // After a minute of nothing it ends by itself; then nobody waits for it.
      if (state.names.pct !== undefined) set({ names: { have: false, error: NO_FILE } });
      return void ((session?.take && !session.take.stopped) || takes.size ? lost() : undefined);
  }
}
/** "Send it" is for the app, not part of the message. */
const order = (text: string) => (talkSettings.voice() && sendIt(text)) || text;

/* Pressing: a tap starts and stops, a hold talks while you hold it. */

let held = 0;
export function press(box: TalkBox) {
  held = 0;
  if (session?.box === box && (state.phase === 'on' || state.phase === 'opening')) return done();
  held = Date.now();
  start(box);
}
export function release() {
  const long = held && Date.now() - held > HOLD;
  held = 0;
  if (long && session && state.phase !== 'paused') done();
}

const boxes = new Set<TalkBox>();
export const talkIn = (box: TalkBox) => (boxes.add(box), () => void boxes.delete(box));

export function startTalk() {
  if (!shell()) return;
  (window as unknown as { surfersTalk: typeof hear }).surfersTalk = hear;
  // Not in the way of the window opening.
  window.setTimeout(askTalk, 1200);
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.code !== 'KeyD' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !state.can) return;
      if (e.repeat) return e.preventDefault();
      const el = openBox();
      const box = session?.box || [...boxes].find((b) => b.el() === el);
      if (!box || covered()) return;
      e.preventDefault();
      e.stopPropagation();
      press(box);
      // From the menu or the search list there is no key to let go of.
      if (!e.isTrusted) held = 0;
    },
    true,
  );
  // A Mac tells no page that D came up while ⌘ is down, so either of them ends a hold.
  window.addEventListener('keyup', (e) => held && (e.code === 'KeyD' || e.key === 'Meta') && release(), true);
  window.addEventListener('pointerup', () => held && release(), true);
  window.addEventListener('pointercancel', () => held && release(), true);
  document.addEventListener('visibilitychange', beat);
  window.addEventListener('pagehide', () => void say({ do: 'leave' }).catch(() => undefined));
}
