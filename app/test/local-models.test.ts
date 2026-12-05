import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import type { CatalogModel } from '../src/shared/types';
import { LocalModels, downloadFiles, UV_VERSION } from '../src/server/local-models';
import { ImageMakers } from '../src/server/image-makers';
import { CATALOG } from '../src/server/image-catalog';
import { placeholderPng } from '../src/server/openai';

// Skipped on Windows for now: local image models are Mac only.
const WIN = process.platform === 'win32';

let tmp: string;
let servers: http.Server[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-local-'));
});

afterEach(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  servers = [];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Serves files by path, with Range support. `cut` stops a response after that many bytes, once. */
async function fileServer(files: Record<string, Buffer>, o: { noRange?: boolean; cut?: number; fail?: string[] } = {}) {
  const hits: { path: string; range?: string }[] = [];
  let cut = o.cut;
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    hits.push({ path: p, range: req.headers.range });
    const body = files[p];
    if (!body || o.fail?.includes(p)) return res.writeHead(404).end();
    const m = !o.noRange && /^bytes=(\d+)-$/.exec(String(req.headers.range || ''));
    const start = m ? Number(m[1]) : 0;
    let slice = body.subarray(start);
    if (m) res.writeHead(206, { 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`, 'Content-Length': slice.length });
    else res.writeHead(200, { 'Content-Length': slice.length });
    if (cut !== undefined) {
      slice = slice.subarray(0, cut);
      cut = undefined;
      res.write(slice);
      return void setTimeout(() => res.destroy(), 100);
    }
    res.end(slice);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  servers.push(srv);
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, hits };
}

describe('downloadFiles', () => {
  it('downloads, checks the SHA-256, and gives the file its real name', async () => {
    const a = crypto.randomBytes(5000);
    const s = await fileServer({ '/a.bin': a });
    const seen: number[] = [];
    await downloadFiles([{ path: 'sub/a.bin', bytes: a.length, sha256: sha(a), urls: [s.url + '/a.bin'] }], tmp, { onBytes: (n) => seen.push(n) });
    expect(fs.readFileSync(path.join(tmp, 'sub/a.bin')).equals(a)).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'sub/a.bin.part'))).toBe(false);
    expect(seen.at(-1)).toBe(a.length);
  });

  it('picks up a stopped download with a Range request', async () => {
    const a = crypto.randomBytes(200_000);
    const s = await fileServer({ '/a.bin': a }, { cut: 70_000 });
    const f = { path: 'a.bin', bytes: a.length, sha256: sha(a), urls: [s.url + '/a.bin'] };
    await expect(downloadFiles([f], tmp, {})).rejects.toThrow();
    const part = fs.statSync(path.join(tmp, 'a.bin.part')).size;
    expect(part).toBeGreaterThan(0);
    expect(part).toBeLessThan(a.length);
    await downloadFiles([f], tmp, {});
    expect(s.hits.at(-1)!.range).toBe(`bytes=${part}-`);
    expect(fs.readFileSync(path.join(tmp, 'a.bin')).equals(a)).toBe(true);
  });

  it('starts over when the server ignores Range', async () => {
    const a = crypto.randomBytes(10_000);
    fs.writeFileSync(path.join(tmp, 'a.bin.part'), a.subarray(0, 4000));
    const s = await fileServer({ '/a.bin': a }, { noRange: true });
    await downloadFiles([{ path: 'a.bin', bytes: a.length, sha256: sha(a), urls: [s.url + '/a.bin'] }], tmp, {});
    expect(fs.readFileSync(path.join(tmp, 'a.bin')).equals(a)).toBe(true);
  });

  it('deletes a file that does not match its checksum', async () => {
    const a = crypto.randomBytes(1000);
    const s = await fileServer({ '/a.bin': a });
    await expect(downloadFiles([{ path: 'a.bin', bytes: a.length, sha256: sha(Buffer.from('other')), urls: [s.url + '/a.bin'] }], tmp, {})).rejects.toThrow(/checksum/);
    expect(fs.existsSync(path.join(tmp, 'a.bin'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'a.bin.part'))).toBe(false);
  });

  it('tries the next URL when one fails', async () => {
    const a = crypto.randomBytes(1000);
    const s = await fileServer({ '/a.bin': a }, { fail: ['/a.bin'] });
    const t = await fileServer({ '/b.bin': a });
    await downloadFiles([{ path: 'a.bin', bytes: a.length, sha256: sha(a), urls: [s.url + '/a.bin', t.url + '/b.bin'] }], tmp, {});
    expect(fs.readFileSync(path.join(tmp, 'a.bin')).equals(a)).toBe(true);
  });

  it('refuses file names that leave the folder', async () => {
    await expect(downloadFiles([{ path: '../x', bytes: 1, sha256: 'x', urls: ['http://127.0.0.1:1/x'] }], tmp, {})).rejects.toThrow(/Bad file name/);
  });
});

describe('catalog', () => {
  it('pins H3-Image to the runner version its file list came from', () => {
    const h3 = CATALOG.find((m) => m.id === 'h3-image')!;
    expect(h3.runner.packages).toEqual(['h3-image-mlx==0.1.0a9']);
    for (const v of h3.variants) for (const f of v.files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.urls[0]).toMatch(/^https:\/\/huggingface\.co\//);
      expect(f.bytes).toBeGreaterThan(0);
    }
    const total = (id: string) => h3.variants.find((v) => v.id === id)!.files.reduce((n, f) => n + f.bytes, 0);
    expect(total('int8')).toBe(49296196495);
    expect(total('bf16')).toBe(92916491959);
  });
});

/** A catalog entry that installs the fake runner from test/fixtures with real uv. */
function fakeCatalog(weightsUrl: string, weights: Buffer): CatalogModel[] {
  return [
    {
      id: 'fake',
      kind: 'image',
      name: 'Fake model',
      by: 'Tests',
      does: 'Text to image',
      repos: ['tests/fake-model'],
      page: 'https://example.com',
      licence: { name: 'Test licence', url: 'https://example.com', summary: 'For tests.' },
      runner: {
        ...CATALOG[0].runner,
        name: 'Fake runner',
        packages: [path.resolve('test/fixtures/fake-image-runner')],
        python: '3.12',
        command: 'fake-image',
      },
      maxReferences: 2,
      variants: [{ id: 'int8', name: '8-bit', detail: '', memoryGB: 1, args: ['--precision', 'int8'], files: [{ path: 'weights.bin', bytes: weights.length, sha256: sha(weights), urls: [weightsUrl] }] }],
    },
  ];
}

const uv = (() => {
  try {
    return execFileSync('which', ['uv']).toString().trim();
  } catch {
    return '';
  }
})();

async function until(fn: () => Promise<boolean> | boolean, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

describe.skipIf(!uv)('installing a model with uv', () => {
  it('installs the runner and weights, makes a test image, then makes images', async () => {
    const weights = crypto.randomBytes(3000);
    const s = await fileServer({ '/weights.bin': weights });
    const log = path.join(tmp, 'log.json');
    const lm = new LocalModels(tmp, { uv, catalog: fakeCatalog(s.url + '/weights.bin', weights), env: { FAKE_IMAGE_LOG: log } });
    expect(() => lm.install('fake', 'int8', false, 1e12)).toThrow(/licence/);
    expect(() => lm.install('fake', 'int8', true, 10)).toThrow(/more free disk/);
    lm.install('fake', 'int8', true, 1e12);
    expect((await lm.view())[0].state).toBe('installing');
    await until(async () => (await lm.view())[0].state !== 'installing');
    const v = (await lm.view())[0];
    expect(v.error).toBeUndefined();
    expect(v.state).toBe('ready');
    expect(v.testSeconds).toBeGreaterThanOrEqual(0);
    expect(fs.existsSync(path.join(tmp, 'models/images/test-fake.png'))).toBe(true);

    const ref = path.join(tmp, 'ref.png');
    fs.writeFileSync(ref, placeholderPng('r', 8));
    const png = await lm.make('fake', { prompt: '-a prompt with {output} in it', size: 'landscape', references: [ref] });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const args = JSON.parse(fs.readFileSync(log, 'utf8'));
    expect(args).toEqual({ prompt: '-a prompt with {output} in it', width: 1536, height: 1024, precision: 'int8', references: [ref] });

    await expect(lm.make('fake', { prompt: 'please fail' })).rejects.toThrow('Fake model made no image: The model ran out of memory');

    // A second install skips the Python step and the download.
    const before = s.hits.length;
    lm.install('fake', 'int8', false, 1e12);
    await until(async () => (await lm.view())[0].state !== 'installing');
    expect(s.hits.length).toBe(before);

    // Survives a restart.
    const again = new LocalModels(tmp, { uv, catalog: fakeCatalog(s.url + '/weights.bin', weights) });
    expect(again.ready('fake')).toBe(true);
    await again.remove('fake');
    expect(fs.existsSync(path.join(tmp, 'models/weights/fake'))).toBe(false);
    expect((await again.view())[0].state).toBe('none');
  }, 180_000);

  it('pausing keeps the part downloaded, and shows as stopped', async () => {
    const weights = crypto.randomBytes(3000);
    // A server that never finishes the body, so the install waits in the download.
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Length': weights.length });
      res.write(weights.subarray(0, 1000));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    servers.push(srv);
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/w`;
    const lm = new LocalModels(tmp, { uv, catalog: fakeCatalog(url, weights) });
    lm.install('fake', 'int8', true, 1e12);
    await until(async () => (await lm.view())[0].step === 'weights' && ((await lm.view())[0].done || 0) >= 1000);
    lm.pause('fake');
    await until(async () => (await lm.view())[0].state !== 'installing');
    const v = (await lm.view())[0];
    expect(v.state).toBe('paused');
    expect(v.done).toBe(1000);
    expect(v.total).toBe(3000);
    srv.closeAllConnections();
  }, 180_000);
});

