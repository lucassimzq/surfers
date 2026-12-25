/**
 * surfers-node: lightweight daemon that turns any Linux VPS, container, or Windows PC into a remote
 * Surfers sandbox computer. Connects outbound over WSS to relay.heysurfers.com with X25519 +
 * ChaCha20-Poly1305 end-to-end encryption — zero open ports, zero Tailscale, and the exact same
 * protocol for BYO VPS, spare Windows PCs, and future Surfers Cloud sandboxes.
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { firstKeys, newKeyPair, open, Parts, Replays, seal, sharedKey, split, type KeyPair, type KnownKeys } from '../server/relay-crypto.js';
import { SandboxPage, describeFields } from '../server/sandbox-page.js';
import { Desktop } from '../server/desktop.js';
import { KEEP_SCREEN_UP, MAX_FILE, VIEWPORTS, type ActionResult, type ComputerAction, type FileInfo } from '../server/sandboxes.js';
import type { SandboxExecResult, SandboxViewport } from '../shared/types.js';
import type { NodeDriver, NodeFrame, NodeInfo, NodeRequest, NodeResponse } from './protocol.js';
import { WindowsDesktopDriver } from './win-driver.js';

export interface NodeSaved {
  relayUrl: string;
  deviceId: string;
  token: string;
  keys: KeyPair;
  name: string;
  shell: boolean;
  viewport: SandboxViewport;
  /** The key each device of the account was first seen with (firstKeys). */
  known?: KnownKeys;
}

interface RelayPeer {
  id: string;
  name: string;
  kind: string;
  publicKey: string;
  state?: 'approved' | 'waiting' | 'denied';
}

export interface SurfersNodeOpts {
  relayUrl: string;
  dataDir: string;
  name?: string;
  /**
   * false (--no-shell or SURFERS_NODE_SHELL=0): shell commands stay off for as long as this process runs, whatever
   * was saved at pairing and whatever a paired device asks for later. true or left out: the saved setting decides.
   */
  shell?: boolean;
  viewport?: SandboxViewport;
  downloadsDir?: string;
  cdpPorts?: number[];
  driver?: NodeDriver;
  log?: (msg: string) => void;
}

const DEFAULT_RELAY = 'https://relay.heysurfers.com';
const PING_MS = 20_000;

export function pairNumberOf(publicKey: string): string {
  const h = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest();
  return String(((h[0]! << 8) | h[1]!) % 100).padStart(2, '0');
}

export class SurfersNode {
  readonly relayUrl: string;
  readonly dataDir: string;
  private saved: NodeSaved | null = null;
  private peers = new Map<string, RelayPeer>();
  private keyCache = new Map<string, Buffer>();
  private parts = new Parts();
  /** Requests already run, so one the relay recorded can't be run again. */
  private replays = new Replays();
  private ws: WebSocket | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private driver: NodeDriver;
  private log: (msg: string) => void;
  onState: (state: 'connecting' | 'online' | 'offline' | 'revoked') => void = () => {};

  constructor(opts: SurfersNodeOpts) {
    this.relayUrl = (opts.relayUrl || DEFAULT_RELAY).replace(/\/$/, '');
    this.dataDir = opts.dataDir;
    this.log = opts.log || ((m) => console.log(`[surfers-node] ${m}`));
    this.saved = this.loadSaved();
    // --no-shell is the owner's word on this computer: it beats the saved setting and nobody can turn it back on
    // from afar. The saved setting is left as it was, so starting without the flag brings back what was chosen.
    const shellLocked = opts.shell === false;
    const driverOpts = {
      name: this.saved?.name || opts.name || os.hostname(),
      shell: shellLocked ? false : (this.saved?.shell ?? true),
      shellLocked,
      viewport: this.saved?.viewport || opts.viewport || '1440x900',
      downloadsDir: opts.downloadsDir,
      onConfigChange: (patch: { shell?: boolean; viewport?: SandboxViewport }) => {
        if (!this.saved) return;
        if (patch.shell !== undefined && !shellLocked) this.saved.shell = patch.shell;
        if (patch.viewport !== undefined) this.saved.viewport = patch.viewport;
        this.saveState(this.saved);
      },
    };
    this.driver =
      opts.driver ||
      (process.platform === 'win32'
        ? new WindowsDesktopDriver({ ...driverOpts, dataDir: this.dataDir, cdpPorts: opts.cdpPorts })
        : new LocalDesktopDriver(driverOpts));
  }

  private stateFile() {
    return path.join(this.dataDir, 'node.json');
  }

