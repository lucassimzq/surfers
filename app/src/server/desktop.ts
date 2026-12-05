/**
 * What an agent does on a sandbox's screen (click, type, keys, scroll, open pages, read the page),
 * shared by sandboxes on this Mac (through docker exec) and on other servers (surfers-node runs it there).
 *
 * Kept fast on purpose, because every second here is a second the agent waits each step:
 * - No fixed pauses: after an action it waits for what the action set off (page loads, requests)
 *   through Chromium's DevTools, then takes screenshots until two in a row match, in one command.
 * - Text goes straight into the focused field on the page instead of one key at a time.
 * - A batch runs several actions under one lock with one screenshot at the end.
 * - read_page answers in words, and items it lists can be clicked or filled by number.
 */
import type { ActionResult, ComputerAction } from './sandboxes.js';
import { HttpError } from './store.js';
import { DEFAULT_PX_PER_CLICK, DEFAULT_VIEW_H, describePage, describeScroll, where, wheelClicks, type SandboxPage, type ScrollDistance } from './sandbox-page.js';

export interface DesktopHost {
  /** Runs a program on the desktop's display, as its user. Rejects when it fails. */
  run(cmd: string[], opts?: { timeout?: number }): Promise<string>;
  /** Runs `sh -c script` on the display and returns what it printed, as bytes (screenshots). */
  bytes(script: string): Promise<Buffer>;
  /**
   * The front tab of the desktop's Chromium, through DevTools. With `front`, only when Chromium is
   * the window in front (not a PDF viewer or a terminal); without, any time Chromium answers.
   */
  page(front: boolean): Promise<SandboxPage | null>;
  /** Opens an address in Chromium, in a new tab. */
  openUrl(url: string): Promise<void>;
  /** Where screenshots are written on the desktop. */
  shotFile: string;
  /**
   * For a browser with no X display of its own (My browser on the Mac): mouse, keys and screenshots
   * go through the browser itself instead of xdotool and scrot. Coordinates are the page's.
   */
  input?: DesktopInput;
}

export interface DesktopInput {
  click(x: number, y: number, button: 'left' | 'middle' | 'right', double: boolean): Promise<void>;
  /** xdotool-style combos, like ["ctrl+a", "Return"]. */
  keys(combos: string[]): Promise<void>;
  /** Text key by key, where it can't go straight into a field. */
  type(text: string): Promise<void>;
  wheel(x: number, y: number, direction: 'up' | 'down', clicks: number): Promise<void>;
  /** A screenshot (JPEG, base64). */
  shot(): Promise<string>;
}

/** The actions Desktop handles; the rest (files, shell) are each host's own. */
export const SCREEN_ACTIONS = new Set(['screenshot', 'click', 'type', 'key', 'scroll', 'find_text', 'open_url', 'read_page', 'click_item', 'fill_item', 'wait', 'batch']);
/** What a batch may hold: screen actions that need no file or answer of their own. */
const STEP_ACTIONS = new Set(['click', 'type', 'key', 'scroll', 'find_text', 'open_url', 'click_item', 'fill_item', 'wait']);
export const MAX_STEPS = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bad = (status: number, message: string) => new HttpError(status, message);

/**
 * One command: wait `waitMs`, then take screenshots 120 ms apart until two match (the screen has
 * settled), at most `frames`, and print the last. JPEG of the same pixels is the same bytes.
 */
export function shotScript(file: string, waitMs = 0, frames = 1): string {
  const wait = waitMs > 0 ? `sleep ${(waitMs / 1000).toFixed(2)}; ` : '';
  if (frames <= 1) return `${wait}scrot -o -q 70 ${file} && cat ${file}`;
  return `${wait}p=; i=1; while :; do scrot -o -q 70 ${file} || exit $?; h=$(cksum < ${file}); [ "$h" = "$p" ] && break; [ $i -ge ${frames} ] && break; p=$h; i=$((i+1)); sleep 0.12; done; cat ${file}`;
}

