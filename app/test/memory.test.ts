import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, stepFor, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { MemoryLibrary } from '../src/server/memory';
import { PHONE_ROUTES } from '../src/server/relay-link';
import { cleanPath, memoryTree, titleFromPath } from '../src/shared/memory';
import type { MemoryChange, Note, Project, Snapshot } from '../src/shared/types';
import { SHARED_MEMORY } from '../src/shared/types';

/** The fake engine, keeping every turn so a test can read its prompt. */
class SpyEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    return super.run(req);
  }
}

const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

function snap(): Snapshot {
  return { projects: [{ id: 'p1', name: 'Site', folders: [], pending: [] } as unknown as Project, { id: 'p2', name: 'Other', folders: [], pending: [] } as unknown as Project], tasks: [], messages: [], prs: [], notes: [] };
}

describe('memory library', () => {
  let d: Snapshot;
  let lib: MemoryLibrary;
  let lines: MemoryChange[];
  const p = () => d.projects[0];
  const tools = (t?: any) => Object.fromEntries(lib.tools(p(), t, (c) => lines.push(c)).map((x) => [x.name, x]));
  beforeEach(() => {
    d = snap();
    lib = new MemoryLibrary(() => d, () => {});
    lines = [];
  });

  it('cleans paths and names files', () => {
    expect(cleanPath(' Design/Rules ')).toBe('design/rules.md');
    expect(cleanPath('../../etc/passwd')).toBe('etc/passwd.md');
    expect(cleanPath('Product/Mochi Set.md')).toBe('product/mochi-set.md');
    expect(cleanPath('   ')).toBeNull();
    expect(titleFromPath('git/rules.md')).toBe('Git rules');
    expect(titleFromPath('product/mochi.md')).toBe('Mochi');
  });

  it('starts a session with one index line per file and no notes, and says when a project file replaces a shared one', () => {
    const about = lib.createFile('p1', { path: 'about-you.md', shared: true, title: 'About you', summary: 'How the owner works.' });
    lib.addNote(about.id, 'Plain words in the UI.', 'From you');
    const design = lib.createFile('p1', { path: 'design/rules.md', summary: 'Tokens and colours.' });
    lib.addNote(design.id, 'Yellow means needs you.', 'From you');
    const own = lib.createFile('p1', { path: 'git/rules.md', summary: 'This project’s push rules.' });
    lib.addNote(own.id, 'Run make check.', 'From you');
    const shared = lib.createFile('p1', { path: 'git/rules.md', shared: true, summary: 'Push rules for every project.' });
    lib.addNote(shared.id, 'Tests pass before a push.', 'From you');
    const prompt = lib.prompt('p1');
    // Every file is a path and a summary; the agent opens what it needs.
    expect(prompt).toContain('- shared · about-you.md: How the owner works.');
    expect(prompt).toContain('- project · design/rules.md: Tokens and colours.');
    expect(prompt).toContain('- project · git/rules.md: This project’s push rules.');
    for (const words of ['Plain words in the UI.', 'Yellow means needs you.', 'Run make check.', 'Tests pass before a push.']) expect(prompt).not.toContain(words);
    // The shared file at the same path is replaced here.
    expect(prompt).toContain("- shared · git/rules.md: replaced here by this project's git/rules.md");
    expect(prompt).toContain('Use read_memory to open a file; search_memory to find something.');
    // Another project lists the shared file, since it has no git/rules.md of its own.
    expect(lib.prompt('p2')).toContain('- shared · git/rules.md: Push rules for every project.');
    expect(lib.prompt('p2')).not.toContain('design/rules.md');
    expect(memoryTree(d, 'p1').shared.find((f) => f.path === 'git/rules.md')?.replaced).toBe(true);
  });

  it('gives a task the files the lead attached, in full', () => {
    const design = lib.createFile('p1', { path: 'design/rules.md', summary: 'Tokens and colours.' });
    lib.addNote(design.id, 'Yellow means needs you.', 'From you');
    const words = lib.createFile('p1', { path: 'words.md', shared: true, summary: 'How to write.' });
    lib.addNote(words.id, 'Sentence case.', 'From you');
    const att = lib.attach('p1', ['Design/Rules', 'shared:words.md', 'nope.md']);
    expect(att).toEqual({ ok: ['design/rules.md', 'shared:words.md'], missing: ['nope.md'] });
    const task = lib.prompt('p1', { memory: att.ok });
    expect(task).toContain('Design rules (project · design/rules.md, attached by the lead)');
    expect(task).toContain('Yellow means needs you.');
    expect(task).toContain('Sentence case.');
    expect(task).toContain('- project · design/rules.md: Tokens and colours. (in full above)');
    expect(lib.prompt('p1', { memory: [] })).not.toContain('Yellow means needs you.');
  });

  it('keeps older notes loading in full until they are sorted', () => {
    d.notes.push({ id: 'n_old', projectId: 'p1', text: 'Use pnpm.', source: 'From you', status: 'kept', at: 1 } as Note);
    const prompt = lib.prompt('p1');
    expect(prompt).toContain('Older notes, not sorted into files yet:\n- [n_old] Use pnpm.');
    expect(prompt).toContain('The library has no files yet.');
    expect(lib.prompt('p2')).toBe('');
  });

  it('reads, searches, saves into the right file and forgets', async () => {
    const t = tools();
    // A note needs a file, and a new file needs a summary.
    await expect(t.remember.run({ text: 'Branches are type/slug.' })).rejects.toThrow(/pass path/);
    await expect(t.remember.run({ text: 'Branches are type/slug.', path: 'git/rules.md' })).rejects.toThrow(/Prefer a file already in the index/);
    expect(await t.remember.run({ text: 'Branches are type/slug.', path: 'git/rules.md', summary: 'Branch names and pushes.' })).toContain('(project · git/rules.md, a new file)');
    const f = d.memoryFiles![0];
    expect(f).toMatchObject({ projectId: 'p1', path: 'git/rules.md', title: 'Git rules', summary: 'Branch names and pushes.', unseen: true });
    // An existing file takes more notes without a summary.
    await t.remember.run({ text: 'Never push to main.', path: 'git/rules.md' });
    expect(lib.notesOf(f.id).map((n) => n.text)).toEqual(['Branches are type/slug.', 'Never push to main.']);
    expect(lines.map((c) => [c.kind, c.path, !!c.newFile])).toEqual([['saved', 'git/rules.md', true], ['saved', 'git/rules.md', false]]);
    // The owner's general preferences go to the shared library.
    await t.remember.run({ text: 'Plain words, short sentences.', path: 'about-you.md', library: 'shared', summary: 'How the owner works.' });
    const shared = d.memoryFiles!.find((x) => x.projectId === SHARED_MEMORY)!;
    expect(lib.notesOf(shared.id)[0]).toMatchObject({ projectId: SHARED_MEMORY, source: expect.stringMatching(/^From Site, /) });
    // The same words anywhere this project sees are not saved twice.
    expect(await t.remember.run({ text: 'plain words, short sentences', path: 'git/rules.md' })).toContain('Already in memory');
    // read_memory gives the notes with ids; a missing path lists the files.
    const read = await text(t.read_memory.run({ path: 'git/rules.md' }));
    expect(read).toContain('project · git/rules.md · Git rules: Branch names and pushes.');
    expect(read).toMatch(/- \[n_\w+\] Never push to main\./);
    expect(await text(t.read_memory.run({ path: 'nope.md' }))).toContain('Files: project · git/rules.md, shared · about-you.md');
    expect(await text(t.read_memory.run({ path: 'shared:about-you.md' }))).toContain('Plain words, short sentences.');
    // search_memory finds files and notes.
    const found = await text(t.search_memory.run({ words: 'push main' }));
    expect(found).toContain('Files:\n- project · git/rules.md');
    expect(found).toContain('Never push to main. (project · git/rules.md)');
    // replaces changes a note, and may move it to another file.
    const n = lib.notesOf(f.id)[1];
    await t.remember.run({ text: 'Never push to main or master.', replaces: n.id });
    expect(n).toMatchObject({ text: 'Never push to main or master.', was: 'Never push to main.' });
    // forget works on shared notes too.
    const sn = lib.notesOf(shared.id)[0];
    await t.forget.run({ id: `[${sn.id}]` });
    expect(lib.notesOf(shared.id)).toHaveLength(0);
    expect(lines.at(-1)).toMatchObject({ kind: 'removed', path: 'about-you.md', shared: true });
    // Steps in the chat name the file.
    expect(stepFor('mcp__surfers__read_memory', { path: 'design/rules.md' })).toBe('Read memory design/rules.md');
    expect(stepFor('remember', { path: 'design/rules.md', text: 'x' })).toBe('Saved to memory design/rules.md');
  });

  it('takes an older note over when a finished task says it again, never your own words or what you decided', async () => {
    const f = lib.createFile('p1', { path: 'testing/shell.md', summary: 'Tests from an agent shell' });
    const from = (task: string) => ({ path: f.path, source: `From ${task}, 3 Dec`, unseen: true, fold: true });
    const texts = () => lib.notesOf(f.id).map((n) => n.text);
    const first = 'test/scratch.test.ts and test/token-use.test.ts fail when run from an agent shell that already sets CLAUDE_CODE_AUTO_COMPACT_WINDOW; run them with env -u CLAUDE_CODE_AUTO_COMPACT_WINDOW.';
    const again = 'make check run from an agent shell fails the scratch and token-use tests because the shell inherits CLAUDE_CODE_AUTO_COMPACT_WINDOW; run it with env -u CLAUDE_CODE_AUTO_COMPACT_WINDOW.';
    const old = lib.save(p(), { text: first, ...from('Fix login') }).note;
    lib.seenFile(f.id);
    expect(lib.save(p(), { text: again, ...from('Fix search') }).note).toMatchObject({ id: old.id, text: again, was: first, unseen: true, source: 'From Fix search, 3 Dec' });
    // Another fact about the same tests is a note of its own.
    const other = 'test/scratch.test.ts asks for a clear card before it deletes a temp folder, so give the fake engine an answer for it.';
    lib.save(p(), { text: other, ...from('Fix sync') });
    expect(texts()).toEqual([again, other]);
    // What you typed, or a note on what you decided, stays beside it.
    const mine = lib.addNote(f.id, 'Run the relay tests alone, because the simulator and the relay tests share port 8787.', 'From you');
    lib.save(p(), { text: 'Run the relay tests alone: the simulator and the relay tests share port 8787 on this Mac.', ...from('Fix relay') });
    expect(texts()).toContain(mine.text);
    const rule = 'Never start the iPhone simulator for a change that only touches the relay code (owner, 3 Dec).';
    lib.save(p(), { text: rule, ...from('Fix push') });
    lib.save(p(), { text: 'The iPhone simulator never has to start for a change that only touches the relay code.', ...from('Fix pairing') });
    expect(texts()).toContain(rule);
    expect(texts()).toHaveLength(6);
    // A few common words are no repeat.
    lib.save(p(), { text: 'Use pnpm here.', ...from('A') });
    lib.save(p(), { text: 'Use the pnpm store here for every check that needs packages.', ...from('B') });
    expect(texts()).toContain('Use pnpm here.');
    // An agent that saves one itself is told about the close one, and decides.
    const said = await text(tools().remember.run({ text: 'From an agent shell the scratch and token-use tests fail: it inherits CLAUDE_CODE_AUTO_COMPACT_WINDOW, so run make check with env -u CLAUDE_CODE_AUTO_COMPACT_WINDOW.', path: f.path }));
    expect(said).toContain(`[${old.id}] "${again}"`);
    expect(texts()).toContain(again);
  });

  it('renames, moves between libraries and folders, deletes and restores', () => {
    const a = lib.createFile('p1', { path: 'product/mochi.md', summary: 'Mochi.' });
    lib.addNote(a.id, 'Cloud shape.', 'From you');
    const b = lib.createFile('p1', { path: 'product/artifacts.md', summary: 'Artifacts.' });
    expect(() => lib.createFile('p1', { path: 'product/mochi' })).toThrow(/already/);
    lib.updateFile(a.id, { path: 'design/mochi.md', title: 'The Mochi', summary: 'The Mochi set.' });
    expect(a).toMatchObject({ path: 'design/mochi.md', title: 'The Mochi', summary: 'The Mochi set.' });
    // To the shared library and back: notes follow.
    lib.updateFile(a.id, { shared: true });
    expect([a.projectId, lib.notesOf(a.id)[0].projectId]).toEqual([SHARED_MEMORY, SHARED_MEMORY]);
    expect(() => lib.updateFile(a.id, { shared: false })).toThrow(/which project/);
    lib.updateFile(a.id, { shared: false, projectId: 'p2' });
    expect(a.projectId).toBe('p2');
    // A folder rename moves every file in it.
    lib.moveFolder('p1', { shared: false, folder: 'product', to: 'Docs/Product' });
    expect(b.path).toBe('docs/product/artifacts.md');
    const gone = lib.deleteFolder('p1', false, 'docs');
    expect(d.memoryFiles!.some((f) => f.id === b.id)).toBe(false);
    lib.restore(gone);
    expect(d.memoryFiles!.some((f) => f.id === b.id)).toBe(true);
  });

  it('checks a grouping: every older note once, cleaned paths', () => {
    for (const [id, t] of [['n1', 'Use pnpm.'], ['n2', 'I like short replies.']]) d.notes.push({ id, projectId: 'p1', text: t, source: 'From you', status: 'kept', at: 1 } as Note);
    expect(() => lib.checkSort('p1', [{ path: 'tools.md', summary: 'x', notes: ['n1'] }])).toThrow(/aren't in any file yet: n2/);
    expect(() => lib.checkSort('p1', [{ path: 'a.md', summary: 'x', notes: ['n1', 'n2'] }, { path: 'b.md', summary: 'y', notes: ['n2'] }])).toThrow(/in two files: n2/);
    const files = lib.checkSort('p1', [{ path: 'Tools', summary: 'Tools.', notes: ['n1', 'n_unknown'] }, { path: 'about-you', summary: 'You.', shared: true, notes: ['[n2]'] }]);
    expect(files).toEqual([
      { shared: false, path: 'tools.md', title: 'Tools', summary: 'Tools.', noteIds: ['n1'] },
      { shared: true, path: 'about-you.md', title: 'About you', summary: 'You.', noteIds: ['n2'] },
    ]);
  });
});

describe('memory over the API', () => {
  let tmp: string;
  let engine: SpyEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mem-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    engine = new SpyEngine();
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
      return j;
    };
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('makes, changes, moves and deletes files and notes, with the tree the phone reads', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    const f = await api('POST', `/api/projects/${p.id}/memory/files`, { path: 'Design/Rules', summary: 'Tokens.' });
    expect(f).toMatchObject({ path: 'design/rules.md', title: 'Design rules' });
    await expect(api('POST', `/api/projects/${p.id}/memory/files`, { path: 'design/rules.md' })).rejects.toMatchObject({ status: 409 });
    const n = await api('POST', `/api/memory/files/${f.id}/notes`, { text: 'Yellow means needs you.' });
    expect(n).toMatchObject({ fileId: f.id, projectId: p.id, source: 'From you' });
    await expect(api('POST', `/api/memory/files/${f.id}/notes`, { text: 'yellow means needs you' })).rejects.toMatchObject({ status: 409 });
    await api('PATCH', `/api/memory/files/${f.id}`, { summary: 'Tokens, colours and words.' });
    let tree = await api('GET', `/api/projects/${p.id}/memory`);
    expect(tree.project.map((x: any) => [x.path, x.notes, x.shared, x.summary])).toEqual([['design/rules.md', 1, false, 'Tokens, colours and words.']]);
    const one = await api('GET', `/api/memory/files/${f.id}`);
    expect(one.notes.map((x: any) => x.text)).toEqual(['Yellow means needs you.']);
    // Move it to the shared library, rename the folder, then delete it and put it back.
    await api('PATCH', `/api/memory/files/${f.id}`, { shared: true });
    tree = await api('GET', `/api/projects/${p.id}/memory`);
    expect(tree.shared.map((x: any) => x.path)).toEqual(['design/rules.md']);
    await api('POST', `/api/projects/${p.id}/memory/folders/move`, { shared: true, folder: 'design', to: 'ui' });
    const gone = await api('DELETE', `/api/memory/files/${f.id}`);
    expect(gone.file.path).toBe('ui/rules.md');
    expect((await api('GET', `/api/projects/${p.id}/memory`)).shared).toEqual([]);
    await api('POST', '/api/memory/restore', { files: [gone] });
    tree = await api('GET', `/api/projects/${p.id}/memory`);
    expect(tree.shared.map((x: any) => [x.path, x.notes])).toEqual([['ui/rules.md', 1]]);
    // A note moves to another file with PATCH.
    const g = await api('POST', `/api/projects/${p.id}/memory/files`, { path: 'notes.md' });
    await api('PATCH', `/api/notes/${n.id}`, { fileId: g.id, projectId: p.id });
    expect((await api('GET', `/api/memory/files/${g.id}`)).notes).toHaveLength(1);
    // Export as Markdown.
    const md = await api('GET', `/api/projects/${p.id}/memory/markdown`);
    expect(md.text).toContain('## Notes');
    expect(md.text).toContain('- Yellow means needs you.');
    // Folder delete returns what went, for Undo.
    const del = await api('POST', `/api/projects/${p.id}/memory/folders/delete`, { shared: true, folder: 'ui' });
    expect(del.files).toHaveLength(1);
  });

  it('keeps the old note endpoints working for older phone builds', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    const n = await api('POST', '/api/notes', { projectId: p.id, text: 'Use pnpm.' });
    expect(n.fileId).toBeUndefined();
    await api('PATCH', `/api/notes/${n.id}`, { text: 'Use pnpm everywhere.' });
    await api('POST', `/api/projects/${p.id}/memory/seen`);
    expect((await api('GET', `/api/projects/${p.id}/memory`)).unsorted.map((x: any) => x.text)).toEqual(['Use pnpm everywhere.']);
    await api('DELETE', `/api/notes/${n.id}`);
    expect((await api('GET', '/api/state')).notes).toEqual([]);
  });

  it('lets the phone reach the library routes', () => {
    const ok = (m: string, p: string) => PHONE_ROUTES.some(([mm, re]) => mm === m && re.test(p));
    expect(ok('GET', '/api/projects/p_1/memory')).toBe(true);
    expect(ok('GET', '/api/projects/p_1/memory/markdown')).toBe(true);
    expect(ok('POST', '/api/projects/p_1/memory/files')).toBe(true);
    expect(ok('POST', '/api/projects/p_1/memory/folders/move')).toBe(true);
    expect(ok('POST', '/api/projects/p_1/memory/sort/accept')).toBe(true);
    expect(ok('DELETE', '/api/projects/p_1/memory/sort')).toBe(true);
    expect(ok('PATCH', '/api/memory/files/mf_1')).toBe(true);
    expect(ok('POST', '/api/memory/files/mf_1/notes')).toBe(true);
    expect(ok('POST', '/api/memory/restore')).toBe(true);
    expect(ok('POST', '/api/projects/p_1/memory/export')).toBe(false);
  });

  it('sorts older notes into files only after the owner accepts, and moves preferences to the shared library', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    for (const t of ['Run the tests before a push.', 'I prefer short replies.', 'Keep yellow for needs you.']) await api('POST', '/api/notes', { projectId: p.id, text: t });
    await api('POST', `/api/projects/${p.id}/memory/sort`);
    await app.orch.idle();
    for (let i = 0; i < 40 && (await api('GET', `/api/projects/${p.id}/memory`)).sort?.state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
    let tree = await api('GET', `/api/projects/${p.id}/memory`);
    expect(tree.sort.state).toBe('ready');
    // The sorting agent got the notes with their ids and only its own tool.
    const req = engine.reqs.find((r) => r.tools.some((x) => x.name === 'propose_memory_files'))!;
    expect(req.tools.map((x) => x.name)).toEqual(['propose_memory_files']);
    expect(req.prompt).toMatch(/- \[n_\w+\] I prefer short replies\./);
    // Nothing changed yet: the old notes still load in full.
    expect(tree.unsorted).toHaveLength(3);
    expect(app.orch.memory.prompt(p.id)).toContain('Older notes, not sorted into files yet');
    const files = tree.sort.files;
    expect(files.find((f: any) => f.path === 'about-you.md')).toMatchObject({ shared: true });
    // The owner renames one before accepting.
    const edited = files.map((f: any) => (f.path === 'design/rules.md' ? { ...f, path: 'ui/colours.md' } : f));
    await api('POST', `/api/projects/${p.id}/memory/sort/accept`, { files: edited });
    tree = await api('GET', `/api/projects/${p.id}/memory`);
    expect(tree.unsorted).toEqual([]);
    expect(tree.sort).toBeUndefined();
    expect(tree.shared.map((f: any) => f.path)).toEqual(['about-you.md']);
    expect(tree.project.map((f: any) => f.path).sort()).toEqual(['git/rules.md', 'ui/colours.md']);
    const prompt = app.orch.memory.prompt(p.id);
    expect(prompt).not.toContain('Older notes');
    expect(prompt).toContain('- shared · about-you.md: How the owner likes to work, in every project.');
    expect(prompt).not.toContain('I prefer short replies.');
  });

  it('attaches memory files to a task from start_task', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    const f = await api('POST', `/api/projects/${p.id}/memory/files`, { path: 'design/rules.md', summary: 'Tokens.' });
    await api('POST', `/api/memory/files/${f.id}/notes`, { text: 'Yellow means needs you.' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
    await app.orch.idle();
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    expect(lead.system).toContain('pass memory with the paths of the memory files it needs');
    // Nothing is loaded for the agent: it is told to open what bears on the work, pull requests included.
    expect(lead.system).toContain('Nothing from it is loaded for you');
    expect(lead.system).toContain('anything about pull requests before you open one');
    const out = await text(lead.tools.find((x) => x.name === 'start_task')!.run({ title: 'Restyle', brief: 'Restyle the page', memory: ['design/rules.md', 'missing.md'] }));
    expect(out).toContain('Memory attached: design/rules.md.');
    expect(out).toContain('Not in memory, left out: missing.md.');
    await app.orch.idle();
    const task = engine.reqs.find((r) => r.role === 'task')!;
    expect(task.system).toContain('Design rules (project · design/rules.md, attached by the lead):');
    expect(task.system).toContain('Yellow means needs you.');
    expect((await api('GET', '/api/state')).tasks[0].memory).toEqual(['design/rules.md']);
  });

  it('saves finish notes into the file the task named, marked New', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the page' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    const f = s.memoryFiles.find((x: any) => x.path === 'testing/notes.md');
    expect(f).toMatchObject({ projectId: p.id, unseen: true });
    expect(s.notes.find((n: any) => n.fileId === f.id)).toMatchObject({ text: 'Fake engine runs leave a FAKE_CHANGE.md file.', unseen: true });
    await api('POST', `/api/memory/files/${f.id}/seen`);
    const after = await api('GET', '/api/state');
    expect(after.memoryFiles.find((x: any) => x.id === f.id).unseen).toBe(false);
    expect(after.notes.find((n: any) => n.fileId === f.id).unseen).toBe(false);
  });

  it('undo takes back a save and the file the agent made for it', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'remember the button colour is ink' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    const line = s.messages.find((m: any) => m.role === 'memory');
    expect(line.memory).toMatchObject({ kind: 'saved', path: 'design/rules.md' });
    await api('POST', `/api/messages/${line.id}/undo-memory`);
    s = await api('GET', '/api/state');
    expect(s.notes).toEqual([]);
    expect(s.memoryFiles).toEqual([]);
  });
});
