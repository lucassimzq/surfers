// Several accounts of one app, on the fake engine with two stand-in Grafanas on this computer (nothing leaves it):
//   - one Grafana looks as it always did: one row, no names;
//   - Add > Grafana asks for both names, keeps Connect off until they're there, and suggests no limit by itself;
//   - then both sit under Grafana with their own address, limit and tool count, lined up to the half pixel;
//   - each has its own switch on a crew member, a new one starting off, and an access card offers the one it lacks;
//   - renaming or removing one leaves the other alone; one of your own servers takes a second account too.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Screenshots go to $SHOTS.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { measure } from './icon-ink.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-accounts-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const data = path.join(root, 'data');
const port = testPort(9200, 80);

// Two Grafanas that answer the app's own check, and Grafana's server as a stand-in where the app keeps the real one.
const grafana = () => new Promise((r) => { const s = http.createServer((_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('[]')); s.listen(0, '127.0.0.1', () => r(s)); });
const [dev, prod] = [await grafana(), await grafana()];
const hostOf = (s) => `127.0.0.1:${s.address().port}`;
const version = fs.readFileSync(path.join(APP, 'src/server/grafana-mcp.ts'), 'utf8').match(/GRAFANA_MCP_VERSION = '([^']+)'/)[1];
const bin = path.join(data, 'mcp-grafana', version);
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, 'mcp-grafana'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(APP, 'test/fixtures/grafana-mcp.mjs')}" "$@"\n`, { mode: 0o755 });

