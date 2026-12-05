/**
 * Watching crew in Ego mode (ego-tools.ts): Surfers runs Ego's own CLI to see which Task Spaces crew have open
 * (listTaskSpaces) and to screenshot the active tab of one, for the Computer tab's live view and its Working line.
 *
 * Only looks: it never adopts, claims, takes over or finishes a space, and never clicks or types. Each look is one
 * short `ego-browser nodejs` run (every run is its own process; spaces and tabs persist in Ego Lite, not here),
 * one at a time.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EGO_CLI } from './ego-tools.js';

export interface EgoSpace {
  id: number;
  name: string;
  /** "user" for your own spaces; anything else ("agent", "agentDelegatedToUser") is a crew member's. */
  ownership: string;
  recentTabTitles?: string[];
}

export interface EgoFrame {
  image: string;
  width: number;
  height: number;
  url?: string;
  title?: string;
  mime: 'image/png';
}

/** The prefix crew put on the Task Spaces they open, so Surfers can tell whose is whose. */
export const spacePrefix = (crewName: string) => `${crewName}: `;

/** A crew space: one an agent opened, not one of yours. */
const crewSpace = (s: EgoSpace) => s.ownership !== 'user';

/**
 * The crew member's open space: one it is known to have opened (mine), else one named with its prefix, else the
 * only crew space nobody else has. Your own spaces never count, nor spaces known to be another crew member's.
 */
export function spaceFor(crewName: string, spaces: EgoSpace[], mine: number[] = [], others: number[] = []): EgoSpace | undefined {
  const crew = spaces.filter(crewSpace);
  const own = crew.find((s) => mine.includes(s.id));
  if (own) return own;
  const want = spacePrefix(crewName).toLowerCase();
  const named = crew.find((s) => s.name.toLowerCase().startsWith(want));
  if (named) return named;
  const free = crew.filter((s) => !others.includes(s.id) && !s.name.includes(': '));
  return free.length === 1 ? free[0] : undefined;
}

export interface EgoCrew {
  id: string;
  name: string;
  /** Spaces it is known to have opened. */
  spaces: number[];
  /** It has a task working now. */
  working: boolean;
  /** When it last ran ego-browser, if Surfers saw it (some AIs never show their commands). */
  egoAt?: number;
}

/**
 * Who opened which space, worked out each time Surfers looks: a space keeps its crew member while it stays open;
 * a new crew space goes to the crew member its name starts with, else to the one crew member driving Ego Lite right
 * then (it ran ego-browser in the last minute, or failing that it's the only one working). When it can't tell, the
 * space stays unassigned rather than shown to the wrong crew member. Returns each crew member's spaces.
 */
export function assignSpaces(spaces: EgoSpace[], crews: EgoCrew[], now = Date.now()): Map<string, number[]> {
  const open = new Set(spaces.filter(crewSpace).map((s) => s.id));
  const out = new Map(crews.map((c) => [c.id, c.spaces.filter((id) => open.has(id))]));
  const taken = new Set([...out.values()].flat());
  const recent = crews.filter((c) => c.egoAt && now - c.egoAt < 60_000);
  const working = crews.filter((c) => c.working);
  const driver = recent.length === 1 ? recent[0] : recent.length === 0 && working.length === 1 ? working[0] : undefined;
  for (const s of spaces.filter(crewSpace)) {
    if (taken.has(s.id)) continue;
    const named = crews.find((c) => s.name.toLowerCase().startsWith(spacePrefix(c.name).toLowerCase()));
    const who = named || driver;
    if (!who) continue;
    out.get(who.id)!.push(s.id);
    taken.add(s.id);
  }
  return out;
}

/**
 * Names of new Task Spaces a script opens with taskSpace("…") that don't start with the crew member's prefix, each
 * with the name it should have. Numeric ids (reusing a space) are fine.
 */