  private loadSaved(): NodeSaved | null {
    try {
      const j = JSON.parse(fs.readFileSync(this.stateFile(), 'utf8'));
      if (j && j.deviceId && j.token && j.keys?.publicKey && j.keys?.privateKey) return j as NodeSaved;
    } catch {
      /* first run */
    }
    return null;
  }

  private saveState(s: NodeSaved) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.stateFile(), JSON.stringify(s, null, 2), { mode: 0o600 });
  }

  get state(): NodeSaved | null {
    return this.saved;
  }

  /** Claims a pairing code from the Relay (long and random; older ones were 6 digits), waits for approval if required, and saves credentials. */
  async pair(code: string, opts: { name?: string; shell?: boolean; viewport?: SandboxViewport; pollMs?: number } = {}): Promise<NodeSaved> {
    const keys = newKeyPair();
    const name = (opts.name || os.hostname() || (process.platform === 'win32' ? 'Windows PC' : 'Linux VPS')).trim().slice(0, 80);
    const res = await fetch(`${this.relayUrl}/v1/pair/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        device: {
          name,
          kind: 'computer',
          publicKey: keys.publicKey,
          model: `${os.platform()} ${os.arch()}`,
          osVersion: `${os.type()} ${os.release()}`.slice(0, 40),
          appVersion: 'node-1',
        },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      status?: string;
      token?: string;
      device?: { id: string; name: string };
      number?: string;
    };
    if (!res.ok || !body.token || !body.device?.id) {
      throw new Error(body.message || body.error || `Pairing failed (${res.status})`);
    }
    const saved: NodeSaved = {
      relayUrl: this.relayUrl,
      deviceId: body.device.id,
      token: body.token,
      keys,
      name: body.device.name || name,
      shell: opts.shell ?? true,
      viewport: opts.viewport || '1440x900',
    };
    this.saved = saved;
    this.saveState(saved);

    if (body.status === 'waiting_for_approval') {
      const num = body.number || pairNumberOf(keys.publicKey);
      this.log(`Security number: ${num} — allow "${saved.name}" on your Mac or iPhone.`);
      const pollMs = opts.pollMs ?? 2000;
      for (;;) {
        if (this.stopped) throw new Error('Cancelled');
        await new Promise((r) => setTimeout(r, pollMs));
        const check = await fetch(`${this.relayUrl}/v1/me`, { headers: { authorization: `Bearer ${saved.token}` } });
        const me = (await check.json().catch(() => ({}))) as { status?: string };
        if (me.status === 'approved') break;
        if (me.status === 'denied') throw new Error('Pairing was denied on your other device.');
        if (me.status === 'expired' || check.status === 401) throw new Error('Pairing request expired.');
      }
      this.log(`Approved! "${saved.name}" is linked to your Surfers account.`);
    } else {
      this.log(`Paired "${saved.name}" (${saved.deviceId}).`);
    }
    return saved;
  }

  /** Connects outbound to the Relay room and serves E2E sealed computer requests until stop(). */
  async start(): Promise<void> {
    if (!this.saved) throw new Error('Not paired yet. Run with --pair <code-from-Mac> first.');
    this.stopped = false;
    await this.refreshPeers();
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.pinger) clearInterval(this.pinger);
    this.retry = this.pinger = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.close(1000);
    this.driver.close?.();
    this.onState('offline');
  }

  private async refreshPeers(): Promise<void> {
    if (!this.saved) return;
    const res = await fetch(`${this.saved.relayUrl}/v1/me`, { headers: { authorization: `Bearer ${this.saved.token}` } });
    if (res.status === 401) {
      this.log('This server was removed from your Surfers account.');
      this.onState('revoked');
      this.stop();
      return;
    }
    if (!res.ok) return;
    const body = (await res.json()) as { devices?: RelayPeer[] };
    const { devices, known } = firstKeys(body.devices || [], this.saved.known);
    if (JSON.stringify(known) !== JSON.stringify(this.saved.known)) this.saveState(Object.assign(this.saved, { known }));
    this.peers.clear();
    this.keyCache.clear();
    for (const d of devices) {
      if (d.state === 'approved' || !d.state) this.peers.set(d.id, d);
    }
  }

  private connect() {
    if (this.stopped || !this.saved) return;
    const wsUrl = this.saved.relayUrl.replace(/^http/, 'ws') + '/v1/connect';
    this.onState('connecting');
    const ws = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${this.saved.token}` } });
    this.ws = ws;

    ws.on('open', () => {
      if (this.pinger) clearInterval(this.pinger);
      this.pinger = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}');
      }, PING_MS);
    });

    ws.on('message', (data) => {
      void this.onMessage(String(data));
    });

    ws.on('close', (code) => {
      if (this.pinger) clearInterval(this.pinger);
      this.pinger = null;
      if (this.ws === ws) this.ws = null;
      if (code === 4001) {
        this.log('Disconnected: removed from account.');
        this.onState('revoked');
        this.stopped = true;
        return;
      }
      this.onState('offline');
      if (!this.stopped) {
        this.retry = setTimeout(() => this.connect(), 3000);
      }
    });

    ws.on('error', () => {
      /* close event handles reconnect */
    });
  }

  private send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async onMessage(raw: string) {
    let m: { t?: string; from?: string; id?: string; data?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.t === 'hello') {
      await this.refreshPeers();
      this.onState('online');
      return;
    }
    if (m.t === 'devices') {
      await this.refreshPeers();
      return;
    }
    if (m.t === 'msg' && m.from && typeof m.data === 'string') {
      await this.onSealed(m.from, m.id || '', m.data);
    }
  }

  private async keyFor(deviceId: string): Promise<Buffer | null> {
    if (!this.saved || deviceId === this.saved.deviceId) return null;
    const cached = this.keyCache.get(deviceId);
    if (cached) return cached;
    let peer = this.peers.get(deviceId);
    if (!peer) {
      await this.refreshPeers();
      peer = this.peers.get(deviceId);
    }
    if (!peer) return null;
    const k = sharedKey(this.saved.keys, peer.publicKey);
    this.keyCache.set(deviceId, k);
    return k;
  }

  private async onSealed(from: string, id: string, data: string) {
    if (!this.saved) return;
    const whole = this.parts.add(`${from}\n${id}`, data);
    if (whole === null) return;
    const key = await this.keyFor(from);
    if (!key) return;
    const req = open(key, whole, from, this.saved.deviceId, id) as (NodeRequest & { ts?: unknown }) | null;
    if (!req || req.t !== 'node_req') return;
    // Only a Mac drives this computer. Another remote computer on the account, or a phone, never does.
    if (this.peers.get(from)?.kind !== 'mac') return;
    // Each request once, and not one sealed long ago. A Mac from before `ts` existed sends none: still once.
    const fresh = this.replays.check(from, id, req.ts);
    if (fresh === 'seen') return;

    let reply: NodeResponse;
    try {
      if (fresh === 'stale') throw Object.assign(new Error('This request is too old. Check that the clock on this server is right (NTP), and on your Mac.'), { status: 400 });
      const out = await this.dispatch(req);
      reply = { t: 'node_res', ok: true, data: out };
    } catch (e) {
      const err = e as Error & { status?: number };
      reply = { t: 'node_res', ok: false, error: err.message || 'Node action failed', ...(err.status ? { status: err.status } : {}) };
    }
    const sealed = seal(key, reply, this.saved.deviceId, from, id);
    for (const part of split(sealed)) this.send({ t: 'send', to: from, id, data: part });
  }

  private async dispatch(req: NodeRequest): Promise<unknown> {
    switch (req.op) {
      case 'info':
        return this.driver.info();
      case 'act':
        return this.driver.act(req.action);
      case 'exec':
        return this.driver.execShell(req.command, req.timeout);
      case 'frame':
        return this.driver.frame(req.quality);
      case 'files':
        return this.driver.files();
      case 'configure':
        return this.driver.configure({ shell: req.shell, viewport: req.viewport });
      default:
        throw Object.assign(new Error('Unknown node op'), { status: 400 });
    }
  }
}

