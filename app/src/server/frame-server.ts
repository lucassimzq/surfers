/**
 * The address the window's frames load from: a port of its own on this computer, so an origin of its own. Everything
 * the app shows but didn't write is served here and never from the app's address, so none of it shares the window's
 * storage or its key. It knows three paths and nothing of the app's API:
 *
 *   /sbx/<ticket>/…   a sandbox's screen: the noVNC page, its files and its websocket, from the container
 *   /page/<id>        a page the window is showing (an artifact, an App, a task's .html file), under its own policy
 *   /page/writing/<id> a page an agent is writing now, sent on as it comes, so it draws from the top like any slow page
 *
 * The long part of each path is a secret made here. The window's own policy (windowPolicy) lets it frame this address and
 * no other, which also keeps a page from moving its frame to another site.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { framedPage } from '../shared/page-frame.js';
import type { PageOut } from './page-writing.js';
import { proxyHttp, proxyUpgrade, refuse, SBX_PATH } from './sandbox-proxy.js';

/** What this server needs of the sandboxes (sandboxes.ts). */
export interface ScreenHost {
  checkTicket(ticket: string): { id: string; who: string } | null;
  target(id: string): Promise<{ port: number }>;
  healScreen(id: string): Promise<unknown>;
}

const PAGE_PATH = /^\/page\/([\w-]{20,})$/;
const WRITING_PATH = /^\/page\/writing\/([\w-]{20,})$/;
/** How many pages being written it holds, and how long one stays after its end, for a window that asks late. */
const WRITING_MAX = 12;
const WRITTEN_FOR = 60_000;
/** Biggest page it takes, and how much it keeps: the pages shown longest ago go first. */
export const PAGE_MAX = 32 * 1024 * 1024;
const KEEP_BYTES = 128 * 1024 * 1024;

const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

