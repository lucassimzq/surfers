// Dropping files anywhere in the window (ui/attach.tsx guardDrops), on the fake engine. The web view must never open a
// dropped file or link in place of the app: a PDF dropped on the sidebar, the chat or a preview frame attaches to the
// message box like "+" does, the box says "Drop files to attach" while you drag, and a dragged link is refused outside
// the box. WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome.
// Run: npm run build && node test/drop-e2e.mjs   (or make drop-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-drop-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init','-q','-b','main'); fs.writeFileSync(path.join(dir,'README.md'),'# x\n'); g('add','.'); g('-c','user.name=t','-c','user.email=t@t','commit','-q','-m','init');
const port = testPort(7300, 300);
const env = { ...process.env, SURFERS_ENGINE:'fake', SURFERS_DATA_DIR: path.join(root,'data'), SURFERS_PORT:String(port), SURFERS_TOKEN:'e2e', SURFERS_FILE_SECRETS:'1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio:['ignore','pipe','inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();
  const url = page.url();
  const chips = page.locator('.composer .pend-item');

  // Drags a file (or a link) over the element at selector and drops it; says whether the page took over each event.
  const drag = (selector, { name = 'paper.pdf', link = false, drop = true } = {}) => page.evaluate(async ({ selector, name, link, drop }) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error('no ' + selector);
    const dt = new DataTransfer();
    if (link) dt.setData('text/uri-list', 'https://example.com/');
    else dt.items.add(new File(['%PDF-1.4 hello'], name, { type: 'application/pdf' }));
    const fire = (type) => { const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }); el.dispatchEvent(e); return e.defaultPrevented; };
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    const out = { enter: fire('dragenter'), over: fire('dragover'), effect: dt.dropEffect };
    await frame();
    out.hint = !!document.querySelector('.composer .drop-hint');
    out.framesOff = document.documentElement.classList.contains('dragging-files');
    if (drop) out.drop = fire('drop');
    else fire('dragleave');
    await frame();
    out.hintAfter = !!document.querySelector('.composer .drop-hint');
    return out;
  }, { selector, name, link, drop });

  // 1. A PDF dropped on the sidebar, outside the chat: attached to the message box, the app stays.
  const side = await drag('nav.side');
  assert.ok(side.over && side.drop, 'the window takes the drop instead of opening the file: ' + JSON.stringify(side));
  assert.ok(side.hint, 'the box says Drop files to attach while dragging over the sidebar');
  assert.ok(side.framesOff, 'frames let the drag through while dragging');
  assert.ok(!side.hintAfter, 'the hint goes after the drop');
  await chips.filter({ hasText: 'paper.pdf' }).waitFor();
  assert.equal(page.url(), url);

  // 2. Dropped on the chat itself: attached too.
  await drag('.composer', { name: 'notes.txt' });
  await chips.filter({ hasText: 'notes.txt' }).waitFor();
  assert.equal(await chips.count(), 2);

  // 3. Dragged over and taken away again: nothing attached, the hint goes.
  const away = await drag('nav.side', { name: 'away.pdf', drop: false });
  assert.ok(away.hint && !away.hintAfter, JSON.stringify(away));
  assert.ok(!(await page.evaluate(() => document.documentElement.classList.contains('dragging-files'))), 'frames take clicks again');
  assert.equal(await chips.count(), 2);

  // 4. A link dragged onto the sidebar is refused, so it can't open in place of the app.
  const link = await drag('nav.side', { link: true });
  assert.ok(link.over, 'dragover over the sidebar with a link is taken');
  assert.equal(page.url(), url);

  // 5. Preview frames let file drags through to the page while dragging.
  const pe = await page.evaluate(() => {
    const f = document.body.appendChild(document.createElement('iframe'));
    document.documentElement.classList.add('dragging-files');
    const on = getComputedStyle(f).pointerEvents;
    document.documentElement.classList.remove('dragging-files');
    const off = getComputedStyle(f).pointerEvents;
    f.remove();
    return [on, off];
  });
  assert.deepEqual(pe, ['none', 'auto']);

  // 6. A real drop that nothing handled: the page is still the app (no navigation to the file).
  await page.waitForTimeout(300);
  assert.equal(page.url(), url);
  console.log(`drop-e2e passed (${engine})`);
} finally {
  await browser.close();
  server.kill();
}
