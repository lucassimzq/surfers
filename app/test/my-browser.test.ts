import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { Desktop } from '../src/server/desktop';
import { cdpKey } from '../src/server/sandbox-page';
import { computerRules, type ComputerTarget } from '../src/server/computer-tools';
import { MacBrowser } from '../src/server/mac-browser';
import { siteOf, siteAllowed, MY_BROWSER_KEY } from '../src/shared/my-browser';
import type { ComputerAction } from '../src/server/sandboxes';

/* My browser (experimental): Chrome on the owner's Mac with their sign-ins. Crew ask before each new site. */

describe('siteOf', () => {
  it('names the site the way the owner would', () => {
    expect(siteOf('https://www.linkedin.com/jobs/view/1')).toBe('linkedin.com');
    expect(siteOf('https://mail.google.com/mail/u/0')).toBe('google.com');
    expect(siteOf('https://www.seek.co.nz/jobs')).toBe('seek.co.nz');
    expect(siteOf('https://www.bbc.co.uk/')).toBe('bbc.co.uk');
    expect(siteOf('https://github.com/x/y')).toBe('github.com');
    expect(siteOf('http://localhost:3000/')).toBe('localhost');
    expect(siteOf('http://127.0.0.1:5173/')).toBe('127.0.0.1');
  });
  it('is empty for pages that are no site', () => {
    expect(siteOf('about:blank')).toBe('');
    expect(siteOf('chrome://newtab/')).toBe('');
    expect(siteOf('file:///Users/x/cv.pdf')).toBe('');
    expect(siteOf('data:text/html,hi')).toBe('');
    expect(siteOf('not a url')).toBe('');
  });
  it('allows no-site pages and listed sites only', () => {
    expect(siteAllowed('', undefined)).toBe(true);
    expect(siteAllowed('github.com', ['github.com'])).toBe(true);
    expect(siteAllowed('linkedin.com', ['github.com'])).toBe(false);
  });
});

