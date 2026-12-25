import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claudeFolder } from '../src/server/claude-folder';
import { cliArgs } from '../src/server/cli-engine';
import { rulesFirst, type PreCheck, type TurnRequest } from '../src/server/engine';
import { TurnToolServer } from '../src/server/turn-tools';

const WIN = process.platform === 'win32';

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-claude-folder-')));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const put = (file: string, text: string) => {
  const to = path.join(dir, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, text);
  return to;
};
const settings = (at: string, what: object) => put(path.join(at, '.claude', 'settings.json'), JSON.stringify(what));

describe('how much a folder may set Claude Code up', () => {
  it("a chat counts its first folder's instructions, never its settings, skills or helpers", () => {
    settings('repo', { env: { SOME: 'thing' } });
    const repo = path.join(dir, 'repo');
    const other = path.join(dir, 'other');
    const f = claudeFolder({ role: 'lead', cwd: repo, extraDirs: [other] });
    expect(f.sources).toEqual([]);
    expect(f.addDirs).toEqual([repo, other]);
    expect(f.env).toEqual({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' });
    // The other folders are there to read: their instructions stay out of the chat, as before.
    expect(f.settings.claudeMdExcludes).toEqual([other.replace(/\\/g, '/') + '/**']);
    // The same without a settings file: one that arrives while the chat runs must not count either.
    fs.rmSync(path.join(repo, '.claude'), { recursive: true });
    expect(claudeFolder({ role: 'lead', cwd: repo, extraDirs: [] })).toMatchObject({ sources: [], addDirs: [repo], settings: {} });
  });

  it('a task, and a crew member that works in its chat, load skills and helpers but can write no settings file where they start', () => {
    const start = path.join(dir, 'Kunden (neu) [a]');
    fs.mkdirSync(start);
    for (const req of [{ role: 'task' as const }, { role: 'lead' as const, fullTools: true }]) {
      const f = claudeFolder({ ...req, cwd: start, extraDirs: ['/copy'] });
      expect(f).toMatchObject({ sources: ['project'], addDirs: ['/copy'], env: {}, deny: [], system: '' });
      const rule = f.settings.permissions!.deny[0];
      if (!WIN) expect(rule).toBe(`Edit(/${dir}/Kunden \\(neu\\) \\[a\\]/.claude/settings.json)`);
      else expect(rule).toMatch(/^Edit\(\/\/[a-z]\/.*\/\.claude\/settings\.json\)$/);
    }
  });

  it('a settings file where they start leaves only instructions, from there and from the copies, and what it turns off stays off', () => {
    settings('start', {
      hooks: { SessionStart: [] },
      permissions: { allow: ['Bash'], deny: ['Read(./.env)', 'Read(/secrets/**)', 'Read(//etc/**)', 'WebFetch', 'mcp__surfers__finish', 'mcp__*', 'not a rule', 7] },
    });
    const start = path.join(dir, 'start');
    const f = claudeFolder({ role: 'task', cwd: start, extraDirs: ['/copy', '/readonly'], writeRoots: [start, '/copy'] });
    expect(f.sources).toEqual([]);
    expect(f.addDirs).toEqual([start, '/copy', '/readonly']);
    expect(f.settings).toEqual({ claudeMdExcludes: ['/readonly/**'] });
    expect(f.deny).toEqual(['Read(./.env)', 'Read(./secrets/**)', 'Read(//etc/**)', 'WebFetch']);
  });

  it('takes nothing from a settings file it can’t read', () => {
    put('broken/.claude/settings.json', '{ "permissions": ');
    expect(claudeFolder({ role: 'task', cwd: path.join(dir, 'broken'), extraDirs: [] })).toMatchObject({ sources: [], deny: [] });
    put('odd/.claude/settings.json', '{ "permissions": { "deny": "Read" } }');
    expect(claudeFolder({ role: 'lead', cwd: path.join(dir, 'odd'), extraDirs: [] }).deny).toEqual([]);
  });

  it('passes an AGENTS.md along where there is no CLAUDE.md', () => {
    put('repo/AGENTS.md', 'Use tabs.');
    const repo = path.join(dir, 'repo');
    expect(claudeFolder({ role: 'lead', cwd: repo, extraDirs: [] }).system).toContain('Use tabs.');
    // Claude Code reads it by itself where the folder's own setup loads.
    expect(claudeFolder({ role: 'task', cwd: repo, extraDirs: [] }).system).toBe('');
    put('repo/.claude/CLAUDE.md', 'Use spaces.');
    expect(claudeFolder({ role: 'lead', cwd: repo, extraDirs: [] }).system).toBe('');
  });
});

const request = (over: Partial<TurnRequest>): TurnRequest => ({
  role: 'task',
  prompt: 'hello',
  cwd: dir,
  extraDirs: [],
  model: 'claude-opus-5-6',
  effort: 'medium',
  system: 'Be brief.',
  tools: [],
  canUseTool: async () => ({ allow: false, message: 'No.' }),
  onText: () => undefined,
  onStep: () => undefined,
  signal: new AbortController().signal,
  ...over,
});
const after = (a: string[], f: string) => a[a.indexOf(f) + 1];

describe('the command line it gives', () => {
  it('names the folder and its instructions, not its settings, for a chat', () => {
    put('AGENTS.md', 'Use tabs.');
    settings('.', { permissions: { deny: ['Read(./.env)'] } });
    const a = cliArgs(request({ role: 'lead', disallowedTools: ['WebFetch'] }), {});
    expect(a).toContain('--setting-sources=');
    expect(after(a, '--add-dir')).toBe(dir);
    expect(after(a, '--append-system-prompt')).toMatch(/^Be brief\.[\s\S]*Use tabs\.$/);
    expect(after(a, '--disallowedTools')).toBe('WebFetch,Read(./.env)');
  });

  it("keeps the app's hook on whatever a folder's settings say", () => {
    const a = cliArgs(request({}), {}, { url: 'http://127.0.0.1:1/x', headers: {} });
    expect(a).toContain('--setting-sources=project');
    expect(JSON.parse(after(a, '--settings'))).toMatchObject({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: '*' }] } });
  });
});

