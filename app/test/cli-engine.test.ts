import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { z } from 'zod';
import { CliEngine, claudeCodeStatus, claudeCodeUpdate, claudeControl, claudeEnv, cliArgs, compareVersions, friendlyError, isShellScriptWithoutShebang, parseInstall, updateClaudeCode } from '../src/server/cli-engine';
import { TurnToolServer } from '../src/server/turn-tools';
import type { TurnRequest } from '../src/server/engine';

// Skipped on Windows for now: about Mac installs (Homebrew, shell-script shims).
const WIN = process.platform === 'win32';

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');

function request(over: Partial<TurnRequest> = {}): TurnRequest & { texts: string[]; asked: string[]; saved: string[] } {
  const texts: string[] = [];
  const asked: string[] = [];
  const saved: string[] = [];
  return {
    role: 'task',
    prompt: 'hello',
    cwd: __dirname,
    extraDirs: [],
    model: 'claude-opus-5-5',
    effort: 'medium',
    system: 'Be brief.',
    tools: [{ name: 'remember', description: 'Save a note', shape: { text: z.string() }, run: async (a) => (saved.push(a.text), 'Saved.') }],
    canUseTool: async (name) => (asked.push(name), { allow: false, message: 'No thanks.' }),
    onText: (t) => texts.push(t),
    onStep: () => undefined,
    signal: new AbortController().signal,
    texts,
    asked,
    saved,
    ...over,
  };
}

describe('cliArgs', () => {
  it('runs Claude Code headless with the app as its tools and permission prompt, and no API key flags', () => {
    const a = cliArgs(request({ sessionId: 's1', extraDirs: ['/a', '/b'], disallowedTools: ['WebFetch'] }), { mcpServers: {} });
    const after = (f: string) => a[a.indexOf(f) + 1];
    expect(after('--output-format')).toBe('stream-json');
    expect(after('--permission-prompt-tool')).toBe('mcp__surfers__approve');
    expect(a).toContain('--setting-sources=project');
    expect(after('--resume')).toBe('s1');
    expect(after('--allowedTools')).toBe('mcp__surfers__remember');
    expect(after('--disallowedTools')).toBe('WebFetch');
    expect(a.filter((x) => x === '--add-dir')).toHaveLength(2);
    expect(a).toContain('--strict-mcp-config');
    expect(a.join(' ')).not.toMatch(/api.?key|bare|oauth|token/i);
  });

  it('allows file reads and edits inside task writeRoots natively to skip HTTP approve hops', () => {
    const a = cliArgs(request({ role: 'task', writeRoots: ['/work/copy', '/scratch/t1'] }), { mcpServers: {} });
    const allowed = a[a.indexOf('--allowedTools') + 1].split(',');
    expect(allowed).toContain('mcp__surfers__remember');
    if (process.platform !== 'win32') {
      expect(allowed).toContain('Edit(//work/copy/**)');
      expect(allowed).toContain('Write(//work/copy/**)');
      expect(allowed).toContain('Read(//scratch/t1/**)');
    }
    const lead = cliArgs(request({ role: 'lead', writeRoots: ['/work/copy'] }), { mcpServers: {} });
    expect(lead[lead.indexOf('--allowedTools') + 1]).toBe('mcp__surfers__remember');
  });

  it('adds the pre-check hook only when asked', () => {
    const plain = JSON.parse(cliArgs(request(), {}).at(-1)!);
    expect(plain).toMatchObject({ showThinkingSummaries: true, attribution: { commit: '', pr: '' } });
    expect(plain.hooks).toBeUndefined();
    const a = cliArgs(request({ permissionMode: 'auto' }), {}, { url: 'http://127.0.0.1:1/surfers-tools/x/pre-check', headers: { 'x-surfers-tools': 's' } });
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('auto');
    expect(JSON.parse(a.at(-1)!).hooks.PreToolUse[0].hooks[0]).toMatchObject({ type: 'http', url: 'http://127.0.0.1:1/surfers-tools/x/pre-check' });
  });
});

