// Reading a page as text, clicking and filling items by number, typing straight into a field, and
// waiting for a page to finish reacting: on a real Chrome through DevTools (no Docker or X needed).
// Run: CHROME=/path/to/chrome npx tsx test/page-items-e2e.ts   (defaults to Google Chrome on a Mac)
import './stand-in-apps.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { SandboxPage, describePage } from '../src/server/sandbox-page.js';

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-items-'));
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9500 + Math.floor(Math.random() * 400);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html><title>Shop</title>
<style>.sr{position:absolute;opacity:0;width:1px;height:1px} #cover{position:fixed;left:0;top:0;width:100%;height:60px;background:#fff;z-index:9}</style>
<body style="margin:0;font:16px sans-serif">
<div id="cover">Cookie banner <button id="ok">Accept cookies</button></div>
<div style="height:80px"></div>
<h1>Find a product</h1>
<form id="f"><label>Search <input id="q" name="q" placeholder="What are you looking for?"></label>
<select id="size" aria-label="Size"><option>Small</option><option>Medium</option><option>Large</option></select>
<label><input type="checkbox" class="sr" id="news"> Send me news</label>
<button type="submit">Go</button></form>
<p id="out">No search yet</p>
<button id="count">Clicked 0 times</button>
<div id="ce" contenteditable="true" aria-label="Notes" style="border:1px solid">old note</div>
<a href="#bottom" id="hidden-link" style="display:none">Hidden</a>
<div style="height:2000px"></div><a href="#top" id="far">Back to top</a>
<script>
let n = 0;
document.getElementById('count').onclick = () => { document.getElementById('count').textContent = 'Clicked ' + (++n) + ' times'; };
document.getElementById('ok').onclick = () => document.getElementById('cover').remove();
// Like a React field: the shown value lives in script state, updated from input events.
let state = '';
document.getElementById('q').addEventListener('input', (e) => { state = e.target.value; });
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const r = await fetch('/slow?q=' + encodeURIComponent(state));
  document.getElementById('out').textContent = await r.text();
};
</script>`;

async function main() {
  const server = http.createServer(async (req, res) => {
    if (req.url?.startsWith('/slow')) {
      await wait(900);
      res.end('Results for ' + new URL(req.url, 'http://x').searchParams.get('q'));
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const site = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const kid = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(root, 'profile')}`, '--window-size=1280,800', site], { stdio: 'ignore' });
  try {
    let page: SandboxPage | null = null;
    for (let i = 0; i < 50; i++) {
      await wait(200);
      page?.close();
      page = await SandboxPage.open(PORT).catch(() => null);
      if (page && (await page.readPage().catch(() => null))?.url.startsWith(site)) break;
    }
    assert.ok(page, 'Chrome answered on its DevTools port');
    await page.loaded(5000);

    // Reading: numbered items on screen, labels as names, hidden ones left out, off-screen ones only with all.
    let read = await page.readPage();
    let text = describePage(read, false);
    console.log(text + '\n');
    const find = (name: string) => read.items.find((i) => i.name.includes(name));
    assert.equal(find('Search')?.role, 'textbox');
    assert.equal(find('Size')?.value, 'Small');
    assert.equal(find('Send me news')?.checked, false, 'a styled check box is listed by its label');
    assert.ok(!find('Hidden'), 'hidden links are left out');
    assert.ok(!find('Back to top'), 'off-screen links wait for all');
    assert.match(read.text, /Find a product/);
    assert.ok((await page.readPage(true)).items.some((i) => i.name === 'Back to top' && i.off));
    read = await page.readPage();

    // Clicking: a real press, counted by the page; a covered item says what covers it.
    await page.clickItem(find('Clicked 0')!.n);
    assert.match((await page.readPage()).text, /Clicked 1 times/);
    read = await page.readPage();
    await page.clickItem(find('Accept cookies')!.n);
    read = await page.readPage();

    // Filling: replaces old text, the page's own script hears it; dropdowns pick by option text; check boxes click through their label.
    await page.fillItem(find('Search')!.n, 'first');
    await page.fillItem(find('Search')!.n, 'red shoes');
    const size = await page.fillItem(find('Size')!.n, 'large');
    assert.equal(size.picked, 'Large');
    await page.clickItem(find('Send me news')!.n);
    await page.fillItem(find('Notes')!.n, 'new note');
    read = await page.readPage();
    assert.equal(find('Search')?.value, 'red shoes');
    assert.equal(find('Size')?.value, 'Large');
    assert.equal(find('Send me news')?.checked, true);
    assert.equal(find('Notes')?.value, 'new note');
    await assert.rejects(page.fillItem(find('Size')!.n, 'Huge'), /no option like that.*Small, Medium, Large/);
    await assert.rejects(page.clickItem(99), /no item 99/);

    // Submitting and waiting: quiet() waits out the 0.9 s request instead of a fixed pause.
    assert.ok(await page.watch());
    const t0 = Date.now();
    await page.fillItem(find('Search')!.n, 'red shoes', true);
    await wait(120);
    await page.quiet(4000);
    const waited = Date.now() - t0;
    text = (await page.readPage()).text;
    assert.match(text, /Results for red shoes/, 'the results were there when quiet() returned');
    assert.ok(waited >= 900 && waited < 2500, `waited ${waited} ms for a 900 ms request`);

    // Typing straight in: only when a page field has the focus.
    read = await page.readPage();
    await page.clickItem(find('Search')!.n);
    assert.equal(await page.typingIntoPage(), true);
    await page.insertText(' fast');
    assert.equal((await page.readPage()).items.find((i) => i.name.includes('Search'))?.value, 'red shoes fast');
    read = await page.readPage();
    await page.clickItem(read.items.find((i) => i.name.includes('Clicked'))!.n);
    assert.equal(await page.typingIntoPage(), false, 'a button has the focus, not a field');

    page.close();
    console.log(`All page item checks passed (waited ${waited} ms for the 900 ms search).`);
  } finally {
    kid.kill();
    server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
