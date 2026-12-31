/**
 * Updates you notice (owner's pick 2026-12-24, option A): one card above your name on the Mac and on top of Home on the
 * iPhone, for the AI tools and for Surfers itself. The server makes the card (updateCard) and puts it in the snapshot
 * with its words, so the Mac, the phone and another computer's window all say the same thing and only draw it.
 *
 * Yellow (tone 'need') is only for an update something waits on. A routine one is plain ink.
 */
import { AGENTS, appUpdateMode, type AppSettings, type AppUpdateState, type DaemonState } from './types.js';

/** The AI tools Surfers looks up newer versions of. It doesn't update every one itself (ToolUpdate.canUpdate): a copy you installed can be yours to update. */
export const UPDATE_TOOLS = ['claude', 'codex', 'grok', 'gemini', 'antigravity'] as const;
export type UpdateToolId = (typeof UPDATE_TOOLS)[number];
export const isUpdateTool = (x: unknown): x is UpdateToolId => (UPDATE_TOOLS as readonly unknown[]).includes(x);

const DAY = 24 * 60 * 60 * 1000;
/** With automatic updates on, one that found no quiet moment for this long shows on the card. */
export const SHOW_AFTER = DAY;
/** Later: this tool says nothing for a week (Claude Code has a new version almost every weekday). */
export const QUIET_FOR = 7 * DAY;

/**
 * What decides which version you get, when that isn't simply the maker's newest:
 *   homebrew   Homebrew's own version, which can be behind
 *   stable     Claude Code's slower stable releases, picked in Claude Code
 *   self       a copy you installed yourself, so it's yours to update (command)
 */
export type ToolHow = 'homebrew' | 'stable' | 'self';

/** What the last check said about one AI tool on this computer. */
export interface ToolUpdate {
  current?: string;
  latest?: string;
  available: boolean;
  /** Surfers can run the update itself. */
  canUpdate: boolean;
  how?: ToolHow;
  /** The maker's newest version, when it's newer than the one you can get (latest). */
  newest?: string;
  /** Why the newest version isn't used: it didn't pass its test on this computer, or you went back from it (Codex). */
  held?: string;
  /** The version before this one, still here to go back to (Codex). */
  back?: string;
  /** How to update a copy you installed yourself. */
  command?: string;
  /** When its maker last answered. */
  checkedAt?: number;
  /** Updating takes the old version's files away, so running turns end first (Homebrew, the app's own copies). */
  replaces?: boolean;
  /** What's new, in a line. */
  notes?: string;
  error?: string;
  /** When an update was first seen waiting; kept while a newer one takes its place. */
  since?: number;
  /** Later was pressed: nothing on the card until then. */
  quietUntil?: number;
  /** The tool stopped working until it's updated. */
  needed?: boolean;
  /** The last automatic try, and whether it worked. */
  autoAt?: number;
  autoFailed?: boolean;
}

export interface UpdatesState {
  tools: Partial<Record<UpdateToolId, ToolUpdate>>;
  /** When a check last got an answer from at least one of them. */
  checkedAt?: number;
  /** Being asked right now. */
  checking?: UpdateToolId[];
  /** Going on now. auto: started by itself, so the card stays away. */
  run?: { ids: UpdateToolId[]; at: number; waiting?: boolean; testing?: boolean; auto?: boolean };
  failed?: { ids: UpdateToolId[]; error: string };
  /** One thing to know, until you press OK: a version that wasn't taken, or one Surfers went back from. */
  said?: { id: UpdateToolId; title: string; note: string };
  done?: { items: { id: UpdateToolId; version?: string; notes?: string }[]; auto?: boolean; needed?: boolean };
}

export type UpdateItemId = UpdateToolId | 'surfers';

export interface UpdateCardItem {
  id: UpdateItemId;
  name: string;
  version?: string;
  notes?: string;
  state?: 'done' | 'now';
}

