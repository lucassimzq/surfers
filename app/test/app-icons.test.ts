// Guards the app icon: every Mac, Windows and iPhone icon is the black and white logo cat drawn by
// scripts/app-icon.ts (make icons), and no old artwork (the penguin, the coloured surfer cat, the beach animals) comes back.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const MAC = path.join(ROOT, 'app/src-tauri/icons');
const IOS = path.join(ROOT, 'ios/Sources/Assets.xcassets/AppIcon.appiconset');
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Image = { width: number; height: number; px: (x: number, y: number) => [number, number, number, number] };

/** Enough of a PNG reader for what app-icon.ts writes: 8-bit RGB or RGBA, not interlaced. */
function readPng(buf: Buffer): Image {
  expect(buf.subarray(0, 8).equals(PNG_SIG), 'not a PNG').toBe(true);
  let width = 0, height = 0, channels = 0;
  const idat: Buffer[] = [];
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      const depth = data[8], color = data[9], interlace = data[12];
      expect({ depth, interlace }).toEqual({ depth: 8, interlace: 0 });
      expect([2, 6]).toContain(color);
      channels = color === 6 ? 4 : 3;
    }
    if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels, out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[y * stride + i - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + i] : 0;
      const c = i >= channels && y > 0 ? out[(y - 1) * stride + i - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * stride + i] = (row[i] + pred) & 0xff;
    }
  }
  return {
    width, height,
    px: (x, y) => {
      const i = y * stride + x * channels;
      return [out[i], out[i + 1], out[i + 2], channels === 4 ? out[i + 3] : 255];
    },
  };
}

/** The most colourful visible pixel: 0 for pure greys. The old icons had orange, sky blue and sand everywhere. */
function colourfulness(img: Image): number {
  let worst = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const [r, g, b, a] = img.px(x, y);
      if (a < 24) continue;
      worst = Math.max(worst, Math.max(r, g, b) - Math.min(r, g, b));
    }
  }
  return worst;
}

const brightness = (img: Image, fx: number, fy: number) => {
  const [r, g, b] = img.px(Math.round(fx * (img.width - 1)), Math.round(fy * (img.height - 1)));
  return (r + g + b) / 3;
};

/** The PNGs inside an .icns (type, length, data) or an .ico (directory of size, offset). */
function icnsPngs(buf: Buffer): Buffer[] {
  expect(buf.toString('ascii', 0, 4)).toBe('icns');
  const pngs: Buffer[] = [];
  for (let o = 8; o < buf.length; o += buf.readUInt32BE(o + 4)) pngs.push(buf.subarray(o + 8, o + buf.readUInt32BE(o + 4)));
  return pngs;
}
function icoPngs(buf: Buffer): Buffer[] {
  expect(buf.readUInt16LE(2)).toBe(1);
  return Array.from({ length: buf.readUInt16LE(4) }, (_, i) => {
    const e = 6 + 16 * i;
    return buf.subarray(buf.readUInt32LE(e + 12), buf.readUInt32LE(e + 12) + buf.readUInt32LE(e + 8));
  });
}

describe('app icon', () => {
  const mac = ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png'];

  it('is black and white on the Mac, in Windows and on every iPhone appearance', () => {
    const images: [string, Buffer][] = [
      ...mac.map((f) => [f, fs.readFileSync(path.join(MAC, f))] as [string, Buffer]),
      ...icnsPngs(fs.readFileSync(path.join(MAC, 'icon.icns'))).map((b, i) => [`icon.icns #${i}`, b] as [string, Buffer]),
      ...icnsPngs(fs.readFileSync(path.join(MAC, 'dev.icns'))).map((b, i) => [`dev.icns #${i}`, b] as [string, Buffer]),
      ...icoPngs(fs.readFileSync(path.join(MAC, 'icon.ico'))).map((b, i) => [`icon.ico #${i}`, b] as [string, Buffer]),
      ...fs.readdirSync(IOS).filter((f) => f.endsWith('.png')).map((f) => [f, fs.readFileSync(path.join(IOS, f))] as [string, Buffer]),
      ['design/icon/app-icon.png', fs.readFileSync(path.join(ROOT, 'design/icon/app-icon.png'))],
    ];
    expect(images.length).toBeGreaterThan(20);
    for (const [name, buf] of images) expect(colourfulness(readPng(buf)), `${name} has colour in it`).toBeLessThanOrEqual(6);
  });

  it('is the logo cat: a dark head on a light tile, flipped for dark and tinted', () => {
    // The head covers the middle just under the eyes; the corners are the tile.
    const looks: [string, 'light' | 'dark'][] = [['icon-1024.png', 'light'], ['icon-1024-dark.png', 'dark'], ['icon-1024-tinted.png', 'dark']];
    for (const [file, look] of looks) {
      const img = readPng(fs.readFileSync(path.join(IOS, file)));
      expect([img.width, img.height], file).toEqual([1024, 1024]);
      const [tile, head] = [brightness(img, 0.04, 0.04), brightness(img, 0.5, 0.66)];
      if (look === 'light') expect([tile > 230, head < 40], file).toEqual([true, true]);
      else expect([tile < 40, head > 230], file).toEqual([true, true]);
    }
    // The Mac tile has its own rounded square: clear in the corner, white just inside the edge, the cat in the middle.
    const big = readPng(fs.readFileSync(path.join(MAC, 'icon.png')));
    expect(big.px(4, 4)[3]).toBe(0);
    expect(brightness(big, 0.5, 0.16)).toBeGreaterThan(230);
    expect(brightness(big, 0.5, 0.66)).toBeLessThan(40);
    // Surfers Dev is the other way round, so the two are never mistaken for each other in the Dock.
    const dev = readPng(icnsPngs(fs.readFileSync(path.join(MAC, 'dev.icns')))[5]);
    expect(brightness(dev, 0.5, 0.16)).toBeLessThan(40);
    expect(brightness(dev, 0.5, 0.66)).toBeGreaterThan(230);
  });

  it('has a light, dark and tinted iPhone icon, and nothing else in the set', () => {
    const set = JSON.parse(fs.readFileSync(path.join(IOS, 'Contents.json'), 'utf8')) as { images: { filename: string; appearances?: { value: string }[] }[] };
    const byLook = Object.fromEntries(set.images.map((i) => [i.appearances?.[0]?.value ?? 'light', i.filename]));
    expect(byLook).toEqual({ light: 'icon-1024.png', dark: 'icon-1024-dark.png', tinted: 'icon-1024-tinted.png' });
    expect(fs.readdirSync(IOS).sort()).toEqual(['Contents.json', 'icon-1024-dark.png', 'icon-1024-tinted.png', 'icon-1024.png']);
  });

  it('is what Tauri bundles', () => {
    for (const conf of ['tauri.conf.json', 'tauri.windows.conf.json']) {
      const icons = (JSON.parse(fs.readFileSync(path.join(ROOT, 'app/src-tauri', conf), 'utf8')) as { bundle: { icon: string[] } }).bundle.icon;
      for (const f of icons) expect(fs.existsSync(path.join(ROOT, 'app/src-tauri', f)), `${conf}: ${f}`).toBe(true);
    }
    expect(fs.readdirSync(MAC).sort()).toEqual([...mac, 'dev.icns', 'icon.icns', 'icon.ico'].sort());
  });
});

