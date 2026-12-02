import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { DevView, RecordedCall } from '../shared/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
/** Recording turns itself off after this long, so it is never left on by accident. */
export const RECORD_FOR = DAY;
const MAX_BYTES = 1024 * 1024 * 1024;
const KEEP_DAYS = [1, 7, 30];

/**
 * Developer mode is in builds made from source (`make` writes dist/build.json) and with
 * SURFERS_DEV_TOOLS=1. A public release build leaves both out, so the switch never shows there.
 */
export function devToolsBuilt(): boolean {
  if (process.env.SURFERS_DEV_TOOLS === '1') return true;
  if (process.env.SURFERS_DEV_TOOLS === '0') return false;
  try {
    return JSON.parse(fs.readFileSync(path.join(here, '..', 'build.json'), 'utf8')).devTools === true;
  } catch {
    return false;
  }
}

/** Replaces every secret in `text` with a label. Longest first, so a secret inside another is not half-replaced. */
export function hideSecrets(text: string, secrets: { value: string; label: string }[]): string {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (s.value.length < 8) continue;
    out = out.split(s.value).join(`[hidden: ${s.label}]`);
  }
  return out;
}

const DROP_HEADERS = new Set(['x-api-key', 'authorization', 'cookie', 'set-cookie', 'proxy-authorization']);

