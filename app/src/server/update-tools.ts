/**
 * How each AI tool is checked and updated (updates.ts decides when). Only what Surfers can really install is offered:
 *   Claude Code   its release channel, or Homebrew's own version for a Homebrew install (cli-engine.ts)
 *   Grok Build    `grok update --check --json`, then `grok update`
 *   Gemini CLI, Antigravity CLI   the copies Surfers installed; one you installed yourself shows its version and how to update it
 *   Codex         the app's own copy: downloaded beside the one in use and tested before chats use it (codex-copies.ts)
 */
import { compareVersions, type ClaudeCodeUpdateView } from '../shared/types.js';
import { changelogLine, type UpdateToolId } from '../shared/updates.js';
import { isLegacyGrokVersion } from './agents.js';
import { fakeTooOld } from './engine.js';
import { AGY_MANIFEST, type ProgramInstalls, runScript, scriptError, type ScriptRunner } from './program-install.js';
import { FRESH } from './cli-engine.js';
import { isWin, realPath } from './platform.js';
import type { ToolCheck, UpdateTool } from './updates.js';

const CLAUDE_CHANGELOG = 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
const GEMINI_LATEST = 'https://registry.npmjs.org/@google/gemini-cli/latest';
const CODEX_LATEST = 'https://registry.npmjs.org/@openai/codex/latest';

export interface UpdateToolDeps {
  fx: typeof fetch;
  installs: ProgramInstalls;
  find(name: 'grok' | 'gemini' | 'agy'): Promise<string | undefined>;
  claudeCheck(): Promise<ClaudeCodeUpdateView>;
  codex: {
    /** The Codex Surfers runs: its own copy's version and the one it can go back to, or the file of one you installed. */
    inUse(): { version?: string; bin?: string; spare?: string } | undefined;
    /** The version to update to, or why a newer one isn't used. */
    next(latest: string | undefined): { version?: string; held?: string };
    /** Tests the version in use again after Surfers itself changed. */
    recheck(): Promise<void>;
    update(version: string, testing: () => void): Promise<{ version?: string; kept?: string }>;
    back(): { from: string; to: string } | undefined;
    forgive(version: string): void;
  };
  claudeUpdate(): Promise<{ version?: string; error?: string }>;
  verify(id: UpdateToolId): Promise<string | undefined>;
  /** A program changed on disk: forget where it was. */
  changed(id: UpdateToolId): void;
  run?: ScriptRunner;
}

