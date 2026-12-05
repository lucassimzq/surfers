/**
 * My browser (experimental): the owner's own Chrome (or Edge, Brave, Chromium) on this Mac, started
 * by Surfers with a separate "Surfers" profile in the data folder. The owner signs in there to the
 * sites crew may use; their everyday Chrome, its tabs, history and saved passwords stay out of it.
 *
 * Crew drive it with the same screen actions as a sandbox (desktop.ts), only mouse, keys and
 * screenshots go through Chrome's DevTools instead of an X display. DevTools listens on 127.0.0.1
 * on a port Chrome picks, read from the profile's DevToolsActivePort file.
 *
 * Which sites each crew may use is not decided here: the orchestrator asks before each new site.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SandboxView } from '../shared/types.js';
import { Desktop } from './desktop.js';
import { SandboxPage, browserCommand, describeFields } from './sandbox-page.js';
import { MAX_FILE, type ActionResult, type ComputerAction } from './sandboxes.js';
import { HttpError } from './store.js';

export interface FoundBrowser {
  /** "Google Chrome", "Microsoft Edge"… */
  name: string;
  /** The program to run. */
  bin: string;
  /** The .app bundle on a Mac, to start it with `open` (in the background). */
  app?: string;
  version?: string;
}

/** Browsers My browser can use, best first. Each is Chromium inside, so DevTools works the same. */
const MAC_APPS: [name: string, app: string, exe: string][] = [
  ['Google Chrome', 'Google Chrome.app', 'Google Chrome'],
  ['Microsoft Edge', 'Microsoft Edge.app', 'Microsoft Edge'],
  ['Brave', 'Brave Browser.app', 'Brave Browser'],
  ['Chromium', 'Chromium.app', 'Chromium'],
];

/** Finds a Chromium-based browser on this machine. SURFERS_MY_BROWSER_BIN picks one (tests, other systems). */
export function findBrowser(env = process.env, home = os.homedir()): FoundBrowser | null {
  if (env.SURFERS_MY_BROWSER_BIN) return fs.existsSync(env.SURFERS_MY_BROWSER_BIN) ? { name: 'Chrome', bin: env.SURFERS_MY_BROWSER_BIN } : null;
  if (process.platform !== 'darwin') return null;
  for (const [name, app, exe] of MAC_APPS) {
    for (const root of ['/Applications', path.join(home, 'Applications')]) {
      const bundle = path.join(root, app);
      const bin = path.join(bundle, 'Contents', 'MacOS', exe);
      if (fs.existsSync(bin)) return { name, bin, app: bundle, version: bundleVersion(bundle) };
    }
  }
  return null;
}

function bundleVersion(bundle: string): string | undefined {
  try {
    const plist = fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
    return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  } catch {
    return undefined;
  }
}

