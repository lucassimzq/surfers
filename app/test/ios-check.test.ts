// `make ios-check` (scripts/ios-check.mjs) in a throwaway repo with a real remote. gh, make, xcodebuild and xcrun are
// stand-ins, so nothing is built and nothing reaches GitHub. Mac only: the script needs lockf and refuses elsewhere.
import { describe, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/ios-check.mjs');
/** A repo of its own for each test, so they can run side by side. */
function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-check-')));
  const file = (n: string) => path.join(dir, n);
  const repo = file('repo');
  const bin = file('bin');
  const read = (n: string) => (fs.existsSync(file(n)) ? fs.readFileSync(file(n), 'utf8').trim().split('\n').filter(Boolean) : []);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sh = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), '#!/bin/bash\n' + body, { mode: 0o755 });

  /** What the stand-in test run leaves behind. */
  function results(passed: number, failed: string[]) {
    fs.writeFileSync(file('summary.json'), JSON.stringify({ passedTests: passed, failedTests: failed.length }));
    fs.writeFileSync(file('tests.json'), JSON.stringify({ testNodes: [{ nodeType: 'Test Suite', result: 'Failed', children: [{ nodeType: 'Test Case', result: 'Passed', nodeIdentifier: 'A/testFine()' }, ...failed.map((f) => ({ nodeType: 'Test Case', result: 'Failed', nodeIdentifier: f.replace('.', '/') + '()' }))] }] }));
  }
  function check(env: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
    return new Promise((done) => {
      const p = spawn(process.execPath, [SCRIPT], { cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DIR: dir, SURFERS_IOS_CHECK_LOCK: file('lock'), ...env } });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.once('close', (code) => done({ code, out }));
    });
  }
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);
  fs.writeFileSync(file('statuses.json'), '[]');
  results(300, []);
  // Reads give the statuses posted so far; a post is written down and added to them.
  sh('gh', `case "$3" in
GET) cat "$DIR/statuses.json" ;;
POST) shift 3; echo "$*" >> "$DIR/posts"; s=failure; [[ "$*" == *state=success* ]] && s=success
  echo "[{\\"id\\":1,\\"state\\":\\"$s\\",\\"context\\":\\"iPhone tests (Mac)\\",\\"created_at\\":\\"2026-12-23T10:00:00Z\\",\\"description\\":\\"d\\",\\"creator\\":{\\"login\\":\\"o\\",\\"type\\":\\"User\\"}}]" > "$DIR/statuses.json"; echo '{}' ;;
esac`);
  sh('make', `echo "$4 \${TEST_FLAGS:-}\${MAKEFLAGS:-}" >> "$DIR/made"
[ "$4" = build-tests ] && { [ -f "$DIR/build-fails" ] && { cat "$DIR/build-fails"; exit 65; }; exit 0; }
[ -f "$DIR/during" ] && . "$DIR/during"
[ -f "$DIR/tests-fail" ] && exit 65
exit 0`);
  sh('xcodebuild', 'echo "Xcode 27.1"');
  sh('xcrun', '[ "$4" = summary ] && cat "$DIR/summary.json" || cat "$DIR/tests.json"');
  execFileSync('git', ['init', '-q', '--bare', file('origin.git')]);
  git('init', '-q', '-b', 'main');
  // origin reads as a GitHub address and goes to the folder next door.
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  git('config', `url.${file('origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  fs.writeFileSync(path.join(repo, 'a.swift'), '1');
  git('add', '.');
  git('commit', '-qm', 'one');
  git('push', '-q', 'origin', 'main');
  return { dir, repo, file, read, git, results, check, done: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) };
}

(process.platform === 'darwin' ? describe.concurrent : describe.skip)('make ios-check', { timeout: 30_000 }, () => {
  it('posts a pass on the commit it tested, and does not test that commit again', async ({ expect, onTestFinished }) => {
    const { read, git, check, done } = setup();
    onTestFinished(done);
    const r = await check({ TEST_FLAGS: '-only-testing:x', MAKEFLAGS: 'n' });
    expect(r.out).toContain('Passed and posted');
    expect(r.code).toBe(0);
    expect(read('posts')).toHaveLength(1);
    expect(read('posts')[0]).toContain(`repos/o/r/statuses/${git('rev-parse', 'HEAD')} -f state=success`);
    // Flags left in the shell can't make it test less.
    expect(read('made').join()).not.toMatch(/only-testing|n$/);
    expect(await check()).toMatchObject({ code: 0, out: expect.stringContaining('already has a pass') });
    expect(read('made')).toHaveLength(2); // one build, one test run
  });

  it('refuses uncommitted changes, new files too, and a commit that is not the newest pushed one', async ({ expect, onTestFinished }) => {
    const { repo, read, git, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(path.join(repo, 'new.swift'), '');
    expect(await check()).toMatchObject({ code: 2, out: expect.stringContaining('uncommitted changes') });
    git('add', '.');
    git('commit', '-qm', 'two');
    expect(await check()).toMatchObject({ code: 2, out: expect.stringContaining('Push it first') });
    git('push', '-q', 'origin', 'main');
    git('checkout', '-q', 'HEAD~1');
    expect(await check()).toMatchObject({ code: 2, out: expect.stringContaining('Push it first') });
    expect([...read('made'), ...read('posts')]).toEqual([]);
  });

  it('takes the newest commit of an outside pull request', async ({ expect, onTestFinished }) => {
    const { repo, git, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(path.join(repo, 'a.swift'), '2');
    git('commit', '-qam', 'theirs');
    git('push', '-q', 'origin', 'HEAD:refs/pull/7/head');
    expect((await check()).code).toBe(0);
  });

  it('posts nothing when the copy changed or a newer commit was pushed while it tested', async ({ expect, onTestFinished }) => {
    const { repo, file, read, git, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(file('during'), `echo 2 > "${repo}/a.swift"`);
    expect(await check()).toMatchObject({ code: 2, out: expect.stringContaining('something changed meanwhile') });
    git('checkout', '-q', '.');
    fs.writeFileSync(file('during'), `cd "${repo}" && git -c user.name=T -c user.email=t@example.com commit -q --allow-empty -m newer && git push -q origin main && git reset -q --hard HEAD~1`);
    expect(await check()).toMatchObject({ code: 2, out: expect.stringContaining('something changed meanwhile') });
    expect(read('posts')).toEqual([]);
  });

  it('posts a fail with the tests that failed, or when the app does not build', async ({ expect, onTestFinished }) => {
    const { file, read, results, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(file('tests-fail'), '');
    results(299, ['HomeTests.testRows', 'ScreenInputTests.testPageReportsWhereTheScreenIs']);
    expect((await check()).code).toBe(1);
    expect(read('posts')[0]).toMatch(/state=failure.*1 failed: HomeTests\.testRows$/);
    // A fail can be tried again.
    fs.writeFileSync(file('build-fails'), '/x/A.swift:3:9: error: cannot find it');
    expect((await check()).code).toBe(1);
    expect(read('posts')[1]).toMatch(/state=failure.*Doesn't build on Xcode 27\.1/);
  });

  it('passes when only known bad tests failed', async ({ expect, onTestFinished }) => {
    const { file, read, results, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(file('tests-fail'), '');
    results(299, ['ScreenInputTests.testPageReportsWhereTheScreenIs']);
    expect((await check()).code).toBe(0);
    expect(read('posts')[0]).toMatch(/state=success.*299 tests passed, 1 known bad/);
  });

  it('posts nothing when the Mac let it down: no simulator, a run that broke off, no tests, a build tool missing', async ({ expect, onTestFinished }) => {
    const { file, read, results, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(file('tests-fail'), '');
    expect((await check()).code).toBe(2);
    fs.rmSync(file('tests-fail'));
    results(0, []);
    expect((await check()).code).toBe(2);
    fs.rmSync(file('summary.json'));
    expect((await check()).code).toBe(2);
    fs.writeFileSync(file('build-fails'), 'xcodebuild: error: Unable to find a destination');
    expect((await check()).code).toBe(2);
    expect(read('posts')).toEqual([]);
  });

  it('two at once take turns, and the second one uses the first one\'s pass', async ({ expect, onTestFinished }) => {
    const { file, read, check, done } = setup();
    onTestFinished(done);
    fs.writeFileSync(file('during'), 'sleep 1');
    const both = await Promise.all([check(), check()]);
    expect(both.map((r) => r.code)).toEqual([0, 0]);
    expect(both.map((r) => r.out).join()).toContain('already has a pass');
    expect(read('made')).toHaveLength(2);
    expect(read('posts')).toHaveLength(1);
  });
});
