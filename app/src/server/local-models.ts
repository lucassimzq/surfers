import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CatalogModel, HubModel, InstallStep, LocalModelView, ModelFile } from '../shared/types.js';
import { CATALOG } from './image-catalog.js';
import { placeholderPng, type ImageRequest } from './openai.js';
import { RM_TREE, MAC, renameOver } from './platform.js';

/**
 * Image models that run on this Mac, for make_image.
 *
 * Everything lives in <data>/models and nothing touches your own Python or Homebrew:
 *
 *   tools/uv/<version>/uv   uv, from its official wheel on PyPI, checked against PyPI's SHA-256
 *   tools/python, cache     the Python uv downloads, and its package cache
 *   envs/<model>/           a private Python with the model's runner, pinned to one version
 *   weights/<model>/        the model files, each checked against its pinned size and SHA-256
 *   images/                 test images
 *   installed.json          what is installed, the licence you accepted, how long the test took
 *
 * An image is one run of the runner's command. The runner (h3-image-mlx) already splits each
 * image into stages that each free their memory when done, so nothing stays loaded between images.
 *
 * Not run on a Mac yet: this was built in a Linux container where MLX can't run.
 */

export const UV_VERSION = '0.13.9';
const RUN_TIMEOUT = 20 * 60 * 1000;
const TEST_PROMPT = 'A yellow enamel teapot and a white cup on a blue wooden table.';

interface Installed {
  variant: string;
  /** partial: stopped part way; the next install picks up where it left off. */
  state: 'ready' | 'partial';
  accepted?: number;
  testSeconds?: number;
}

interface Job {
  variant: string;
  step: InstallStep;
  done?: number;
  total?: number;
  abort: AbortController;
}

export interface LocalOptions {
  fx?: typeof fetch;
  /** SURFERS_ENGINE=fake: installs are pretend and images are drawn placeholders. */
  fake?: boolean;
  catalog?: CatalogModel[];
  /** A uv to use instead of downloading one (tests). */
  uv?: string;
  hub?: string;
  pypi?: string;
  /** Extra environment for uv and the runner (tests). */
  env?: NodeJS.ProcessEnv;
}

export class LocalModels {
  readonly root: string;
  private file: string;
  private saved: { models: Record<string, Installed> };
  private jobs = new Map<string, Job>();
  private errors = new Map<string, string>();
  private fx: typeof fetch;
  private list: CatalogModel[];
  /** Called when an install moves on, so the app can refresh. */
  onChange: () => void = () => undefined;

  constructor(dataDir: string, private opts: LocalOptions = {}) {
    this.root = path.join(dataDir, 'models');
    this.file = path.join(this.root, 'installed.json');
    this.fx = opts.fx || fetch;
    this.list = opts.catalog || CATALOG;
    this.saved = { models: {} };
    try {
      this.saved = { models: {}, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {}
  }

  get fake(): boolean {
    return !!this.opts.fake;
  }

  catalog(): CatalogModel[] {
    return this.list;
  }

  model(id: string): CatalogModel {
    const m = this.list.find((x) => x.id === id);
    if (!m) throw new Error('No such model');
    return m;
  }

  weightsDir(id: string): string {
    return path.join(this.root, 'weights', id);
  }

  private envDir(id: string): string {
    return path.join(this.root, 'envs', id);
  }

  private save(): void {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.saved, null, 2), { mode: 0o600 });
    renameOver(tmp, this.file);
  }

  ready(id: string): boolean {
    return this.saved.models[id]?.state === 'ready' && !this.jobs.has(id);
  }