/** The card as every screen draws it. No card: nothing to say. */
export interface UpdateCard {
  kind: 'offer' | 'ask' | 'waiting' | 'updating' | 'failed' | 'finishing' | 'done';
  title: string;
  note?: string;
  sub?: string;
  /** One update: whose logo. */
  icon?: UpdateItemId;
  /** Several: a row each. */
  items?: UpdateCardItem[];
  tone?: 'need' | 'bad' | 'ok';
  /** 0 to 100 when known, for the bar; missing while updating means a moving bar. */
  progress?: number;
  /** The main button, Later, and Close, OK or Cancel. */
  act?: string;
  /** A second choice beside the main one, for 'ask': Restart anyway. */
  alt?: string;
  later?: boolean;
  close?: string;
  /** A few words, for the small button when the sidebar is closed. */
  short: string;
  /** For 'need': the AI its chats wait on. */
  agent?: UpdateToolId;
}

export const toolName = (id: UpdateItemId) => (id === 'surfers' ? 'Surfers' : AGENTS[id].program);

export interface UpdateCardInput {
  updates?: UpdatesState;
  app?: AppUpdateState;
  daemon?: DaemonState;
  settings?: AppSettings;
  win?: boolean;
  /** Restarting Surfers stops the work going on: its server goes with the window (Windows). */
  stops?: boolean;
  now: number;
  /** Work going on now: on one AI, or all of it. */
  jobs: (id?: UpdateToolId) => number;
}

/** Automatic updates of the AI tools. On unless you turned it off. */
export const autoTools = (s: AppSettings | undefined) => s?.toolUpdates !== false;

/** The AI tools whose update the card offers now. */
export function offeredTools({ updates, settings, now }: Pick<UpdateCardInput, 'updates' | 'settings' | 'now'>): UpdateToolId[] {
  return UPDATE_TOOLS.filter((id) => {
    const t = updates?.tools[id];
    if (!t?.available || !t.canUpdate || !t.latest) return false;
    if (t.needed) return true;
    if ((t.quietUntil || 0) > now) return false;
    return !autoTools(settings) || now - (t.since ?? now) >= SHOW_AFTER;
  });
}

/** Whether the card offers Surfers itself: out (Ask) or downloaded, and not put off with Later. */
export function appOffered(u: AppUpdateState | undefined, settings: AppSettings | undefined, win = false): boolean {
  const mode = appUpdateMode(settings, win);
  if (!u?.shell || !u.version || u.dismissed === u.version) return false;
  // Auto says nothing by itself, but an update you asked for (Check for updates) is offered like any other.
  if (mode === 'auto') return !!u.asked && u.state === 'ready';
  // A check going on over an update that's out keeps the card where it is.
  return u.state === 'ready' || (mode === 'ask' && (u.state === 'available' || u.state === 'checking'));
}

