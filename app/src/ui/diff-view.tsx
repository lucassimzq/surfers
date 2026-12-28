import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PrComment } from '../shared/types';
import { hiddenBefore, lineAt, pieces, placeComments, sameLine, zebraRow, type ParsedLine, type Piece } from '../shared/pr-view';
import type { Place } from './pr-files';
import type { Colours } from './review-colour';
import { addNote, dropNote, useNotes, type LineNote } from './job-state';
import { Icon } from './ui';

/*
 * One file's changes. The lines are drawn as plain HTML in blocks: what you can see first, in the same frame as the
 * press, then the rest a few blocks at a time, so a file of thousands of lines shows as fast as a short one and
 * scrolling never meets an empty part. Comments and your notes sit between the blocks.
 */

const LINE_H = 20;
const GAP_H = 32;
/** How long each round of drawing the rest may take. */
const SLICE_MS = 6;
/** One line longer than this (a minified file) is cut, with how much more there is. */
const LONG = 5000;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));

function lineHtml(l: ParsedLine, i: number, html: Colours | undefined, hidden: Map<number, number>, whole: boolean): string {
  if (l.kind === 'hunk') {
    const n = hidden.get(i) || 0;
    if (whole || (!n && i === 0)) return '';
    const where = /^@@.*?@@ ?(.*)$/.exec(l.text)?.[1] || '';
    return `<div class="df-gap"><span>${n ? `${n.toLocaleString('en-US')} line${n === 1 ? '' : 's'} unchanged` : 'More'}${where ? ` · ${esc(where)}` : ''}</span></div>`;
  }
  if (l.kind === 'meta') return '<div class="df-gap"><span>No line break at the end of the file</span></div>';
  const cut = l.text.length > LONG;
  const text = cut ? `${esc(l.text.slice(0, LONG))}<span class="df-more">… ${(l.text.length - LONG).toLocaleString('en-US')} more characters</span>` : (html?.[i] ?? esc(l.text)) || '&nbsp;';
  return `<div class="df-line ${l.kind}${zebraRow(l, i) ? ' z' : ''}" data-i="${i}"${l.newNo ? ` data-new="${l.newNo}"` : ''}><span class="df-ln">${l.newNo ?? l.oldNo ?? ''}</span><span class="df-sg">${l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span><span class="df-tx">${text}</span></div>`;
}

/** How wide a character of the code is, measured once. */
let chW = 0;
function charWidth(el: HTMLElement): number {
  if (!chW) {
    const c = document.createElement('canvas').getContext('2d');
    if (c) (c.font = `12px ${getComputedStyle(el).fontFamily}`), (chW = c.measureText('0'.repeat(100)).width / 100);
  }
  return chW || 7.2;
}

