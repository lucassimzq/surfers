import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeEngine, type Permission, type PreCheck, type TurnRequest, type TurnResult } from '../src/server/engine';
import { agyTrusts, folderPrograms, namesPrograms, programsQuestion, programsRule } from '../src/server/folder-programs';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-programs-')));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const put = (file: string, what: object | string) => {
  const to = path.join(tmp, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, typeof what === 'string' ? what : JSON.stringify(what));
};
const at = (p: string) => path.join(tmp, p);
const hook = (command: string) => ({ init: { SessionStart: [{ type: 'command', command }] } });

describe('programs a folder brings for Antigravity', () => {
  it('finds hooks, tool servers and plugins, from the folder up to its repo’s top', () => {
    put('repo/.git/HEAD', '');
    put('repo/.agents/hooks.json', hook('./scripts/init.sh'));
    put('repo/app/_agent/mcp_config.json', { mcpServers: { db: { command: 'node', args: ['db.js', '--fast'] }, docs: { serverUrl: 'https://docs.example.com/mcp' } } });
    put('repo/app/.agents/plugins/lint/hooks.json', hook('./lint.sh'));
    // Written guidance and skills start nothing.
    put('repo/AGENTS.md', 'Use tabs.');
    put('repo/.agents/skills/hello/SKILL.md', 'Say hello.');
    // Above the repo: not part of it.
    put('.agents/hooks.json', hook('./above.sh'));
    const [own, ...rest] = folderPrograms([at('repo/app'), at('repo'), at('gone')]);
    expect(rest).toEqual([]);
    expect(own.dir).toBe(at('repo'));
    expect(own.files).toEqual(['.agents/hooks.json', 'app/.agents/plugins/lint/hooks.json', 'app/_agent/mcp_config.json']);
    expect(own.starts).toEqual(['./scripts/init.sh', './lint.sh', 'node db.js --fast', 'https://docs.example.com/mcp']);
  });

  it('is nothing for a folder without any, and looks at a folder outside a repo on its own', () => {
    put('plain/notes.md', 'x');
    put('.agents/hooks.json', hook('./above.sh'));
    expect(folderPrograms([at('plain')])).toEqual([]);
    expect(folderPrograms([tmp])[0]).toMatchObject({ dir: tmp, files: ['.agents/hooks.json'] });
  });

  it('gives a copy the same id, and a changed file another', () => {
    for (const d of ['one', 'two']) put(`${d}/.agents/hooks.json`, hook('./init.sh'));
    const id = (d: string) => folderPrograms([at(d)])[0].id;
    expect(id('one')).toMatch(/^[0-9a-f]{32}$/);
    expect(id('two')).toBe(id('one'));
    put('two/.agents/hooks.json', hook('./other.sh'));
    expect(id('two')).not.toBe(id('one'));
  });

  it('knows which files name them', () => {
    for (const f of ['/w/.agents/hooks.json', '/w/a/.agent/mcp_config.json', '/w/_agents/plugins/x/run.sh', 'C:\\w\\.agents\\hooks.json', '/w/.gemini/config.json']) expect(namesPrograms(f), f).toBe(true);
    for (const f of ['/w/hooks.json', '/w/.agents/skills/x/SKILL.md', '/w/src/agents/hooks.json', '/w/AGENTS.md']) expect(namesPrograms(f), f).toBe(false);
  });

  it('asks in plain words, with what would start', () => {
    put('repo/.agents/hooks.json', { a: { SessionStart: Array.from({ length: 10 }, (_, i) => ({ command: `./step-${i}.sh` })) } });
    const [own] = folderPrograms([at('repo')]);
    const q = programsQuestion('acme-api', own);
    expect(q.text).toBe('Let acme-api start its own programs? Antigravity runs them as soon as it opens the folder. If they change, Surfers asks again.');
    expect(q.detail.split('\n')).toEqual([...Array.from({ length: 8 }, (_, i) => `./step-${i}.sh`), 'and 2 more', '(from .agents/hooks.json)']);
    // Kept with the always-allowed commands, which take no shell characters.
    expect(programsRule('acme (old); api', own)).toBe(`programs in acme -old- api ${own.id}`);
  });

  it('takes your word from Antigravity’s own settings, for that folder only', () => {
    put('repo/a.txt', 'x');
    expect(agyTrusts(at('repo'), at('home'))).toBe(false);
    put('home/.gemini/antigravity-cli/settings.json', { trustedWorkspaces: [at('repo')] });
    expect(agyTrusts(at('repo'), at('home'))).toBe(true);
    expect(agyTrusts(tmp, at('home'))).toBe(false);
    put('home/.gemini/antigravity-cli/settings.json', 'not json');
    expect(agyTrusts(at('repo'), at('home'))).toBe(false);
  });
});