  async view(): Promise<LocalModelView[]> {
    return this.list.map((m) => {
      const s = this.saved.models[m.id];
      const job = this.jobs.get(m.id);
      const err = this.errors.get(m.id);
      const state: LocalModelView['state'] = job ? 'installing' : err ? 'failed' : s?.state === 'ready' ? 'ready' : s ? 'paused' : 'none';
      const variants = m.variants.map(({ files, args: _a, ...v }) => ({ ...v, bytes: files.reduce((n, f) => n + f.bytes, 0) }));
      const variant = job?.variant || s?.variant;
      const out: LocalModelView = { ...m, variants, state, variant, accepted: !!s?.accepted, testSeconds: s?.testSeconds };
      if (job) Object.assign(out, { step: job.step, done: job.done, total: job.total });
      if (err) out.error = err;
      if (state === 'paused' && variant) {
        const files = m.variants.find((v) => v.id === variant)?.files || [];
        out.done = this.bytesOnDisk(m.id, files);
        out.total = files.reduce((n, f) => n + f.bytes, 0);
      }
      if (state !== 'none') out.used = this.bytesOnDisk(m.id);
      return out;
    });
  }

  /** Bytes of model files on disk, finished or part downloaded. */
  private bytesOnDisk(id: string, only?: ModelFile[]): number {
    const dir = this.weightsDir(id);
    const size = (p: string) => {
      try {
        return fs.statSync(p).size;
      } catch {
        return 0;
      }
    };
    if (only) return only.reduce((n, f) => n + (size(path.join(dir, f.path)) || size(path.join(dir, f.path) + '.part')), 0);
    let n = 0;
    const walk = (d: string) => {
      for (const e of safeReaddir(d)) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) n += size(p);
      }
    };
    walk(dir);
    return n;
  }

  // ---------- installing ----------

  /**
   * Why models can't run on this computer, when they can't: they run on MLX, which is built for Macs, and the
   * install uses a Mac's tools. Windows gets told so instead of an install that fails halfway. Never on the fake engine.
   */
  unsupported(): string | undefined {
    if (this.opts.fake || this.opts.uv || process.platform !== 'win32') return undefined;
    return 'Image models that run on your own computer need a Mac for now. On Windows, use OpenAI or your own image server.';
  }

  /** Starts installing in the background. Picks up a stopped install where it left off. */
  install(id: string, variantId: string, accept: boolean, freeBytes: number): void {
    const no = this.unsupported();
    if (no) throw new Error(no);
    const m = this.model(id);
    const v = m.variants.find((x) => x.id === variantId);
    if (!v) throw new Error('No such size');
    if (this.jobs.has(id)) return;
    const s = this.saved.models[id];
    if (!accept && !s?.accepted) throw new Error('Accept the licence first.');
    const need = v.files.reduce((n, f) => n + f.bytes, 0) - this.bytesOnDisk(id, v.files);
    if (need > freeBytes) throw new Error(`Needs ${gb(need)} more free disk. This ${MAC} has ${gb(freeBytes)} free.`);
    this.saved.models[id] = { ...s, variant: v.id, state: 'partial', accepted: s?.accepted || Date.now() };
    delete this.saved.models[id].testSeconds;
    this.save();
    this.errors.delete(id);
    const job: Job = { variant: v.id, step: 'tools', abort: new AbortController() };
    this.jobs.set(id, job);
    this.onChange();
    void this.runInstall(m, v.id, job)
      .then(() => {
        this.saved.models[id] = { ...this.saved.models[id], state: 'ready' };
        this.save();
      })
      .catch((e) => {
        if (!job.abort.signal.aborted) this.errors.set(id, String((e as Error).message || e));
      })
      .finally(() => {
        this.jobs.delete(id);
        this.onChange();
      });
  }

  /** Stops an install. Finished files and the part of the one downloading are kept for next time. */
  pause(id: string): void {
    const job = this.jobs.get(id);
    if (job) job.abort.abort();
  }

  /** Deletes the model's files and its Python. uv and its cache stay for other models. */
  async remove(id: string): Promise<void> {
    this.pause(id);
    while (this.jobs.has(id)) await new Promise((r) => setTimeout(r, 50));
    await fs.promises.rm(this.weightsDir(id), { recursive: true, force: true });
    await fs.promises.rm(this.envDir(id), { recursive: true, force: true });
    delete this.saved.models[id];
    this.errors.delete(id);
    this.save();
    this.onChange();
  }

  private async runInstall(m: CatalogModel, variantId: string, job: Job): Promise<void> {
    const v = m.variants.find((x) => x.id === variantId)!;
    const signal = job.abort.signal;
    const tick = (step: InstallStep, done?: number, total?: number) => {
      Object.assign(job, { step, done, total });
      this.onChange();
    };
    if (this.fake) return this.fakeInstall(m, v.files, tick, signal);
    tick('tools');
    const uv = await this.ensureUv(signal);
    tick('runtime');
    await this.ensureRuntime(m, uv, signal);
    const total = v.files.reduce((n, f) => n + f.bytes, 0);
    tick('weights', this.bytesOnDisk(m.id, v.files), total);
    let last = 0;
    await downloadFiles(v.files, this.weightsDir(m.id), {
      fx: this.fx,
      signal,
      onBytes: (done) => {
        job.done = done;
        if (Date.now() - last > 500) {
          last = Date.now();
          this.onChange();
        }
      },
    });
    tick('test');
    const started = Date.now();
    const png = await this.run(m, v.id, { prompt: TEST_PROMPT, width: 512, height: 512, signal });
    fs.mkdirSync(path.join(this.root, 'images'), { recursive: true });
    fs.writeFileSync(path.join(this.root, 'images', `test-${m.id}.png`), png);
    this.saved.models[m.id].testSeconds = Math.round((Date.now() - started) / 1000);
  }

  private async fakeInstall(m: CatalogModel, files: ModelFile[], tick: (s: InstallStep, d?: number, t?: number) => void, signal: AbortSignal): Promise<void> {
    const wait = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Stopped'))), { once: true });
      });
    const total = files.reduce((n, f) => n + f.bytes, 0);
    tick('tools');
    await wait(500);
    tick('runtime');
    await wait(700);
    for (let i = 1; i <= 20; i++) {
      tick('weights', Math.round((total * i) / 20), total);
      await wait(150);
    }
    tick('test');
    await wait(800);
    this.saved.models[m.id].testSeconds = 48;
  }

  /** uv: the app's own copy, from the official wheel on PyPI, checked against PyPI's SHA-256. */
  private async ensureUv(signal: AbortSignal): Promise<string> {
    if (this.opts.uv) return this.opts.uv;
    const dir = path.join(this.root, 'tools', 'uv', UV_VERSION);
    const bin = path.join(dir, 'uv');
    if (fs.existsSync(bin)) return bin;
    const res = await this.fx(`${this.opts.pypi || 'https://pypi.org'}/pypi/uv/${UV_VERSION}/json`, { signal });
    if (!res.ok) throw new Error(`Could not reach PyPI to get uv (${res.status}).`);
    const meta = (await res.json()) as { urls: { filename: string; url: string; digests: { sha256: string } }[] };
    const want = uvWheelTag();
    const wheel = meta.urls.find((u) => u.filename.endsWith('.whl') && want.test(u.filename));
    if (!wheel) throw new Error(`uv has no build for ${process.platform} ${process.arch}.`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-uv-'));
    try {
      const whl = path.join(tmp, wheel.filename);
      await downloadFiles([{ path: wheel.filename, bytes: -1, sha256: wheel.digests.sha256, urls: [wheel.url] }], tmp, { fx: this.fx, signal });
      await execp('unzip', ['-o', '-q', whl, '*.data/scripts/uv', '-d', tmp]);
      const found = safeReaddir(tmp).find((e) => e.isDirectory() && e.name.endsWith('.data'));
      const src = found && path.join(tmp, found.name, 'scripts', 'uv');
      if (!src || !fs.existsSync(src)) throw new Error('The uv download had no uv inside.');
      fs.chmodSync(src, 0o755);
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const stage = dir + '.tmp';
      fs.rmSync(stage, RM_TREE);
      fs.mkdirSync(stage);
      renameOver(src, path.join(stage, 'uv'));
      fs.rmSync(dir, RM_TREE);
      renameOver(stage, dir);
      return bin;
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
  }

  private uvEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      UV_CACHE_DIR: path.join(this.root, 'tools', 'cache'),
      UV_PYTHON_INSTALL_DIR: path.join(this.root, 'tools', 'python'),
      UV_NO_CONFIG: '1',
      VIRTUAL_ENV: '',
      ...this.opts.env,
    };
  }

  /** A private Python with the runner installed, pinned. Skipped when it's already there. */
  private async ensureRuntime(m: CatalogModel, uv: string, signal: AbortSignal): Promise<void> {
    const env = this.envDir(m.id);
    const marker = path.join(env, '.surfers-runner');
    // Envs set up before the rename have the marker as .ao-runner.
    if (!fs.existsSync(marker) && fs.existsSync(path.join(env, '.ao-runner'))) renameOver(path.join(env, '.ao-runner'), marker);
    const want = JSON.stringify(m.runner.packages);
    if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === want && fs.existsSync(this.command(m))) return;
    fs.mkdirSync(path.dirname(env), { recursive: true });
    await execp(uv, ['venv', '--clear', '--python', m.runner.python, env], { env: this.uvEnv(), signal }).catch(failed('Could not set up Python'));
    await execp(uv, ['pip', 'install', '--python', path.join(env, 'bin', 'python'), ...m.runner.packages], { env: this.uvEnv(), signal }).catch(
      failed(`Could not install ${m.runner.name}`),
    );
    if (!fs.existsSync(this.command(m))) throw new Error(`${m.runner.name} installed without its ${m.runner.command} command.`);
    fs.writeFileSync(marker, want);
  }

  private command(m: CatalogModel): string {
    return path.join(this.envDir(m.id), 'bin', m.runner.command);
  }

  // ---------- making images ----------

  async make(id: string, req: ImageRequest): Promise<Buffer> {
    if (!this.ready(id)) throw new Error(`${this.model(id).name} isn't installed on this ${MAC} yet.`);
    const [width, height] = req.size === 'landscape' ? [1536, 1024] : req.size === 'portrait' ? [1024, 1536] : [1024, 1024];
    return this.run(this.model(id), this.saved.models[id].variant, { prompt: req.prompt, width, height, references: req.references, signal: req.signal });
  }

  /** "Make a test image" in Settings: makes one and records how long it took. */
  async test(id: string): Promise<number> {
    const m = this.model(id);
    if (!this.ready(id)) throw new Error(`${m.name} isn't installed yet.`);
    const started = Date.now();
    const png = await this.run(m, this.saved.models[id].variant, { prompt: TEST_PROMPT, width: 512, height: 512 });
    fs.mkdirSync(path.join(this.root, 'images'), { recursive: true });
    fs.writeFileSync(path.join(this.root, 'images', `test-${id}.png`), png);
    const secs = this.fake ? 48 : Math.round((Date.now() - started) / 1000);
    this.saved.models[id].testSeconds = secs;
    this.save();
    this.onChange();
    return secs;
  }

  private async run(m: CatalogModel, variantId: string, r: { prompt: string; width: number; height: number; references?: string[]; signal?: AbortSignal }): Promise<Buffer> {
    if (!r.prompt.trim()) throw new Error('Describe the image first.');
    if (this.fake) return placeholderPng(r.prompt);
    const v = m.variants.find((x) => x.id === variantId);
    if (!v) throw new Error('That size is no longer in the list. Install it again.');
    const refs = (r.references || []).slice(0, m.maxReferences);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-img-'));
    const output = path.join(tmp, 'image.png');
    const vars: Record<string, string> = { weights: this.weightsDir(m.id), output, prompt: r.prompt, width: String(r.width), height: String(r.height), seed: String(crypto.randomInt(1, 2 ** 31 - 1)) };
    // One pass, so a prompt that contains "{output}" stays as typed.
    const fill = (a: string, extra: Record<string, string> = {}) => a.replace(/\{(\w+)\}/g, (all, k: string) => ({ ...vars, ...extra })[k] ?? all);
    const args = [...m.runner.args.map((a) => fill(a)), ...v.args, ...refs.flatMap((p) => m.runner.referenceArgs.map((a) => fill(a, { path: p })))];
    try {
      await execp(this.command(m), args, { env: { ...process.env, ...this.opts.env }, signal: r.signal, timeout: RUN_TIMEOUT }).catch((e) => {
        if (r.signal?.aborted) throw new Error('Stopped');
        throw new Error(`${m.name} made no image: ${lastLine(e.stderr) || e.message}`);
      });
      if (!fs.existsSync(output)) throw new Error(`${m.name} made no image.`);
      return fs.readFileSync(output);
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
  }

  // ---------- Hugging Face search ----------

  /** Text-to-image models on Hugging Face, most downloaded first, each matched to a catalog entry if one covers it. */
  async search(q: string): Promise<HubModel[]> {
    const query = q.trim().slice(0, 100);
    if (this.fake) return fakeHub(query, this.list);
    const u = new URL('/api/models', this.opts.hub || 'https://huggingface.co');
    if (query) u.searchParams.set('search', query);
    u.searchParams.set('pipeline_tag', 'text-to-image');
    u.searchParams.set('sort', 'downloads');
    u.searchParams.set('limit', '20');
    const res = await this.fx(u, { signal: AbortSignal.timeout(15000) }).catch(() => {
      throw new Error("Couldn't reach Hugging Face.");
    });
    if (!res.ok) throw new Error(`Hugging Face answered ${res.status}.`);
    const rows = (await res.json()) as { id?: string; modelId?: string; downloads?: number; likes?: number }[];
    return (Array.isArray(rows) ? rows : []).filter((r) => r.id || r.modelId).map((r) => this.hubModel(String(r.id || r.modelId), r.downloads, r.likes));
  }

  private hubModel(id: string, downloads = 0, likes = 0): HubModel {
    const hit = this.list.find((m) => m.repos.some((r) => r.toLowerCase() === id.toLowerCase()));
    return { id, author: id.split('/')[0], downloads, likes, ...(hit ? { catalog: hit.id } : {}) };
  }
}

