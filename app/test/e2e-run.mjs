// Runs the browser tests a change needs, side by side, and says in a few lines what broke. `make e2e` calls it.
//
//   node test/e2e-run.mjs                 the tests for the screens changed since main (e2e-list.mjs picks them)
//   node test/e2e-run.mjs pins spaces     these ones
//   node test/e2e-run.mjs --all           every one (the nightly run)
//   node test/e2e-run.mjs --list          only say which it would run, and why
//   … --build                             build the app first, unless there is nothing to run (`make e2e` does)
//
// A test that fails gets one more try, on its own. Fails again: if it's in known-bad.mjs it is reported as known. If not,
// the same test runs once on untouched main (built once, in the temp folder), so the answer is either "your change broke
// it" or "it fails on main too, put it in known-bad.mjs", and nobody has to find that out by hand.
// A test that passed isn't run again until something it covers changes (--fresh runs it anyway).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E, SHARED, changedClasses, changedLines, pickTests } from './e2e-list.mjs';
import { KNOWN_BAD, knownBad, today } from './known-bad.mjs';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes('--' + n);
const opt = (n, d) => args.find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? d;
const wanted = args.filter((a) => !a.startsWith('--')).map((a) => a.replace(/-e2e(\.mjs)?$/, ''));
const NIGHTLY = flag('all');
const JOBS = Number(opt('jobs', Math.max(2, Math.min(5, Math.floor(os.cpus().length / 2)))));
const LIMIT_MS = Number(opt('limit', 6)) * 60_000;
const OUT = path.join(os.tmpdir(), 'surfers-e2e');
const SEEN = path.join(APP, 'node_modules/.cache/surfers-e2e.json');
fs.mkdirSync(OUT, { recursive: true });