/* ───────────── Local Linux desktop/Chromium/shell driver (runs inside VPS or container) ───────────── */

function runLocal(bin: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number; input?: Buffer } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = execFile(bin, args, { env: opts.env || process.env, timeout: opts.timeout ?? 30_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr: String(stderr || '') }));
      resolve(String(stdout));
    });
    if (opts.input) p.stdin?.end(opts.input);
  });
}

function runLocalBuf(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, encoding: 'buffer', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr: String(stderr || '') }));
      resolve(stdout as Buffer);
    });
  });
}

export class LocalDesktopDriver implements NodeDriver {
  private name: string;
  private shell: boolean;
  /** Started with --no-shell: shell stays off, and configure can't turn it on. */
  private shellLocked: boolean;
  private viewport: SandboxViewport;
  private downloadsDir: string;
  private desk?: Desktop;
  private onConfigChange?: (patch: { shell?: boolean; viewport?: SandboxViewport }) => void;

  constructor(opts: { name: string; shell: boolean; shellLocked?: boolean; viewport: SandboxViewport; downloadsDir?: string; onConfigChange?: (patch: { shell?: boolean; viewport?: SandboxViewport }) => void }) {
    this.name = opts.name;
    this.shellLocked = !!opts.shellLocked;
    this.shell = opts.shell && !this.shellLocked;
    this.viewport = opts.viewport;
    this.downloadsDir = opts.downloadsDir || path.join(os.homedir(), 'Downloads');
    this.onConfigChange = opts.onConfigChange;
  }

