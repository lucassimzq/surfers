// A long lead chat for the browser tests: the built app on the fake engine, with 420 made-up messages of very
// different heights served on top of its real state (through the app's own GET /api/state). Never anyone's real data.
// Used by long-chat-scroll-e2e.mjs, chat-jump-e2e.mjs and speed-e2e.mjs.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
export const pw = createRequire(import.meta.url)('playwright');
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

/** Question number i's needle words, for search: rare words only some messages have. */
export const NEEDLES = { 10: 'zebrafish', 150: 'quetzal', 205: 'xylophone' };
const para = (n, i) => Array.from({ length: n }, (_, k) => `Line ${k + 1} of reply ${i}: the quick brown fox jumps over the lazy dog while the surfers wait for the next set of waves to roll in.`).join('\n\n');

/**
 * Starts the server and a browser page with the long chat open. pairs: how many question and reply pairs.
 * before(page, port) runs before the page opens (more routes); mutate(state, pid) changes each state served.
 * Returns the page, the browser, the scroll area selector, a way to say "changed" like the server does, and stop().
 */
export async function longChat({ pairs = 210, width = 1300, height = 800, engine = process.env.BROWSER || 'webkit', before, mutate } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-long-'));
  const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
  const port = testPort(5800, 400);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
  delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
  // Whatever goes wrong before the scene shows, the server and the browser stop with it.
  try {
    return await scene();
  } catch (e) {
    await browser.close().catch(() => {});
    server.kill();
    throw e;
  }
  async function scene() {
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
  const made = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
  const pid = made.id;
  const T0 = Date.now() - 6 * 3600e3;
  const messages = [];
  for (let i = 0; i < pairs; i++) {
    messages.push({ id: `q${i}`, projectId: pid, role: 'user', text: `Question number ${i}` + (NEEDLES[i] ? ' ' + NEEDLES[i] : ''), delivery: 'read', at: T0 + i * 60e3 });
    messages.push({ id: `r${i}`, projectId: pid, role: 'assistant', text: para(1 + ((i * 7) % 9), i), at: T0 + i * 60e3 + 20e3 });
  }
  const extra = { messages: [] };
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
  const errors = [];
  // WebKit reports a ResizeObserver that changed sizes again within the frame; harmless, and not ours to judge here.
  page.on('pageerror', (e) => !/ResizeObserver loop/.test(e.message) && errors.push(e.message));
  await page.addInitScript(() => {
    const Real = window.EventSource; const all = [];
    window.EventSource = function (url) { const es = new Real(url); all.push(es); return es; };
    window.__changed = () => all.forEach((es) => es.onmessage?.({ data: 'changed' }));
    window.__event = (data) => all.forEach((es) => es.onmessage?.({ data }));
  });
  // The scene goes on top of the real state, through the window's own small-change route (scene-route.mjs).
  const seenAt = Date.now() + 864e5; // one value, so the project doesn't change with every state served
  const stats = await routeScene(page, (s) => {
    s.messages = [...messages, ...extra.messages, ...s.messages];
    s.projects = s.projects.map((p) => (p.id === pid ? { ...p, seenAt } : p));
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    if (mutate) mutate(s, pid);
  });
  if (before) await before(page, port);
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await page.locator('[aria-label="Chat"] .feed .reply').first().waitFor();
  await page.waitForTimeout(800);
  const stop = async () => { await browser.close(); server.kill(); };
  /** Adds a reply as if the crew member wrote it, and tells the window the state changed. */
  const reply = async (text) => { extra.messages.push({ id: 'x' + extra.messages.length, projectId: pid, role: 'assistant', text, at: Date.now() }); await page.evaluate(() => window.__changed()); };
  /** Makes the newest made-up reply longer, as a crew member writing; shows with the next state the window gets. */
  const grow = (more) => {
    if (!extra.messages.length) extra.messages.push({ id: 'grow', projectId: pid, role: 'assistant', text: '', at: Date.now() });
    const last = extra.messages.at(-1);
    extra.messages[extra.messages.length - 1] = { ...last, text: last.text + more };
  };
  return { page, browser, errors, pid, call, reply, grow, stats, stop, sc: '[aria-label="Chat"] .scroll' };
  }
}

/** Waits a few frames, so what the chat does after a change has happened. */
export const frames = (page, n = 3) => page.evaluate((n) => new Promise((r) => { const f = (k) => (k ? requestAnimationFrame(() => f(k - 1)) : setTimeout(r, 30)); f(n); }), n);
