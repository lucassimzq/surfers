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
  /** Its bundle id on a Mac, like "com.google.Chrome": what Settings saves as the pick. */
  id: string;
  /** "Google Chrome", "Brave Browser", "ego lite"… */
  name: string;
  /** The program to run. */
  bin: string;
  /** The .app bundle on a Mac, to start it with `open` (in the background). */
  app?: string;
  version?: string;
  /** Tried with My browser and known to work. */
  tested?: boolean;
}

/** Browsers tried with My browser: they take their own profile folder and open DevTools as asked. */
const TESTED = new Set(['com.google.Chrome', 'com.brave.Browser', 'com.citrolabs.ego.lite']);
/** The order to pick from when you haven't picked one: plain Chromium builds first, then the rest by name. */
const PREFERRED = ['com.google.Chrome', 'com.microsoft.edgemac', 'com.brave.Browser', 'org.chromium.Chromium', 'com.citrolabs.ego.lite'];

function plistValue(plist: string, key: string): string | undefined {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];
}

/** Frameworks that wrap Chromium inside ordinary apps (Slack, Obsidian, pgAdmin, Spotify), not browsers. */
const APP_SHELLS = new Set(['Electron Framework.framework', 'nwjs Framework.framework', 'Chromium Embedded Framework.framework']);

/**
 * Whether an app is a Chromium browser: its Frameworks hold a framework with Chromium's helper apps
 * ("… Helper (Renderer).app"). Apps built on Chromium (Electron, NW.js, CEF) have that too, so their frameworks are left out.
 */
