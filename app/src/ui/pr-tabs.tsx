import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PullRequest, RepoChanges, Task } from '../shared/types';
import { prStage, prStatus } from '../shared/pr-status';
import { groupPrsForNav } from '../shared/pr-view';
import { prLabel } from './task-prs';
import { Icon, PrDot } from './ui';
import { Num } from './num';

/* The PR viewer's tabs, one per pull request, like a browser's (owner's pick, 2026-12-27): the open one joins the page
   under it. Open ones first, then work in no pull request yet, ones you added with +, and merged ones last. */

export type Entry = { key: string; kind: 'pr'; pr: PullRequest; added?: boolean } | { key: string; kind: 'local'; task: Task; repo: RepoChanges };

/** From this many tabs on, the count at the end lists them all with their full titles. */
const LIST_FROM = 5;

const titleOf = (x: Entry) => (x.kind === 'pr' ? x.pr.title || prLabel(x.pr) : `${x.repo.folderName}: not in a pull request yet`);
const lineOf = (x: Entry) => (x.kind === 'pr' ? `${prLabel(x.pr)} · ${prStatus(x.pr)}` : `${x.repo.files.length} file${x.repo.files.length === 1 ? '' : 's'} changed`);

/** A tab's dot: a draft is a ring, since it isn't anywhere yet. */
function Dot({ x }: { x: Entry }) {
  if (x.kind === 'local' || (!x.pr.checking && prStage(x.pr) === 'draft')) return <i className="pr-dot ring" aria-hidden="true" />;
  return <PrDot pr={x.pr} />;
}

export type TabsPop = 'add' | 'all' | null;