/** What a downloaded update does when you leave it. Windows' installer opens the app again, so nothing goes in on quit there. */
export const onQuit = (win = false) => (win ? '' : 'Installs when you quit.');
export const jobsWord = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`;
/** What Restart anyway does to the work going on. */
export const cutWords = (n: number) => (n === 1 ? 'Restarting now stops it partway. It picks up again after, but a command still running is lost.' : 'Restarting now stops them partway. They pick up again after, but a command still running is lost.');
const list = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

export function updateCard(i: UpdateCardInput): UpdateCard | undefined {
  const { updates: u, app } = i;
  const tool = (id: UpdateToolId) => u?.tools[id];
  const row = (id: UpdateToolId): UpdateCardItem => ({ id, name: toolName(id), version: tool(id)?.latest, notes: tool(id)?.notes });

  if (i.daemon?.pendingUpdate && !i.daemon.swapping) {
    const n = i.daemon.pendingUpdate.activeCount;
    return { kind: 'finishing', icon: 'surfers', title: `Surfers${i.daemon.pendingUpdate.version ? ' ' + i.daemon.pendingUpdate.version : ''}`, sub: `The last part goes in when ${n ? jobsWord(n) + (n === 1 ? ' finishes' : ' finish') : 'the work going on finishes'}. Nothing to do.`, short: 'Finishing…' };
  }

  const run = u?.run;
  if (run && !run.auto) {
    const id = run.ids[Math.min(run.at, run.ids.length - 1)];
    const n = i.jobs(id);
    if (run.waiting) return { kind: 'waiting', icon: id, title: `${toolName(id)} updates soon`, sub: `It goes in when ${n ? jobsWord(n) + (n === 1 ? ' finishes its' : ' finish their') : 'the work going on finishes its'} turn, so nothing is cut off.`, close: 'Cancel', short: 'Waiting…' };
    if (run.ids.length > 1) return { kind: 'updating', title: `Updating ${run.at + 1} of ${run.ids.length}…`, items: run.ids.map((x, at) => ({ ...row(x), ...(at < run.at ? { state: 'done' as const } : at === run.at ? { state: 'now' as const } : {}) })), progress: Math.round((run.at / run.ids.length) * 100), short: 'Updating…' };
    if (run.testing) return { kind: 'updating', icon: id, title: `Testing ${toolName(id)} ${tool(id)?.latest || ''}…`.replace(' …', '…'), sub: 'A few seconds, on this computer. Chats use it once it passes.', short: 'Testing…' };
    return { kind: 'updating', icon: id, title: `Updating ${toolName(id)}…`, sub: tool(id)?.needed ? 'Waiting work starts again when it’s done.' : n ? `${jobsWord(n)} ${n === 1 ? 'keeps' : 'keep'} working.` : 'Usually under a minute. You can keep working.', short: 'Updating…' };
  }
  if (app?.shell && app.state === 'installing') return { kind: 'updating', icon: 'surfers', title: 'Restarting Surfers…', sub: 'Back in a few seconds.', short: 'Restarting…' };
  if (app?.shell && app.hold) {
    const n = app.jobs || 1;
    const one = n === 1;
    if (app.hold === 'wait') return { kind: 'waiting', icon: 'surfers', title: 'Surfers restarts soon', sub: `When ${jobsWord(n)} ${one ? 'finishes' : 'finish'}, so nothing is cut off.`, close: 'Cancel', short: 'Waiting…' };
    return { kind: 'ask', icon: 'surfers', title: `${jobsWord(n)} ${one ? 'is' : 'are'} working`, sub: cutWords(n), act: 'When done', alt: 'Restart anyway', short: 'Restart?' };
  }
  if (app?.shell && app.asked && app.state === 'downloading') return { kind: 'updating', icon: 'surfers', title: `Downloading Surfers ${app.version || ''}…`.replace(' …', '…'), sub: 'You can keep working.', progress: Math.round((app.progress || 0) * 100), short: 'Updating…' };

  if (u?.failed) {
    const { ids, error } = u.failed;
    const on = ids.length === 1 ? tool(ids[0])?.current : undefined;
    return { kind: 'failed', title: `Couldn’t update ${list(ids.map(toolName))}`, note: error + (on && !error.includes(on) ? ` You’re still on ${on}.` : ''), tone: 'bad', act: 'Try again', close: 'Close', short: 'Try again' };
  }
  // Check now in Settings, About says its own failure there; with a version known it was the update that failed.
  if (app?.shell && app.asked && app.state === 'error' && app.version) return { kind: 'failed', icon: 'surfers', title: 'Couldn’t update Surfers', note: `${app.error || 'The update didn’t finish.'} You’re still on ${app.current}.`, tone: 'bad', act: 'Try again', close: 'Close', short: 'Try again' };

  const offered = offeredTools(i);
  const need = offered.find((id) => tool(id)?.needed);
  if (need) return { kind: 'offer', title: `${toolName(need)} needs an update`, note: 'This version stopped working. Waiting work carries on by itself after the update.', tone: 'need', act: 'Update', short: 'Update needed', agent: need };

  if (u?.said) return { kind: 'done', icon: u.said.id, title: u.said.title, note: u.said.note, close: 'OK', short: `${toolName(u.said.id)}: read why` };

  if (u?.done) {
    const { items, auto, needed } = u.done;
    const one = items.length === 1 ? items[0] : undefined;
    const names = list(items.map((x) => toolName(x.id)));
    if (auto) return { kind: 'done', tone: 'ok', title: `${names} updated ${one ? 'itself' : 'themselves'}`, note: one ? [one.version, one.notes].filter(Boolean).join(' · ') : undefined, items: one ? undefined : items.map((x) => ({ id: x.id, name: toolName(x.id), version: x.version, notes: x.notes })), close: 'OK', short: 'Updated' };
    const n = one ? i.jobs(one.id) : 0;
    return { kind: 'done', tone: 'ok', title: one ? `${names} ${one.version || ''}`.trim() : `${names} are updated`, sub: needed ? 'Updated. Waiting work carried on.' : n ? `Updated. ${jobsWord(n)} ${n === 1 ? 'switches on its' : 'switch on their'} next turn.` : 'Updated. New turns use it.', short: 'Updated' };
  }

  const surfers = appOffered(app, i.settings, i.win);
  const ready = app?.state === 'ready';
  if (surfers && !offered.length) {
    const n = i.jobs();
    // On a Mac the server lives on in the background; on Windows it stops with the window, so Restart now asks first.
    const work = n && !i.stops ? `${jobsWord(n)} ${n === 1 ? 'keeps' : 'keep'} working if you restart.` : '';
    const sub = ready ? [onQuit(i.win), work].filter(Boolean).join(' ') || undefined : 'Downloads, then restarts the window.';
    return { kind: 'offer', icon: 'surfers', title: `Surfers ${app!.version} is ${ready ? 'ready' : 'out'}`, note: releaseLine(app!.notes), sub, act: ready ? 'Restart now' : 'Update', later: true, short: ready ? 'Restart now' : 'Update' };
  }
  if (offered.length + (surfers ? 1 : 0) > 1) {
    const items = [...offered.map(row), ...(surfers ? [{ id: 'surfers' as const, name: 'Surfers', version: app!.version, notes: releaseLine(app!.notes) }] : [])];
    return { kind: 'offer', title: `${items.length} updates`, items, act: 'Update all', later: true, short: `Update ${items.length}` };
  }
  if (offered.length) {
    const id = offered[0];
    const n = i.jobs(id);
    return { kind: 'offer', icon: id, title: `${toolName(id)} ${tool(id)!.latest}`, note: tool(id)!.notes, sub: n ? `${jobsWord(n)} ${n === 1 ? 'keeps' : 'keep'} working, and ${n === 1 ? 'uses' : 'use'} it from the next turn.` : undefined, act: 'Update', later: true, short: 'Update' };
  }
  return undefined;
}

// ---------- Settings, AI ----------

export interface ToolLine {
  state: 'checking' | 'waiting' | 'updating' | 'failed' | 'available' | 'ok';
  /** Under the version, in a few words. */
  text: string;
  /** Behind the small i: why, when the words alone don't say. */
  info?: string;
  /** The button it offers. */
  act?: 'check' | 'update';
}

/** One AI tool's version row in Settings, AI. */
export function toolLine(id: UpdateToolId, u: UpdatesState | undefined): ToolLine | undefined {
  const t = u?.tools[id];
  if (!t) return undefined;
  const now = u.run?.ids[u.run.at] === id;
  if (now) return u.run!.waiting ? { state: 'waiting', text: 'Waiting for its turns to end', info: 'It goes in when the work on it now has finished its turn, so nothing is cut off.' } : { state: 'updating', text: `${u.run!.testing ? 'Testing' : 'Updating to'} ${t.latest || ''}…`.replace(/( to)? …$/, '…') };
  if (u.checking?.includes(id)) return { state: 'checking', text: 'Checking…' };
  if (u.failed?.ids.includes(id)) return { state: 'failed', text: 'Couldn’t update', info: u.failed.error, act: t.available && t.canUpdate ? 'update' : 'check' };
  if (t.error) return { state: 'failed', text: 'Couldn’t check', info: t.error, act: 'check' };
  const out = t.newest ? `${t.newest} is out. ` : '';
  if (t.held) return { state: 'ok', text: `Staying on ${t.current}`, info: `${t.held} The next version is tried when it’s out.`, act: 'check' };
  if (t.available) return { state: 'available', text: `${t.latest} available`, info: t.canUpdate ? t.notes : t.command ? `You installed this one yourself. Update it in Terminal with: ${t.command}` : 'Update it the way you installed it.', act: t.canUpdate ? 'update' : 'check' };
  const why = t.newest && t.how === 'homebrew' ? `${out}You have the newest version Homebrew offers.` : t.newest && t.how === 'stable' ? `${out}Claude Code is set to its stable releases, which come later.` : undefined;
  return { state: 'ok', text: 'Up to date', info: why, act: 'check' };
}

// ---------- what's new, in a line ----------

/** Plain words of one release note line: no code marks, links or brackets, cut at a clause, never long. */
function plainNote(line: string): string {
  let s = line.replace(/^\s*[-*]\s+/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s*\([^()]*\)/g, '').replace(/[`*_]{1,2}([^`*_]+)[`*_]{1,2}/g, '$1').trim();
  s = s.split(/\s[—–]\s|;\s|(?<=[a-z0-9])\.\s/)[0].trim();
  if (s.length > 110) s = s.slice(0, 110).replace(/\s+\S*$/, '') + '…';
  return s.replace(/[.,:;]$/, '') + (s.endsWith('…') ? '' : '.');
}

