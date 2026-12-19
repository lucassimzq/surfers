import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isAnchorLink, isFileLink, isMailtoLink, isOwnServerUrl, isWebLink, markdownUrlTransform } from '../src/shared/links';
import { FakeEngine } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';

// ui.tsx reads the page address and storage when it loads; give it stand-ins.
vi.hoisted(() => {
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.location = { href: 'http://127.0.0.1/?t=x', search: '?t=x', pathname: '/' };
  g.localStorage = g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.history = { replaceState() {} };
  g.addEventListener = g.removeEventListener = () => {};
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.window = g;
});
const { Text } = await import('../src/ui/ui');

describe('link classification and sanitization', () => {
  it('classifies file, web, mailto, and anchor links', () => {
    expect(isFileLink('002_member_presets.sql')).toBe(true);
    expect(isFileLink('supabase/migrations/002_member_presets.sql')).toBe(true);
    expect(isFileLink('./src/foo.ts')).toBe(true);
    expect(isFileLink('../README.md')).toBe(true);
    expect(isFileLink('/Users/me/app/002_member_presets.sql')).toBe(true);
    expect(isFileLink('file:///Users/me/app/002_member_presets.sql#L10-L20')).toBe(true);
    expect(isFileLink('file:///C:/Users/me/002_member_presets.sql')).toBe(true);
    expect(isFileLink('C:\\Users\\me\\002_member_presets.sql')).toBe(true);
    expect(isFileLink('C:/Users/me/002_member_presets.sql')).toBe(true);
    expect(isFileLink('foo.ts:42:10')).toBe(true);

    expect(isFileLink('https://supabase.com/docs')).toBe(false);
    expect(isFileLink('http://localhost:3000')).toBe(false);
    expect(isFileLink('mailto:hi@example.com')).toBe(false);
    expect(isFileLink('#section')).toBe(false);
    expect(isFileLink('')).toBe(false);

    expect(isWebLink('https://example.com')).toBe(true);
    expect(isWebLink('http://localhost:3000/app')).toBe(true);
    expect(isWebLink('file:///Users/me/a.sql')).toBe(false);
    expect(isWebLink('002_member_presets.sql')).toBe(false);
    expect(isMailtoLink('mailto:hi@example.com')).toBe(true);
    expect(isAnchorLink('#top')).toBe(true);
  });

  it('preserves file:// and Windows paths in markdownUrlTransform while stripping unsafe schemes', () => {
    expect(markdownUrlTransform('file:///Users/me/002_member_presets.sql#L1-L5')).toBe('file:///Users/me/002_member_presets.sql#L1-L5');
    expect(markdownUrlTransform('C:\\Users\\me\\002_member_presets.sql')).toBe('C:\\Users\\me\\002_member_presets.sql');
    expect(markdownUrlTransform('002_member_presets.sql')).toBe('002_member_presets.sql');
    expect(markdownUrlTransform('supabase/migrations/002_member_presets.sql')).toBe('supabase/migrations/002_member_presets.sql');
    expect(markdownUrlTransform('foo.ts:42')).toBe('foo.ts:42');
    expect(markdownUrlTransform('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(markdownUrlTransform('mailto:hi@example.com')).toBe('mailto:hi@example.com');
    expect(markdownUrlTransform('#heading')).toBe('#heading');

    expect(markdownUrlTransform('javascript:alert(1)')).toBe('');
    expect(markdownUrlTransform('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(markdownUrlTransform('vbscript:msgbox(1)')).toBe('');
  });

  it('detects URLs pointing to Surfers own server origin without a token', () => {
    expect(isOwnServerUrl('http://127.0.0.1:4317/', 'http://127.0.0.1:4317')).toBe(true);
    expect(isOwnServerUrl('http://127.0.0.1:4317/002_member_presets.sql', 'http://127.0.0.1:4317')).toBe(true);
    expect(isOwnServerUrl('http://localhost:4317/supabase/migrations/002_member_presets.sql', 'http://127.0.0.1:4317')).toBe(true);
    expect(isOwnServerUrl('http://127.0.0.1:4317/?t=secret', 'http://127.0.0.1:4317')).toBe(false);
    // Other ports (dev servers) and external hosts are allowed.
    expect(isOwnServerUrl('http://localhost:3000/', 'http://127.0.0.1:4317')).toBe(false);
    expect(isOwnServerUrl('http://127.0.0.1:5173/dashboard', 'http://127.0.0.1:4317')).toBe(false);
    expect(isOwnServerUrl('https://github.com/org/repo', 'http://127.0.0.1:4317')).toBe(false);
  });
});

describe('chat markdown link rendering', () => {
  const render = (text: string, props: { onFile?: (href: string, action: 'view' | 'open' | 'reveal') => void; onLink?: (url: string, where: 'here' | 'external') => void } = {}) =>
    renderToStaticMarkup(createElement(Text, { text, reply: true, ...props }));

  it('never renders file/path links inside warning callouts as target="_blank" anchors', () => {
    const md = [
      '**Member presets are built.**',
      '',
      '> [!WARNING] Run migration 002 in Supabase',
      '> Paste and run [002_member_presets.sql](002_member_presets.sql) or [full path](supabase/migrations/002_member_presets.sql) or [file url](file:///Users/me/002_member_presets.sql) or [abs](/Users/me/002_member_presets.sql) or [win](C:\\Users\\me\\002_member_presets.sql).',
    ].join('\n');

    const withHandler = render(md, { onFile: () => {} });
    expect(withHandler).toContain('class="callout"');
    expect(withHandler).not.toContain('<a ');
    expect(withHandler).not.toContain('target="_blank"');
    expect(withHandler).toContain('<button type="button" class="lnk-btn" title="002_member_presets.sql">002_member_presets.sql</button>');
    expect(withHandler).toContain('title="supabase/migrations/002_member_presets.sql"');
    expect(withHandler).toContain('title="file:///Users/me/002_member_presets.sql"');
    expect(withHandler).toContain('title="/Users/me/002_member_presets.sql"');
    expect(withHandler).toContain('title="C:%5CUsers%5Cme%5C002_member_presets.sql"');

    // Without onFile (e.g. live streaming reply or preview), still never emits <a target="_blank">.
    const withoutHandler = render(md);
    expect(withoutHandler).not.toContain('<a ');
    expect(withoutHandler).not.toContain('target="_blank"');
    expect(withoutHandler).toContain('002_member_presets.sql');
  });

  it('handles unsafe schemes, anchors, tables, lists, and web links safely', () => {
    const md = [
      '- [sql](002_member_presets.sql)',
      '- [bad](javascript:alert(1))',
      '- [jump](#section)',
      '- [docs](https://supabase.com/docs)',
      '',
      '| File | Link |',
      '|---|---|',
      '| Migration | [002_member_presets.sql](supabase/migrations/002_member_presets.sql) |',
    ].join('\n');

    const out = render(md, { onFile: () => {}, onLink: () => {} });
    expect(out).not.toContain('href=""');
    expect(out).not.toContain('target="_blank"');
    expect(out).toContain('<a href="#section">jump</a>');
    expect(out).toContain('<span>bad</span>');
    expect(out).toContain('title="https://supabase.com/docs"');
    expect(out).toContain('title="supabase/migrations/002_member_presets.sql"');
  });
});

describe('chat file server routes and /api/open guard', () => {
  const dirs: string[] = [];
  const apps: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('resolves relative, bare filename, file://, and absolute paths inside project folders and blocks escapes', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-chatfile-data-'));
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-chatfile-repo-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-chatfile-out-'));
    dirs.push(dataDir, repoDir, outsideDir);

    const migDir = path.join(repoDir, 'supabase', 'migrations');
    fs.mkdirSync(migDir, { recursive: true });
    const sqlFile = path.join(migDir, '002_member_presets.sql');
    fs.writeFileSync(sqlFile, 'create table member_presets (id uuid primary key);\n');
    const secretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(secretFile, 'do not leak\n');

    const app = await startApp({ port: 0, dataDir, engine: new FakeEngine(), secrets: new FileSecrets(dataDir) });
    apps.push(app);
    const headers = { 'x-surfers-token': app.token, 'content-type': 'application/json' };
    const req = (method: string, p: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });

    const created = await (await req('POST', '/api/projects', { name: 'App', folders: [repoDir] })).json();
    const pid = created.id as string;

    // 1. Direct relative path
    const r1 = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent('supabase/migrations/002_member_presets.sql')}`);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ path: 'supabase/migrations/002_member_presets.sql' });

    // 2. Bare filename search (matches screenshot case!)
    const r2 = await req('GET', `/api/chat-file/text?projectId=${pid}&href=${encodeURIComponent('002_member_presets.sql')}`);
    expect(r2.status).toBe(200);
    expect((await r2.json()).text).toContain('create table member_presets');

    // 3. file:// URL with line fragment
    const fileHref = pathToFileURL(sqlFile).href + '#L1-L1';
    const r3 = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent(fileHref)}`);
    expect(r3.status).toBe(200);
    expect((await r3.json()).path).toBe('supabase/migrations/002_member_presets.sql');

    // 4. Absolute path with :line suffix
    const r4 = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent(sqlFile + ':1:5')}`);
    expect(r4.status).toBe(200);

    // 5. Raw file endpoint with ?t= auth
    const rRaw = await fetch(`http://127.0.0.1:${app.port}/api/chat-file/raw?projectId=${pid}&href=${encodeURIComponent('002_member_presets.sql')}&t=${encodeURIComponent(app.token)}`);
    expect(rRaw.status).toBe(200);
    expect(await rRaw.text()).toContain('create table member_presets');

    // 6. Missing file returns 404 cleanly
    const rMissing = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent('does_not_exist.sql')}`);
    expect(rMissing.status).toBe(404);
    expect((await rMissing.json()).error).toContain('does_not_exist.sql');

    // 7. Traversal and outside-project absolute path are rejected
    const rTrav = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent('../../etc/passwd')}`);
    expect(rTrav.status).toBe(404);
    const rOut = await req('GET', `/api/chat-file/info?projectId=${pid}&href=${encodeURIComponent(secretFile)}`);
    expect(rOut.status).toBe(403);

    // 8. /api/open and /api/open-external reject URLs pointing at Surfers' own server origin without ?t=
    const rSelf1 = await req('POST', '/api/open', { url: `http://127.0.0.1:${app.port}/002_member_presets.sql` });
    expect(rSelf1.status).toBe(400);
    const rSelf2 = await req('POST', '/api/open-external', { url: `http://localhost:${app.port}/` });
    expect(rSelf2.status).toBe(400);
  });
});
