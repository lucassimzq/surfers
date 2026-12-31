import { isMac } from './platform';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MemoryChangeView, MemoryFile, MemoryFileView, Note, Project, SortedFile } from '../shared/types';
import { SHARED_MEMORY, WAS_FOR } from '../shared/types';
import { cleanPath, libraryOf, memoryTree } from '../shared/memory';
import { clip, dayMonthOf, sameDay, timeOf } from '../shared/format';
import { AppAvatar } from './avatar';
import type { Ctx } from './App';
import { api } from './api';
import { Composer, Icon } from './ui';
import { confirmFirst, onMenu, openMenu, toast, withUndo, toastError, copyToast, type MenuItem } from './menu';
import { reduced } from './motion';
import { editNext, useScrollbarWidth } from './views';

/**
 * Memory as a library (docs/spec.md, Memory; mock "Memory library mock", 2026-11-21): a tree of files on the
 * left (This project, Shared by all projects), the open file on the right with its summary and notes, and a box at the bottom that adds to it. Older notes not sorted into files yet have their own
 * entry with "Sort into files".
 */

const UNSORTED = 'unsorted';
/** What was added, changed and removed. The chats don't say it, so it is the first row here. */
const RECENT = 'recent';
const libName = (shared: boolean) => (shared ? 'Shared by all crew' : 'This crew member');
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

type Deleted = { file: MemoryFile; notes: Note[] };

/** Undo for a deleted file or folder: puts the files and their notes back. */
function undoable(text: string, gone: Deleted[]) {
  withUndo(text, { undo: () => api('POST', '/api/memory/restore', { files: gone }).catch((e) => toastError((e as Error).message)) });
}

function deleteNote(n: Note, where: string) {
  confirmFirst({
    title: 'Delete this note?',
    body: <><b>“{clip(n.text, 140)}”</b> is removed from {where}. New sessions won't see it.</>,
    action: 'Delete',
    done: 'Note deleted',
    run: () => api('DELETE', `/api/notes/${n.id}`),
  });
}

function deleteFile(f: MemoryFile, notes: number, onGone: () => void) {
  confirmFirst({
    title: `Delete ${f.path}?`,
    body: <>{notes ? <><b>Its {notes === 1 ? 'note goes' : notes + ' notes go'} with it.</b> </> : ''}{f.projectId === SHARED_MEMORY ? 'Every project stops seeing it.' : 'Sessions here stop seeing it.'}</>,
    action: 'Delete',
    run: async () => {
      const gone = await api<Deleted>('DELETE', `/api/memory/files/${f.id}`);
      onGone();
      undoable(`Deleted ${f.path}`, [gone]);
    },
  });
}

function deleteFolder(project: Project, shared: boolean, folder: string, files: number, onGone: () => void) {
  confirmFirst({
    title: `Delete the ${folder} folder?`,
    body: <><b>{files === 1 ? 'Its file and notes go' : `Its ${files} files and their notes go`} with it.</b> {shared ? 'Every crew member stops seeing them.' : 'Sessions here stop seeing them.'}</>,
    action: 'Delete',
    run: async () => {
      const r = await api<{ files: Deleted[] }>('POST', `/api/projects/${project.id}/memory/folders/delete`, { shared, folder });
      onGone();
      undoable(`Deleted ${folder}`, r.files);
    },
  });
}

/** A note's words, ready to change. Return saves, Shift+Return adds a line, Esc puts it back. */
export function NoteEditor({ ctx, n, onDone }: { ctx: Ctx; n: Note; onDone: () => void }) {
  const [text, setText] = useState(n.text);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [text]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.closest('.note')?.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  }, []);
  const save = () => {
    const t = text.trim();
    if (!t || t === n.text) return onDone();
    void ctx.run(() => api('PATCH', `/api/notes/${n.id}`, { text: t })).then((ok) => ok && onDone());
  };
  return (
    <div className="note editing">
      <textarea
        ref={box}
        className="note-edit"
        aria-label="Note"
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.preventDefault(), onDone());
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), save());
        }}
      />
      <div className="note-edit-row">
        <small>{isMac ? 'Return' : 'Enter'} to save · Esc to cancel</small>
        <span className="answers">
          <button className="btn quiet" onClick={onDone}>Cancel</button>
          <button className="btn" disabled={!text.trim()} onClick={save}>Save</button>
        </span>
      </div>
    </div>
  );
}

