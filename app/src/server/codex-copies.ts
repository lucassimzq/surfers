/**
 * Which Codex the app runs. Each version sits in its own folder, so a turn finishes on the copy it started with while
 * new ones use another. A newer version takes over only after it passed codex-check.ts on this computer; the one before
 * it stays as a spare, and the app goes back to it when the new one stops working. A Codex you installed yourself is
 * only used when the app has none of its own, passes the same test first, and is never changed.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions } from '../shared/types.js';
import { clearTemp, renameOver } from './platform.js';

/**
 * The Codex release this Surfers was written against. New installs start with it, without a test, and it's what a
 * computer whose limits can't be confirmed (codex-check.ts) stays on.
 */
export const CODEX_VERSION = '0.170.0';

export interface CodexHooks {
  /** What is wrong with this Codex, if anything (codex-check.ts). */
  test(bin: string): Promise<string | undefined>;
  /** Whether it lists its models, with your real sign-in. */
  models(bin: string): Promise<boolean>;
  /** Turns running on Codex now: old copies aren't deleted meanwhile. */
  busy?(): boolean;
  /** The app went back to the spare by itself. */
  onBack?(from: string, to: string): void;
  /** This Surfers' version: a newer one gives versions that failed another chance, and tests the one in use again. */
  app?: string;
}

interface Saved {
  use?: string;
  spare?: string;
  /** The Surfers version each one passed the test with. */
  passed?: Record<string, string>;
  /** Not used again, and why. app: only as long as this Surfers runs; without it, until you say otherwise. */
  bad?: Record<string, { why: string; app?: string }>;
  /** Your own Codex: which file was tested, with which Surfers, and what was wrong. */
  yours?: { key: string; app: string; why?: string };
}

const STABLE = /^\d+\.\d+\.\d+$/;
/** How long after comparing the two copies it's worth doing again. */
const COMPARE_AGAIN = 10 * 60_000;