const quote = (bin: string) => (isWin ? `& '${bin.replace(/'/g, "''")}'` : `'${bin.replace(/'/g, `'\\''`)}'`);

/** How to update a copy you installed yourself, told by where it really is. */
export function updateCommand(real: string, npm?: string, brew?: string): string | undefined {
  if (brew && /\/(Cellar|Caskroom)\//.test(real)) return `brew upgrade ${brew}`;
  if (npm && /[\\/]node_modules[\\/]/.test(real)) return `npm install -g ${npm}@latest`;
  return undefined;
}

/** The JSON object in what `grok update --check --json` prints, which can follow other lines. */
export function grokCheck(out: string): ToolCheck {
  const raw = out.split('\n').reverse().find((l) => l.trim().startsWith('{'));
  try {
    const j = JSON.parse(raw || '') as { installedVersion?: string; currentVersion?: string; latestVersion?: string };
    const current = j.installedVersion || j.currentVersion;
    if (!current || !j.latestVersion) throw new Error();
    return { current, latest: j.latestVersion, available: compareVersions(j.latestVersion, current) > 0, canUpdate: true };
  } catch {
    return { available: false, canUpdate: false, error: 'Grok Build couldn’t check for a newer version.' };
  }
}

export function updateTools(d: UpdateToolDeps): Partial<Record<UpdateToolId, UpdateTool>> {
  const run = d.run || runScript;
  /** Claude Code's line, kept per pair of versions: the changelog is long and rarely changes. */
  let said: { key: string; notes?: string } | undefined;
  let codexTo: string | undefined;
  const json = async (url: string) => {
    const r = await d.fx(url, { headers: FRESH, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`Couldn’t check for a newer version (${r.status}).`);
    return (await r.json()) as { version?: string };
  };
  /** A copy you installed yourself: its version, the newest one, and how to get it. Surfers leaves it alone. */
  const yours = async (bin: string, latest: () => Promise<string | undefined>, npm?: string, brew?: string): Promise<ToolCheck> => {
    const current = (await run(`${quote(bin)} --version`, 15_000)).out.match(/\d+(?:\.\d+)+/)?.[0];
    let real = bin;
    try {
      real = realPath(bin);
    } catch {
      // keep the path as found
    }
    const base = { current, available: false, canUpdate: false, how: 'self' as const, command: updateCommand(real, npm, brew) || (/\bagy(\.exe)?$/.test(bin) ? 'agy update' : undefined) };
    try {
      const v = await latest();
      return { ...base, latest: v, available: !!v && !!current && compareVersions(v, current) > 0 };
    } catch (e) {
      return { ...base, error: (e as Error).message };
    }
  };
  /** One of the app's own copies, updated by downloading it again (program-install.ts checks its checksum). */
  const own = (id: 'gemini' | 'antigravity', name: 'gemini' | 'agy', installed: () => string | undefined, latest: () => Promise<string | undefined>, npm?: string, brew?: string): UpdateTool => ({
    check: async () => {
      // Yours comes first when crew run it too (agents.ts), so it's the one to show.
      const mine = await d.find(name);
      if (mine) return yours(mine, latest, npm, brew);
      const current = installed();
      if (!current) return undefined;
      const v = await latest();
      return { current, latest: v, available: !!v && compareVersions(v, current) > 0, canUpdate: true, replaces: true };
    },
    update: async () => {
      await d.installs.install(id, { upgrade: true });
      const s = d.installs.state(id);
      d.changed(id);
      return s?.state === 'failed' ? { error: s.error } : { version: installed() };
    },
    verify: () => d.verify(id),
  });
  return {
    codex: {
      check: async () => {
        await d.codex.recheck();
        const c = d.codex.inUse();
        if (!c) return undefined;
        const latest = async () => (await json(CODEX_LATEST)).version;
        if (!c.version) return c.bin ? yours(c.bin, latest, '@openai/codex', 'codex') : undefined;
        const base = { current: c.version, available: false, canUpdate: true, back: c.spare };
        try {
          const v = await latest();
          const n = d.codex.next(v);
          codexTo = n.version;
          return n.version ? { ...base, latest: n.version, available: true } : { ...base, latest: c.version, newest: v && compareVersions(v, c.version) > 0 ? v : undefined, held: n.held };
        } catch (e) {
          return { ...base, error: (e as Error).message };
        }
      },
      update: async (testing) => {
        if (!codexTo) return { error: 'There’s no newer Codex to update to.' };
        const r = await d.codex.update(codexTo, testing);
        d.changed('codex');
        return r;
      },
      back: () => d.codex.back(),
      forgive: (v) => d.codex.forgive(v),
    },
    claude: {
      check: async () => {
        const v = await d.claudeCheck();
        if (!v.current && !v.latest) return undefined;
        if (v.available && v.current && v.latest) {
          const key = v.current + ' ' + v.latest;
          if (said?.key !== key) {
            const md = await d.fx(CLAUDE_CHANGELOG, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.text() : ''), () => '');
            // Homebrew can be behind the changelog: only what is in the version you'd get.
            if (md) said = { key, notes: changelogLine(md, (x) => compareVersions(x, v.current!) > 0 && compareVersions(x, v.latest!) <= 0) };
          }
        }
        return { current: v.current, latest: v.latest, available: v.available, canUpdate: v.canUpdate, error: v.error, replaces: v.install === 'homebrew' || undefined, newest: v.newest, how: v.install === 'homebrew' ? 'homebrew' : v.channel === 'stable' ? 'stable' : undefined, notes: v.available ? said?.notes : undefined };
      },
      update: d.claudeUpdate,
      verify: () => d.verify('claude'),
    },
    grok: {
      check: async () => {
        const bin = await d.find('grok');
        if (!bin) return undefined;
        const r = await run(`${quote(bin)} update --check --json`, 30_000);
        const v = grokCheck(r.out);
        // The old 1.x line has its own Upgrade to Unified in Settings, AI.
        return isLegacyGrokVersion(v.current) ? undefined : v;
      },
      update: async () => {
        const bin = await d.find('grok');
        if (!bin) return { error: 'Grok Build isn’t installed.' };
        const r = await run(`${quote(bin)} update`, 10 * 60_000);
        d.changed('grok');
        if (r.code !== 0) return { error: scriptError(r.out, r.code, 'x.ai') };
        const after = grokCheck((await run(`${quote((await d.find('grok')) || bin)} update --check --json`, 30_000)).out);
        if (after.available) return { error: `Still on ${after.current}. Try again later.` };
        return { version: after.current };
      },
      verify: () => d.verify('grok'),
    },
    gemini: own('gemini', 'gemini', () => d.installs.ownGeminiVersion(), async () => (await json(GEMINI_LATEST)).version, '@google/gemini-cli', 'gemini-cli'),
    antigravity: own('antigravity', 'agy', () => d.installs.ownAgyVersion(), async () => {
      const arch = `${isWin ? 'windows' : 'darwin'}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
      return (await json(AGY_MANIFEST + arch + '.json')).version;
    }),
  };
}

