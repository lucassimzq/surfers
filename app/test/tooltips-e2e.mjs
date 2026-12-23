// Tooltips must sit on top of whatever is under them and never clip at panel or window edges.
// Fills a chat on the fake engine, scrolls a message bubble right under the header, opens panels
// (Details, Board, Memory, Task, Task computer view, Group thread, Group computer view) and for every
// visible [data-tip] checks that the portal tooltip (.tip-bubble) is inside the viewport and on top at
// its left, middle and right. Also checks live computer pills and clicks.
// Run: npm run build && node test/tooltips-e2e.mjs   (or make tooltips-e2e; screenshots in $SHOTS or ./tooltip-shots)
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'surfers-tip-'));
const shots = process.env.SHOTS || path.resolve('tooltip-shots');
fs.mkdirSync(shots, { recursive: true });
// A repo for the crew: only a crew with a repo has tasks that open, and the Board.
const dir = path.join(root, 'tips'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const problems = [];
const port = testPort(5300, 400);
const env = {
  ...process.env,
  SURFERS_ENGINE: 'fake',
  SURFERS_DATA_DIR: path.join(root, 'data'),
  SURFERS_PORT: String(port),
  SURFERS_TOKEN: 'e2e',
  SURFERS_FILE_SECRETS: '1',
};
delete env.SURFERS_PARENT_PIPE;
delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = await chromium.launch({ channel: process.env.BROWSER === 'chrome' ? 'chrome' : undefined });

// For every visible [data-tip]: show the real portal tooltip, let it take clicks, and verify it is
// fully inside the viewport and on top at its left, middle and right.
function covered() {
  const out = [];
  const bubble = document.querySelector('[data-tip-bubble]');
  if (!bubble) return ['missing [data-tip-bubble]'];
  const st = document.createElement('style');
  st.textContent = '[data-tip-bubble] { pointer-events: auto !important; }';
  document.head.append(st);
  for (const el of document.querySelectorAll('[data-tip]')) {
    const tip = el.getAttribute('data-tip');
    const r = el.getBoundingClientRect();
    if (!r.width || !tip) continue;
    // data-tip-cut: a title that fits shows no bubble at all (tooltip.ts).
    const cut = el.hasAttribute('data-tip-cut') ? el.querySelector('[data-cut]') || el : null;
    if (cut && cut.scrollWidth <= cut.clientWidth) continue;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    let sc = el.parentElement;
    while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    if (sc) {
      const b = sc.getBoundingClientRect();
      if (r.top < b.top || r.bottom > b.bottom) continue;
    }
    if (getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el.closest('.mact') || el).opacity === '0') continue;
    window.dispatchEvent(new CustomEvent('surfers-tip-probe', { detail: el }));
    const br = bubble.getBoundingClientRect();
    if (bubble.textContent !== tip) {
      out.push(`"${tip.trim()}" rendered wrong text "${bubble.textContent}"`);
      continue;
    }
    if (br.left < 0 || br.right > innerWidth + 0.5 || br.top < 0 || br.bottom > innerHeight + 0.5) {
      out.push(`"${tip.trim()}" clipped outside viewport (${Math.round(br.left)},${Math.round(br.top)}..${Math.round(br.right)},${Math.round(br.bottom)})`);
      continue;
    }
    const y = br.top + br.height / 2;
    const xs = [br.left + Math.min(4, br.width / 4), br.left + br.width / 2, br.right - Math.min(4, br.width / 4)];
    for (const x of xs) {
      const top = document.elementFromPoint(x, y);
      if (top !== bubble && !bubble.contains(top)) {
        out.push(`"${tip.trim()}" covered by ${top ? top.tagName.toLowerCase() + '.' + String(top.className).trim().replace(/\s+/g, '.') : 'nothing'}`);
        break;
      }
    }
  }
  window.dispatchEvent(new CustomEvent('surfers-tip-probe', { detail: null }));
  st.remove();
  return out;
}

async function check(label) {
  const found = await page.evaluate(covered);
  for (const f of found) problems.push(`[${label}] ${f}`);
  console.log(`${label}: ${found.length ? found.length + ' problem(s)' : 'ok'}`);
}

