import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ChangeFile, PrComment } from '../shared/types';
import { fileTree, shortDir, splitName } from '../shared/pr-view';
import { DiffView } from './diff-view';
import type { PrFiles, Spot } from './pr-files';
import { Icon } from './ui';
import { FINDER } from './platform';

/* The Files tab: the changed files on the left, the open one's changes on the right. The files themselves come from
   pr-files.ts, already read, so picking one only draws it. */

const STATUS: Record<string, string> = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed' };
/** Up to this many files, a narrow viewer names them in a row of words over the changes instead of a list. */
const FEW = 6;
/** From this many files on, the list has a field to find one. */
const FIND_FROM = 12;
const ROW_H = 28;
const DIR_H = 30;

export function Stat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="prw-fstat mono">
      {added > 0 && <span className="df-add">+{added.toLocaleString('en-US')}</span>}
      {removed > 0 && <span className="df-del">−{removed.toLocaleString('en-US')}</span>}
    </span>
  );
}

function FileName({ path }: { path: string }) {
  const [start, end] = splitName(path);
  return <span className="prw-fname"><span>{start}</span>{end && <span>{end}</span>}</span>;
}

const FileRow = memo(function FileRow({ f, on, notes, onPick }: { f: ChangeFile; on: boolean; notes: number; onPick: (path: string) => void }) {
  return (
    <button type="button" role="option" tabIndex={-1} aria-selected={on} className={'prw-file' + (on ? ' on' : '')} data-path={f.path} title={f.path} onClick={() => onPick(f.path)}>
      <span className={'prw-st ' + (f.status || 'M')} title={STATUS[f.status || 'M']}>{f.status || 'M'}</span>
      <FileName path={f.path} />
      {notes > 0 && <span className="prw-fnotes" aria-label={`${notes} comment${notes === 1 ? '' : 's'}`}><Icon name="chat" size={12} />{notes}</span>}
      <Stat added={f.added} removed={f.removed} />
    </button>
  );
});