function isChromium(bundle: string): boolean {
  const fw = path.join(bundle, 'Contents', 'Frameworks');
  let names: string[];
  try {
    names = fs.readdirSync(fw).filter((n) => n.endsWith('.framework') && !APP_SHELLS.has(n));
  } catch {
    return false;
  }
  return names.some((n) => {
    try {
      const versions = path.join(fw, n, 'Versions');
      return fs.readdirSync(versions).some((v) => {
        try {
          return fs.readdirSync(path.join(versions, v, 'Helpers')).some((h) => / Helper \(Renderer\)\.app$/.test(h));
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  });
}

let listed: { at: number; key: string; list: FoundBrowser[] } | null = null;

/** Every Chromium browser in /Applications and ~/Applications, preferred ones first. Looked up at most every 30 s. */
export function listBrowsers(env = process.env, home = os.homedir(), folders?: string[]): FoundBrowser[] {
  if (env.SURFERS_MY_BROWSER_BIN) return fs.existsSync(env.SURFERS_MY_BROWSER_BIN) ? [{ id: 'test', name: 'Chrome', bin: env.SURFERS_MY_BROWSER_BIN, tested: true }] : [];
  if (!folders && process.platform !== 'darwin') return [];
  const roots = folders || ['/Applications', path.join(home, 'Applications')];
  const key = roots.join('\n');
  if (listed && listed.key === key && Date.now() - listed.at < 30_000) return listed.list;
  const list: FoundBrowser[] = [];
  for (const root of roots) {
    let apps: string[];
    try {
      apps = fs.readdirSync(root).filter((n) => n.endsWith('.app'));
    } catch {
      continue;
    }
    for (const a of apps) {
      const bundle = path.join(root, a);
      let plist: string;
      try {
        plist = fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
      } catch {
        continue;
      }
      const id = plistValue(plist, 'CFBundleIdentifier');
      const exe = plistValue(plist, 'CFBundleExecutable');
      if (!id || !exe || list.some((b) => b.id === id) || !isChromium(bundle)) continue;
      const bin = path.join(bundle, 'Contents', 'MacOS', exe);
      if (!fs.existsSync(bin)) continue;
      list.push({ id, name: plistValue(plist, 'CFBundleDisplayName') || plistValue(plist, 'CFBundleName') || a.replace(/\.app$/, ''), bin, app: bundle, version: plistValue(plist, 'CFBundleShortVersionString'), tested: TESTED.has(id) });
    }
  }
  const rank = (b: FoundBrowser) => (PREFERRED.includes(b.id) ? PREFERRED.indexOf(b.id) : PREFERRED.length);
  list.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
  listed = { at: Date.now(), key, list };
  return list;
}

/** The browser to use: the one picked in Settings when it's still installed, else the first found. */
export function findBrowser(prefer?: string, env = process.env, home = os.homedir()): FoundBrowser | null {
  const list = listBrowsers(env, home);
  return list.find((b) => b.id === prefer) || list[0] || null;
}

/**
 * Opens your everyday Ego Lite, as you would from the Dock: "Use Ego's own tools" mode, where crew drive it with
 * its ego-browser CLI. No separate profile and no DevTools port, so the CLI only ever reaches this one.
 */
export function openEgoLite(found: FoundBrowser | null): void {
  if (!found?.app || process.platform !== 'darwin') throw new HttpError(409, 'Ego Lite is not on this Mac.');
  spawn('open', ['-a', found.app], { stdio: 'ignore', detached: true }).unref();
}

/** The page My browser opens on when you open it to sign in. */
function welcome(browser: string): string {
  return (
    'data:text/html;charset=utf-8,' +
    encodeURIComponent(
      `<!doctype html><title>My browser · Surfers</title><body style="font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 24px;color:#141518">` +
        `<h1 style="font-size:24px">This is My browser for your Surfers crew</h1>` +
        `<p>It's ${browser} with its own Surfers profile, separate from the one you use every day. Sign in here to the sites you want crew to use, like LinkedIn or GitHub. It remembers them.</p>` +
        `<p>Crew ask you the first time they use each site. You can close this window at any time; Surfers opens it again in the background when crew need it.</p></body>`,
    )
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MacBrowser {
  readonly downloadsDir: string;
  private root: string;
  /** The browser picked in Settings (a bundle id), set by main. */
  prefer: () => string | undefined = () => undefined;
  private desk: { port: number; d: Desktop } | null = null;
  /** The page's size in the last screenshot, like "1280x800": what computer_screenshot reports. */
  private size = '1440x900';
  private starting: Promise<number> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dataDir: string,
    private onChange: () => void = () => {},
    private find: () => FoundBrowser | null = () => findBrowser(this.prefer()),
    /** Extra flags (tests run it headless). */
    private extraArgs: string[] = process.env.SURFERS_MY_BROWSER_HEADLESS ? ['--headless=new', '--window-size=1280,800', '--use-mock-keychain'] : [],
  ) {
    this.root = path.join(dataDir, 'my-browser');
    this.downloadsDir = path.join(this.root, 'Downloads');
  }

  /**
   * The profile of the browser in use. Each browser keeps its own: a profile one Chromium version wrote
   * may not open in another, so switching browsers means signing in again there.
   */
  get profileDir(): string {
    const id = this.find()?.id || 'none';
    return path.join(this.root, 'profiles', id.replace(/[^\w.-]/g, '_'));
  }

  /**
   * Where the browser writes its DevTools port: in the profile folder, or for browsers that keep their
   * own data next to Chromium's (Dia, Arc), in its "User Data" folder inside.
   */
  private portFiles(): string[] {
    return [path.join(this.profileDir, 'DevToolsActivePort'), path.join(this.profileDir, 'User Data', 'DevToolsActivePort')];
  }

  /** The DevTools port of the running browser, or 0 when it isn't running. */
  async port(): Promise<number> {
    let port = 0;
    for (const file of this.portFiles()) {
      try {
        port = Number(fs.readFileSync(file, 'utf8').split('\n')[0]) || 0;
        if (port) break;
      } catch {
        /* not this one */
      }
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
      ...(found ? { browser: found.name, browserId: found.id } : { step: 'No Chromium browser (Chrome, Brave, Edge, Ego Lite…) on this Mac' }),
      browsers: listBrowsers().map((b) => ({ id: b.id, name: b.name, ...(b.version ? { version: b.version } : {}), ...(b.tested ? { tested: true } : {}) })),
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
    if (!found) throw new HttpError(409, "My browser needs a Chromium browser on this Mac (Chrome, Brave, Edge, Ego Lite…), and there isn't one.");
    fs.mkdirSync(this.profileDir, { recursive: true });
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    this.seedPrefs();
    for (const file of this.portFiles()) fs.rmSync(file, { force: true });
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
      visible ? welcome(found.name) : 'about:blank',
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
    throw new HttpError(504, `${found.name} didn't start in time${found.tested ? '' : ', or it may not let Surfers drive it'}. Try again, or pick another browser in Settings → Advanced.`);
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
    // Every browser's Surfers profile, and its downloads.
    fs.rmSync(this.root, { recursive: true, force: true });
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
      const f = await page.shot(Math.max(20, Math.min(90, quality)));
      if (f.width && f.height) this.size = `${f.width}x${f.height}`;
      return f;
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
      // Mouse, keys and screenshots through the browser itself, not xdotool and scrot (desktop.ts's optional host hooks).
      click: (x, y, button, double) => withPage((p) => p.click(x, y, button, double)),
      key: (combos) => withPage((p) => p.press(combos)),
      type: (text) => withPage((p) => p.typeKeys(text)),
      scroll: (x, y, direction, clicks) => withPage((p) => p.wheel(x, y, direction, clicks)),
      shot: (waitMs, frames) =>
        withPage(async (p) => {
          // Screenshots until two in a row match (the page has settled), like the sandbox's.
          if (waitMs > 0) await sleep(waitMs);
          const first = await p.shot(70);
          if (first.width && first.height) this.size = `${first.width}x${first.height}`;
          let last = first.image;
          for (let i = 1; i < frames; i++) {
            await sleep(120);
            const next = (await p.shot(70)).image;
            if (next === last) break;
            last = next;
          }
          return Buffer.from(last, 'base64');
        }),
      screenSize: () => this.size,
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