export class Desktop {
  /** How far one wheel click scrolled this desktop's Chromium last time, in CSS pixels. */
  pxPerClick = DEFAULT_PX_PER_CLICK;
  constructor(private host: DesktopHost, readonly viewport = '1440x900') {}

  /** A screenshot (JPEG, base64), once the screen stops changing when `frames` > 1. */
  async look(waitMs = 0, frames = 1): Promise<string> {
    const input = this.host.input;
    if (input) {
      if (waitMs > 0) await sleep(waitMs);
      let last = await input.shot();
      for (let i = 1; i < frames; i++) {
        await sleep(120);
        const next = await input.shot();
        if (next === last) break;
        last = next;
      }
      return last;
    }
    return (await this.host.bytes(shotScript(this.host.shotFile, waitMs, frames))).toString('base64');
  }

  /** Handles a screen action; null for actions that aren't Desktop's (files, shell). */
  async act(a: ComputerAction): Promise<ActionResult | null> {
    if (!SCREEN_ACTIONS.has(a.action)) return null;
    if (a.action === 'screenshot') {
      if (this.host.input) {
        const image = await this.look();
        return { text: 'This is the page in My browser, without its toolbar.', image };
      }
      const [w, h] = this.viewport.split('x');
      return { text: `Screen is ${w} x ${h}.`, image: await this.look() };
    }
    if (a.action === 'batch') return this.batch(a.steps);
    const r = await this.step(a, false);
    return { text: r.text, image: r.image };
  }

