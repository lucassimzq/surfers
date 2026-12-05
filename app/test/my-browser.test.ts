import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { Desktop, type DesktopInput } from '../src/server/desktop';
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

describe('Desktop with browser input', () => {
  function fake() {
    const calls: string[] = [];
    let n = 0;
    const input: DesktopInput = {
      click: async (x, y, b, d) => void calls.push(`click ${x},${y} ${b}${d ? ' double' : ''}`),
      keys: async (k) => void calls.push('keys ' + k.join(' ')),
      type: async (t) => void calls.push('type ' + t),
      wheel: async (x, y, dir, c) => void calls.push(`wheel ${x},${y} ${dir} ${c}`),
      // Two different frames, then it settles.
      shot: async () => (++n < 3 ? 'frame' + n : 'still'),
    };
    const d = new Desktop({ run: async () => { throw new Error('no xdotool here'); }, bytes: async () => Buffer.alloc(0), page: async () => null, openUrl: async () => undefined, shotFile: '', input });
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
  it('takes screenshots from the browser until the page settles', async () => {
    const { d } = fake();
    expect(await d.look(0, 6)).toBe('still');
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