export function DiffView({ path, lines, html, truncated, wrap, comments, onAsk, noteTask, lit, place, onPlace }: {
  path: string;
  lines: ParsedLine[];
  html?: Colours;
  truncated?: boolean;
  wrap: boolean;
  comments: PrComment[];
  onAsk?: (c: PrComment) => void;
  /** The task notes on lines go to; without one, lines can't take notes. */
  noteTask?: string;
  /** "Show in file": the line to point at for a moment. */
  lit?: number;
  /** Where you were in this file, and where you are now (undefined at the top). */
  place?: Place;
  onPlace: (p: Place | undefined) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLDivElement>(null);
  const allNotes = useNotes(noteTask);
  // The line you're writing a note on, and what you wrote. It stays with its line when the file changes meanwhile; once
  // that line is gone, it waits where the line was.
  const [writing, setWriting] = useState<ParsedLine | null>(null);
  const draft = useRef('');
  const editing = useMemo(() => {
    if (!writing) return null;
    const i = sameLine(lines, writing);
    const near = i >= 0 ? i : lineAt(lines, { no: writing.newNo ?? writing.oldNo ?? 0, old: writing.kind === 'del' });
    return near >= 0 ? near : lines.length - 1;
  }, [lines, writing]);
  const write = (l: ParsedLine | null) => ((draft.current = ''), setWriting(l));
  const where = useMemo(() => placeComments(lines, comments), [lines, comments]);
  const pins = useMemo(() => {
    const at = new Map<number, LineNote[]>();
    for (const n of allNotes) {
      if (n.path !== path) continue;
      const i = lines.findIndex((l) => l.kind !== 'hunk' && l.kind !== 'meta' && (l.newNo ?? l.oldNo) === n.line && l.text === n.code);
      if (i >= 0) at.set(i, [...(at.get(i) || []), n]);
    }
    return at;
  }, [allNotes, lines, path]);
  const parts = useMemo(() => pieces(lines.length, new Set([...where.at.keys(), ...pins.keys(), ...(editing === null ? [] : [editing])])), [lines, where, pins, editing]);
  const hidden = useMemo(() => hiddenBefore(lines), [lines]);
  // A file that is new or gone is one block of the same colour: a thin edge says so better than a solid wall.
  const whole = useMemo(() => {
    const kinds = new Set(lines.map((l) => l.kind).filter((k) => k !== 'hunk' && k !== 'meta'));
    return kinds.size === 1 && !kinds.has('ctx') ? (kinds.has('add') ? 'new' : 'gone') : '';
  }, [lines]);
  const widest = useMemo(() => (wrap ? 0 : lines.reduce((n, l) => Math.max(n, Math.min(LONG + 40, l.text.length)), 0)), [lines, wrap]);
  const allNew = !!whole && lines.filter((l) => l.kind === 'hunk').length <= 1;

  // Your place, kept by line, so it holds when the file changes and when the panel gets wider.
  const now = useRef<Place | undefined>(place);
  const drawnFor = useRef<{ lines?: ParsedLine[]; html?: Colours; allNew?: boolean }>({});
  const pending = useRef(0);

  const blockEls = () => Array.from(code.current!.querySelectorAll<HTMLElement>(':scope > .df-b'));
  const goTo = (i: number) => {
    const p = now.current;
    const el = p && code.current!.querySelector<HTMLElement>(`.df-line[data-i="${i}"]`);
    if (el) box.current!.scrollTop = p.mid ? el.offsetTop - (box.current!.clientHeight - el.offsetHeight) / 2 : el.offsetTop + p.off;
  };
  // Lines with a note, and the one "Show in file" points at, wear a class: set as blocks are drawn, and when they change.
  const marks = useRef<{ noted: Set<number>; lit?: number }>({ noted: new Set() });
  const mark = (within: HTMLElement) => {
    const { noted, lit } = marks.current;
    if (!noted.size && lit === undefined && !within.querySelector('.noted, .flash')) return;
    within.querySelectorAll<HTMLElement>('.df-line').forEach((el) => {
      const i = Number(el.dataset.i);
      el.classList.toggle('noted', noted.has(i));
      el.classList.toggle('flash', i === lit);
    });
  };
  marks.current = { noted: new Set([...pins.keys(), ...(editing === null ? [] : [editing])]), lit: lit === undefined ? undefined : lineAt(lines, { no: lit }) };
  useLayoutEffect(() => mark(code.current!), [pins, editing, lit, lines]);
  // With long lines left unwrapped, a soft fade says there is more to a side.
  const edges = () => {
    const sc = box.current;
    if (!sc) return;
    sc.parentElement!.classList.toggle('ov-l', !wrap && sc.scrollLeft > 2);
    sc.parentElement!.classList.toggle('ov-r', !wrap && sc.scrollWidth - sc.clientWidth - sc.scrollLeft > 2);
  };
  useLayoutEffect(edges, [wrap, lines]);

  useLayoutEffect(() => {
    const sc = box.current;
    const root = code.current;
    if (!sc || !root) return;
    cancelAnimationFrame(pending.current);
    const els = blockEls();
    const byFrom = new Map(parts.map((p) => [String(p.from), p]));
    const same = drawnFor.current.lines === lines && drawnFor.current.html === html && drawnFor.current.allNew === allNew;
    drawnFor.current = { lines, html, allNew };
    const cols = wrap ? Math.max(20, Math.floor((sc.clientWidth - 80) / charWidth(root))) : Infinity;
    const guess = (p: Piece) => {
      let h = 0;
      for (let i = p.from; i < p.to; i++) h += lines[i].kind === 'hunk' ? ((allNew || (i === 0 && !hidden.get(i))) ? 0 : GAP_H) : lines[i].kind === 'meta' ? GAP_H : LINE_H * (wrap ? Math.max(1, Math.ceil(Math.min(LONG, lines[i].text.length) / cols)) : 1);
      return h;
    };
    const draw = (el: HTMLElement) => {
      const p = byFrom.get(el.dataset.from!)!;
      let s = '';
      for (let i = p.from; i < p.to; i++) s += lineHtml(lines[i], i, html, hidden, allNew);
      el.innerHTML = s;
      el.dataset.to = String(p.to);
      el.style.height = '';
    };
    // A block drawn before with the same lines and colours stays as it is; the others wait at about their height.
    const todo = els.filter((el) => {
      const p = byFrom.get(el.dataset.from!)!;
      if (same && el.dataset.to === String(p.to) && el.firstChild) return false;
      if (!el.firstChild) el.style.height = guess(p) + 'px';
      return true;
    });

    // First what you'll see: from your place down past the end of the view, or up from the end of the file.
    const you = now.current;
    const want = you ? lineAt(lines, you) : 0;
    const first = Math.max(0, els.findIndex((el) => want < byFrom.get(el.dataset.from!)!.to) - (you?.mid ? 1 : 0));
    const waits = new Set(todo);
    const put = (el: HTMLElement) => (draw(el), waits.delete(el), mark(el));
    let room = sc.clientHeight + 200;
    for (let k = first; k < els.length && room > 0; k++) {
      if (waits.has(els[k])) put(els[k]);
      room -= els[k].offsetHeight;
    }
    for (let k = first - 1; k >= 0 && room > 0; k--) {
      if (waits.has(els[k])) put(els[k]);
      room -= els[k].offsetHeight;
    }
    goTo(want);

    // Then the rest, nearest below first, without moving what you're reading.
    const later = () => {
      const t0 = performance.now();
      const keep = els.find((el) => el.offsetTop + el.offsetHeight > sc.scrollTop) || els[0];
      const before = keep?.offsetTop || 0;
      const at = keep ? els.indexOf(keep) : 0;
      const next = [...els.slice(at), ...els.slice(0, at).reverse()].filter((el) => waits.has(el));
      for (const el of next) {
        put(el);
        if (performance.now() - t0 > SLICE_MS) break;
      }
      const moved = (keep?.offsetTop || 0) - before;
      if (moved) sc.scrollTop += moved;
      if (waits.size) pending.current = requestAnimationFrame(later);
    };
    if (waits.size) pending.current = requestAnimationFrame(later);
    // Scrolled fast into a part that isn't drawn yet: it's drawn now.
    const rush = () => {
      if (!waits.size) return sc.removeEventListener('scroll', rush);
      const top = sc.scrollTop - 100;
      const bottom = sc.scrollTop + sc.clientHeight + 100;
      for (const el of els) if (waits.has(el) && el.offsetTop < bottom && el.offsetTop + el.offsetHeight > top) put(el);
    };
    sc.addEventListener('scroll', rush, { passive: true });
    return () => {
      cancelAnimationFrame(pending.current);
      sc.removeEventListener('scroll', rush);
    };
  }, [parts, html, hidden, allNew]);

  // Changing how lines wrap, or the panel's width, moves everything: your line stays where it was.
  useLayoutEffect(() => {
    const sc = box.current;
    if (!sc) return;
    let w = sc.clientWidth;
    const hold = () => now.current && goTo(lineAt(lines, now.current));
    hold();
    const ro = new ResizeObserver(() => {
      if (sc.clientWidth === w) return;
      w = sc.clientWidth;
      hold();
      edges();
    });
    ro.observe(sc);
    return () => ro.disconnect();
  }, [wrap, lines]);

  // Where you are, read once a frame while you scroll.
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const onScroll = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const sc = box.current;
      if (!sc || !code.current) return;
      edges();
      const top = sc.scrollTop;
      if (top <= 0) return (now.current = undefined), onPlace(undefined);
      const el = blockEls().find((b) => b.offsetTop + b.offsetHeight > top);
      if (!el) return;
      const rows = el.children as HTMLCollectionOf<HTMLElement>;
      let lo = 0;
      let hi = rows.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].offsetTop + rows[mid].offsetHeight > top) hi = mid;
        else lo = mid + 1;
      }
      while (rows[lo] && rows[lo].dataset.i === undefined) lo++;
      const row = rows[lo];
      const l = row && lines[Number(row.dataset.i)];
      if (!l) return;
      now.current = { no: l.newNo ?? l.oldNo ?? 0, ...(l.kind === 'del' ? { old: true } : {}), off: top - row.offsetTop };
      onPlace(now.current);
    });
  };

  // Notes you leave on lines (job-state.ts): press a line, write, Add note. They go to the crew together.
  const onClick = noteTask
    ? (e: React.MouseEvent) => {
        const row = (e.target as Element).closest<HTMLElement>('.df-line');
        if (!row || window.getSelection()?.toString()) return;
        const i = Number(row.dataset.i);
        write(editing === i ? null : lines[i]);
      }
    : undefined;

  return (
    <div className="df-wrap"><div className="df-box" ref={box} onScroll={onScroll} data-diff-scroll>
      <div className={'df-code mono ' + (wrap ? 'wrap' : 'nowrap') + (allNew ? ' ' + whole : '') + (noteTask ? ' notable' : '')} role="region" aria-label={`Diff of ${path}`} ref={code} onClick={onClick} style={wrap ? undefined : { minWidth: `max(100%, calc(${widest}ch + 80px))` }}>
        {parts.map((p) => {
          const i = p.to - 1;
          const l = lines[i];
          return (
            <Fragment key={p.from}>
              <div className="df-b" data-from={p.from} />
              {where.at.get(i)?.map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} />)}
              {pins.get(i)?.map((n) => <NotePin key={n.id} n={n} no={allNotes.indexOf(n) + 1} onDrop={() => dropNote(noteTask!, n.id)} />)}
              {editing === i && writing && noteTask && <NoteBox line={l.newNo ?? l.oldNo ?? 0} draft={draft} onCancel={() => write(null)} onAdd={(body) => (addNote(noteTask, { path, line: l.newNo ?? l.oldNo ?? 0, code: l.text, body }), write(null))} />}
            </Fragment>
          );
        })}
        {where.lost.map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} lost />)}
        {truncated && <div className="df-empty">This file is long, so only its first part is here. Open it in VS Code to see all of it.</div>}
      </div>
    </div></div>
  );
}