describe('uv download', () => {
  it.skipIf(WIN)('takes uv from its PyPI wheel after checking the SHA-256', async () => {
    const stage = path.join(tmp, 'stage');
    fs.mkdirSync(path.join(stage, `uv-${UV_VERSION}.data/scripts`), { recursive: true });
    fs.writeFileSync(path.join(stage, `uv-${UV_VERSION}.data/scripts/uv`), '#!/bin/sh\necho fake uv\n');
    const tag = process.platform === 'darwin' ? (process.arch === 'arm64' ? 'macosx_11_0_arm64' : 'macosx_10_12_x86_64') : process.arch === 'arm64' ? 'manylinux_2_17_aarch64.manylinux2014_aarch64' : 'manylinux_2_17_x86_64.manylinux2014_x86_64';
    const name = `uv-${UV_VERSION}-py3-none-${tag}.whl`;
    execFileSync('zip', ['-q', '-r', path.join(tmp, name), '.'], { cwd: stage });
    const wheel = fs.readFileSync(path.join(tmp, name));
    let s: { url: string } = { url: '' };
    const json = () => Buffer.from(JSON.stringify({ urls: [{ filename: 'uv-x.tar.gz', url: 'nope', digests: { sha256: 'x' } }, { filename: name, url: s.url + '/w/' + name, digests: { sha256: sha(wheel) } }] }));
    const files: Record<string, Buffer> = { ['/w/' + name]: wheel };
    s = await fileServer(new Proxy(files, { get: (t, k: string) => (k === `/pypi/uv/${UV_VERSION}/json` ? json() : t[k]) }));
    const lm = new LocalModels(tmp, { pypi: s.url, catalog: [] });
    const bin = await (lm as any).ensureUv(new AbortController().signal);
    expect(bin).toBe(path.join(tmp, 'models/tools/uv', UV_VERSION, 'uv'));
    expect(execFileSync(bin).toString()).toContain('fake uv');
  });
});

