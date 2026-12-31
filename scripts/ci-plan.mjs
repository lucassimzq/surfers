// What CI runs. The tests on Linux and Windows, the typecheck, the build and the relay always run. This decides the rest
// for a pull request from the files it changes, and "CI ok" asks it afterwards whether everything that had to run did.
// Main, and a run started by hand, always run everything. No packages: CI runs it bare.
//
//   node scripts/ci-plan.mjs plan   the "What changed" job: writes ios, shells, image, mac and mac_tests as its outputs
//   node scripts/ci-plan.mjs ok     "CI ok": NEEDS is GitHub's list of jobs with their results
//
// When in doubt it runs more: a file no rule here knows runs everything (KNOWN).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Test files with something only a Mac can check: the Keychain, a real Codex's sandbox, copy-on-write folders, Mac programs. */
export const MAC_TESTS = [
  'agent-processes', 'cli-engine', 'codex-check', 'codex-copies', 'daemon', 'data-move', 'dev-apart', 'folder-programs', 'ios-check', 'mac-privacy',
  'my-browser', 'no-real-apps', 'node-helper', 'notify', 'openai', 'platform', 'program-install', 'scratch', 'secrets', 'setup-clone', 'terminal-script',
];

const server = (names) => new RegExp(`^app/src/server/(${names.join('|')})\\.ts$`);

/** Files that need a Mac job: the code those tests are about, and the tests. */
const MAC = [
  server([
    'agent-processes', 'channel', 'claude-download', 'cli-engine', 'codex-[\\w-]+', 'daemon', 'data-lock', 'data-move', 'desktop', 'engine', 'folder-programs',
    'jsonrpc', 'keep-awake', 'kept-programs', 'long-commands', 'mac-[\\w-]+', 'notify', 'openai', 'outside', 'platform', 'program-install', 'safe-commands',
    'scratch', 'secrets', 'take-env', 'terminal-script', 'tools-server', 'turn-tools', 'worktree-setup',
  ]),
  /^app\/src\/cli\//,
  /^app\/src-tauri\//,
  /^app\/test\/(no-real-apps\.ts|fixtures\/)/,
  new RegExp(`^app/test/(${MAC_TESTS.join('|')})\\.test\\.ts$`),
  /^scripts\/(ios-(check|gate)\.mjs|app-quit\.sh|pull-latest\.sh)$/,
];
/** Any other server code counts too when a line that changed is about the Mac. */
const MAC_WORDS = /darwin|osascript|launchctl|keychain|codesign|\/usr\/s?bin\/|\bpmset\b/i;
const MAC_WORDS_IN = /^app\/src\/(server|node|shared)\//;

