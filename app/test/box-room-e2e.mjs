// The text in the message box always has a comfortable width, whatever stands beside it (measureComposerExpand in
// ui.tsx): with too little room next to the buttons it takes the whole box and they go in a row under it. Types letter
// by letter in a crew's chat and a task's, idle and while the agent works (Stop and After this join the row), from the
// widest box to one narrower than the smallest window gives, and checks after every letter:
//   - the text has room, and the box never flips between its two layouts
//   - Stop, After this and Send are whole, level and inside the box; only the model's name is cut short
//   - an agent that finishes, a file, larger text and a long model name change none of that
// Run: npm run build && node test/box-room-e2e.mjs   (or make box-room-e2e). BUILD=<folder> runs another build, SHOTS=<folder> keeps pictures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
import { calm } from './calm.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = process.env.BUILD || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-room-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const file = path.join(root, 'notes.txt'); fs.writeFileSync(file, 'hello');
const base = `http://127.0.0.1:${testPort(7500, 300)}`;
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_FAKE_LIVE: '1', SURFERS_FAKE_CHECK_MS: '300000', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: new URL(base).port, SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
for (const k of ['SURFERS_PARENT_PIPE', 'AO_PARENT_PIPE', 'SURFERS_DAEMON']) delete env[k]; // set when an agent of the app runs this
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome', args: ['--use-mock-keychain'] }) : await pw[engine].launch();
const call = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${p}: ${r.status}`);
  return r.json().catch(() => ({}));
};
const until = async (f, what) => {
  for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('never happened: ' + what);
};
const fails = [];

/** The box as it is laid out (what is drawn may still be on its way there). */
const look = (box) => box.evaluate((e) => {
  const q = (s) => e.querySelector(s);
  const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width, mid: b.top + b.height / 2 }; };
  const chip = q('.model-chip');
  return {
    box: r(e), wide: e.classList.contains('is-expanded'), text: q('.rich-host').clientWidth, chip: chip && r(chip), send: r(q('.composer-send')), moving: e.hasAttribute('data-moving'),
    buttons: [...e.querySelectorAll('.composer-send .send, .composer-send .send-later')].map((b) => ({ ...r(b), name: b.getAttribute('aria-label') || b.textContent, cut: b.scrollWidth > b.clientWidth + 1 })),
    lines: q('.rich').firstElementChild.getBoundingClientRect().height / parseFloat(getComputedStyle(q('.rich')).lineHeight),
  };
});

/** Types `words` letter by letter and checks the box after each. */
async function type(page, box, where, words, { least = 160 } = {}) {
  await box.locator('.rich').click();
  let was, flips = 0, narrow = Infinity;
  for (const c of words) {
    await page.keyboard.type(c);
    const s = await look(box);
    if (was !== undefined && was !== s.wide) flips++;
    was = s.wide;
    narrow = Math.min(narrow, s.text);
    check(s, where);
  }
  if (narrow < least) fails.push(`${where}: the text had only ${narrow}px`);
  if (flips > 1) fails.push(`${where}: the box changed its layout ${flips} times while typing`);
}
function check(s, where) {
  const say = (m) => { const l = `${where}: ${m}`; if (!fails.includes(l)) fails.push(l); };
  for (const b of s.buttons) {
    if (b.cut || b.w < (b.name === 'After this' ? 70 : 28)) say(`${b.name} is cut`);
    if (b.r > s.box.r - 6 || b.l < s.box.l) say(`${b.name} sticks out of the box`);
    if (Math.abs(b.mid - s.buttons[0].mid) > 0.5) say(`${b.name} isn't level with the others`);
  }
  if (s.chip && (s.chip.l < s.box.l + 36 || s.chip.r > s.buttons[0].l + 0.5)) say('the model picker runs into the buttons');
  if (s.chip && Math.abs(s.chip.mid - s.buttons[0].mid) > 0.5) say('the model picker isn’t level with the buttons');
}
const empty = async (page, box) => { await box.locator('.rich').click(); await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace'); await page.waitForTimeout(60); };
const width = (page, w) => page.addStyleTag({ content: `.composer { width: ${w}px !important; align-self: center; }` });
const shoot = async (page, box, name) => { if (process.env.SHOTS) { await calm(page); fs.mkdirSync(process.env.SHOTS, { recursive: true }); await box.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); } };

/** One chat, at every width: `mode` is in the names only. */
async function chat(page, box, where) {
  for (const w of [900, 600, 520, 460, 400, 340, 300]) {
    await width(page, w); await page.waitForTimeout(80);
    check(await look(box), `${where} at ${w}, empty`);
    await type(page, box, `${where} at ${w}`, "How's it going");
    await shoot(page, box, `${where.replace(/\W+/g, '-')}-${w}`);
    await empty(page, box);
    if ((await look(box)).wide) fails.push(`${where} at ${w}: an empty box keeps two rows`);
  }
}