export function PrTabs({ entries, entry, onPick, onShut, others, onAdd, pop, setPop, looking }: {
  entries: Entry[];
  entry?: Entry;
  onPick: (key: string) => void;
  onShut: (key: string) => void;
  /** The project's other open pull requests, for +. */
  others: PullRequest[];
  onAdd: (id: string) => void;
  pop: TabsPop;
  setPop: (p: TabsPop) => void;
  looking: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState({ l: false, r: false });
  const edges = () => {
    const el = row.current;
    if (!el) return;
    const l = el.scrollLeft > 2;
    const r = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setCut((c) => (c.l === l && c.r === r ? c : { l, r }));
  };
  const keys = entries.map((x) => x.key).join(' ');
  // The open tab is always whole in sight.
  useLayoutEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>('.prw-tab.on');
    if (!el || !on) return;
    const fit = () => {
      const l = on.offsetLeft - el.offsetLeft;
      if (l < el.scrollLeft + 32) el.scrollLeft = l - 32;
      else if (l + on.offsetWidth > el.scrollLeft + el.clientWidth - 32) el.scrollLeft = l + on.offsetWidth - el.clientWidth + 32;
      edges();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [entry?.key, keys]);

  if (!entry) return <span className="prw-none">{looking ? 'Looking…' : 'No pull requests or changes yet'}</span>;
  const one = entries.length === 1;
  return (
    <>
      <div className={'prw-tabs' + (one ? ' one' : '') + (cut.l ? ' cut-l' : '') + (cut.r ? ' cut-r' : '')} role="tablist" aria-label="Pull requests" ref={row} onScroll={edges}>
        {entries.map((x) => {
          const on = x === entry;
          const shut = x.kind === 'pr' && x.added;
          return (
            <div key={x.key} className={'prw-tab' + (on ? ' on' : '') + (x.kind === 'pr' && x.pr.state === 'merged' ? ' merged' : '') + (shut ? ' added' : '')} role="presentation" data-tip={`${titleOf(x)}\n${lineOf(x)}`}>
              <button type="button" role="tab" aria-selected={on} aria-label={`${titleOf(x)}, ${lineOf(x)}`} className="prw-tab-b" onClick={() => onPick(x.key)}>
                <Dot x={x} />
                <span className="prw-tab-t">{titleOf(x)}</span>
                {one && x.kind === 'pr' && !!x.pr.number && <span className="prw-tab-n">#{x.pr.number}</span>}
              </button>
              {shut && <button type="button" className="prw-tab-x" aria-label={`Close the tab for ${titleOf(x)}`} onClick={() => onShut(x.key)}><Icon name="close" size={12} /></button>}
            </div>
          );
        })}
      </div>
      {(others.length > 0 || pop === 'add') && (
        <button type="button" className={'iconbtn prw-add' + (pop === 'add' ? ' open' : '')} aria-label="Open another pull request" aria-haspopup="dialog" aria-expanded={pop === 'add'} data-tip="Open another pull request" data-pop-btn onClick={() => setPop(pop === 'add' ? null : 'add')}>
          <Icon name="plus" size={15} />
        </button>
      )}
      <span className="prw-grow" />
      {entries.length >= LIST_FROM && (
        <button type="button" className={'prw-count' + (pop === 'all' ? ' open' : '')} aria-label={`All ${entries.length} pull requests`} aria-haspopup="dialog" aria-expanded={pop === 'all'} data-tip="All pull requests" data-pop-btn onClick={() => setPop(pop === 'all' ? null : 'all')}>
          <Num v={entries.length} /><Icon name="chev" size={13} />
        </button>
      )}
    </>
  );
}

/** What + and the count open: a list to pick from, with a field to find one. */
export function PrTabsPop({ pop, box, entries, entry, others, group, onPick, onAdd, close }: {
  pop: Exclude<TabsPop, null>;
  /** The strip: a press anywhere else closes the list. */
  box: RefObject<HTMLDivElement | null>;
  entries: Entry[];
  entry?: Entry;
  others: PullRequest[];
  /** Whose other pull requests + lists: "this project" or "this group". */
  group: string;
  onPick: (key: string) => void;
  onAdd: (id: string) => void;
  close: () => void;
}) {
  const [q, setQ] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const me = useRef<HTMLDivElement>(null);
  useEffect(() => {
    field.current?.focus();
    const down = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!me.current?.contains(t) && !(box.current?.contains(t) && t.closest('[data-pop-btn]'))) close();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, []);
  const s = q.trim().toLowerCase();
  const adding = pop === 'add';
  const local = adding ? [] : entries.filter((x) => x.kind === 'local' && titleOf(x).toLowerCase().includes(s));
  const prs = adding ? others : entries.flatMap((x) => (x.kind === 'pr' ? [x.pr] : []));
  const groups = adding ? (() => { const all = groupPrsForNav(prs, q).flatMap((g) => g.prs); return all.length ? [{ key: 'open', label: `Open in ${group}`, prs: all }] : []; })() : groupPrsForNav(prs, q);
  const pick = (id: string) => (adding ? onAdd(id) : onPick('pr:' + id), close());
  const row = (key: string, on: boolean, x: Entry, go: () => void) => (
    <button key={key} type="button" role="option" aria-selected={on} className={'prw-pop-row' + (on ? ' on' : '')} onClick={go}>
      <Dot x={x} />
      <span className="prw-pop-main">
        <span className="prw-pop-t">{titleOf(x)}</span>
        <span className="prw-pop-m">{lineOf(x)}</span>
      </span>
    </button>
  );
  return (
    <div className="prw-pop" data-pop role="dialog" aria-label={adding ? 'Open another pull request' : 'All pull requests'} ref={me}
      onKeyDown={(e) => {
        const rows = [...(me.current?.querySelectorAll<HTMLElement>('.prw-pop-row') || [])];
        const at = rows.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'ArrowDown') rows[Math.min(rows.length - 1, at + 1)]?.focus();
        else if (e.key === 'ArrowUp') (at <= 0 ? field.current : rows[at - 1])?.focus();
        else if (e.key === 'Enter' && e.target === field.current) rows[0]?.click();
        else return;
        e.preventDefault();
      }}>
      <div className="prw-find"><input ref={field} type="text" value={q} placeholder="Find a pull request" aria-label="Find a pull request" spellCheck={false} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="prw-pop-list" role="listbox" aria-label="Pull requests">
        {local.length > 0 && <div className="prw-pop-glbl">Not in a pull request yet</div>}
        {local.map((x) => row(x.key, x === entry, x, () => (onPick(x.key), close())))}
        {groups.map((g) => (
          <div key={g.key}>
            <div className="prw-pop-glbl">{g.label}</div>
            {g.prs.map((r) => row(r.id, entry?.key === 'pr:' + r.id, { key: 'pr:' + r.id, kind: 'pr', pr: r }, () => pick(r.id)))}
          </div>
        ))}
        {!groups.length && !local.length && <div className="prw-pop-empty">{s ? 'No pull request like that.' : 'All of them have a tab.'}</div>}
      </div>
    </div>
  );
}
