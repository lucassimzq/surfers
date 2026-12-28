// The app icon, everywhere: the Surfers logo (src/shared/logo.ts, the cat's head in solid ink with the eyes cut out) on a
// plain tile. This is the one place every app icon comes from; test/app-icons.test.ts fails if any of them drifts to colour.
//   npx tsx scripts/app-icon.ts all            writes every icon below (what `make icons` runs)
//   npx tsx scripts/app-icon.ts mac <folder>   Mac (and the Windows .ico): 32x32, 128x128, 128x128@2x, icon.png (512), icon.icns, icon.ico
//   npx tsx scripts/app-icon.ts dev <folder>   dev.icns: Surfers Dev (make app-dev), flipped so it can't be mistaken for the real one
//   npx tsx scripts/app-icon.ts ios <folder>   iPhone AppIcon set: icon-1024.png (light), -dark and -tinted, each 1024 with no transparency
// Light is a black cat on white; dark flips it; tinted is a white cat on black that iOS recolours with the owner's tint.
// Needs Playwright (BROWSER=chrome uses the installed Chrome). To change the look, edit the colours and CAT_SIZE below.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { logoSvg } from '../src/shared/logo.ts';

// Playwright is not a dependency here, as in the e2e scripts: it is found where it is installed.
const { chromium } = createRequire(import.meta.url)('playwright');

const PAPER = '#FFFFFF';
const INK = '#111214';
// How much of the tile the logo's square fills.
const CAT_SIZE = '56%';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAC_ICONS = path.join(ROOT, 'app/src-tauri/icons');
const IOS_ICONS = path.join(ROOT, 'ios/Sources/Assets.xcassets/AppIcon.appiconset');
const DESIGN_ICON = path.join(ROOT, 'design/icon/app-icon.png');

const cat = (color: string, small: boolean) => `<div class="cat">${logoSvg(color, { small })}</div>`;
const catCss = `.cat{width:${CAT_SIZE};height:${CAT_SIZE};margin-top:2%}.cat svg{width:100%;height:100%;display:block}`;

// macOS draws no mask: the icon brings its own rounded square (824 of 1024) and shadow, clear around it.
// The light tile gets a hairline edge so it doesn't melt into a light Dock or window.
const macPage = (small: boolean, dev = false) => `<style>html,body{margin:0;background:transparent}
.c{width:1024px;height:1024px;display:grid;place-items:center}
.t{width:824px;height:824px;border-radius:185px;background:${dev ? INK : PAPER};box-shadow:0 0 0 2px ${dev ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.08)'},0 10px 24px rgba(0,0,0,.28);display:grid;place-items:center}
${catCss}</style><div class="c"><div class="t">${cat(dev ? PAPER : INK, small)}</div></div>`;

// iOS cuts its own corners, so it gets the whole square.
type IosLook = 'light' | 'dark' | 'tinted';
const IOS_LOOK: Record<IosLook, { bg: string; ink: string }> = {
  light: { bg: PAPER, ink: INK },
  dark: { bg: INK, ink: PAPER },
  // Tinted icons are read as brightness only: iOS paints the light parts in the owner's tint over its own dark backdrop.
  tinted: { bg: '#000000', ink: PAPER },
};
const iosPage = (look: IosLook) => {
  const { bg, ink } = IOS_LOOK[look];
  return `<style>html,body{margin:0;background:${bg}}
.c{width:1024px;height:1024px;background:${bg};display:grid;place-items:center}
${catCss}</style><div class="c">${cat(ink, false)}</div>`;
};

type Browser = { newPage(o: object): Promise<{ setContent(h: string): Promise<void>; screenshot(o: object): Promise<Buffer>; close(): Promise<void> }>; close(): Promise<void> };

async function shoot(browser: Browser, html: string, size: number, transparent: boolean): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: size / 1024 });
  await page.setContent(html);
  const png = await page.screenshot({ omitBackground: transparent });
  await page.close();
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

/** An .ico (Windows) is a directory of PNGs; 256 is written as 0. */
function ico(entries: [number, Buffer][]): Buffer {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(([size, png], i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...entries.map(([, png]) => png)]);
}

async function macSizes(browser: Browser, dev = false): Promise<Record<number, Buffer>> {
  // 64 px and under get bolder eyes so they still read in Finder lists and the menu.
  const png: Record<number, Buffer> = {};
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) png[s] = await shoot(browser, macPage(s <= 64, dev), s, true);
  return png;
}

const macIcns = (png: Record<number, Buffer>) => icns([
  ['icp4', png[16]], ['icp5', png[32]], ['icp6', png[64]], ['ic07', png[128]], ['ic08', png[256]],
  ['ic09', png[512]], ['ic10', png[1024]], ['ic11', png[32]], ['ic12', png[64]], ['ic13', png[256]], ['ic14', png[512]],
]);

const dev = async (browser: Browser, out: string) => fs.writeFileSync(path.join(out, 'dev.icns'), macIcns(await macSizes(browser, true)));

async function mac(browser: Browser, out: string) {
  const png = await macSizes(browser);
  fs.writeFileSync(path.join(out, '32x32.png'), png[32]);
  fs.writeFileSync(path.join(out, '128x128.png'), png[128]);
  fs.writeFileSync(path.join(out, '128x128@2x.png'), png[256]);
  fs.writeFileSync(path.join(out, 'icon.png'), png[512]);
  fs.writeFileSync(path.join(out, 'icon.icns'), macIcns(png));
  fs.writeFileSync(path.join(out, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((s) => [s, png[s]])));
}

async function ios(browser: Browser, out: string) {
  for (const look of ['light', 'dark', 'tinted'] as const) {
    const file = path.join(out, look === 'light' ? 'icon-1024.png' : `icon-1024-${look}.png`);
    fs.writeFileSync(file, await shoot(browser, iosPage(look), 1024, false));
  }
}

const [kind, out] = process.argv.slice(2);
if (!['all', 'mac', 'dev', 'ios'].includes(kind) || (kind !== 'all' && !out)) {
  console.error('Usage: app-icon.ts all | mac <icons folder> | dev <icons folder> | ios <AppIcon.appiconset folder>');
  process.exit(1);
}
const browser: Browser = await chromium.launch(process.env.BROWSER === 'chrome' ? { channel: 'chrome' } : {});
try {
  if (kind === 'mac') await mac(browser, out);
  if (kind === 'dev') await dev(browser, out);
  if (kind === 'ios') await ios(browser, out);
  if (kind === 'all') {
    await mac(browser, MAC_ICONS);
    await dev(browser, MAC_ICONS);
    await ios(browser, IOS_ICONS);
    fs.copyFileSync(path.join(IOS_ICONS, 'icon-1024.png'), DESIGN_ICON);
  }
} finally {
  await browser.close();
}
