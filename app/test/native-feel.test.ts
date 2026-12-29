import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MENU_KEYS } from '../src/ui/menu-bar';
import { matchTyped, stepTo } from '../src/ui/pops';
import { lastMessage } from '../src/shared/format';

// The rules in DESIGN.md, "Native feel", that a new screen could quietly break. What they do on screen is in
// native-feel-e2e.mjs; here it is the source that has to keep to them.
const UI = path.resolve(__dirname, '../src/ui');
const SHELL = path.resolve(__dirname, '../src-tauri/src');
const css = fs.readFileSync(path.join(UI, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const screens = fs.readdirSync(UI).filter((f) => f.endsWith('.tsx')).map((f) => ({ f, text: fs.readFileSync(path.join(UI, f), 'utf8') }));
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] }));

describe('the pointer', () => {
  it('is a hand only over a link in a message', () => {
    const hands = rules.filter((r) => /cursor:\s*pointer/.test(r.body)).map((r) => r.sel);
    expect(hands).toEqual(['.lnk-btn', '.lnk-btn, :is(.reply, .bubble, .brief, .md-doc) a[href]']);
  });
  it('is a magnifier only over a picture that zooms, and never a question mark or a wait', () => {
    const odd = rules.filter((r) => /cursor:\s*(zoom-in|zoom-out|help|progress|wait|not-allowed)/.test(r.body)).map((r) => r.sel);
    expect(odd).toEqual(['.fv-pic', '.fv-pic.big']);
  });
  it('is never set on a screen by itself', () => {
    expect(screens.filter((s) => /cursor:\s*['"](?!text)/.test(s.text)).map((s) => s.f)).toEqual([]);
  });
});

describe('a press', () => {
  it('lets go of its button when you slide off it', () => {
    const stuck = rules.flatMap((r) => (/transform|background|opacity|filter/.test(r.body) ? r.sel.split(/,(?![^(]*\))/) : [])).map((x) => x.trim())
      .filter((x) => /:active(?!:hover)/.test(x) && !x.startsWith('::-webkit-scrollbar') && !/:has\([^)]*\([^)]*\):active\)/.test(x) && x !== '.art-card:active');
    expect(stuck).toEqual([]);
  });
  it('still ends typing in a field that saves when you leave it', () => {
    // Otherwise a press on a button would leave the keyboard there, and what you typed unsaved (hands.ts).
    const bad: string[] = [];
    for (const { f, text } of screens)
      for (const m of text.matchAll(/<(input|textarea)\b/g)) {
        let depth = 0, end = m.index!;
        for (; end < text.length; end++) {
          if (text[end] === '{') depth++;
          else if (text[end] === '}') depth--;
          else if (text[end] === '>' && !depth) break;
        }
        const tag = text.slice(m.index!, end);
        if (/\bonBlur=/.test(tag) && !/data-ends-on-press/.test(tag)) bad.push(`${f}: ${tag.slice(0, 80)}`);
      }
    expect(bad).toEqual([]);
  });
});

describe('the keyboard', () => {
  it('is never taken by the edge you drag: Tab stops there only when it stops at buttons', () => {
    for (const { f, text } of screens) for (const m of text.matchAll(/role="separator"[^]*?(?:onKeyDown|\/>)/g)) expect(`${f} ${/tabIndex=\{0\}/.test(m[0])}`).toBe(`${f} false`);
  });
  it('goes with every popover', () => {
    // A box that floats and closes on a press outside has the keyboard while it is open: role="menu" or data-pop (pops.ts).
    const bad: string[] = [];
    for (const { f, text } of screens)
      for (const m of text.matchAll(/<(?:div|Glide)\b[^>]*?className=\{?['"(]*(?:menu |pop |plus-pop|ra-pop'|prw-pop"|pop')[^>]*>/g)) if (!/role="menu"|data-pop/.test(m[0]) && !/g-model-sheet/.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 90)}`);
    expect(bad).toEqual([]);
  });
  it('finds a row by its first letters', () => {
    const rows = ['New crew member', 'New group', 'New project', 'Movie'];
    expect(matchTyped(rows, 'm', -1)).toBe(3);
    expect(matchTyped(rows, 'n', -1)).toBe(0);
    expect(matchTyped(rows, 'nn', 0)).toBe(1); // the same letter again: the next one
    expect(matchTyped(rows, 'n', 2)).toBe(0); // and round
    expect(matchTyped(rows, 'new p', 0)).toBe(2);
    expect(matchTyped(rows, 'x', 0)).toBe(-1);
    expect(matchTyped([], 'x', -1)).toBe(-1);
  });
  it('goes round in a menu and stops at the ends of a list', () => {
    expect([stepTo('ArrowDown', -1, 3, true), stepTo('ArrowUp', -1, 3, true)]).toEqual([0, 2]);
    expect([stepTo('ArrowDown', 2, 3, true), stepTo('ArrowDown', 2, 3, false)]).toEqual([0, 2]);
    expect([stepTo('ArrowUp', 0, 3, true), stepTo('ArrowUp', 0, 3, false)]).toEqual([2, 0]);
    expect([stepTo('Home', 2, 3, false), stepTo('End', 0, 3, false), stepTo('a', 0, 3, false), stepTo('End', 0, 0, false)]).toEqual([0, 2, null, null]);
  });
});

describe('the menu bar', () => {
  const rust = fs.readFileSync(path.join(SHELL, 'menu_bar.rs'), 'utf8');
  const items = [...rust.matchAll(/Some\(\("([\w-]+)", "([^"]+)", "([^"]*)"\)\)/g)].map(([, id, name, keys]) => ({ id, name, keys }));
  const all = [...items, { id: 'settings', name: 'Settings…', keys: /"settings", "Settings…", true, Some\("([^"]+)"\)/.exec(rust)![1] }];
  it('has an item for everything the page does from it, and no more', () => {
    expect(all.map((i) => i.id).sort()).toEqual([...Object.keys(MENU_KEYS), 'close', 'new-project'].sort());
  });
  it('shows the keys the page listens to', () => {
    const CODE: Record<string, string> = { Comma: 'Comma', Backslash: 'Backslash', BracketLeft: 'BracketLeft', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown' };
    for (const { id, keys } of all) {
      const k = MENU_KEYS[id];
      if (!k) continue;
      const parts = keys.split('+');
      const last = parts.pop()!;
      expect({ id, shift: parts.includes('Shift'), alt: parts.includes('Alt'), cmd: parts.includes('Cmd'), code: CODE[last] || (/\d/.test(last) ? 'Digit' + last : 'Key' + last) }).toEqual({ id, shift: !!k.shift, alt: !!k.alt, cmd: true, code: k.code });
    }
  });
});

describe('a row that needs you', () => {
  it('says when in its right-click menu, since the row itself keeps to its mark', () => {
    const now = new Date(2026, 11, 29, 15, 0).getTime();
    expect(lastMessage(new Date(2026, 11, 29, 9, 5).getTime(), now)).toMatch(/^Last message at .*9[:.]05/);
    expect(lastMessage(now - 864e5, now)).toBe('Last message yesterday');
    expect(lastMessage(now - 3 * 864e5, now)).toBe('Last message on Saturday');
    expect(lastMessage(new Date(2026, 11, 6).getTime(), now)).toMatch(/^Last message .*6/);
  });
});
