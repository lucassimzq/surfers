// Image models on this Mac, end to end on the fake engine (installs are pretend): open Settings,
// AI, browse and search, install MiniMax H3-Image, pick it for a project, ask for an image.
// Run: npm run build && node test/local-models-e2e.mjs   (screenshots go to $SHOTS or ./e2e-shots/local-models)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-lm-'));
const shots = process.env.SHOTS || path.resolve('e2e-shots/local-models');
fs.mkdirSync(shots, { recursive: true });
const port = testPort(4900, 300);
const server = spawn('node', ['dist/server/main.js'], {
  env: { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_IMAGES: '1', SURFERS_FAKE_MAC: '64,512' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = (method, p, body) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-surfers-token': 'e2e', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());

const browser = await chromium.launch();
let failed = false;
try {
  await api('POST', '/api/projects', { name: 'Mochi app', folders: [] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const shot = (n) => page.screenshot({ path: path.join(shots, `${n}.png`) });
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.getByRole('button', { name: /Mochi app/ }).first().click();

  // Settings > AI: nothing on this Mac yet.
  await page.keyboard.press('Meta+,'); // Settings ("This Mac" in the sidebar is a label now, and the gear may offer a Claude Code update first)
  const dlg = page.getByRole('dialog', { name: 'Settings' });
  await dlg.getByRole('navigation').getByRole('button', { name: 'AI', exact: true }).click();
  await dlg.locator('[data-image-makers]').waitFor();
  await shot('1-image-makers-empty');

  // Browse: the app's list and Hugging Face.
  await dlg.locator('[data-browse]').click();
  await dlg.locator('[data-model-detail="h3-image"]').waitFor();
  await dlg.locator('[data-hub-item]').first().waitFor();
  await shot('2-browse');
  await dlg.getByRole('textbox', { name: 'Search models' }).fill('turbo');
  await dlg.locator('[data-hub-item="example-lab/fast-image-turbo"]').click();
  await dlg.locator('[data-hub-detail]').waitFor();
  await shot('3-search-no-runner');
  await dlg.getByRole('tab', { name: 'Fits this Mac' }).click();
  await dlg.getByRole('textbox', { name: 'Search models' }).fill('');
  await page.waitForTimeout(600);
  await shot('3b-fits-filter');
  await dlg.locator('.mcp-cats button').first().click();
  await dlg.locator('[data-catalog-item="h3-image"]').click();

  // Install sheet: Install stays off until the licence is accepted.
  await dlg.locator('[data-install-open]').click();
  const sheet = dlg.locator('[data-install-sheet]');
  await sheet.waitFor();
  if (!(await sheet.locator('[data-install]').isDisabled())) throw new Error('Install should wait for the licence');
  await sheet.getByLabel('I accept the licence').check();
  await shot('4-install-sheet');
  await sheet.locator('[data-install]').click();

  // Installing, then Ready.
  await dlg.locator('[data-installing="h3-image"]').waitFor();
  await page.waitForFunction(() => /Downloading the model/.test(document.querySelector('[data-installing]')?.textContent || ''));
  await page.waitForTimeout(800);
  await shot('5-installing');
  await dlg.locator('[data-model-row="h3-image"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => /test image took/.test(document.querySelector('[data-model-row="h3-image"]')?.textContent || ''));
  await shot('6-ready');

  // Your own server.
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await dlg.getByLabel('Address').fill('http://localhost:8080');
  await dlg.getByLabel('Name').fill('Studio PC');
  await shot('7-add-server');
  await dlg.locator('[data-server-sheet]').getByRole('button', { name: 'Add' }).click();
  await dlg.locator('b', { hasText: 'Studio PC' }).waitFor();
  const drawer = dlg.getByRole('combobox', { name: 'Images are made by' });
  await drawer.selectOption({ label: 'MiniMax H3-Image' });
  await page.waitForFunction(() => document.querySelector('[aria-label="Images are made by"]')?.value === 'local:h3-image');
  if ((await api('GET', '/api/image-makers')).default !== 'local:h3-image') throw new Error('the pick is saved');
  await shot('8-defaults');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });

  // Crew member settings: Images on, Made by.
  await page.locator('.head-pill').click(); // the crew member's settings, in Details, then its Images page
  // Images sits under Setup, Advanced in the side panel.
  const setup = page.locator('#side-panel.open .pn-setup-btn');
  await setup.waitFor();
  if ((await setup.getAttribute('aria-expanded')) !== 'true') await setup.click();
  await page.locator('#side-panel .ps-adv').waitFor();
  if (!(await page.locator('[data-ps-more="images"]').isVisible())) await page.locator('.ps-adv').click();
  await page.locator('[data-ps-more="images"]').click();
  const sw = page.getByRole('checkbox', { name: 'Make images' });
  await sw.waitFor({ state: 'attached' });
  await calm(page); // the page slides in, and a click in the middle of that lands beside the switch
  if (!(await sw.isChecked())) await sw.click({ force: true });
  await page.locator('[data-made-by]').waitFor();
  await page.locator('[data-made-by]').selectOption('local:h3-image');
  await page.waitForFunction(() => document.querySelector('[data-made-by]')?.value === 'local:h3-image');
  await page.waitForTimeout(400);
  await page.locator('[data-project-images]').scrollIntoViewIfNeeded();
  await shot('9-project-made-by');

  // Chat: the image says who drew it.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Mochi app/ }).first().click();
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Draw an app icon for Mochi: a white blob on a soft lavender background');
  await page.keyboard.press('Enter');
  await page.locator('[data-made-image] img').first().waitFor();
  const cap = await page.locator('[data-made-image] .made-by').first().textContent();
  if (cap !== 'MiniMax H3-Image · this Mac') throw new Error('Caption was ' + cap);
  await page.waitForTimeout(500);
  await shot('10-chat-image');
  await ctx.close();
  console.log('Local models e2e passed. Screenshots in ' + shots);
} catch (e) {
  failed = true;
  console.error(e);
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
} finally {
  await browser.close();
  await new Promise((r) => (server.on('exit', r), server.kill()));
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
