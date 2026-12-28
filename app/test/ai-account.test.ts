import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { accountLine, claudeAccount, codexAccount, grokAccount, sameAccount, signInAgainWords, signOutWords, workingOn } from '../src/shared/ai-account';
import { MainAgents } from '../src/server/agents';
import { claudeCodeStatus, claudeSignOut } from '../src/server/cli-engine';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

describe('who an AI is signed in with', () => {
  it('reads Claude Code, Codex and Grok Build', () => {
    expect(claudeAccount({ loggedIn: true, email: 'sam@example.com', orgName: 'Example Studio', subscriptionType: 'team' })).toEqual({ email: 'sam@example.com', org: 'Example Studio', plan: 'Team plan' });
    expect(claudeAccount({ loggedIn: true, email: 'sam@example.com', orgName: "sam@example.com's Organization", subscriptionType: 'max' })).toEqual({ email: 'sam@example.com', org: 'Personal', plan: 'Max plan' });
    expect(codexAccount({ account: { type: 'chatgpt', email: 'sam@example.com', planType: 'self_serve_business_prolite', workspaceName: 'Northwind' } })).toEqual({ email: 'sam@example.com', org: 'Northwind', plan: 'Business plan' });
    expect(codexAccount({ account: { type: 'chatgpt', email: 'sam@example.com', planType: 'unknown', workspaceName: null } })).toEqual({ email: 'sam@example.com' });
    expect(grokAccount('✓ Logged in as sam@example.com\n')).toEqual({ email: 'sam@example.com' });
  });

  it('says nothing when the program doesn’t (older versions, signed out, an API key)', () => {
    expect(claudeAccount({ loggedIn: true, authMethod: 'claude.ai' })).toBeUndefined();
    expect(claudeAccount({ loggedIn: false, email: 'sam@example.com' })).toBeUndefined();
    expect(codexAccount({ account: { type: 'apiKey' } })).toBeUndefined();
    expect(codexAccount({ account: null })).toBeUndefined();
    expect(grokAccount('Not logged in')).toBeUndefined();
    expect(accountLine(undefined)).toBe('');
  });

  it('tells another organization on the same email apart, and a plan change isn’t another account', () => {
    const a = { email: 'sam@example.com', org: 'Example Studio', plan: 'Team plan' };
    expect(sameAccount(a, { ...a, org: 'Northwind' })).toBe(false);
    expect(sameAccount(a, { ...a, plan: 'Enterprise plan' })).toBe(true);
  });
});

describe('what the questions say', () => {
  const snap = {
    projects: [{ id: 'p1', leadBusy: true }, { id: 'p2', agent: 'codex' as const, leadBusy: false }],
    tasks: [{ projectId: 'p1', busy: true }, { projectId: 'p1', agent: 'codex' as const, busy: true }, { projectId: 'p2', busy: true }, { projectId: 'p1', busy: false }],
  };
  it('counts what is working on that AI now', () => {
    expect(workingOn(snap, 'claude')).toEqual({ tasks: 1, chats: 1 });
    expect(workingOn(snap, 'codex')).toEqual({ tasks: 2, chats: 0 });
    expect(workingOn(snap, 'grok')).toEqual({ tasks: 0, chats: 0 });
  });
  it('warns about running work first, and says what happens in the terminal', () => {
    const w = signOutWords('claude', { tasks: 2, chats: 1 });
    expect(w.lines[0]).toBe('2 tasks and 1 chat are working on Claude now and may stop partway. Sign in again to continue them.');
    expect(w.lines.at(-1)).toBe('This also signs you out of Claude Code in the terminal.');
    const quiet = signOutWords('codex', { tasks: 0, chats: 0 });
    expect(quiet.lines.join(' ')).not.toMatch(/working on/);
    expect(quiet.lines.at(-1)).toMatch(/isn’t affected/);
  });
  it('says to check the organization in the browser, where the AI has one', () => {
    expect(signInAgainWords('claude', { tasks: 0, chats: 0 }, { terminal: 'Terminal' }).lines[0]).toMatch(/check the account and organization/);
    expect(signInAgainWords('codex', { tasks: 0, chats: 0 }, { terminal: 'Terminal' }).lines[0]).toMatch(/^Your browser opens.*account and workspace/);
    expect(signInAgainWords('grok', { tasks: 0, chats: 0 }, { terminal: 'Terminal' }).lines[0]).toMatch(/check the account on the page/);
    expect(signInAgainWords('antigravity', { tasks: 0, chats: 0 }, { terminal: 'Terminal' }).lines[1]).toMatch(/signed out first/);
  });
});

