import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { clip, lastMessage } from '../shared/format';
import { SIDE_LABEL, type SideSection } from '../shared/side';
import { reduced } from './motion';
import { Badge, Icon, NeedMark, RowPin, when } from './ui';

/*
 * The parts of the sidebar's one list (owner's pick 2026-12-28, "Quiet top", after the iPhone's): Pinned, Crews,
 * Projects and Apps. A row is a face and a name. At its end is the yellow mark or a count, never both, and nothing when
 * nothing waits; pointing at a row with neither shows when it last said something, and the pin. A row with one keeps
 * just that, so its name never gets shorter under the pointer: its time and Pin are in its right-click menu.
 */

/** The face on every row. Faces centre 28px from the window's edge. */
export const SIDE_FACE = 24;

/** The face on Classic's big rows. */
export const BIG_FACE = 40;

/** What pointing at a row says: its last words. */
export const rowTip = (line: string) => clip(line, 160);

/**
 * A row's end: the mark or the count, which never moves or hides. With neither, the time and the pin show while the
 * pointer is on the row.
 * onNeeds: the yellow mark goes straight to what waits (a task, a group's thread), where the row itself opens the chat.
 * A span, because the row is itself a button; the keyboard has ⌥⌘N for the same.
 */
export function RowEnd({ at, pinned, onPin, needs, onNeeds, fresh, marked }: { at?: number; pinned: boolean; onPin?: () => void; needs: boolean; onNeeds?: { title: string; go: () => void }; fresh: number; marked: boolean }) {
  const quiet = !needs && !fresh && !marked;
  return (
    <span className="prow-end">
      {quiet && at !== undefined && <span className="prow-when">{when(at)}</span>}
      {quiet && onPin && <RowPin pinned={pinned} onToggle={onPin} />}
      {needs ? (
        <span
          className={'row-mark' + (onNeeds ? ' go' : '')}
          data-own-press={onNeeds ? '' : undefined}
          data-tip={onNeeds ? `Needs you · ${clip(onNeeds.title, 60)}` : undefined}
          onClick={onNeeds && ((e) => {
            // The row under it must not open.
            e.preventDefault();
            e.stopPropagation();
            onNeeds.go();
          })}
        >
          <NeedMark />
        </span>
      ) : fresh > 0 ? (
        <span className="row-mark"><Badge n={fresh} /></span>
      ) : (
        marked && <span className="row-mark"><Badge n="New" /></span>
      )}
    </span>
  );
}

/**
 * What Classic's big rows have beside their face: the name, and under it the chat's last words on one soft line. Words
 * that run past the row fade out at its end, and only those get the tip with all of them (data-cut).
 */
export function RowWords({ name, says }: { name: ReactNode; says: string }) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const look = () => el.classList.toggle('long', el.scrollWidth > el.clientWidth);
    look();
    const size = new ResizeObserver(look);
    size.observe(el);
    return () => size.disconnect();
  }, [says]);
  return (
    <span className="prow-w">
      <span className="prow-n">{name}</span>
      {says && <span ref={line} className="prow-says" data-cut>{says}</span>}
    </span>
  );
}

/** Classic's quiet line for what it leaves out ("10 more", "4 Apps"). A press unfolds it right there. */
export function MoreRow({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="prow more" data-press data-list-item aria-expanded={open} onClick={onToggle}>
      <span className="prow-name">{label}</span>
    </button>
  );
}

/** The first line of a row's right-click menu: when it last said something, for the rows that don't show it themselves. */
export const rowWhen = (at?: number) => (at ? [{ head: lastMessage(at) }] : []);

/** A section's heading: its name and the fold. Folded, it says what waits inside. + adds to this section. */
export function SideHead({ section, folded, onFold, needs, fresh = 0, onAdd, addTip, addMenu, note }: {
  section: SideSection;
  folded?: boolean;
  onFold?: () => void;
  needs?: boolean;
  fresh?: number;
  onAdd?: (button: HTMLElement) => void;
  addTip?: string;
  /** + opens a menu, not a dialog straight away. */
  addMenu?: boolean;
  note?: ReactNode;
}) {
  const name = SIDE_LABEL[section];
  return (
    <div className="side-h" data-section={section} data-needs={needs ? name : undefined}>
      {onFold ? (
        <button type="button" className="side-h-fold" data-list-item aria-expanded={!folded} onClick={onFold}>
          <span>{name}</span>
          <Icon name={folded ? 'fwd' : 'chev'} size={12} sw={1.8} />
        </button>
      ) : (
        <span className="side-h-fold">{name}</span>
      )}
      {note}
      {needs ? <span className="row-mark"><NeedMark /></span> : fresh > 0 && <span className="row-mark"><Badge n={fresh} /></span>}
      {onAdd && (
        <button type="button" className="side-h-add" aria-label={addTip} aria-haspopup={addMenu ? 'menu' : undefined} data-tip={addTip} onClick={(e) => onAdd(e.currentTarget)}>
          <Icon name="plus" size={16} />
        </button>
      )}
    </div>
  );
}

/** The list fades out over this much at its end, so a row there counts as out of sight. */
const FADE = 14;

/** Where `x` sits in the list `el`, from the layout: rows slide to a new place, and mid-slide their box is still at the old one. */
function placeIn(el: HTMLElement, x: HTMLElement): number {
  let y = -el.offsetTop;
  for (let at: Element | null = x; at instanceof HTMLElement && at !== el.offsetParent; at = at.offsetParent) y += at.offsetTop;
  return y;
}

/**
 * The first thing that needs you below what is in view, named by a small pill that goes there: with everything in one
 * list, it could otherwise wait out of sight. It reads the list as drawn ([data-needs]), so it is never out of step.
 */
export function NeedsBelow({ list }: { list: RefObject<HTMLElement> }) {
  const [below, setBelow] = useState<string | null>(null);
  const find = (el: HTMLElement) => {
    const end = el.scrollTop + el.clientHeight - FADE;
    return [...el.querySelectorAll<HTMLElement>('[data-needs]')].find((x) => x.offsetHeight > 0 && placeIn(el, x) + x.offsetHeight / 2 > end);
  };
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const x = find(el);
      setBelow(x ? x.dataset.needs || '' : null);
    };
    const soon = () => void (frame ||= requestAnimationFrame(look));
    look();
    el.addEventListener('scroll', soon, { passive: true });
    const size = new ResizeObserver(soon);
    size.observe(el);
    const tree = new MutationObserver(soon);
    tree.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-needs'] });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', soon);
      size.disconnect();
      tree.disconnect();
    };
  }, [list]);
  if (!below) return null;
  return (
    <button
      type="button"
      className="needs-below"
      aria-label={`${below} needs you, further down`}
      onClick={() => list.current && find(list.current)?.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' })}
    >
      <NeedMark bare />
      <span>{below}</span>
      <Icon name="down" size={12} sw={1.8} />
    </button>
  );
}