export function Files({ files, spot, comments, onAsk, jump, empty, hostName, onHost, noteTask, wrap }: {
  files: PrFiles;
  spot: Spot;
  comments: PrComment[];
  onAsk?: (c: PrComment) => void;
  /** "Show in file", from a comment: the file, and the line to bring to the middle. */
  jump?: { path: string; line?: number; n: number } | null;
  empty: string;
  hostName?: string;
  onHost?: () => void;
  /** The task notes on lines go to; without one, lines can't take notes. */
  noteTask?: string;
  wrap: boolean;
}) {
  const list = files.list;
  const [pick, setPick] = useState(() => spot.file || '');
  const [q, setQ] = useState('');
  const [lit, setLit] = useState<number>();
  const [jumped, setJumped] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => fileTree(list?.files || []), [list]);
  const flat = useMemo(() => tree.flatMap((g) => g.files), [tree]);
  const found = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? tree.map((g) => ({ ...g, files: g.files.filter((f) => f.path.toLowerCase().includes(s)) })).filter((g) => g.files.length) : tree;
  }, [tree, q]);
  const perFile = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of comments) if (c.path) n.set(c.path, (n.get(c.path) || 0) + 1);
    return n;
  }, [comments]);

  const open = useCallback((path: string) => {
    spot.file = path;
    setPick(path);
  }, [spot]);
  const pickRow = useCallback((path: string) => {
    open(path);
    listRef.current?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    if (!jump || jump.n === spot.jumped) return;
    spot.jumped = jump.n;
    if (jump.line) spot.at.set(jump.path, { no: jump.line, off: 0, mid: true });
    open(jump.path);
    setJumped(jump.n);
    setLit(jump.line);
  }, [jump?.n]);
  useEffect(() => {
    if (lit === undefined) return;
    const t = setTimeout(() => setLit(undefined), 2500);
    return () => clearTimeout(t);
  }, [lit, jumped]);

  const file = flat.find((f) => f.path === pick) || flat[0];
  const path = file?.path || '';
  const fileComments = useMemo(() => comments.filter((c) => c.path === path), [comments, path]);
  useLayoutEffect(() => {
    if (path) files.show(path);
  }, [files, path, list]);

  // The open file's row stays in sight while the arrow keys walk the list.
  useLayoutEffect(() => {
    const box = listRef.current;
    const row = box?.querySelector<HTMLElement>('.prw-file.on');
    if (!box || !row) return;
    const b = box.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top < b.top + DIR_H) box.scrollTop -= b.top + DIR_H - r.top;
    else if (r.bottom > b.bottom - 8) box.scrollTop += r.bottom - b.bottom + 8;
  }, [path]);

  if (!list) {
    if (files.error) return <div className="df-empty">{files.error}<br /><button type="button" className="btn small quiet prw-again" onClick={() => void files.refresh()}>Try again</button></div>;
    return <div className="df-empty prw-late">Reading the changes…</div>;
  }
  if (!flat.length) return <div className="df-empty">{empty}</div>;

  const step = (n: number) => {
    const shown = found.flatMap((g) => g.files);
    const at = shown.findIndex((f) => f.path === path);
    const to = shown[Math.max(0, Math.min(shown.length - 1, at < 0 ? 0 : at + n))];
    if (to) open(to.path);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const inField = (e.target as Element).matches('input');
    const sc = paneRef.current?.querySelector('[data-diff-scroll]');
    const page = (n: number) => sc?.scrollBy({ top: n * (sc.clientHeight - 40) });
    if (e.key === 'ArrowDown' || (e.key === 'ArrowRight' && !inField)) step(1);
    else if (e.key === 'ArrowUp' || (e.key === 'ArrowLeft' && !inField)) step(-1);
    else if (inField) {
      if (e.key !== 'Enter' || !found.length) return;
      open(found[0].files[0].path);
      listRef.current?.focus({ preventScroll: true });
    } else if (e.key === 'Home') step(-flat.length);
    else if (e.key === 'End') step(flat.length);
    else if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) page(1);
    else if (e.key === 'PageUp' || e.key === ' ') page(-1);
    else return;
    e.preventDefault();
  };

  const now = files.peek(path);
  const noPatch = list.source === 'host' && !file.patch && file.added + file.removed > 0;
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const [start, end] = splitName(path);
  return (
    <div className={'prw-files' + (flat.length <= FEW ? ' few' : '')}>
      <div className="prw-side" onKeyDown={onKey}>
        {flat.length >= FIND_FROM && (
          <div className="prw-find">
            <input type="text" value={q} placeholder="Find a file" aria-label="Find a file" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        <div className="prw-tree" role="listbox" aria-label="Changed files" tabIndex={0} ref={listRef}>
          {!!list.uncommitted && <div className="prw-tree-note">{list.uncommitted} not committed yet</div>}
          {found.map((g) => (
            <div key={g.dir} className="prw-group" style={{ containIntrinsicSize: `auto ${g.files.length * ROW_H + (g.dir ? DIR_H : 0)}px` }}>
              {g.dir && <div className="prw-dir" title={g.dir}>{shortDir(g.dir)}</div>}
              {g.files.map((f) => <FileRow key={f.path} f={f} on={f.path === path} notes={perFile.get(f.path) || 0} onPick={pickRow} />)}
            </div>
          ))}
          {!found.length && <div className="prw-tree-note">No file called that.</div>}
        </div>
      </div>
      <div className={'prw-diff' + (now.old && now.lines ? ' old' : '')} ref={paneRef}>
        <div className="prw-fh" data-file-head={path}>
          <b title={path}><span>{start}</span>{end && <span>{end}</span>}</b>
          <span className="prw-fdir" title={dir}>{shortDir(dir, 44)}</span>
          {files.error ? (
            <span className="prw-fsay bad">Couldn’t check for changes <button type="button" className="linkbtn" onClick={() => void files.refresh()}>Try again</button></span>
          ) : (
            <Say key={path} file={file} old={now.old && !!now.lines} />
          )}
          <Stat added={file.added} removed={file.removed} />
        </div>
        {now.diff?.binary ? (
          <div className="df-empty">A binary file. Open it in VS Code or {FINDER} to look at it.</div>
        ) : noPatch ? (
          <div className="df-empty">{hostName || 'The host'} doesn’t send changes this long.{onHost && <><br /><button type="button" className="btn small quiet prw-again" onClick={onHost}>Open on {hostName}</button></>}</div>
        ) : now.lines && now.diff ? (
          now.lines.length ? (
            <DiffView
              key={path + '\n' + (jump?.path === path ? jumped : 0)}
              path={path}
              lines={now.lines}
              html={now.html}
              truncated={now.diff.truncated}
              wrap={wrap}
              comments={fileComments}
              onAsk={onAsk}
              noteTask={noteTask}
              lit={jump?.path === path ? lit : undefined}
              place={spot.at.get(path)}
              onPlace={(p) => (p ? spot.at.set(path, p) : spot.at.delete(path))}
            />
          ) : (
            <div className="df-empty">No line changes in this file.</div>
          )
        ) : now.error ? (
          <div className="df-empty">{now.error}<br /><button type="button" className="btn small quiet prw-again" onClick={() => files.retry(path)}>Try again</button></div>
        ) : (
          <div className="df-empty prw-late">Loading…</div>
        )}
      </div>
    </div>
  );
}

/**
 * What a file's heading says about it. "Updating…" takes its place only once a look for changes has taken a moment, so
 * a quick one doesn't make the words blink.
 */
function Say({ file, old }: { file: ChangeFile; old: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!old) return;
    const t = setTimeout(() => setLate(true), 250);
    return () => (clearTimeout(t), setLate(false));
  }, [old]);
  if (old && late) return <span className="prw-fsay" role="status">Updating…</span>;
  if (file.from) return <span className="prw-fsay" title={file.from}>Renamed from {file.from.split('/').pop()}</span>;
  return file.status === 'A' || file.status === 'D' ? <span className="prw-fsay">{file.status === 'A' ? 'New file' : 'Deleted'}</span> : null;
}
