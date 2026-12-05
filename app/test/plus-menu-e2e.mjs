// The message box with separated model chip and plan usage (Option A):
// + is pure actions (Attach files, Run later) with no usage ring or plan limits; the inline model chip sits left of
// Send and opens ModelMenu in one click; plan usage lives solely in the bottom-left dock (plus a quiet limit strip
// above the box only when limited); Settings splits Connected AIs and Plan usage into sub-tabs.
// Run: npm run build && node test/plus-menu-e2e.mjs   (or make plus-menu-e2e)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'chrome';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-plus-'));
const shots = process.env.SHOTS || path.join(root, 'shots'); fs.mkdirSync(shots, { recursive: true });
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

async function run(mode) {
  const port = 7300 + Math.floor(Math.random() * 600);
  const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data-' + (mode || 'plain')), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
  if (mode) env.SURFERS_FAKE_USAGE = mode; else delete env.SURFERS_FAKE_USAGE;
  delete env.SURFERS_PARENT_PIPE;
  const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
  const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' })).newPage();
    const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
    assert.ok(r.ok, await r.text());
    // Plan limits come from the Claude Code sign-in (made-up numbers on the fake engine).
    const v = await fetch(`http://127.0.0.1:${port}/api/accounts/claude/via`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ via: 'claude-code' }) });
    assert.ok(v.ok, await v.text());
    await page.goto(`http://127.0.0.1:${port}/?t=e2e`);
    await page.getByRole('button', { name: /^KL\b/ }).first().click();
    const box = page.getByRole('textbox', { name: 'Message KL' });
    await box.waitFor();
    const shoot = async (name) => {
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`), clip: { x: 260, y: 300, width: 1020, height: 520 } });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    };
    const composer = page.locator('.main .composer');
    const plus = composer.locator('[data-plus]');
    const modelChip = composer.locator('[data-composer-model]');
    const dockUsage = page.locator('[data-usage-dock]');

    // Wait for fake plan usage to load in the bottom-left dock.
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-usage-dock]');
      return el && /(%|Back at)/.test(el.textContent || '');
    }, { timeout: 20000 });

    // One line: compact 42px box with pixel-exact centering of +, model chip, Send, and their icons.
    const [pb, mb, sb, cb, pSvg, sSvg] = await Promise.all([
      plus.boundingBox(),
      modelChip.boundingBox(),
      composer.locator('.send').boundingBox(),
      composer.boundingBox(),
      plus.locator('svg').boundingBox(),
      composer.locator('.send svg').boundingBox(),
    ]);
    const centerY = (r) => r.y + r.height / 2;
    const centerX = (r) => r.x + r.width / 2;
    assert.ok(cb.height >= 40 && cb.height <= 44, 'compact single-line height (~42px): ' + cb.height);
    assert.ok(Math.abs(centerY(pb) - centerY(cb)) <= 0.5, `+ button vertically centered in box (${centerY(pb)} vs ${centerY(cb)})`);
    assert.ok(Math.abs(centerY(mb) - centerY(cb)) <= 0.5, `model chip vertically centered in box (${centerY(mb)} vs ${centerY(cb)})`);
    assert.ok(Math.abs(centerY(sb) - centerY(cb)) <= 0.5, `Send button vertically centered in box (${centerY(sb)} vs ${centerY(cb)})`);
    assert.ok(Math.abs((pb.x - cb.x) - (pb.y - cb.y)) <= 0.5, `+ button concentric left/top inset (${pb.x - cb.x} vs ${pb.y - cb.y})`);
    assert.ok(Math.abs(((cb.x + cb.width) - (sb.x + sb.width)) - (sb.y - cb.y)) <= 0.5, `Send button concentric right/top inset (${(cb.x + cb.width) - (sb.x + sb.width)} vs ${sb.y - cb.y})`);
    assert.ok(Math.abs(centerX(pSvg) - centerX(pb)) <= 0.5 && Math.abs(centerY(pSvg) - centerY(pb)) <= 0.5, '+ icon centered in + button');
    assert.ok(Math.abs(centerX(sSvg) - centerX(sb)) <= 0.5 && Math.abs(centerY(sSvg) - centerY(sb)) <= 0.5, 'Send icon centered in Send button');
    assert.equal(await composer.locator('[data-plus-ring]').count(), 0, 'no usage ring around +');

    const dockText = (await dockUsage.innerText()).trim();
    const chipRing = modelChip.locator('[data-model-usage-ring="claude"]');
    await chipRing.waitFor();
    const ringBox = await chipRing.boundingBox();
    assert.ok(Math.abs(centerY(ringBox) - centerY(mb)) <= 0.5, `14px usage ring vertically centered in model chip (${centerY(ringBox)} vs ${centerY(mb)})`);
    const chipPct = Number(await chipRing.getAttribute('data-pct'));
    if (!mode) {
      assert.match(dockText, /61%/, 'bottom-left dock shows the fuller window (61%)');
      assert.equal(chipPct, 61, 'model chip ring shows fuller window (61%)');
      assert.equal(await modelChip.evaluate((el) => el.classList.contains('tone-close') || el.classList.contains('tone-limit')), false, 'no warning/limit tint while fine');
      assert.equal(await page.locator('[data-limit-strip]').count(), 0, 'no limit strip when not limited');
    } else if (mode === 'close') {
      assert.match(dockText, /92%/, 'bottom-left dock shows 92% when close');
      assert.equal(chipPct, 92, 'model chip ring shows 92% when close');
      assert.equal(await modelChip.evaluate((el) => el.classList.contains('tone-close')), true, 'model chip wears close warning tint');
      assert.equal(await dockUsage.evaluate((el) => el.classList.contains('near')), true);
      assert.equal(await page.locator('[data-limit-strip]').count(), 0, 'no limit strip when close');
    } else {
      assert.match(dockText, /Back at/, 'bottom-left dock shows reset time when limited');
      assert.equal(chipPct, 100, 'model chip ring is full (100%) when limited');
      assert.equal(await modelChip.evaluate((el) => el.classList.contains('tone-limit')), true, 'model chip wears limit tint');
      const strip = page.locator('[data-limit-strip="claude"]');
      await strip.waitFor();
      assert.match(await strip.innerText(), /Claude limit reached/);
      // Clicking "Switch model" opens the model menu directly.
      await strip.getByRole('button', { name: 'Switch model' }).click();
      await composer.locator('.model-pop').waitFor();
      await page.keyboard.press('Escape');
      await composer.locator('.model-pop').waitFor({ state: 'detached' });
    }
    await shoot('box-' + (mode || 'plain'));

    // The + menu: pure actions (Attach files + Run later), no Model and no Plan limits.
    await plus.click();
    const pop = composer.locator('.plus-pop');
    await pop.waitFor();
    assert.equal(await pop.locator('[data-plus-attach]').isDisabled(), false);
    assert.equal(await pop.locator('[data-plus-later]').isDisabled(), true, 'Run later waits for text');
    assert.match(await pop.locator('[data-plus-later]').innerText(), /Type a message first/);
    assert.equal(await pop.locator('[data-plus-model]').count(), 0, 'no Model row inside +');
    assert.equal(await pop.locator('[data-plus-plan]').count(), 0, 'no Plan limits inside +');
    // It opens upward, above the box.
    const popBox = await pop.boundingBox();
    assert.ok(popBox.y + popBox.height <= cb.y + 1, 'the menu sits above the box');
    await shoot('menu-' + (mode || 'plain'));
    if (mode) return;

    // Escape closes +, and clicking the model chip opens ModelMenu in 1 click.
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    await modelChip.click();
    const models = composer.locator('.model-pop');
    await models.waitFor();
    assert.ok(await models.locator('.tm-models').count(), 'the model menu opens directly from the model chip');
    assert.match(await models.locator('[data-model-group-usage="claude"]').innerText(), /61%/, 'picker title shows Claude 61%');
    const pickerUsage = models.locator('[data-picker-usage="claude"]');
    await pickerUsage.waitFor();
    assert.match((await pickerUsage.innerText()).replace(/\s+/g, ' '), /This session.*34%.*This week.*61%/, 'picker usage card shows session and weekly bars');
    await shoot('model');
    // All AIs: one row per connected AI with its plan, without switching; a row opens that AI again.
    await models.locator('[data-models-all]').click();
    const claudeRow = models.locator('[data-model-ai="claude"]');
    await claudeRow.waitFor();
    assert.equal(await models.locator('.tm-models').count(), 0, 'All AIs shows the AIs, not one AI\'s models');
    assert.match((await claudeRow.innerText()).replace(/\s+/g, ' '), /Claude.*61%/, 'Claude row shows its model and 61%');
    await shoot('model-all');
    await claudeRow.click();
    await models.locator('[data-picker-usage="claude"]').waitFor();
    await page.keyboard.press('Escape');
    await models.waitFor({ state: 'detached' });

    // Bottom-left dock Usage → opens Settings directly on the Plan usage sub-tab.
    await dockUsage.click();
    const dockPop = page.locator('.usage-dock-pop');
    await dockPop.waitFor();
    await dockPop.getByRole('button', { name: /Usage/ }).click();
    await page.locator('[data-plan-usage="claude"]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.setwin').waitFor({ state: 'detached' });

    // Clicking + twice toggles it cleanly.
    await plus.click();
    await pop.waitFor();
    await plus.click();
    await pop.waitFor({ state: 'detached' });

    // Expanding multi-line: long text moves above + and Send, and + / Send stay anchored inside the card throughout the entire animation.
    await box.click();
    const longMulti = 'Line one of a multi-line message that jumps straight from single-line to several lines tall.\nLine two to verify the card grows upward smoothly.\nLine three so + and Send never push down off the card or bounce back.\nLine four for extra height.';
    // Start sampling every animation frame right before triggering expansion.
    const sampleFrames = page.evaluate(() => new Promise((resolve) => {
      const comp = document.querySelector('.main .composer');
      const plusEl = comp.querySelector('[data-plus]');
      const sendEl = comp.querySelector('.send');
      const richEl = comp.querySelector('.rich');
      const startPlusBottom = plusEl.getBoundingClientRect().bottom;
      const startSendBottom = sendEl.getBoundingClientRect().bottom;
      const samples = [];
      const t0 = performance.now();
      function tick() {
        const cb = comp.getBoundingClientRect();
        const pb = plusEl.getBoundingClientRect();
        const sb = sendEl.getBoundingClientRect();
        const rb = richEl.getBoundingClientRect();
        samples.push({
          t: Math.round(performance.now() - t0),
          compH: cb.height,
          richH: rb.height,
          plusOverflow: pb.bottom - cb.bottom,
          sendOverflow: sb.bottom - cb.bottom,
          plusDrift: Math.abs(pb.bottom - startPlusBottom),
          sendDrift: Math.abs(sb.bottom - startSendBottom),
        });
        if (performance.now() - t0 < 360) requestAnimationFrame(tick);
        else resolve(samples);
      }
      requestAnimationFrame(tick);
    }));
    await box.fill(longMulti);
    await page.waitForFunction(() => document.querySelector('.main .composer')?.classList.contains('is-expanded'));
    const frames = await sampleFrames;
    const minRichH = Math.min(...frames.map((f) => f.richH));
    const maxPlusOverflow = Math.max(...frames.map((f) => f.plusOverflow));
    const maxSendOverflow = Math.max(...frames.map((f) => f.sendOverflow));
    const maxPlusDrift = Math.max(...frames.map((f) => f.plusDrift));
    const maxSendDrift = Math.max(...frames.map((f) => f.sendDrift));
    assert.ok(minRichH >= 18, `text disappeared/collapsed to ${minRichH}px during expand`);
    assert.ok(maxPlusOverflow <= 0, `plus button pushed outside card bottom during expand: ${maxPlusOverflow}px`);
    assert.ok(maxSendOverflow <= 0, `send button pushed outside card bottom during expand: ${maxSendOverflow}px`);
    assert.ok(maxPlusDrift < 2, `plus button bounced vertically during expand: ${maxPlusDrift}px`);
    assert.ok(maxSendDrift < 2, `send button bounced vertically during expand: ${maxSendDrift}px`);
    const [pbExp, mbExp, sbExp, inExp, cbExp] = await Promise.all([
      plus.boundingBox(),
      modelChip.boundingBox(),
      composer.locator('.send').boundingBox(),
      composer.locator('.composer-input').boundingBox(),
      composer.boundingBox(),
    ]);
    assert.ok(Math.abs(centerY(pbExp) - centerY(sbExp)) <= 0.5, 'expanded + and Send share exact center Y');
    assert.ok(Math.abs(centerY(mbExp) - centerY(sbExp)) <= 0.5, 'expanded model chip and Send share exact center Y');
    assert.ok(Math.abs((pbExp.x - cbExp.x) - ((cbExp.y + cbExp.height) - (pbExp.y + pbExp.height))) <= 0.5, 'expanded + has symmetric left/bottom inset');
    assert.ok(Math.abs(((cbExp.x + cbExp.width) - (sbExp.x + sbExp.width)) - ((cbExp.y + cbExp.height) - (sbExp.y + sbExp.height))) <= 0.5, 'expanded Send has symmetric right/bottom inset');
    assert.ok(inExp.y + inExp.height <= pbExp.y + 4, 'expanded text sits above + and Send');
    assert.ok(cbExp.height > 70, 'expanded composer is taller than single-line: ' + cbExp.height);
    await shoot('box-expanded');

    // Auto-collapse back to single-line when shortened.
    await box.fill('short');
    await page.waitForFunction(() => !document.querySelector('.main .composer')?.classList.contains('is-expanded'));
    await page.waitForTimeout(320);
    const cbBack = await composer.boundingBox();
    assert.ok(cbBack.height < 60, 'auto-collapsed back to single-line: ' + cbBack.height);

    // Shift+Enter expands immediately and clearing collapses back.
    await box.press('Shift+Enter');
    await page.keyboard.type('second line');
    await page.waitForFunction(() => document.querySelector('.main .composer')?.classList.contains('is-expanded'));
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.press('Backspace');
    await page.waitForFunction(() => !document.querySelector('.main .composer')?.classList.contains('is-expanded'));

    // A task's box is the same one line, with its own inline model chip.
    await box.click();
    await page.keyboard.type('build the screen fix');
    await page.keyboard.press('Enter');
    // The task opens in the panel beside the chat, from its reply count under the message.
    await page.locator('.g-replies').first().click({ timeout: 20000 });
    const tbox = page.locator('.g-panel .composer');
    await tbox.locator('[data-composer-model]').waitFor();
    assert.equal(await tbox.locator('[data-plus-ring]').count(), 0, 'no usage ring on task +');
    await tbox.locator('[data-composer-model]').click();
    await tbox.locator('.model-pop .tm-models').waitFor();
    await page.keyboard.press('Escape');

    // Run later, once there's text, one step in.
    const tfield = tbox.locator('.rich');
    await tfield.click();
    await page.keyboard.type('later please');
    await tbox.locator('[data-plus]').click();
    await tbox.locator('[data-plus-later]').click();
    const later = tbox.locator('.plus-pop.later-page');
    await later.waitFor();
    await shoot('later');
    await later.getByRole('button', { name: /Save for later/ }).click();
    await later.waitFor({ state: 'detached' });
    await page.waitForFunction(() => ![...document.querySelectorAll('.composer .rich')].some((el) => (el.textContent || '').includes('later please')));
  } finally {
    await browser.close();
    server.kill();
  }
}

await run('');
await run('close');
await run('limited');
console.log('plus-menu-e2e: ok. Screenshots in ' + shots);