const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
const now = Date.now();
const project = { id: 'p1', kind: 'bot', name: 'Trip planner', face: 'cat', folders: [], model: '', effort: 'medium', leadBusy: false, pending: [], lastActivity: now, lastLine: '', createdAt: now, mcp: [] };
fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ projects: [project], tasks: [], messages: [{ id: 'm0', projectId: 'p1', role: 'user', text: 'Check the checkout dashboard', at: now - 2000 }, { id: 'acc', projectId: 'p1', role: 'access', text: '', at: now - 1000, access: { kind: 'app', app: 'Grafana', why: 'To check the checkout dashboard', status: 'open' } }], prs: [], notes: [], settings: {} }));
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const ok = (what) => console.log('ok  ' + what);
try {
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(r.ok, `${method} ${p}: ${await r.clone().text()}`);
    return r.json().catch(() => ({}));
  };
  const servers = async () => (await api('GET', '/api/state')).mcpServers;
  const { server: first } = await api('POST', '/api/mcp-catalog/grafana/form', { url: 'http://' + hostOf(dev), token: 'made-up-dev' });
  await api('PATCH', '/api/projects/p1', { mcp: [first.id] });

  const page = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (x) => !/ResizeObserver loop/.test(x.message) && errors.push(x.message));
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.side').waitFor();
  const shoot = async (name, sel = '.setwin') => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await calm(page);
      await page.locator(sel).first().screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  // Every icon in the window sits in the middle of its button or row.
  const centred = async (where) => {
    const off = (await measure(page)).filter((r) => (r.kind !== 'row' && Math.abs(r.dx) > 0.6) || Math.abs(r.dy) > 0.6);
    assert.deepEqual(off.map((r) => [r.kind, r.what, r.dx, r.dy]), [], `${where}: icons are centred`);
  };
  const apps = async () => {
    if (!(await page.locator('.setwin').count())) await page.keyboard.press('Meta+,');
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    await nav.getByRole('button', { name: 'General', exact: true }).click();
    await nav.getByRole('button', { name: 'Apps', exact: true }).click();
    await page.locator('[data-mcp-home]').waitFor();
    await calm(page);
  };

  await apps();
  assert.equal(await page.locator('.mcp-home-row').count(), 1);
  assert.equal(await page.locator('.acct-head, .acct-row').count(), 0);
  assert.match(await page.locator('[data-mcp="Grafana"]').innerText(), /^Grafana\s+3 tools$/);
  await page.locator('[data-mcp="Grafana"]').click();
  await page.locator('[data-add-account]').waitFor();
  assert.equal(await page.locator('[data-account-name]').count(), 0, 'one account has no name to change');
  assert.match(await page.locator('.set-detail').innerText(), new RegExp(`Address\\s+${hostOf(dev)}`));
  await shoot('1-one');
  ok('one account has no name and no extra rows');

  await apps();
  await page.locator('[data-add-mcp]').click();
  await page.locator('[data-browse-apps]').click();
  const tile = page.locator('[data-catalog="grafana"]');
  assert.match(await tile.innerText(), /Add another/);
  await tile.click();
  const sheet = page.getByRole('dialog', { name: 'Add another Grafana account' });
  await sheet.waitFor();
  const connect = sheet.locator('[data-connect]');
  await sheet.getByLabel('Grafana URL').fill('http://' + hostOf(prod));
  await sheet.getByLabel('Token', { exact: true }).fill('made-up-prod');
  await sheet.getByLabel('New account').fill('Prod');
  assert.ok(await connect.isDisabled(), 'the one you have needs a name too');
  await sheet.getByLabel('Current one').fill('Prod');
  assert.equal(await sheet.locator('[data-limit][aria-checked="true"]').getAttribute('data-limit'), 'all', 'no limit is suggested, even for Prod');
  await connect.click();
  await sheet.getByRole('alert').getByText('another name').waitFor();
  await sheet.getByLabel('Current one').fill('Non-prod');
  await sheet.locator('[data-limit="read"]').click();
  await shoot('2-sheet');
  const box = await sheet.evaluate((el) => { const w = el.closest('.set-body').getBoundingClientRect(), r = el.getBoundingClientRect(); return [r.top - w.top, w.bottom - r.bottom, el.clientWidth - el.scrollWidth, el.clientHeight - el.scrollHeight]; });
  assert.ok(box.every((n) => n >= 0), `the sheet fits its window without scrolling: ${box}`);
  // Every group shows all its rows: in a tall sheet they once shrank and hid the new account's name.
  assert.deepEqual(await sheet.locator('.group').evaluateAll((all) => all.map((g) => g.scrollHeight - g.clientHeight)), await sheet.locator('.group').evaluateAll((all) => all.map(() => 0)), 'no group is cut');
  await connect.click();
  await page.locator('[data-mcp-home]').waitFor();
  await page.locator('.acct-row').nth(1).waitFor();
  ok('adding asks for both names and suggests nothing by itself');

  await calm(page);
  const flat = async (l) => (await l.innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(await flat(page.locator('[data-mcp="Grafana Non-prod"]')), `Non-prod ${dev.address() && '127.0.0.1:' + dev.address().port} 3 tools`);
  assert.equal(await flat(page.locator('[data-mcp="Grafana Prod"]')), `Prod ${hostOf(prod)} Read only · 2 tools`);
  const lines = await page.evaluate(() => {
    const mid = (e) => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
    const head = document.querySelector('.acct-head'), rows = [...document.querySelectorAll('.acct-row')];
    return { words: [head, ...rows].map((r) => r.querySelector('.frow-name').getBoundingClientRect().left), ends: [head.querySelector('.iconbtn svg'), ...rows.map((r) => r.lastElementChild)].map(mid) };
  });
  for (const k of ['words', 'ends']) assert.ok(Math.max(...lines[k]) - Math.min(...lines[k]) <= 0.5, `${k} line up: ${lines[k]}`);
  await centred('Apps');
  await shoot('3-two');
  ok('both accounts sit under their app, lined up');

  await page.locator('[data-mcp="Grafana Prod"]').click();
  await page.locator('[data-account-name]').waitFor();
  assert.equal(await page.locator('[data-add-account]').count(), 0, 'the + over the accounts adds one');
  await shoot('4-detail');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.locator('#acct-name').fill('Live');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Grafana Live' }).waitFor();
  assert.deepEqual((await servers()).map((s) => [s.name, s.key]), [['Grafana Non-prod', 'grafana-non-prod'], ['Grafana Live', 'grafana-live']]);
  await page.locator('[data-limit="ask"]').click();
  await page.locator('[data-tool="update_dashboard"]').getByText('Asks first').waitFor();
  ok('a rename and a limit change one account only');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.locator('.setwin').waitFor({ state: 'detached' });

  // The crew member has Non-prod only, so the card offers the other, by its own name.
  const card = page.locator('[data-access="app"]');
  await card.waitFor();
  await shoot('5-card', '[data-access="app"]');
  assert.deepEqual(await card.getByRole('button').allInnerTexts(), ['Turn on Live', 'Not now']);
  if (!(await page.locator('#side-panel .ps-row').count())) await page.locator('.head-pill').click();
  await page.locator('#side-panel .ps-row', { hasText: 'More' }).click();
  await page.locator('#side-panel .ps-row', { hasText: 'Apps' }).click();
  const sw = (name) => page.locator(`[data-mcp-switch="${name}"] input`);
  await sw('Grafana Live').waitFor();
  assert.deepEqual([await sw('Grafana Non-prod').isChecked(), await sw('Grafana Live').isChecked()], [true, false], 'a new account starts off');
  await calm(page);
  await shoot('6-crew', '#side-panel');
  await centred('Details, Apps');
  const both = (await servers()).map((s) => s.id);
  await card.getByRole('button', { name: 'Turn on Live' }).click();
  await page.locator('.access-done', { hasText: 'Grafana Live' }).waitFor();
  assert.deepEqual((await api('GET', '/api/state')).projects[0].mcp, both);
  ok('a crew member gets each account on its own');

  await api('POST', '/api/mcp', { name: 'Notes', kind: 'local', command: process.execPath, args: [path.join(APP, 'test/fixtures/echo-mcp.mjs')], secrets: { API_KEY: 'made-up' } });
  await apps();
  await page.locator('[data-mcp="Notes"]').click();
  await page.locator('[data-add-account]').click();
  const own = page.locator('[data-own-account]');
  await own.getByLabel('Current one').fill('Home');
  await own.getByLabel('New account').fill('Work');
  await own.getByLabel('API_KEY').fill('made-up-two');
  await shoot('7-own');
  await own.locator('[data-connect]').click();
  await page.locator('[data-mcp="Notes Work"]').waitFor();
  await page.locator('[data-mcp="Notes Work"]').getByText('2 tools').waitFor();
  await shoot('8-all');

  await page.locator('[data-mcp="Grafana Live"]').click();
  await page.getByRole('button', { name: 'Remove Grafana Live…' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('[data-mcp="Grafana Non-prod"]').waitFor();
  assert.deepEqual((await servers()).map((s) => [s.name, s.status]), [['Grafana Non-prod', 'connected'], ['Notes Home', 'connected'], ['Notes Work', 'connected']]);
  ok('removing one leaves the others alone');
  assert.deepEqual(errors, [], 'no errors in the page');
} finally {
  await browser.close();
  server.kill();
  dev.close();
  prod.close();
}
console.log('Screenshots in ' + shots);
