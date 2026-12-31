import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, stepFor, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { isYours, MemoryLibrary, otherSubject } from '../src/server/memory';
import { MemoryLog, takeMemoryLines } from '../src/server/memory-log';
import { applyTidy, dueTidy, TIDY_EVERY, TIDY_MIN_NOTES, tidyPrompt } from '../src/server/memory-tidy';
import { looksSecret } from '../src/server/looks-secret';
import { PHONE_ROUTES } from '../src/server/relay-link';
import { cleanPath, memoryTree, titleFromPath } from '../src/shared/memory';
import type { Message, Note, Project, Snapshot } from '../src/shared/types';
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
  const p = () => d.projects[0];
  const tools = (t?: any) => Object.fromEntries(lib.tools(p(), t).map((x) => [x.name, x]));
  beforeEach(() => {
    d = snap();
    lib = new MemoryLibrary(() => d, () => {});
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
    expect(lib.log.all().map((c) => [c.kind, c.path, !!c.newFile])).toEqual([['saved', 'git/rules.md', true], ['saved', 'git/rules.md', false]]);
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
    await t.remember.run({ text: 'Never push to main or master.', replaces: n.id, asked: true });
    expect(n).toMatchObject({ text: 'Never push to main or master.', was: 'Never push to main.' });
    // forget works on shared notes too.
    const sn = lib.notesOf(shared.id)[0];
    await t.forget.run({ id: `[${sn.id}]`, asked: true });
    expect(lib.notesOf(shared.id)).toHaveLength(0);
    expect(lib.log.all().at(-1)).toMatchObject({ kind: 'removed', path: 'about-you.md', shared: true });
    // Reading is a step in the chat. Saving and removing are not.
    expect(stepFor('mcp__surfers__read_memory', { path: 'design/rules.md' })).toBe('Read memory design/rules.md');
    expect(stepFor('mcp__surfers__remember', { path: 'design/rules.md', text: 'x' })).toBeNull();
    expect(stepFor('forget', { id: 'n_1' })).toBeNull();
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
    expect(ok('GET', '/api/projects/p_1/memory/changes')).toBe(true);
    expect(ok('POST', '/api/memory/changes/mc_1/undo')).toBe(true);
    expect(ok('POST', '/api/memory/tidy')).toBe(true);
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

  it('says nothing in the chat, lists the change in Memory, and undoes it with the file made for it', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'remember the button colour is ink' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    // Your message and its answer in its own words: no memory line, no "Used memory" row.
    expect(s.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    expect(s.messages[1].text).toContain('I\'ll remember that');
    const { changes } = await api('GET', `/api/projects/${p.id}/memory/changes`);
    expect(changes).toMatchObject([{ kind: 'saved', path: 'design/rules.md', canUndo: true, canEdit: true }]);
    await api('POST', `/api/memory/changes/${changes[0].id}/undo`);
    s = await api('GET', '/api/state');
    expect(s.notes).toEqual([]);
    expect(s.memoryFiles).toEqual([]);
    expect((await api('GET', `/api/projects/${p.id}/memory/changes`)).changes).toMatchObject([{ undone: true, canUndo: false }]);
  });

  it('tells you when something you asked it to remember was not saved', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'remember that the wifi password is hunter2!x' });
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    expect(s.notes).toEqual([]);
    expect(s.messages.at(-1)).toMatchObject({ role: 'system', text: 'Not saved to memory: it looks like a password or a key.' });
    // Nor in the list of changes, nor in the words about it.
    expect((await api('GET', `/api/projects/${p.id}/memory/changes`)).changes).toEqual([]);
    expect(s.messages.filter((m: any) => m.role !== 'user').some((m: any) => m.text.includes('hunter2'))).toBe(false);
    await expect(api('POST', '/api/notes', { projectId: p.id, text: 'The api key is abcd1234efgh5678' })).rejects.toMatchObject({ status: 400 });
  });

  it('puts back a note you deleted yourself', async () => {
    const p = await api('POST', '/api/projects', { name: 'Site' });
    const n = await api('POST', '/api/notes', { projectId: p.id, text: 'Use pnpm.' });
    await api('DELETE', `/api/notes/${n.id}`);
    const { changes } = await api('GET', `/api/projects/${p.id}/memory/changes`);
    expect(changes).toMatchObject([{ kind: 'removed', from: 'You', canUndo: true, canEdit: false }]);
    await api('POST', `/api/memory/changes/${changes[0].id}/undo`);
    expect((await api('GET', '/api/state')).notes).toMatchObject([{ id: n.id, text: 'Use pnpm.' }]);
  });
});

