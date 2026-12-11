import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { PROOF_ASKED, PROOF_NUDGE, checkedLine, isCodePath, verifyCommand } from '../src/shared/proof';

describe('verifyCommand', () => {
  it('reads the usual test, typecheck, build and lint commands', () => {
    expect(verifyCommand('npm test')).toBe('npm test');
    expect(verifyCommand('npm run typecheck')).toBe('npm run typecheck');
    expect(verifyCommand('cd app && npm run test:unit 2>&1 | tail -20')).toBe('npm run test:unit');
    expect(verifyCommand('CI=1 npx vitest run test/a.test.ts')).toBe('npx vitest run test/a.test.ts');
    expect(verifyCommand('pnpm lint')).toBe('pnpm lint');
    expect(verifyCommand('yarn build')).toBe('yarn build');
    expect(verifyCommand('npx tsc --noEmit')).toBe('npx tsc --noEmit');
    expect(verifyCommand('python -m pytest -q')).toBe('python -m pytest -q');
    expect(verifyCommand('pytest tests/')).toBe('pytest tests/');
    expect(verifyCommand('cargo test')).toBe('cargo test');
    expect(verifyCommand('go test ./...')).toBe('go test ./...');
    expect(verifyCommand('make check')).toBe('make check');
    expect(verifyCommand('make -C app test')).toBe('make -C app test');
    expect(verifyCommand('swift test')).toBe('swift test');
    expect(verifyCommand('xcodebuild -scheme App test')).toBe('xcodebuild -scheme App test');
    expect(verifyCommand('./gradlew test')).toBe('./gradlew test');
    expect(verifyCommand('bundle exec rspec')).toBe('bundle exec rspec');
    expect(verifyCommand('php artisan test')).toBe('php artisan test');
    expect(verifyCommand('time npm test')).toBe('npm test');
  });

  it('ignores commands that check nothing', () => {
    for (const c of ['ls -la', 'git status', 'cat package.json', 'npm install', 'npm ci', 'npm run dev', 'echo "npm test"', 'grep -r test src', 'make', 'make dev', 'npm test --help', 'node script.js', 'cd test', 'git commit -m "test"', '']) {
      expect(verifyCommand(c), c).toBeUndefined();
    }
  });

  it('keeps a long command to one line', () => {
    const c = verifyCommand('npx vitest run ' + 'test/some-really-long-file-name.test.ts '.repeat(4))!;
    expect(c.length).toBeLessThanOrEqual(60);
    expect(c.endsWith('…')).toBe(true);
  });
});

describe('isCodePath and checkedLine', () => {
  it('tells code from docs and pictures', () => {
    for (const p of ['src/a.ts', 'app/App.swift', 'Makefile', 'package.json', 'styles.css', 'index.html', '.github/workflows/ci.yml']) expect(isCodePath(p), p).toBe(true);
    for (const p of ['README.md', 'docs/guide.mdx', 'notes.txt', 'shot.png', 'logo.svg', 'LICENSE', 'CHANGELOG.md', 'data.csv']) expect(isCodePath(p), p).toBe(false);
  });

  it('says what it ran in one quiet line', () => {
    expect(checkedLine({ what: 'npm test', ok: true, at: 1 })).toBe('Checked: npm test passed');
    expect(checkedLine({ what: 'npm test', ok: false, at: 1 })).toBe('Checked: npm test failed');
    expect(checkedLine({ what: 'npm test', at: 1 })).toBe('Checked: ran npm test');
    expect(checkedLine(undefined)).toBe('');
  });
});

// ---------- finish asks once for the project's checks ----------