describe('old artwork', () => {
  // Every picture file the apps ship. A new one has to be added here on purpose, so an old icon can't slip back in.
  const SHIPPED = [
    'app/src-tauri/icons/32x32.png', 'app/src-tauri/icons/128x128.png', 'app/src-tauri/icons/128x128@2x.png',
    'app/src-tauri/icons/icon.png', 'app/src-tauri/icons/icon.icns', 'app/src-tauri/icons/dev.icns', 'app/src-tauri/icons/icon.ico',
    'design/icon/app-icon.png',
    'ios/Sources/Assets.xcassets/AppIcon.appiconset/icon-1024.png',
    'ios/Sources/Assets.xcassets/AppIcon.appiconset/icon-1024-dark.png',
    'ios/Sources/Assets.xcassets/AppIcon.appiconset/icon-1024-tinted.png',
    // The logo iOS shows while the app starts.
    'ios/Sources/Assets.xcassets/LaunchLogo.imageset/logo.svg',
    'ios/Sources/Assets.xcassets/LaunchLogo.imageset/logo-dark.svg',
    // The AIs' own marks, shown next to their names.
    'ios/Sources/Assets.xcassets/agent-antigravity.imageset/agent-antigravity.svg',
    'ios/Sources/Assets.xcassets/agent-claude.imageset/agent-claude.svg',
    'ios/Sources/Assets.xcassets/agent-custom.imageset/agent-custom.svg',
    'ios/Sources/Assets.xcassets/agent-gemini.imageset/agent-gemini.pdf',
    'ios/Sources/Assets.xcassets/agent-grok.imageset/agent-grok.svg',
    'ios/Sources/Assets.xcassets/agent-openai.imageset/agent-openai.svg',
    'ios/Sources/Assets.xcassets/agent-opencode.imageset/agent-opencode.svg',
    'ios/Sources/Assets.xcassets/agent-openrouter.imageset/agent-openrouter.svg',
    'ios/Sources/Assets.xcassets/google-g.imageset/google-g.svg',
  ];
  const IMAGE = /\.(png|jpe?g|gif|webp|svg|pdf|icns|ico|heic)$/i;
  const walk = (dir: string): string[] =>
    !fs.existsSync(path.join(ROOT, dir)) ? [] : fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return ['node_modules', 'target', 'build', 'dist', 'binaries', '.sidecar'].includes(e.name) ? [] : walk(rel);
      return IMAGE.test(e.name) ? [rel] : [];
    });

  it('ships only the known pictures', () => {
    const found = ['app/src', 'app/src-tauri', 'app/public', 'design', 'ios/Sources', 'ios/NotifyExtension', 'ios/WidgetExtension', 'ios/ShareExtension'].flatMap(walk);
    expect(found.sort()).toEqual([...SHIPPED].sort());
  });

  it('is not drawn or named anywhere', () => {
    // The penguin was the first app face; the surfer cat in a cap on a beach sky came next. Both are gone for good.
    const OLD = /penguin|beach sky|sky gradient|captain\.webp|avatars\/[a-z-]+\.webp/i;
    const text = /\.(ts|tsx|css|html|swift|rs|json|yml)$/;
    const files = (dir: string): string[] =>
      !fs.existsSync(path.join(ROOT, dir)) ? [] : fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return ['node_modules', 'target', 'build', 'dist', 'gen'].includes(e.name) ? [] : files(rel);
        return text.test(e.name) ? [rel] : [];
      });
    const hits = ['app/src', 'app/scripts', 'app/src-tauri/src', 'app/src-tauri/loading', 'ios/Sources', 'ios/NotifyExtension', 'ios/WidgetExtension']
      .flatMap(files)
      .filter((f) => OLD.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(hits).toEqual([]);
  });
});
