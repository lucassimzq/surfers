// The Surfers logo: the app cat's head as one solid shape with its two pill eyes cut out. No hat, no colour.
// It is drawn in one ink colour (black in light mode, white in dark mode), so whatever is behind it shows through the eyes.
// Same geometry as the cats in src/ui/cat-svg.tsx; the iPhone draws it in Sources/UI/LogoMark.swift, the website in its logo.tsx.

/** The head, in the cats' 120-unit space (before the -3.2° tilt). */
export const LOGO_HEAD =
  'M 59.0 39.5 C 64.8 39.5, 69.2 40.2, 72.6 41.3 C 76.6 34.8, 81.2 31.8, 84.8 32.8 C 88.2 33.8, 89.8 37.5, 90.0 42.6 ' +
  'C 90.2 46.0, 90.1 48.8, 89.8 51.0 C 94.6 57.8, 96.6 66.2, 95.3 75.2 C 93.2 87.6, 80.2 96.0, 60.0 96.0 ' +
  'C 39.0 96.0, 25.4 87.6, 23.6 74.6 C 22.3 65.2, 24.6 56.8, 29.2 50.2 C 28.4 44.6, 28.8 37.2, 32.0 32.8 ' +
  'C 35.2 28.8, 40.4 31.2, 46.2 40.5 C 49.8 39.8, 54.2 39.5, 59.0 39.5 Z';

/** The eyes as [x, y, width, height]; small adds weight so they still read at 16-32 px. */
export function logoEyes(small = false): [number, number, number, number][] {
  const eyes: [number, number, number, number][] = [[54.2, 63.0, 7.2, 13.8], [76.0, 63.0, 6.6, 13.6]];
  if (!small) return eyes;
  return eyes.map(([x, y, w, h]) => {
    const W = w * 1.35, H = h * 1.18;
    return [x + w / 2 - W / 2, y + h / 2 - H / 2, W, H];
  });
}

const pill = ([x, y, w, h]: [number, number, number, number]) => {
  const r = w / 2;
  return `M ${x} ${y + r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r} A ${r} ${r} 0 0 1 ${x} ${y + h - r} Z`;
};

/** Head plus eyes as one path; fill it with fill-rule="evenodd" so the eyes are holes. */
export function logoPath(small = false): string {
  return [LOGO_HEAD, ...logoEyes(small).map(pill)].join(' ');
}

/** The head's gentle tilt, shared with the cats. */
export const LOGO_TILT = 'rotate(-3.2 60 66)';
/** A square around the tilted head, with a little room on every side. */
export const LOGO_VIEWBOX = '17.5 22 84 84';

/** The whole logo as an SVG string, for scripts and static files. */
export function logoSvg(color: string, opts: { small?: boolean; viewBox?: string } = {}): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${opts.viewBox ?? LOGO_VIEWBOX}"><path transform="${LOGO_TILT}" fill="${color}" fill-rule="evenodd" d="${logoPath(opts.small)}"/></svg>`;
}
