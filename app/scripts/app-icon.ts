// The app icon: the Surfers logo (src/shared/logo.ts, the cat's head in solid ink with the eyes cut out) on a plain tile,
// for the Mac app and the iPhone app. Light is a black cat on white; dark flips it.
// npx tsx scripts/app-icon.ts mac <icons folder>          writes 32x32, 128x128, 128x128@2x, icon.png (512) and icon.icns
// npx tsx scripts/app-icon.ts ios <file.png> [dark]       writes one 1024 square with no transparency (iOS refuses clear icons)
// Needs Playwright (BROWSER=chrome uses the installed Chrome). To change the look, edit the colours and CAT_SIZE below.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { logoSvg } from '../src/shared/logo.ts';

// Playwright is not a dependency here, as in the e2e scripts: it is found where it is installed.
const { chromium } = createRequire(import.meta.url)('playwright');

const PAPER = '#FFFFFF';
const INK = '#111214';
// How much of the tile the logo's square fills.
const CAT_SIZE = '56%';

const look = (dark: boolean, small: boolean) => ({
  bg: dark ? INK : PAPER,
  cat: `<div class="cat">${logoSvg(dark ? PAPER : INK, { small })}</div>`,
});
const catCss = `.cat{width:${CAT_SIZE};height:${CAT_SIZE};margin-top:2%}.cat svg{width:100%;height:100%;display:block}`;

// macOS draws no mask: the icon brings its own rounded square (824 of 1024) and shadow, clear around it.
// The light tile gets a hairline edge so it doesn't melt into a light Dock or window.
const macPage = (small: boolean) => {
  const { bg, cat } = look(false, small);
  return `<style>html,body{margin:0;background:transparent}
.c{width:1024px;height:1024px;display:grid;place-items:center}
.t{width:824px;height:824px;border-radius:185px;background:${bg};box-shadow:0 0 0 2px rgba(0,0,0,.08),0 10px 24px rgba(0,0,0,.28);display:grid;place-items:center}
${catCss}</style><div class="c"><div class="t">${cat}</div></div>`;
};
// iOS cuts its own corners, so it gets the whole square.
const iosPage = (dark: boolean) => {
  const { bg, cat } = look(dark, false);
  return `<style>html,body{margin:0;background:${bg}}
.c{width:1024px;height:1024px;background:${bg};display:grid;place-items:center}
${catCss}</style><div class="c">${cat}</div>`;
};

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

const [kind, out, mode] = process.argv.slice(2);
if (kind === 'mac' && out) {
  const sizes = [16, 32, 64, 128, 256, 512, 1024];
  // 64 px and under get bolder eyes so they still read in Finder lists and the menu.
  const png = Object.fromEntries(await Promise.all(sizes.map(async (s) => [s, await shoot(macPage(s <= 64), s, true)] as const)));
  fs.writeFileSync(path.join(out, '32x32.png'), png[32]);
  fs.writeFileSync(path.join(out, '128x128.png'), png[128]);
  fs.writeFileSync(path.join(out, '128x128@2x.png'), png[256]);
  fs.writeFileSync(path.join(out, 'icon.png'), png[512]);
  fs.writeFileSync(path.join(out, 'icon.icns'), icns([
    ['icp4', png[16]], ['icp5', png[32]], ['icp6', png[64]], ['ic07', png[128]], ['ic08', png[256]],
    ['ic09', png[512]], ['ic10', png[1024]], ['ic11', png[32]], ['ic12', png[64]], ['ic13', png[256]], ['ic14', png[512]],
  ]));
} else if (kind === 'ios' && out) {
  fs.writeFileSync(out, await shoot(iosPage(mode === 'dark'), 1024, false));
} else {
  console.error('Usage: app-icon.ts mac <icons folder> | ios <file.png> [dark]');
  process.exit(1);
}