describe('signing Claude Code in again while it is signed in', () => {
  let dir: string;
  let ended: string;
  let account: { email: string; org: string; plan: string } | undefined;
  let connections: string[];
  let switched: string[];
  let agents: MainAgents;
  const old = { email: 'sam@example.com', org: 'Example Studio', plan: 'Team plan' };
  const next = { ...old, org: 'Northwind' };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-account-'));
    ended = path.join(dir, 'ended');
    account = old;
    connections = [];
    switched = [];
    agents = new MainAgents({
      store: { data: {}, changed() {} } as any,
      secrets: { get: async () => undefined } as any,
      openai: {} as any,
      terminal: async () => undefined,
      find: async () => undefined,
      claude: async () => ({ ready: !!account, plan: !!account, key: false, line: account ? 'Connected · x' : 'Not connected · sign in to Claude Code', tone: account ? 'ok' : 'need', account }),
      claudeSignIn: async () => ended,
      claudeSignOut: async () => void (account = undefined),
      claudeModels: { ask: async () => ({ list: [{ id: 'm', label: 'M', efforts: [] }] as any }) },
      onConnection: (_a, via) => connections.push(via),
      onAccount: (a) => switched.push(a),
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('waits for the window to end, not for the old sign-in, then shows the new organization', async () => {
    expect(await agents.one('claude')).toMatchObject({ line: 'Connected · sam@example.com · Example Studio · Team plan', account: old });
    await agents.signInAgain('claude');
    expect(await agents.one('claude')).toMatchObject({ waiting: 'sign-in', ready: true, tone: 'work' });
    expect(await agents.one('claude')).toMatchObject({ waiting: 'sign-in' });
    account = next;
    fs.writeFileSync(ended, '0\n');
    const v = await agents.one('claude');
    expect(v.waiting).toBeUndefined();
    expect(v.account).toEqual(next);
    expect(switched).toEqual(['claude']);
    expect(fs.existsSync(ended)).toBe(false);
  });

  it('keeps the sign-in it had when the window is closed partway or you cancel', async () => {
    await agents.one('claude');
    await agents.signInAgain('claude');
    fs.writeFileSync(ended, '1\n');
    expect(await agents.one('claude')).toMatchObject({ ready: true, account: old });
    await agents.signInAgain('claude');
    expect(agents.cancelSignIn('claude')).toBe(true);
    const v = await agents.one('claude');
    expect(v).toMatchObject({ ready: true, account: old });
    expect(v.waiting).toBeUndefined();
    expect(switched).toEqual([]);
  });

  it('reads as signed out, not as an expired sign-in, also when work that was running fails', async () => {
    await agents.one('claude');
    await agents.signOut('claude');
    expect(await agents.one('claude')).toMatchObject({ ready: false });
    agents.signInFailed('claude');
    expect((await agents.one('claude')).expired).toBeUndefined();
    // Signed in again later and then lost by itself: that one did expire.
    account = old;
    (agents as any).outAt.set('claude', Date.now() - 120_000);
    await agents.one('claude');
    account = undefined;
    expect((await agents.one('claude')).expired).toBe('plan');
  });
});

describe('Claude Code’s own sign-out', () => {
  const bin = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-logout-'));
    process.env.FAKE_AUTH_FILE = path.join(dir, 'auth.json');
    fs.writeFileSync(process.env.FAKE_AUTH_FILE, JSON.stringify({ loggedIn: true, email: 'sam@example.com', orgName: 'Example Studio', subscriptionType: 'team' }));
  });
  afterEach(() => {
    delete process.env.FAKE_AUTH_FILE;
    delete process.env.FAKE_LOGOUT;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('signs out, and says why when it can’t', async () => {
    expect(await claudeCodeStatus(async () => bin)).toMatchObject({ signedIn: true, account: { org: 'Example Studio' } });
    process.env.FAKE_LOGOUT = 'fail';
    await expect(claudeSignOut(bin)).rejects.toThrow('Claude Code couldn’t sign out. Keychain is locked');
    delete process.env.FAKE_LOGOUT;
    await claudeSignOut(bin);
    expect(await claudeCodeStatus(async () => bin)).toMatchObject({ signedIn: false });
  });
});

describe('over the API', { timeout: 20_000 }, () => {
  it('shows the account, changes organization, cancels without signing out, and signs out', async () => {
    // The browser takes its time while the test cancels, however slow the machine is, and is quick once it should finish.
    process.env.SURFERS_FAKE_SIGNIN_MS = '60000';
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-account-api-'));
    const app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    const api = async (method: string, p: string, body?: unknown): Promise<any> => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    const of = (v: any, id = 'claude') => v.agents.find((a: any) => a.id === id);
    const settled = async (id = 'claude') => {
      for (let i = 0; i < 60; i++) {
        const a = of(await api('GET', '/api/agents'), id);
        if (!a.waiting) return a;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('still waiting');
    };
    try {
      await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
      const first = of(await api('GET', '/api/agents'));
      expect(first.line).toBe('Connected · sam@example.com · Example Studio · Team plan');
      // Cancel while it waits, and once more when nothing does: still signed in as before.
      expect(of(await api('POST', '/api/agents/claude/sign-in-again'))).toMatchObject({ waiting: 'sign-in', ready: true });
      expect(of(await api('DELETE', '/api/agents/claude/sign-in'))).toMatchObject({ ready: true, account: first.account });
      expect(of(await api('DELETE', '/api/agents/claude/sign-in'))).toMatchObject({ ready: true, account: first.account });
      process.env.SURFERS_FAKE_SIGNIN_MS = '150';
      await api('POST', '/api/agents/claude/sign-in-again');
      expect((await settled()).account.org).toBe('Northwind');
      expect(of(await api('POST', '/api/agents/claude/sign-out'))).toMatchObject({ ready: false, plan: false, line: 'Not connected · sign in to Claude Code' });
      // ChatGPT: the same, through the browser.
      await api('POST', '/api/agents/codex/sign-in');
      expect((await settled('codex')).account.org).toBe('Example Studio');
      await api('POST', '/api/agents/codex/sign-in-again');
      expect((await settled('codex')).account.org).toBe('Northwind');
      expect(of(await api('POST', '/api/agents/codex/sign-out'), 'codex').plan).toBe(false);
    } finally {
      delete process.env.SURFERS_FAKE_SIGNIN_MS;
      await app.close();
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});