  /**
   * Several actions in a row with one screenshot at the end. Stops at the first that fails and says
   * which; the screenshot then shows where things stand.
   */
  private async batch(steps: ComputerAction[]): Promise<ActionResult> {
    if (!Array.isArray(steps) || !steps.length) throw bad(400, 'Give at least one step');
    if (steps.length > MAX_STEPS) throw bad(400, `At most ${MAX_STEPS} steps at a time`);
    const odd = steps.find((s) => !s || !STEP_ACTIONS.has(s.action));
    if (odd) throw bad(400, `A batch can't hold "${odd?.action}". Steps can be: ${[...STEP_ACTIONS].join(', ')}.`);
    const lines: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      const last = i === steps.length - 1;
      try {
        const r = await this.step(steps[i], !last);
        lines.push(`${i + 1}. ${r.text}`);
        if (last) return { text: lines.join('\n'), image: r.image };
      } catch (e) {
        lines.push(`${i + 1}. Failed: ${(e as Error).message}`);
        if (!last) lines.push(i + 2 < steps.length ? `Steps ${i + 2}-${steps.length} did not run.` : `Step ${i + 2} did not run.`);
        return { text: lines.join('\n'), image: await this.look(0, 4).catch(() => undefined) };
      }
    }
    return { text: lines.join('\n') };
  }

  /**
   * Runs `doIt`, then waits for what it set off: with DevTools, until the page has loaded and its
   * requests are done; without, a short pause. Then (unless `quiet`) a screenshot of the settled screen.
   */
  private async react(page: SandboxPage | null, doIt: () => Promise<void>, quiet: boolean, maxMs = 4000): Promise<string | undefined> {
    const watching = page ? await page.watch() : false;
    await doIt();
    if (watching) {
      // Gives a click's handler a moment to start its request or page load.
      await sleep(120);
      await page!.quiet(maxMs);
    } else if (quiet) {
      await sleep(300);
    }
    if (quiet) return undefined;
    return watching ? this.look(0, 6) : this.look(250, 15);
  }

  /** One action. `quiet` (a step inside a batch) skips the screenshot. */
  private async step(a: ComputerAction, quiet: boolean): Promise<{ text: string; image?: string }> {
    const xy = (x: unknown, y: unknown) => {
      const nx = Math.round(Number(x)), ny = Math.round(Number(y));
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > 4000 || ny > 4000) throw bad(400, 'x and y must be pixel positions on the screenshot');
      return [String(nx), String(ny)];
    };
    const item = (n: unknown) => {
      const v = Math.round(Number(n));
      if (!Number.isFinite(v) || v < 1) throw bad(400, 'Give the item number from computer_read_page');
      return v;
    };
    /** The front tab, for actions that need the page itself. */
    const front = async (what: string) => {
      const page = await this.host.page(true);
      if (!page) throw bad(409, `Chromium is not the window in front, or its page is not ready, so ${what} can't work now. Take a screenshot and use clicks instead.`);
      return page;
    };
    /** Any tab that answers, to wait on; null is fine. */
    const watch = () => this.host.page(false).catch(() => null);
    const withPage = async <T>(page: SandboxPage | null, fn: (p: SandboxPage | null) => Promise<T>): Promise<T> => {
      try {
        return await fn(page);
      } finally {
        page?.close();
      }
    };

    switch (a.action) {
      case 'click': {
        const [x, y] = xy(a.x, a.y);
        const button = { left: '1', middle: '2', right: '3' }[a.button || 'left'] || '1';
        const image = await withPage(await watch(), (p) => this.react(p, () => (this.host.input ? this.host.input.click(Number(x), Number(y), a.button || 'left', !!a.double) : this.host.run(['xdotool', 'mousemove', x, y, 'click', ...(a.double ? ['--repeat', '2', '--delay', '80'] : []), button]).then(() => undefined)), quiet));
        return { text: `Clicked at ${x}, ${y}.`, image };
      }
      case 'type': {
        if (typeof a.text !== 'string' || !a.text) throw bad(400, 'Give the text to type');
        const text = a.text.slice(0, 2000);
        const image = await withPage(await this.host.page(true).catch(() => null), async (p) => {
          // Into a field on the page: all at once. Elsewhere (the address bar, a terminal) or with a new line: key by key.
          const direct = !!p && !text.includes('\n') && (await p.typingIntoPage());
          return this.react(p, () => (direct ? p!.insertText(text) : this.host.input ? this.host.input.type(text) : this.host.run(['xdotool', 'type', '--delay', '8', '--', text], { timeout: 60_000 }).then(() => undefined)), quiet);
        });
        return { text: 'Typed ' + a.text.length + ' characters.', image };
      }
      case 'key': {
        if (!/^[\w+ -]{1,80}$/.test(String(a.keys || ''))) throw bad(400, 'Keys look like Return, ctrl+l or ctrl+shift+t');
        const image = await withPage(await watch(), (p) => this.react(p, () => (this.host.input ? this.host.input.keys(String(a.keys).split(/\s+/).filter(Boolean)) : this.host.run(['xdotool', 'key', '--', ...String(a.keys).split(/\s+/).filter(Boolean)]).then(() => undefined)), quiet));
        return { text: 'Pressed ' + a.keys + '.', image };
      }
      case 'scroll': {
        const [x, y] = xy(a.x, a.y);
        const direction = a.direction === 'up' ? 'up' : 'down';
        const distance: ScrollDistance = a.distance && ['small', 'half', 'screen'].includes(a.distance) ? a.distance : 'half';
        // Wheel clicks at the mouse, so panels and other apps scroll too. The page tells us how far a screen is, and how far one click went.
        return withPage(await this.host.page(true).catch(() => null), async (page) => {
          const viewH = page ? await page.viewHeight().catch(() => DEFAULT_VIEW_H) : DEFAULT_VIEW_H;
          const legacy = a.amount && !a.distance ? Math.max(1, Math.min(20, Math.round(Number(a.amount)) || 1)) : 0;
          const n = legacy || wheelClicks(distance, viewH, this.pxPerClick);
          await page?.snapshot().catch(() => undefined);
          if (this.host.input) await this.host.input.wheel(Number(x), Number(y), direction, n);
          else await this.host.run(['xdotool', 'mousemove', x, y, 'click', '--repeat', String(n), '--delay', '30', direction === 'up' ? '4' : '5']);
          // Smooth scrolling takes a moment to land.
          await sleep(300);
          const report = page ? await page.report().catch(() => null) : null;
          // A move that stopped short of an edge shows the real size of one click on this Chromium.
          if (report && report.what !== 'nothing' && report.top > 0 && report.top < report.max) this.pxPerClick = Math.abs(report.moved) / n;
          return { text: describeScroll(report, direction, legacy || distance), image: quiet ? undefined : await this.look(0, 5) };
        });
      }
      case 'find_text': {
        const text = String(a.text || '').trim();
        if (!text || text.length > 200) throw bad(400, 'Give the text to find, up to 200 characters');
        return withPage(await front('finding text'), async (page) => {
          const m = await page!.findText(text, Math.round(Number(a.occurrence) || 1));
          const image = quiet ? undefined : await this.look(0, 3);
          if (!m.count) return { text: `No visible "${text}" on this page. Text inside frames or images can't be found; try other words or scroll.`, image };
          const more = m.count > 1 ? ` Showing match ${m.shown} of ${m.count}; ask for occurrence ${m.shown < m.count ? m.shown + 1 : 1} to see the ${m.shown < m.count ? 'next' : 'first'}.` : '';
          return { text: `Found "${text}" and scrolled it to the middle of the screen, selected.${more} The page is now ${where(m.top, m.max)}.`, image };
        });
      }
      case 'open_url': {
        const url = String(a.url || '');
        if (!/^https?:\/\//i.test(url)) throw bad(400, 'Only http and https addresses');
        await this.host.openUrl(url);
        // The new tab comes to the front; wait for its page to load and settle instead of a fixed pause.
        await sleep(400);
        const image = await withPage(await this.host.page(false).catch(() => null), async (page) => {
          if (page) {
            await page.loaded(8000);
            if (await page.watch()) await page.quiet(3000, 300);
            return quiet ? undefined : this.look(0, 8);
          }
          if (quiet) return void (await sleep(2000));
          return this.look(1500, 15);
        });
        return { text: 'Opened ' + url + (this.host.input ? ' in My browser.' : ' in Chromium.'), image };
      }
      case 'wait': {
        const ms = Math.max(0, Math.min(10_000, Math.round(Number(a.ms) || 1000)));
        await sleep(ms);
        return { text: `Waited ${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s.`, image: quiet ? undefined : await this.look(0, 4) };
      }
      case 'read_page':
        return withPage(await front('reading the page'), async (page) => ({ text: describePage(await page!.readPage(!!a.all), !!a.all) }));
      case 'click_item': {
        const n = item(a.item);
        return withPage(await front('clicking an item'), async (page) => {
          let hit = { role: '', name: '' };
          const image = await this.react(page, async () => void (hit = await page!.clickItem(n, !!a.double)), quiet);
          return { text: `Clicked item ${n} (${hit.name ? `${hit.role} "${hit.name}"` : hit.role}).`, image };
        });
      }
      case 'fill_item': {
        const n = item(a.item);
        if (typeof a.text !== 'string') throw bad(400, 'Give the text to fill in');
        const text = a.text.slice(0, 5000);
        return withPage(await front('filling an item'), async (page) => {
          let r: { role: string; name: string; picked?: string } = { role: '', name: '' };
          const image = await this.react(page, async () => void (r = await page!.fillItem(n, text, !!a.submit)), quiet);
          const what = r.name ? `${r.role} "${r.name}"` : r.role;
          const did = r.picked !== undefined ? `Picked "${r.picked}" in item ${n} (${what})` : text ? `Filled item ${n} (${what}) with ${text.length} characters` : `Cleared item ${n} (${what})`;
          return { text: did + (a.submit ? ' and pressed Return.' : '.'), image };
        });
      }
      default:
        throw bad(400, 'Unknown action');
    }
  }
}
