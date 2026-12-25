/**
 * A step you finish in the browser that goes through the relay: signing in to Surfers, linking another way in, a Google
 * connector, the GitHub App.
 *
 * Before the browser opens, the app listens on an address only this computer can reach (http://127.0.0.1:<port>/back).
 * When you're done, the relay sends the browser there with a one-time code, and only that code collects the result
 * (docs/relay-api.md, "Back to the app"). The address is gone as soon as the step is over.
 *
 * A relay from before the code shows its own page instead, so it is also asked every 2 seconds.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const POLL_MS = Number(process.env.SURFERS_RELAY_POLL_MS) || 2000;
const STEP_MS = 10 * 60_000;

/** Where the browser comes back to. Goes in the relay's start call as it is. */
export interface BackHere {
  returnTo: 'local';
  port: number;
}

export interface Step<T> {
  /** Asks the relay for the link to open. */
  start: (back: BackHere) => Promise<{ flow: string; url: string; expiresAt?: number }>;
  /** Asks the relay once: the result, or undefined while it isn't there yet. Throws when it ended badly. */
  collect: (flow: string, code?: string) => Promise<T | undefined>;
  /** It worked. The page in the browser waits for this; a throw counts as failed. */
  done: (got: T) => unknown;
  /** It ended without a result. Not called for cancel(). */
  failed: (message: string) => unknown;
  /** What the browser shows once it worked. */
  title: string;
  timedOut: string;
}

type Outcome = { is: 'waiting' | 'done' | 'over' } | { is: 'failed'; message: string };

export class BrowserStep<T> {
  url = '';
  private flow = '';
  private code: string | undefined;
  private until = 0;
  private timer: NodeJS.Timeout | null = null;
  private asking: Promise<Outcome> | null = null;
  private over = false;

  private constructor(
    private readonly server: http.Server,
    private readonly step: Step<T>,
  ) {}

  /** Listens, then gets the link. Opening it (`url`) is up to the caller. */
  static async start<T>(step: Step<T>): Promise<BrowserStep<T>> {
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const it = new BrowserStep(server, step);
    server.on('request', (req, res) => {
      // An address that can't be read is refused, not thrown.
      it.back(req, res).catch(() => (res.headersSent ? void res.destroy() : void res.writeHead(400, { Connection: 'close' }).end()));
    });
    try {
      const { flow, url, expiresAt } = await step.start({ returnTo: 'local', port: (server.address() as AddressInfo).port });
      it.flow = flow;
      it.url = url;
      it.until = expiresAt || Date.now() + STEP_MS;
    } catch (e) {
      it.cancel();
      throw e;
    }
    it.wait();
    return it;
  }

  /** Ends it without a result, and without a word. */
  cancel() {
    this.stop();
    this.hangUp();
  }

  /** Over: nobody new gets in. A browser waiting for its page still gets it. */
  private stop() {
    this.over = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.server.close();
  }

  /** The browser holds its connection open for a while after the last page. */
  private hangUp() {
    setTimeout(() => this.server.closeAllConnections(), 1000).unref();
  }

  private fail(message: string): Outcome {
    this.cancel();
    this.step.failed(message);
    return { is: 'failed', message };
  }

  private wait() {
    this.timer = setTimeout(async () => {
      if (this.over) return;
      if (Date.now() > this.until) return void this.fail(this.step.timedOut);
      if ((await this.ask()).is === 'waiting' && !this.over) this.wait();
    }, POLL_MS);
  }

  /** One ask at a time: a code works once, so two asks with it would trip over each other. */
  private ask(): Promise<Outcome> {
    this.asking ??= this.askOnce().finally(() => (this.asking = null));
    return this.asking;
  }

  private async askOnce(): Promise<Outcome> {
    let got: T | undefined;
    try {
      got = await this.step.collect(this.flow, this.code);
    } catch (e) {
      if (this.over) return { is: 'over' };
      // Offline for a moment (or the relay is): ask again while there's time.
      if ((e as { status?: number }).status === 502) return { is: 'waiting' };
      return this.fail((e as Error).message || 'That didn’t finish. Try again.');
    }
    if (this.over) return { is: 'over' };
    if (got === undefined) return { is: 'waiting' };
    this.stop();
    try {
      await this.step.done(got);
    } catch (e) {
      return this.fail((e as Error).message || 'That didn’t finish. Try again.');
    }
    this.hangUp();
    return { is: 'done' };
  }

  /** The browser is back, with a code or with word that it didn't work (the relay then says why). */
  private async back(req: http.IncomingMessage, res: http.ServerResponse) {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname !== '/back') return void res.writeHead(404, { Connection: 'close' }).end();
    const old = () => closingPage(res, 400, 'This link is out of date', 'Go back to Surfers and try again.');
    if (this.over || u.searchParams.get('flow') !== this.flow) return old();
    this.code = u.searchParams.get('code') ?? this.code;
    // An ask without the code may be on its way: let it end first.
    if (this.asking) await this.asking;
    const out: Outcome = this.over ? { is: 'over' } : await this.ask();
    if (out.is === 'done') return closingPage(res, 200, this.step.title, 'Go back to Surfers. You can close this tab.');
    if (out.is === 'failed') return closingPage(res, 200, 'That didn’t work', out.message);
    if (out.is === 'waiting') return closingPage(res, 200, 'Almost there', 'Go back to Surfers. It finishes as soon as it reaches the internet.');
    return old();
  }
}

/** The small page a browser step ends on. */
export function closingPage(res: http.ServerResponse, status: number, title: string, body: string) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Referrer-Policy': 'no-referrer',
    Connection: 'close',
  });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;background:#FAFAF9;color:#141518;display:grid;place-items:center;height:100vh;margin:0}
@media (prefers-color-scheme:dark){body{background:#08080A;color:#F3F3F5}}div{text-align:center;padding:24px;max-width:440px}h1{font-size:19px;margin:0 0 6px}p{margin:0;opacity:.7}</style>
<div><h1>${esc(title)}</h1><p>${esc(body)}</p></div>`);
}