describe('Hugging Face search', () => {
  it('asks for text-to-image models and marks the ones the app can run', async () => {
    let asked = '';
    const fx = (async (u: URL) => {
      asked = String(u);
      return new Response(JSON.stringify([{ id: 'Comfy-Org/MiniMax-H3-Image', downloads: 10, likes: 2 }, { id: 'someone/other', downloads: 5 }]));
    }) as unknown as typeof fetch;
    const lm = new LocalModels(tmp, { fx, hub: 'https://hub.test' });
    const rows = await lm.search('h3');
    expect(asked).toBe('https://hub.test/api/models?search=h3&pipeline_tag=text-to-image&sort=downloads&limit=20');
    expect(rows).toEqual([
      { id: 'Comfy-Org/MiniMax-H3-Image', author: 'Comfy-Org', downloads: 10, likes: 2, catalog: 'h3-image' },
      { id: 'someone/other', author: 'someone', downloads: 5, likes: 0 },
    ]);
  });

  it('says so when Hugging Face is out of reach', async () => {
    const fx = (async () => {
      throw new Error('ENOTFOUND');
    }) as unknown as typeof fetch;
    await expect(new LocalModels(tmp, { fx }).search('x')).rejects.toThrow("Couldn't reach Hugging Face.");
  });
});

