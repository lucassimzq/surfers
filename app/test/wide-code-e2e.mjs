// A task chat that ends on a long one-line command (a code block that scrolls sideways) shows all of it at the end:
// the block sits inside its bubble, the bubble ends above the message box, and nothing changes as the message box
// grows or the window narrows and widens (the block starting and stopping to overflow). Code blocks and tables keep
// their scroll bar strip all the time, so a wide block is exactly as tall as a short one.
// The Mac's WebKit used to lay a wide block out without its scroll bar, 8px taller than its bubble and the chat
// (test/sideways-scroll.test.ts checks the CSS rule); this checks what the chat shows. WebKit by default, BROWSER=chrome for Chrome.
// Run: npm run build && node test/wide-code-e2e.mjs   (or make wide-code-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-wide-code-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));

const T0 = Date.now() - 3600e3;
const CMD = 'php artisan permission:add --name=create-api-key --group="api key" --roles=super-admin,admin,entity-admin --grant-to-users-with=update-entity';
const TABLE = '| PR | Description now |\n| --- | --- |\n| API #137 | Add `API_KEY_HASH_SECRET` to the env files before building, then `php artisan migrate` |\n| Library #121 | Merge and release with API #138 and backoffice #69 |';
const scene = { messages: [], tasks: [] };
let n = 0;
try {
  const ctxB = await browser.newContext({ viewport: { width: 1512, height: 900 }, colorScheme: 'dark' });
  const page = await ctxB.newPage();
  await routeScene(page, (s) => {
    s.tasks = [...scene.tasks, ...s.tasks];
    s.messages = [...scene.messages, ...s.messages];
    s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
  });
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  const made = await r.text();
  assert.ok(r.ok, made);
  const pid = JSON.parse(made).id;
  scene.tasks.push({ id: 'wt1', projectId: pid, title: 'API keys', brief: 'Add API keys', agent: 'claude', model: '', effort: 'high', status: 'ready', busy: false, line: '', steps: [], branch: 'fix/keys', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T0, updatedAt: T0, fromMessageId: 'wl1' });
  // Your message in the crew's chat that started it: the job's card hangs under it.
  scene.messages.push({ id: 'wl1', projectId: pid, role: 'user', text: 'Add API keys', at: T0 - 60e3 }, { id: 'wc1', projectId: pid, role: 'card', text: '', cardTaskId: 'wt1', at: T0 - 30e3 });
  const msg = (role, text) => ({ id: 'wm' + ++n, projectId: pid, taskId: 'wt1', role, text, at: T0 + n * 60e3 });
  for (let i = 0; i < 10; i++) {
    scene.messages.push(msg('user', `Question ${i}`));
    scene.messages.push(msg('assistant', `Reply ${i}. `.repeat(40) + (i === 8 ? '\n\n```\nnpm ci\n```' : '')));
  }
  scene.messages.push(msg('assistant', `I've replaced the descriptions on all five drafts:\n\n${TABLE}\n\nThe command needs \`--name\`, \`--group\` and \`--roles\`, so #138 now has the full form, for example:\n\n\`\`\`\n${CMD}\n\`\`\``));

  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  // Work is a card in the crew's chat (no task rows in the sidebar); its messages are under Talk.
  await page.locator('.wcard', { hasText: 'API keys' }).first().click();
  await page.getByRole('tab', { name: 'Talk' }).click();
  const sc = page.locator('.task-focus .scroll');
  await sc.waitFor();
  await page.waitForTimeout(800);

  /** What the end of the chat shows: the last code block, its bubble, the chat's bottom edge and the message box. */
  const look = () => sc.evaluate((el) => {
    const pres = [...el.querySelectorAll('.reply pre')];
    const pre = pres[pres.length - 1];
    const ab = pre.closest('.ab');
    const er = el.getBoundingClientRect();
    const dock = el.closest('.chatbody').querySelector('.dock').getBoundingClientRect();
    const short = pres.find((p) => p.scrollWidth <= p.clientWidth);
    return {
      gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
      wide: pre.scrollWidth > pre.clientWidth,
      overhang: pre.getBoundingClientRect().bottom - ab.getBoundingClientRect().bottom,
      bubbleBelow: ab.getBoundingClientRect().bottom - Math.min(er.bottom, dock.top),
      preH: pre.getBoundingClientRect().height,
      shortH: short ? short.getBoundingClientRect().height : 0,
      tables: [...el.querySelectorAll('.md-table')].map((t) => getComputedStyle(t).overflowX),
    };
  });
  const check = async (when) => {
    await page.waitForTimeout(400);
    const l = await look();
    assert.ok(l.wide, `${when}: the command overflows sideways`);
    assert.ok(l.gap <= 1, `${when}: the chat is at its end (${l.gap}px short)`);
    // The bubble's own 6px stays below the block.
    assert.ok(l.overhang <= -5.5, `${when}: the code block sits inside its bubble (overhang ${l.overhang})`);
    assert.ok(l.bubbleBelow <= -20, `${when}: the bubble ends above the message box (${l.bubbleBelow})`);
    assert.equal(l.preH, l.shortH, `${when}: a wide one-line block is as tall as a short one`);
    assert.deepEqual([...new Set(l.tables)], ['scroll'], `${when}: tables keep their scroll bar strip`);
    return l;
  };
  const res = {};
  res.open = await check('open');
  // The message box grows (a numbered list starts it on its own line): the end stays in view.
  await page.getByRole('textbox', { name: 'Message this task' }).click();
  await page.keyboard.type('1. ');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.task-focus .composer.is-expanded').count(), 1, 'the message box grew');
  res.typed = await check('message box grew');
  // Wider, so the command fits on its line, then back: the block lays out again each time.
  await page.setViewportSize({ width: 2000, height: 900 });
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 1512, height: 900 });
  res.resized = await check('window wider and back');
  await page.setViewportSize({ width: 1100, height: 900 });
  res.narrow = await check('narrow window');
  console.log(JSON.stringify(res));
  console.log(`wide-code-e2e: ok (${engine})`);
} finally {
  await browser.close();
  server.kill();
}