// ---------- downloads ----------

/**
 * Downloads files into dir, each to <name>.part first. A stopped download picks up from its .part
 * with an HTTP Range request. Each file is checked against its SHA-256 (and size, when known)
 * before it gets its real name. If one URL fails, the next is tried.
 */
export async function downloadFiles(files: ModelFile[], dir: string, o: { fx?: typeof fetch; signal?: AbortSignal; onBytes?: (done: number) => void }): Promise<void> {
  const fx = o.fx || fetch;
  let base = 0;
  for (const f of files) {
    const dest = path.join(dir, f.path);
    if (!dest.startsWith(path.resolve(dir) + path.sep)) throw new Error('Bad file name in the model list');
    if (fs.existsSync(dest) && (f.bytes < 0 || fs.statSync(dest).size === f.bytes)) {
      base += Math.max(0, f.bytes);
      o.onBytes?.(base);
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let lastErr: Error | undefined;
    for (const url of f.urls) {
      try {
        await downloadOne(fx, url, dest, f, o.signal, (n) => o.onBytes?.(base + n));
        lastErr = undefined;
        break;
      } catch (e) {
        if (o.signal?.aborted) throw new Error('Stopped');
        lastErr = e as Error;
      }
    }
    if (lastErr) throw new Error(`Could not download ${path.basename(f.path)}: ${lastErr.message}`);
    base += Math.max(0, f.bytes);
  }
}

async function downloadOne(fx: typeof fetch, url: string, dest: string, f: ModelFile, signal: AbortSignal | undefined, onBytes: (n: number) => void): Promise<void> {
  const part = dest + '.part';
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (f.bytes >= 0 && have > f.bytes) {
    fs.rmSync(part);
    have = 0;
  }
  const hash = crypto.createHash('sha256');
  if (have) await new Promise<void>((resolve, reject) => fs.createReadStream(part).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject));
  if (f.bytes < 0 || have < f.bytes) {
    const res = await fx(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    if (have && res.status !== 206) {
      // The server sent the whole file: start over.
      return downloadFresh(res, part, dest, f, signal, onBytes);
    }
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    try {
      let n = have;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        n += chunk.length;
        if (f.bytes >= 0 && n > f.bytes) throw new Error('the file is bigger than expected');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
        onBytes(n);
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
  }
  finish(part, dest, f, hash.digest('hex'));
}

async function downloadFresh(res: Response, part: string, dest: string, f: ModelFile, signal: AbortSignal | undefined, onBytes: (n: number) => void): Promise<void> {
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part, { flags: 'w' });
  try {
    let n = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal?.aborted) throw new Error('Stopped');
      n += chunk.length;
      if (f.bytes >= 0 && n > f.bytes) throw new Error('the file is bigger than expected');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r));
      onBytes(n);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  finish(part, dest, f, hash.digest('hex'));
}