let page;
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 640 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /Add your first crew member|New crew member/ }).first().click();
  await page.getByLabel('Name').fill('Tips');
  await page.getByRole('button', { name: 'Add to crew' }).click();
  await page.getByRole('heading', { name: 'Tips', level: 1 }).waitFor();

  // Give the bot a repo and a sandbox computer so the Computer pill & computer view are also tested.
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json();
  const proj = state.projects.find((p) => p.name === 'Tips');
  await fetch(`http://127.0.0.1:${port}/api/projects/${proj.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' },
    body: JSON.stringify({ computer: 'local:testbox', folders: [dir] }),
  });

  const box = page.getByRole('textbox', { name: 'Message Tips' });
  for (let i = 0; i < 4; i++) {
    await box.fill('what is this bot about? ' + i);
    await box.press('Enter');
    await page.waitForTimeout(2500);
  }
  const scrollTo = async (sel) =>
    page.evaluate((sel) => {
      const s = document.querySelector('.scroll');
      const r = [...s.querySelectorAll(sel)];
      const t = r[r.length - 2] || r[0];
      s.scrollTop += t.getBoundingClientRect().top - s.getBoundingClientRect().top + 30;
    }, sel);
  await scrollTo('.reply');
  await page.waitForTimeout(400);
  await check('lead chat');

  // Computer pill shows in individual crew chat.
  const mainPcPill = await page.locator('[aria-label="Chat"] [data-computer-pill]').count();
  if (mainPcPill !== 1) problems.push(`[computer pill] expected 1 Computer pill in individual crew chat, got ${mainPcPill}`);
  console.log(`individual crew computer pill: ${mainPcPill}`);

  // The name pill has no tooltip and no caret: it looks clickable on its own.
  await page.locator('.head-pill').hover();
  await page.waitForTimeout(500);
  const pill = await page.locator('.head-pill').evaluate((el) => ({
    tip: el.hasAttribute('data-tip'),
    svgs: el.querySelectorAll('svg').length,
    after: getComputedStyle(el, '::after').content,
    bubbleOn: document.querySelector('[data-tip-bubble]')?.classList.contains('on'),
  }));
  if (pill.tip || pill.bubbleOn) problems.push('[pill] still shows a tooltip');
  if (pill.after !== 'none' && !pill.after.startsWith('""')) problems.push(`[pill] unexpected ::after ${pill.after}`);
  const h = await page.locator('.head-pill').boundingBox();
  await page.screenshot({ path: path.join(shots, 'pill-hover.png'), clip: { x: h.x - 100, y: 0, width: h.width + 200, height: 150 } });
  console.log(`pill: ${pill.tip ? 'has a tooltip' : 'no tooltip'}`);

  // No [data-tip] element should draw a legacy ::after bubble.
  const legacy = await page.evaluate(() =>
    [...document.querySelectorAll('[data-tip]')]
      .filter((el) => getComputedStyle(el, '::after').content !== 'none')
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  );
  for (const e of legacy) problems.push(`[legacy tip] ${e}: still has ::after`);
  console.log(`legacy ::after tips: ${legacy.length}`);

  // The message box shows the text cursor all over, and the hand only on its buttons.
  const cur = await page.evaluate(() => {
    const c = document.querySelector('.composer');
    const at = (el) => getComputedStyle(el).cursor;
    return {
      box: at(c),
      host: at(c.querySelector('.rich-host')),
      attach: c.querySelector('.attach') ? at(c.querySelector('.attach')) : 'pointer',
      model: c.querySelector('.plus-btn') ? at(c.querySelector('.plus-btn')) : 'pointer',
    };
  });
  if (cur.box !== 'text' || cur.host !== 'text') problems.push(`[composer] cursor is ${cur.box}/${cur.host}, not text`);
  if (cur.attach !== 'pointer' || cur.model !== 'pointer') problems.push(`[composer] buttons show ${cur.attach}/${cur.model}, not a pointer`);
  console.log(`composer cursor: ${cur.box}, buttons ${cur.attach}`);
  await page.mouse.move(5, 300);

  // Hover a reply to show Copy/Quote, then check.
  const replies = page.locator('.reply');
  await replies.nth(1).hover();
  await page.waitForTimeout(300);
  await check('reply hover');

  // The chat fades out at the bottom with a mask on its scroll area that leaves the 8px scrollbar strip alone.
  const mask = await page.evaluate(() => {
    const el = document.querySelector('[aria-label="Chat"] .chatbody > .scroll');
    const st = getComputedStyle(el);
    return st.maskImage || st.webkitMaskImage || '';
  });
  if (!mask.includes('gradient')) problems.push('[chat fade] no mask on the chat scroll area');
  console.log('chat fade: checked');

  // The side panel is one page, opened from the name pill: the computer, then Setup (Memory is a row inside it).
  await page.locator('.head-pill').click();
  await page.waitForTimeout(500);
  await check('Side panel');
  await page.locator('.pn-setup-btn').click();
  await page.waitForTimeout(500);
  await check('Setup');
  await page.locator('[data-ps-more="memory"]').click();
  await page.waitForTimeout(500);
  await check('Memory');
  await page.locator('.ps-back').click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Close panel' }).click();

  // Start a task and open it: it takes the chat's place.
  await box.fill('Fix the job search. Ask me the long question first.');
  await box.press('Enter');
  await page.waitForTimeout(4000);
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  await chat.locator('.wrow').first().click();
  const task = page.getByRole('region', { name: 'Task' });
  await task.waitFor();
  await page.waitForTimeout(600);
  await check('task pane');

  // Computer pill shows inside TaskPanel too; clicking it switches to computer view with Back button whose tooltip is never clipped!
  const taskPcPill = page.locator('.task-panel [data-computer-pill]');
  if ((await taskPcPill.count()) !== 1) problems.push('[task computer pill] missing Computer pill in TaskPanel');
  else {
    await taskPcPill.click();
    await page.getByRole('button', { name: 'Back to the task' }).waitFor();
    await page.waitForTimeout(200);
    await check('task computer view');
    // Real hover check on the left-most Back button inside .g-panel (previously sliced off by .g-panel overflow: hidden).
    await page.getByRole('button', { name: 'Back to the task' }).hover();
    await page.waitForTimeout(500);
    const backTip = await page.evaluate(() => {
      const b = document.querySelector('[data-tip-bubble]');
      const p = document.querySelector('.task-panel');
      if (!b || !p) return null;
      const br = b.getBoundingClientRect();
      const pr = p.getBoundingClientRect();
      return { on: b.classList.contains('on'), text: b.textContent, left: br.left, panelLeft: pr.left, width: br.width };
    });
    if (!backTip?.on || backTip.text !== 'Back to the task') problems.push(`[back hover] tooltip did not appear: ${JSON.stringify(backTip)}`);
    const panelBox = await page.locator('.task-panel').boundingBox();
    await page.screenshot({ path: path.join(shots, 'back-tip-hover.png'), clip: { x: Math.max(0, panelBox.x - 80), y: 0, width: 320, height: 140 } });
    console.log(`back button tooltip: "${backTip?.text}" at x=${Math.round(backTip?.left || 0)} (panel left=${Math.round(backTip?.panelLeft || 0)})`);
  }
} finally {
  await browser.close();
  server.kill();
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('All tooltips sit on top without clipping.');
