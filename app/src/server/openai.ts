import { execFile, type ChildProcess } from 'node:child_process';
import { codexExecArgs } from './codex-engine.js';
import { CODEX_VERSION, CodexCopies, type CodexHooks, findOwnBinary, signedByOpenAI } from './codex-copies.js';
import { clearTemp, findProgramFile, isWin, RM_TREE, spawnProgram, startLine, tarProgram, killTree } from './platform.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ImageBackend, OpenAIView } from '../shared/types.js';
import type { Secrets } from './secrets.js';

/**
 * Images from OpenAI, for the make_image tool. Two ways to pay:
 *
 * - chatgpt: OpenAI's Codex CLI, signed in with your ChatGPT plan. Codex has a built-in image
 *   tool that counts against the plan, not an API bill. Read in Codex's source (openai/codex,
 *   Nov 2026): the tool is on by default, off on the Free plan, and only works with a ChatGPT
 *   sign-in. It saves each image under $CODEX_HOME/generated_images/<session>/<call>.png.
 *   Codex keeps its own folder in our data folder (CODEX_HOME), so your own Codex sign-in, if
 *   you have one, is left alone. On a Mac its sign-in goes in the Keychain.
 *   Codex is ~380 MB, so the app downloads it the first time you sign in instead of shipping it.
 *   Newer versions come by themselves, after a test on this computer (codex-copies.ts).
 * - key: an OpenAI API key (Keychain), calling the Images API directly. Billed per image.
 *
 * Not run against real OpenAI yet: this was built without a ChatGPT account or key.
 */

/** The Images API model for the API key path. */
export const API_IMAGE_MODEL = 'gpt-image-2';
const RUN_TIMEOUT = 5 * 60 * 1000;
const SIGN_IN_TIMEOUT = 10 * 60 * 1000;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

export type ImageSize = 'square' | 'landscape' | 'portrait';

export interface MadeImage {
  data: Buffer;
  mime: string;
  via: ImageBackend;
}

export interface ImageRequest {
  prompt: string;
  size?: ImageSize;
  /** Image files to start from or match, already checked to be ones the agent may read. */
  references?: string[];
  signal?: AbortSignal;
}

export class OpenAIImages {
  /** Codex's own folder: its sign-in (on a Mac only a pointer; the token is in the Keychain), sessions and images. */
  readonly home: string;
  private copies: CodexCopies;
  /** Codex's updates can wait for the download of a sign-in, and the other way round: one at a time. */
  private fetching: Promise<unknown> = Promise.resolve();
  private install: { state: 'installing' | 'failed'; progress?: number; error?: string; since?: number } | null = null;
  private login: { child?: ChildProcess; url?: string; error?: string; timer?: NodeJS.Timeout } | null = null;
  private signedIn: { at: number; value: boolean } | null = null;
  /** The download under way, so a second caller waits for it instead of going on without Codex. */
  private installing: Promise<void> | null = null;
  /** The sign-in being started (Codex may be downloading first), so a second click doesn't start another. */
  private starting: Promise<void> | null = null;
  /** Goes up on every cancel, so a sign-in cancelled while Codex downloads doesn't carry on afterwards. */
  private signInRun = 0;
  /** Fake mode (SURFERS_ENGINE=fake): no downloads or network, a drawn placeholder image. */
  private fakeSignedIn = false;

  constructor(
    dataDir: string,
    private secrets: Secrets,
    private fx: typeof fetch = fetch,
    readonly fake = false,
    hooks?: CodexHooks,
  ) {
    this.home = path.join(dataDir, 'codex', 'home');
    this.copies = new CodexCopies(path.join(dataDir, 'codex', 'bin'), fake ? undefined : hooks, (bin) => this.loggedIn(bin));
  }

  // ---------- Codex ----------

  /** Codex to run: the app's own copy, else one you installed (Homebrew, npm) that passed the test. */
  codexPath(): string | undefined {
    if (this.fake) return this.install ? undefined : '/fake/codex';
    const own = this.copies.current();
    if (own) return this.copies.bin(own);
    const yours = this.yourCodex();
    return yours && this.copies.allows(yours) ? yours : undefined;
  }

  private yourCodex(): string | undefined {
    // Windows: codex.exe, or npm's codex.cmd (platform.ts).
    if (isWin) return findProgramFile('codex');
    const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
    for (const d of dirs) {
      const p = path.join(d, 'codex');
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch {}
    }
    return undefined;
  }