  private displayEnv(): NodeJS.ProcessEnv {
    return { ...process.env, DISPLAY: process.env.DISPLAY || ':1', HOME: os.homedir() };
  }

  async info(): Promise<NodeInfo> {
    const hasDisplay = await runLocal('xdotool', ['getdisplaygeometry'], { env: this.displayEnv(), timeout: 3000 }).then(() => true, () => false);
    return {
      name: this.name,
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      viewport: this.viewport,
      shell: this.shell,
      hasDisplay,
    };
  }

  async configure(patch: { shell?: boolean; viewport?: SandboxViewport }): Promise<NodeInfo> {
    if (patch.shell !== undefined && !this.shellLocked) this.shell = !!patch.shell;
    if (patch.viewport && VIEWPORTS.includes(patch.viewport)) {
      const changed = this.viewport !== patch.viewport;
      this.viewport = patch.viewport;
      if (changed) {
        await runLocal('sh', ['-c', `pkill -x x11vnc 2>/dev/null || true; pkill -x Xvfb 2>/dev/null || true; sleep 0.3; ${KEEP_SCREEN_UP}`], {
          env: { ...this.displayEnv(), SCREEN: this.viewport },
          timeout: 25_000,
        }).catch(() => undefined);
      }
    }
    this.onConfigChange?.(patch);
    return this.info();
  }

  async frame(quality = 55): Promise<NodeFrame> {
    const q = Math.max(20, Math.min(90, Math.round(quality)));
    const buf = await runLocalBuf('sh', ['-c', `scrot -o -q ${q} /tmp/surfers-node-frame.jpg && cat /tmp/surfers-node-frame.jpg`], this.displayEnv());
    const [w, h] = this.viewport.split('x').map(Number);
    return { image: buf.toString('base64'), width: w || 1440, height: h || 900 };
  }