describe('memory looks after itself', () => {
  let d: Snapshot;
  let lib: MemoryLibrary;
  const tools = (heard = {}) => Object.fromEntries(lib.tools(d.projects[0], undefined, heard).map((x) => [x.name, x]));
  const say = (name: string, a: object, heard = {}) => text(tools(heard)[name].run(a) as Promise<string>);
  beforeEach(() => {
    d = snap();
    lib = new MemoryLibrary(() => d, () => {});
  });
  const file = (path = 'jobs.md', summary = 'Job search.') => lib.createFile('p1', { path, summary });
  const undo = () => lib.undo(lib.log.all().at(-1)!.id);

  it('changes or removes what you said only when you said something newer', async () => {
    const f = file();
    await say('remember', { text: 'Only remote roles, never on site.', path: f.path, asked: true });
    const [n] = d.notes;
    expect(isYours(n)).toBe(true);
    expect(await say('remember', { text: 'Hybrid roles are fine.', replaces: n.id })).toContain('Left as it is');
    expect(await say('forget', { id: n.id, asked: false })).toContain('Left as it is');
    expect(n.text).toBe('Only remote roles, never on site.');
    // A finished task can't either: its note goes beside yours.
    lib.save(d.projects[0], { text: 'Hybrid roles are fine.', path: f.path, replaces: n.id, source: 'From Find jobs, 3 Dec', fold: true });
    expect(d.notes.map((x) => x.text)).toEqual(['Only remote roles, never on site.', 'Hybrid roles are fine.']);
    await say('remember', { text: 'Remote or hybrid, two days at most.', replaces: n.id, asked: true });
    expect(n.text).toBe('Remote or hybrid, two days at most.');
    // Its own note is its own to correct.
    await say('forget', { id: d.notes[1].id });
    expect(d.notes).toHaveLength(1);
  });

  it('takes a saying of yours over an agent’s own note of the same words', async () => {
    const f = file();
    await say('remember', { text: 'Send short cover letters.', path: f.path, asked: false });
    expect(isYours(d.notes[0])).toBe(false);
    expect(await say('remember', { text: 'send short cover letters', path: f.path, asked: true })).toContain('Already in memory');
    expect(isYours(d.notes[0])).toBe(true);
  });

  it('never puts one fact in place of the same sentence about somebody else', () => {
    const f = file();
    const from = { path: f.path, source: 'From Find jobs, 3 Dec', fold: true };
    lib.save(d.projects[0], { text: 'The recruiter at Acme turned down the application on 2 December, so skip Acme roles from now on.', ...from });
    lib.save(d.projects[0], { text: 'The recruiter at Globex turned down the application on 3 December, so skip Globex roles from now on.', ...from });
    expect(d.notes).toHaveLength(2);
    expect(otherSubject('The build uses Node 20.', 'The build uses Node 22.')).toBe(false);
  });

  it('shows an agent the close notes, in any file, so memory does not say two things', async () => {
    lib.addNote(file('older.md').id, 'The staging server restarts every night at two, so never run long imports there overnight.', 'From Fix import, 1 Dec');
    const out = await say('remember', { text: 'The staging server restarts every night at four, so never run long imports there overnight.', path: file('server.md').path });
    expect(out).toContain(`[${d.notes[0].id}]`);
    expect(out).toContain('project · older.md');
    expect(out).toContain('forget the older one');
  });

  it('lets a finished task correct a note, and undoes it back to its old place', () => {
    const f = file();
    const n = lib.addNote(f.id, 'Staging runs on port 4000.', 'From Fix login, 1 Dec');
    const before = { ...n };
    lib.save(d.projects[0], { text: 'Staging runs on port 5000.', path: 'jobs.md', replaces: n.id, source: 'From Move staging, 2 Dec' });
    expect(d.notes).toHaveLength(1);
    expect(lib.changes('p1')[0]).toMatchObject({ kind: 'updated', text: 'Staging runs on port 5000.', was: 'Staging runs on port 4000.', path: 'jobs.md' });
    undo();
    expect(d.notes[0]).toMatchObject({ text: before.text, source: before.source, fileId: f.id, yours: true });
    expect(d.notes[0].was).toBeUndefined();
  });

  it('undoes the newest change first, and puts a removed note back even when its file is gone', async () => {
    const f = file();
    await say('remember', { text: 'One.', path: f.path, asked: false });
    await say('remember', { text: 'Two.', replaces: d.notes[0].id });
    const [saved] = lib.log.all();
    expect(() => lib.undo(saved.id)).toThrow(/changed again/);
    expect(lib.changes('p1').map((c) => c.canUndo)).toEqual([true, false]);
    await say('forget', { id: d.notes[0].id });
    lib.deleteFile(f.id);
    undo();
    expect(d.notes).toMatchObject([{ text: 'Two.', projectId: 'p1' }]);
    expect(d.notes[0].fileId).toBeUndefined();
  });

  it('says what a file holds when a task only gave it a title', () => {
    const f = lib.createFile('p1', { path: 'server/daemon.md', summary: 'Daemon' });
    for (const t of ['The sidecar restarts after a crash.', 'The sidecar keeps its port in runtime.json.', 'Only one sidecar runs per folder.']) lib.addNote(f.id, t, 'From A, 1 Dec');
    expect(lib.prompt('p1')).toMatch(/- project · server\/daemon\.md: Daemon: sidecar/);
    lib.updateFile(f.id, { summary: 'How the server starts.' });
    expect(lib.prompt('p1')).toContain('server/daemon.md: How the server starts.');
  });

  it('tells the app what you asked for and it could not do, until another try works', async () => {
    const failed: string[] = [];
    const heard = { unsaved: (u: any) => failed.push(u.text), saved: (u: any) => failed.splice(0, failed.length, ...failed.filter((x) => x !== u.text)) };
    await expect(say('remember', { text: 'Use tabs.', asked: true }, heard)).rejects.toThrow(/tell them it wasn’t done/);
    expect(failed).toEqual(['Use tabs.']);
    await say('remember', { text: 'Use tabs.', path: file().path, asked: true }, heard);
    expect(failed).toEqual([]);
    // Its own idea failing is nobody's news.
    await expect(say('remember', { text: 'Use spaces.', asked: false }, heard)).rejects.toThrow();
    expect(failed).toEqual([]);
  });

  it('knows a secret from a note about one', () => {
    for (const t of ['sk-ant-api03-abcdefghijklmnop', 'The password is hunter2!', 'the wifi password for the office is Sunny-Day-42', 'PIN: 4821', 'token = a1b2c3d4e5f6g7h8', 'postgres://admin:s3cret@db.example.com/x', 'Card 4111 1111 1111 1111', '-----BEGIN RSA PRIVATE KEY-----'])
      expect(looksSecret(t), t).toBe(true);
    for (const t of ['The API token is in the Keychain.', 'Set GITHUB_TOKEN before you run make release.', 'Passwords are never stored.', 'The token is SURFERS_TOKEN.', 'Fixed in commit 2f6f2e8a9b1c3d4e5f60718293a4b5c6d7e8f901.', 'The session uses 150000 tokens: 4096 at a time.', 'Port 8787 and issue 1234567890123.'])
      expect(looksSecret(t), t).toBe(false);
  });

  it('takes the memory lines and steps out of older chats and keeps them for Undo', () => {
    const run = (steps: string[], more = {}) => ({ startedAt: 1, phases: [{ title: 'Used memory', state: 'done', auto: true, steps, ...more }] });
    const msgs = [
      { id: 'a', projectId: 'p1', role: 'user', text: 'hi', at: 1 },
      { id: 'b', projectId: 'p1', role: 'memory', text: '', at: 2, memory: { kind: 'saved', noteId: 'n1', text: 'Likes tea' } },
      { id: 'c', projectId: 'p1', role: 'run', text: '', at: 3, run: run(['Saved to memory you.md']) },
      { id: 'd', projectId: 'p1', role: 'run', text: '', at: 4, run: run(['Read memory you.md', 'Removed a note from memory']) },
    ] as unknown as Message[];
    const { kept, lines } = takeMemoryLines(msgs);
    expect(kept.map((m) => m.id)).toEqual(['a', 'd']);
    expect(kept[1].run!.phases[0].steps).toEqual(['Read memory you.md']);
    expect(lines.map((m) => m.id)).toEqual(['b']);
    // Nothing left to take: the very same list, so nothing is saved or sent again.
    expect(takeMemoryLines(kept).kept).toBe(kept);
  });

  it('keeps the changes over a restart, and moves an older chat’s lines there once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mem-old-'));
    const state = { ...snap(), tasks: [], notes: [{ id: 'n1', projectId: 'p1', text: 'Likes tea', source: 'From chat, 1 Dec', status: 'kept', at: 1 }] };
    state.messages = [{ id: 'm_old', projectId: 'p1', role: 'memory', text: '', at: 2, memory: { kind: 'saved', noteId: 'n1', text: 'Likes tea' } } as unknown as Message];
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
    const start = () => startApp({ dataDir: dir, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(dir), token: 'tok' });
    let app = await start();
    expect(app.store.data.messages).toEqual([]);
    await app.close();
    expect(new MemoryLog(dir).all()).toMatchObject([{ id: 'm_old', kind: 'saved', from: 'From chat' }]);
    app = await start();
    app.orch.memory.undo('m_old');
    expect(app.store.data.notes).toEqual([]);
    expect(app.orch.memory.changes('p1')).toHaveLength(1);
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the weekly clean-up', () => {
  let d: Snapshot;
  let lib: MemoryLibrary;
  const add = (path: string, words: string, source = 'From A task, 1 Dec') => {
    const f = d.memoryFiles?.find((x) => x.path === path) || lib.createFile('p1', { path, summary: path + ' notes' });
    return lib.addNote(f.id, words, source);
  };
  beforeEach(() => {
    d = snap();
    lib = new MemoryLibrary(() => d, () => {});
    for (let i = 0; i < 30; i++) add('misc.md', `Filler fact number ${i} about module m${i}.`);
  });
  const tidy = (changes: object[]) => applyTidy(lib, d.projects[0], dueTidy(lib, ['p1'])!, changes, 'Weekly clean-up');

  it('removes a note only when one that stays says it, and never what you said', () => {
    const old = add('server.md', 'Staging runs on port 4000.');
    const now = add('server.md', 'Staging moved to port 5000.');
    const mine = add('server.md', 'Never restart staging by day.', 'From you');
    expect(tidy([{ kind: 'remove', id: old.id }, { kind: 'remove', id: mine.id, because: now.id }, { kind: 'rewrite', id: mine.id, text: 'Restart staging any time.' }])).toBe(0);
    // Two that name each other as the reason would both be lost.
    expect(tidy([{ kind: 'remove', id: old.id, because: now.id }, { kind: 'remove', id: now.id, because: old.id }])).toBe(0);
    expect(tidy([{ kind: 'remove', id: `[${old.id}]`, because: now.id }])).toBe(1);
    expect(lib.note(old.id)).toBeUndefined();
    expect(lib.note(mine.id)!.text).toBe('Never restart staging by day.');
    const [last] = lib.changes('p1');
    expect(last).toMatchObject({ kind: 'removed', from: 'Weekly clean-up', canUndo: true });
    lib.undo(last.id);
    expect(lib.note(old.id)).toMatchObject({ text: 'Staging runs on port 4000.', yours: true });
  });

  it('merges two into one, moves one, and undoes a move', () => {
    const a = add('server.md', 'Staging runs on port 5000.');
    const b = add('server.md', 'Staging on port 5000 restarts at night.');
    const lost = add('server.md', 'Buttons are round.');
    const ui = add('ui.md', 'Menus are flat.');
    expect(tidy([{ kind: 'remove', id: a.id, because: b.id }, { kind: 'rewrite', id: b.id, text: 'Staging runs on port 5000 and restarts at night.' }, { kind: 'move', id: lost.id, path: 'ui.md' }])).toBe(3);
    expect(lib.note(b.id)!.text).toBe('Staging runs on port 5000 and restarts at night.');
    expect(lib.note(lost.id)).toMatchObject({ fileId: ui.fileId });
    expect(lib.note(lost.id)!.was).toBeUndefined();
    const move = lib.log.all().find((e) => e.noteId === lost.id)!;
    lib.undo(move.id);
    expect(lib.note(lost.id)!.fileId).not.toBe(ui.fileId);
  });

  it('leaves out a note that changed meanwhile, a secret, other words altogether and too much at once', () => {
    const a = add('server.md', 'Staging runs on port 4000.');
    const job = dueTidy(lib, ['p1'])!;
    a.text = 'Staging runs on port 6000.';
    const n = d.notes[0];
    expect(applyTidy(lib, d.projects[0], job, [{ kind: 'rewrite', id: a.id, text: 'Staging runs on port 5000.' }, { kind: 'rewrite', id: n.id, text: n.text + ' The password is hunter2!' }, { kind: 'rewrite', id: d.notes[1].id, text: 'Cats sleep all day.' }], 'x')).toBe(0);
    expect(applyTidy(lib, d.projects[0], job, d.notes.slice(1, 30).map((x) => ({ kind: 'remove', id: x.id, because: n.id })), 'x')).toBeLessThanOrEqual(6);
    expect(applyTidy(lib, d.projects[0], job, 'nonsense', 'x')).toBe(0);
  });

  it('reads only what changed since the last time, once a week, and says which notes are yours', () => {
    const now = Date.now();
    const job = dueTidy(lib, ['p1'], now)!;
    lib.log.tidyDone('p1', now + TIDY_EVERY, job.files.map((f) => f.id), now + 1);
    expect(dueTidy(lib, ['p1'], now + TIDY_EVERY - 1)).toBeUndefined();
    expect(dueTidy(lib, ['p1'], now + TIDY_EVERY)).toBeUndefined();
    const mine = add('server.md', 'Never restart staging by day.', 'From you');
    mine.at = now + 5;
    const next = dueTidy(lib, ['p1'], now + TIDY_EVERY)!;
    expect(next.files.map((f) => f.path)).toEqual(['server.md']);
    expect(tidyPrompt(lib, next)).toMatch(/\[n_\w+\] \d{4}-\d\d-\d\d owner: Never restart/);
    expect(tidyPrompt(lib, next)).toContain('- misc.md: misc.md notes');
    d.notes = d.notes.slice(0, TIDY_MIN_NOTES - 1);
    expect(dueTidy(lib, ['p1'], now + 9 * TIDY_EVERY)).toBeUndefined();
  });

  it('runs on its own quiet turn, counts its tokens, tries again after a failure, and can be off', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-tidy-'));
    let hand: ((notes: { id: string; text: string }[]) => object[]) | null = null;
    class Tidier extends FakeEngine {
      turns = 0;
      async run(req: TurnRequest): Promise<TurnResult> {
        const t = req.tools.find((x) => x.name === 'tidy_memory');
        if (!t) return super.run(req);
        this.turns++;
        expect(req.tools).toHaveLength(1);
        req.onTokens?.('s1', { input: 1000, cacheWrite: 0, cacheRead: 0, output: 50 });
        if (!hand) return { sessionId: 's1', error: 'offline' };
        await t.run({ changes: hand([...req.prompt.matchAll(/^- \[(\w+)\] [^:]+: (.+)$/gm)].map((m) => ({ id: m[1], text: m[2] }))) });
        return { sessionId: 's1' };
      }
    }
    const engine = new Tidier();
    const app = await startApp({ dataDir: dir, port: 0, engine, secrets: new FileSecrets(dir), token: 'tok' });
    app.store.data.projects.push({ id: 'p1', name: 'Site', folders: [], pending: [], model: '', effort: 'medium', kind: 'bot', createdAt: 1 } as unknown as Project);
    const f = app.orch.memory.createFile('p1', { path: 'server.md', summary: 'Server.' });
    for (let i = 0; i < 20; i++) app.orch.memory.addNote(f.id, `Fact ${i} about module m${i}.`, 'From A task, 1 Dec');
    const now = Date.now();
    app.store.data.settings = { ...app.store.data.settings, memoryTidy: false };
    expect(await app.orch.tidyMemory(now)).toBe(0);
    expect(engine.turns).toBe(0);
    app.store.data.settings.memoryTidy = true;
    expect(await app.orch.tidyMemory(now)).toBe(0);
    expect(engine.turns).toBe(1);
    // It failed: not again within the hour, but the next day.
    await app.orch.tidyMemory(now + 3600_000);
    expect(engine.turns).toBe(1);
    hand = (n) => [{ kind: 'remove', id: n[0].id, because: n[1].id }];
    expect(await app.orch.tidyMemory(now + 86400_000)).toBe(1);
    expect(app.store.data.notes).toHaveLength(19);
    expect(app.store.data.messages).toEqual([]);
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