class ControlledEngine extends FakeEngine {
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    if (this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();

function repo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/** The task's copies of its repos: the folders in its working folder with a .git. */
const copies = (req: TurnRequest) => fs.readdirSync(req.cwd).filter((d) => fs.existsSync(path.join(req.cwd, d, '.git')));
const tool = (req: TurnRequest, n: string) => req.tools.find((x) => x.name === n)!;
const finish = async (req: TurnRequest, args: Record<string, unknown> = { summary: 'Changed it.' }) => String(await tool(req, 'finish').run(args));
/** A shell command as Claude Code reports it: the call, then its result. */
const ran = (req: TurnRequest, command: string, failed = false) => {
  const id = 'tu_' + Math.random().toString(36).slice(2);
  req.onToolUse?.('Bash', { command }, id);
  req.onToolResult?.(id, failed);
};

let tmp: string;
let engine: ControlledEngine;
let app: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-proof-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ControlledEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let repos = 0;
async function codeTask(script: (req: TurnRequest) => Promise<void>, folders = [repo(path.join(tmp, 'app' + ++repos))]) {
  const p = await app.orch.createProject({ name: 'P', folders });
  engine.script = async (req) => {
    if (req.role !== 'task') return undefined;
    await script(req);
    return { sessionId: 's1' };
  };
  const t = await app.orch.startTask(app.store.project(p.id), { title: 'Fix it', brief: 'Fix the bug' });
  await app.orch.idle();
  return app.store.task(t.id);
}

const sys = (taskId: string) => app.store.data.messages.filter((m) => m.taskId === taskId && m.role === 'system').map((m) => m.text);

describe('proof before done', { timeout: 30_000 }, () => {
  it('asks once when code changed and nothing was checked, then the second finish goes through', async () => {
    const outs: string[] = [];
    const t = await codeTask(async (req) => {
      for (const r of copies(req)) fs.writeFileSync(path.join(req.cwd, r, 'fix.ts'), 'export const x = 1;\n');
      outs.push(await finish(req));
      outs.push(await finish(req, { summary: 'Changed it. The project has no tests to run.' }));
    });
    expect(outs[0]).toBe(PROOF_NUDGE);
    expect(outs[1]).toMatch(/^Ready/);
    expect(t.status).toBe('ready');
    expect(sys(t.id)).toContain(PROOF_ASKED);
    expect(t.report?.checked).toBeUndefined();
  });

  it('a task that runs the checks when asked shows them on the Ready card', async () => {
    const outs: string[] = [];
    const t = await codeTask(async (req) => {
      for (const r of copies(req)) fs.writeFileSync(path.join(req.cwd, r, 'fix.ts'), 'export const x = 1;\n');
      outs.push(await finish(req));
      ran(req, 'cd app && npm test');
      outs.push(await finish(req));
    });
    expect(outs[0]).toBe(PROOF_NUDGE);
    expect(outs[1]).toMatch(/^Ready/);
    expect(t.report?.checked).toMatchObject({ what: 'npm test', ok: true });
    expect(checkedLine(t.report?.checked)).toBe('Checked: npm test passed');
  });

  it('a task that already checked its work is Ready at once', async () => {
    const outs: string[] = [];
    const t = await codeTask(async (req) => {
      for (const r of copies(req)) fs.writeFileSync(path.join(req.cwd, r, 'fix.ts'), 'export const x = 1;\n');
      ran(req, 'npx tsc --noEmit');
      ran(req, 'npm run lint', true);
      outs.push(await finish(req));
    });
    expect(outs).toHaveLength(1);
    expect(outs[0]).toMatch(/^Ready/);
    expect(sys(t.id)).not.toContain(PROOF_ASKED);
    // The latest check is what shows, failed or not.
    expect(t.report?.checked).toMatchObject({ what: 'npm run lint', ok: false });
  });

  it('leaves tasks alone that changed no code', async () => {
    // Only docs in the repo.
    const outs: string[] = [];
    const docs = await codeTask(async (req) => {
      for (const r of copies(req)) fs.writeFileSync(path.join(req.cwd, r, 'GUIDE.md'), '# Guide\n');
      outs.push(await finish(req));
    });
    expect(outs[0]).toMatch(/^Ready/);
    expect(docs.status).toBe('ready');
    // Nothing to merge: something to look at, saved in the repo.
    outs.length = 0;
    const mock = await codeTask(async (req) => {
      for (const r of copies(req)) fs.writeFileSync(path.join(req.cwd, r, 'mock.html'), '<h1>Mock</h1>\n');
      outs.push(await finish(req, { summary: 'Made a mock.', nothing_to_merge: true }));
    });
    expect(outs[0]).not.toBe(PROOF_NUDGE);
    expect(sys(mock.id)).not.toContain(PROOF_ASKED);
    // No repo at all: research, a form, an artifact.
    outs.length = 0;
    const research = await codeTask(async (req) => {
      fs.writeFileSync(path.join(req.cwd, 'results.md'), '# Found\n');
      outs.push(await finish(req, { summary: 'Wrote results.md.' }));
    }, []);
    expect(outs[0]).not.toBe(PROOF_NUDGE);
    expect(sys(research.id)).not.toContain(PROOF_ASKED);
  });

  it('counts a check run as a background job, passed with exit code 0', async () => {
    const r = repo(path.join(tmp, 'app'));
    fs.writeFileSync(path.join(r, 'Makefile'), 'test:\n\t@echo all good\n');
    g(r, 'add', '.');
    g(r, 'commit', '-q', '-m', 'make');
    const outs: string[] = [];
    let turns = 0;
    const t = await codeTask(async (req) => {
      turns++;
      if (turns === 1) {
        for (const c of copies(req)) fs.writeFileSync(path.join(req.cwd, c, 'fix.ts'), 'export const x = 1;\n');
        await tool(req, 'run_background').run({ command: 'make test', cwd: copies(req)[0], label: 'Tests' });
        req.onText('Running the tests.');
        return;
      }
      outs.push(await finish(req));
    }, [r]);
    for (let i = 0; i < 100 && app.store.task(t.id).status !== 'ready'; i++) await new Promise((res) => setTimeout(res, 50));
    await app.orch.idle();
    expect(outs).toHaveLength(1);
    expect(outs[0]).toMatch(/^Ready/);
    expect(app.store.task(t.id).report?.checked).toMatchObject({ what: 'make test', ok: true });
  });
});
