// Fails when the Mac app's styles drift off the shared set (DESIGN.md, "One set"; design/tokens.json):
//   text    12, 13, 14, 15, and 18 and 24 for titles
//   weight  400, 500, 600 (three are enough to tell a title from a line; in-betweens like 540 and 580 read as mistakes)
//   gap     2, 4, 8, 12, 16, 20, and 28 between messages
//   corner  0, 10, 12, 14, 16, 18, 20, 22, 999, or 50% (0 and 50% are square and circle)
//   colour  hex colours belong in the token block above "end style tokens"
// It reads app/src/ui/styles.css and the sizes written straight into the components (style={{ … }}).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app/src/ui');
const css = fs.readFileSync(path.join(ui, 'styles.css'), 'utf8');
const mark = '/* end style tokens */';
const at = css.indexOf(mark);
if (at < 0) {
  console.error('styles.css is missing the "end style tokens" marker');
  process.exit(1);
}
const tokens = JSON.parse(fs.readFileSync(path.join(ui, '../../../design/tokens.json'), 'utf8'));
const body = css.slice(at + mark.length).replace(/\/\*[\s\S]*?\*\//g, '');
const fonts = new Set(Object.values(tokens.fontSize));
const weights = new Set(Object.values(tokens.fontWeight));
const gaps = new Set([0, ...tokens.gap]);
const radii = new Set([0, 10, 12, 14, 16, 18, 20, 22, 999]);
const problems = [];
/** Each value once, with where it is, so a stray one is easy to find. */
const off = (kind, n, ok, where) => {
  if (ok.has(n)) return;
  const says = `${kind} ${n} is outside the set`;
  if (!problems.some((p) => p.startsWith(says))) problems.push(`${says} (${where.trim().slice(0, 80)})`);
};

for (const m of body.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
  const [, where, rules] = m;
  for (const x of rules.matchAll(/font-size:\s*([0-9.]+)px/g)) off('font size', Number(x[1]), fonts, where);
  for (const x of rules.matchAll(/(?:^|[^-\w])font:\s*[^;]*?([0-9.]+)px/g)) off('font size', Number(x[1]), fonts, where);
  for (const x of rules.matchAll(/font-weight:\s*(\d+)/g)) off('font weight', Number(x[1]), weights, where);
  for (const x of rules.matchAll(/(?:^|[^-\w])(?:row-|column-)?gap:\s*([^;]+)/g)) for (const v of x[1].matchAll(/(?<![\w.-])([0-9.]+)px/g)) off('gap', Number(v[1]), gaps, where);
  for (const x of rules.matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]+)/g)) {
    for (const v of x[1].matchAll(/([0-9.]+)px/g)) off('corner', Number(v[1]), radii, where);
    for (const v of x[1].matchAll(/([0-9.]+)%/g)) if (v[1] !== '50') problems.push(`corner ${v[0]} is not 50% (${where.trim()})`);
  }
}
for (const f of fs.readdirSync(ui).filter((x) => x.endsWith('.tsx'))) {
  for (const m of fs.readFileSync(path.join(ui, f), 'utf8').matchAll(/style=\{\{[^}]*\}\}/g)) {
    for (const x of m[0].matchAll(/fontSize: ([0-9.]+)/g)) off('font size', Number(x[1]), fonts, f);
    for (const x of m[0].matchAll(/fontWeight: (\d+)/g)) off('font weight', Number(x[1]), weights, f);
    for (const x of m[0].matchAll(/\bgap: ([0-9.]+)/g)) off('gap', Number(x[1]), gaps, f);
  }
}

const hex = [...body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
if (hex.length) problems.push(`${hex.length} hex colour${hex.length === 1 ? '' : 's'} below the token block: ${[...new Set(hex)].join(', ')}`);

if (problems.length) {
  console.error('The styles are off the shared set (design/tokens.json):');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`style scale ok (${fonts.size} text sizes, ${weights.size} weights, ${tokens.gap.length} gaps)`);
