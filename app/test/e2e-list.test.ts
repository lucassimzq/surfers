import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as list from './e2e-list.mjs';
import { KNOWN_BAD } from './known-bad.mjs';

type Entry = { covers: string[]; tour?: boolean; alone?: boolean; needs?: string; byName?: string };
type Known = { suite: string; test: string; kind: string; since: string; until: string; why: string };
const E2E = list.E2E as Record<string, Entry>;
const APP = path.join(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(APP, f.startsWith('test/') ? f : 'src/' + f), 'utf8');
const uiFiles = fs.readdirSync(path.join(APP, 'src/ui')).filter((f) => /\.tsx?$/.test(f)).map((f) => 'ui/' + f);
const pick = (files: string[], classes: string[] = []) => [...(list.pickTests({ files, classes, read, uiFiles }) as Map<string, string>).keys()];
const tour = Object.keys(E2E).filter((n) => E2E[n].tour);

describe('the list of browser tests (e2e-list.mjs)', () => {
  it('has every browser test, and nothing that is gone', () => {
    const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('-e2e.mjs')).map((f) => f.replace('-e2e.mjs', '')).sort();
    expect(Object.keys(E2E).sort()).toEqual(files);
  });

  it('names source files that exist', () => {
    const all = ['ui', 'shared', 'server'].flatMap((d) => fs.readdirSync(path.join(APP, 'src', d)).map((f) => `${d}/${f}`));
    const covered = new Set(all.filter((f) => list.testsOf(f).length));
    for (const [name, t] of Object.entries(E2E))
      for (const g of t.covers) expect(all.some((f) => covered.has(f) && new RegExp('^' + g.replace(/\./g, '\\.').replace(/\*/g, '[^/]*') + '$').test(f)), `${name}: ${g}`).toBe(true);
  });

  it('takes its port from testPort, so tests can run side by side', () => {
    for (const n of Object.keys(E2E)) expect(/Math\.random\(\) ?\* ?\d+\)/.test(read(`test/${n}-e2e.mjs`)), n).toBe(false);
  });
});

describe('picking the browser tests for a change', () => {
  it('runs the tests of the screen that changed, not the rest', () => {
    expect(pick(['ui/pdf-view.tsx'])).toEqual(['pdf-artifact']);
    expect(pick(['ui/setup.tsx', 'shared/setup.ts'])).toEqual(['setup']);
  });

  it('runs a browser test that was edited', () => expect(pick(['test/pins-e2e.mjs'])).toEqual(['pins']));

  it('runs the tests that use a helper that was edited', () => {
    expect(pick(['test/scale-seed.mjs'])).toEqual(['scale']);
    expect(pick(['test/icon-ink.mjs'])).toEqual(expect.arrayContaining(['icon-centre', 'pins']));
    expect(pick(['test/known-bad.mjs', 'test/test-port.mjs'])).toEqual([]);
  });

  it('runs none for a change no screen shows', () => expect(pick(['server/git.ts', 'test/git.test.ts'])).toEqual([]));

  it('uses the class names of the changed lines in the files every screen shares, plus the tour', () => {
    const got = pick(['ui/styles.css'], ['prow-pinbtn']);
    expect(got).toContain('pins');
    expect(got).toEqual(expect.arrayContaining(tour));
    expect(got).not.toContain('pdf-artifact');
  });

  it('walks every screen when no test covers the file', () => expect(pick(['ui/theme.ts']).sort()).toEqual([...tour].sort()));

  it('never picks a test that needs something started by hand', () => expect(pick(['ui/computers.tsx'])).not.toContain('computers'));

  it('finds the class names on the changed lines', () => {
    const css = '.a-one { color: red; }\n.b-two:hover,\n.c-three {\n  color: red;\n  top: 0;\n}\n';
    expect(list.changedClasses('ui/styles.css', css, [1])).toEqual(['a-one']);
    expect(list.changedClasses('ui/styles.css', css, [5])).toEqual(['c-three']);
    expect(list.changedClasses('ui/App.tsx', '<b className="pin-btn on" />', [1])).toEqual(['pin-btn']);
    expect(list.changedLines('@@ -1,2 +3,2 @@ x\n+a\n+b\n@@ -9 +12 @@\n+c\n@@ -20,3 +22,0 @@\n-d')).toEqual([3, 4, 12, 22]);
  });
});

it('every known bad test (known-bad.mjs) exists and says what is wrong and until when', () => {
  for (const k of KNOWN_BAD as Known[]) {
    expect(['browser', 'iphone'], k.test).toContain(k.suite);
    expect(['flaky', 'broken'], k.test).toContain(k.kind);
    expect(k.why.length, k.test).toBeGreaterThan(20);
    expect(k.since < k.until && /^\d{4}-\d\d-\d\d$/.test(k.until), `${k.test}: until`).toBe(true);
    if (k.suite === 'browser') expect(Object.keys(E2E)).toContain(k.test);
    else {
      const [cls, method] = k.test.split('.');
      const dir = path.join(APP, '../ios/Tests');
      expect(fs.readdirSync(dir).some((f) => f.endsWith('.swift') && [cls, `func ${method}(`].every((x) => fs.readFileSync(path.join(dir, f), 'utf8').includes(x))), k.test).toBe(true);
    }
  }
});
