// `make check`: everything a change needs before it is pushed, side by side, with one summary at the end. Typecheck, the
// unit tests, the relay and the design scale always run; the browser tests only for the screens the change touches
// (app/test/e2e-run.mjs picks them, and skips the ones that passed already). The browser tests that measure time wait
// until the rest is done, so a busy Mac doesn't fail them. E2E=0 leaves the browser tests out.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-check-'));
const quiet = path.join(dir, 'rest-is-done');
const secs = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const kids = new Set();
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { for (const k of kids) k.kill(s); process.exit(130); });

/** Runs one check. Its output waits until it's done, so the checks don't write through each other. */
function run(name, command, { cwd = '.', always = false, lines = 60 } = {}) {
  const started = Date.now();
  return new Promise((done) => {
    const p = spawn(command, { cwd: path.join(ROOT, cwd), shell: true, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    kids.add(p);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.once('close', (code) => {
      kids.delete(p);
      console.log(`${code ? '✗' : '✓'} ${name.padEnd(14)} ${secs(Date.now() - started)}`);
      if (code || always) console.log(out.trimEnd().split('\n').slice(code && !always ? -lines : 0).map((l) => '    ' + l).join('\n'));
      done({ name, ok: !code, out });
    });
  });
}

const t0 = Date.now();
const rest = Promise.all([
  run('Typecheck', 'npm run --silent typecheck', { cwd: 'app' }),
  run('Unit tests', 'npm run --silent test', { cwd: 'app' }),
  run('Relay', 'npm run --silent typecheck && npm run --silent test', { cwd: 'relay' }),
  run('Design scale', 'node scripts/style-scale-check.mjs'),
]).finally(() => fs.writeFileSync(quiet, ''));

const browser = process.env.E2E === '0' ? [] : [run('Browser tests', `make --no-print-directory e2e ARGS='--alone-after=${quiet}'`, { always: true })];
const all = (await Promise.all([rest, ...browser])).flat();
const failed = all.filter((r) => !r.ok).map((r) => r.name.toLowerCase());
console.log(failed.length ? `\nFailed: ${failed.join(', ')}. ${secs(Date.now() - t0)} in all.` : `\nAll good. ${secs(Date.now() - t0)} in all.`);
// The iPhone app isn't tested here: its result belongs to a pushed commit.
const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const base = git('merge-base', 'HEAD', 'origin/main');
if (base && (git('diff', '--name-only', base, '--', 'ios') || git('ls-files', '--others', '--exclude-standard', '--', 'ios'))) console.log('You changed ios/: once it is pushed, run make ios-check. The pull request needs its pass to merge.');
process.exit(failed.length ? 1 : 0);