/** A note you left on a line, numbered as it will be sent. */
function NotePin({ n, no, onDrop }: { n: LineNote; no: number; onDrop: () => void }) {
  return (
    <div className="df-pin">
      <span className="df-pin-no" aria-label={`Note ${no}`}>{no}</span>
      <span className="df-pin-b">{n.body}</span>
      <button type="button" className="iconbtn df-pin-x" aria-label="Remove note" data-tip="Remove note" onClick={onDrop}><Icon name="close" size={13} /></button>
    </div>
  );
}

/** Writing a note on a line: Enter adds it (Shift+Enter for a new line), Esc cancels. */
function NoteBox({ line, draft, onAdd, onCancel }: { line: number; draft: { current: string }; onAdd: (body: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(draft.current);
  const add = () => v.trim() && onAdd(v.trim());
  return (
    <div className="df-notebox" onClick={(e) => e.stopPropagation()}>
      <textarea
        autoFocus
        rows={2}
        value={v}
        placeholder={`What should change on line ${line}?`}
        aria-label={`Note on line ${line}`}
        onChange={(e) => setV((draft.current = e.target.value))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), add());
          if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel());
        }}
      />
      <div className="df-notebox-acts">
        <button type="button" className="btn small quiet" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn small primary" disabled={!v.trim()} onClick={add}>Add note</button>
      </div>
    </div>
  );
}

function LineComment({ c, onAsk, lost }: { c: PrComment; onAsk?: (c: PrComment) => void; lost?: boolean }) {
  return (
    <div className="prw-cmt" onClick={(e) => e.stopPropagation()}>
      <div className="prw-cmt-h">
        <b>{c.user}</b>{' '}
        <span className="faint">{ago(c.at)}{c.line && (lost || c.outdated) ? ` · line ${c.line}${c.outdated ? ', since changed' : ''}` : ''}</span>
      </div>
      <div className="prw-cmt-b">{c.body}</div>
      {onAsk && <button type="button" className="btn small quiet" onClick={() => onAsk(c)}>Ask crew to answer</button>}
    </div>
  );
}

export function ago(at?: number): string {
  if (!at) return '';
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}
