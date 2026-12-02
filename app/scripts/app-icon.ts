// The app icon: the app's own surfer cat (APP_AVATAR, drawn by src/ui/cat-svg.tsx) on a beach sky, for the Mac app and the iPhone app.
// npx tsx scripts/app-icon.ts mac <icons folder>     writes 32x32, 128x128, 128x128@2x, icon.png (512) and icon.icns
// npx tsx scripts/app-icon.ts ios <file.png>         writes one 1024 square with no transparency (iOS refuses clear icons)
// Needs Playwright (BROWSER=chrome uses the installed Chrome). To change the look, edit SKY and CAT_SIZE below, or APP_AVATAR in src/shared/avatars.ts.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CatSvg } from '../src/ui/cat-svg.tsx';
import { APP_AVATAR } from '../src/shared/avatars.ts';

// Playwright is not a dependency here, as in the e2e scripts: it is found where it is installed.
const { chromium } = createRequire(import.meta.url)('playwright');

// Beach sky: light blue at the top fading to sand (the website's sky and sand).
const SKY = 'linear-gradient(180deg,#9FD3E8 0%,#F6E3C4 100%)';
// How much of the tile the cat fills.
const CAT_SIZE = '84%';
// No blink, and a plain clip id (React's ':R0:' ids don't resolve in url(#...)).
const cat = renderToStaticMarkup(createElement(CatSvg, { id: APP_AVATAR, noBlink: true }))
  .replace(/:R\w*:/g, 'catclip')
  .replace('class="avatar-svg" ', '');
const tile = `<div class="cat">${cat}</div>`;
const catCss = `.cat{width:${CAT_SIZE};height:${CAT_SIZE}}.cat svg{width:100%;height:100%;display:block}`;

// macOS draws no mask: the icon brings its own rounded square (824 of 1024) and shadow, clear around it.
const macPage = `<style>html,body{margin:0;background:transparent}
.c{width:1024px;height:1024px;display:grid;place-items:center}
.t{width:824px;height:824px;border-radius:185px;background:${SKY};box-shadow:0 10px 24px rgba(0,0,0,.28);display:grid;place-items:center}
${catCss}</style><div class="c"><div class="t">${tile}</div></div>`;
// iOS cuts its own corners, so it gets the whole square.
const iosPage = `<style>html,body{margin:0;background:#F6E3C4}
.c{width:1024px;height:1024px;background:${SKY};display:grid;place-items:center}
${catCss}</style><div class="c">${tile}</div>`;

async function shoot(html: string, size: number, transparent: boolean): Promise<Buffer> {
  const browser = await chromium.launch(process.env.BROWSER === 'chrome' ? { channel: 'chrome' } : {});
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: size / 1024 });
  await page.setContent(html);
  const png = await page.screenshot({ omitBackground: transparent });
  await browser.close();
  return png;
}

/** An .icns is a header and a list of PNGs, each tagged with its size. */
function icns(entries: [string, Buffer][]): Buffer {
  const parts = entries.map(([type, png]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

const [kind, out] = process.argv.slice(2);
if (kind === 'mac' && out) {
  const sizes = [16, 32, 64, 128, 256, 512, 1024];
  const png = Object.fromEntries(await Promise.all(sizes.map(async (s) => [s, await shoot(macPage, s, true)] as const)));
  fs.writeFileSync(path.join(out, '32x32.png'), png[32]);
  fs.writeFileSync(path.join(out, '128x128.png'), png[128]);
  fs.writeFileSync(path.join(out, '128x128@2x.png'), png[256]);
  fs.writeFileSync(path.join(out, 'icon.png'), png[512]);
  fs.writeFileSync(path.join(out, 'icon.icns'), icns([
    ['icp4', png[16]], ['icp5', png[32]], ['icp6', png[64]], ['ic07', png[128]], ['ic08', png[256]],
    ['ic09', png[512]], ['ic10', png[1024]], ['ic11', png[32]], ['ic12', png[64]], ['ic13', png[256]], ['ic14', png[512]],
  ]));
} else if (kind === 'ios' && out) {
  fs.writeFileSync(out, await shoot(iosPage, 1024, false));
} else {
  console.error('Usage: app-icon.ts mac <icons folder> | ios <file.png>');
  process.exit(1);
}