/**
 * What changed in Claude Code between two versions, from its CHANGELOG.md ("## 2.1.354" headings, newest first, with
 * "- Added …" lines): the first thing added since yours, else the first line that isn't only "Bug fixes".
 */
export function changelogLine(md: string, isNew: (version: string) => boolean): string | undefined {
  const lines: string[] = [];
  let on = false;
  for (const l of md.split('\n')) {
    const h = l.match(/^##\s+v?(\d+(?:\.\d+)+)/);
    if (h) on = isNew(h[1]);
    else if (on && /^\s*-\s/.test(l)) lines.push(l);
  }
  const said = lines.find((l) => /^\s*-\s+Add(ed|s)\b/.test(l)) || lines.find((l) => !/^\s*-\s+Bug fixes/i.test(l)) || lines[0];
  return said && plainNote(said);
}

/** What's new in Surfers, from its release notes: the bold names of the first New lines, else the first sentence. */
export function releaseLine(md: string | undefined): string | undefined {
  if (!md?.trim()) return undefined;
  const bold = [...(md.split(/^##\s+New\s*$/m)[1]?.split(/^##\s/m)[0] || '').matchAll(/^\s*[-*]\s+\*\*(.+?)\*\*/gm)].map((m) => m[1].replace(/[.,:]$/, ''));
  if (bold.length) return bold.slice(0, 2).join('. ') + '.';
  const first = md.split('\n').find((l) => l.trim() && !l.startsWith('#'));
  return first && plainNote(first);
}

/**
 * Does this error from an AI's program say it is too old to run? Claude Code: "It looks like your version of Claude Code
 * (2.1.1) needs an update. A newer version (2.1.9 or higher) is required to continue."
 * Codex: "The 'gpt-…' model requires a newer version of Codex."
 */
export function isTooOldError(text: string | undefined): boolean {
  if (!text) return false;
  return /\bversion of (claude code|codex|grok|gemini|antigravity)[^\n]{0,60}\b(needs an update|is too old|is outdated|is no longer supported)|\bnewer version (\([^)]*\) )?(of (claude code|codex|grok|gemini|antigravity)[^\n]{0,40} )?is required\b|\brequires a newer version of codex\b|\b(claude code|grok build|gemini cli|antigravity cli)\b[^\n]{0,60}\b(needs to be updated|is too old|is no longer supported)/i.test(text);
}