  /** Resolves once codexPath() is final: a Codex you installed yourself is tested before its first use. */
  async ready(): Promise<void> {
    if (this.fake || this.copies.current()) return;
    const yours = this.yourCodex();
    if (yours) await this.copies.vet(yours, () => this.installCodex());
  }

  /** A copy didn't start or list its models. True when the app went back to the last working one (codex-copies.ts). */
  async broke(bin: string): Promise<boolean> {
    const back = !this.fake && (await this.copies.broke(bin));
    if (back) this.signedIn = null;
    return back;
  }

  /** The Codex in use, for Settings: the app's own version with its spare, or the file of one you installed. */
  codexInUse(): { version?: string; bin?: string; spare?: string } | undefined {
    if (this.fake) return undefined;
    const version = this.copies.current();
    if (version) return { version, spare: this.copies.spare() };
    const bin = this.codexPath();
    return bin ? { bin } : undefined;
  }

  /** What to offer now that `latest` is out: a version to update to, or why the one in use stays. */
  codexNext(latest: string | undefined): { version?: string; held?: string } {
    const version = this.copies.next(latest);
    return { version, ...(latest && latest !== version && this.copies.why(latest) ? { held: this.copies.why(latest) } : {}) };
  }

  codexRecheck(): Promise<void> {
    return this.copies.recheck();
  }

  /**
   * Downloads a newer Codex beside the one in use, tests it, and only then uses it for new turns. kept: it didn't pass,
   * or didn't work with your sign-in, and why.
   */
  updateCodex(version: string, testing?: () => void): Promise<{ version?: string; kept?: string }> {
    return this.oneAtATime(async () => {
      const dir = await this.fetchCodex(version, () => undefined);
      try {
        // The version this Surfers was written against needs no test.
        if (version !== CODEX_VERSION) {
          testing?.();
          const why = await this.copies.test(version, dir);
          if (why) return { version: this.copies.current(), kept: why };
        }
        this.copies.keep(dir, version);
      } finally {
        clearTemp(dir);
      }
      this.copies.use(version);
      this.signedIn = null;
      // With your real sign-in, which the test never touches.
      if (await this.copies.broke(this.copies.bin(version)!, true)) return { version: this.copies.current(), kept: this.copies.why(version) };
      return { version };
    });
  }

  /** You'd rather have the version before this one. */
  codexBack(): { from: string; to: string } | undefined {
    this.signedIn = null;
    return this.copies.back();
  }

  /** Lets a refused version be tried again. */
  codexForgive(version: string): void {
    this.copies.forgive(version);
  }

  onChange?: () => void;

  /** Downloads the Codex this Surfers was written against, for a computer that has none. */
  installCodex(): Promise<void> {
    return (this.installing ||= this.downloadCodex().finally(() => {
      this.installing = null;
      this.onChange?.();
    }));
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const p = this.fetching.then(work, work);
    this.fetching = p.catch(() => undefined);
    return p;
  }

  private async downloadCodex(): Promise<void> {
    this.install = { state: 'installing', progress: 0, since: Date.now() };
    try {
      if (this.fake) await new Promise((r) => setTimeout(r, 300));
      else {
        await this.oneAtATime(async () => {
          const dir = await this.fetchCodex(CODEX_VERSION, (pct) => this.install && (this.install.progress = pct));
          this.copies.keep(dir, CODEX_VERSION);
          this.copies.use(CODEX_VERSION);
        });
      }
      this.install = null;
    } catch (e) {
      this.install = { state: 'failed', error: (e as Error).message };
      throw e;
    }
  }

