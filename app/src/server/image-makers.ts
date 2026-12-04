import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ImageMakerView, ImageMakersView, ImageServer, Project } from '../shared/types.js';
import { freeBytes, type LocalModels } from './local-models.js';
import { placeholderPng, type ImageRequest, type OpenAIImages } from './openai.js';
import { newId } from './store.js';
import { MAC, renameOver } from './platform.js';

export interface MadeBy {
  data: Buffer;
  mime: string;
  /** 'chatgpt' or 'key' for OpenAI, else the maker id. */
  madeBy: string;
  madeByName: string;
  /** Something the agent should know, such as reference images that were left out. */
  note?: string;
}

const SERVER_TIMEOUT = 10 * 60 * 1000;

/**
 * Which image maker draws for make_image. Agents never choose: the project's "Made by" wins,
 * else the Default from Settings, else the first one that's ready.
 *
 * Makers: OpenAI (openai.ts), models on this Mac (local-models.ts), and your own servers, which
 * are anything that answers OpenAI's images API (POST <url>/v1/images/generations).
 */
export class ImageMakers {
  private file: string;
  private cfg: { default?: string; servers: ImageServer[] };

  constructor(
    dataDir: string,
    readonly local: LocalModels,
    readonly openai?: OpenAIImages,
    private fx: typeof fetch = fetch,
    private fake = false,
  ) {
    this.file = path.join(dataDir, 'image-makers.json');
    this.cfg = { servers: [] };
    try {
      this.cfg = { servers: [], ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {}
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2), { mode: 0o600 });
    renameOver(tmp, this.file);
  }

  async makers(): Promise<ImageMakerView[]> {
    const out: ImageMakerView[] = [];
    if (this.openai) {
      const o = await this.openai.view();
      out.push({ id: 'openai', name: 'OpenAI', kind: 'online', ready: o.via !== 'none', detail: o.via === 'chatgpt' ? 'Your ChatGPT plan' : o.via === 'key' ? 'API key, billed per image' : 'Not set up' });
    }
    for (const m of await this.local.view()) {
      if (m.state === 'none') continue;
      const detail = m.state === 'ready' ? `On this ${MAC}` : m.state === 'installing' ? 'Installing' : m.state === 'paused' ? 'Install stopped' : "Install didn't finish";
      out.push({ id: 'local:' + m.id, name: m.name, kind: 'local', ready: m.state === 'ready', detail });
    }
    for (const s of this.cfg.servers) out.push({ id: 'server:' + s.id, name: s.name, kind: 'server', ready: true, detail: hostOf(s.url) });
    return out;
  }

  async view(): Promise<ImageMakersView> {
    return {
      default: this.cfg.default,
      makers: await this.makers(),
      local: await this.local.view(),
      servers: this.cfg.servers,
      mac: this.mac(),
      ...(this.local.unsupported() ? { localUnsupported: this.local.unsupported() } : {}),
    };
  }

  /** This Mac's memory and the free disk where models go. The fake engine can pretend (SURFERS_FAKE_MAC="64,512" GB) for screenshots. */
  mac(): { memoryGB: number; freeBytes: number } {
    const pretend = this.fake && /^(\d+),(\d+)$/.exec(process.env.SURFERS_FAKE_MAC || '');
    if (pretend) return { memoryGB: Number(pretend[1]), freeBytes: Number(pretend[2]) * 1e9 };
    return { memoryGB: Math.round(os.totalmem() / 2 ** 30), freeBytes: freeBytes(this.local.root) };
  }

  async summary(): Promise<{ default?: string; makers: ImageMakerView[] }> {
    return { default: this.cfg.default, makers: await this.makers() };
  }

  setDefault(id: string | null): void {
    if (id && !/^(openai|local:[\w-]+|server:[\w-]+)$/.test(id)) throw new Error('Unknown image maker');
    if (id) this.cfg.default = id;
    else delete this.cfg.default;
    this.save();
  }

