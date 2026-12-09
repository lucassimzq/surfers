/** Zoom and page maths for the app's PDF viewer (ui/pdf-view.tsx), kept apart so tests can reach them. */

/** Zoom steps for the − and + buttons. */
export const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
export const MIN_ZOOM = ZOOMS[0];
export const MAX_ZOOM = ZOOMS[ZOOMS.length - 1];

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** The next step up (+1) or down (-1) from a zoom that may sit between steps (after a pinch or fit to width). */
export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOMS.find((s) => s > z + 0.001) ?? MAX_ZOOM;
  return [...ZOOMS].reverse().find((s) => s < z - 0.001) ?? MIN_ZOOM;
}

/** The zoom that fits the widest page in a view `viewW` wide, leaving `pad` on each side. */
export const fitZoom = (viewW: number, widest: number, pad: number) => clampZoom((viewW - pad * 2) / (widest || 612));

/** Where each page starts, given their heights at zoom 1. */
export function pageTops(heights: number[], zoom: number, pad: number, gap: number): number[] {
  const tops: number[] = [];
  let y = pad;
  for (const h of heights) (tops.push(y), (y += Math.round(h * zoom) + gap));
  return tops;
}

/** The page that fills the top third of the view, from 1. */
export function pageAt(tops: number[], scrollTop: number, viewH: number): number {
  const line = scrollTop + viewH / 3;
  let n = 1;
  for (let i = 0; i < tops.length; i++) if (tops[i] <= line) n = i + 1;
  return n;
}

/** The canvas scale for a page: sharp for the screen, but never past `maxPixels` (Safari draws nothing bigger). */
export function drawScale(w: number, h: number, zoom: number, dpr: number, maxPixels = 16_000_000): number {
  const out = zoom * dpr;
  return w * h * out * out > maxPixels ? Math.sqrt(maxPixels / (w * h)) : out;
}
