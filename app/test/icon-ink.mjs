// Measures where icons are really drawn, from pixels, for icon-centre-e2e.
//
// For every icon on the screen (every small SVG, every icon-only button, every badge or status mark with its own
// background, and the icon in every short icon+text button or row) it takes the screen once as it is and once with
// those icons hidden (visibility only, so nothing moves), and the pixels that changed are the icon's ink. The ink's
// bounding box is found to a fraction of a pixel (an edge column only counts as far as its ink covers it), and its
// middle is compared with the middle of the box it should sit in.
//
// measure(page) returns one row per icon: { kind, what, box, ink, dx, dy } in CSS pixels, where dx/dy are how far
// the ink's middle is from the box's middle (row icons only check dy).
import { inflateSync } from 'node:zlib';

/** Collects the icons to check, tags each with data-icheck=<n>, and puts them in layers whose boxes don't overlap. */
function collect() {
  const vw = innerWidth, vh = innerHeight;
  const out = [];
  const seen = new Set();
  const LETTERS = /[\p{L}\p{N}]/u;
  const INTERACTIVE = 'button, a[href], [role=button], [role=tab], [role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], summary, label.pill, .chip, .pill';
  const visible = (el, r) => {
    if (r.width < 4 || r.height < 4) return false;
    if (r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible' || +cs.opacity === 0) return false;
    // Not clipped by a scrolling or clipping ancestor, and not opacity 0 anywhere up the tree.
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (+ps.opacity === 0) return false;
      if (ps.overflow !== 'visible' || ps.overflowX !== 'visible' || ps.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect();
        if (r.left < pr.left - 0.5 || r.top < pr.top - 0.5 || r.right > pr.right + 0.5 || r.bottom > pr.bottom + 0.5) return false;
      }
    }
    // Something else on top (a dialog's scrim, a menu) means it isn't what the owner sees.
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) return false;
    return true;
  };
  const describe = (el) => {
    const bits = [];
    for (let e = el, i = 0; e && e !== document.body && i < 4; e = e.parentElement, i++) {
      const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter((c) => c && !c.startsWith('icheck')).slice(0, 2).join('.') : (e.getAttribute('class') || '').trim().split(/\s+/).slice(0, 2).join('.');
      bits.unshift(e.tagName.toLowerCase() + (cls ? '.' + cls : ''));
    }
    const name = el.getAttribute('aria-label') || el.getAttribute('data-tip') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 24);
    return bits.join(' > ') + (name ? ` "${name}"` : '');
  };
  // Spinners turn, so they have no resting frame to measure: measure() tags them before it stops animations.
  const spinning = (el) => !!el.closest('[data-icheck-spin]');
  const add = (el, kind, hide, box) => {
    const r = box || el.getBoundingClientRect();
    if (!visible(el, r) || spinning(el)) return;
    const key = kind + ':' + [r.left, r.top, r.width, r.height].map((v) => v.toFixed(2)).join(',') + (kind === 'row' ? ':' + hide[0].getBoundingClientRect().left : '');
    if (seen.has(key)) return;
    seen.add(key);
    const id = out.length;
    hide.forEach((h) => h.setAttribute('data-icheck-hide', (h.getAttribute('data-icheck-hide') || '') + ' ' + id));
    el.setAttribute('data-icheck', id);
    out.push({ id, kind, what: describe(el), box: { x: r.left, y: r.top, w: r.width, h: r.height } });
  };
  const ownBox = (el) => {
    const cs = getComputedStyle(el);
    const bg = cs.backgroundColor;
    const painted = (bg && !/rgba?\(.*,\s*0\)$/.test(bg) && bg !== 'transparent') || cs.backgroundImage !== 'none';
    const border = parseFloat(cs.borderTopWidth) > 0 && !/rgba?\(.*,\s*0\)$/.test(cs.borderTopColor);
    return painted || border;
  };

  // 1. Every small drawing (icon SVGs) in its own box: the glyph itself must be centred in its square.
  for (const svg of document.querySelectorAll('svg')) {
    if (svg.parentElement?.closest('svg')) continue;
    const r = svg.getBoundingClientRect();
    if (r.width > 32 || r.height > 32) continue;
    add(svg, 'glyph', [svg]);
  }
  // 2. Icon-only buttons and controls: whatever they draw inside must be centred in the button.
  for (const el of document.querySelectorAll(INTERACTIVE)) {
    const r = el.getBoundingClientRect();
    if (r.width > 64 || r.height > 64) continue;
    if (el.getAttribute('role') === 'switch' || el.closest('[data-icheck-skip]')) continue;
    const text = el.textContent || '';
    const hasDrawing = el.querySelector('svg, img, i, canvas') || text.trim();
    if (!hasDrawing || LETTERS.test(text)) continue;
    add(el, 'button', [el]);
  }
  // 3. Marks with a painted box of their own (badges, status dots, chips with one glyph): content centred in the box.
  for (const el of document.querySelectorAll('span, i, b, em, div, kbd, small')) {
    const r = el.getBoundingClientRect();
    if (r.width > 32 || r.height > 32 || r.width < 6 || r.height < 6) continue;
    if (el.closest('[data-icheck-skip]') || el.closest('[contenteditable=true]')) continue;
    const kids = [...el.children];
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    const content = text.length > 0 && text.length <= 3 ? 'text' : kids.length === 1 && !text ? 'child' : null;
    if (!content || !ownBox(el)) continue;
    if (content === 'child') {
      const k = kids[0].getBoundingClientRect();
      if (k.width < 2 || k.height < 2) continue;
    }
    add(el, 'mark', [el]);
  }
  // 4. Icon + text in one short button, chip or row: the icon sits in the middle of the row's height.
  for (const el of document.querySelectorAll(INTERACTIVE)) {
    const r = el.getBoundingClientRect();
    if (r.height > 44 || r.width < 8) continue;
    if (el.closest('[data-icheck-skip]')) continue;
    if (!LETTERS.test(el.textContent || '')) continue;
    // Its own icons only, not ones inside a nested control.
    // A group's face is two cats set apart on purpose, so neither is on the row's middle; the pair is (side-e2e checks it).
    const icons = [...el.querySelectorAll('svg')].filter((s) => !s.parentElement.closest('svg') && s.closest(INTERACTIVE) === el && !s.closest('.gface'));
    for (const svg of icons) {
      const s = svg.getBoundingClientRect();
      if (s.width > 32 || s.height > 32) continue;
      // A multi-line row puts its icon by the first line; only rows of one line of text count.
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
      const lines = el.innerText.split('\n').filter((l) => l.trim()).length;
      if (lines > 1 && r.height > lh * 1.6) continue;
      add(el, 'row', [svg], r);
    }
  }

  // Layers: icons whose boxes overlap are measured in different passes.
  const layers = [];
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const c of out) {
    let L = layers.find((l) => l.every((o) => !hit(o.box, c.box)));
    if (!L) layers.push((L = []));
    L.push(c);
  }
  return { items: out, layers: layers.map((l) => l.map((c) => c.id)) };
}

