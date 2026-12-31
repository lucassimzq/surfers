// What CI runs for a pull request, and that "CI ok" can't pass with something left out (scripts/ci-plan.mjs, ci.yml).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedLines, JOBS, MAC_TESTS, plan, verdict } from '../../scripts/ci-plan.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const runs = (files: string[], lines: Record<string, string[]> = {}) => {
  const { ios, shells, image, mac } = plan(files, lines);
  return [ios && 'ios', shells && 'shells', image && 'image', mac !== 'none' && `mac ${mac}`].filter(Boolean).join(', ');
};
const ALL = 'shells, image, mac full';

describe('what a pull request runs', () => {
  it('nothing extra for the window, the relay, other tests and docs', () => {
    expect(runs(['app/src/ui/views.tsx', 'app/test/find.test.ts', 'app/test/find-e2e.mjs', 'relay/src/index.ts', 'docs/decisions.md', 'DESIGN.md'])).toBe('');
  });

  it('the app builds for the shell and its packing, and a Mac for its scripts', () => {
    expect(runs(['app/src-tauri/src/main.rs'])).toBe('shells, mac some');
    expect(runs(['scripts/windows-smoke.mjs'])).toBe('shells');
  });

  it('the sandbox image for what goes in it, the iPhone check for ios/', () => {
    expect(runs(['app/src/shared/format.ts'])).toBe('image');
    expect(runs(['scripts/Dockerfile.node'])).toBe('image');
    expect(runs(['ios/Sources/App.swift', 'DESIGN.md'])).toBe('ios');
  });

  it('a Mac for the Keychain, the privacy rules and a real Codex, and for any server line about the Mac', () => {
    for (const f of ['secrets', 'mac-privacy', 'safe-commands', 'codex-engine', 'codex-check', 'openai']) expect(runs([`app/src/server/${f}.ts`]), f).toBe('image, mac some');
    expect(runs(['app/src/server/main.ts'], { 'app/src/server/main.ts': ['  const a = 1;'] })).toBe('image');
    expect(runs(['app/src/server/main.ts'], { 'app/src/server/main.ts': ["  if (process.platform === 'darwin') return;"] })).toBe('image, mac some');
  });

  it('the app builds for the Makefile, unless only browser tests changed in it', () => {
    expect(runs(['Makefile'], { Makefile: ['.PHONY: find-e2e big-e2e', 'big-e2e: build ## Checks it', '\tcd app && node test/big-e2e.mjs', ''] })).toBe('');
    expect(runs(['Makefile'], { Makefile: ['big-e2e: build', '\t$(APP)/src-tauri/scripts/build.sh release'] })).toBe('shells');
    expect(runs(['Makefile'])).toBe('shells');
  });

  it('everything for the packages, the test settings, CI itself and any file nobody has thought of', () => {
    for (const f of ['app/package.json', 'app/package-lock.json', 'app/vite.config.ts', 'app/test/setup.ts', '.github/workflows/ci.yml', 'scripts/ci-plan.mjs', 'scripts/new.mjs', 'new/thing.ts']) expect(runs(['app/src/ui/views.tsx', f]), f).toBe(ALL);
    expect(runs(['ios/a.swift', 'app/package.json'])).toBe('ios, ' + ALL);
    expect(runs([])).toBe(ALL);
  });

  it('reads the changed lines of each file from git', () => {
    const diff = ['diff --git a/Makefile b/Makefile', 'index 1..2 100644', '--- a/Makefile', '+++ b/Makefile', '@@ -1,2 +1 @@', '-old', '--- a/looks/like a header', '+new', 'diff --git a/gone.ts b/gone.ts', 'deleted file mode 100644', '--- a/gone.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-darwin'].join('\n');
    expect(changedLines(diff)).toEqual({ Makefile: ['old', '-- a/looks/like a header', 'new'], 'gone.ts': ['darwin'] });
  });

  it('knows every file in the repo, but for the few that run everything on purpose', () => {
    const skip = /^(node_modules|dist|target|\..*)$/;
    const list = (d: string): string[] => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (skip.test(e.name) ? [] : e.isDirectory() ? list(d + e.name + '/') : [d + e.name]));
    const all = ['', 'app/', 'scripts/', '.github/', '.github/workflows/'].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).filter((e) => e.isFile() && !/^\.(git|DS_Store|installed|env.*|dev.*)$/.test(e.name)).map((e) => d + e.name));
    const files = [...new Set([...all, ...list('app/src/'), ...list('docs/')])];
    expect(files.filter((f) => plan([f]).mac === 'full').sort()).toEqual(['.gitattributes', '.github/workflows/ci.yml', 'app/package-lock.json', 'app/package.json', 'app/vite.config.ts', 'scripts/ci-plan.mjs']);
  });
});