/**
 * The fake engine's stand-ins, for the demo and browser tests. SURFERS_FAKE_UPDATES: "one" (Claude Code), "many" (and
 * Grok Build), "codex" (its newer version passes the test), "codex-held" (it doesn't), "later" (nothing new until the second check), "offline" (checks fail), "fail" (the first try fails), "homebrew" (waits for running turns), "needed" (Claude refuses to run until then). SURFERS_FAKE_UPDATE_MS sets how long each takes.
 */
export function fakeUpdateTools(kind: string): Partial<Record<UpdateToolId, UpdateTool>> {
  const ms = () => Number(process.env.SURFERS_FAKE_UPDATE_MS) || 2000;
  let fails = kind === 'fail' ? 1 : 0;
  const slow = kind === 'later' || kind === 'offline';
  let asked = 0;
  const fake = (current: string, latest: string, notes: string): UpdateTool => ({
    check: async () => {
      // As long as a real one, so "Checking…" is there to see.
      if (slow) await new Promise((r) => setTimeout(r, 300));
      if (kind === 'offline') throw new Error('Couldn’t reach its maker. Check your internet connection.');
      const v = kind === 'later' && asked++ === 0 ? current : latest;
      return { current, latest: v, available: current !== v, canUpdate: true, notes, replaces: kind === 'homebrew' || undefined };
    },
    update: async () => {
      await new Promise((r) => setTimeout(r, ms()));
      if (fails-- > 0) return { error: 'There’s no internet connection.' };
      fakeTooOld.agents.clear();
      return { version: (current = latest) };
    },
  });
  if (kind.startsWith('codex')) return { codex: fakeCodex(kind === 'codex-held', ms) };
  return { claude: fake('2.1.353', '2.1.354', 'Added Claude Opus 5.6, now the default Opus model on most plans.'), ...(kind === 'many' ? { grok: fake('2.0.13', '2.0.25', 'Bug fixes.') } : {}) };
}

/** Codex on the fake engine: tests its newer version, and can go back to the one before. */
function fakeCodex(fails: boolean, ms: () => number): UpdateTool {
  const old = '0.170.0';
  const out = '0.180.0';
  let current = old;
  let held: string | undefined;
  return {
    check: async () => ({ current, latest: held ? current : out, newest: held ? out : undefined, held, available: !held && current !== out, canUpdate: true, back: current === old ? undefined : old }),
    update: async (testing) => {
      await new Promise((r) => setTimeout(r, ms()));
      testing();
      await new Promise((r) => setTimeout(r, ms()));
      if (fails) return { version: current, kept: (held = `${out} is out, but it didn’t pass Surfers’ safety check: it could write outside a task’s folders.`) };
      return { version: (current = out) };
    },
    back: () => {
      if (current === old) return undefined;
      held = `You went back from ${current}.`;
      current = old;
      return { from: out, to: old };
    },
    forgive: () => (held = undefined),
  };
}
