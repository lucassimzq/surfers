/**
 * How each AI tool is checked and updated (updates.ts decides when). Only what Surfers can really install is offered:
 *   Claude Code   its release channel, or Homebrew's own version for a Homebrew install (cli-engine.ts)
 *   Grok Build    `grok update --check --json`, then `grok update`
 *   Gemini CLI, Antigravity CLI   only the copies Surfers installed; one you installed yourself is yours to update
 * Codex isn't here: its version is fixed in each Surfers release (CODEX_VERSION).
 */
import { compareVersions, type ClaudeCodeUpdateView } from '../shared/types.js';
import { changelogLine, type UpdateToolId } from '../shared/updates.js';
import { isLegacyGrokVersion } from './agents.js';
import { fakeTooOld } from './engine.js';
import { AGY_MANIFEST, type ProgramInstalls, runScript, scriptError, type ScriptRunner } from './program-install.js';
import { isWin } from './platform.js';
import type { ToolCheck, UpdateTool } from './updates.js';

const CLAUDE_CHANGELOG = 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
const GEMINI_LATEST = 'https://registry.npmjs.org/@google/gemini-cli/latest';

export interface UpdateToolDeps {
  fx: typeof fetch;
  installs: ProgramInstalls;
  find(name: 'grok' | 'gemini' | 'agy'): Promise<string | undefined>;
  claudeCheck(): Promise<ClaudeCodeUpdateView>;
  claudeUpdate(): Promise<{ version?: string; error?: string }>;
  verify(id: UpdateToolId): Promise<string | undefined>;
  /** A program changed on disk: forget where it was. */
  changed(id: UpdateToolId): void;
  run?: ScriptRunner;
}

const quote = (bin: string) => (isWin ? `& '${bin.replace(/'/g, "''")}'` : `'${bin.replace(/'/g, `'\\''`)}'`);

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
  const json = async (url: string) => {
    const r = await d.fx(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`Couldn’t check for a newer version (${r.status}).`);
    return (await r.json()) as { version?: string };
  };
  /** One of the app's own copies, updated by downloading it again (program-install.ts checks its checksum). */
  const own = (id: 'gemini' | 'antigravity', name: 'gemini' | 'agy', installed: () => string | undefined, latest: () => Promise<string | undefined>): UpdateTool => ({
    check: async () => {
      const current = installed();
      if (!current || (await d.find(name))) return undefined;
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
        return { current: v.current, latest: v.latest, available: v.available, canUpdate: v.canUpdate, error: v.error, replaces: v.install === 'homebrew' || undefined, notes: v.available ? said?.notes : undefined };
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
    gemini: own('gemini', 'gemini', () => d.installs.ownGeminiVersion(), async () => (await json(GEMINI_LATEST)).version),
    antigravity: own('antigravity', 'agy', () => d.installs.ownAgyVersion(), async () => {
      const arch = `${isWin ? 'windows' : 'darwin'}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
      return (await json(AGY_MANIFEST + arch + '.json')).version;
    }),
  };
}

/**
 * The fake engine's stand-ins, for the demo and browser tests. SURFERS_FAKE_UPDATES: "one" (Claude Code), "many" (and
 * Grok Build), "fail" (the first try fails), "homebrew" (waits for running turns), "needed" (Claude refuses to run until then). SURFERS_FAKE_UPDATE_MS sets how long each takes.
 */
export function fakeUpdateTools(kind: string): Partial<Record<UpdateToolId, UpdateTool>> {
  const ms = () => Number(process.env.SURFERS_FAKE_UPDATE_MS) || 2000;
  let fails = kind === 'fail' ? 1 : 0;
  const fake = (current: string, latest: string, notes: string): UpdateTool => ({
    check: async () => ({ current, latest, available: current !== latest, canUpdate: true, notes, replaces: kind === 'homebrew' || undefined }),
    update: async () => {
      await new Promise((r) => setTimeout(r, ms()));
      if (fails-- > 0) return { error: 'There’s no internet connection.' };
      fakeTooOld.agents.clear();
      return { version: (current = latest) };
    },
  });
  return { claude: fake('2.1.353', '2.1.354', 'Added Claude Opus 5.6, now the default Opus model on most plans.'), ...(kind === 'many' ? { grok: fake('2.0.13', '2.0.25', 'Bug fixes.') } : {}) };
}