  /** Downloads a Codex from npm and unpacks it, checked against npm's checksum and, on a Mac, OpenAI's signature. Returns its folder. */
  private async fetchCodex(version: string, progress: (pct: number) => void): Promise<string> {
    const tmp = path.join(this.copies.root, `.download-${process.pid}`);
    try {
      const meta = await this.fx(`https://registry.npmjs.org/@openai/codex/${version}-${npmPlatform()}`);
      if (!meta.ok) throw new Error(`npm answered ${meta.status}`);
      const dist = ((await meta.json()) as any)?.dist;
      const [algo, want] = String(dist?.integrity || '').split('-');
      if (algo !== 'sha512' || !want || !/^https:\/\/registry\.npmjs\.org\//.test(dist?.tarball || '')) throw new Error('npm sent no checksum for Codex');
      const res = await this.fx(dist.tarball);
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
      const total = Number(res.headers.get('content-length')) || 0;
      fs.rmSync(tmp, RM_TREE);
      fs.mkdirSync(tmp, { recursive: true });
      const tgz = path.join(tmp, 'codex.tgz');
      const out = fs.createWriteStream(tgz);
      const hash = crypto.createHash('sha512');
      let got = 0;
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        got += chunk.length;
        if (total) progress(Math.min(99, Math.floor((got / total) * 100)));
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
      if (hash.digest('base64') !== want) throw new Error('The download did not match npm’s checksum, so it was thrown away');
      await run(tarProgram(), ['-xzf', tgz, '-C', tmp]);
      fs.rmSync(tgz);
      const bin = findOwnBinary(tmp);
      if (!bin) throw new Error('Codex was not in the download');
      if (!(await this.signed(bin))) throw new Error('The download isn’t signed by OpenAI, so it was thrown away');
      return tmp;
    } catch (e) {
      clearTemp(tmp);
      throw e;
    }
  }

  /** Tests download a stand-in that nobody signed. */
  signed = signedByOpenAI;

  /** -c flags every Codex call gets, so sign-in, status and runs agree on where the sign-in lives. */
  private config(): string[] {
    const store = process.platform === 'darwin' ? 'keyring' : 'file';
    return ['-c', `cli_auth_credentials_store="${store}"`];
  }

  private env(): NodeJS.ProcessEnv {
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    // No OpenAI key from your shell: that would switch Codex to API billing, where its image tool is off.
    const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...rest } = process.env;
    return { ...rest, CODEX_HOME: this.home };
  }

  /** Signed in to ChatGPT through Codex. Asks Codex at most every 15 seconds. */
  async chatgptSignedIn(fresh = false): Promise<boolean> {
    if (this.fake) return this.fakeSignedIn;
    if (!fresh && this.signedIn && Date.now() - this.signedIn.at < 15_000) return this.signedIn.value;
    const was = this.signedIn?.value;
    await this.ready();
    const bin = this.codexPath();
    let value = !!bin && (await this.loggedIn(bin));
    // The sign-in is gone. If the last working copy still sees it, this version lost it, not you.
    if (bin && was && !value && (await this.broke(bin))) value = true;
    this.signedIn = { at: Date.now(), value };
    return value;
  }

  private async loggedIn(bin: string): Promise<boolean> {
    const out = await run(bin, [...this.config(), 'login', 'status'], { env: this.env(), timeout: 15_000 }).catch((e) => String(e.message || ''));
    return /Logged in using ChatGPT/i.test(out);
  }

  /**
   * Starts Codex's ChatGPT sign-in. Codex opens OpenAI's page in your browser and waits for it on localhost.
   * Downloads Codex first when it's missing; a failed download shows as the sign-in's error. A second call
   * while one is starting joins it.
   */
  startSignIn(): Promise<void> {
    return (this.starting ||= this.beginSignIn().finally(() => (this.starting = null)));
  }