const STYLE = `
/* Everything at rest: bouncing dots and fades are measured where they settle, not mid-move. */
*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }
.tip-bubble { display: none !important; }
/* A white cat on the white chat sheet has no visible edge, so its ink would be only its patches and eyes: measure
   avatars against a colour no face uses (in both shots, so it's never ink itself). */
.avatar { background: #ff00ff !important; }
`;

/** Reads a Playwright screenshot (8-bit RGB or RGBA, not interlaced) into RGBA pixels, without a browser. */
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9];
      if (data[8] !== 8 || data[12] !== 0 || (type !== 2 && type !== 6)) throw new Error('unexpected PNG format');
    } else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    [prev, cur] = [cur, prev];
  }
  return { width: w, height: h, data: out };
}

/** Finds each icon's ink in a pair of shots (with and without), to a fraction of a pixel. */
function inkOf(A, B, items, dpr) {
  const W = A.width;
  return items.map((it) => {
    const x0 = Math.max(0, Math.floor(it.box.x * dpr)), y0 = Math.max(0, Math.floor(it.box.y * dpr));
    const x1 = Math.min(W, Math.ceil((it.box.x + it.box.w) * dpr)), y1 = Math.min(A.height, Math.ceil((it.box.y + it.box.h) * dpr));
    const cols = new Float64Array(x1 - x0), rows = new Float64Array(y1 - y0);
    let solid = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
      if (d > cols[x - x0]) cols[x - x0] = d;
      if (d > rows[y - y0]) rows[y - y0] = d;
      if (d > solid) solid = d;
    }
    if (solid < 24) return { ...it, ink: null };
    // An edge column (or row) counts only as far as its ink covers it, so antialiasing gives a fraction of a pixel.
    const span = (v, o) => {
      const n = [...v].map((d) => Math.min(1, d / solid));
      const a = n.findIndex((d) => d > 0.06), z = n.length - 1 - [...n].reverse().findIndex((d) => d > 0.06);
      return [(o + a + 1 - n[a]) / dpr, (o + z + n[z]) / dpr];
    };
    const [l, r] = span(cols, x0), [t, bt] = span(rows, y0);
    const ink = { x: l, y: t, w: r - l, h: bt - t };
    const dx = (l + r) / 2 - (it.box.x + it.box.w / 2);
    const dy = (t + bt) / 2 - (it.box.y + it.box.h / 2);
    return { ...it, ink, dx: +dx.toFixed(2), dy: +dy.toFixed(2) };
  });
}

