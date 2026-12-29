// OpenCode, OpenRouter and Your own API (ui/agents.tsx, ui/views.tsx) on the fake engine:
// - Settings, AI, Add another AI: the three rows with their own ways in (free models, Sign in, Add endpoint).
// - OpenRouter: Sign in is busy at once, waits on the browser, downloads OpenCode with a bar, then "connected";
//   the row shows the key's credit.
// - Your own API: a preset fills the form, Test finds the format and models, Add connects it; a URL that can't be
//   reached says why. The connected row keeps Add endpoint.
// - OpenCode: Use free models connects it (OpenCode is already there by then).
// - The model picker: another AI's model in two presses with no step back, looking changes nothing, one size whatever
//   is in it, logos and usage bars exactly centred, the arrow keys, and a short window;
// - OpenRouter's long list has a search box, prices, stars (a Starred heading) and the credit card;
//   Your own API's models sit under the endpoint's name.
// WebKit by default (what the Mac app runs in), BROWSER=chrome for Chrome. Light and dark screenshots go to $SHOTS.
// Run: npm run build && node test/third-party-e2e.mjs   (or make third-party-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { calm } from './calm.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-third-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'repo'); fs.mkdirSync(dir);
const port = testPort(7600, 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1', SURFERS_FAKE_SIGNIN_MS: '1500', SURFERS_FAKE_INSTALL_MS: '2500' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
delete env.SURFERS_DAEMON; // set there too; the background server makes its own key, so the page couldn't open
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shoot = async (name) => {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await calm(page);
      await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  assert.ok(r.ok, await r.text());
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
  await page.locator('.side-foot [data-open-settings]').click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
  await page.locator('[data-add-ai]').click();

  // 1. The three rows, each with its own way in.
  const or = page.locator('[data-agent-row="openrouter"]');
  const oc = page.locator('[data-agent-row="opencode"]');
  const cu = page.locator('[data-agent-row="custom"]');
  await cu.waitFor();
  assert.match(await or.innerText(), /OpenRouter[\s\S]*installs OpenCode when you connect/);
  assert.equal(await oc.getByRole('button', { name: 'Use free models' }).count(), 1);
  assert.equal(await or.getByRole('button', { name: 'Sign in' }).count(), 1);
  assert.equal(await cu.getByRole('button', { name: 'Add endpoint' }).count(), 1);
  assert.equal(await cu.getByRole('button', { name: 'Add API key' }).count(), 0, 'Your own API keeps its keys per endpoint');
  await shoot('third-list');

  // 2. OpenRouter: busy at once, the browser, OpenCode's download, connected; then the credit on the row.
  await or.getByRole('button', { name: 'Sign in' }).click();
  const orSheet = page.locator('[data-connect-sheet="openrouter"]');
  await orSheet.waitFor();
  assert.match(await orSheet.innerText(), /Sign in with OpenRouter[\s\S]*OpenRouter key/);
  await shoot('third-openrouter-sheet');
  const signIn = orSheet.locator('[data-sign-in]');
  await signIn.click();
  assert.equal(await signIn.getAttribute('aria-busy'), 'true', 'busy right after the click');
  await orSheet.locator('[data-sign-in-wait]').waitFor();
  assert.match(await orSheet.innerText(), /Finish signing in, in your browser/);
  await orSheet.locator('.cm-bar:not(.indet), .ag-installwait, [role="progressbar"]').first().waitFor();
  await page.waitForFunction(() => /Downloading OpenCode/.test(document.querySelector('[data-connect-sheet="openrouter"]')?.textContent || ''), null, { timeout: 10000 });
  assert.equal(await oc.locator('.install-bar, [role="progressbar"]').count(), 0, 'OpenCode’s own row stays quiet while it downloads for OpenRouter');
  await shoot('third-openrouter-download');
  await page.locator('[data-connect-sheet="openrouter"][data-stage="connected"]').waitFor({ timeout: 15000 });
  await shoot('third-openrouter-connected');
  await page.locator('[data-connect-sheet="openrouter"]').waitFor({ state: 'detached', timeout: 6000 });
  await page.waitForFunction(() => /\$15\.88 of \$20 left/.test(document.querySelector('[data-agent-row="openrouter"]')?.textContent || ''), null, { timeout: 10000 });

  // 3. Your own API: a preset, Test, Add. A URL that can't be reached says why.
  if (!(await cu.isVisible())) await page.locator('[data-add-ai]').click();
  await cu.getByRole('button', { name: 'Add endpoint' }).click();
  const ep = page.locator('[data-endpoint-sheet]');
  await ep.waitFor();
  assert.equal(await ep.locator('[data-endpoint-add]').count(), 0, 'Add shows once Test worked');
  await ep.getByRole('radio', { name: 'Other' }).click();
  await ep.locator('#ep-name').fill('Broken');
  await ep.locator('#ep-url').fill('https://fail.example.com/v1');
  await ep.locator('[data-endpoint-test]').click();
  await ep.locator('[data-endpoint-error]').waitFor();
  assert.match(await ep.locator('[data-endpoint-error]').innerText(), /Couldn’t reach it/);
  await shoot('third-endpoint-fail');
  // A preset whose service lists its models: the list takes the place of the preset's names.
  await ep.getByRole('radio', { name: 'MiniMax' }).click();
  await ep.locator('[data-endpoint-test]').click();
  await ep.locator('[data-endpoint-ok]').waitFor();
  assert.equal(await ep.locator('#ep-models').inputValue(), 'MiniMax-M4, MiniMax-M4-Highspeed, MiniMax-M3.1-Flash');
  await ep.getByRole('radio', { name: 'Moonshot (Kimi)' }).click();
  assert.equal(await ep.locator('#ep-url').inputValue(), 'https://api.moonshot.ai/anthropic');
  assert.equal(await ep.locator('[data-endpoint-error]').count(), 0, 'a new pick clears the old error');
  await ep.locator('#ep-key').fill('sk-test-1234567890abcdef');
  await ep.locator('[data-endpoint-test]').click();
  await ep.locator('[data-endpoint-ok]').waitFor();
  assert.match(await ep.locator('[data-endpoint-ok]').innerText(), /Works · Anthropic format · 2 models/);
  assert.equal(await ep.getByRole('radio', { name: 'Anthropic' }).getAttribute('aria-checked'), 'true');
  await shoot('third-endpoint-tested');
  await ep.locator('[data-endpoint-add]').click();
  await ep.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction(() => /^Your own API\s*Moonshot \(Kimi\)/.test(document.querySelector('[data-agent-row="custom"]')?.textContent || ''));
  assert.equal(await cu.getByRole('button', { name: 'Add endpoint' }).count(), 1, 'the connected row keeps Add endpoint');

  // 4. OpenCode on its free models.
  if (!(await oc.isVisible())) await page.locator('[data-add-ai]').click();
  await oc.getByRole('button', { name: 'Use free models' }).click();
  const ocSheet = page.locator('[data-connect-sheet="opencode"]');
  await ocSheet.waitFor();
  assert.match(await ocSheet.innerText(), /Free models[\s\S]*no account needed/);
  await ocSheet.locator('[data-sign-in]').click();
  await page.locator('[data-connect-sheet="opencode"][data-stage="connected"]').waitFor({ timeout: 10000 });
  assert.match(await ocSheet.innerText(), /OpenCode’s free models now/);
  await ocSheet.waitFor({ state: 'detached', timeout: 6000 });
  await page.waitForFunction(() => /^OpenCode\s*OpenCode’s free models/.test(document.querySelector('[data-agent-row="opencode"]')?.textContent || ''));
  await shoot('third-settings-connected');
  // Usage: OpenRouter's credit has a card with its limit, and the other two say who bills them.
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Usage', exact: true }).click();
  const credit = page.locator('[data-usage-card="openrouter"][data-usage-credit]');
  await credit.waitFor();
  assert.match((await credit.innerText()).replace(/\s+/g, ' '), /OpenRouter \$0\.38 today Credit 21% \$15\.88 left/);
  for (const [id, says] of [['custom', /Whoever runs each endpoint bills it/], ['opencode', /free models have no plan/]]) {
    const card = page.locator(`[data-usage-card="${id}"]`);
    assert.match(await card.innerText(), /No limits reported/);
    await card.locator('.sr-i').click();
    await page.locator('.sr-pop', { hasText: says }).waitFor({ timeout: 5000 });
    await card.locator('.sr-i').click();
    await page.locator('.sr-pop').waitFor({ state: 'detached' });
  }
  await shoot('third-usage');
  await page.keyboard.press('Escape');

  // 5. The picker: OpenRouter's list with search, prices, stars and credit; Your own API under its endpoint.
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  const composer = page.locator('.main .composer');
  await composer.locator('[data-composer-model]').click();
  const models = composer.locator('.model-pop');
  await models.waitFor();
  await models.locator('[data-model-ai="openrouter"]').waitFor();
  await calm(page);
  const chipText = () => composer.locator('[data-composer-model]').innerText();
  const place = async () => JSON.stringify(await models.boundingBox());
  const [chip0, place0] = [await chipText(), await place()];
  // Looking at each AI swaps the list in place: same size, same spot, and the model in use stays.
  const logos = await models.locator('[data-model-ai]').evaluateAll((els) => els.map((x) => x.dataset.modelAi));
  assert.deepEqual(logos, ['claude', 'opencode', 'openrouter', 'custom'], 'only connected AIs, in the usual order');
  for (const a of logos) {
    await models.locator(`[data-model-ai="${a}"]`).click();
    await models.locator(`[data-model-view="${a}"]`).waitFor();
    assert.equal(await place(), place0, `the menu stays put on ${a}`);
  }
  assert.equal(await chipText(), chip0, 'looking changes nothing');
  assert.match(await models.locator('[data-model-says]').innerText(), /stays in use until you pick a model/);
  assert.equal(await models.locator('[data-model-ai="openrouter"] [data-model-usage-bar]').getAttribute('data-pct'), '21');
  assert.match(await models.locator('[data-model-ai="openrouter"]').getAttribute('aria-label'), /OpenRouter · \$15\.88 left/);
  // Each logo and bar is exactly in the middle of its circle.
  const off = await models.locator('.tm-tab').evaluateAll((els) => els.flatMap((t) => {
    const r = t.getBoundingClientRect();
    return [...t.querySelectorAll('svg, .tm-mini')].map((x) => {
      const b = x.getBoundingClientRect();
      return Math.max(Math.abs(b.x + b.width / 2 - r.x - r.width / 2), x.matches('svg') ? Math.abs(b.y + b.height / 2 - r.y - r.height / 2) : 0);
    });
  }));
  assert.ok(off.every((d) => d < 0.01), 'logos and bars centred: ' + off);
  // The arrows: from the models to the logos, along them, and back; Escape closes and leaves the model alone.
  await models.locator('[data-model-ai="claude"]').click();
  await page.keyboard.press('ArrowDown');
  await models.locator('[data-model-view="opencode"]').waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'option');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.modelAi), 'opencode');
  await page.keyboard.press('Escape');
  await models.waitFor({ state: 'detached' });
  assert.equal(await chipText(), chip0);
  // A short window: it still fits, and the logos and models scroll inside it.
  const size = page.viewportSize();
  await page.setViewportSize({ width: size.width, height: 420 });
  await composer.locator('[data-composer-model]').click();
  await models.waitFor();
  await calm(page);
  const low = await models.boundingBox();
  assert.ok(low.y >= 0 && low.y + low.height <= 420, 'fits a short window: ' + JSON.stringify(low));
  await shoot('third-picker-short');
  await page.setViewportSize(size);
  await calm(page);
  assert.equal(await models.locator('[data-model-ai="custom"]').count(), 1);
  await shoot('third-picker-all');
  await models.locator('[data-model-ai="openrouter"]').click();
  const search = models.locator('[data-models-search]');
  await search.waitFor();
  assert.match(await search.getAttribute('placeholder'), /^Search \d+ models$/);
  const kimi = models.locator('[data-model-id="moonshotai/kimi-k3"]');
  assert.match(await kimi.innerText(), /Kimi K3\s*\$0\.60 · \$2\.50/);
  assert.match((await models.locator('[data-picker-credit]').innerText()).replace(/\s+/g, ' '), /Credit \$4\.12 of \$20\.00 · today \$0\.38 \$15\.88 left/);
  await kimi.hover();
  await kimi.locator('.tm-star').click();
  await models.locator('.tm-sec', { hasText: 'Starred' }).waitFor();
  assert.equal(await models.locator('.tm-models [data-model-id]').first().getAttribute('data-model-id'), 'moonshotai/kimi-k3', 'starred first');
  await shoot('third-picker-openrouter');
  await search.fill('glm');
  assert.equal(await models.locator('.tm-models [data-model-id]').count(), 1);
  await shoot('third-picker-search');
  await search.fill('');
  await kimi.click();
  await page.waitForFunction(() => /Kimi K3/.test(document.querySelector('.main .composer [data-composer-model]')?.textContent || ''), null, { timeout: 5000 });
  // Picking a model is the answer, so its menu closes, as any menu on a Mac does; Your own API is there next time.
  await models.waitFor({ state: 'detached' });
  await composer.locator('[data-composer-model]').click();
  await models.locator('[data-model-ai="custom"]').click();
  await models.locator('.tm-sec', { hasText: 'Moonshot (Kimi)' }).waitFor();
  await shoot('third-picker-custom');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('third-party e2e: ok · screenshots in ' + shots);
} finally {
  await browser.close();
  server.kill();
}