/** One line of text you can change in place: click it, type, Return saves, Esc puts it back. */
function InlineEdit({ value, placeholder, className, label, onSave }: { value: string; placeholder: string; className: string; label: string; onSave: (v: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = () => setDraft(null);
  if (draft === null)
    return (
      <button className={className + ' mem-inline' + (value ? '' : ' empty')} aria-label={`${label}: ${value || 'empty'}. Change`} onClick={() => setDraft(value)}>
        {value || placeholder}
      </button>
    );
  const save = () => {
    const v = draft.trim();
    if (v === value) return done();
    // A save that failed (ctx.run answers false, and has said why) keeps the field open with what you typed.
    void onSave(v).then((ok) => ok !== false && done(), () => undefined);
  };
  return (
    <input
      autoFocus
      className={className + ' mem-inline-field'}
      aria-label={label}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      data-ends-on-press
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), save());
        else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), done());
      }}
    />
  );
}

/** A path box in the tree, for + New and Rename. Return saves, Esc cancels. */
function PathField({ value, placeholder, depth, onSave, onCancel }: { value: string; placeholder: string; depth: number; onSave: (path: string) => Promise<boolean>; onCancel: () => void }) {
  const [v, setV] = useState(value);
  const save = () => {
    if (!v.trim() || v.trim() === value) return onCancel();
    void onSave(v.trim()).then((ok) => ok && onCancel());
  };
  return (
    <div className="mem-path-wrap" style={{ marginLeft: 4 + depth * 16, width: `calc(100% - ${4 + depth * 16}px)` }}>
      <div className="mem-path-row">
        <input
          autoFocus
          className="mem-path-field"
          aria-label="File name"
          value={v}
          placeholder={placeholder}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setV(e.target.value)}
          data-ends-on-press
          onBlur={onCancel}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), save());
            else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel());
          }}
        />
        <button
          type="button"
          className="btn small"
          disabled={!v.trim() || v.trim() === value}
          onMouseDown={(e) => e.preventDefault()}
          onClick={save}
        >
          Save
        </button>
      </div>
      <span className="mem-path-hint">{isMac ? 'Return' : 'Enter'} to save · Esc to cancel</span>
    </div>
  );
}

type Row = { kind: 'folder'; key: string; folder: string; name: string; depth: number; count: number } | { kind: 'file'; f: MemoryFileView; depth: number };

/** Folders and files of one library, in path order, with folders that fold. */
function rowsOf(files: MemoryFileView[], shared: boolean, folded: Set<string>): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const parts = f.path.split('/');
    let hidden = false;
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      const key = (shared ? 's:' : 'p:') + folder;
      if (!hidden && !seen.has(key)) {
        seen.add(key);
        rows.push({ kind: 'folder', key, folder, name: parts[i - 1], depth: i - 1, count: files.filter((x) => x.path.startsWith(folder + '/')).length });
      }
      if (folded.has(key)) hidden = true;
    }
    if (!hidden) rows.push({ kind: 'file', f, depth: parts.length - 1 });
  }
  return rows;
}

