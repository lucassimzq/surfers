import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

// The Mac's WebKit lays out a box that scrolls sideways (overflow-x: auto) without the scroll bar that turns up as it
// is laid out, so its parents come out 8px short: a long command in a reply hung out of its bubble and the end of the
// chat was cut off under the message box. Code blocks and tables in messages and documents keep their scroll bar strip
// all the time instead (overflow-x: scroll). make wide-code-e2e checks the chat itself.
const css = fs.readFileSync('src/ui/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every rule as [selector, body]. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]] as const);
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`))?.[1].trim();

describe('blocks that scroll sideways', () => {
  it('never use overflow-x: auto on code blocks or tables', () => {
    const bad = rules.filter(([sel, body]) => /(^|[\s,>])(pre|\.md-table)\b/.test(sel) && decl(body, 'overflow-x') === 'auto').map(([sel]) => sel);
    expect(bad).toEqual([]);
  });

  it('keep the strip on message and document code blocks and tables, with the bottom padding giving it back', () => {
    for (const [sel, bottom] of [['.reply pre', '4px'], ['.bubble pre', '2px'], ['.md-doc pre', '4px']] as const) {
      const body = rules.find(([s]) => s === sel)?.[1] || '';
      expect(decl(body, 'overflow-x'), sel).toBe('scroll');
      expect(decl(body, 'padding')?.split(/\s+/)[2], sel + ' bottom padding').toBe(bottom);
    }
    expect(decl(rules.find(([s]) => s === '.md-table')?.[1] || '', 'overflow-x')).toBe('scroll');
  });
});