try {
  const project = await call('POST', '/api/projects', { name: 'KL', folders: [dir] });
  await call('POST', '/api/projects', { name: 'Notes', folders: [] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, colorScheme: 'dark', deviceScaleFactor: 2 })).newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(e.message)) fails.push('page error: ' + e.message); });
  await page.goto(`${base}/?t=e2e`);
  const go = async (space, n) => {
    await page.locator(`.rail-btn[data-space=${space}]`).click();
    await page.getByRole('button', { name: new RegExp('^' + n + '\\b') }).first().click();
    await page.getByRole('heading', { name: n, level: 1 }).waitFor();
  };
  await go('crews', 'Notes');
  const box = page.locator('.composer:visible').first();
  await chat(page, box, 'crew, idle');

  // Working: your first letter brings Stop and After this.
  await width(page, 900);
  await type(page, box, 'crew', 'Run the long check'); await page.keyboard.press('Enter');
  await box.locator('.send.is-stop').waitFor();
  await chat(page, box, 'crew, working');
  assert.ok((await look(box)).buttons.length, 'the buttons were there to check');

  // A long model name is what gives way, and larger text and a file change nothing.
  await width(page, 340);
  await box.locator('.model-chip-t').evaluate((e) => { e.firstChild.textContent = 'Gemini 4.5 Flash Thinking Experimental · Extra high'; });
  await page.waitForTimeout(80);
  await type(page, box, 'a long model name', 'How are you');
  await shoot(page, box, 'long-name');
  await page.locator('input[type=file]').first().setInputFiles(file); await box.locator('.pend-item').waitFor();
  await type(page, box, 'with a file', ' and this');
  await shoot(page, box, 'file');
  await empty(page, box);
  const only = await look(box);
  check(only, 'only a file');
  if (only.text < 160) fails.push(`only a file: the text had only ${only.text}px`);
  await box.locator('.pend-x').first().click();
  const big = await page.addStyleTag({ content: '.composer .rich-host { font-size: 21px !important; line-height: 28px !important; }' });
  await type(page, box, 'larger text', 'How are you');
  await shoot(page, box, 'larger-text');
  await big.evaluate((e) => e.remove());
  await empty(page, box);

  // The agent finishes while you write: your words stay where they are, also with the next letters.
  await width(page, 460);
  await type(page, box, 'before it finishes', 'Then this');
  if (!(await look(box)).wide) fails.push('at 460 while it works the text needs its own row');
  const pid = (await call('GET', '/api/state')).projects.find((p) => p.name === 'Notes').id;
  await call('POST', `/api/projects/${pid}/stop`, {});
  await box.locator('.send.is-stop').waitFor({ state: 'detached' });
  await type(page, box, 'after it finished', ' too');
  if (!(await look(box)).wide) fails.push('the words moved because the agent finished');
  await empty(page, box);

  // The smallest window with the side panel open, as it really is.
  await page.addStyleTag({ content: '.composer { width: auto !important; align-self: stretch !important; }' });
  await page.setViewportSize({ width: 960, height: 640 });
  await page.getByRole('heading', { name: 'Notes', level: 1 }).click();
  await calm(page);
  console.log(`960px window, side panel open: the box is ${Math.round((await look(box)).box.w)}px wide`);
  await type(page, box, 'the smallest window', "How's it going");
  await empty(page, box);

  // A task's chat.
  await page.setViewportSize({ width: 1280, height: 760 });
  await go('projects', 'KL');
  await page.locator('.composer:visible .rich').first().click(); await page.keyboard.type('Fix the typo in the README'); await page.keyboard.press('Enter');
  await until(async () => (await call('GET', '/api/state')).tasks.find((t) => t.projectId === project.id && !t.busy), 'a task that rests');
  await page.locator('.crew-chat .wrow').first().click();
  const tbox = page.locator('.task-focus .composer, .task-panel .composer').first();
  await tbox.waitFor(); await calm(page);
  await chat(page, tbox, 'task, idle');
  await width(page, 900);
  await type(page, tbox, 'task', 'Run the long check'); await page.keyboard.press('Enter');
  await tbox.locator('.send.is-stop').waitFor();
  await chat(page, tbox, 'task, working');
} catch (e) {
  fails.push(String(e.stack));
} finally { await browser.close(); server.kill(); }
if (fails.length) { console.error('\n' + fails.join('\n')); process.exitCode = 1; }
else console.log(`The text in the message box always has room (${engine}).`);