function headersOf(h: Record<string, string | string[] | undefined> | Headers, secrets: { value: string; label: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (k: string, v: string) => (out[k] = DROP_HEADERS.has(k.toLowerCase()) ? '[hidden]' : hideSecrets(v, secrets));
  if (h instanceof Headers) h.forEach((v, k) => add(k, v));
  else for (const [k, v] of Object.entries(h)) if (v !== undefined) add(k, Array.isArray(v) ? v.join(', ') : v);
  return out;
}

interface Active {
  file: string;
  secrets: { value: string; label: string }[];
}

interface Settings {
  until?: number;
  keepDays: number;
}

/**
 * Records the raw requests the Claude Code process sends to the Claude API, and the replies.
 * While recording, each run gets a base URL on a local relay. The relay passes every request
 * on unchanged and appends one line per call to recordings/<project>/<run>.jsonl, with
 * auth headers and your saved secrets taken out first.
 */
export class Recorder {
  readonly built = devToolsBuilt();
  readonly dir: string;
  private settingsFile: string;
  private settings: Settings = { keepDays: 7 };
  private server?: http.Server;
  private port = 0;
  private active = new Map<string, Active>();
  private sweepTimer?: NodeJS.Timeout;

  constructor(dataDir: string, private upstream = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', private fx: typeof fetch = fetch) {
    this.dir = path.join(dataDir, 'recordings');
    this.settingsFile = path.join(this.dir, 'settings.json');
    try {
      this.settings = { ...this.settings, ...JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) };
    } catch {}
    if (this.built) {
      void this.sweep();
      this.sweepTimer = setInterval(() => void this.sweep(), DAY);
      this.sweepTimer.unref();
    }
  }

  get recording(): boolean {
    return this.built && !!this.settings.until && this.settings.until > Date.now();
  }

  private save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings), { mode: 0o600 });
  }

  async view(): Promise<DevView> {
    const files = await this.files();
    return {
      recording: this.recording,
      until: this.recording ? this.settings.until : undefined,
      keepDays: this.settings.keepDays,
      runs: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
    };
  }

  async update(b: { recording?: unknown; keepDays?: unknown }): Promise<DevView> {
    if (typeof b.recording === 'boolean') this.settings.until = b.recording ? Date.now() + RECORD_FOR : undefined;
    if (KEEP_DAYS.includes(Number(b.keepDays))) this.settings.keepDays = Number(b.keepDays);
    this.save();
    await this.sweep();
    return this.view();
  }

  /**
   * Starts recording one run, if recording is on. Returns the base URL the run should use
   * and the recording's id, or null. Call the returned stop() when the run ends.
   */
  async begin(projectId: string, secrets: { value: string; label: string }[]): Promise<{ id: string; baseUrl: string; stop: () => void } | null> {
    if (!this.recording) return null;
    await this.listen();
    const id = 'rec_' + crypto.randomBytes(9).toString('hex');
    const folder = path.join(this.dir, safe(projectId));
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, id + '.jsonl');
    fs.writeFileSync(file, '', { mode: 0o600 });
    this.active.set(id, { file, secrets });
    // The Claude Code process can still make a call or two after the run's result, so the URL stays open a minute.
    return { id, baseUrl: `http://127.0.0.1:${this.port}/${id}`, stop: () => void setTimeout(() => this.active.delete(id), 60_000).unref() };
  }

  /** One recorded run's calls, oldest first. */
  async read(projectId: string, id: string): Promise<RecordedCall[]> {
    if (!/^rec_[0-9a-f]+$/.test(id)) return [];
    const text = await fs.promises.readFile(path.join(this.dir, safe(projectId), id + '.jsonl'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as RecordedCall];
        } catch {
          return [];
        }
      })
      .sort((a, b) => a.at - b.at);
  }

  async dropProject(projectId: string) {
    await fs.promises.rm(path.join(this.dir, safe(projectId)), { recursive: true, force: true });
  }

  async dropAll() {
    for (const f of await this.files()) if (!this.active.has(path.basename(f.path, '.jsonl'))) await fs.promises.rm(f.path, { force: true });
    return this.view();
  }

  close() {
    clearInterval(this.sweepTimer);
    this.server?.close();
  }

  private async files(): Promise<{ path: string; size: number; mtime: number }[]> {
    const out: { path: string; size: number; mtime: number }[] = [];
    const dirs = await fs.promises.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const folder = path.join(this.dir, d.name);
      for (const f of await fs.promises.readdir(folder).catch(() => [] as string[])) {
        if (!f.endsWith('.jsonl')) continue;
        const st = await fs.promises.stat(path.join(folder, f)).catch(() => null);
        if (st) out.push({ path: path.join(folder, f), size: st.size, mtime: st.mtimeMs });
      }
    }
    return out;
  }

  /** Deletes recordings older than the chosen age, then the oldest ones while over the size cap. */
  async sweep() {
    const files = (await this.files()).sort((a, b) => a.mtime - b.mtime);
    const cutoff = Date.now() - this.settings.keepDays * DAY;
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files) {
      if (this.active.has(path.basename(f.path, '.jsonl'))) continue;
      if (f.mtime >= cutoff && total <= MAX_BYTES) continue;
      await fs.promises.rm(f.path, { force: true });
      total -= f.size;
    }
  }

  private listen(): Promise<void> {
    if (this.server) return Promise.resolve();
    const server = http.createServer((req, res) => void this.relay(req, res));
    this.server = server;
    return new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () => {
        this.port = (server.address() as { port: number }).port;
        resolve();
      }),
    );
  }

  private async relay(req: http.IncomingMessage, res: http.ServerResponse) {
    const m = (req.url || '').match(/^\/(rec_[0-9a-f]+)(\/.*)$/);
    const rec = m && this.active.get(m[1]);
    if (!m || !rec) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      // fetch decompresses replies itself; asking for plain bytes keeps the recording readable.
      if (v === undefined || ['host', 'connection', 'content-length', 'accept-encoding'].includes(k)) continue;
      headers[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    const call: RecordedCall = {
      at: Date.now(),
      ms: 0,
      method: req.method || 'GET',
      path: m[2],
      reqHeaders: headersOf(req.headers, rec.secrets),
      reqBody: hideSecrets(body.toString('utf8'), rec.secrets),
      resHeaders: {},
      resBody: '',
    };
    let resText = '';
    try {
      const r = await this.fx(this.upstream.replace(/\/$/, '') + m[2], {
        method: call.method,
        headers,
        body: ['GET', 'HEAD'].includes(call.method) ? undefined : body,
      });
      const out: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v;
      });
      res.writeHead(r.status, out);
      call.status = r.status;
      call.resHeaders = headersOf(r.headers, rec.secrets);
      if (r.body) {
        const dec = new TextDecoder();
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          resText += dec.decode(value, { stream: true });
          res.write(value);
        }
      }
      res.end();
    } catch (e) {
      call.error = (e as Error).message;
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The recording relay could not reach Claude: ' + call.error } }));
    }
    call.ms = Date.now() - call.at;
    call.resBody = hideSecrets(resText, rec.secrets);
    await fs.promises.appendFile(rec.file, JSON.stringify(call) + '\n').catch(() => {});
  }
}

function safe(id: string): string {
  return id.replace(/[^\w-]/g, '_');
}
