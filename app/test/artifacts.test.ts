import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { artifactInput, artifactName, artifactTool, looksLikeHtml } from '../src/server/artifacts';
import { clampZoom, drawScale, fitZoom, pageAt, pageTops, stepZoom } from '../src/shared/pdf-zoom';
import { appTint, appVersion, botApps, cleanIcon, newestApp, usesLiveData } from '../src/shared/apps';
import { framedPage } from '../src/shared/page-frame';
import { fileKind } from '../src/shared/file-kinds';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

describe('artifacts', () => {
  it('tells HTML from Markdown and names the file from the title', () => {
    expect(looksLikeHtml('<!DOCTYPE html><html></html>')).toBe(true);
    expect(looksLikeHtml('  <div class="x">hi</div>')).toBe(true);
    expect(looksLikeHtml('# Plan\n\nSome <b>bold</b> text')).toBe(false);
    expect(artifactName('Server routing mock!', 'html')).toBe('server-routing-mock.html');
    expect(artifactName('???', 'markdown')).toBe('artifact.md');
    expect(fileKind('mock.html')).toBe('html');
  });

  it('takes content, or a readable file the app can show', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-out-'));
    fs.writeFileSync(path.join(root, 'mock.html'), '<html></html>');
    fs.writeFileSync(path.join(root, 'app.ts'), 'x');
    fs.writeFileSync(path.join(outside, 'secret.html'), '<p>no</p>');

    const c = artifactInput({ title: 'Plan', content: '# Plan' }, [root]);
    expect(c.name).toBe('plan.md');
    expect(artifactInput({ title: 'Mock', content: '<!doctype html><p>x' }, [root]).name).toBe('mock.html');
    expect(artifactInput({ title: 'Mock', content: '<p>x', format: 'markdown' }, [root]).name).toBe('mock.md');

    const f = artifactInput({ title: 'Mock', path: 'mock.html' }, [root]);
    expect(f.name).toBe('mock.html');
    expect(f.from).toBe(fs.realpathSync(path.join(root, 'mock.html')));

    expect(() => artifactInput({ title: '', content: 'x' }, [root])).toThrow(/title/);
    expect(() => artifactInput({ title: 'X', content: '  ' }, [root])).toThrow(/content/);
    expect(() => artifactInput({ title: 'X', path: 'app.ts' }, [root])).toThrow(/can't be shown/);
    expect(() => artifactInput({ title: 'X', path: path.join(outside, 'secret.html') }, [root])).toThrow(/outside/);
    expect(() => artifactInput({ title: 'X', path: '../' + path.basename(outside) + '/secret.html' }, [root])).toThrow(/outside/);
    expect(() => artifactInput({ title: 'X', path: 'nope.html' }, [root])).toThrow(/does not exist/);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe('framing a page', () => {
  const POLICY = 'http-equiv="Content-Security-Policy"';
  it('puts the policy first, right after the doctype, so the page stays in standards mode', () => {
    const out = framedPage('<!doctype html><html lang="en"><head><title>x</title></head><body>hi</body></html>');
    expect(out.startsWith('<!doctype html><meta ' + POLICY)).toBe(true);
    expect(out.endsWith('</script><html lang="en"><head><title>x</title></head><body>hi</body></html>')).toBe(true);
    expect(out).toContain("connect-src https:");
    expect(out).toContain("frame-src 'none'");
  });
  it('handles pages with no head, no html, or nothing but a fragment', () => {
    expect(framedPage('<html><body>x</body></html>').startsWith('<meta ' + POLICY)).toBe(true);
    expect(framedPage('<head><title>x</title></head>').startsWith('<meta ' + POLICY)).toBe(true);
    expect(framedPage('<!DOCTYPE html>\n<p>x</p>').startsWith('<!DOCTYPE html><meta ' + POLICY)).toBe(true);
    expect(framedPage('<div>x</div>').startsWith('<!doctype html><meta charset="utf-8"><meta ' + POLICY)).toBe(true);
    // A <header> tag is not the head.
    expect(framedPage('<!doctype html><header>x</header>').indexOf(POLICY)).toBeLessThan(framedPage('<!doctype html><header>x</header>').indexOf('<header>'));
  });
  it("never lets the page's own script run before the policy, wherever the page says its head is", () => {
    const pages = [
      // A script before the head: the policy used to land after it.
      '<html><script>fetch("http://127.0.0.1:8080/")</script><head></head><body>x</body></html>',
      // A head inside a comment: the policy used to land inside the comment.
      '<!-- <head> --><script>fetch("http://127.0.0.1:8080/")</script>',
      '<!doctype html><!-- <html> --><script>fetch("http://127.0.0.1:8080/")</script>',
      '<script>fetch("http://127.0.0.1:8080/")</script><html><head></head></html>',
      '<!doctype html "><script>fetch("http://127.0.0.1:8080/")</script><head>',
      '<title><head></title><script>fetch("http://127.0.0.1:8080/")</script>',
    ];
    for (const page of pages) {
      const out = framedPage(page);
      // Nothing in front of the policy but a doctype (and the charset we add to a fragment).
      expect(out, page).toMatch(/^(<!doctype html( ")?>)?(<meta charset="utf-8">)?<meta http-equiv="Content-Security-Policy" content="[^"]+"><script>/);
      expect(out.indexOf(POLICY), page).toBeLessThan(out.indexOf('<script>fetch'));
      expect(out.split(POLICY)).toHaveLength(2);
    }
  });
});

/** A one-page PDF, enough for the app to keep and show. */
function tinyPdf(): Buffer {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'];
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => (at.push(out.length), (out += `${i + 1} 0 obj\n${o}\nendobj\n`)));
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('PDF artifacts', () => {
  it('lets a lead show a PDF already in its folders, though it writes no files', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-pdf-'));
    fs.writeFileSync(path.join(root, 'report.pdf'), tinyPdf());
    const shown: { name: string; data: Buffer }[] = [];
    const lead = artifactTool(() => [root], async (a) => (shown.push(a), { app: false }), false);
    // The lead's show_artifact takes a path too, worded for files it didn't make.
    expect(Object.keys(lead.shape)).toContain('path');
    expect(String((lead.shape.path as { description?: string }).description)).toMatch(/PDF/);
    await lead.run({ title: 'Q3 report', path: 'report.pdf' });
    expect(shown[0].name).toBe('report.pdf');
    expect(shown[0].data.equals(tinyPdf())).toBe(true);
    // Still only from its own folders: a real PDF elsewhere is refused.
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-pdf-out-'));
    fs.writeFileSync(path.join(elsewhere, 'private.pdf'), tinyPdf());
    await expect(lead.run({ title: 'X', path: path.join(elsewhere, 'private.pdf') })).rejects.toThrow(/outside the folders/);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  it('keeps a PDF a task made in its scratch folder, byte for byte, and serves it for the viewer', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-pdfapp-'));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-scratch-'));
    const app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
    try {
      const r0 = await fetch(`http://127.0.0.1:${app.port}/api/projects`, { method: 'POST', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Docs', kind: 'bot', job: 'Docs' }) });
      const p = await r0.json();
      fs.writeFileSync(path.join(scratch, 'invoice.pdf'), tinyPdf());
      const m = await app.orch.showArtifact(app.orch.store.project(p.id), { projectId: p.id }, artifactInput({ title: 'Invoice', path: path.join(scratch, 'invoice.pdf') }, [scratch]));
      expect(m.role).toBe('artifact');
      const a = m.attachments![0];
      expect(a.name).toBe('invoice.pdf');
      expect(fileKind(a.name)).toBe('pdf');
      // The kept copy outlives the scratch folder.
      fs.rmSync(scratch, { recursive: true, force: true });
      const r = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${a.id}/${a.name}?t=tok`);
      expect(r.status).toBe(200);
      expect(Buffer.from(await r.arrayBuffer()).equals(tinyPdf())).toBe(true);
    } finally {
      await app.close();
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  it('zooms in steps, fits the width, and knows which page you are on', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    // From between two steps (after a pinch), the next step each way.
    expect(stepZoom(1.18, 1)).toBe(1.25);
    expect(stepZoom(1.18, -1)).toBe(1.1);
    expect(stepZoom(5, 1)).toBe(5);
    expect(stepZoom(0.25, -1)).toBe(0.25);
    expect(clampZoom(40)).toBe(5);
    expect(fitZoom(644, 612, 16)).toBe(1);
    const tops = pageTops([792, 792, 792], 1, 16, 12);
    expect(tops).toEqual([16, 820, 1624]);
    expect(pageAt(tops, 0, 600)).toBe(1);
    expect(pageAt(tops, 700, 600)).toBe(2);
    expect(pageAt(tops, 5000, 600)).toBe(3);
    // A big zoom on a Retina screen stays under Safari's canvas limit.
    const s = drawScale(612, 792, 5, 2);
    expect(612 * 792 * s * s).toBeLessThanOrEqual(16_000_001);
    expect(drawScale(612, 792, 1, 2)).toBe(2);
  });
});

describe('show_artifact in the app', () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  let data: string;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;
  beforeEach(async () => {
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-app-'));
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      return j;
    };
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(data, { recursive: true, force: true });
  });

  it('puts a card in the lead chat, keeps the page out of the repo, and marks the older one', async () => {
    const p = await api('POST', '/api/projects', { name: 'Ops', kind: 'bot', job: 'Ops portal' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'create an artifact of the routing page' });
    await app.orch.idle();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'make the mock page again' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    const cards = s.messages.filter((m: any) => m.projectId === p.id && m.role === 'artifact');
    expect(cards.map((m: any) => m.text)).toEqual(['Server routing mock', 'Server routing mock']);
    expect(cards[0].artifact.old).toBe(true);
    expect(cards[1].artifact.old).toBeUndefined();
    const a = cards[1].attachments[0];
    expect(a.name).toBe('server-routing-mock.html');
    // Served as a download, never as a page on the app's own origin.
    const r = await fetch(`http://127.0.0.1:${app.port}/api/projects/${p.id}/files/${a.id}/${a.name}?t=tok`);
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(await r.text()).toContain('<h1>Server routing</h1>');
  });

  it('tells the app’s window which file you drag out of a chat, and only a file of that chat', async () => {
    const p = await api('POST', '/api/projects', { name: 'Ops', kind: 'bot', job: 'Ops portal' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'create an artifact of the routing page' });
    await app.orch.idle();
    const a = (await api('GET', '/api/state')).messages.find((m: any) => m.projectId === p.id && m.role === 'artifact').attachments[0];
    const stop = new AbortController();
    try {
      const shell = (await fetch(`http://127.0.0.1:${app.port}/api/shell/events?t=${app.token}`, { signal: stop.signal })).body!.getReader();
      await api('POST', `/api/projects/${p.id}/files/${a.id}/drag`, { name: a.name });
      let got = '';
      while (!got.includes('data: Drag: ')) got += new TextDecoder().decode((await shell.read()).value);
      const file = JSON.parse(/data: Drag: (.*)/.exec(got)![1]).path;
      expect(path.basename(file)).toBe(a.name);
      expect(fs.readFileSync(file, 'utf8')).toContain('<h1>Server routing</h1>');
      await expect(api('POST', `/api/projects/${p.id}/files/${a.id}/drag`, { name: '../../state.json' })).rejects.toThrow('Not found');
    } finally {
      stop.abort();
    }
  });

  it('lets a task show a page without changing its repo', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-art-repo-'));
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), 'x');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'x'], { cwd: repo });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'start a task to make a mock page of the server list' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    const t = s.tasks.find((x: any) => x.projectId === p.id);
    // Nothing to merge, so it settles as finished (still Ready) as soon as it finishes.
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(t.hasChanges).toBe(false);
    expect(s.messages.some((m: any) => m.taskId === t.id && m.role === 'artifact')).toBe(true);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('saves a page that keeps its data as an App on the bot, updated in place across its chats', async () => {
    const p = await api('POST', '/api/projects', { name: 'Surf', kind: 'bot', job: 'Surf stuff' });
    const proj = app.orch.store.project(p.id);
    const live = '<!doctype html><script>window.surfers.data.get("sessions")</script>';
    const show = (title: string, content: string, extra: Record<string, unknown> = {}, taskId?: string) =>
      app.orch.showArtifact(proj, { projectId: p.id, ...(taskId ? { taskId } : {}) }, artifactInput({ title, content, ...extra }, []));
    const first = await show('Surf log', live, { icon: '🏄 extra' });
    expect(first.artifact).toMatchObject({ app: true, icon: '🏄' });
    const report = await show('Q3 report', '<!doctype html><h1>Q3</h1>');
    expect(report.artifact?.app).toBeUndefined();
    // A task changes the App without the data API in sight: it stays an App, keeps its icon, and the lead's copy is old.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'start a task to make a mock page of the server list' });
    await app.orch.idle();
    const t = (await api('GET', '/api/state')).tasks.find((x: any) => x.projectId === p.id);
    const second = await show('Surf log', '<!doctype html><h1>Surf log v2</h1>', {}, t.id);
    expect(second.artifact).toMatchObject({ app: true, icon: '🏄' });
    const s = await api('GET', '/api/state');
    expect(s.messages.find((m: any) => m.id === first.id).artifact.old).toBe(true);
    const apps = botApps(s.messages, p.id);
    expect(apps.map((a) => [a.m.id, a.version, a.icon])).toEqual([[second.id, 2, '🏄']]);
    expect(newestApp(s.messages, s.messages.find((m: any) => m.id === first.id))?.id).toBe(second.id);
    expect(appVersion(s.messages, s.messages.find((m: any) => m.id === second.id))).toBe(2);
    // Saying it's an artifact wins, and asking to keep a page makes it an App.
    expect((await show('Plain', live, { kind: 'artifact' })).artifact?.app).toBeUndefined();
    expect((await show('Q3 report', '<!doctype html><h1>Q3</h1>', { kind: 'app' })).artifact?.app).toBe(true);
    expect(botApps((await api('GET', '/api/state')).messages, p.id).map((a) => a.m.text)).toEqual(['Q3 report', 'Surf log']);
  });
});

describe('apps helpers', () => {
  it('spots the live data API, keeps one emoji, and gives a title a steady colour', () => {
    expect(usesLiveData('await window.surfers.data.get()')).toBe(true);
    expect(usesLiveData('<h1>surfers</h1>')).toBe(false);
    expect(cleanIcon('👩‍💻 dev')).toBe('👩‍💻');
    expect(cleanIcon('')).toBe('');
    expect(appTint('Surf log')).toBe(appTint('surf log'));
  });
});