/** The Mac and Windows apps themselves: the shell, how they are packed, and Node inside them. */
const SHELLS = [/^app\/src-tauri\//, /^scripts\/(fetch-(node|whisper)\.sh|windows-smoke\.mjs|build-id\.mjs|set-version\.mjs)$/];
const IMAGE = [/^scripts\/(Dockerfile\.node|install-node\.sh)$/, /^app\/src\/(node|server|shared)\//];
// Listen.swift is one file in both apps (ios/project.yml).
const IOS = [/^ios\//, /^app\/src-tauri\/talk\/Listen\.swift$/];

/**
 * Everything the rules above were written for. A file outside it runs everything, and so do these on purpose: ci.yml and
 * this file, the packages (app/package.json and its lock file) and the test settings (app/vite.config.ts, app/test/setup.ts).
 */
const KNOWN = [
  /^app\/(src|src-tauri|scripts)\//, /^app\/test\/(?!setup\.ts$)/, /^app\/(README\.md|\.gitignore|tsconfig[\w.]*\.json)$/,
  /^(ios|relay|docs|design)\//, /^[\w-]+\.md$/, /^(LICENSE|NOTICE|Makefile|\.gitignore)$/,
  /^scripts\/(app-quit\.sh|build-id\.mjs|check\.mjs|ci-after\.mjs|ci-test-summary\.mjs|Dockerfile\.node|fetch-(node|whisper)\.sh|install-node\.sh|ios-check\.mjs|ios-gate\.mjs|pull-latest\.sh|release\.sh|set-version\.mjs|style-scale-check\.mjs|windows-node\.ps1|windows-smoke\.mjs)$/,
  /^\.github\/workflows\/(?!ci\.yml$)[\w-]+\.yml$/, /^\.github\/dependabot\.yml$/,
];

const any = (rules, file) => rules.some((r) => r.test(file));
const EVERYTHING = { shells: true, image: true, mac: 'full' };

/** The lines a change adds or takes out, by file, from `git diff -U0`. */
export function changedLines(diff) {
  const out = {};
  let file = '';
  let inHunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) (inHunk = false), (file = '');
    else if (!inHunk && /^(---|\+\+\+) [ab]\//.test(l)) file = l.slice(6).replace(/\t$/, '');
    else if (l.startsWith('@@')) inHunk = true;
    else if (inHunk && file && /^[+-]/.test(l)) (out[file] ??= []).push(l.slice(1));
  }
  return out;
}

/** A Makefile change only counts for the apps when it isn't just about browser tests, which most changes add one of. */
const aboutBrowserTests = (line) => !line.trim() || line.startsWith('#') || /-e2e\b/.test(line);

/** What a pull request that changes these files has to run, and why. lines: changedLines(). */
export function plan(files, lines = {}) {
  const why = [];
  const strange = files.filter((f) => !any(KNOWN, f));
  const ios = files.some((f) => any(IOS, f));
  if (!files.length) return { ...EVERYTHING, ios, why: ['No changed files found, so everything runs.'] };
  if (strange.length) return { ...EVERYTHING, ios, why: [`Everything runs, because of ${strange.slice(0, 5).join(', ')}${strange.length > 5 ? ` and ${strange.length - 5} more` : ''}.`] };
  const first = (name, test) => {
    const f = files.find(test);
    if (f) why.push(`${name}: ${f}`);
    return !!f;
  };
  const shells = first('Mac and Windows app builds', (f) => any(SHELLS, f) || (f === 'Makefile' && !(lines[f]?.length && lines[f].every(aboutBrowserTests))));
  const image = first('Sandbox image', (f) => any(IMAGE, f));
  const mac = first('Tests that need a Mac', (f) => any(MAC, f) || (MAC_WORDS_IN.test(f) && (lines[f] || []).some((l) => MAC_WORDS.test(l)))) ? 'some' : 'none';
  if (!why.length) why.push('Only the checks that always run.');
  return { ios, shells, image, mac, why };
}

/** Which jobs of ci.yml have to run, from the plan. Every job but "CI ok" is listed (ci-plan.test.ts checks that). */
export const JOBS = {
  changes: () => true,
  app: () => true,
  'app-build': () => true,
  'app-windows': () => true,
  relay: () => true,
  'app-mac': (p) => p.mac !== 'none',
  shell: (p) => p.shells === 'true',
  'shell-windows': (p) => p.shells === 'true',
  image: (p) => p.image === 'true',
};

/**
 * Whether CI passed: every job that had to run passed, and the others were skipped because the plan said so. A job skipped
 * for any other reason (a wrong `if`, a job before it that failed) is a fail. needs: GitHub's `toJSON(needs)`.
 */
export function verdict(needs, event) {
  const p = needs.changes?.outputs || {};
  const lines = [];
  let ok = true;
  const bad = (say) => ((ok = false), lines.push(say));
  if (!['true', 'false'].includes(p.ios) || !['true', 'false'].includes(p.shells) || !['true', 'false'].includes(p.image) || !['none', 'some', 'full'].includes(p.mac)) {
    bad('"What changed" gave no plan, so nothing says what had to run.');
  } else if (event !== 'pull_request' && (p.shells !== 'true' || p.image !== 'true' || p.mac !== 'full')) {
    bad('Only a pull request may leave jobs out, and this plan does.');
  }
  for (const name of new Set([...Object.keys(JOBS), ...Object.keys(needs)])) {
    const result = needs[name]?.result;
    if (!JOBS[name]) bad(`${name}: no rule in scripts/ci-plan.mjs says when it has to run`);
    else if (!result) bad(`${name}: "CI ok" doesn't wait for it`);
    else if (result === 'success') lines.push(`${name}: passed`);
    else if (result === 'skipped' && event === 'pull_request' && !JOBS[name](p)) lines.push(`${name}: not needed for this change`);
    else bad(`${name}: ${result === 'skipped' ? 'skipped, but it had to run' : result}`);
  }
  return { ok, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  const event = process.env.GITHUB_EVENT_NAME || '';
  const summary = (text) => process.env.GITHUB_STEP_SUMMARY && fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
  if (mode === 'plan') {
    let p = { ...EVERYTHING, ios: false, why: ['Everything runs: this is not a pull request.'] };
    if (event === 'pull_request') {
      // GitHub checks out the pull request merged into main, so the change is what the merge brings in. HEAD^2 fails (and
      // the job with it) when it's anything else.
      const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
      git('rev-parse', '--verify', 'HEAD^2');
      const files = git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD').split('\0').filter(Boolean);
      p = plan(files, changedLines(git('-c', 'core.quotePath=false', 'diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', 'HEAD^1', 'HEAD')));
    }
    const out = { ios: p.ios, shells: p.shells, image: p.image, mac: p.mac, mac_tests: p.mac === 'some' ? MAC_TESTS.map((t) => `test/${t}.test.ts`).join(' ') : '' };
    const text = Object.entries(out).map(([k, v]) => `${k}=${v}`).join('\n');
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text + '\n');
    console.log(`${text}\n\n${p.why.join('\n')}`);
    summary(p.why.map((w) => `- ${w}`).join('\n'));
  } else if (mode === 'ok') {
    const v = verdict(JSON.parse(process.env.NEEDS || '{}'), event);
    console.log(v.lines.join('\n'));
    if (!v.ok) console.log('::error::Not every check that had to run passed. The list is above.');
    process.exitCode = v.ok ? 0 : 1;
  } else {
    console.error('Usage: ci-plan.mjs plan|ok');
    process.exitCode = 2;
  }
}
