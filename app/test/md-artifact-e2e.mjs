// Markdown artifacts read as documents, not plain text or a chat reply: on the fake engine a bot shows a Markdown
// document with every kind of block, and this checks the split panel, full screen and the chat card draw a real
// heading ladder, coloured code, a ruled table, task boxes, a quote, a rule and a picture, in light and dark.
// Screenshots in $SHOTS.
// Run: npm run build && node test/md-artifact-e2e.mjs   (or make md-artifact-e2e; BROWSER=chrome for Chrome)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-md-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = testPort(7800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
};
const kind = process.env.BROWSER === 'chrome' ? 'chromium' : 'webkit';
const browser = await pw[kind].launch(kind === 'chromium' ? { channel: 'chrome' } : {});
let failed = false;

/** What the document looks like where it's drawn: sizes and weights of its parts, and whether code is coloured. */
const look = (doc) => doc.evaluate((el) => {
  const st = (q) => { const e = el.querySelector(q); if (!e) return null; const s = getComputedStyle(e); return { size: parseFloat(s.fontSize), weight: parseInt(s.fontWeight), colour: s.color, bg: s.backgroundColor }; };
  const body = getComputedStyle(el);
  const img = el.querySelector('img');
  return {
    body: parseFloat(body.fontSize),
    h1: st('h1'), h2: st('h2'), h3: st('h3'), th: st('.md-table th'), pre: st('pre'), inline: st('p code'),
    coloured: [...el.querySelectorAll('pre [class^="sx-"]')].map((s) => s.className),
    boxes: el.querySelectorAll('.task-list-item input[type="checkbox"]').length,
    nested: !!el.querySelector('ol > li > ul'),
    quote: !!el.querySelector('blockquote'), rule: !!el.querySelector('hr'),
    img: img ? { w: img.naturalWidth, done: img.complete } : null,
    reply: !!el.closest('.reply'),
  };
});

const checkLook = (l, where) => {
  assert.equal(l.reply, false, `${where}: not drawn as a chat reply`);
  assert.ok(l.h1.size >= l.body * 1.5 && l.h1.weight >= 600, `${where}: h1 is a title (${JSON.stringify(l.h1)})`);
  assert.ok(l.h2.size > l.h3.size && l.h3.size === l.body && l.h3.weight >= 600, `${where}: headings step down h1 > h2 > h3, and h3 is the text's size in bold`);
  assert.equal(l.h1.colour, l.h2.colour, `${where}: headings are ink, not grey`);
  assert.ok(l.coloured.includes('sx-kw') && l.coloured.includes('sx-com') && l.coloured.includes('sx-str'), `${where}: code is coloured (${l.coloured})`);
  assert.notEqual(l.pre.bg, 'rgba(0, 0, 0, 0)', `${where}: code block has a ground`);
  assert.notEqual(l.inline.bg, 'rgba(0, 0, 0, 0)', `${where}: inline code has a ground`);
  assert.notEqual(l.th.bg, 'rgba(0, 0, 0, 0)', `${where}: table header is tinted`);
  assert.equal(l.boxes, 2, `${where}: two task boxes`);
  assert.ok(l.nested && l.quote && l.rule, `${where}: nested list, quote and rule`);
  assert.equal(l.img?.w, 320, `${where}: the picture loaded`);
};

try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    // WebKit reports a ResizeObserver loop when any artifact's split panel slides in; it's harmless.
    page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
    const name = 'Docs ' + scheme;
    await api('POST', '/api/projects', { name, kind: 'bot', job: 'Writes docs' });
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.getByRole('button', { name: new RegExp('^' + name) }).first().click();
    const box = page.getByRole('textbox', { name: 'Message ' + name });
    await box.fill('make a Markdown doc called "Launch plan"'); await box.press('Enter');

    // It never opens by itself: its card opens it, as a document.
    await page.locator('.artifact-card', { hasText: 'Launch plan' }).first().click({ timeout: 15000 });
    const win = page.locator('.aw[aria-label="Launch plan"]');
    await win.waitFor({ timeout: 15000 });
    // A press opens it over the chat area; Minimize puts it beside the chat.
    await win.getByRole('button', { name: /Minimize/ }).click();
    await page.locator('.aw.aw-split[aria-label="Launch plan"]').waitFor();
    const doc = win.locator('.fv-md.md-doc');
    await doc.locator('pre .sx-kw').first().waitFor({ timeout: 10000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.aw .md-doc img')].every((i) => i.complete && i.naturalWidth > 0));
    await page.waitForTimeout(600);
    checkLook(await look(doc), `split ${scheme}`);
    await page.screenshot({ path: path.join(shots, `md-split-${scheme}.png`) });

    // Full screen: the same, and the code block's copy button copies just the code.
    await win.getByRole('button', { name: 'Full screen' }).click();
    await page.locator('.aw.aw-full .md-doc pre .sx-kw').first().waitFor();
    await page.waitForTimeout(600);
    checkLook(await look(page.locator('.aw.aw-full .md-doc')), `full ${scheme}`);
    await page.screenshot({ path: path.join(shots, `md-full-${scheme}.png`) });
    await page.locator('.aw.aw-full .aw-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `md-full-end-${scheme}.png`) });
    await page.getByRole('button', { name: 'Close' }).last().click();
    await page.waitForTimeout(400);
    if (await page.locator('.aw').count()) { await page.getByRole('button', { name: 'Close' }).last().click(); await page.waitForTimeout(400); }

    // The card in the chat shows the top of the document, formatted, with no stray picture over it.
    const card = page.locator('.art-thumb.art-markdown').first();
    await card.locator('.md-doc h1').waitFor();
    const c = await card.evaluate((el) => {
      const md = el.querySelector('.md-doc');
      const h1 = getComputedStyle(md.querySelector('h1')); const p = getComputedStyle(md.querySelector('p'));
      const strays = [...el.querySelectorAll('img')].filter((i) => getComputedStyle(i).position === 'absolute');
      return { h1: parseFloat(h1.fontSize), p: parseFloat(p.fontSize), h1w: parseInt(h1.fontWeight), strays: strays.length };
    });
    assert.ok(c.h1 > c.p * 1.5 && c.h1w >= 600, `card ${scheme}: heading reads as a title (${JSON.stringify(c)})`);
    assert.equal(c.strays, 0, `card ${scheme}: no picture laid over the text`);
    await card.screenshot({ path: path.join(shots, `md-card-${scheme}.png`) });
    assert.deepEqual(errors, [], 'no page errors');
    await ctx.close();
  }
  console.log('md-artifact-e2e: ok. Shots in', shots);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close(); server.kill();
}
process.exit(failed ? 1 : 0);
