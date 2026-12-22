// Fails when app/src/ui/styles.css drifts off the design scale.
// Type: 11, 12, 13, 14, 15, 16, 18, 19, 24, 34 (DESIGN.md, plus the badge, answer line, document title and welcome sizes).
// Radius: 0, 10, 12, 14, 16, 18, 20, 22, 999, or 50% (DESIGN.md's eight corners; 0 and 50% are square and circle).
// Weight: 400, 500, 600 (three are enough to tell a title from a line; in-betweens like 540 and 580 read as mistakes).
// Hex colours belong in the token block above "end style tokens".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app/src/ui/styles.css');
const css = fs.readFileSync(file, 'utf8');
const mark = '/* end style tokens */';
const at = css.indexOf(mark);
if (at < 0) {
  console.error('styles.css is missing the "end style tokens" marker');
  process.exit(1);
}
const body = css.slice(at + mark.length).replace(/\/\*[\s\S]*?\*\//g, '');
const fonts = new Set([11, 12, 13, 14, 15, 16, 18, 19, 24, 34]);
const radii = new Set([0, 10, 12, 14, 16, 18, 20, 22, 999]);
const problems = [];

const seenFonts = new Set();
for (const m of body.matchAll(/font-size:\s*([0-9.]+)px/g)) seenFonts.add(Number(m[1]));
for (const m of body.matchAll(/(^|[^-\w])font:\s*([^;{}]*?)([0-9.]+)px/g)) seenFonts.add(Number(m[3]));
for (const n of seenFonts) if (!fonts.has(n)) problems.push(`font size ${n}px is outside the scale`);

for (const n of new Set([...body.matchAll(/font-weight:\s*(\d+)/g)].map((m) => Number(m[1])))) if (![400, 500, 600].includes(n)) problems.push(`font weight ${n} is not 400, 500 or 600`);

const seenRadii = new Set();
for (const m of body.matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]+);/g)) {
  const val = m[1];
  if (/^[^0-9]*50%\s*$/.test(val.trim()) || val.includes('50%') && !/px/.test(val)) continue;
  for (const p of val.matchAll(/([0-9.]+)px/g)) seenRadii.add(Number(p[1]));
  if (val.includes('%') && !val.includes('50%')) problems.push(`radius ${val.trim()} is not 50%`);
}
for (const n of seenRadii) if (!radii.has(n)) problems.push(`radius ${n}px is outside the scale`);

const hex = [...body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
if (hex.length) problems.push(`${hex.length} hex colour${hex.length === 1 ? '' : 's'} below the token block: ${[...new Set(hex)].join(', ')}`);

if (problems.length) {
  console.error('styles.css is off the design scale:');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`style scale ok (${seenFonts.size} font sizes, ${seenRadii.size} corner radii)`);