describe('cdpKey', () => {
  it('turns xdotool names into DevTools key events', () => {
    expect(cdpKey('Return')).toMatchObject({ key: 'Enter', vk: 13, text: '\r', modifiers: 0 });
    expect(cdpKey('BackSpace')).toMatchObject({ key: 'Backspace', vk: 8 });
    expect(cdpKey('Page_Down')).toMatchObject({ key: 'PageDown', vk: 34 });
    expect(cdpKey('shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 8 });
    expect(cdpKey('F5')).toMatchObject({ key: 'F5', vk: 116 });
    expect(cdpKey('x')).toMatchObject({ key: 'x', code: 'KeyX', text: 'x' });
  });
  it('carries editing shortcuts as editor commands, without typing the letter', () => {
    const k = cdpKey('ctrl+a')!;
    expect(k).toMatchObject({ modifiers: 2, commands: ['selectAll'] });
    expect(k.text).toBeUndefined();
    expect(cdpKey('super+v')).toMatchObject({ modifiers: 4, commands: ['paste'] });
  });
  it('refuses what it does not know', () => {
    expect(cdpKey('hyper+x')).toBeNull();
    expect(cdpKey('Launch_Rockets')).toBeNull();
  });
});

describe('Desktop with browser hooks', () => {
  function fake() {
    const calls: string[] = [];
    const d = new Desktop({
      run: async () => {
        throw new Error('no xdotool here');
      },
      bytes: async () => Buffer.alloc(0),
      page: async () => null,
      openUrl: async () => undefined,
      shotFile: '',
      click: async (x, y, b, dbl) => void calls.push(`click ${x},${y} ${b}${dbl ? ' double' : ''}`),
      key: async (k) => void calls.push('keys ' + k.join(' ')),
      type: async (t) => void calls.push('type ' + t),
      scroll: async (x, y, dir, c) => void calls.push(`wheel ${x},${y} ${dir} ${c}`),
      shot: async () => Buffer.from('still'),
    });
    return { d, calls };
  }
  it('clicks, presses and types through the browser, never xdotool', async () => {
    const { d, calls } = fake();
    await d.act({ action: 'click', x: 10, y: 20, button: 'right' } as ComputerAction);
    await d.act({ action: 'key', keys: 'ctrl+a Return' } as ComputerAction);
    await d.act({ action: 'type', text: 'hi\nthere' } as ComputerAction);
    await d.act({ action: 'scroll', x: 5, y: 6, direction: 'up', distance: 'small' } as ComputerAction);
    expect(calls).toEqual(['click 10,20 right', 'keys ctrl+a Return', 'type hi\nthere', expect.stringMatching(/^wheel 5,6 up \d+$/)]);
  });
});

describe('rules', () => {
  it('tells crew they act as the owner and must ask before final steps', () => {
    const r = computerRules('My browser', 'task', { myBrowser: true });
    expect(r).toMatch(/owner's own Mac/);
    expect(r).toMatch(/Before anything final/);
    expect(r).toMatch(/computer_handoff/);
    expect(r).not.toMatch(/Linux desktop/);
    expect(computerRules('Linux 1', 'task')).toMatch(/Linux desktop/);
  });
});

describe('MacBrowser without a browser', () => {
  it('says there is no browser instead of failing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mb-'));
    const b = new MacBrowser(dir, () => {}, () => null);
    const v = await b.view();
    expect(v).toMatchObject({ id: 'browser', location: 'mac', state: 'offline' });
    expect(v.step).toMatch(/No Chromium browser/);
    await expect(b.start()).rejects.toThrow(/needs a Chromium browser/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/* ---------- asking before each new site, in a real task on the fake engine ---------- */

class ScriptEngine extends FakeEngine {
  task?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    const r = req.role === 'task' && this.task ? await this.task(req) : undefined;
    return r || super.run(req);
  }
}

let tmp: string;
let engine: ScriptEngine;
let app: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mybrowser-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ScriptEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${app.port}${url}`, { method, headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j as Record<string, any> };
};

/** A crew member on My browser, with a stand-in browser that records what it was asked to do. */
async function setup() {
  const did: ComputerAction[] = [];
  let at = 'about:blank';
  app.orch.computerFor = async (p) =>
    p.computer === MY_BROWSER_KEY
      ? ({
          label: 'My browser',
          key: MY_BROWSER_KEY,
          myBrowser: true,
          currentUrl: async () => at,
          act: async (a) => {
            did.push(a);
            if (a.action === 'open_url') at = (a as { url: string }).url;
            return { text: 'ok' };
          },
        } satisfies ComputerTarget)
      : null;
  const p = await app.orch.createProject({ name: 'Job Applier', kind: 'bot', job: 'Apply to jobs' } as never);
  return { p, did, goTo: (url: string) => void (at = url) };
}

const tool = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
const waitFor = async (fn: () => unknown, ms = 3000) => {
  for (let t = 0; t < ms; t += 20) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out');
};

describe('My browser in tasks', () => {
  it('is off until turned on, and only then can a crew member pick it', async () => {
    const { p } = await setup();
    expect((await api('GET', '/api/computers')).body.mac).toBeUndefined();
    expect((await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY })).status).toBe(400);
    await api('PATCH', '/api/settings', { myBrowser: true });
    expect((await api('GET', '/api/computers')).body.mac).toMatchObject({ id: 'browser', name: 'My browser', location: 'mac' });
    expect((await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY })).status).toBe(200);
    // Turning it off takes it away from crew.
    await api('PATCH', '/api/settings', { myBrowser: false });
    expect(app.store.project(p.id)!.computer).toBeUndefined();
  });

  it('asks before a new site, remembers Allow, and stops on No', async () => {
    const { p, did } = await setup();
    await api('PATCH', '/api/settings', { myBrowser: true });
    await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY });
    const said: string[] = [];
    engine.task = async (req) => {
      if (!req.tools.some((x) => x.name === 'computer_open_url')) return undefined;
      expect(req.system).toMatch(/My browser/);
      const r1 = await tool(req, 'computer_open_url').run({ url: 'https://www.linkedin.com/jobs/1' });
      said.push(typeof r1 === 'string' ? r1 : r1.text);
      // Allowed now: the same site again goes straight through.
      const r2 = await tool(req, 'computer_read_page').run({});
      said.push(typeof r2 === 'string' ? r2 : r2.text);
      const r3 = await tool(req, 'computer_open_url').run({ url: 'https://shop.example.com/' });
      said.push(typeof r3 === 'string' ? r3 : r3.text);
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id)!, { title: 'Apply to Xero', brief: 'Apply to the Xero role on LinkedIn' });
    await waitFor(() => app.store.task(t.id)?.question);
    const q1 = app.store.task(t.id)!.question!;
    expect(q1.text).toMatch(/Use linkedin\.com in My browser\?/);
    expect(q1.text).toMatch(/Apply to Xero/);
    expect(q1.options).toEqual(['Allow linkedin.com', 'Just this task', 'No']);
    expect(did).toEqual([]);
    app.orch.answer(t.id, q1.id, 'Allow linkedin.com');
    await waitFor(() => app.store.task(t.id)?.question && app.store.task(t.id)!.question!.id !== q1.id);
    const q2 = app.store.task(t.id)!.question!;
    expect(q2.text).toMatch(/Use example\.com/);
    app.orch.answer(t.id, q2.id, 'No');
    await app.orch.idle();
    expect(app.store.project(p.id)!.browserSites).toEqual(['linkedin.com']);
    expect(did.map((a) => a.action)).toEqual(['open_url', 'read_page']);
    expect(said[2]).toMatch(/said no to example\.com/);
  });

  it('lets the owner allow a site for one task only', async () => {
    const { p, did } = await setup();
    await api('PATCH', '/api/settings', { myBrowser: true });
    await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY });
    engine.task = async (req) => {
      if (!req.tools.some((x) => x.name === 'computer_open_url')) return undefined;
      await tool(req, 'computer_open_url').run({ url: 'https://github.com/' });
      await tool(req, 'computer_click').run({ x: 1, y: 1 });
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id)!, { title: 'Star a repo', brief: 'Star it' });
    await waitFor(() => app.store.task(t.id)?.question);
    app.orch.answer(t.id, app.store.task(t.id)!.question!.id, 'Just this task');
    await app.orch.idle();
    expect(did.map((a) => a.action)).toEqual(['open_url', 'click']);
    expect(app.store.project(p.id)!.browserSites).toBeUndefined();
  });

  it('asks about the page it is on, not only where it opens', async () => {
    const { p, did, goTo } = await setup();
    await api('PATCH', '/api/settings', { myBrowser: true });
    await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY, browserSites: ['github.com'] });
    // A link took it to another site.
    goTo('https://evil.example.org/');
    engine.task = async (req) => {
      if (!req.tools.some((x) => x.name === 'computer_read_page')) return undefined;
      await tool(req, 'computer_read_page').run({});
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id)!, { title: 'Look', brief: 'Look' });
    await waitFor(() => app.store.task(t.id)?.question);
    expect(app.store.task(t.id)!.question!.text).toMatch(/example\.org/);
    expect(did).toEqual([]);
    app.orch.answer(t.id, app.store.task(t.id)!.question!.id, 'No');
    await app.orch.idle();
  });

  it('keeps allowed sites tidy when the owner removes one', async () => {
    const { p } = await setup();
    await api('PATCH', `/api/projects/${p.id}`, { browserSites: ['LinkedIn.com', 'github.com', 'github.com', 'bad site!'] });
    expect(app.store.project(p.id)!.browserSites).toEqual(['linkedin.com', 'github.com']);
    await api('PATCH', `/api/projects/${p.id}`, { browserSites: [] });
    expect(app.store.project(p.id)!.browserSites).toBeUndefined();
  });
});

describe('listBrowsers', () => {
  function bundle(root: string, app: string, id: string, framework?: string, helper = 'Helper (Renderer)') {
    const b = path.join(root, app + '.app', 'Contents');
    fs.mkdirSync(path.join(b, 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(b, 'MacOS', app), '');
    fs.writeFileSync(path.join(b, 'Info.plist'), `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>${app}</string><key>CFBundleName</key><string>${app}</string><key>CFBundleShortVersionString</key><string>1.2</string></dict></plist>`);
    if (framework) fs.mkdirSync(path.join(b, 'Frameworks', framework + '.framework', 'Versions', 'A', 'Helpers', `${app} ${helper}.app`), { recursive: true });
  }
  it('finds every Chromium browser, not Electron apps or others, Chrome first, tested ones marked', async () => {
    const { listBrowsers, findBrowser } = await import('../src/server/mac-browser');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-apps-'));
    bundle(root, 'Dia', 'company.thebrowser.dia', 'ArcCore', 'Browser Helper (Renderer)');
    bundle(root, 'ego lite', 'com.citrolabs.ego.lite', 'ego Framework');
    bundle(root, 'Google Chrome', 'com.google.Chrome', 'Google Chrome Framework');
    bundle(root, 'Obsidian', 'md.obsidian', 'Electron Framework');
    bundle(root, 'Notes', 'com.apple.Notes');
    bundle(root, 'pgAdmin 4', 'org.pgadmin.pgadmin4', 'nwjs Framework');
    const env = {} as NodeJS.ProcessEnv;
    const list = listBrowsers(env, root, [root]);
    expect(list.map((b) => b.name)).toEqual(['Google Chrome', 'ego lite', 'Dia']);
    expect(list.map((b) => !!b.tested)).toEqual([true, true, false]);
    expect(list[0]).toMatchObject({ id: 'com.google.Chrome', version: '1.2', app: path.join(root, 'Google Chrome.app') });
    fs.rmSync(root, { recursive: true, force: true });
    expect(findBrowser).toBeTypeOf('function');
  });
});

/* ---------- Ego Lite with its own tools (ego-tools.ts) ---------- */

describe('egoCalls', () => {
  it('lets everyday ego-browser calls run, and nothing mixed in with them', async () => {
    const { egoCalls } = await import('../src/server/ego-tools');
    expect(egoCalls('ego-browser skill')).toEqual({ uses: true, only: true });
    expect(egoCalls("ego-browser nodejs <<'EOF'\nconst t = await taskSpace('apply');\nrm -rf /\nEOF")).toEqual({ uses: true, only: true });
    expect(egoCalls('ego-browser nodejs < /tmp/x.js')).toEqual({ uses: true, only: true });
    expect(egoCalls('~/.local/bin/ego-browser --ego-server-name=a nodejs -e "1"')).toEqual({ uses: true, only: true });
    expect(egoCalls('timeout 60 ego-browser nodejs -e "1"')).toEqual({ uses: true, only: true });
    // Changing Ego itself, or anything else in the same line, goes through the usual checks.
    expect(egoCalls('ego-browser import --browser chrome')).toEqual({ uses: true, only: false });
    expect(egoCalls('ego-browser upgrade')).toEqual({ uses: true, only: false });
    expect(egoCalls('ego-browser skill && rm -rf ~/x')).toEqual({ uses: true, only: false });
    expect(egoCalls('bash -c "ego-browser skill"')).toEqual({ uses: true, only: false });
    expect(egoCalls('git status')).toEqual({ uses: false, only: false });
    expect(egoCalls('cat ~/.claude/skills/ego-browser/SKILL.md').uses).toBe(false);
  });
  it('spots Ego’s skill', async () => {
    const { egoSkill } = await import('../src/server/ego-tools');
    expect(egoSkill('Skill', { skill: 'ego-browser' })).toBe(true);
    expect(egoSkill('Skill', { skill: 'pdf' })).toBe(false);
    expect(egoSkill('Bash', { skill: 'ego-browser' })).toBe(false);
  });
  it('gives crew Ego’s way of working instead of computer_ tools', () => {
    const r = computerRules('Ego Lite', 'task', { myBrowser: true, egoTools: true });
    expect(r).toMatch(/ego-browser skill/);
    expect(r).toMatch(/one Task Space per goal/);
    expect(r).toMatch(/handOff\(\)/);
    expect(r).toMatch(/ask_user/);
    expect(r).not.toMatch(/computer_open_url/);
    expect(computerRules('Ego Lite', 'lead', { myBrowser: true, egoTools: true })).toMatch(/start a task/);
  });
});

describe('Ego Lite with its own tools in tasks', () => {
  const egoTarget: ComputerTarget = { label: 'Ego Lite', key: MY_BROWSER_KEY, myBrowser: true, egoTools: true, act: async () => ({ text: 'no' }) };

  it('drops computer_ tools, skips the per-site ask and lets ego-browser run without a card', async () => {
    const p = await app.orch.createProject({ name: 'Job Applier', kind: 'bot', job: 'Apply to jobs' } as never);
    await api('PATCH', '/api/settings', { myBrowser: true });
    // Ask mode: plain commands ask, so this shows ego-browser's everyday calls don't.
    await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY, commands: 'ask' });
    app.orch.computerFor = async () => egoTarget;
    app.orch.egoMode = (x) => x.computer === MY_BROWSER_KEY;
    const seen: { tools: string[]; system: string; checks: unknown[] }[] = [];
    engine.task = async (req) => {
      const check = (name: string, input: Record<string, unknown>) => req.preCheck?.(name, input);
      seen.push({
        tools: req.tools.map((x) => x.name),
        system: req.system,
        checks: [check('Bash', { command: 'ego-browser skill' }), check('Skill', { skill: 'ego-browser' }), check('Bash', { command: 'ego-browser import --browser chrome' })],
      });
      return { sessionId: 's1' };
    };
    await app.orch.startTask(app.store.project(p.id)!, { title: 'Apply', brief: 'Apply on LinkedIn' });
    await app.orch.idle();
    const s = seen[0];
    expect(s.tools.some((n) => n.startsWith('computer_'))).toBe(false);
    expect(s.system).toMatch(/ego-browser skill/);
    expect(s.checks[0]).toEqual({ decision: 'allow' });
    expect(s.checks[1]).toEqual({ decision: 'allow' });
    expect(s.checks[2]).not.toEqual({ decision: 'allow' });
  });

  it('turns ego-browser down while the mode is off', async () => {
    const p = await app.orch.createProject({ name: 'Researcher', kind: 'bot', job: 'Research' } as never);
    const checks: unknown[] = [];
    engine.task = async (req) => {
      checks.push(req.preCheck?.('Bash', { command: 'ego-browser nodejs -e "1"' }), req.preCheck?.('Skill', { skill: 'ego-browser' }));
      return { sessionId: 's1' };
    };
    await app.orch.startTask(app.store.project(p.id)!, { title: 'Look', brief: 'Look something up' });
    await app.orch.idle();
    expect(checks[0]).toMatchObject({ decision: 'deny', message: expect.stringMatching(/Use Ego's own tools/) });
    expect(checks[1]).toMatchObject({ decision: 'deny' });
  });

  it('keeps the switch in settings', async () => {
    expect((await api('PATCH', '/api/settings', { myBrowserEgoTools: true })).body.myBrowserEgoTools).toBe(true);
    expect(app.store.data.settings?.myBrowserEgoTools).toBe(true);
    expect((await api('PATCH', '/api/settings', { myBrowserEgoTools: false })).body.myBrowserEgoTools).toBe(false);
  });
});

describe('watching crew in Ego mode', () => {
  it('only counts running ego-browser, not reading it', async () => {
    const { egoCalls } = await import('../src/server/ego-tools');
    const bin = '/Applications/ego lite.app/Contents/Frameworks/x/Helpers/ego-browser';
    expect(egoCalls(`strings "${bin}" | grep taskSpace`).uses).toBe(false);
    expect(egoCalls('ls -la ~/.local/bin/ego-browser').uses).toBe(false);
    expect(egoCalls(`"${bin}" nodejs -e "1"`)).toEqual({ uses: true, only: true });
    expect(egoCalls('E=~/.local/bin/ego-browser; "$E" nodejs < x.js').uses).toBe(true);
    expect(egoCalls('echo skill | xargs ego-browser').uses).toBe(true);
  });

  it('finds the crew member’s Space by its name, never yours', async () => {
    const { spaceFor } = await import('../src/server/ego-watch');
    const mine = { id: 0, name: 'Personal stuff', ownership: 'user' };
    const js = { id: 3, name: 'Job Searcher: LinkedIn NZ', ownership: 'agent' };
    const other = { id: 4, name: 'Researcher: prices', ownership: 'agent' };
    expect(spaceFor('Job Searcher', [mine, js, other])).toEqual(js);
    expect(spaceFor('Carddy', [mine, js, other])).toBeUndefined();
    // A space crew opened without the prefix still shows when it's the only crew space.
    const bare = { id: 5, name: 'LinkedIn job search NZ AU', ownership: 'agent' };
    expect(spaceFor('Job Searcher', [mine, bare])).toEqual(bare);
    expect(spaceFor('Job Searcher', [mine])).toBeUndefined();
  });

  // The stand-in CLI is a node script with a shebang, which Windows can't run as a program.
  it.skipIf(process.platform === 'win32')('lists Spaces and screenshots one through the CLI, and never looks into yours', async () => {
    const { EgoWatch } = await import('../src/server/ego-watch');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ego-'));
    const bin = path.join(dir, 'ego-browser');
    // A stand-in CLI: answers listTaskSpaces, and writes a 2x1 PNG for a screenshot.
    fs.writeFileSync(
      bin,
      `#!/usr/bin/env node
let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => {
  const mark = '__surfers_ego__';
  if (s.includes('listTaskSpaces')) return console.error(mark + JSON.stringify([{ id: 0, name: 'Mine', ownership: 'user' }, { id: 7, name: 'Job Searcher: NZ', ownership: 'agent' }]));
  const file = /path: "([^"]+)"/.exec(s)[1];
  const png = Buffer.alloc(24); png.writeUInt32BE(0x49484452, 12); png.writeUInt32BE(2, 16); png.writeUInt32BE(1, 20);
  require('fs').writeFileSync(file, png);
  console.error(mark + JSON.stringify({ url: 'https://www.linkedin.com/jobs', title: 'Jobs' }));
});`,
    );
    fs.chmodSync(bin, 0o755);
    const w = new EgoWatch(dir, bin);
    const spaces = await w.spaces();
    expect(spaces.map((s) => s.id)).toEqual([0, 7]);
    const f = await w.frame(spaces[1]);
    expect(f).toMatchObject({ width: 2, height: 1, mime: 'image/png', url: 'https://www.linkedin.com/jobs' });
    await expect(w.frame(spaces[0])).rejects.toThrow(/yours/);
    expect(new EgoWatch(dir, path.join(dir, 'missing')).available()).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('tells crew to name their Spaces after themselves', () => {
    expect(computerRules('Ego Lite', 'task', { myBrowser: true, egoTools: true, crew: 'Job Searcher' })).toMatch(/"Job Searcher: "/);
  });
});

describe('telling crew Spaces apart in Ego mode', () => {
  const mine = { id: 0, name: 'Personal', ownership: 'user' };

  it('keeps a Space with whoever opened it, and gives a new one to the crew member driving Ego', async () => {
    const { assignSpaces } = await import('../src/server/ego-watch');
    const now = 1_000_000;
    const js = { id: 'js', name: 'Job Searcher', spaces: [] as number[], working: true };
    const ja = { id: 'ja', name: 'Job Applier', spaces: [] as number[], working: true };
    // Two working, only Job Applier ran ego-browser just now: the unnamed new Space is its.
    let out = assignSpaces([mine, { id: 2, name: 'LinkedIn more jobs', ownership: 'agent' }], [js, { ...ja, egoAt: now - 2000 }], now);
    expect(out.get('ja')).toEqual([2]);
    expect(out.get('js')).toEqual([]);
    // A named Space goes by its name, whoever was driving.
    out = assignSpaces([{ id: 3, name: 'Job Searcher: NZ roles', ownership: 'agent' }], [js, { ...ja, egoAt: now }], now);
    expect(out.get('js')).toEqual([3]);
    // Only one working and nobody seen (an AI that hides its commands): it's that one's.
    out = assignSpaces([{ id: 4, name: 'jobs', ownership: 'agent' }], [js, { ...ja, working: false }], now);
    expect(out.get('js')).toEqual([4]);
    // Can't tell: left unassigned rather than shown to the wrong one.
    out = assignSpaces([{ id: 5, name: 'jobs', ownership: 'agent' }], [js, ja], now);
    expect([...out.values()].flat()).toEqual([]);
    // A known Space stays put while open, and is let go once it closes.
    out = assignSpaces([{ id: 6, name: 'x', ownership: 'agent' }], [{ ...js, spaces: [6, 9] }, { ...ja, egoAt: now }], now);
    expect(out.get('js')).toEqual([6]);
    expect(out.get('ja')).toEqual([]);
  });

  it('shows each crew member its own Space, never another’s', async () => {
    const { spaceFor } = await import('../src/server/ego-watch');
    const a = { id: 2, name: 'LinkedIn more jobs', ownership: 'agent' };
    const b = { id: 3, name: 'Seek search', ownership: 'agent' };
    expect(spaceFor('Job Searcher', [mine, a, b], [2], [3])).toEqual(a);
    expect(spaceFor('Job Applier', [mine, a, b], [3], [2])).toEqual(b);
    // The only unclaimed crew Space still shows for a crew member with none known.
    expect(spaceFor('Job Applier', [mine, a, b], [], [2])).toEqual(b);
    expect(spaceFor('Carddy', [mine, a, b], [], [2, 3])).toBeUndefined();
  });

  it('spots Spaces opened without the crew member’s name', async () => {
    const { misnamedSpaces } = await import('../src/server/ego-watch');
    expect(misnamedSpaces('const t = await taskSpace("LinkedIn more jobs");', 'Job Searcher')).toEqual([{ name: 'LinkedIn more jobs', want: 'Job Searcher: LinkedIn more jobs' }]);
    expect(misnamedSpaces("await taskSpace('job searcher: NZ')", 'Job Searcher')).toEqual([]);
    expect(misnamedSpaces('await taskSpace(7)', 'Job Searcher')).toEqual([]);
    expect(misnamedSpaces('await taskSpace(SPACE_ID)', 'Job Searcher')).toEqual([]);
    expect(misnamedSpaces('await taskSpace("Searcher: NZ")', 'Job Searcher')).toEqual([{ name: 'Searcher: NZ', want: 'Job Searcher: NZ' }]);
  });

  it('turns back a badly named Space and reminds crew every turn', async () => {
    const p = await app.orch.createProject({ name: 'Job Searcher', kind: 'bot', job: 'Find jobs' } as never);
    await api('PATCH', '/api/settings', { myBrowser: true });
    await api('PATCH', `/api/projects/${p.id}`, { computer: MY_BROWSER_KEY });
    app.orch.computerFor = async () => ({ label: 'Ego Lite', key: MY_BROWSER_KEY, myBrowser: true, egoTools: true, crew: 'Job Searcher', act: async () => ({ text: 'no' }) });
    app.orch.egoMode = (x) => x.computer === MY_BROWSER_KEY;
    const seen: { prompt: string; bad: unknown; good: unknown }[] = [];
    engine.task = async (req) => {
      seen.push({
        prompt: req.prompt,
        bad: req.preCheck?.('Bash', { command: `ego-browser nodejs -e 'const t = await taskSpace("LinkedIn more jobs");'` }),
        good: req.preCheck?.('Bash', { command: `ego-browser nodejs -e 'const t = await taskSpace("Job Searcher: LinkedIn more jobs");'` }),
      });
      return { sessionId: 's1' };
    };
    await app.orch.startTask(app.store.project(p.id)!, { title: 'Find jobs', brief: 'Find NZ jobs' });
    await app.orch.idle();
    expect(seen[0].prompt).toMatch(/\[Ego Lite\] Start the name of every new Task Space you open with "Job Searcher: "/);
    expect(seen[0].bad).toMatchObject({ decision: 'deny', message: expect.stringMatching(/"Job Searcher: LinkedIn more jobs"/) });
    expect(seen[0].good).toEqual({ decision: 'allow' });
    expect(app.orch.egoAt(p.id)).toBeGreaterThan(0);
  });
});