  addServer(b: { name?: string; url?: string; model?: string }): ImageServer {
    const url = String(b.url || '').trim().replace(/\/+$/, '');
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error('Enter the server address, such as http://localhost:8080.');
    }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('The address must start with http:// or https://.');
    const name = String(b.name || '').trim().slice(0, 60) || u.host;
    const model = String(b.model || '').trim().slice(0, 120) || undefined;
    const s: ImageServer = { id: newId('srv').slice(4), name, url, ...(model ? { model } : {}) };
    this.cfg.servers.push(s);
    this.save();
    return s;
  }

  removeServer(id: string): void {
    this.cfg.servers = this.cfg.servers.filter((s) => s.id !== id);
    if (this.cfg.default === 'server:' + id) delete this.cfg.default;
    this.save();
  }

  /** Forget a maker that went away, such as a removed model. */
  forget(id: string): void {
    if (this.cfg.default === id) {
      delete this.cfg.default;
      this.save();
    }
  }

  /** The maker that draws for this project, or why none can. */
  async pick(p?: Pick<Project, 'madeBy'>): Promise<ImageMakerView> {
    const all = await this.makers();
    const want = p?.madeBy || this.cfg.default;
    if (want) {
      const m = all.find((x) => x.id === want);
      if (m?.ready) return m;
      const whose = p?.madeBy ? "This project's image maker" : 'The default image maker';
      throw new Error(`${whose}${m ? `, ${m.name},` : ''} isn't ready (${m ? m.detail.toLowerCase() : 'it was removed'}). Ask the owner to check Settings, Agents and models.`);
    }
    const first = all.find((x) => x.ready);
    if (!first) throw new Error('No image maker is set up. Ask the owner to set one up under Settings, Agents and models.');
    return first;
  }

  async make(p: Pick<Project, 'madeBy'> | undefined, req: ImageRequest): Promise<MadeBy> {
    if (!req.prompt.trim()) throw new Error('Describe the image first.');
    const maker = await this.pick(p);
    if (maker.id === 'openai') {
      const made = await this.openai!.make(req);
      return { data: made.data, mime: made.mime, madeBy: made.via, madeByName: 'OpenAI' };
    }
    if (maker.id.startsWith('local:')) {
      const id = maker.id.slice(6);
      const max = this.local.model(id).maxReferences;
      const refs = req.references || [];
      const data = await this.local.make(id, { ...req, references: refs.slice(0, max) });
      const note = refs.length > max ? (max ? `Only the first ${max} reference images were used.` : `${maker.name} can't use reference images, so they were left out.`) : undefined;
      return { data, mime: 'image/png', madeBy: maker.id, madeByName: maker.name, ...(note ? { note } : {}) };
    }
    const s = this.cfg.servers.find((x) => 'server:' + x.id === maker.id)!;
    const data = await this.viaServer(s, req);
    return { data, mime: sniffMime(data), madeBy: maker.id, madeByName: s.name, ...(req.references?.length ? { note: `${s.name} was sent the prompt only. Reference images were left out.` } : {}) };
  }

  /** OpenAI's images API shape, which many image servers answer. */
  private async viaServer(s: ImageServer, req: ImageRequest): Promise<Buffer> {
    if (this.fake) return placeholderPng(req.prompt);
    const base = s.url.replace(/\/v1$/, '');
    const size = req.size === 'landscape' ? '1536x1024' : req.size === 'portrait' ? '1024x1536' : '1024x1024';
    const signal = req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(SERVER_TIMEOUT)]) : AbortSignal.timeout(SERVER_TIMEOUT);
    const res = await this.fx(base + '/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(s.model ? { model: s.model } : {}), prompt: req.prompt, size, n: 1, response_format: 'b64_json' }),
      signal,
    }).catch((e) => {
      if (req.signal?.aborted) throw new Error('Stopped');
      throw new Error(`Couldn't reach ${s.name} at ${s.url}: ${(e as Error).message}`);
    });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) throw new Error(`${s.name} said: ${body?.error?.message || body?.error || res.status}`);
    const item = body?.data?.[0];
    if (item?.b64_json) return Buffer.from(item.b64_json, 'base64');
    if (typeof item?.url === 'string' && /^https?:\/\//.test(item.url)) {
      const img = await this.fx(item.url, { signal });
      if (!img.ok) throw new Error(`${s.name} gave an image link that didn't load (${img.status}).`);
      return Buffer.from(await img.arrayBuffer());
    }
    throw new Error(`${s.name} sent no image.`);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function sniffMime(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'GIF8') return 'image/gif';
  if (b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return 'image/png';
}
