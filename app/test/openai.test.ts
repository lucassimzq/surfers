import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CODEX_VERSION } from '../src/server/codex-copies';
import { OpenAIImages, API_IMAGE_MODEL, codexError, newestImage, placeholderPng } from '../src/server/openai';
import { FileSecrets } from '../src/server/secrets';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { tarProgram } from '../src/server/platform.js';

// Skipped on Windows for now: the stand-in codex is a shell script.
const WIN = process.platform === 'win32';

let tmp: string;
let oldPath: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-openai-'));
  oldPath = process.env.PATH;
});

afterEach(() => {
  process.env.PATH = oldPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/**
 * A stand-in codex on PATH. `login status` reads a file; `exec` records its arguments and
 * environment, then writes a PNG where real Codex saves images ($CODEX_HOME/generated_images/<session>/<call>.png).
 */
function fakeCodex(opts: { signedIn: boolean; makes?: boolean }) {
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const png = path.join(tmp, 'seed.png');
  fs.writeFileSync(png, placeholderPng('seed', 8));
  const script = `#!/bin/sh
echo "$@" > "${tmp}/args"
env > "${tmp}/env"
case "$*" in
  *"login status"*) ${opts.signedIn ? 'echo "Logged in using ChatGPT" >&2' : 'echo "Not logged in" >&2; exit 1'} ;;
  *exec*)
    ${opts.makes === false
      ? `echo '{"type":"turn.failed","error":{"message":"You have hit your image limit"}}'; exit 1`
      : `mkdir -p "$CODEX_HOME/generated_images/s1" && cp "${png}" "$CODEX_HOME/generated_images/s1/call_1.png"
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"A blob."}}'`} ;;
esac
`;
  fs.writeFileSync(path.join(bin, 'codex'), script, { mode: 0o755 });
  process.env.PATH = bin + path.delimiter + oldPath;
}

describe('openai helpers', () => {
  it('reads why a Codex run failed from its JSON lines', () => {
    expect(codexError('{"type":"turn.started"}\n{"type":"turn.failed","error":{"message":"Usage limit reached"}}')).toBe('Usage limit reached');
    expect(codexError('{"type":"item.completed","item":{"type":"agent_message","text":"I could not do that."}}')).toBe('I could not do that');
    expect(codexError('not json\nERROR: something broke')).toBe('ERROR: something broke');
  });

  it('finds the newest image written after a moment', () => {
    const d = path.join(tmp, 'g', 's1');
    fs.mkdirSync(d, { recursive: true });
    const old = path.join(d, 'a.png');
    fs.writeFileSync(old, 'x');
    fs.utimesSync(old, new Date(1000), new Date(1000));
    expect(newestImage(path.join(tmp, 'g'), 5000)).toBeUndefined();
    fs.writeFileSync(path.join(d, 'b.png'), 'y');
    fs.writeFileSync(path.join(d, 'notes.txt'), 'z');
    expect(newestImage(path.join(tmp, 'g'), 5000)).toBe(path.join(d, 'b.png'));
  });

  it('draws a real PNG for fake mode', () => {
    const png = placeholderPng('hello', 16);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });
});

describe('images through Codex (ChatGPT plan)', () => {
  it.skipIf(WIN)('runs Codex read-only in its own folder, without your API key, and returns the image it saved', async () => {
    fakeCodex({ signedIn: true });
    process.env.OPENAI_API_KEY = 'sk-should-not-leak';
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp));
    try {
      expect((await ai.view()).via).toBe('chatgpt');
      const out = await ai.make({ prompt: 'A white blob', size: 'landscape' });
      expect(out.via).toBe('chatgpt');
      expect(out.data.subarray(1, 4).toString()).toBe('PNG');
      const args = fs.readFileSync(path.join(tmp, 'args'), 'utf8');
      expect(args).toContain('exec --json --skip-git-repo-check --ignore-user-config --sandbox read-only');
      expect(args).toContain('features.image_generation=true');
      expect(args).toContain('cli_auth_credentials_store=');
      expect(args).toContain('Landscape');
      const env = fs.readFileSync(path.join(tmp, 'env'), 'utf8');
      expect(env).toContain('CODEX_HOME=' + path.join(tmp, 'data', 'codex', 'home'));
      expect(env).not.toContain('sk-should-not-leak');
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it.skipIf(WIN)('says why when Codex made no image', async () => {
    fakeCodex({ signedIn: true, makes: false });
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp));
    await expect(ai.make({ prompt: 'x' })).rejects.toThrow(/image limit/);
  });

  it('asks the owner to set up OpenAI when nothing is signed in', async () => {
    fakeCodex({ signedIn: false });
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp));
    expect((await ai.view()).via).toBe('none');
    await expect(ai.make({ prompt: 'x' })).rejects.toThrow(/Settings, AI/);
  });
});

describe('images through an API key', () => {
  it('calls the Images API with the model and size, and returns the PNG', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const secrets = new FileSecrets(tmp);
    await secrets.set('openai', 'sk-test-0123456789abcdefghij');
    const calls: { url: string; body: any }[] = [];
    const fx = (async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ data: [{ b64_json: placeholderPng('k', 4).toString('base64') }] }), { status: 200 });
    }) as typeof fetch;
    const ai = new OpenAIImages(path.join(tmp, 'data'), secrets, fx);
    const out = await ai.make({ prompt: 'A logo', size: 'portrait' });
    expect(out.via).toBe('key');
    expect(calls[0].url).toBe('https://api.openai.com/v1/images/generations');
    expect(calls[0].body).toMatchObject({ model: API_IMAGE_MODEL, prompt: 'A logo', size: '1024x1536' });
  });

  it('passes OpenAI’s error through', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const secrets = new FileSecrets(tmp);
    await secrets.set('openai', 'sk-test-0123456789abcdefghij');
    const fx = (async () => new Response(JSON.stringify({ error: { message: 'Billing hard limit reached' } }), { status: 400 })) as typeof fetch;
    const ai = new OpenAIImages(path.join(tmp, 'data'), secrets, fx);
    await expect(ai.make({ prompt: 'x' })).rejects.toThrow('OpenAI said: Billing hard limit reached');
  });

  it('checks a key before saving it', async () => {
    const secrets = new FileSecrets(tmp);
    const fx = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    const ai = new OpenAIImages(path.join(tmp, 'data'), secrets, fx);
    await expect(ai.saveKey('nope')).rejects.toThrow(/starts with sk-/);
    await expect(ai.saveKey('sk-test-0123456789abcdefghij')).rejects.toThrow(/did not accept/);
    expect(await secrets.get('openai')).toBeUndefined();
  });
});

describe('downloading Codex', () => {
  function tarball(): Buffer {
    const root = path.join(tmp, 'pkg');
    const bin = path.join(root, 'package', 'vendor', 'x', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
    execFileSync(tarProgram(), ['-czf', path.join(tmp, 'codex.tgz'), '-C', root, 'package']);
    return fs.readFileSync(path.join(tmp, 'codex.tgz'));
  }
  function registry(tgz: Buffer, integrity: string) {
    return (async (url: string) => {
      if (url.includes('/-/')) return new Response(tgz, { status: 200, headers: { 'content-length': String(tgz.length) } });
      expect(url).toContain(`/@openai/codex/${CODEX_VERSION}-`);
      return new Response(JSON.stringify({ dist: { tarball: 'https://registry.npmjs.org/@openai/codex/-/codex.tgz', integrity } }), { status: 200 });
    }) as typeof fetch;
  }

  it.skipIf(WIN)('unpacks it into the data folder when npm’s checksum matches', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const tgz = tarball();
    const sum = 'sha512-' + crypto.createHash('sha512').update(tgz).digest('base64');
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), registry(tgz, sum));
    ai.signed = async () => true;
    expect(ai.codexPath()).toBeUndefined();
    await ai.installCodex();
    expect(ai.codexPath()).toBe(path.join(tmp, 'data', 'codex', 'bin', CODEX_VERSION, 'package', 'vendor', 'x', 'bin', 'codex'));
    expect((await ai.view()).codex.state).toBe('ready');
  });

  it('throws the download away when the checksum does not match', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const tgz = tarball();
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), registry(tgz, 'sha512-' + Buffer.alloc(64).toString('base64')));
    await expect(ai.installCodex()).rejects.toThrow(/checksum/);
    expect(ai.codexPath()).toBeUndefined();
    expect((await ai.view()).codex).toMatchObject({ state: 'failed' });
  });

  it.skipIf(WIN)('downloads once when two callers ask at the same time, and both wait for it', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const tgz = tarball();
    const sum = 'sha512-' + crypto.createHash('sha512').update(tgz).digest('base64');
    let asked = 0;
    const reg = registry(tgz, sum);
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), (async (u: string) => (u.includes('/-/') || asked++, reg(u))) as typeof fetch);
    ai.signed = async () => true;
    await Promise.all([ai.installCodex(), ai.installCodex()]);
    expect(asked).toBe(1);
    expect(ai.codexPath()).toBeTruthy();
  });

  it('shows a failed download as the sign-in’s error, instead of quietly stopping', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), (async () => new Response('', { status: 503 })) as typeof fetch);
    const first = ai.startSignIn();
    // A second click while the first is still downloading joins it.
    expect(ai.startSignIn()).toBe(first);
    expect(ai.signingIn).toBe(true);
    await first;
    expect((await ai.view()).signIn).toEqual({ status: 'error', error: 'Couldn’t download Codex. npm answered 503' });
  });

  it('doesn’t carry on with a sign-in cancelled while Codex downloads', async () => {
    process.env.PATH = ['/usr/bin', '/bin'].join(path.delimiter);
    const ai = new OpenAIImages(path.join(tmp, 'data'), new FileSecrets(tmp), (async () => new Response('', { status: 503 })) as typeof fetch);
    const p = ai.startSignIn();
    ai.cancelSignIn();
    await p;
    expect((await ai.view()).signIn).toBeUndefined();
  });
});

describe('make_image in a project', () => {
  // Image making is hidden unless SURFERS_IMAGES=1.
  beforeAll(() => void (process.env.SURFERS_IMAGES = '1'));
  afterAll(() => void delete process.env.SURFERS_IMAGES);
  it('is off until switched on, then shows the image in the chat, and Try again adds another', async () => {
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    const app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      return j;
    };
    try {
      const p = await api('POST', '/api/projects', { name: 'Mochi', folders: [] });
      // Signed in with ChatGPT (fake mode signs in after a moment).
      await api('POST', '/api/accounts/openai/chatgpt');
      await new Promise((r) => setTimeout(r, 2700));
      expect((await api('GET', '/api/accounts')).openai.via).toBe('chatgpt');

      await api('POST', `/api/projects/${p.id}/messages`, { text: 'Draw an app icon' });
      await app.orch.idle();
      let msgs = (await api('GET', '/api/state')).messages.filter((m: any) => m.projectId === p.id);
      expect(msgs.some((m: any) => m.role === 'image')).toBe(false);

      await api('PATCH', `/api/projects/${p.id}`, { images: true });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'Draw an app icon' });
      await app.orch.idle();
      msgs = (await api('GET', '/api/state')).messages.filter((m: any) => m.projectId === p.id);
      const img = msgs.find((m: any) => m.role === 'image');
      expect(img).toMatchObject({ text: 'Draw an app icon', madeBy: 'chatgpt' });
      expect(img.attachments[0].mime).toBe('image/png');
      const file = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${img.attachments[0].id}/${img.attachments[0].name}?t=tok`);
      expect(file.status).toBe(200);
      expect(msgs[msgs.length - 1].text).toContain('fake engine');

      await api('POST', `/api/images/${img.id}/retry`);
      msgs = (await api('GET', '/api/state')).messages.filter((m: any) => m.role === 'image');
      expect(msgs).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('only lets reference images come from the project’s folders', async () => {
    // Covered through the tool: a path outside is refused before anything is sent to OpenAI.
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    const folder = path.join(tmp, 'repo');
    fs.mkdirSync(folder);
    execFileSync('git', ['init', '-q'], { cwd: folder });
    fs.writeFileSync(path.join(folder, 'shot.png'), placeholderPng('a', 4));
    const outside = path.join(tmp, 'secret.png');
    fs.writeFileSync(outside, placeholderPng('b', 4));
    const engine = new FakeEngine();
    const seen: string[] = [];
    engine.run = async (req) => {
      const t = req.tools.find((x) => x.name === 'make_image')!;
      for (const ref of ['shot.png', outside]) {
        const out = await t.run({ prompt: 'p', reference_images: [ref] }).then((o) => (typeof o === 'string' ? o : o.text), (e: Error) => 'Failed: ' + e.message);
        seen.push(out);
      }
      return {};
    };
    const app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    try {
      const p = await app.orch.createProject({ name: 'P', folders: [folder] } as any);
      await app.orch.updateProject(p.id, { images: true });
      await app.orch.makers!.openai!.saveKey('sk-test-0123456789abcdefghij');
      app.orch.sendLead(p.id, 'hi');
      await app.orch.idle();
      expect(seen[0]).toMatch(/^Made the image/);
      expect(seen[1]).toMatch(/outside this project's folders/);
    } finally {
      await app.close();
    }
  });
});