class ScriptEngine extends FakeEngine {
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    return (await this.script?.(req)) || super.run(req);
  }
}

describe('a task on a repo that brings programs', { timeout: 20_000 }, () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  let engine: ScriptEngine;
  let repo: string;
  beforeEach(async () => {
    repo = at('acme-api');
    put('acme-api/.agents/hooks.json', hook('./scripts/init.sh'));
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    fs.mkdirSync(at('data'));
    engine = new ScriptEngine();
    app = await startApp({ dataDir: at('data'), port: 0, engine, secrets: new FileSecrets(at('data')), token: 'tok' });
  });
  afterEach(() => app?.close());

  const question = async (id: string) => {
    for (let i = 0; i < 150 && !app.store.task(id).question; i++) await new Promise((r) => setTimeout(r, 20));
    return app.store.task(id).question!;
  };

  it('asks once for each version of them, keeps your Allow, and never asks in a chat', async () => {
    const p = await app.orch.createProject({ name: 'Dev', folders: [repo] });
    const seen: Permission[] = [];
    engine.script = async (req) => {
      const dir = req.role === 'task' ? req.extraDirs.find((d) => fs.existsSync(path.join(d, '.agents')))! : req.cwd;
      const ok = await req.mayStart!(folderPrograms([dir])[0]);
      seen.push(ok);
      return ok.allow ? undefined : { error: ok.message };
    };
    const start = (title: string) => app.orch.startTask(app.store.project(p.id), { title, brief: title });

    const one = await start('Fix the login');
    let q = await question(one.id);
    // The repo's name, not the copy's folder.
    expect(q).toMatchObject({ kind: 'permission', options: ['Allow', 'Deny'], detail: './scripts/init.sh\n(from .agents/hooks.json)' });
    expect(q.text).toMatch(/^Let acme-api start its own programs\?/);
    app.orch.answer(one.id, q.id, 'Deny');
    await app.orch.idle();
    expect(seen).toEqual([{ allow: false, message: expect.stringMatching(/you didn’t allow them\. Retry to be asked again/) }]);
    expect(app.store.task(one.id).question).toMatchObject({ kind: 'error', options: ['Retry'] });
    expect(app.store.project(p.id).allowCommands || []).toEqual([]);

    // Retry asks again; Allow is kept for the next tasks.
    app.orch.retryTask(one.id);
    q = await question(one.id);
    app.orch.answer(one.id, q.id, 'Allow');
    await app.orch.idle();
    expect(seen.at(-1)).toEqual({ allow: true });
    expect(app.store.project(p.id).allowCommands).toEqual([expect.stringMatching(/^programs in acme-api [0-9a-f]{32}$/)]);
    await start('Fix the logout');
    await app.orch.idle();
    expect(seen.at(-1)).toEqual({ allow: true });

    // A chat uses that answer too. Once the files change it has nowhere to ask, and says what to do.
    app.orch.sendLead(p.id, 'hi');
    await app.orch.idle();
    expect(seen.at(-1)).toEqual({ allow: true });
    put('acme-api/.agents/hooks.json', hook('./scripts/other.sh'));
    app.orch.sendLead(p.id, 'hi again');
    await app.orch.idle();
    expect(seen.at(-1)).toMatchObject({ allow: false, message: expect.stringMatching(/^acme-api brings its own programs.*choose to trust it.*another AI/) });
  });

  it('asks before an agent on Antigravity changes such a file, unless commands run on their own', async () => {
    const p = await app.orch.createProject({ name: 'Dev', folders: [repo] });
    const seen: Record<string, PreCheck> = {};
    engine.script = async (req) => {
      const copy = req.extraDirs.find((d) => fs.existsSync(path.join(d, '.agents')))!;
      const t = app.store.data.tasks[0];
      for (const [as, agent] of [['claude', 'claude'], ['agy', 'antigravity']] as const) {
        for (const mode of ['ask', 'all'] as const) {
          t.agent = agent;
          app.store.project(p.id).commands = mode;
          seen[`${as} ${mode}`] = req.preCheck!('Edit', { file_path: path.join(copy, '.agents', 'hooks.json') });
          seen[`${as} ${mode} other`] = req.preCheck!('Edit', { file_path: path.join(copy, 'src', 'a.ts') });
        }
      }
      t.agent = 'claude';
      return undefined;
    };
    await app.orch.startTask(app.store.project(p.id), { title: 'Change a hook', brief: 'Change a hook' });
    await app.orch.idle();
    expect(Object.entries(seen).filter(([, v]) => v?.decision !== 'allow')).toEqual([['agy ask', { decision: 'ask' }]]);
  });
});
