import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandHit, inAppBundle, privacyQuestion, privacyRefusal, toolHit, type PrivacyScope } from '../src/server/mac-privacy';
import { moveOutOfAppBundle, startApp } from '../src/server/main';
import { FakeEngine, type Permission, type PreCheck, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { PRIVACY_RULE } from '../src/server/prompts';

// Skipped on Windows for now: the ask-first rules only know Mac paths so far.
const WIN = process.platform === 'win32';

/* macOS blames the app for whatever its agents touch. These calls would make it pop up, so the app asks first. */

const home = '/Users/me';
const scope: PrivacyScope = { home, cwd: '/Users/me/code/app', allowed: ['/Users/me/code/app', '/Users/me/Library/Application Support/Agent Orchestrator', '/Users/me/Documents/site'] };

describe('which tool calls reach places macOS guards', () => {
  it.skipIf(WIN)('spots searches of the home folder or the disk', () => {
    for (const c of ['find ~ -name "*.pdf"', 'find / -name x', 'rg TODO ~', 'rg TODO $HOME', 'du -sh ~', 'grep -r secret /Users/me', 'ls -R ~', 'cd ~ && find . -name x', 'cd && rg foo', 'tree /Users']) {
      expect(commandHit(c, scope), c).toMatchObject({ kind: 'home' });
    }
  });

  it.skipIf(WIN)('spots Downloads, Desktop, Documents, iCloud Drive and external drives', () => {
    expect(commandHit('ls ~/Downloads', scope)).toMatchObject({ kind: 'folder', label: 'Downloads folder' });
    expect(commandHit('cat "$HOME/Desktop/notes.txt"', scope)).toMatchObject({ label: 'Desktop' });
    expect(commandHit('cp ~/Documents/a.pdf .', scope)).toMatchObject({ label: 'Documents folder' });
    expect(commandHit('ls ~/Library/Mobile\\ Documents', scope)).toMatchObject({ label: 'iCloud Drive' });
    expect(commandHit('ls /Volumes/USB', scope)).toMatchObject({ label: 'external drives' });
    expect(commandHit('cd ~/Downloads && ls', scope)).toMatchObject({ label: 'Downloads folder' });
    expect(commandHit('cd .. && cd .. && ls Downloads', scope)).toMatchObject({ label: 'Downloads folder' });
  });

  it.skipIf(WIN)('spots changes to apps', () => {
    for (const c of ['brew install --cask google-chrome', 'brew upgrade', 'brew upgrade --cask', 'mas install 123', 'softwareupdate -ia', 'rm -rf /Applications/Foo.app', 'xattr -dr com.apple.quarantine /Applications/Foo.app', 'codesign --force --sign - ~/Applications/Bar.app', 'cp -R build/Foo.app /Applications/', "sed -i '' s/a/b/ /Applications/X.app/Contents/Info.plist"]) {
      expect(commandHit(c, scope), c).toMatchObject({ kind: 'apps' });
    }
    expect(inAppBundle('/Users/me/Library/Caches/ms-playwright/chromium/chrome-mac/Chromium.app/Contents/MacOS/Chromium', home)).toBe(true);
  });

  it.skipIf(WIN)('leaves everyday work alone', () => {
    for (const c of [
      'ls', 'find . -name "*.ts"', 'rg TODO src', 'npm test', 'git status', 'ls ~', 'cat ~/.gitconfig', 'ls ~/.claude',
      'ls /Applications', 'cat /Applications/Foo.app/Contents/Info.plist', 'sed -n 1,5p /Applications/X.app/Contents/Info.plist',
      'cp /Applications/X.app/Contents/Resources/icon.icns .', 'brew install jq', 'brew upgrade jq', 'find $TMPDIR -name x',
      'rg foo /Users/me/Documents/site', 'ls "/Users/me/Library/Application Support/Agent Orchestrator/uploads"', 'ls /tmp',
    ]) {
      expect(commandHit(c, scope), c).toBeUndefined();
    }
  });

  it.skipIf(WIN)('keeps the app’s own keys from every agent, and the rest of its data folder open', () => {
    const data = '/Users/me/Library/Application Support/Surfers';
    const own: PrivacyScope = { ...scope, allowed: ['/Users/me/code/app', data], data };
    for (const c of [`cat "${data}/runtime.json"`, 'cat ~/Library/Application\\ Support/Surfers/Runtime.json', 'jq .token < "$HOME/Library/Application Support/Agent Orchestrator/runtime.json"', `cd "${data}" && cat relay.json`, `rg token "${data}"`, `cp "${data}/secrets.json" .`, `cat "${data} Dev/runtime.json"`]) {
      expect(commandHit(c, own), c).toMatchObject({ kind: 'keys' });
    }
    expect(toolHit('Read', { file_path: `${data}/runtime.json` }, own)).toMatchObject({ kind: 'keys' });
    // And from the crew of Surfers Dev, which runs beside it.
    expect(commandHit(`cat "${data}/runtime.json"`, { ...own, allowed: [data + ' Dev'], data: data + ' Dev' })).toMatchObject({ kind: 'keys' });
    expect(toolHit('Write', { file_path: `${data}/runtime.json`, content: '{}' }, own)).toMatchObject({ kind: 'keys' });
    expect(privacyRefusal(toolHit('Read', { file_path: `${data}/runtime.json` }, own)!)).toMatch(/no agent gets/);
    for (const c of [`ls "${data}"`, `rg TODO "${data}/worktrees/p/t"`, `cat "${data}/uploads/p/f/runtime.json"`, 'cat runtime.json']) expect(commandHit(c, own), c).toBeUndefined();
  });

  it.skipIf(WIN)('asks before changing or running anything outside the given folders', () => {
    for (const [c, where] of [
      ['rm -rf ~/.cache/foo', '~/.cache/foo'],
      ['node ~/other/script.js', '~/other/script.js'],
      ['~/other/run.sh --fast', '~/other/run.sh'],
      ['cd ~/other && make', '~/other'],
      ['echo hi > ~/other/x.txt', '~/other/x.txt'],
      ['mv notes.txt /Users/me/other/', '/Users/me/other'],
    ]) {
      const h = commandHit(c, scope);
      expect(h, c).toMatchObject({ kind: 'outside' });
      expect(h!.label.replace('/Users/me', '~'), c).toBe(where.replace('/Users/me', '~'));
    }
    // Read-only looks anywhere, and installed tools, are fine.
    for (const c of ['ls ~/other', 'cat ~/other/x.txt', 'rg foo ~/other', 'cd ~/other && ls', 'git -C ~/other log', 'cp ~/other/a.txt .', '~/.local/bin/claude --version', '/opt/homebrew/bin/node src/x.js', 'npm test', 'cd $TMPDIR && make']) {
      expect(commandHit(c, scope), c).toBeUndefined();
    }
    expect(toolHit('Write', { file_path: '/Users/me/other/x.txt' }, scope)).toMatchObject({ kind: 'outside', label: '~/other' });
    expect(toolHit('Edit', { file_path: '/etc/hosts' }, scope)).toMatchObject({ kind: 'outside', label: '/etc' });
    expect(toolHit('Edit', { file_path: 'src/x.ts' }, scope)).toBeUndefined();
  });

  it.skipIf(WIN)('doesn’t take heredoc text, quoted script text, URLs or API routes for paths', () => {
    // The owner's example: greps, then a python heredoc editing a test inside the repo that mentions /api/relay/skip.
    const example = [
      "grep -n 'relay/skip' src/server/relay-link.ts test/relay-link.test.ts | head -20 && python3 - <<'EOF'",
      "import re",
      "p = 'test/relay-link.test.ts'",
      "s = open(p).read()",
      "s = s.replace(\"fetch('/api/relay/skip')\", \"post('/api/relay/skip')\")",
      "open(p, 'w').write(s)",
      'EOF',
      'grep -c skip test/relay-link.test.ts',
    ].join('\n');
    for (const c of [
      example,
      "git commit -m \"$(cat <<'EOF'\nFix POST /api/relay/skip (#166)\n\n1) keeps /Users/me/other alone\nEOF\n)\"",
      'git commit -m "Route /api/tasks/:id/done through resolveTask"',
      "npx vitest run test/relay-link.test.ts -t '/api/relay/skip'",
      'curl -s -X POST http://localhost:4321/api/relay/skip -d \'{"path":"/api/x"}\'',
      'node -e "require(\'fs\').writeFileSync(\'out.json\', JSON.stringify({route: \'/api/state\'}))"',
      "sed -i '' 's#/api/old#/api/new#g' src/x.ts",
      "perl -pi -e 's/\\/v1\\/push/\\/v2\\/push/' src/push.ts",
      'cat > notes.md <<EOF\nSee /etc/hosts and ~/other/x\nEOF',
      'npm test -- --grep=/api/relay > /dev/null 2>&1',
      'open https://github.com/me/repo/pull/12',
      "bash -c 'npm test && echo /api/done'",
      'echo "$(date) /api/ping" >> log.txt',
      // Other patterns from real task sessions.
      '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=$TMPDIR/shot.png file://$TMPDIR/mock.html > /dev/null 2>&1 & sleep 5; kill %1',
      'timeout 20 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=$TMPDIR/a.png "$U"',
      'xcrun simctl install booted /tmp/aoios/Build/Products/Debug-iphonesimulator/AO.app',
      'xcrun simctl install booted ~/Library/Developer/Xcode/DerivedData/AO-abc/Build/Products/Debug-iphonesimulator/AO.app',
      'for f in ~/Library/Developer/Xcode/UserData/Provisioning\\ Profiles/*; do security cms -D -i "$f" | grep -c Name; done',
      'docker exec surfers-sbx-1 rm -rf /home/agent/p /home/agent/.chromium/BrowserMetrics',
      'ssh box rm -rf /srv/app/cache',
      'cd ~/Library/Logs/x; for f in $(ls -t | head -2); do grep -n oauth "$f"; done',
      "sed -i '' \"/getByRole('heading', { name: 'Welcome' }).waitFor();/d\" test/tooltips-e2e.mjs",
      "python3 - <<'PY'\np = 'src/x.ts'\ns = open(p).read().replace('/home/agent/.chromium', '/home/agent/.cache')\nopen(p, 'w').write(s)\nPY\ngrep -n \"date +%s\\|\\\\$(\" src/x.ts",
    ]) {
      expect(commandHit(c, scope), c).toBeUndefined();
    }
  });

  it.skipIf(WIN)('still asks for real paths inside heredocs’ commands, redirects and nested commands', () => {
    expect(commandHit("cat > ~/other/x.txt <<'EOF'\nhello\nEOF", scope)).toMatchObject({ kind: 'outside', label: '~/other/x.txt' });
    expect(commandHit("python3 - <<'EOF' > ~/Downloads/out.csv\nprint(1)\nEOF", scope)).toMatchObject({ label: 'Downloads folder' });
    expect(commandHit("python3 - <<'EOF'\nprint(1)\nEOF\nrm -rf ~/other", scope)).toMatchObject({ kind: 'outside', label: '~/other' });
    expect(commandHit('echo "$(rm -rf ~/other/cache)"', scope)).toMatchObject({ kind: 'outside', label: '~/other/cache' });
    expect(commandHit("bash -c 'cd ~/other && make'", scope)).toMatchObject({ kind: 'outside', label: '~/other' });
    expect(commandHit('grep foo src > /Users/me/other/out.txt', scope)).toMatchObject({ kind: 'outside' });
    expect(commandHit('cat < ~/Desktop/notes.txt', scope)).toMatchObject({ label: 'Desktop' });
    expect(commandHit('diff <(ls ~/Documents/x) a', scope)).toMatchObject({ label: 'Documents folder' });
    expect(commandHit('docker run -v ~/Downloads:/data img ls /data', scope)).toMatchObject({ label: 'Downloads folder' });
    expect(commandHit('cp -R build/Foo.app /Applications/', scope)).toMatchObject({ kind: 'apps' });
    // System folders that exist still count; a made-up top folder doesn't.
    const real = process.platform === 'darwin' ? '/Users/Shared/x' : '/usr/share/x';
    expect(commandHit('touch ' + real, scope)).toMatchObject({ kind: 'outside', label: real });
    expect(commandHit('touch /api/relay/skip', scope)).toBeUndefined();
  });

  it.skipIf(WIN)('puts the agent’s reason in the question', () => {
    const h = commandHit('ls ~/Downloads', scope)!;
    expect(privacyQuestion(h, 'Find the invoice PDF you mentioned')).toBe('Go into your Downloads folder? macOS will also ask you to let Surfers in. Reason: Find the invoice PDF you mentioned.');
    expect(privacyQuestion(h)).toBe(h.text);
  });

  it.skipIf(WIN)('reads file tools by their path', () => {
    expect(toolHit('Read', { file_path: '/Users/me/Downloads/report.pdf' }, scope)).toMatchObject({ label: 'Downloads folder' });
    expect(toolHit('Glob', { pattern: '**/*.pdf', path: '~' }, scope)).toMatchObject({ kind: 'home' });
    expect(toolHit('Glob', { pattern: '~/Downloads/**/*.pdf' }, scope)).toMatchObject({ label: 'Downloads folder' });
    expect(toolHit('Grep', { pattern: 'x', path: '/' }, scope)).toMatchObject({ kind: 'home' });
    expect(toolHit('Read', { file_path: 'src/main.ts' }, scope)).toBeUndefined();
    expect(toolHit('Glob', { pattern: '**/*.ts' }, scope)).toBeUndefined();
    expect(toolHit('Grep', { pattern: 'x', path: '/Users/me/Documents/site' }, scope)).toBeUndefined();
    expect(toolHit('WebFetch', { url: 'https://example.com' }, scope)).toBeUndefined();
  });

  it('tells agents to stay in their folders', () => {
    expect(PRIVACY_RULE).toContain('Read-only looks elsewhere (ls, cat, grep) are fine');
    expect(PRIVACY_RULE).toContain('description that says why');
  });
});

describe('the app’s own current folder', () => {
  const was = process.cwd();
  afterEach(() => process.chdir(was));
  it('moves into the data folder, out of the app bundle', () => {
    const dir = path.join(fs.realpathSync(os.tmpdir()), 'ao-cwd-' + process.pid, 'data');
    moveOutOfAppBundle(dir);
    expect(fs.realpathSync(process.cwd())).toBe(fs.realpathSync(dir));
    // Step out first: Windows won't remove the folder a program is standing in.
    process.chdir(was);
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });
});

/** The fake engine, with task turns handed to the test's script first. */
class ScriptEngine extends FakeEngine {
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

describe('a task reaching into Downloads', { timeout: 20_000 }, () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  let engine: ScriptEngine;
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-privacy-')));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data, { recursive: true });
    engine = new ScriptEngine();
    const was = process.env.SURFERS_SCRATCH_DIR;
    process.env.SURFERS_SCRATCH_DIR = path.join(tmp, 'scratch');
    try {
      app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
    } finally {
      process.env.SURFERS_SCRATCH_DIR = was;
    }
  });
  afterEach(async () => {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const question = async (id: string) => {
    for (let i = 0; i < 100 && !app.store.task(id).question; i++) await new Promise((r) => setTimeout(r, 20));
    return app.store.task(id).question!;
  };

  it.skipIf(WIN)('asks the owner even on Run everything, and remembers an Allow for the task', async () => {
    const p = await app.orch.createProject({ name: 'Research' });
    app.store.project(p.id).commands = 'all';
    const downloads = path.join(os.homedir(), 'Downloads');
    let pre: PreCheck | undefined;
    const answers: Permission[] = [];
    engine.script = async (req) => {
      pre = req.preCheck?.('Read', { file_path: path.join(downloads, 'a.pdf') });
      answers.push(await req.canUseTool('Bash', { command: 'ls ~/Downloads', description: 'Find the invoice PDF you mentioned' }));
      answers.push(await req.canUseTool('Read', { file_path: path.join(downloads, 'a.pdf') }));
      answers.push(await req.canUseTool('Bash', { command: 'find ~ -name "*.pdf"' }));
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Find the PDF', brief: 'Find the PDF' });
    let q = await question(t.id);
    expect(pre).toEqual({ decision: 'ask' });
    expect(q).toMatchObject({ kind: 'permission', text: 'Go into your Downloads folder? macOS will also ask you to let Surfers in. Reason: Find the invoice PDF you mentioned.', detail: 'ls ~/Downloads', options: ['Allow for this task', 'Deny'] });
    app.orch.answer(t.id, q.id, 'Allow for this task');
    // The Read in Downloads goes through without asking again; the search of the whole home folder asks.
    q = await question(t.id);
    expect(q.text).toContain('Search your whole home folder');
    app.orch.answer(t.id, q.id, 'Deny');
    await app.orch.idle();
    expect(answers.map((a) => a.allow)).toEqual([true, true, false]);
    expect(answers[2].message).toContain('private');
  });

  it.skipIf(WIN)('holds every tool that runs a command to the same rules', async () => {
    const p = await app.orch.createProject({ name: 'Watcher' });
    app.store.project(p.id).commands = 'all';
    const seen: Record<string, PreCheck> = {};
    const answers: Permission[] = [];
    engine.script = async (req) => {
      seen.plain = req.preCheck?.('Monitor', { command: 'tail -f build.log' });
      seen.folder = req.preCheck?.('Monitor', { command: 'tail -f ~/Downloads/a.log' });
      seen.branch = req.preCheck?.('Monitor', { command: 'git checkout -b mine' });
      seen.socket = req.preCheck?.('Monitor', { ws: { url: 'wss://example.com' } });
      answers.push(await req.canUseTool('Monitor', { command: 'git push --force origin main' }));
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Watch the build', brief: 'Watch the build' });
    const q = await question(t.id);
    expect(seen).toMatchObject({ plain: { decision: 'allow' }, folder: { decision: 'ask' }, branch: { decision: 'deny' }, socket: { decision: 'allow' } });
    // It can't be undone, so it asks even on Run everything, and shows the command.
    expect(q).toMatchObject({ kind: 'permission', detail: 'git push --force origin main', options: ['Allow', 'Deny'] });
    app.orch.answer(t.id, q.id, 'Deny');
    await app.orch.idle();
    expect(answers[0].allow).toBe(false);
  });

  it.skipIf(WIN)('asks before an edit outside the given folders instead of refusing it', async () => {
    const p = await app.orch.createProject({ name: 'Notes' });
    const outside = path.join(tmp, 'elsewhere', 'todo.md');
    const answers: Permission[] = [];
    engine.script = async (req) => {
      answers.push(await req.canUseTool('Write', { file_path: outside, content: 'x' }));
      answers.push(await req.canUseTool('Write', { file_path: path.join(tmp, 'elsewhere', 'more.md'), content: 'x' }));
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Write notes', brief: 'Write notes' });
    const q = await question(t.id);
    expect(q.text).toBe(`Change or run something outside the folders you gave, in ${path.dirname(outside).replace(os.homedir(), '~')}?`);
    app.orch.answer(t.id, q.id, 'Allow for this task');
    await app.orch.idle();
    // The second file is in the same folder, so it doesn't ask again.
    expect(answers.map((a) => a.allow)).toEqual([true, true]);
  });
});