function finish(part: string, dest: string, f: ModelFile, sha: string): void {
  const size = fs.statSync(part).size;
  if (f.bytes >= 0 && size !== f.bytes) throw new Error('the download stopped early. Try again to pick up where it left off.');
  if (sha !== f.sha256.toLowerCase()) {
    fs.rmSync(part, { force: true });
    throw new Error("the file didn't match its checksum, so it was deleted");
  }
  renameOver(part, dest);
}

// ---------- helpers ----------

function uvWheelTag(): RegExp {
  const { platform, arch } = process;
  if (platform === 'darwin') return arch === 'arm64' ? /macosx_\d+_\d+_arm64/ : /macosx_\d+_\d+_x86_64/;
  if (platform === 'linux') return arch === 'arm64' ? /manylinux[\w.]*aarch64/ : /manylinux[\w.]*x86_64/;
  return /^$/;
}

function execp(cmd: string, args: string[], o: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; timeout?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: o.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout = (stdout + d).slice(-20000)));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-20000)));
    const kill = () => child.kill('SIGTERM');
    o.signal?.addEventListener('abort', kill, { once: true });
    const timer = o.timeout ? setTimeout(kill, o.timeout) : undefined;
    child.on('error', (e) => reject(Object.assign(e, { stdout, stderr })));
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      o.signal?.removeEventListener('abort', kill);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(o.signal?.aborted ? 'Stopped' : `${path.basename(cmd)} exited with ${code}`), { stdout, stderr }));
    });
  });
}