/** The codex program inside an unpacked npm package: package/vendor/<target>/bin/codex. */
export function findOwnBinary(root: string): string | undefined {
  const vendor = path.join(root, 'package', 'vendor');
  try {
    for (const t of fs.readdirSync(vendor)) {
      const p = path.join(vendor, t, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  return undefined;
}

/** On a Mac: made and signed by OpenAI, and not changed since. Elsewhere npm's checksum has to do. */
export function signedByOpenAI(bin: string): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  const who = '=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"';
  return new Promise((resolve) => execFile('/usr/bin/codesign', ['--verify', '--strict', '-R', who, bin], { timeout: 60_000 }, (e) => resolve(!e)));
}

export class CodexCopies {
  private saved: Saved;
  private comparing: Promise<boolean> | null = null;
  private comparedAt = 0;
  private vetting: Promise<void> | null = null;

  constructor(
    readonly root: string,
    private hooks: CodexHooks | undefined,
    /** Signed in to ChatGPT, as this copy sees it. */
    private signedIn: (bin: string) => Promise<boolean>,
  ) {
    let was: unknown;
    try {
      was = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // None yet.
    }
    this.saved = was && typeof was === 'object' ? (was as Saved) : {};
  }

  private get file() {
    return path.join(this.root, 'versions.json');
  }

  private get app() {
    return this.hooks?.app || 'dev';
  }

  private save(patch: Partial<Saved>) {
    this.saved = { ...this.saved, ...patch };
    fs.mkdirSync(this.root, { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.saved, null, 1));
    renameOver(this.file + '.tmp', this.file);
  }

  /** Why this version isn't used, if it isn't. */
  why(version: string): string | undefined {
    const b = this.saved.bad?.[version];
    return b && (!b.app || b.app === this.app) ? b.why : undefined;
  }

  bin(version: string): string | undefined {
    return findOwnBinary(path.join(this.root, version));
  }

  private usable(version: string | undefined): version is string {
    return !!version && !this.why(version) && !!this.bin(version);
  }

  /** Versions on this computer. A download lands under its version only once it may be used. */
  private onDisk(): string[] {
    try {
      return fs.readdirSync(this.root).filter((d) => STABLE.test(d)).sort((a, b) => compareVersions(b, a));
    } catch {
      return [];
    }
  }

  /** The app's own copy to run. */
  current(): string | undefined {
    return [this.saved.use, CODEX_VERSION, ...this.onDisk()].find((v) => this.usable(v));
  }

  /** The version to go back to. */
  spare(): string | undefined {
    const s = this.saved.spare;
    return this.usable(s) && s !== this.current() ? s : undefined;
  }

  /** The version to update to: the newest, or the one this Surfers was written against when that failed here. */
  next(latest: string | undefined): string | undefined {
    const now = this.current();
    return [latest, CODEX_VERSION].find((v): v is string => !!v && STABLE.test(v) && !this.why(v) && (!now || compareVersions(v, now) > 0));
  }

  /** Puts an unpacked download in its place. */
  keep(from: string, version: string) {
    const dest = path.join(this.root, version);
    fs.rmSync(dest, { recursive: true, force: true });
    renameOver(from, dest);
  }

  /** Tests an unpacked download. Nothing when chats may use it. Failing once can be a busy computer; twice is the version. */
  async test(version: string, dir: string): Promise<string | undefined> {
    const bin = findOwnBinary(dir)!;
    let why = await this.fails(bin);
    const now = this.current();
    if (!why && now && !(await this.signedIn(bin)) && (await this.signedIn(this.bin(now)!))) why = 'couldn’t see your ChatGPT sign-in';
    if (why) this.refuse(version, `${version} is out, but it didn’t pass Surfers’ safety check: it ${why}.`, true);
    else this.save({ passed: { ...this.saved.passed, [version]: this.app } });
    return why && this.why(version);
  }

  private async fails(bin: string): Promise<string | undefined> {
    if (!this.hooks || !(await this.hooks.test(bin))) return undefined;
    return this.hooks.test(bin);
  }

  private refuse(version: string, why: string, untilSurfers = false) {
    this.save({ bad: { ...this.saved.bad, [version]: { why, ...(untilSurfers ? { app: this.app } : {}) } } });
  }

  /** New turns use this version from now on; the one before it is the spare. */
  use(version: string) {
    const was = this.current();
    this.save({ use: version, spare: was && was !== version ? was : this.saved.spare });
    this.tidy();
  }

  /** Back to the spare. The version left behind isn't used again until a newer Surfers, or never when you chose to leave it. */
  back(why?: string): { from: string; to: string } | undefined {
    const from = this.current();
    const to = this.spare();
    if (!from || !to) return undefined;
    this.refuse(from, why ? `${from} ${why}, so Surfers went back.` : `You went back from ${from}.`, !!why);
    this.save({ use: to, spare: undefined });
    this.tidy();
    return { from, to };
  }

  /** You want to try a version again that was refused. It still has to pass. */
  forgive(version: string) {
    const { [version]: _, ...bad } = this.saved.bad || {};
    this.save({ bad });
  }

  /** Deletes the copies nothing runs any more, and downloads a closed app left halfway. */
  tidy() {
    try {
      for (const d of fs.readdirSync(this.root)) if (d.startsWith('.download-') && d !== `.download-${process.pid}`) clearTemp(path.join(this.root, d));
    } catch {
      // No folder yet.
    }
    if (this.hooks?.busy?.()) return;
    const keep = [this.current(), this.spare()];
    if (keep[0]) for (const d of this.onDisk()) if (!keep.includes(d)) clearTemp(path.join(this.root, d));
  }

  /**
   * The copy in use didn't start, list its models or find your sign-in. If the spare does, the version is to blame and
   * the app goes back to it (true); if the spare can't either, it's something else, like no internet.
   */
  async broke(bin: string, now = false): Promise<boolean> {
    if (this.comparing) return this.comparing;
    const version = this.current();
    const spare = this.spare();
    if (!this.hooks || !version) return false;
    // Another turn already went back while this one was failing.
    if (bin !== this.bin(version)) return bin.startsWith(this.root + path.sep) && !!this.why(path.relative(this.root, bin).split(path.sep)[0]);
    if (!spare) return false;
    if (!now && Date.now() - this.comparedAt < COMPARE_AGAIN) return false;
    // The look right after an update doesn't count: a version that breaks in its first minutes is left at once.
    if (!now) this.comparedAt = Date.now();
    this.comparing = this.compare(bin, this.bin(spare)!)
      .then((worse) => {
        if (!worse) return false;
        const b = this.back(worse);
        // Right after an update, the update itself says so.
        if (b && !now) this.hooks!.onBack?.(b.from, b.to);
        return !!b;
      })
      .finally(() => (this.comparing = null));
    return this.comparing;
  }

  private async compare(bin: string, spare: string): Promise<string | undefined> {
    const models = (b: string) => this.hooks!.models(b).catch(() => false);
    const [a, b] = await Promise.all([bin, spare].map(async (x) => ({ models: await models(x), signedIn: await this.signedIn(x) })));
    if (b.signedIn && !a.signedIn) return 'couldn’t see your ChatGPT sign-in';
    if (b.models && !a.models) return 'stopped working';
    return undefined;
  }

  /** After Surfers itself was updated: the version in use is tested again, since what chats ask of it may have changed. */
  async recheck(): Promise<void> {
    const v = this.current();
    this.tidy();
    if (!this.hooks || !v || v === CODEX_VERSION || !this.saved.passed?.[v] || this.saved.passed[v] === this.app) return;
    const why = await this.fails(this.bin(v)!);
    if (this.current() !== v) return;
    if (!why) return this.save({ passed: { ...this.saved.passed, [v]: this.app } });
    // Nothing to go back to: refused, so the next download is the version this Surfers was written against.
    const b = this.back(`didn’t pass this Surfers’ safety check: it ${why}`);
    if (b) this.hooks.onBack?.(b.from, b.to);
    else this.refuse(v, `${v} didn’t pass this Surfers’ safety check: it ${why}.`, true);
  }

  // ---------- one you installed yourself ----------

  private key(bin: string): string {
    try {
      const real = fs.realpathSync(bin);
      const s = fs.statSync(real);
      return `${real}:${s.mtimeMs}:${s.size}`;
    } catch {
      return bin;
    }
  }

  private known(bin: string) {
    const y = this.saved.yours;
    return y && y.key === this.key(bin) && y.app === this.app ? y : undefined;
  }

  /** Your own Codex may be used: it passed. */
  allows(bin: string): boolean {
    if (!this.hooks) return true;
    const y = this.known(bin);
    return !!y && !y.why;
  }

  /** Tests your own Codex, once per version of it. When it fails and you're signed in with it, `download` gets the app's own. */
  vet(bin: string, download: () => Promise<void>): Promise<void> {
    if (!this.hooks || this.known(bin)) return Promise.resolve();
    return (this.vetting ||= (async () => {
      const key = this.key(bin);
      const why = await this.fails(bin);
      this.save({ yours: { key, app: this.app, ...(why ? { why } : {}) } });
      if (!why) return;
      console.log(`[codex] not using ${bin}: it ${why}`);
      if (await this.signedIn(bin)) await download().catch((e) => console.log('[codex] couldn’t download the app’s own:', (e as Error).message));
    })().finally(() => (this.vetting = null)));
  }
}