export function misnamedSpaces(script: string, crewName: string): { name: string; want: string }[] {
  const want = spacePrefix(crewName);
  const out: { name: string; want: string }[] = [];
  for (const m of script.matchAll(/\btaskSpace\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
    const name = m[2];
    if (!name.trim() || name.toLowerCase().startsWith(want.toLowerCase())) continue;
    out.push({ name, want: want + name.replace(/^[^:]{1,40}:\s*/, '') });
  }
  return out;
}

/** A PNG's size, from its header. */
function pngSize(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const MARK = '__surfers_ego__';

export class EgoWatch {
  private queue: Promise<unknown> = Promise.resolve();
  private listed: { at: number; spaces: Promise<EgoSpace[]> } | null = null;
  private dir: string;

  constructor(
    dataDir: string,
    /** The CLI: ~/.local/bin/ego-browser, where Ego Lite installs it. Tests pass a stand-in. */
    private bin = process.env.SURFERS_EGO_BIN || path.join(os.homedir(), '.local', 'bin', EGO_CLI),
  ) {
    this.dir = path.join(dataDir, 'ego-frames');
  }

  available(): boolean {
    return fs.existsSync(this.bin);
  }

  /** Runs one script in Ego's embedded Node and returns the JSON it printed after the mark. */
  private run<T>(script: string, timeoutMs = 15_000): Promise<T> {
    const next = this.queue.then(
      () =>
        new Promise<T>((resolve, reject) => {
          if (!this.available()) return reject(new Error('Ego Lite\'s ego-browser tool is not on this Mac. Open Ego Lite once to install it.'));
          const child = spawn(this.bin, ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
          let out = '';
          let err = '';
          const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
          child.stdout.on('data', (d) => (out += d));
          child.stderr.on('data', (d) => (err += d));
          child.on('error', (e) => {
            clearTimeout(timer);
            reject(e);
          });
          child.on('close', () => {
            clearTimeout(timer);
            // Ego's runtime prints a script's console.log on stderr, so the answer is looked for in both.
            const line = (out + '\n' + err).split('\n').find((l) => l.includes(MARK));
            if (!line) return reject(new Error((err || out).trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'Ego Lite did not answer.'));
            try {
              const v = JSON.parse(line.slice(line.indexOf(MARK) + MARK.length));
              if (v && typeof v === 'object' && 'error' in v) reject(new Error(String(v.error)));
              else resolve(v as T);
            } catch {
              reject(new Error('Ego Lite gave an answer Surfers could not read.'));
            }
          });
          child.stdin.end(script);
        }),
    );
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The Task Spaces open in Ego Lite, looked up at most every 2 s. */
  spaces(): Promise<EgoSpace[]> {
    if (this.listed && Date.now() - this.listed.at < 2000) return this.listed.spaces;
    const spaces = this.run<EgoSpace[]>(`const s = await listTaskSpaces();\nconsole.log(${JSON.stringify(MARK)} + JSON.stringify(s.map((x) => ({ id: x.id, name: x.name, ownership: x.ownership, recentTabTitles: x.recentTabTitles }))));`).then((list) =>
      Array.isArray(list) ? list.filter((s) => typeof s?.id === 'number').map((s) => ({ ...s, name: String(s.name || ''), ownership: String(s.ownership || '') })) : [],
    );
    this.listed = { at: Date.now(), spaces };
    spaces.catch(() => (this.listed = null));
    return spaces;
  }

  /**
   * A screenshot of the tab in front in one crew space. Only for crew spaces still in an agent's hands: a space handed
   * to you (sign-in, 2FA) or your own is yours, and looking in would need Ego's takeover, which is not a look.
   */
  async frame(space: EgoSpace): Promise<EgoFrame> {
    if (space.ownership === 'user' || space.ownership === 'agentDelegatedToUser') throw new Error(space.ownership === 'user' ? 'That Space is yours, not a crew member\'s.' : 'The crew member handed this Space to you. Finish in Ego Lite.');
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `space-${space.id}.png`);
    fs.rmSync(file, { force: true });
    const script = `
const out = (v) => console.log(${JSON.stringify(MARK)} + JSON.stringify(v));
try {
  const task = await taskSpace(${Number(space.id)});
  const tabs = await task.tabs();
  const tab = tabs.find((t) => t.active) || tabs[0];
  if (!tab) out({ error: "No tab is open in this Space." });
  else {
    const page = tab.label ? task.page(tab.label) : tab.page;
    await page.screenshot({ path: ${JSON.stringify(file)} });
    out({ url: tab.url, title: tab.title });
  }
} catch (e) { out({ error: String((e && e.message) || e) }); }`;
    const meta = await this.run<{ url?: string; title?: string }>(script, 20_000);
    const buf = fs.readFileSync(file);
    return { image: buf.toString('base64'), mime: 'image/png', ...pngSize(buf), ...(meta.url ? { url: meta.url } : {}), ...(meta.title ? { title: meta.title } : {}) };
  }
}