  async files(): Promise<FileInfo[]> {
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    const entries = fs.readdirSync(this.downloadsDir, { withFileTypes: true });
    const out: { name: string; size: number; mtime: number }[] = [];
    for (const e of entries) {
      if (!e.isFile() || e.name.startsWith('.') || /\.(crdownload|part|tmp)$/.test(e.name)) continue;
      const st = fs.statSync(path.join(this.downloadsDir, e.name));
      out.push({ name: e.name, size: st.size, mtime: st.mtimeMs });
    }
    return out
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 50)
      .map(({ name, size }) => ({ name, size }));
  }

  async execShell(command: string, timeoutMs?: number): Promise<SandboxExecResult> {
    if (!this.shell) throw Object.assign(new Error('Shell access is turned off on this server.'), { status: 403 });
    const cmd = String(command || '').trim();
    if (!cmd) throw Object.assign(new Error('Give a command to run'), { status: 400 });
    const timeout = Math.max(1000, Math.min(120_000, Number(timeoutMs) || 30_000));
    return new Promise((resolve) => {
      execFile('sh', ['-c', 'if command -v bash >/dev/null 2>&1; then exec bash -lc "$1"; else exec sh -c "$1"; fi', '_', cmd], { env: this.displayEnv(), timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        const cap = (s: unknown) => {
          const t = String(s || '');
          return t.length > 32_000 ? t.slice(0, 32_000) + '\n…(truncated)' : t;
        };
        const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        const exitCode = !e ? 0 : typeof e.code === 'number' ? e.code : 1;
        resolve({ exitCode, stdout: cap(stdout), stderr: cap(stderr), ...(e?.killed ? { timedOut: true } : {}) });
      });
    });
  }

  private async frontPage(front = true): Promise<SandboxPage | null> {
    if (front) {
      const title = await runLocal('xdotool', ['getactivewindow', 'getwindowname'], { env: this.displayEnv(), timeout: 3000 }).catch(() => '');
      if (!/chromium|chrome/i.test(title)) return null;
    }
    return SandboxPage.open(9222).catch(() => null);
  }

  /** The screen actions (desktop.ts), run here on the display. */
  private desktop(): Desktop {
    if (this.desk?.viewport === this.viewport) return this.desk;
    const env = this.displayEnv();
    const d = new Desktop(
      {
        run: (cmd, opts) => runLocal(cmd[0], cmd.slice(1), { env, timeout: opts?.timeout }),
        bytes: (script) => runLocalBuf('sh', ['-c', script], env),
        page: (front) => this.frontPage(front),
        openUrl: async (url) => {
          await runLocal('sh', ['-c', 'BROWSER=$(command -v chromium || command -v chromium-browser || command -v google-chrome); "$BROWSER" --no-sandbox --user-data-dir="$HOME/.chromium" "$1" >/dev/null 2>&1 &', '_', url], { env });
        },
        // Not the live view's file (frame()), which may be written at the same moment.
        shotFile: '/tmp/surfers-node-shot.jpg',
      },
      this.viewport,
    );
    if (this.desk) d.pxPerClick = this.desk.pxPerClick;
    return (this.desk = d);
  }

  async act(a: ComputerAction): Promise<ActionResult> {
    const env = this.displayEnv();
    const desk = this.desktop();
    const screen = await desk.act(a);
    if (screen) return screen;
    const after = async (text: string, wait = 600) => ({ text, image: await desk.look(wait, 6) });
    const safeName = (n: unknown) => {
      const s = String(n || '');
      if (!s || s.includes('/') || s.startsWith('.') || s.length > 255) throw Object.assign(new Error('Give a file name from Downloads'), { status: 400 });
      return s;
    };

    switch (a.action) {
      case 'exec': {
        const res = await this.execShell(a.command, a.timeout);
        const out = [res.stdout, res.stderr ? `[stderr]\n${res.stderr}` : ''].filter(Boolean).join('\n').trim();
        const header = res.timedOut ? `Timed out (exit ${res.exitCode}).` : `Exit ${res.exitCode}.`;
        return { text: out ? `${header}\n${out}` : header };
      }
      case 'files': {
        const list = await this.files();
        return { text: list.length ? list.map((f) => `${f.name} (${f.size} B)`).join('\n') : 'Downloads is empty.' };
      }
      case 'open_file': {
        const name = safeName(a.name);
        const opener = /\.pdf$/i.test(name) ? 'mupdf' : 'xdg-open';
        await runLocal('sh', ['-c', 'cd "$1" && (nohup "$2" "$3" >/dev/null 2>&1 &)', '_', this.downloadsDir, opener, name], { env });
        return after('Opened ' + name + '.', 800);
      }
      case 'read_file': {
        const name = safeName(a.name);
        const full = path.join(this.downloadsDir, name);
        const buf = fs.readFileSync(full);
        if (buf.length > MAX_FILE) throw Object.assign(new Error('Files over 20 MB are not copied yet'), { status: 413 });
        return { text: `${name} (${buf.length} B)`, file: buf.toString('base64') };
      }
      case 'write_file': {
        const want = safeName(a.name);
        const buf = Buffer.from(String(a.file || ''), 'base64');
        if (buf.length > MAX_FILE) throw Object.assign(new Error('Files over 20 MB are not copied yet'), { status: 413 });
        fs.mkdirSync(this.downloadsDir, { recursive: true });
        let name = want;
        for (let n = 2; fs.existsSync(path.join(this.downloadsDir, name)); n++) {
          name = want.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        }
        fs.writeFileSync(path.join(this.downloadsDir, name), buf);
        return { text: `Copied ${name} into Downloads.`, name };
      }
      case 'attach_file': {
        const name = safeName(a.name);
        const page = await this.frontPage();
        if (!page) throw Object.assign(new Error('Chromium is not in front.'), { status: 409 });
        try {
          const fields = await page.fileFields();
          if (!fields.length) return after('This page has no upload field I can fill.', 100);
          const want = a.field === undefined ? (fields.length === 1 ? 1 : 0) : Math.round(Number(a.field));
          if (!want) return after(`This page has ${fields.length} upload fields:\n${describeFields(fields)}`, 100);
          await page.attach(want, path.join(this.downloadsDir, name));
          return after(`Put ${name} into upload field ${want}.`, 1200);
        } finally {
          page.close();
        }
      }
      default:
        throw Object.assign(new Error('Unknown action'), { status: 400 });
    }
  }
}
