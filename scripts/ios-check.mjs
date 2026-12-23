// `make ios-check`: builds the iPhone app, runs its tests on this Mac's test simulator and posts the result on GitHub
// for the commit it tested, with your own GitHub sign-in (gh). A pull request that changes ios/ can't merge without a
// pass on its newest commit (scripts/ios-gate.mjs). GitHub's Macs were too often all taken to depend on.
//
// It only posts what is true: nothing uncommitted, the commit is the newest one on a pushed branch, and both still hold
// when the tests end. A commit that has a pass isn't tested again. One check runs at a time on this Mac; others wait.
//
// Ends with 0 for a pass that is posted, 1 for a fail that is posted, 2 when nothing was posted.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownBad } from '../app/test/known-bad.mjs';
import { CONTEXT, resultFor } from './ios-gate.mjs';

const LIMIT_MS = 45 * 60_000;
const LOCK = process.env.SURFERS_IOS_CHECK_LOCK || '/tmp/surfers-ios-sim-locks/ios-check.lock';
const stop = (why) => { console.error(`Nothing posted. ${why}`); process.exit(2); };
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

if (process.platform !== 'darwin') stop('The iPhone app only builds on a Mac.');
process.chdir(git('rev-parse', '--show-toplevel'));

const sha = git('rev-parse', 'HEAD');
const short = sha.slice(0, 7);
const repo = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?\/?$/.exec(git('config', '--get', 'remote.origin.url'))?.[1];
if (!repo) stop('origin is not a GitHub repo.');

/** Why this commit can't have a result now, or ''. */
function notReady() {
  if (git('rev-parse', 'HEAD') !== sha) return `This copy moved on from ${short}.`;
  if (git('status', '--porcelain')) return 'There are uncommitted changes, so the tests would not be about a commit. Commit and push them first.';
  // The newest commit of a branch, or of a pull request (outside ones live in a fork, but show up as refs/pull/N/head).
  const tips = git('ls-remote', 'origin', 'refs/heads/*', 'refs/pull/*/head').split('\n');
  if (!tips.some((l) => l.startsWith(sha))) return `${short} is not the newest commit of any branch or pull request on GitHub. Push it first.`;
  return '';
}

function api(method, p, fields = {}) {
  const args = ['api', '-X', method, `repos/${repo}${p}`, ...Object.entries(fields).flatMap(([k, v]) => ['-f', `${k}=${v}`])];
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error) throw new Error(`gh didn't start (${r.error.message}). Install it with: brew install gh`);
  if (r.status) throw Object.assign(new Error((r.stderr || r.stdout).trim()), { status: Number(/HTTP (\d+)/.exec(r.stderr)?.[1]) });
  return r.stdout ? JSON.parse(r.stdout) : {};
}

async function alreadyPassed() {
  const had = await resultFor(async (m, p) => api(m, p), sha, repo.split('/')[0]);
  if (had?.pass) { console.log(`${short} already has a pass from ${had.by}: ${had.say}`); process.exit(0); }
}

const no = notReady();
if (no) stop(no);
await alreadyPassed().catch((e) => stop(`GitHub refused: ${e.message}`));

// Runs itself again holding the lock.
if (!process.env.SURFERS_IOS_CHECK_LOCKED) {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  if (spawnSync('lockf', ['-k', '-s', '-t', '0', LOCK, 'true']).status) console.log('Another iPhone check is running on this Mac. Waiting for it to end.');
  const r = spawnSync('lockf', ['-k', '-t', '7200', LOCK, process.execPath, fileURLToPath(import.meta.url)], { stdio: 'inherit', env: { ...process.env, SURFERS_IOS_CHECK_LOCKED: '1' } });
  if (r.status === 75) stop('Another iPhone check held this Mac for two hours. Try again.');
  process.exit(r.status ?? 2);
}

// Settings that would test something else (make's own flags, like TEST_FLAGS=-only-testing:…) stay out.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MAKE|MFLAGS|CI$|TEST_|BUILD_FLAGS|RETRY$|DERIVED_DATA|SIM_ACTION|SURFERS_SIM_)/.test(k)));
let kid;
const killKid = () => { try { process.kill(-kid.pid, 'SIGTERM'); } catch { /* gone */ } };
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { killKid(); process.exit(2); });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ios-check-'));
const bundle = path.join(tmp, 'tests.xcresult');
const log = path.join(tmp, 'output.log');