/** The library as a short list for the side panel: both groups, files with their folder, New marks. A click opens the file in Memory. */
export function MemoryList({ ctx, project, current, onOpen }: { ctx: Ctx; project: Project; current?: string; onOpen: (fileId: string) => void }) {
  const tree = memoryTree(ctx.snap, project.id);
  const lib = libraryOf(ctx.snap, project.id);
  const isNew = (f: MemoryFileView) => f.id !== current && (f.unseen || lib.notesOf(f.id).some((n) => n.unseen));
  const group = (shared: boolean, files: MemoryFileView[]) => (
    <div className="pn-grp" role="group" aria-label={libName(shared)}>
      <h3>{libName(shared)}<span>{files.length || ''}</span></h3>
      {files.map((f) => {
        const at = f.path.lastIndexOf('/');
        return (
          <button key={f.id} className="pn-row pn-file" aria-current={f.id === current ? 'true' : undefined} onClick={() => onOpen(f.id)}>
            <Icon name="note" size={15} />
            <span className="pn-file-name">{at > 0 && <i>{f.path.slice(0, at + 1)}</i>}{baseName(f.path)}</span>
            {isNew(f) && <span className="mem-new">New</span>}
          </button>
        );
      })}
      {!files.length && <p className="pn-empty">{shared ? 'Nothing shared by all crew yet.' : 'No files yet.'}</p>}
    </div>
  );
  return (
    <div className="pn-list">
      <div className="pn-grp">
        <button className="pn-row pn-file" aria-current={current === RECENT ? 'true' : undefined} onClick={() => onOpen(RECENT)}>
          <Icon name="clock" size={15} />
          <span className="pn-file-name">Recent changes</span>
        </button>
      </div>
      {group(false, tree.project)}
      {group(true, tree.shared)}
      {tree.unsorted.length > 0 && (
        <div className="pn-grp" role="group" aria-label="Not sorted yet">
          <h3>Not sorted yet</h3>
          <button className="pn-row pn-file" aria-current={current === UNSORTED ? 'true' : undefined} onClick={() => onOpen(UNSORTED)}>
            <Icon name="memory" size={15} />
            <span className="pn-file-name">Older notes</span>
            {tree.unsorted.some((n) => n.unseen) ? <span className="mem-new">New</span> : <span className="mem-count">{tree.unsorted.length}</span>}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Memory in the chat's place: the tree and the open file. `want` opens a file picked in the side panel
 * (its `n` changes on every pick, so picking the same file again still works); `onCurrent` reports the open one.
 */
export function Memory({ ctx, project, want, onCurrent }: { ctx: Ctx; project: Project; want?: { id: string; n: number }; onCurrent?: (id: string) => void }) {
  const tree = memoryTree(ctx.snap, project.id);
  const lib = libraryOf(ctx.snap, project.id);
  const all = [...tree.project, ...tree.shared];
  const pick = (): string => {
    if (want?.id) return want.id;
    // Edit on a "Saved to memory" line: open the file that note is in, with the note ready to edit.
    const n = editNext.id ? ctx.snap.notes.find((x) => x.id === editNext.id) : undefined;
    if (n) return n.fileId || UNSORTED;
    return tree.unsorted.length ? UNSORTED : all[0]?.id || '';
  };
  const [sel, setSel] = useState(pick);
  const [editing, setEditing] = useState(() => {
    const id = editNext.id;
    editNext.id = '';
    return id;
  });
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<null | { shared: boolean; folder: string }>(null);
  const [renaming, setRenaming] = useState<null | { id?: string; shared: boolean; folder?: string }>(null);
  // Switching projects starts on that project's first file.
  const pid = useRef(project.id);
  if (pid.current !== project.id) {
    pid.current = project.id;
    const next = pick();
    if (next !== sel) setSel(next);
  }
  useEffect(() => {
    if (want?.id) setSel(want.id);
  }, [want?.n]);
  const open = all.find((f) => f.id === sel);
  // A file just made may not be in the state yet: until it is, the screen shows the first one, and keeps the choice.
  const current = sel === RECENT ? RECENT : sel === UNSORTED && tree.unsorted.length ? UNSORTED : open ? open.id : tree.unsorted.length ? UNSORTED : all[0]?.id || '';

  // Notes an agent saved since you last looked keep their New tag while the file is open; opening it clears it on the Mac.
  const fresh = useRef<Set<string>>(new Set());
  const freshFile = useRef('');
  if (freshFile.current !== current) {
    freshFile.current = current;
    fresh.current = new Set();
  }
  useEffect(() => onCurrent?.(current), [current]);
  const openNotes = current === RECENT ? [] : current === UNSORTED ? tree.unsorted : current ? lib.notesOf(current) : [];
  for (const n of openNotes) if (n.unseen) fresh.current.add(n.id);
  const openUnseen = current === UNSORTED ? openNotes.some((n) => n.unseen) : !!open && (open.unseen || openNotes.some((n) => n.unseen));
  useEffect(() => {
    if (!openUnseen) return;
    if (current === UNSORTED) void api('POST', `/api/projects/${project.id}/memory/seen`, { unsorted: true }).catch(() => {});
    else if (current) void api('POST', `/api/memory/files/${current}/seen`).catch(() => {});
  }, [current, openUnseen, project.id]);

  const fileNew = (f: MemoryFileView) => f.id !== current && (f.unseen || lib.notesOf(f.id).some((n) => n.unseen));
  const toggle = (key: string) => setFolded((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });

  const makeFile = async (shared: boolean, path: string) => {
    let made: MemoryFile | null = null;
    const ok = await ctx.run(async () => (made = await api<MemoryFile>('POST', `/api/projects/${project.id}/memory/files`, { path, shared })));
    if (ok && made) setSel((made as MemoryFile).id);
    return ok;
  };
  const [exporting, setExporting] = useState(false);
  const exportMd = async () => {
    if (exporting) return;
    setExporting(true);
    await ctx.run(async () => (await api('POST', `/api/projects/${project.id}/memory/export`), toast('Saved to Downloads as Markdown')));
    setExporting(false);
  };
  const renameFile = (f: MemoryFileView, path: string) => ctx.run(() => api('PATCH', `/api/memory/files/${f.id}`, { path }));
  const moveFile = (f: MemoryFileView) => ctx.run(() => api('PATCH', `/api/memory/files/${f.id}`, { shared: !f.shared, projectId: project.id }));
  const renameFolder = (shared: boolean, folder: string, to: string) => ctx.run(() => api('POST', `/api/projects/${project.id}/memory/folders/move`, { shared, folder, to }));

  const fileMenu = (f: MemoryFileView): MenuItem[] => [
    { label: 'Open', run: () => setSel(f.id) },
    { label: 'Rename…', run: () => setRenaming({ id: f.id, shared: f.shared }) },
    { label: f.shared ? 'Move to this crew member' : 'Move to shared library', run: () => void moveFile(f) },
    { label: 'Copy as Markdown', run: () => void copyToast(`## ${f.title}\n\n${f.summary}\n\n${lib.notesOf(f.id).map((n) => '- ' + n.text).join('\n')}\n`) },
    '-',
    { label: 'Delete…', danger: true, run: () => deleteFile(f, f.notes, () => setSel('')) },
  ];
  const folderMenu = (shared: boolean, folder: string, count: number): MenuItem[] => [
    { label: 'New file here…', run: () => setAdding({ shared, folder }) },
    { label: 'Rename…', run: () => setRenaming({ shared, folder }) },
    { label: shared ? 'Move to this crew member' : 'Move to shared library', run: () => void ctx.run(() => api('POST', `/api/projects/${project.id}/memory/folders/move`, { shared, folder, to: folder, toShared: !shared })) },
    '-',
    { label: 'Delete…', danger: true, run: () => deleteFolder(project, shared, folder, count, () => setSel('')) },
  ];

  const fileButton = (f: MemoryFileView, depth: number, label: string) =>
    renaming?.id === f.id ? (
      <PathField key={f.id} value={f.path} placeholder="folder/name.md" depth={depth} onCancel={() => setRenaming(null)} onSave={(path) => renameFile(f, path)} />
    ) : (
      <button
        key={f.id}
        className="mem-item"
        style={{ paddingLeft: 10 + depth * 16 }}
        aria-current={f.id === current ? 'true' : undefined}
        onClick={() => setSel(f.id)}
        onContextMenu={onMenu(() => fileMenu(f))}
      >
        <Icon name="note" size={15} />
        <span className="mem-item-name">{label}</span>
        {fileNew(f) && <span className="mem-new">New</span>}
      </button>
    );

  const group = (shared: boolean, files: MemoryFileView[]) => {
    const rows = rowsOf(files, shared, folded);
    const addHere = (folder: string, depth: number) =>
      adding && adding.shared === shared && adding.folder === folder ? (
        <PathField key={'add:' + folder} value={folder ? folder + '/' : ''} placeholder="folder/name.md" depth={depth} onCancel={() => setAdding(null)} onSave={(path) => makeFile(shared, path)} />
      ) : null;
    return (
      <>
        <div className="mem-grp">
          <span>{libName(shared)}</span>
          <button className="linkbtn" onClick={() => setAdding({ shared, folder: '' })}>+ New</button>
        </div>
        {addHere('', 0)}
        {rows.map((r) => {
          if (r.kind === 'file') return fileButton(r.f, r.depth, baseName(r.f.path));
          const isRenaming = renaming && !renaming.id && renaming.shared === shared && renaming.folder === r.folder;
          return (
            <div key={r.key}>
              {isRenaming ? (
                <PathField value={r.folder} placeholder="folder" depth={r.depth} onCancel={() => setRenaming(null)} onSave={(to) => renameFolder(shared, r.folder, to)} />
              ) : (
                <button className="mem-item dir" style={{ paddingLeft: 10 + r.depth * 16 }} aria-expanded={!folded.has(r.key)} onClick={() => toggle(r.key)} onContextMenu={onMenu(() => folderMenu(shared, r.folder, r.count))}>
                  <span className={'mem-fold' + (folded.has(r.key) ? ' shut' : '')}><Icon name="chev" size={13} /></span>
                  <span className="mem-item-name">{r.name}</span>
                </button>
              )}
              {addHere(r.folder, r.depth + 1)}
            </div>
          );
        })}
        {!files.length && !(adding?.shared === shared) && <p className="mem-empty-grp">{shared ? 'Nothing shared by all crew yet.' : 'No files yet.'}</p>}
      </>
    );
  };

  const box = useRef<HTMLDivElement>(null);
  useScrollbarWidth(box);
  const tip = !(ctx.snap.settings?.tipsSeen || []).includes('memory') && all.length + tree.unsorted.length > 0;

  return (
    <div className="mem">
      <nav className="mem-tree" aria-label="Memory files">
        <button className="mem-item" aria-current={current === RECENT ? 'true' : undefined} onClick={() => setSel(RECENT)}>
          <Icon name="clock" size={15} />
          <span className="mem-item-name">Recent changes</span>
        </button>
        {group(false, tree.project)}
        {group(true, tree.shared)}
        {tree.unsorted.length > 0 && (
          <>
            <div className="mem-grp"><span>Not sorted yet</span></div>
            <button className="mem-item" aria-current={current === UNSORTED ? 'true' : undefined} onClick={() => setSel(UNSORTED)}>
              <Icon name="memory" size={15} />
              <span className="mem-item-name">Older notes</span>
              {current !== UNSORTED && tree.unsorted.some((n) => n.unseen) ? <span className="mem-new">New</span> : <span className="mem-count">{tree.unsorted.length}</span>}
            </button>
          </>
        )}
        <div className="mem-tree-foot">
          <button className="linkbtn" disabled={exporting} aria-busy={exporting || undefined} onClick={() => void exportMd()}>{exporting ? 'Exporting…' : 'Export'}</button>
        </div>
      </nav>
      <div className="chatbody mem-main">
        <div ref={box} className="scroll">
          <div className="mem-file">
            {/* Shown when the sheet narrows under 480px and .mem-tree hides, so + New, Export and file actions stay reachable. */}
            <div className="mem-narrow-bar">
              <button className="linkbtn" onClick={() => setAdding({ shared: false, folder: '' })}>+ New</button>
              <button className="linkbtn mem-narrow-recent" aria-current={current === RECENT ? 'true' : undefined} onClick={() => setSel(RECENT)}>Recent changes</button>
              <button className="linkbtn" disabled={exporting} aria-busy={exporting || undefined} onClick={() => void exportMd()}>{exporting ? 'Exporting…' : 'Export'}</button>
              <span className="mem-narrow-sp" />
              {open && (
                <button
                  className="iconbtn"
                  aria-label="File actions"
                  aria-haspopup="menu"
                  data-tip="File actions"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    openMenu(r.right - 220, r.bottom + 6, fileMenu(open), e.currentTarget);
                  }}
                >
                  <Icon name="more" size={16} />
                </button>
              )}
            </div>
            {adding && (
              <div className="mem-narrow-bar">
                <PathField value={adding.folder ? adding.folder + '/' : ''} placeholder="folder/name.md" depth={0} onCancel={() => setAdding(null)} onSave={(path) => makeFile(adding.shared, path)} />
              </div>
            )}
            {renaming?.id && open && renaming.id === open.id && (
              <div className="mem-narrow-bar">
                <PathField value={open.path} placeholder="folder/name.md" depth={0} onCancel={() => setRenaming(null)} onSave={(path) => renameFile(open, path)} />
              </div>
            )}
            {tip && current !== RECENT && (
              <div className="tip-card" role="note" data-tip-id="memory" style={{ maxWidth: 'none', marginBottom: 18 }}>
                <AppAvatar size={36} />
                <div>
                  <p><b>Memory belongs to {project.name}, not to the AI.</b> If you move it to another AI, these files come along.</p>
                  <div className="tip-acts"><button className="btn small quiet" onClick={() => void ctx.run(() => api('POST', '/api/tips', { id: 'memory' }))}>Got it</button></div>
                </div>
              </div>
            )}
            {current === RECENT ? (
              <Recent key={project.id} ctx={ctx} project={project} />
            ) : current === UNSORTED ? (
              <Unsorted ctx={ctx} project={project} notes={tree.unsorted} sort={tree.sort} editing={editing} setEditing={setEditing} isNew={(n) => fresh.current.has(n.id)} />
            ) : open ? (
              <FileView ctx={ctx} project={project} f={open} notes={openNotes} editing={editing} setEditing={setEditing} isNew={(n) => fresh.current.has(n.id)} />
            ) : (
              <div className="mem-blank">
                <h2>No memory yet</h2>
                <p className="muted">Memory is a library of short files. Sessions start with a one-line summary of each and open the ones they need. Ask the agent to remember something, or make a file.</p>
                <button className="btn" onClick={() => setAdding({ shared: false, folder: '' })}>New file</button>
              </div>
            )}
          </div>
        </div>
        {open && current !== RECENT && (
          <div className="dock">
            <Composer key={open.id} placeholder={`Add to ${open.path}`} draftKey={'note:' + open.id} onSend={(text) => ctx.run(() => api('POST', `/api/memory/files/${open.id}/notes`, { text }))} />
          </div>
        )}
      </div>
    </div>
  );
}

function NoteCard({ n, isNew, where, onEdit }: { n: Note; isNew: boolean; where: string; onEdit: () => void }) {
  return (
    <div
      className="note"
      onContextMenu={onMenu(() => [
        { label: 'Edit', run: onEdit },
        { label: 'Copy', run: () => void copyToast(n.text) },
        '-',
        { label: 'Delete…', danger: true, run: () => deleteNote(n, where) },
      ])}
      onDoubleClick={onEdit}
    >
      <div>
        <span>{isNew && <span className="newtag">New</span>}{n.text}</span>
        {n.was && n.changedAt && Date.now() - n.changedAt < WAS_FOR && <span className="note-was">Replaced <s>{n.was}</s></span>}
        <small>{n.source}</small>
      </div>
      <span className="note-acts">
        <button className="x" aria-label="Edit note" onClick={onEdit}><Icon name="edit" size={13} /></button>
        <button className="x" aria-label="Delete note" onClick={() => deleteNote(n, where)}><Icon name="close" size={12} /></button>
      </span>
    </div>
  );
}

function NoteList({ ctx, notes, editing, setEditing, isNew, where }: { ctx: Ctx; notes: Note[]; editing: string; setEditing: (id: string) => void; isNew: (n: Note) => boolean; where: string }) {
  const list = [...notes.filter(isNew).reverse(), ...notes.filter((n) => !isNew(n))];
  return (
    <div className="mem-notes">
      {list.map((n) =>
        editing === n.id ? (
          <NoteEditor key={n.id} ctx={ctx} n={n} onDone={() => setEditing('')} />
        ) : (
          <NoteCard key={n.id} n={n} isNew={isNew(n)} where={where} onEdit={() => setEditing(n.id)} />
        ),
      )}
    </div>
  );
}

function FileView({ ctx, project, f, notes, editing, setEditing, isNew }: {
  ctx: Ctx;
  project: Project;
  f: MemoryFileView;
  notes: Note[];
  editing: string;
  setEditing: (id: string) => void;
  isNew: (n: Note) => boolean;
}) {
  const patch = (b: object) => ctx.run(() => api('PATCH', `/api/memory/files/${f.id}`, b));
  return (
    <>
      <div className="mem-where">{libName(f.shared)} · {f.path}</div>
      <InlineEdit className="mem-title" label="Title" value={f.title} placeholder="Add a title" onSave={(title) => patch({ title })} />
      <InlineEdit className="mem-sum" label="Summary" value={f.summary} placeholder="Add a one-line summary, so sessions know when to open it" onSave={(summary) => patch({ summary })} />
      <p className="mem-quiet mem-hint">Sessions see this summary and open the file when it bears on their work.</p>
      {f.replaced && <p className="mem-note"><Icon name="memory" size={14} /> This project has its own {f.path}, so sessions here use that one instead.</p>}
      {notes.length ? (
        <NoteList ctx={ctx} notes={notes} editing={editing} setEditing={setEditing} isNew={isNew} where={f.path} />
      ) : (
        <p className="muted mem-none">No notes yet. Add one below, or ask the agent to remember something here.</p>
      )}
      {f.shared && !f.replaced && <p className="mem-quiet mem-foot">Every crew member sees this file. {project.name} is one of them.</p>}
    </>
  );
}

const DONE = { saved: 'Added', updated: 'Changed', removed: 'Removed' } as const;
/** Changes shown at first, and how many more each press adds. */
const PAGE = 30;

const whenOf = (at: number) => (sameDay(at, Date.now()) ? timeOf(at) : `${dayMonthOf(at)}, ${timeOf(at)}`);

/** "Added to design/rules.md · Fix login · 14:02", or with the day when it wasn't today. */
function changeLine(c: MemoryChangeView): string {
  // Same words, another place: the clean-up moved it.
  if (c.kind === 'updated' && c.was === c.text) return [`Moved to ${c.shared ? 'shared ' : ''}${c.path}`, c.from, whenOf(c.at)].join(' · ');
  const file = c.path ? `${c.kind === 'saved' ? ' to' : c.kind === 'removed' ? ' from' : ' in'} ${c.shared ? 'shared ' : ''}${c.path}` : '';
  const who = c.from.replace(/^From /, '').replace(/, \d{1,2} \p{L}+\.?$/u, '');
  return [DONE[c.kind] + file, who === 'chat' ? 'From the chat' : who, whenOf(c.at)].filter(Boolean).join(' · ');
}

/** What was added to, changed in and removed from memory, newest first, each with Undo and Edit. */
function Recent({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [list, setList] = useState<MemoryChangeView[] | null>(null);
  const [failed, setFailed] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [editing, setEditing] = useState('');
  const [busy, setBusy] = useState('');
  const tidies = ctx.snap.settings?.memoryTidy !== false;
  const load = () =>
    api<{ changes: MemoryChangeView[] }>('GET', `/api/projects/${project.id}/memory/changes`).then(
      (r) => (setList(r.changes), setFailed('')),
      (e) => setFailed((e as Error).message),
    );
  // The notes are a new list whenever one changed: what an agent does while this is open shows by itself.
  useEffect(() => void load(), [ctx.snap.notes, project.id]);
  const undo = async (c: MemoryChangeView) => {
    if (busy) return;
    setBusy(c.id);
    await ctx.run(() => api('POST', `/api/memory/changes/${c.id}/undo`));
    await load();
    setBusy('');
  };
  return (
    <>
      <div className="mem-where">{project.name}</div>
      <h2 className="mem-title">Recent changes</h2>
      <p className="mem-sum">Memory looks after itself. This is what went in, changed or came out, in case one is wrong.</p>
      <p className="mem-quiet mem-hint" data-tidy={tidies ? 'on' : 'off'}>
        {tidies ? 'Once a week your AI takes out repeats and outdated notes. What you said yourself stays.' : 'The weekly clean-up is off, so repeats and outdated notes stay.'}{' '}
        <button className="linkbtn" onClick={() => void ctx.run(() => api('POST', '/api/memory/tidy', { on: !tidies }))}>{tidies ? 'Turn off' : 'Turn on'}</button>
      </p>
      {failed && !list ? (
        <p className="muted mem-none" role="alert">Couldn’t load the changes: {failed} <button className="linkbtn" onClick={() => void load()}>Try again</button></p>
      ) : !list ? null : !list.length ? (
        <p className="muted mem-none">Nothing yet. What gets added, changed or removed from now on shows here.</p>
      ) : (
        <div className="mem-notes">
          {list.slice(0, shown).map((c) => {
            const n = editing === c.id ? ctx.snap.notes.find((x) => x.id === c.noteId) : undefined;
            if (n) return <NoteEditor key={c.id} ctx={ctx} n={n} onDone={() => setEditing('')} />;
            return (
              <div key={c.id} className={'note mem-change' + (c.undone ? ' undone' : '')} data-change={c.kind}>
                <div>
                  <span>{c.text}</span>
                  {c.was && c.was !== c.text && <span className="note-was">Was <s>{c.was}</s></span>}
                  <small>{c.undone ? 'Undone · ' : ''}{changeLine(c)}</small>
                </div>
                {(c.canEdit || c.canUndo) && (
                  <span className="answers">
                    {c.canEdit && <button className="btn small quiet" onClick={() => setEditing(c.id)}>Edit</button>}
                    {c.canUndo && <button className="btn small quiet" disabled={busy === c.id} onClick={() => void undo(c)}>Undo</button>}
                  </span>
                )}
              </div>
            );
          })}
          {list.length > shown && <button className="btn quiet mem-older" onClick={() => setShown((s) => s + PAGE)}>Show older</button>}
        </div>
      )}
    </>
  );
}

/** Older notes, from before the library: they still load in full, until you accept "Sort into files". */
function Unsorted({ ctx, project, notes, sort, editing, setEditing, isNew }: {
  ctx: Ctx;
  project: Project;
  notes: Note[];
  sort?: Project['memorySort'];
  editing: string;
  setEditing: (id: string) => void;
  isNew: (n: Note) => boolean;
}) {
  const words = notes.reduce((s, n) => s + n.text.split(/\s+/).filter(Boolean).length, 0);
  if (sort?.state === 'ready') return <SortReview ctx={ctx} project={project} notes={notes} files={sort.files} />;
  return (
    <>
      <div className="mem-where">Not sorted yet</div>
      <h2 className="mem-title">Older notes</h2>
      <p className="mem-sum">From before memory had files. Every session still reads all {notes.length} in full, about {words.toLocaleString()} words. Sorted into files, sessions start with a short index and open only what they need.</p>
      <div className="mem-meta">
        {sort?.state === 'working' ? (
          <button className="btn" disabled>Sorting into files…</button>
        ) : (
          <button className="btn" onClick={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/memory/sort`))}>{sort?.state === 'failed' ? 'Try again' : 'Sort into files'}</button>
        )}
        <span className="mem-quiet">{sort?.state === 'working' ? 'An agent is grouping them. You check the result before anything changes.' : sort?.state === 'failed' ? `It didn't work: ${sort.error}` : 'An agent groups them. You check the result before anything changes.'}</span>
      </div>
      <NoteList ctx={ctx} notes={notes} editing={editing} setEditing={setEditing} isNew={isNew} where={project.name + "'s memory"} />
    </>
  );
}

/** The agent's grouping, for you to change and accept. Nothing changes until Use these files. */
function SortReview({ ctx, project, notes, files }: { ctx: Ctx; project: Project; notes: Note[]; files: SortedFile[] }) {
  const [draft, setDraft] = useState<SortedFile[]>(() => files.map((f) => ({ ...f, noteIds: [...f.noteIds] })));
  const text = (id: string) => notes.find((n) => n.id === id)?.text;
  const set = (i: number, part: Partial<SortedFile>) => setDraft((d) => d.map((f, j) => (j === i ? { ...f, ...part } : f)));
  const moveNote = (id: string, to: number) => setDraft((d) => d.map((f, j) => ({ ...f, noteIds: j === to ? [...f.noteIds.filter((x) => x !== id), id] : f.noteIds.filter((x) => x !== id) })));
  const placed = new Set(draft.flatMap((f) => f.noteIds));
  const left = notes.filter((n) => !placed.has(n.id));
  const bad = draft.some((f) => f.noteIds.length && !cleanPath(f.path));
  return (
    <>
      <div className="mem-where">Not sorted yet</div>
      <h2 className="mem-title">Sorted into {draft.filter((f) => f.noteIds.length).length} files</h2>
      <p className="mem-sum">Change any name or summary, or move a note, then use these files. Nothing changes until you do.</p>
      <div className="mem-meta">
        <button className="btn" disabled={bad || !placed.size} onClick={() => void ctx.run(() => api('POST', `/api/projects/${project.id}/memory/sort/accept`, { files: draft }))}>Use these files</button>
        <button
          className="btn quiet"
          onClick={() =>
            confirmFirst({
              title: 'Discard the sorted files?',
              body: <>The files the AI proposed, and any names you changed here, are thrown away. <b>Your notes stay</b>, unsorted. Sorting them again is another turn for the AI.</>,
              action: 'Discard',
              done: 'Discarded the sorted files',
              run: () => api('DELETE', `/api/projects/${project.id}/memory/sort`),
            })
          }
        >
          Discard
        </button>
      </div>
      <div className="mem-sort">
        {draft.map((f, i) =>
          f.noteIds.length ? (
            <section key={i} className="mem-sort-file">
              <div className="mem-sort-head">
                <input className="mem-sort-path" aria-label="Path" value={f.path} onChange={(e) => set(i, { path: e.target.value })} />
                <select aria-label="Library" value={f.shared ? 'shared' : 'project'} onChange={(e) => set(i, { shared: e.target.value === 'shared' })}>
                  <option value="project">This crew member</option>
                  <option value="shared">Shared by all crew members</option>
                </select>
              </div>
              <input className="mem-sort-sum" aria-label="Summary" value={f.summary} placeholder="One line on what it holds" onChange={(e) => set(i, { summary: e.target.value })} />
              <ul>
                {f.noteIds.map((id) => (
                  <li key={id}>
                    <span>{text(id)}</span>
                    <select aria-label="Move to" value={i} onChange={(e) => moveNote(id, Number(e.target.value))}>
                      {draft.map((o, j) => <option key={j} value={j}>{j === i ? 'In this file' : 'Move to ' + (o.path || 'untitled')}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </section>
          ) : null,
        )}
        {left.length > 0 && <p className="mem-quiet">{left.length === 1 ? 'One note stays' : `${left.length} notes stay`} unsorted and keeps loading in full.</p>}
      </div>
    </>
  );
}