/** What the app's own window may load. Its own files, a few places account pictures come from, and frames from here only. */
export function windowPolicy(frames: string): string {
  return [
    "default-src 'none'",
    // WebAssembly: pdf.js uses it for some pictures inside PDFs.
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: ${FACES.join(' ')}`,
    "media-src 'self' data: blob:",
    // ipc: is how the Mac app's window asks its shell to move or zoom it (http://ipc.localhost on Windows).
    "connect-src 'self' ipc: http://ipc.localhost",
    "worker-src 'self' blob:",
    `frame-src ${frames}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Pictures of the people on a pull request's card (pr-cards.ts), the only ones the window gets from the web. */
export const FACES = ['https://avatars.githubusercontent.com', 'https://bitbucket.org', 'https://secure.gravatar.com', 'https://*.atl-paas.net'];

/** Tells the window when there is something on a page being written; until then it is an empty white box. */
const SAY_DRAWING =
  "(function(){var n=0,t=setInterval(function(){var b=document.body;if((b&&b.scrollHeight>24&&b.firstElementChild)||++n>1200){clearInterval(t);if(n<=1200)parent.postMessage({aoPage:'drawing'},'*')}},100)})();";

/** A page being written: all of it so far (with the frame's own top), and the windows it is sent on to. */
interface Writing {
  html: string;
  /** The page alone, as it is written, for a phone that draws a picture of it. */
  raw: string;
  done: boolean;
  to: Set<http.ServerResponse>;
}

export class FrameServer {
  private server: http.Server;
  /** Newest last. */
  private pages = new Map<string, string>();
  private kept = 0;
  private writing = new Map<string, Writing>();
  private secret = crypto.randomBytes(32);
  private port = 0;

  /** `windows` are the addresses the app's window is served from, the only ones that may frame anything here. */
  constructor(private screens: ScreenHost, private windows: () => string[]) {
    this.server = http.createServer((req, res) => {
      this.answer(req, res).catch(() => (res.headersSent ? void res.destroy() : say(res, 400, 'Bad request')));
    });
    this.server.on('upgrade', (req, socket, head) => void this.upgrade(req, socket, head));
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.port = (this.server.address() as { port: number }).port;
  }

  async close(): Promise<void> {
    this.pages.clear();
    this.writing.clear();
    this.kept = 0;
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  /** Takes a page to show and gives its address. The same page always gets the same one, so nothing is kept twice. */
  page(html: string): string {
    const id = crypto.createHmac('sha256', this.secret).update(html).digest('base64url');
    const had = this.pages.get(id);
    this.pages.delete(id);
    this.pages.set(id, html);
    if (had === undefined) this.kept += html.length;
    for (const [old, text] of this.pages) {
      if (this.kept <= KEEP_BYTES || old === id) break;
      this.pages.delete(old);
      this.kept -= text.length;
    }
    return `${this.origin}/page/${id}`;
  }

  /** Starts a page that isn't finished: `write` sends more of it to whoever is looking, `end` closes it. */
  stream(): PageOut {
    const id = crypto.randomBytes(24).toString('base64url');
    const w: Writing = { html: '', raw: '', done: false, to: new Set() };
    this.writing.set(id, w);
    for (const [old, x] of this.writing) {
      if (this.writing.size <= WRITING_MAX) break;
      this.writing.delete(old);
      for (const res of x.to) res.end();
    }
    return {
      url: `${this.origin}/page/writing/${id}`,
      write: (html) => {
        if (w.done || !html || w.html.length + html.length > PAGE_MAX) return;
        // It gets no data to read (nobody answers its bridge), so it has the open web like any other page.
        const more = w.html ? html : framedPage(html, false).replace('<script>', () => '<script>' + SAY_DRAWING);
        w.html += more;
        w.raw += html;
        for (const res of w.to) res.write(more);
      },
      end: () => {
        w.done = true;
        for (const res of w.to) res.end();
        w.to.clear();
        setTimeout(() => this.writing.delete(id), WRITTEN_FOR).unref();
      },
    };
  }

  /** A page being written, as far as it is. Undefined: gone. */
  soFar(id: string): { html: string; done: boolean } | undefined {
    const w = this.writing.get(id);
    return w && { html: w.raw, done: w.done };
  }

  private ancestors(): string {
    return `frame-ancestors ${this.windows().join(' ')}`;
  }

  private pageHeaders(): http.OutgoingHttpHeaders {
    return {
      'Content-Type': 'text/html; charset=utf-8',
      // The frame has the same limits (allow-scripts, allow-forms); here they hold however the page is opened.
      'Content-Security-Policy': `sandbox allow-scripts allow-forms; ${this.ancestors()}`,
      'X-Content-Type-Options': 'nosniff',
      'X-DNS-Prefetch-Control': 'off',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    };
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!LOCAL_HOST.test(req.headers.host || '')) return say(res, 403, 'Local requests only');
    const url = new URL(req.url || '/', 'http://localhost');
    const page = req.method === 'GET' ? PAGE_PATH.exec(url.pathname) : null;
    if (page) {
      const html = this.pages.get(page[1]);
      if (html === undefined) return say(res, 404, 'This page is gone. Close it and open it again.');
      this.pages.delete(page[1]);
      this.pages.set(page[1], html);
      const framed = framedPage(html);
      res.writeHead(200, this.pageHeaders());
      res.end(framed);
      return;
    }
    const now = req.method === 'GET' ? WRITING_PATH.exec(url.pathname) : null;
    if (now) {
      const w = this.writing.get(now[1]);
      if (!w) return say(res, 404, 'This page is gone.');
      res.writeHead(200, this.pageHeaders());
      res.write(w.html);
      if (w.done) return void res.end();
      w.to.add(res);
      res.on('close', () => w.to.delete(res));
      return;
    }
    // The ticket in the path is the key, minted by POST /api/computers/:id/screen.
    const sbx = SBX_PATH.exec(url.pathname);
    if (!sbx) return say(res, 404, 'Not found');
    const t = this.screens.checkTicket(sbx[1]);
    if (!t || t.who !== 'local') return say(res, 403, 'Expired. Open the sandbox again.');
    try {
      const { port } = await this.screens.target(t.id);
      proxyHttp(req, res, port, (sbx[2] || '/') + url.search, { 'content-security-policy': this.ancestors() });
    } catch (e) {
      say(res, 409, (e as Error).message || 'The sandbox is not running');
    }
  }

  private async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      // An address that can't be read is refused, not thrown.
      return refuse(socket, 400);
    }
    const sbx = LOCAL_HOST.test(req.headers.host || '') ? SBX_PATH.exec(url.pathname) : null;
    const t = sbx && this.screens.checkTicket(sbx[1]);
    if (!sbx || !t || t.who !== 'local') return refuse(socket);
    try {
      const { port } = await this.screens.target(t.id);
      // Each connection (noVNC reconnects on its own) brings back whatever part of the screen stopped.
      void this.screens.healScreen(t.id);
      proxyUpgrade(req, socket, head, port, (sbx[2] || '/') + url.search);
    } catch {
      refuse(socket, 404);
    }
  }
}

function say(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(text);
}