  private async beginSignIn(): Promise<void> {
    this.cancelSignIn();
    const run = this.signInRun;
    await this.ready();
    if (run !== this.signInRun) return;
    if (!this.codexPath()) {
      try {
        await this.installCodex();
      } catch (e) {
        if (run === this.signInRun) {
          this.login = { error: `Couldn’t download Codex. ${(e as Error).message}` };
          this.onChange?.();
        }
        return;
      }
      if (run !== this.signInRun) return;
    }
    const login: NonNullable<OpenAIImages['login']> = {};
    this.login = login;
    if (this.fake) {
      // SURFERS_FAKE_CODEX_SIGNIN=fail shows a failed sign-in; SURFERS_FAKE_SIGNIN_MS sets how long it takes.
      const fail = process.env.SURFERS_FAKE_CODEX_SIGNIN === 'fail';
      login.timer = setTimeout(() => {
        if (fail) {
          login.error = 'Codex couldn’t reach OpenAI. Check your internet connection.';
          this.onChange?.();
          return;
        }
        this.fakeSignedIn = true;
        this.login = null;
        this.onChange?.();
      }, Number(process.env.SURFERS_FAKE_SIGNIN_MS) || 2500);
      return;
    }
    const child = spawnProgram(this.codexPath()!, [...this.config(), 'login'], { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    login.child = child;
    let said = '';
    // Codex opens OpenAI's page itself and prints the link too ("If your browser did not open…").
    // We keep the link for "Open the page again".
    const onOut = (d: Buffer) => {
      said += d.toString();
      login.url ||= said.match(/https:\/\/[\w.-]*(openai|chatgpt)\.com\/[^\s"'<>]+/)?.[0];
    };
    child.stdout!.on('data', onOut);
    child.stderr!.on('data', onOut);
    login.timer = setTimeout(() => {
      login.error = 'Sign-in took too long. Try again.';
      killTree(child);
    }, SIGN_IN_TIMEOUT);
    child.on('close', (code) => {
      clearTimeout(login.timer);
      this.signedIn = null;
      if (this.login !== login) return;
      if (code === 0) this.login = null;
      else login.error ||= lastLine(said) || 'Sign-in did not finish.';
      login.child = undefined;
      this.onChange?.();
    });
    child.on('error', (e) => {
      login.error = e.message;
      this.onChange?.();
    });
  }

  cancelSignIn(): void {
    this.signInRun++;
    if (!this.login) return;
    clearTimeout(this.login.timer);
    killTree(this.login.child);
    this.login = null;
  }

  /** A sign-in is under way (or still downloading Codex), or the last one failed and its error is still showing. */
  get signingIn(): boolean {
    return !!this.login || !!this.starting;
  }

  /** Opens the sign-in page again, for when the browser window got lost. */
  signInUrl(): string | undefined {
    return this.login?.url;
  }

  async signOut(): Promise<void> {
    this.cancelSignIn();
    this.signedIn = null;
    if (this.fake) {
      this.fakeSignedIn = false;
      return;
    }
    const bin = this.codexPath();
    if (bin) await run(bin, [...this.config(), 'logout'], { env: this.env(), timeout: 15_000 }).catch(() => '');
  }

  async view(): Promise<OpenAIView> {
    const [chatgpt, key] = await Promise.all([this.chatgptSignedIn(), this.secrets.get('openai').then(Boolean)]);
    const codex: OpenAIView['codex'] = this.install ? { ...this.install } : this.codexPath() ? { state: 'ready' } : { state: 'missing' };
    const signIn: OpenAIView['signIn'] = !this.login ? undefined : this.login.error ? { status: 'error', error: this.login.error } : { status: 'waiting', url: this.login.url };
    return { via: chatgpt ? 'chatgpt' : key ? 'key' : 'none', chatgpt, key, codex, signIn };
  }

  // ---------- making images ----------

  async make(req: ImageRequest): Promise<MadeImage> {
    if (!req.prompt.trim()) throw new Error('Describe the image first.');
    if (await this.chatgptSignedIn()) return this.viaCodex(req);
    const key = await this.secrets.get('openai');
    if (key) return this.viaApi(req, key);
    throw new Error('OpenAI is not set up. Ask the owner to sign in with ChatGPT under Settings, AI.');
  }

  private async viaCodex(req: ImageRequest): Promise<MadeImage> {
    if (this.fake) return { data: placeholderPng(req.prompt), mime: 'image/png', via: 'chatgpt' };
    const bin = this.codexPath();
    if (!bin) throw new Error('Codex is missing. Sign in with ChatGPT again under Settings, AI.');
    const work = path.join(this.home, 'work');
    fs.mkdirSync(work, { recursive: true });
    const started = Date.now() - 1000;
    const shape = req.size === 'landscape' ? 'Landscape, about 3:2.' : req.size === 'portrait' ? 'Portrait, about 2:3.' : req.size === 'square' ? 'Square.' : '';
    const prompt = [
      'Make exactly one image with your image generation tool. Do not run commands, write code or edit files.',
      req.references?.length ? 'Use the attached images as references.' : '',
      'When the image is done, reply with one short line describing it.',
      '',
      'Image request:',
      req.prompt.trim(),
      shape,
    ].filter((l, i) => l || i === 3).join('\n');
    const args = codexExecArgs(work, prompt, req.references);
    const out = await run(bin, args, { env: this.env(), timeout: RUN_TIMEOUT, signal: req.signal }).catch((e) => {
      if (req.signal?.aborted) throw new Error('Stopped');
      return String(e.stdout || '') + '\n' + String(e.message || '');
    });
    const file = newestImage(path.join(this.home, 'generated_images'), started);
    if (!file) throw new Error('Codex made no image: ' + (codexError(out) || 'no reason given') + '.');
    return { data: fs.readFileSync(file), mime: file.endsWith('.gif') ? 'image/gif' : 'image/png', via: 'chatgpt' };
  }

  private async viaApi(req: ImageRequest, key: string): Promise<MadeImage> {
    if (this.fake) return { data: placeholderPng(req.prompt), mime: 'image/png', via: 'key' };
    const size = req.size === 'landscape' ? '1536x1024' : req.size === 'portrait' ? '1024x1536' : req.size === 'square' ? '1024x1024' : 'auto';
    const headers = { Authorization: 'Bearer ' + key };
    let res: Response;
    if (req.references?.length) {
      const form = new FormData();
      form.set('model', API_IMAGE_MODEL);
      form.set('prompt', req.prompt);
      form.set('size', size);
      for (const r of req.references) form.append('image[]', new Blob([fs.readFileSync(r)], { type: mimeOf(r) }), path.basename(r));
      res = await this.fx('https://api.openai.com/v1/images/edits', { method: 'POST', headers, body: form, signal: req.signal });
    } else {
      res = await this.fx('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: API_IMAGE_MODEL, prompt: req.prompt, size, n: 1 }),
        signal: req.signal,
      });
    }
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) throw new Error('OpenAI said: ' + (body?.error?.message || res.status));
    const b64 = body?.data?.[0]?.b64_json;
    if (!b64) throw new Error('OpenAI sent no image.');
    return { data: Buffer.from(b64, 'base64'), mime: 'image/png', via: 'key' };
  }

  /** Checks a pasted key with a free call (the models list) before saving it. */
  async saveKey(key: string): Promise<void> {
    if (!/^sk-[\w-]{20,}$/.test(key)) throw new Error('That does not look like an OpenAI API key. It starts with sk-.');
    if (!this.fake) {
      const res = await this.fx('https://api.openai.com/v1/models', { headers: { Authorization: 'Bearer ' + key } });
      if (res.status === 401) throw new Error('OpenAI did not accept that key.');
      if (!res.ok) throw new Error(`OpenAI answered ${res.status}. Try again in a moment.`);
    }
    await this.secrets.set('openai', key);
  }
}

// ---------- helpers ----------

function npmPlatform(): string {
  const os = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : process.platform === 'win32' ? 'win32' : '';
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : '';
  if (!os || !arch) throw new Error(`Codex has no build for ${process.platform} ${process.arch}`);
  return `${os}-${arch}`;
}

/** The newest image file written under dir after `since`. */
export function newestImage(dir: string, since: number): string | undefined {
  let best: { p: string; t: number } | undefined;
  const walk = (d: string, depth: number) => {
    let names: fs.Dirent[] = [];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(d, n.name);
      if (n.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (n.isFile() && IMAGE_EXT.test(n.name)) {
        const t = fs.statSync(p).mtimeMs;
        if (t >= since && (!best || t > best.t)) best = { p, t };
      }
    }
  };
  walk(dir, 0);
  return best?.p;
}

/** The reason a Codex run gave, from its JSON lines: a failed turn, an error, or its last words. */
export function codexError(jsonl: string): string {
  let last = '';
  for (const line of jsonl.split('\n')) {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      if (/error/i.test(line) && line.trim()) last = line.trim();
      continue;
    }
    if (e?.type === 'turn.failed' && e.error?.message) return String(e.error.message);
    if (e?.type === 'error' && e.message) last = String(e.message);
    if (e?.type === 'item.completed' && e.item?.type === 'agent_message' && e.item.text) last = String(e.item.text);
    if (e?.type === 'item.completed' && e.item?.type === 'error' && e.item.message) last = String(e.item.message);
  }
  return last.replace(/\.$/, '').slice(0, 300);
}

function lastLine(s: string): string {
  return s.trim().split('\n').filter(Boolean).pop()?.slice(0, 200) || '';
}

function mimeOf(p: string): string {
  const e = path.extname(p).toLowerCase();
  return e === '.png' ? 'image/png' : e === '.gif' ? 'image/gif' : e === '.webp' ? 'image/webp' : 'image/jpeg';
}

function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const s = startLine(cmd, args);
      execFile(s.file, s.args, { env: opts.env, timeout: opts.timeout, signal: opts.signal, maxBuffer: 32 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: s.verbatim }, (err, stdout, stderr) => {
        const out = String(stdout) + String(stderr);
        if (err) reject(Object.assign(new Error(lastLine(String(stderr)) || err.message), { stdout: String(stdout) }));
        else resolve(out);
      });
    } catch (err) {
      reject(err);
    }
  });
}

/** A soft two-colour square for fake mode, so the chat shows a real PNG. Colours come from the prompt. */
export function placeholderPng(seed: string, size = 256): Buffer {
  const h = crypto.createHash('md5').update(seed).digest();
  const a = [h[0], h[1], h[2]].map((v) => 120 + (v % 120));
  const b = [h[3], h[4], h[5]].map((v) => 60 + (v % 120));
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - size / 2, dy = y - size * 0.55;
      const blob = dx * dx / 0.9 + dy * dy < (size * 0.28) ** 2;
      const t = (x + y) / (2 * size);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = blob ? 250 : Math.round(a[c] * (1 - t) + b[c] * t);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