/** One make target in ios/. Its output (pages of warnings) goes to a log; only what went wrong is shown. */
function make(...args) {
  return new Promise((done) => {
    let out = '';
    let late = false;
    kid = spawn('make', ['--no-print-directory', '-C', 'ios', ...args], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { late = true; killKid(); }, LIMIT_MS);
    for (const s of [kid.stdout, kid.stderr]) s.on('data', (d) => { fs.appendFileSync(log, d); out = (out + d).slice(-2_000_000); });
    kid.once('error', () => done({ ok: false, out, late }));
    kid.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const lines = out.trimEnd().split('\n');
        const errors = [...new Set(lines.filter((l) => /\berror: |^sim-test: /.test(l)))];
        console.log(`${(errors.length ? errors.slice(0, 40) : lines.slice(-30)).join('\n')}\nAll of it: ${log}`);
      }
      done({ ok: code === 0, out, late });
    });
  });
}

const started = Date.now();

/** { pass, say } to post, or { trouble } when this Mac couldn't tell. */
async function check() {
  const xcode = (spawnSync('xcodebuild', ['-version'], { encoding: 'utf8' }).stdout || '').split('\n')[0] || 'Xcode';
  console.log(`Building the iPhone app at ${short} (${xcode}).`);
  const built = await make('build-tests');
  if (!built.ok) {
    return !built.late && /:\d+:\d+: (fatal )?error: /.test(built.out) ? { pass: false, say: `Doesn't build on ${xcode}` } : { trouble: 'The build stopped, but not on an error in the code. See above.' };
  }
  console.log('Built. Running the tests.');
  const ran = await make('test-only', `TEST_FLAGS=-quiet -resultBundlePath ${bundle} -test-timeouts-enabled YES -default-test-execution-time-allowance 180 -maximum-test-execution-time-allowance 240`);
  if (ran.late) return { trouble: `The tests were still going after ${LIMIT_MS / 60_000} minutes.` };
  const read = (what) => JSON.parse(execFileSync('xcrun', ['xcresulttool', 'get', 'test-results', what, '--path', bundle, '--compact'], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  let sum, failed;
  try {
    sum = read('summary');
    failed = sum.failedTests ? failedIn(read('tests')) : [];
  } catch { return { trouble: 'The tests left no results, so the simulator probably never ran them. See above.' }; }
  if (!sum.passedTests && !failed.length) return { trouble: 'No tests ran.' };
  const isNew = failed.filter((t) => !knownBad('iphone', t));
  const mins = Math.max(1, Math.round((Date.now() - started) / 60_000));
  if (isNew.length) return { pass: false, say: `${isNew.length} failed: ${isNew.join(', ')}`, failed: isNew };
  // Red with nothing (or not everything) to show for it: a crash or a hang, which says nothing about the tests.
  if (!ran.ok && (!failed.length || failed.length < sum.failedTests)) return { trouble: 'The test run ended with an error, but not from a failed test. See above.' };
  return { pass: true, say: `${sum.passedTests} tests passed${failed.length ? `, ${failed.length} known bad` : ''} on ${xcode} in ${mins} min` };
}

/** Failed tests as Class.testName, the way known-bad.mjs writes them. */
function failedIn(node, out = []) {
  if (node.nodeType === 'Test Case' && node.result === 'Failed') out.push(node.nodeIdentifier.replace(/\(.*\)$/, '').replaceAll('/', '.'));
  for (const c of node.children || node.testNodes || []) failedIn(c, out);
  return [...new Set(out)];
}

const r = await check();
if (r.trouble) stop(`${r.trouble} Run make ios-check again.`);
if (r.pass) fs.rmSync(tmp, { recursive: true, force: true });
else if (r.failed) console.log(`Failed:\n${r.failed.map((t) => '  ' + t).join('\n')}\nResults: ${bundle}`);

const moved = notReady();
if (moved) stop(`The tests ${r.pass ? 'passed' : 'failed'}, but something changed meanwhile. ${moved}`);
for (let tries = 3; ; ) {
  try {
    api('POST', `/statuses/${sha}`, { state: r.pass ? 'success' : 'failure', context: CONTEXT, description: r.say.length > 140 ? r.say.slice(0, 139) + '…' : r.say });
    break;
  } catch (e) {
    if (!--tries) stop(`The tests ${r.pass ? 'passed' : 'failed'}, but GitHub refused the result: ${e.message}`);
    await new Promise((ok) => setTimeout(ok, 5000));
  }
}
console.log(`${r.pass ? 'Passed' : 'Failed'} and posted on ${short}: ${r.say}`);
process.exitCode = r.pass ? 0 : 1;