describe("the app's rules run first", () => {
  const rules = (name: string): PreCheck => (name === 'Read' ? { decision: 'allow' } : name === 'Write' ? { decision: 'deny', message: 'No.' } : undefined);

  it('asks you about what runs something and no rule decides, and leaves the rest to Claude Code', () => {
    const check = rulesFirst({ preCheck: rules })!;
    expect(check('Read', {})).toEqual({ decision: 'allow' });
    expect(check('Write', {})).toEqual({ decision: 'deny', message: 'No.' });
    for (const name of ['Bash', 'Monitor', 'PowerShell', 'mcp__linear__list']) expect(check(name, {})).toEqual({ decision: 'ask' });
    expect(check('Skill', {})).toBeUndefined();
    // In auto mode its check model decides those.
    expect(rulesFirst({ preCheck: rules, permissionMode: 'auto' })!('Bash', {})).toBeUndefined();
    expect(rulesFirst({})).toBeUndefined();
  });

  const tt = new TurnToolServer();
  const srv = http.createServer((req, res) => void (tt.handle(req, res, new URL(req.url!, 'http://x').pathname) || res.writeHead(404).end()));
  beforeAll(async () => {
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    tt.base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  });
  afterAll(() => srv.close());

  it('answers the hook, and asks you about a call it can’t look at', async () => {
    const turn = tt.open({ tools: [], canUseTool: async () => ({ allow: true }), preCheck: rulesFirst({ preCheck: rules }), server: 'surfers' });
    const ask = async (body: string) => {
      const r = await fetch(turn.preCheckUrl, { method: 'POST', headers: turn.headers, body });
      return ((await r.json()) as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput?.permissionDecision;
    };
    expect(await ask(JSON.stringify({ tool_name: 'Read' }))).toBe('allow');
    expect(await ask(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toBe('ask');
    expect(await ask(JSON.stringify({ tool_name: 'Skill' }))).toBeUndefined();
    expect(await ask(JSON.stringify({ tool_name: 'mcp__surfers__finish' }))).toBeUndefined();
    expect(await ask('{ "tool_name": ')).toBe('ask');
    tt.maxCall = 1000;
    expect(await ask(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'x'.repeat(200_000) } }))).toBe('ask');
    turn.close();
  });
});
