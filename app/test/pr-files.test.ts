import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeFile, DiffText } from '../src/shared/types';
import { PrFiles, filesOf, letGoOfFiles, spotOf, type FileList, type FilesSource } from '../src/ui/pr-files';
import { forgetProfile, setActiveRemote } from '../src/ui/active-remote';
import { hiddenBefore, lineAt, parseUnifiedDiff, pieces, placeComments, sameLine, shortDir, splitName } from '../src/shared/pr-view';
import { highlightDiff } from '../src/shared/syntax';

/* The PR viewer's files (pr-files.ts): all read when it opens, never an old one as if it were current, and let go. */

const f = (path: string, v = '1', more: Partial<ChangeFile> = {}): ChangeFile => ({ path, added: 1, removed: 0, status: 'M', v, ...more });
const diff = (words: string): DiffText => ({ diff: `@@ -1 +1 @@\n+${words}` });
const tick = () => new Promise((r) => setTimeout(r));
const plain = () => Promise.resolve(null);

/** A pull request whose files can change, and whose answers can be held back. */
function fake(files: ChangeFile[]) {
  const s = {
    files,
    asked: [] as string[],
    hold: undefined as Promise<void> | undefined,
    leaveOut: [] as string[],
    fail: false,
  };
  const words = (path: string) => `${path} v${s.files.find((x) => x.path === path)?.v}`;
  const source: FilesSource = {
    async list() {
      s.asked.push('list');
      const now: FileList = { baseBranch: 'main', files: structuredClone(s.files) };
      await s.hold;
      if (s.fail) throw new Error('No answer');
      return now;
    },
    async file(path) {
      s.asked.push(path);
      const d = diff(words(path));
      await s.hold;
      if (s.fail) throw new Error('No answer');
      return d;
    },
    async all() {
      s.asked.push('all');
      const got = s.files.filter((x) => !x.binary && !x.big && !s.leaveOut.includes(x.path)).map((x) => ({ path: x.path, ...diff(words(x.path)) }));
      await s.hold;
      return { files: got };
    },
  };
  return { s, files: new PrFiles(source, plain) };
}
const shows = (files: PrFiles, path: string) => files.peek(path).lines?.[1]?.text;
const held = () => {
  let go = () => {};
  return { wait: new Promise<void>((r) => (go = r)), go: () => go() };
};

afterEach(() => letGoOfFiles());