/**
 * Measures every icon on the page as it is now. Leaves the page as it found it.
 * Returns rows with ink boxes and offsets; rows whose ink couldn't be seen (no change when hidden) are dropped.
 */
export async function measure(page, { shots } = {}) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      const a = getComputedStyle(el).animationName;
      if (a && a !== 'none' && /spin|rot|turn/i.test(a)) el.setAttribute('data-icheck-spin', '');
    }
  });
  const style = await page.addStyleTag({ content: STYLE });
  await page.waitForTimeout(80);
  const dpr = await page.evaluate(() => devicePixelRatio);
  const { items, layers } = await page.evaluate(collect);
  const rows = [];
  try {
    const base = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    if (shots) shots.base = base;
    const A = decodePng(base);
    for (const layer of layers) {
      await page.evaluate((ids) => {
        const on = new Set(ids.map(String));
        for (const el of document.querySelectorAll('[data-icheck-hide]')) {
          if (el.getAttribute('data-icheck-hide').trim().split(/\s+/).some((id) => on.has(id))) el.setAttribute('data-icheck-off', '');
        }
        const s = document.createElement('style');
        s.id = 'icheck-layer';
        s.textContent = `[data-icheck-off] { -webkit-text-fill-color: transparent !important; text-shadow: none !important; }
           [data-icheck-off] * { visibility: hidden !important; }
           svg[data-icheck-off], img[data-icheck-off] { visibility: hidden !important; }`;
        document.head.append(s);
      }, layer);
      await page.waitForTimeout(30);
      const off = await page.screenshot({ animations: 'disabled', caret: 'hide' });
      await page.evaluate(() => {
        document.getElementById('icheck-layer')?.remove();
        document.querySelectorAll('[data-icheck-off]').forEach((el) => el.removeAttribute('data-icheck-off'));
      });
      const set = new Set(layer);
      rows.push(...inkOf(A, decodePng(off), items.filter((i) => set.has(i.id)), dpr));
    }
  } finally {
    await page.evaluate(() => {
      document.querySelectorAll('[data-icheck]').forEach((el) => el.removeAttribute('data-icheck'));
      document.querySelectorAll('[data-icheck-hide]').forEach((el) => el.removeAttribute('data-icheck-hide'));
      document.querySelectorAll('[data-icheck-spin]').forEach((el) => el.removeAttribute('data-icheck-spin'));
    });
    await style.evaluate((s) => s.remove());
  }
  return rows.filter((r) => r.ink).sort((a, b) => a.id - b.id);
}

/** A row is off when its ink's middle is more than tol CSS px from the box's middle (rows: down only). */
export const off = (r, tol = 0.5) => Math.abs(r.dy) > tol || (r.kind !== 'row' && Math.abs(r.dx) > tol);