describe('claudeEnv', () => {
  it('drops anything that would bill an API key instead of your plan', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
    const env = claudeEnv();
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(Number(env.MCP_TOOL_TIMEOUT)).toBeGreaterThan(60 * 60 * 1000);
    // Claude Code drops a tool call that is silent for 300 seconds unless this is 0: a question must be able to wait.
    expect(env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT).toBe('0');
  });
});

describe('friendlyError', () => {
  it('points to sign-in when Claude Code is signed out', () => {
    expect(friendlyError('Not logged in · Please run /login')).toMatch(/Your Claude sign-in expired/);
    expect(friendlyError('something else broke')).toBe('something else broke');
  });
});

describe('CliEngine with a stand-in claude', () => {
  const tt = new TurnToolServer();
  const srv = http.createServer((req, res) => {
    if (!tt.handle(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    tt.base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => srv.close());
  const engine = new CliEngine(tt, async () => FAKE);

  it("serves the app's tools, asks the app for permission, and never passes an API key", async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const req = request({ prompt: 'remember this', env: { TMPDIR: '/scratch/t1', TMP: '/scratch/t1', TEMP: '/scratch/t1' } });
    const res = await engine.run(req);
    delete process.env.ANTHROPIC_API_KEY;
    expect(res).toEqual({ sessionId: 'fake-session-1' });
    const seen = JSON.parse(req.texts[0]);
    expect(seen.tools).toEqual(['remember', 'approve']);
    expect(seen.saved).toBe('Saved.');
    expect(req.saved).toEqual(['remember this']);
    expect(req.asked).toEqual(['Bash']);
    expect(seen.verdict).toEqual({ behavior: 'deny', message: 'No thanks.' });
    expect(seen.apiKey).toBe(false);
    // The task's scratch folder reaches Claude Code, so its commands put temporary files there.
    expect(seen.tmp).toEqual(['/scratch/t1', '/scratch/t1', '/scratch/t1']);
    expect(tt.size).toBe(0);
  });

  it("keeps the turn's key and MCP secrets off the command line: in files only you can read, removed after the turn", async () => {
    const mcpServers = { grafana: { type: 'http', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer SECRET-MCP-TOKEN' } } };
    const req = request({ prompt: 'remember this', mcpServers: mcpServers as any, permissionMode: 'auto', preCheck: async () => undefined });
    const res = await engine.run(req);
    expect(res).toEqual({ sessionId: 'fake-session-1' });
    const seen = JSON.parse(req.texts[0]);
    // What any account on this Mac could read with ps: no MCP secret, no tools address or key, no settings with the hook's key.
    const line: string = seen.given.join(' ');
    expect(line).not.toContain('SECRET-MCP-TOKEN');
    expect(line).not.toMatch(/x-surfers-tools|surfers-tools\/|mcpServers|PreToolUse/);
    // Claude Code still got them, from the files.
    expect(seen.args.join(' ')).toContain('SECRET-MCP-TOKEN');
    expect(seen.args.join(' ')).toMatch(/x-surfers-tools/);
    const files = Object.values(seen.files) as { path: string; mode: number; dirMode: number }[];
    expect(Object.keys(seen.files).sort()).toEqual(['--append-system-prompt-file', '--mcp-config', '--settings']);
    for (const f of files) {
      if (!WIN) expect([f.mode, f.dirMode]).toEqual([0o600, 0o700]);
      // Gone with the turn.
      expect(fs.existsSync(f.path)).toBe(false);
      expect(fs.existsSync(path.dirname(f.path))).toBe(false);
    }
  });

  it('logs where the first seconds of a turn went (M15)', async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      await engine.run(request());
    } finally {
      console.log = log;
    }
    expect(lines.find((l) => l.startsWith('Turn timing: cli '))).toMatch(/spawned \d+ ms/);
  });

  it('resumes the session it was given', async () => {
    const res = await engine.run(request({ sessionId: 'earlier' }));
    expect(res.sessionId).toBe('earlier');
  });

  it("starts a new session from the app's recap when Claude Code no longer has the earlier one", async () => {
    const req = request({ sessionId: 'lost-session', fallback: '[Recap of the earlier session]\n\n', prompt: 'remember the rest' });
    const res = await engine.run(req);
    expect(res).toEqual({ sessionId: 'fake-session-1' });
    expect(req.saved).toEqual(['[Recap of the earlier session]\n\nremember the rest']);
  });

  it('says to sign in when Claude Code is signed out', async () => {
    process.env.FAKE_SIGNED_OUT = '1';
    const res = await engine.run(request());
    delete process.env.FAKE_SIGNED_OUT;
    expect(res).toMatchObject({ error: expect.stringMatching(/Your Claude sign-in expired/), signIn: true });
  });

  it('flags an expired sign-in and leaves Claude Code\'s "OAuth token has expired" out of the chat', async () => {
    process.env.FAKE_OAUTH_EXPIRED = '1';
    const req = request();
    const res = await engine.run(req);
    delete process.env.FAKE_OAUTH_EXPIRED;
    expect(res).toMatchObject({ error: expect.stringMatching(/Your Claude sign-in expired/), signIn: true });
    expect(req.texts.join('')).not.toMatch(/OAuth token/);
  });

  it("passes on limit events and leaves Claude Code's limit notice out of the chat", async () => {
    process.env.FAKE_LIMIT = '1';
    const infos: any[] = [];
    const req = request({ onRateLimit: (i) => infos.push(i) });
    const res = await engine.run(req);
    delete process.env.FAKE_LIMIT;
    expect(infos[0]).toMatchObject({ status: 'rejected', rateLimitType: 'five_hour' });
    expect(req.texts).toEqual([]);
    expect(res.error).toBeTruthy();
  });

  it("says so when Claude Code isn't installed", async () => {
    const res = await new CliEngine(tt, async () => undefined).run(request());
    expect(res.error).toMatch(/isn't installed/);
  });

  it('refuses tool calls without the per-launch secret', async () => {
    const t = tt.open({ tools: [], canUseTool: async () => ({ allow: true }), server: 'surfers' });
    const r = await fetch(t.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    t.close();
    expect(r.status).toBe(401);
  });

  it('reuses a warm process across turns of the same session, swaps tool handlers, recycles on config changes, and cleans up on close', async () => {
    const warmEngine = new CliEngine(tt, async () => FAKE, undefined, { max: 2, idleMs: 60_000 });
    try {
      const r1 = request({ prompt: 'turn one', env: { FAKE_MULTI: '1' } });
      const res1 = await warmEngine.run(r1);
      expect(res1).toEqual({ sessionId: 'fake-session-1' });
      const seen1 = JSON.parse(r1.texts[0]);
      expect(seen1.turn).toBe(1);
      expect(r1.saved).toEqual(['turn one']);
      expect(warmEngine.poolSize).toBe(1);

      // Second turn on the same session reuses the exact same warm process and invokes the new turn's tool handlers.
      const r2 = request({ sessionId: 'fake-session-1', prompt: 'turn two', env: { FAKE_MULTI: '1' } });
      const res2 = await warmEngine.run(r2);
      expect(res2).toEqual({ sessionId: 'fake-session-1' });
      const seen2 = JSON.parse(r2.texts[0]);
      expect(seen2.pid).toBe(seen1.pid);
      expect(seen2.turn).toBe(2);
      expect(r2.saved).toEqual(['turn two']);
      expect(r1.saved).toEqual(['turn one']);

      // Changing a launch option (effort) recycles the slot with a fresh process.
      const r3 = request({ sessionId: 'fake-session-1', effort: 'high', prompt: 'turn three', env: { FAKE_MULTI: '1' } });
      const res3 = await warmEngine.run(r3);
      expect(res3).toEqual({ sessionId: 'fake-session-1' });
      const seen3 = JSON.parse(r3.texts[0]);
      expect(seen3.pid).not.toBe(seen1.pid);
      expect(seen3.turn).toBe(1);
      expect(warmEngine.poolSize).toBe(1);

      // LRU eviction respects the pool max (2).
      await warmEngine.run(request({ sessionId: 'sess-b', prompt: 'b', env: { FAKE_MULTI: '1' } }));
      await warmEngine.run(request({ sessionId: 'sess-c', prompt: 'c', env: { FAKE_MULTI: '1' } }));
      expect(warmEngine.poolSize).toBe(2);
      warmEngine.release('sess-c');
      warmEngine.release('another');
      expect(warmEngine.poolSize).toBe(1);
      await warmEngine.run(request({ sessionId: 'sess-d', prompt: 'd', oneOff: true, env: { FAKE_MULTI: '1' } }));
      expect(warmEngine.poolSize).toBe(1);
    } finally {
      warmEngine.close();
    }
    expect(warmEngine.poolSize).toBe(0);
    expect(tt.size).toBe(0);
  });

  it('evicts idle warm slots after idleMs and falls back cleanly if a warm process exits early', async () => {
    const shortEngine = new CliEngine(tt, async () => FAKE, undefined, { max: 2, idleMs: 120 });
    try {
      const r1 = request({ sessionId: 'idle-sess', prompt: 'hi', env: { FAKE_MULTI: '1' } });
      await shortEngine.run(r1);
      expect(shortEngine.poolSize).toBe(1);
      await new Promise((r) => setTimeout(r, 200));
      expect(shortEngine.poolSize).toBe(0);
      expect(tt.size).toBe(0);

      // Single-turn binary (no FAKE_MULTI): exits right after turn 1, so turn 2 falls back transparently to a cold spawn.
      const r2 = request({ sessionId: 'one-shot', prompt: 'first' });
      expect(await shortEngine.run(r2)).toEqual({ sessionId: 'one-shot' });
      const r3 = request({ sessionId: 'one-shot', prompt: 'second' });
      expect(await shortEngine.run(r3)).toEqual({ sessionId: 'one-shot' });
      expect(r3.saved).toEqual(['second']);
    } finally {
      shortEngine.close();
    }
  });
});

describe('claudeCodeStatus', () => {
  it('reports version and sign-in from claude itself', async () => {
    expect(await claudeCodeStatus(async () => FAKE)).toEqual({ path: FAKE, version: '9.9.9', signedIn: true });
    expect(await claudeCodeStatus(async () => undefined)).toEqual({ signedIn: false });
  });
});

describe('Claude Code updates', () => {
  it('compares versions by number', () => {
    expect(compareVersions('2.1.330', '2.1.327')).toBeGreaterThan(0);
    expect(compareVersions('2.1.9', '2.1.10')).toBeLessThan(0);
    expect(compareVersions('2.1.0', '2.1')).toBe(0);
  });

  it('tells how Claude Code was installed', () => {
    expect(parseInstall('Running: native (2.1.327)\nAuto-update channel: latest', '/Users/x/.local/share/claude/versions/2.1.327')).toEqual({ install: 'native', channel: 'latest' });
    expect(parseInstall('Running: npm-global (2.1.1)\nAuto-update channel: stable', '/usr/local/lib/node_modules/x')).toEqual({ install: 'npm', channel: 'stable' });
    expect(parseInstall('', '/opt/homebrew/Caskroom/claude-code@latest/2.1.3/claude')).toEqual({ install: 'homebrew', channel: 'latest', cask: 'claude-code@latest' });
    expect(parseInstall('', '/opt/homebrew/Caskroom/claude-code/2.1.3/claude')).toMatchObject({ install: 'homebrew', channel: 'stable' });
    expect(parseInstall('something else', '/somewhere/claude')).toMatchObject({ install: 'unknown' });
  });

  it('offers the newest version on your channel', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ latest: '10.0.0', stable: '9.9.10' }))) as typeof fetch;
    const u = await claudeCodeUpdate({ find: async () => FAKE, fetchFn, fresh: true });
    expect(u).toEqual({ current: '9.9.9', latest: '9.9.10', newest: '10.0.0', channel: 'stable', install: 'native', available: true, canUpdate: true });
  });

  it("asks Anthropic's own release address for its installer, with no saved copy on the way", async () => {
    const seen: [string, string | null][] = [];
    const fetchFn = (async (u: string, o?: RequestInit) => {
      seen.push([String(u), new Headers(o?.headers).get('cache-control')]);
      return new Response(String(u).endsWith('/stable') ? '9.9.11\n' : String(u).endsWith('/latest') ? '10.0.1\n' : JSON.stringify({ stable: '9.9.10', latest: '10.0.0' }));
    }) as typeof fetch;
    expect(await claudeCodeUpdate({ find: async () => FAKE, fetchFn, fresh: true })).toMatchObject({ latest: '9.9.11', newest: '10.0.1', available: true });
    expect(seen.map((s) => s[0])).toEqual(['https://downloads.claude.ai/claude-code-releases/stable', 'https://downloads.claude.ai/claude-code-releases/latest']);
    expect(seen.every((s) => s[1] === 'no-cache')).toBe(true);
  });

  it.skipIf(WIN)("offers a Homebrew install the cask's version, not npm's newer one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cask-'));
    const bin = path.join(dir, 'Caskroom', 'claude-code', '2.1.330', 'claude');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; fi\n', { mode: 0o755 });
    const seen: string[] = [];
    const fetchFn = (async (u: string) => {
      seen.push(String(u));
      if (String(u).startsWith('https://downloads.claude.ai/')) return new Response('2.1.334');
      return new Response(JSON.stringify(String(u).includes('formulae.brew.sh') ? { version: '2.1.330' } : { stable: '2.1.331', latest: '2.1.334' }));
    }) as unknown as typeof fetch;
    const u = await claudeCodeUpdate({ find: async () => bin, fetchFn, fresh: true });
    expect(seen[0]).toBe('https://formulae.brew.sh/api/cask/claude-code.json');
    expect(u).toMatchObject({ current: '2.1.330', latest: '2.1.330', install: 'homebrew', channel: 'stable', available: false, newest: '2.1.334' });
    // Homebrew's API down: npm's newer version isn't offered, since brew may not have it yet.
    const down = (async (u: string) => (String(u).includes('formulae.brew.sh') ? new Response('', { status: 500 }) : new Response(JSON.stringify({ stable: '2.1.331' })))) as unknown as typeof fetch;
    expect(await claudeCodeUpdate({ find: async () => bin, fetchFn: down, fresh: true })).toMatchObject({ latest: undefined, available: false, error: expect.stringContaining('Homebrew') });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(WIN)("doesn't call it updated when the version didn't change", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-same-'));
    const bin = path.join(dir, 'claude');
    fs.writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; elif [ "$1" = "doctor" ]; then echo "Running: native (2.1.330)"; fi\nexit 0\n', { mode: 0o755 });
    const res = await updateClaudeCode(async () => bin, { retryDelayMs: 0 });
    expect(res.version).toBeUndefined();
    expect(res.error).toMatch(/Still on 2\.1\.330/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("says so when the check can't reach the registry", async () => {
    const fetchFn = (async () => new Response('', { status: 503 })) as typeof fetch;
    const u = await claudeCodeUpdate({ find: async () => FAKE, fetchFn, fresh: true });
    expect(u.available).toBe(false);
    expect(u.error).toMatch(/503/);
  });
});

describe('ENOEXEC resilience after Claude Code update', () => {
  // Linux runs a file the system can't start as a shell script instead of refusing it, so there is no ENOEXEC to see.
  const refuses = it.skipIf(process.platform === 'linux');
  const macRefuses = it.skipIf(process.platform !== 'darwin');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-enoexec-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  macRefuses('does not throw on a broken/empty binary (ENOEXEC) and returns a clear broken status', async () => {
    const broken = path.join(dir, 'claude-empty');
    fs.writeFileSync(broken, '', { mode: 0o755 });
    const st = await claudeCodeStatus(async () => broken, { retryDelayMs: 0 });
    expect(st.signedIn).toBe(false);
    expect(st.broken).toBe(true);
    expect(st.path).toBe(broken);
    expect(st.error).toMatch(/couldn't start/i);
    expect(st.error).not.toMatch(/ENOEXEC/);
  });

  it.skipIf(WIN)('runs a shell script shim that is missing a #! shebang via /bin/sh', async () => {
    const shim = path.join(dir, 'claude-shim');
    fs.writeFileSync(
      shim,
      'if [ "$1" = "--version" ]; then echo "2.9.0 (Claude Code)"; elif [ "$1" = "auth" ]; then echo \'{"loggedIn":true}\'; fi\n',
      { mode: 0o755 },
    );
    expect(isShellScriptWithoutShebang(shim)).toBe(true);
    const st = await claudeCodeStatus(async () => shim, { retryDelayMs: 0 });
    expect(st).toEqual({ path: shim, version: '2.9.0', signedIn: true });
  });

  refuses('retries with a fresh path when a transient ENOEXEC happens mid-update', async () => {
    const broken = path.join(dir, 'claude-mid-update');
    fs.writeFileSync(broken, Buffer.from([0x00, 0x01, 0x02, 0x03]), { mode: 0o755 });
    let calls = 0;
    const find = async () => (++calls === 1 ? broken : FAKE);
    const st = await claudeCodeStatus(find, { retryDelayMs: 1 });
    expect(st).toEqual({ path: FAKE, version: '9.9.9', signedIn: true });
  });

  it.skipIf(WIN)('resolves the claude binary path fresh after updateClaudeCode runs', async () => {
    const oldBin = path.join(dir, 'claude-old');
    const newBin = path.join(dir, 'claude-new');
    let updated = false;
    fs.writeFileSync(
      oldBin,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)";
elif [ "$1" = "doctor" ]; then echo "Running: native (2.1.0)";
elif [ "$1" = "update" ]; then
  # Simulate the old binary being truncated/replaced while a new path takes over.
  : > "${oldBin}"
  exit 0
fi
`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      newBin,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.2.0 (Claude Code)"; fi
`,
      { mode: 0o755 },
    );
    let findCalls = 0;
    const find = async () => {
      findCalls++;
      if (findCalls === 1) return oldBin;
      updated = true;
      return newBin;
    };
    const res = await updateClaudeCode(find, { retryDelayMs: 0 });
    expect(updated).toBe(true);
    expect(res).toEqual({ version: '2.2.0' });
  });

  macRefuses('returns a clear error instead of raw ENOEXEC from CliEngine and claudeControl without leaking turn tools', async () => {
    const broken = path.join(dir, 'claude-corrupt');
    fs.writeFileSync(broken, Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef]), { mode: 0o755 });
    const tt = new TurnToolServer();
    tt.base = 'http://127.0.0.1:1';
    const res = await new CliEngine(tt, async () => broken).run(request());
    expect(res.error).toMatch(/couldn't start/i);
    expect(res.error).not.toMatch(/ENOEXEC/);
    expect(tt.size).toBe(0);
    await expect(claudeControl(broken, path.join(dir, 'ctrl'), { subtype: 'initialize' })).rejects.toThrow(/couldn't start/i);
  });
});