const git = (...a) => { try { return execFileSync('git', a, { cwd: APP, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const secs = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const read = (f) => { try { return fs.readFileSync(path.join(APP, f.startsWith('test/') ? f : 'src/' + f), 'utf8'); } catch { return ''; } };

// ---------- what changed ----------
const base = (git('merge-base', 'HEAD', 'origin/main') || git('merge-base', 'HEAD', 'main')).trim();
const changed = base
  ? [...new Set([...git('diff', '--name-only', '--relative', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')])]
      .filter((f) => /^(src|test)\//.test(f)).map((f) => f.replace(/^src\//, ''))
  : [];
const hashes = Object.fromEntries(changed.map((f) => [f, createHash('sha1').update(read(f)).digest('hex').slice(0, 12)]));
const uiFiles = fs.readdirSync(path.join(APP, 'src/ui')).filter((f) => /\.tsx?$/.test(f)).map((f) => 'ui/' + f);
const classesOf = new Map(changed.filter((f) => SHARED.includes(f)).map((f) => [f, changedClasses(f, read(f), changedLines(git('diff', '-U0', '--relative', base, '--', 'src/' + f)))]));
const pick = (files) => pickTests({ files, classes: files.flatMap((f) => classesOf.get(f) ?? []), read, uiFiles });

// ---------- what passed before, on this same main ----------
let seen = { base, passed: {}, ms: {} };
try { const s = JSON.parse(fs.readFileSync(SEEN, 'utf8')); seen = { base, passed: s.base === base ? s.passed : {}, ms: s.ms ?? {} }; } catch { /* first run */ }
const save = () => { fs.mkdirSync(path.dirname(SEEN), { recursive: true }); fs.writeFileSync(SEEN, JSON.stringify(seen)); };
const picks = new Map();
/** Passed already, and nothing it would be picked for has changed since. */
const stillGood = (name) => {
  const was = seen.passed[name];
  if (!was || flag('fresh')) return false;
  const since = [...new Set([...changed, ...Object.keys(was)])].filter((f) => was[f] !== hashes[f]).sort();
  const key = since.join('\n');
  if (!picks.has(key)) picks.set(key, pick(since));
  return !picks.get(key).has(name);
};

let why = new Map();
if (wanted.length) {
  const odd = wanted.filter((n) => !E2E[n]);
  if (odd.length) { console.error(`No such browser test: ${odd.join(', ')}. There are: ${Object.keys(E2E).join(', ')}`); process.exit(2); }
  why = new Map(wanted.map((n) => [n, 'asked for']));
} else if (NIGHTLY) why = new Map(Object.keys(E2E).filter((n) => !E2E[n].byName).map((n) => [n, 'every test']));
else why = pick(changed);

const total = Object.values(E2E).filter((t) => !t.byName).length;
const done = wanted.length || NIGHTLY ? [] : [...why.keys()].filter(stillGood);
const NEEDS = {
  relay: { have: () => fs.existsSync(path.join(APP, '../relay/node_modules/.bin/wrangler')), say: 'the relay packages (make relay-check)' },
  chrome: { have: () => ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].some((p) => fs.existsSync(p)), say: 'Google Chrome' },
  sandbox: { have: () => { try { return !!execFileSync('docker', ['images', '-q', 'surfers-sandbox-chromium'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return false; } }, say: 'Docker with a sandbox image' },
};
const missing = (n) => { const need = NEEDS[E2E[n].needs]; return need && !need.have() ? `needs ${need.say}` : ''; };
const lacks = new Map([...why.keys()].map((n) => [n, missing(n)]).filter(([, m]) => m));
const run = [...why.keys()].filter((n) => !done.includes(n) && !lacks.has(n));

if (!why.size) { console.log('Browser tests: none needed, no screen changed.'); process.exit(0); }
console.log(`Browser tests: ${wanted.length ? run.length : `${run.length} of ${total}${NIGHTLY ? '' : ' for the screens you changed'}`}${done.length ? ` (${done.length} more passed already and nothing they cover changed since)` : ''}`);
if (flag('list')) { for (const n of run) console.log(`  ${n.padEnd(22)} ${why.get(n)}`); for (const n of done) console.log(`  ${n.padEnd(22)} passed already`); process.exit(0); }
for (const [n, m] of lacks) console.log(`  - ${n} skipped: ${m}`);
if (!run.length) process.exit(0);
if (flag('build')) {
  const b = spawnSync('sh', ['-c', 'npm run build && node ../scripts/build-id.mjs dist --dev-tools'], { cwd: APP, encoding: 'utf8' });
  if (b.status) { console.log(`The app doesn't build:\n${(b.stdout + b.stderr).trim().split('\n').slice(-20).join('\n')}`); process.exit(1); }
}

// ---------- running one ----------
// The app passes its own settings on to the shells it starts; with those a test server quits at once or acts differently.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SURFERS_|AO_|CLAUDE|GIT_(AUTHOR|COMMITTER)_|MAKE|MFLAGS)/.test(k)));
const live = new Set();
const killAll = () => { for (const p of live) try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } };
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { killAll(); process.exit(130); });
process.on('exit', killAll);

const free = (port) => new Promise((ok) => { const s = net.createServer(); s.once('error', () => ok(false)); s.listen(port, '127.0.0.1', () => s.close(() => ok(true))); });
const given = new Set();
/** Ten ports in a row nobody uses (testPort hands them out), and the one 300 above, where review-e2e runs a second server. */
async function freePort() {
  for (;;) {
    const p = 20_000 + Math.floor(Math.random() * 1900) * 10;
    const all = [...Array.from({ length: 10 }, (_, i) => p + i), p + 300];
    if (all.some((x) => given.has(x)) || (await Promise.all(all.map(free))).includes(false)) continue;
    for (const x of all) given.add(x);
    return p;
  }
}

async function once(name, app = APP, tag = '') {
  const log = path.join(OUT, `${name}${tag}.log`);
  const out = fs.openSync(log, 'w');
  const started = Date.now();
  const p = spawn('node', [`test/${name}-e2e.mjs`], { cwd: app, detached: true, stdio: ['ignore', out, out], env: { ...cleanEnv, SURFERS_E2E_PORT: String(await freePort()) } });
  live.add(p);
  let late = false;
  const timer = setTimeout(() => { late = true; try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } }, LIMIT_MS);
  const code = await new Promise((r) => { p.once('exit', (c) => r(c ?? 1)); p.once('error', () => r(1)); });
  clearTimeout(timer);
  try { process.kill(-p.pid, 'SIGKILL'); } catch { /* nothing left behind */ }
  live.delete(p);
  if (late) fs.writeSync(out, `\nStopped after ${secs(LIMIT_MS)}.\n`);
  fs.closeSync(out);
  return { ok: code === 0 && !late, ms: Date.now() - started, log };
}
/** What went wrong, from a test's output: its error and the line of the test it came from, or else the last lines. */
function gist(log) {
  const all = fs.readFileSync(log, 'utf8').trim().split('\n');
  const at = all.findIndex((l) => /^(\w*Error\b|\w+\.\w+: )/.test(l));
  const from = at < 0 ? all.slice(-8) : [...all.slice(at, at + 12).filter((l) => l.trim() && !/^\s+at |^\s*(generatedMessage|code|operator|diff):/.test(l)).slice(0, 6), all.slice(at).find((l) => /^\s+at .*-e2e\.mjs:/.test(l)) ?? ''];
  return from.filter(Boolean).map((l) => '      ' + l.slice(0, 240)).join('\n');
}

/** Untouched main, built once per commit in the temp folder. Null when there is nothing to compare with. */
let mainApp;
function onMain() {
  mainApp ??= (async () => {
    if (!base || (!changed.length && git('rev-parse', 'HEAD').trim() === base)) return null;
    const dir = path.join(OUT, 'main-' + base.slice(0, 10));
    const app = path.join(dir, 'app');
    if (fs.existsSync(path.join(dir, 'ready'))) return app;
    console.log('  Building untouched main once, to see which failures are yours…');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const top = git('rev-parse', '--show-toplevel').trim();
      execFileSync('sh', ['-c', 'git archive "$1" | tar -x -C "$2"', 'sh', base, dir], { cwd: top });
      for (const d of ['app', 'relay']) if (fs.existsSync(path.join(top, d, 'node_modules')) && !fs.existsSync(path.join(dir, d, 'node_modules'))) fs.symlinkSync(path.join(top, d, 'node_modules'), path.join(dir, d, 'node_modules'));
      await new Promise((ok, no) => spawn('npm', ['run', 'build'], { cwd: app, stdio: 'ignore', env: cleanEnv }).once('exit', (c) => (c ? no(new Error('build failed')) : ok())).once('error', no));
      fs.writeFileSync(path.join(dir, 'ready'), '');
      return app;
    } catch (e) { console.log(`  Couldn't build main (${e.message}), so failures aren't compared.`); return null; }
  })();
  return mainApp;
}

// ---------- the run ----------
const results = {};
const say = (mark, name, text) => console.log(`  ${mark} ${name.padEnd(22)} ${text}`);
async function first(name) {
  const r = await once(name);
  seen.ms[name] = r.ms;
  const known = knownBad('browser', name);
  if (r.ok) { results[name] = 'passed'; seen.passed[name] = hashes; say('✓', name, secs(r.ms)); }
  else if (known?.kind === 'broken') { results[name] = 'known'; say('~', name, `known broken: ${known.why}`); return true; }
  else say('…', name, `failed after ${secs(r.ms)}, one more try at the end`);
  return r.ok;
}
const t0 = Date.now();
const slowFirst = (a, b) => (seen.ms[b] ?? 30_000) - (seen.ms[a] ?? 30_000);
const again = [];
const queue = run.filter((n) => !E2E[n].alone).sort(slowFirst);
await Promise.all(Array.from({ length: JOBS }, async () => { for (let n; (n = queue.shift()); ) if (!(await first(n))) again.push(n); }));
const waitFor = opt('alone-after'); // `make check`: the timing tests start once the unit tests are out of the way
if (waitFor) while (!fs.existsSync(waitFor)) await new Promise((r) => setTimeout(r, 250));
for (const n of run.filter((x) => E2E[x].alone)) if (!(await first(n))) again.push(n);

const lines = [];
for (const name of again) {
  const known = knownBad('browser', name);
  const r = await once(name, APP, '-again');
  if (r.ok) { results[name] = 'flaky'; seen.passed[name] = hashes; say('✓', name, `passed on the second try (${secs(r.ms)})`); continue; }
  delete seen.passed[name];
  if (known) { results[name] = 'known'; say('~', name, `known ${known.kind}: ${known.why}`); continue; }
  const app = await onMain();
  const theirs = app && fs.existsSync(path.join(app, `test/${name}-e2e.mjs`)) ? await once(name, app, '-main') : null;
  results[name] = theirs && !theirs.ok ? 'main' : 'broke';
  say('✗', name, theirs ? (theirs.ok ? 'fails, and passes on main' : 'fails on main too') : 'fails');
  lines.push(results[name] === 'main'
    ? `\n${name} fails on untouched main too, so your change didn't break it. Add it to app/test/known-bad.mjs and move on.\n${gist(theirs.log)}`
    : `\n${name} ${theirs ? 'passes on main and fails with your change' : 'fails'}. Full log: ${r.log}\n${gist(r.log)}`);
}
save();

// ---------- the summary ----------
const by = (k) => Object.keys(results).filter((n) => results[n] === k);
console.log(lines.join('\n'));
const parts = [`${by('passed').length + by('flaky').length} passed`];
if (by('flaky').length) parts.push(`${by('flaky').length} of them on the second try (${by('flaky').join(', ')})`);
if (by('known').length) parts.push(`${plural(by('known').length, 'known bad test')} failed as expected (${by('known').join(', ')})`);
if (by('main').length) parts.push(`${by('main').length} also fail${by('main').length === 1 ? 's' : ''} on main (${by('main').join(', ')})`);
if (by('broke').length) parts.push(`${by('broke').length} FAILED (${by('broke').join(', ')})`);
console.log(`Browser tests: ${parts.join(', ')}. ${secs(Date.now() - t0)}.`);
const healed = KNOWN_BAD.filter((k) => k.suite === 'browser' && k.kind === 'broken' && results[k.test] === 'passed');
for (const k of healed) console.log(`${k.test} passes again: take it out of app/test/known-bad.mjs.`);
let bad = by('broke').length > 0;
if (NIGHTLY) {
  const old = KNOWN_BAD.filter((k) => k.until < today());
  for (const k of old) console.log(`${k.test} was to be fixed or removed by ${k.until}: ${k.why}`);
  bad ||= old.length > 0 || by('main').length > 0;
}
process.exit(bad ? 1 : 0);