describe('the tests that need a Mac', () => {
  const read = (t: string) => fs.readFileSync(path.join(__dirname, t), 'utf8');

  it('are all on the list: a test that runs on a Mac only would never run on a pull request otherwise', () => {
    const macOnly = /(skipIf\(process\.platform !== 'darwin'\)|runIf\(process\.platform === 'darwin'\)|process\.platform === 'darwin' \? (describe|it)\b|existsSync\('\/bin\/zsh'\))/;
    const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.ts') && f !== 'ci-plan.test.ts');
    expect(files.filter((f) => macOnly.test(read(f))).map((f) => f.replace('.test.ts', '')).filter((f) => !MAC_TESTS.includes(f))).toEqual([]);
    expect(MAC_TESTS.filter((t: string) => !files.includes(t + '.test.ts'))).toEqual([]);
  });

  it('run when anything the safety code is built from changes', () => {
    // Reached only through the app's stored state and the words of an error, which decide nothing about what an agent may do.
    const beside = ['attachments', 'store', 'state-compact', 'memory-log', 'looks-secret', 'sign-in-errors', 'token-use'];
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/^(?:import|export)(?! type)[^;]*?from '(\.\/[^']+)'/gm)) walk(path.join(path.dirname(f), m[1].replace(/\.js$/, '.ts')));
    };
    for (const f of ['codex-check', 'codex-copies', 'codex-engine', 'secrets', 'mac-privacy', 'safe-commands', 'outside']) walk(path.join(ROOT, 'app/src/server', f + '.ts'));
    const names = [...seen].map((f) => path.basename(f, '.ts')).filter((n) => !beside.includes(n));
    expect(names.length).toBeGreaterThan(8);
    expect(names.filter((n) => plan([`app/src/server/${n}.ts`]).mac === 'none')).toEqual([]);
  });
});

describe('CI ok', () => {
  const none = { ios: 'false', shells: 'false', image: 'false', mac: 'none' };
  const every = { ios: 'false', shells: 'true', image: 'true', mac: 'full' };
  const needs = (outputs: Record<string, string>, over: Record<string, string> = {}) =>
    Object.fromEntries(Object.keys(JOBS).map((j) => [j, { result: over[j] ?? ((JOBS as any)[j](outputs) ? 'success' : 'skipped'), outputs: j === 'changes' ? outputs : {} }]));

  it('passes when what had to run passed and the rest was left out by the plan', () => {
    expect(verdict(needs(none), 'pull_request').ok).toBe(true);
    expect(verdict(needs(every), 'pull_request').ok).toBe(true);
    expect(verdict(needs(every), 'push').ok).toBe(true);
  });

  it('fails when a job was skipped that had to run, whichever it is', () => {
    for (const j of Object.keys(JOBS)) {
      expect(verdict(needs(every, { [j]: 'skipped' }), 'pull_request').ok, j).toBe(false);
      expect(verdict(needs(every, { [j]: 'skipped' }), 'push').ok, j).toBe(false);
    }
    for (const j of ['app', 'app-windows', 'relay', 'app-build', 'changes']) expect(verdict(needs(none, { [j]: 'skipped' }), 'pull_request').ok, j).toBe(false);
  });

  // GitHub has more words for a job that didn't run than anyone remembers to list ("abandoned": it never got a machine).
  it('fails on any result but a pass, words it has never seen too, even for a job that wasn’t needed', () => {
    for (const r of ['failure', 'cancelled', 'abandoned', 'timed_out', '']) {
      expect(verdict(needs(every, { app: r }), 'push').ok, r).toBe(false);
      expect(verdict(needs(none, { shell: r }), 'pull_request').ok, r).toBe(false);
    }
  });

  it('fails without a plan, with a plan that leaves something out on main, and with a job it has no rule for', () => {
    expect(verdict(needs({}), 'pull_request').ok).toBe(false);
    expect(verdict(needs({ ...every, mac: '' }), 'pull_request').ok).toBe(false);
    expect(verdict({}, 'pull_request').ok).toBe(false);
    expect(verdict(needs(none), 'push').ok).toBe(false);
    expect(verdict(needs({ ...every, mac: 'some' }), 'push').ok).toBe(false);
    expect(verdict({ ...needs(every), extra: { result: 'success', outputs: {} } }, 'push').ok).toBe(false);
    const { relay: _, ...less } = needs(every);
    expect(verdict(less, 'push').ok).toBe(false);
  });

  it('waits for every job in ci.yml, and each runs when its rule says so', () => {
    const jobs = [...ci.slice(ci.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):\n((?:(?! {2}[\w-]+:\n).*\n?)*)/gm)].map((m) => ({ id: m[1], text: m[2] }));
    const ok = jobs.find((j) => j.id === 'ok')!;
    const names = jobs.map((j) => j.id).filter((j) => j !== 'ok');
    expect(names.sort()).toEqual(Object.keys(JOBS).sort());
    expect(/needs: \[(.*)\]/.exec(ok.text)![1].split(', ').sort()).toEqual(names);
    expect(ok.text).toContain('if: always()');
    expect(ok.text).toContain('node scripts/ci-plan.mjs ok');
    const when = Object.fromEntries(jobs.filter((j) => j.id !== 'ok').map((j) => [j.id, /^ {4}if: (.*)$/m.exec(j.text)?.[1] ?? '']));
    const on = (x: string) => `needs.changes.outputs.${x}`;
    expect(when).toEqual({ changes: '', app: '', 'app-build': '', 'app-windows': '', relay: '', 'app-mac': `${on('mac')} != 'none'`, shell: `${on('shells')} == 'true'`, 'shell-windows': `${on('shells')} == 'true'`, image: `${on('image')} == 'true'` });
    expect(ci).not.toContain('continue-on-error');
  });

  it('gets every part of the split tests', () => {
    for (const n of [2, 3]) {
      const parts = Array.from({ length: n }, (_, i) => i + 1).join(', ');
      expect(ci).toMatch(new RegExp(`part: \\[${parts}\\]`));
      expect(ci).toContain(`--shard="$PART/${n}"`);
    }
    expect([...ci.matchAll(/part: \[/g)]).toHaveLength(2);
  });
});