describe('ImageMakers', () => {
  it('uses the project pick, else the Default, else the first ready one', async () => {
    const lm = new LocalModels(tmp, { fake: true });
    const im = new ImageMakers(tmp, lm, undefined, fetch, true);
    await expect(im.pick()).rejects.toThrow(/No image maker is set up/);
    const a = im.addServer({ name: 'Studio', url: 'http://localhost:8188/' });
    const b = im.addServer({ url: 'http://10.0.0.5:9000' });
    expect(a.url).toBe('http://localhost:8188');
    expect(b.name).toBe('10.0.0.5:9000');
    expect((await im.pick()).id).toBe('server:' + a.id);
    im.setDefault('server:' + b.id);
    expect((await im.pick()).id).toBe('server:' + b.id);
    expect((await im.pick({ madeBy: 'server:' + a.id })).id).toBe('server:' + a.id);
    await expect(im.pick({ madeBy: 'local:h3-image' })).rejects.toThrow(/This project's image maker isn't ready/);
    im.removeServer(b.id);
    expect((await im.view()).default).toBeUndefined();
    expect(() => im.addServer({ url: 'file:///etc/passwd' })).toThrow(/http/);
    expect(() => im.setDefault('rm -rf')).toThrow(/Unknown/);
  });

  it('a model on this Mac becomes a maker once installed (fake engine)', async () => {
    const lm = new LocalModels(tmp, { fake: true });
    const im = new ImageMakers(tmp, lm, undefined, fetch, true);
    lm.install('h3-image', 'int8', true, 1e12);
    expect((await im.makers()).find((m) => m.id === 'local:h3-image')).toMatchObject({ ready: false, detail: 'Installing' });
    await until(async () => lm.ready('h3-image'), 20_000);
    const made = await im.make(undefined, { prompt: 'a cat', references: Array(20).fill('/x.png') });
    expect(made).toMatchObject({ madeBy: 'local:h3-image', madeByName: 'MiniMax H3-Image', mime: 'image/png', note: 'Only the first 16 reference images were used.' });
  }, 30_000);

  it('talks to your own server with the OpenAI images API', async () => {
    const png = placeholderPng('x', 8);
    let got: any;
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got = { path: req.url, body: JSON.parse(body) };
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    servers.push(srv);
    const im = new ImageMakers(tmp, new LocalModels(tmp, { catalog: [] }));
    const s = im.addServer({ name: 'Box', url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`, model: 'flux' });
    const made = await im.make({ madeBy: 'server:' + s.id }, { prompt: 'a dog', size: 'portrait', references: ['/a.png'] });
    expect(got).toEqual({ path: '/v1/images/generations', body: { model: 'flux', prompt: 'a dog', size: '1024x1536', n: 1, response_format: 'b64_json' } });
    expect(made.data.equals(png)).toBe(true);
    expect(made.madeByName).toBe('Box');
    expect(made.note).toMatch(/Reference images were left out/);
  });
});