describe("a pull request's files", () => {
  it('are all here after two questions, so opening one asks nothing', async () => {
    const { s, files } = fake(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((p) => f(p)));
    files.sync('1');
    await tick();
    expect(s.asked).toEqual(['list', 'all']);
    for (const p of ['c.ts', 'a.ts', 'e.ts', 'c.ts']) {
      files.show(p);
      expect(shows(files, p)).toBe(p + ' v1');
    }
    await tick();
    expect(s.asked).toEqual(['list', 'all']);
  });

  it('show the first one without waiting for a large rest', async () => {
    const { s, files } = fake(Array.from({ length: 50 }, (_, i) => f(`f${String(i).padStart(2, '0')}.ts`, '1', { added: 200 })));
    files.sync('1');
    await tick();
    expect(s.asked.slice(0, 3)).toEqual(['list', 'f00.ts', 'all']);
  });

  it('never ask for a binary one, and ask for a generated one when it is opened, once', async () => {
    const { s, files } = fake([f('a.ts'), f('b.ts'), f('c.ts'), f('d.ts'), f('logo.png', '1', { binary: true }), f('yarn.lock', '1', { big: true })]);
    files.sync('1');
    await tick();
    files.show('logo.png');
    expect(files.peek('logo.png').diff?.binary).toBe(true);
    files.show('yarn.lock');
    await tick();
    expect(shows(files, 'yarn.lock')).toBe('yarn.lock v1');
    files.show('a.ts');
    files.show('yarn.lock');
    await tick();
    expect(s.asked).toEqual(['list', 'all', 'yarn.lock']);
  });

  it('past the size limit come when they are opened, with the next one along', async () => {
    const { s, files } = fake(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map((p) => f(p)));
    s.leaveOut = ['d.ts', 'e.ts', 'f.ts'];
    files.sync('1');
    await tick();
    files.show('d.ts');
    await tick();
    expect(shows(files, 'd.ts')).toBe('d.ts v1');
    expect(s.asked).toEqual(['list', 'all', 'd.ts', 'e.ts']);
  });

  it('are marked old from the moment something changed until the new ones are here', async () => {
    const { s, files } = fake(['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((p) => f(p)));
    files.sync('1');
    await tick();
    files.show('a.ts');
    expect(files.peek('a.ts').old).toBe(false);
    // A push: until the new list says otherwise, nothing on screen counts as current.
    const h = held();
    s.hold = h.wait;
    s.files = s.files.map((x) => (x.path === 'a.ts' ? { ...x, v: '2' } : x));
    files.sync('2');
    expect(files.peek('a.ts').old).toBe(true);
    expect(files.peek('b.ts').old).toBe(true);
    s.hold = undefined;
    h.go();
    const still = held();
    s.hold = still.wait;
    await tick();
    // The list is here: b is the same, a isn't, and its new diff is on its way.
    expect(files.peek('b.ts').old).toBe(false);
    expect([files.peek('a.ts').old, shows(files, 'a.ts')]).toEqual([true, 'a.ts v1']);
    s.hold = undefined;
    still.go();
    await tick();
    expect([files.peek('a.ts').old, shows(files, 'a.ts')]).toEqual([false, 'a.ts v2']);
    // Only the one that changed was asked for again.
    expect(s.asked).toEqual(['list', 'all', 'list', 'a.ts']);
  });

  it('a change during a look means another look', async () => {
    const { s, files } = fake([f('a.ts')]);
    files.sync('1');
    await tick();
    const h = held();
    s.hold = h.wait;
    void files.refresh();
    s.files = [f('a.ts', '2')];
    files.sync('2');
    s.hold = undefined;
    h.go();
    await tick();
    expect([files.peek('a.ts').old, shows(files, 'a.ts')]).toEqual([false, 'a.ts v2']);
  });

  it('stay marked old when the look fails, and say so, until one works', async () => {
    const { s, files } = fake([f('a.ts')]);
    files.sync('1');
    await tick();
    s.fail = true;
    files.sync('2');
    await tick();
    expect([files.error, files.peek('a.ts').old]).toEqual(['No answer', true]);
    s.fail = false;
    await files.refresh();
    expect([files.error, files.peek('a.ts').old]).toEqual([undefined, false]);
  });

  it('one that failed says why, and Try again reads it', async () => {
    const { s, files } = fake([f('a.ts'), f('yarn.lock', '1', { big: true })]);
    files.sync('1');
    await tick();
    s.fail = true;
    files.show('yarn.lock');
    await tick();
    expect(files.peek('yarn.lock')).toMatchObject({ error: 'No answer' });
    s.fail = false;
    files.retry('yarn.lock');
    await tick();
    expect(shows(files, 'yarn.lock')).toBe('yarn.lock v1');
    expect(files.peek('yarn.lock').error).toBeUndefined();
  });

  it("come from the host's patches once the copy is gone", async () => {
    const files = new PrFiles({ list: async () => ({ baseBranch: 'main', source: 'host', files: [{ ...f('a.ts', ''), patch: '@@ -1 +1 @@\n+hello' }, { ...f('b.ts', ''), added: 900 }] }), file: () => Promise.reject(new Error('asked')), all: () => Promise.reject(new Error('asked')) }, plain);
    files.sync('1');
    await tick();
    expect(shows(files, 'a.ts')).toBe('hello');
    expect(files.peek('b.ts')).toMatchObject({ lines: [], old: false });
  });

  it('are let go of when the viewer closes, and a late answer stays out', async () => {
    const { s, files } = fake([f('a.ts'), f('b.ts')]);
    const kept = filesOf('pr:1', () => (files as unknown as { source: FilesSource }).source);
    kept.sync('1');
    await tick();
    expect(kept.size).toBeGreaterThan(0);
    const h = held();
    s.hold = h.wait;
    s.files = [f('a.ts', '2'), f('b.ts', '2')];
    kept.sync('2');
    letGoOfFiles();
    h.go();
    await tick();
    expect(kept.size).toBe(0);
    expect(filesOf('pr:1', () => (files as unknown as { source: FilesSource }).source)).not.toBe(kept);
  });

  it('are coloured one at a time, the open one first, then its neighbours', async () => {
    const { s } = fake(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((p) => f(p)));
    const order: string[] = [];
    const base = fake(s.files);
    const files = new PrFiles((base.files as unknown as { source: FilesSource }).source, async (p, lines) => (order.push(p), await tick(), lines.map(() => '<b>')));
    files.show('c.ts');
    files.sync('1');
    await vi.waitFor(() => expect(order).toHaveLength(5));
    expect(order).toEqual(['c.ts', 'd.ts', 'b.ts', 'e.ts', 'a.ts']);
    await tick();
    expect(files.peek('d.ts').html).toEqual(['<b>', '<b>']);
  });

  it('keep where you were after closing', () => {
    spotOf('pr:9').at.set('a.ts', { no: 40, off: 3 });
    letGoOfFiles();
    expect(spotOf('pr:9').at.get('a.ts')).toEqual({ no: 40, off: 3 });
  });
});

describe('drawing a diff', () => {
  const lines = parseUnifiedDiff('@@ -1,3 +1,4 @@\n a\n-b\n+B\n+c\n d\n@@ -40,2 +41,2 @@ function x() {\n e\n-f\n+F');

  it('cuts the lines into blocks, and after a line with something under it', () => {
    expect(pieces(3, new Set())).toEqual([{ from: 0, to: 3 }]);
    expect(pieces(200, new Set()).map((p) => p.to - p.from)).toEqual([80, 80, 40]);
    expect(pieces(6, new Set([2]))).toEqual([{ from: 0, to: 3 }, { from: 3, to: 6 }]);
    expect(pieces(0, new Set())).toEqual([]);
  });

  it('finds your line again after the file changed', () => {
    expect(lines[lineAt(lines, { no: 2 })].text).toBe('B');
    expect(lines[lineAt(lines, { no: 2, old: true })].text).toBe('b');
    // Line 20 isn't in the diff: the next one that is.
    expect(lines[lineAt(lines, { no: 20 })].text).toBe('e');
    expect(lineAt(lines, { no: 900 })).toBe(-1);
  });

  it('follows a line you are writing about, by its words and then its number', () => {
    const moved = parseUnifiedDiff('@@ -1,3 +1,6 @@\n a\n+new\n+c\n-b\n+B\n+c\n d');
    const c = lines.find((l) => l.text === 'c')!;
    expect(moved[sameLine(moved, c)]).toMatchObject({ text: 'c', newNo: 3 });
    expect(moved[sameLine(moved, lines.find((l) => l.text === 'b')!)]).toMatchObject({ kind: 'del', text: 'b' });
    expect(sameLine(moved, { kind: 'add', newNo: 2, text: 'gone' })).toBe(-1);
  });

  it('counts the unchanged lines between two parts', () => {
    expect([...hiddenBefore(lines).values()]).toEqual([0, 36]);
    expect([...hiddenBefore(parseUnifiedDiff('@@ -0,0 +1,2 @@\n+a\n+b')).values()]).toEqual([0]);
    expect([...hiddenBefore(parseUnifiedDiff('@@ -10,2 +9,0 @@\n-a\n-b')).values()]).toEqual([9]);
  });

  it('puts each comment under its line once, and keeps the ones whose line is gone', () => {
    const c = (id: string, line: number, side: 'new' | 'old' = 'new') => ({ id, user: 'm', body: 'x', at: 1, path: 'a.ts', line, side });
    const { at, lost } = placeComments(lines, [c('1', 2), c('2', 2, 'old'), c('3', 30)]);
    expect([...at].map(([i, l]) => [lines[i].text, l.map((x) => x.id)])).toEqual([['b', ['2']], ['B', ['1']]]);
    expect(lost.map((x) => x.id)).toEqual(['3']);
  });

  it('shortens folders and names in the middle', () => {
    expect(shortDir('app/src/server')).toBe('app/src/server');
    expect(shortDir('app/src/server/integrations/third-party')).toBe('app/…/third-party');
    expect(splitName('app/main.ts')).toEqual(['main.ts', '']);
    expect(splitName('a/registration-and-capabilities.test.ts').join('')).toBe('registration-and-capabilities.test.ts');
  });
});

describe('two profiles with the same ids', () => {
  afterEach(() => (setActiveRemote(null), letGoOfFiles()));

  it('never share a pull request: not its files, not your place, and one let go of leaves the other', async () => {
    const from = (path: string): FilesSource => ({ list: async () => ({ baseBranch: 'main', files: [f(path)] }), file: async () => diff(path), all: async () => ({ files: [] }) });
    const work = from('work.ts');
    const home = from('home.ts');
    const a = filesOf('pr:1', () => work);
    a.sync('1');
    spotOf('pr:1').file = 'work.ts';
    setActiveRemote('ra_1');
    const b = filesOf('pr:1', () => home);
    expect(b).not.toBe(a);
    b.sync('1');
    await tick();
    expect(b.list?.files.map((x) => x.path)).toEqual(['home.ts']);
    expect(spotOf('pr:1').file).toBeUndefined();
    spotOf('pr:1').file = 'home.ts';

    letGoOfFiles(null);
    expect(filesOf('pr:1', () => home)).toBe(b);
    // Signed out of that account: nothing of it stays, and this computer's own place does.
    forgetProfile('ra_1');
    expect(filesOf('pr:1', () => home)).not.toBe(b);
    expect(spotOf('pr:1').file).toBeUndefined();
    setActiveRemote(null);
    expect(filesOf('pr:1', () => work)).not.toBe(a);
    expect(spotOf('pr:1').file).toBe('work.ts');
  });
});

describe('colouring a diff', () => {
  const colour = (path: string, raw: string) => {
    const lines = parseUnifiedDiff(raw);
    const letters = { hunk: 'h', meta: 'm', add: 'a', del: 'd', ctx: 'c' } as const;
    return highlightDiff(path, lines.map((l) => letters[l.kind]).join(''), lines.map((l) => (l.kind === 'hunk' ? '' : l.text)).join('\n'));
  };

  it('keeps an apostrophe in a comment from colouring the code after it', () => {
    const html = colour('a.ts', "@@ -5,2 +5,2 @@\n * the app's own\n */\n@@ -90 +90 @@\n+const a = 1;")!;
    expect(html[1]).toContain('sx-com');
    expect(html[2]).toContain('sx-com');
    expect(html[4]).toContain('<span class="sx-kw">const</span>');
    expect(html[4]).not.toContain('sx-str');
  });

  it('colours the old and the new lines apart', () => {
    const html = colour('a.ts', "@@ -1,2 +1,2 @@\n-const a = `x\n+const a = 1;\n const b = 2;")!;
    expect(html[2]).toContain('sx-kw');
    expect(html[3]).toContain('<span class="sx-kw">const</span>');
  });

  it('leaves what it does not know, and very long ones, plain', () => {
    expect(colour('a.unknown', '@@ -1 +1 @@\n+a')).toBeNull();
    expect(highlightDiff('a.ts', 'a'.repeat(5001), '\n'.repeat(5000))).toBeNull();
    expect(colour('a.ts', `@@ -1 +1 @@\n+${'x'.repeat(1200)}`)).toEqual([null, null]);
  });
});
