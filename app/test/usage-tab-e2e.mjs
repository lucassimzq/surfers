// Settings, Usage (ui/usage-settings.tsx) on the fake engine, which reports made-up plan limits and token totals the
// way Claude Code does:
// - Settings has its own Usage tab next to AI (no "AI & Usage" any more; plus-menu-e2e covers the dock's link to it);
// - Claude's card shows the 5-hour session and the week with reset times; with SURFERS_FAKE_USAGE=close a warning
//   sits on top and the card says Close;
// - after a lead turn and a task, "Where it went" lists the crew member and the task with their tokens and cost;
// - icons sit exactly centred: nav icons in their rows, the warning mark in its dot, the AI's mark against its name,
//   the state pill's word in the pill.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/usage-tab-e2e.mjs   (or make usage-tab-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-usage-tab-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

async function start(extra) {
  const port = testPort(7300, 300);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', ...extra };
  delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
  delete env.AO_PARENT_PIPE;
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  return { port, server };
}

/** The server's answer to a GET (the page's own polling can't wait on a promise). */
const get = (p) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'x-surfers-token': 'e2e' } }).then((r) => r.json());
async function until(ok, ms) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 500));
  }
}
const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** The painted box of an element's own text, not its line box. */
const textBox = (loc) => loc.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
const near = (a, b, what, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(2)} vs ${b.toFixed(2)}`);

/** Settings from the gear, then its Usage tab, once the plan numbers are in. */
async function openUsage(page) {
  await until(async () => !!(await get('/api/state')).usage?.claude?.week, 30000);
  await page.locator('.main .composer').waitFor();
  await page.locator('.side-foot [data-open-settings]').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Usage' }).click();
}

let { port, server } = await start({});
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' })).newPage();
  const shoot = async (name, el) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      await (el || page).screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  // Plan limits come from the Claude Code sign-in (made-up numbers on the fake engine).
  const v = await fetch(`http://127.0.0.1:${port}/api/accounts/claude/via`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ via: 'claude-code' }) });
  assert.ok(v.ok, await v.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const box = page.getByRole('textbox', { name: 'Message KL' });
  await box.waitFor();

  // A lead turn and a task, so there are tokens to count.
  await box.fill('hello there');
  await box.press('Enter');
  await box.fill('build the screen fix');
  await box.press('Enter');
  await until(async () => {
    const s = await get('/api/usage/spend?days=7');
    if (!(s.crew.length > 0 && s.tasks.length > 0)) return false;
    return !(await get('/api/state')).messages.some((m) => m.run?.live);
  }, 60000);

  await openUsage(page);
  const tab = page.locator('[data-usage-settings]');
  await tab.waitFor();
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  assert.deepEqual((await nav.getByRole('button').allInnerTexts()).map((t) => t.trim()).filter((t) => t !== 'Developer'), ['General', 'Account', 'AI', 'Usage', 'Git', 'Apps', 'Computers', 'Routines', 'Storage']);
  assert.equal(await nav.getByRole('button', { name: 'Usage' }).getAttribute('aria-current'), 'page');

  const card = tab.locator('[data-usage-card="claude"]');
  await page.waitForFunction(() => /34%/.test(document.querySelector('[data-usage-card="claude"]')?.textContent || ''), null, { timeout: 30000 });
  const words = (await card.innerText()).replace(/\s+/g, ' ');
  assert.match(words, /5 hours 34%/, words);
  assert.match(words, /This week 61%/, words);
  assert.match(words, /Resets in 2h 10m/, words);
  assert.equal(await card.locator('.ut-pill').count(), 0, 'nothing to say while it is fine');

  const spend = tab.locator('[data-usage-spend]');
  await spend.locator('.ut-row:not(.ut-hd)').first().waitFor();
  const crewRow = (await spend.locator('.ut-row:not(.ut-hd)').first().innerText()).replace(/\s+/g, ' ');
  assert.match(crewRow, /^KL \d+(\.\d)?[kM]? \$\d+\.\d\d$/, crewRow);
  // The header row is as tall as a plain row of small type (8px above and below), not the chat header's height.
  assert.ok((await spend.locator('.ut-row.ut-hd').boundingBox()).height < 36, 'header row height');
  await spend.getByRole('radio', { name: 'Task' }).click();
  const taskRow = (await spend.locator('.ut-row:not(.ut-hd)').first().innerText()).replace(/\s+/g, ' ');
  assert.match(taskRow, /screen fix/i, taskRow);
  assert.match(taskRow, /KL/, taskRow);
  await spend.getByRole('radio', { name: 'Crew' }).click();

  // Centring: every nav icon in its row, the AI's mark against its name, the pill's word in the pill.
  for (const b of await nav.getByRole('button').all()) {
    const [bb, ib] = [await b.boundingBox(), await b.locator('svg').first().boundingBox()];
    near(centre(ib).y, centre(bb).y, `nav icon in ${await b.innerText()}`);
  }
  const head = card.locator('.ut-head');
  near(centre(await head.locator('.ag-mark').boundingBox()).y, centre(await head.boundingBox()).y, 'AI mark in card head');
  await shoot('usage-tab', page.locator('.setwin'));

  // Close to the limit: a warning on top, the card says Close, its meter turns amber.
  await page.keyboard.press('Escape');
  server.kill();
  await new Promise((r) => server.once('exit', r));
  ({ port, server } = await start({ SURFERS_FAKE_USAGE: 'close' }));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  await until(async () => ((await get('/api/state')).usage?.claude?.session?.pct || 0) >= 90, 30000);
  await openUsage(page);
  const alert = page.locator('[data-usage-alerts] .ut-alert').first();
  await alert.waitFor();
  assert.match((await alert.innerText()).replace(/\s+/g, ' '), /Claude · 5-hour session is at 92%\. Resets .+ in 1h 10m/);
  const pill = page.locator('[data-usage-card="claude"] .ut-pill');
  assert.match(await pill.innerText(), /Close/);
  const [pb, pt] = [await pill.boundingBox(), await textBox(pill)];
  near(centre(pt).x, centre(pb).x, 'pill word, across');
  near(centre(pt).y, centre(pb).y, 'pill word, down', 1);
  assert.equal(await page.locator('[data-usage-card="claude"] .ut-bar.close').count(), 1);
  // The warning mark is drawn about its middle, so its painted box centres in the dot.
  const dot = alert.locator('.ut-alert-ico');
  const [db, sb] = [await dot.boundingBox(), await dot.locator('svg').boundingBox()];
  near(centre(sb).x, centre(db).x, 'warning mark, across');
  near(centre(sb).y, centre(db).y, 'warning mark, down');
  near(centre(db).y, centre(await alert.boundingBox()).y, 'warning dot in its row', 0.75); // WebKit rounds this row's text to half pixels, now up, now down
  await shoot('usage-tab-close', page.locator('.setwin'));
  console.log('usage-tab-e2e: ok', shots);
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  server.kill();
}