const failed = (what: string) => (e: { message: string; stderr?: string }) => {
  throw new Error(`${what}: ${lastLine(e.stderr) || e.message}`);
};

function lastLine(s?: string): string {
  return (
    String(s || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('{'))
      .pop() || ''
  ).slice(0, 300);
}

function safeReaddir(d: string): fs.Dirent[] {
  try {
    return fs.readdirSync(d, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function gb(bytes: number): string {
  const g = bytes / 1e9;
  return g >= 10 ? `${Math.round(g)} GB` : `${g.toFixed(1)} GB`;
}

/** Free disk where the models go, in bytes. */
export function freeBytes(dir: string): number {
  for (let d = dir; ; d = path.dirname(d)) {
    try {
      const s = fs.statfsSync(d);
      return s.bavail * s.bsize;
    } catch {
      if (d === path.dirname(d)) return 0;
    }
  }
}

function fakeHub(q: string, list: CatalogModel[]): HubModel[] {
  const rows: HubModel[] = [
    { id: 'MiniMaxAI/MiniMax-H3-Image', author: 'MiniMaxAI', downloads: 182000, likes: 2400 },
    { id: 'Comfy-Org/MiniMax-H3-Image', author: 'Comfy-Org', downloads: 96000, likes: 610 },
    { id: 'example-lab/fast-image-turbo', author: 'example-lab', downloads: 54000, likes: 880 },
    { id: 'someone/sketch-style-lora', author: 'someone', downloads: 3100, likes: 75 },
  ];
  const hits = rows.filter((r) => !q || r.id.toLowerCase().includes(q.toLowerCase()));
  return hits.map((r) => {
    const hit = list.find((m) => m.repos.some((x) => x.toLowerCase() === r.id.toLowerCase()));
    return hit ? { ...r, catalog: hit.id } : r;
  });
}