/** The page My browser opens on when you open it to sign in. */
const WELCOME =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><title>My browser · Surfers</title><body style="font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 24px;color:#141518">` +
      `<h1 style="font-size:24px">This is My browser for your Surfers crew</h1>` +
      `<p>It's Chrome with its own Surfers profile, separate from your everyday Chrome. Sign in here to the sites you want crew to use, like LinkedIn or GitHub. Chrome remembers them.</p>` +
      `<p>Crew ask you the first time they use each site. You can close this window at any time; Surfers opens it again in the background when crew need it.</p></body>`,
  );

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MacBrowser {
  readonly profileDir: string;
  readonly downloadsDir: string;
  private desk: { port: number; d: Desktop } | null = null;
  private starting: Promise<number> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dataDir: string,
    private onChange: () => void = () => {},
    private find: () => FoundBrowser | null = () => findBrowser(),
    /** Extra flags (tests run it headless). */
    private extraArgs: string[] = process.env.SURFERS_MY_BROWSER_HEADLESS ? ['--headless=new', '--window-size=1280,800', '--use-mock-keychain'] : [],
  ) {
    const root = path.join(dataDir, 'my-browser');
    this.profileDir = path.join(root, 'profile');
    this.downloadsDir = path.join(root, 'Downloads');
  }

  /** The DevTools port of the running browser, or 0 when it isn't running. */
  async port(): Promise<number> {
    let port = 0;
    try {
      port = Number(fs.readFileSync(path.join(this.profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || 0;
    } catch {
      return 0;
    }
    if (!port) return 0;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 800);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctl.signal });
      return r.ok ? port : 0;
    } catch {
      return 0;
    } finally {
      clearTimeout(t);
    }
  }

  /** What Settings and the computer picker show. */
  async view(): Promise<SandboxView> {
    const found = this.find();
    const running = found ? (await this.port()) > 0 : false;
    const state: SandboxView['state'] = !found ? 'offline' : running ? 'running' : 'stopped';
    return {
      id: 'browser',
      name: 'My browser',
      image: 'chromium',
      location: 'mac',
      state,
      ...(found ? { browser: [found.name, found.version?.split('.')[0]].filter(Boolean).join(' ') } : { step: 'No Chrome, Edge, Brave or Chromium on this Mac' }),
      signedIn: fs.existsSync(path.join(this.profileDir, 'Default')),
    };
  }

  /**
   * Starts the browser when it isn't running and returns its DevTools port. In the background unless
   * `visible` (opening it to sign in), so crew starting it never steals your focus.
   */
  async start(visible = false): Promise<number> {
    const running = await this.port();
    if (running) {
      if (visible) await this.front().catch(() => undefined);
      return running;
    }
    if (!this.starting) {
      this.starting = this.launch(visible).finally(() => {
        this.starting = null;
        this.onChange();
      });
    }
    return this.starting;
  }

  private async launch(visible: boolean): Promise<number> {
    const found = this.find();
    if (!found) throw new HttpError(409, "My browser needs Google Chrome (or Edge, Brave or Chromium) on this Mac, and there isn't one.");
    fs.mkdirSync(this.profileDir, { recursive: true });
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    this.seedPrefs();
    fs.rmSync(path.join(this.profileDir, 'DevToolsActivePort'), { force: true });
    const args = [
      `--user-data-dir=${this.profileDir}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      // A window behind others still draws, so crew's screenshots and waits keep working.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      ...this.extraArgs,
      visible ? WELCOME : 'about:blank',
    ];
    if (found.app && process.platform === 'darwin') {
      // -n: its own instance next to your everyday Chrome. -g: without coming to the front.
      spawn('open', ['-n', ...(visible ? [] : ['-g']), '-a', found.app, '--args', ...args], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn(found.bin, args, { stdio: 'ignore', detached: true }).unref();
    }
    for (let waited = 0; waited < 20_000; waited += 200) {
      await sleep(200);
      const port = await this.port();
      if (port) return port;
    }
    throw new HttpError(504, `${found.name} didn't start in time. Try again, or open My browser from Settings → Computers.`);
  }

  /** First start: Downloads go to the profile's own folder without asking, and the profile is called Surfers. */
  private seedPrefs() {
    const file = path.join(this.profileDir, 'Default', 'Preferences');
    if (fs.existsSync(file)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ download: { default_directory: this.downloadsDir, prompt_for_download: false, directory_upgrade: true }, profile: { name: 'Surfers' }, browser: { has_seen_welcome_page: true } }));
  }

  /** Brings My browser's window to the front (Take over, Show Chrome). */
  async front(): Promise<void> {
    const port = await this.start(false);
    const page = await SandboxPage.latest(port);
    if (!page) throw new HttpError(409, 'My browser has no page open.');
    try {
      await page.bringToFront();
    } finally {
      page.close();
    }
  }

  /** Closes My browser. Sign-ins stay in its profile. */
  async stop(): Promise<void> {
    const port = await this.port();
    if (!port) return;
    await browserCommand(port, 'Browser.close').catch(() => undefined);
    for (let i = 0; i < 25 && (await this.port()); i++) await sleep(200);
    this.desk = null;
    this.onChange();
  }

  /** Closes it and deletes its profile: every sign-in, cookie and download in it. */
  async forget(): Promise<void> {
    await this.stop();
    fs.rmSync(path.dirname(this.profileDir), { recursive: true, force: true });
    this.onChange();
  }

  /** The address of the page crew are on, or '' when it isn't running. */
  async currentUrl(): Promise<string> {
    const port = await this.port();
    if (!port) return '';
    const page = await SandboxPage.latest(port).catch(() => null);
    if (!page) return '';
    try {
      return await page.url();
    } finally {
      page.close();
    }
  }

  /** A screenshot for the live view in Surfers. */
  async frame(quality = 55): Promise<{ image: string; width: number; height: number }> {
    const port = await this.port();
    if (!port) throw new HttpError(409, 'My browser is not running.');
    const page = await SandboxPage.latest(port);
    if (!page) throw new HttpError(409, 'My browser has no page open.');
    try {
      return await page.shot(Math.max(20, Math.min(90, quality)));
    } finally {
      page.close();
    }
  }

  /** One action at a time, so two crew (or you and crew) don't type into each other. */
  act(a: ComputerAction): Promise<ActionResult> {
    const next = this.queue.then(() => this.actNow(a));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private desktop(port: number): Desktop {
    if (this.desk?.port === port) return this.desk.d;
    const page = () => SandboxPage.latest(port);
    const withPage = async <T>(fn: (p: SandboxPage) => Promise<T>): Promise<T> => {
      const p = await page();
      if (!p) throw new HttpError(409, 'My browser has no page open.');
      try {
        return await fn(p);
      } finally {
        p.close();
      }
    };
    const d = new Desktop({
      run: async () => {
        throw new HttpError(400, "My browser has no desktop to run programs on.");
      },
      bytes: async () => Buffer.alloc(0),
      page: () => page(),
      openUrl: async (url) => {
        const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT' });
        if (!r.ok) throw new HttpError(502, `My browser would not open the page (${r.status}).`);
        // Make it the tab in front, so it draws: a tab behind others never finishes a screenshot.
        const id = ((await r.json().catch(() => ({}))) as { id?: string }).id;
        if (id) await fetch(`http://127.0.0.1:${port}/json/activate/${id}`).catch(() => undefined);
      },
      shotFile: '',
      input: {
        click: (x, y, button, double) => withPage((p) => p.click(x, y, button, double)),
        keys: (combos) => withPage((p) => p.press(combos)),
        type: (text) => withPage((p) => p.typeKeys(text)),
        wheel: (x, y, direction, clicks) => withPage((p) => p.wheel(x, y, direction, clicks)),
        shot: () => withPage(async (p) => (await p.shot(70)).image),
      },
    });
    this.desk = { port, d };
    return d;
  }

  private async actNow(a: ComputerAction): Promise<ActionResult> {
    const port = await this.start(false);
    const desk = this.desktop(port);
    const screen = await desk.act(a);
    if (screen) return screen;
    const after = async (text: string, wait = 600) => ({ text, image: await desk.look(wait, 6) });
    const safeName = (n: unknown) => {
      const s = String(n || '');
      if (!s || s.includes('/') || s.startsWith('.') || s.length > 255) throw new HttpError(400, 'Give a file name from Downloads');
      return s;
    };
    switch (a.action) {
      case 'exec':
        throw new HttpError(403, 'My browser has no shell. It runs on the owner’s Mac.');
      case 'files': {
        fs.mkdirSync(this.downloadsDir, { recursive: true });
        const list = fs
          .readdirSync(this.downloadsDir)
          .filter((n) => !n.startsWith('.') && !/\.crdownload$/.test(n))
          .map((name) => ({ name, st: fs.statSync(path.join(this.downloadsDir, name)) }))
          .filter((f) => f.st.isFile())
          .sort((x, y) => y.st.mtimeMs - x.st.mtimeMs);
        return { text: list.length ? list.map((f) => `${f.name} (${f.st.size} B)`).join('\n') : 'Downloads is empty.' };
      }
      case 'open_file': {
        const name = safeName(a.name);
        const full = path.join(this.downloadsDir, name);
        if (!fs.existsSync(full)) throw new HttpError(404, `No ${name} in Downloads.`);
        await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI('file://' + full)}`, { method: 'PUT' });
        return after('Opened ' + name + ' in My browser.', 800);
      }
      case 'read_file': {
        const name = safeName(a.name);
        const buf = fs.readFileSync(path.join(this.downloadsDir, name));
        if (buf.length > MAX_FILE) throw new HttpError(413, 'Files over 20 MB are not copied yet');
        return { text: `${name} (${buf.length} B)`, file: buf.toString('base64') };
      }
      case 'write_file': {
        const want = safeName(a.name);
        const buf = Buffer.from(String(a.file || ''), 'base64');
        if (buf.length > MAX_FILE) throw new HttpError(413, 'Files over 20 MB are not copied yet');
        fs.mkdirSync(this.downloadsDir, { recursive: true });
        let name = want;
        for (let n = 2; fs.existsSync(path.join(this.downloadsDir, name)); n++) name = want.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        fs.writeFileSync(path.join(this.downloadsDir, name), buf);
        return { text: `Copied ${name} into My browser's Downloads.`, name };
      }
      case 'attach_file': {
        const name = safeName(a.name);
        const page = await SandboxPage.latest(port);
        if (!page) throw new HttpError(409, 'My browser has no page open.');
        try {
          const fields = await page.fileFields();
          if (!fields.length) return after('This page has no upload field I can fill.', 100);
          const want = a.field === undefined ? (fields.length === 1 ? 1 : 0) : Math.round(Number(a.field));
          if (!want) return after(`This page has ${fields.length} upload fields, so say which one with field:\n${describeFields(fields)}`, 100);
          if (want < 1 || want > fields.length) throw new HttpError(400, `There is no upload field ${a.field}. This page has:\n${describeFields(fields)}`);
          await page.attach(want, path.join(this.downloadsDir, name));
          return after(`Put ${name} into upload field ${want}.`, 1200);
        } finally {
          page.close();
        }
      }
      default:
        throw new HttpError(400, 'Unknown action');
    }
  }
}
