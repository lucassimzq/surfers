import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { resetLabel } from '../shared/types';
import { useEscape } from './escape';
import { SavedSwitch } from './saved-switch';
import { Icon } from './ui';

/**
 * Settings' one row (owner's pick 2026-12-26, "A · Plain pages"): a short label on the left, its control on the right,
 * 48px tall. A line of help under the label only where the choice has a consequence; anything longer goes behind the
 * small i. Every page uses these, so labels and controls share the same two edges.
 */

/** The small i: its words in a box under it, until you press anywhere else. */
export function Info({ children, about }: { children: ReactNode; about?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useEscape(open, () => setOpen(false));
  useLayoutEffect(() => {
    if (!open || !btn.current || !box.current) return setAt(null);
    const r = btn.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = box.current;
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    const under = r.bottom + 4 + h <= window.innerHeight - 12;
    setAt({ left: Math.round(left), top: Math.round(under ? r.bottom + 4 : r.top - 4 - h) });
  }, [open, children]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !btn.current?.contains(e.target as Node) && !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('scroll', away, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('scroll', away, true);
    };
  }, [open]);
  return (
    <>
      <button ref={btn} type="button" className="iconbtn sr-i" aria-label={about ? `About ${about}` : 'More about this'} aria-expanded={open} onClick={(e) => (e.preventDefault(), e.stopPropagation(), setOpen(!open))}>
        <Icon name="info" size={14} />
      </button>
      {open && createPortal(<div ref={box} className="sr-pop" role="note" style={at || { left: 0, top: 0, visibility: 'hidden' }}>{children}</div>, document.body)}
    </>
  );
}

/** A row's words. warn: a consequence worth reading before you flip it. */
export function RowName({ title, help, info, warn }: { title: ReactNode; help?: ReactNode; info?: ReactNode; warn?: boolean }) {
  return (
    <span className="frow-name sr-name">
      <span className="sr-t"><b>{title}</b>{info && <Info about={typeof title === 'string' ? title : undefined}>{info}</Info>}</span>
      {help && <span className={warn ? 'sr-warn' : undefined}>{help}</span>}
    </span>
  );
}

type Words = { title: string; help?: ReactNode; info?: ReactNode; warn?: boolean };

export function SetRow({ children, lead, ...w }: Words & { children?: ReactNode; lead?: ReactNode }) {
  return <div className="grow">{lead}<RowName {...w} />{children}</div>;
}

/** The whole row flips it. */
export function SwitchRow({ on, onSet, ...w }: Words & { on: boolean; onSet: (v: boolean) => Promise<boolean> }) {
  return (
    <label className="grow sr-switch">
      <RowName {...w} />
      <SavedSwitch label={w.title} on={on} onSet={onSet} />
    </label>
  );
}

export function PickRow({ value, options, onPick, ...w }: Words & { value: string; options: { id: string; label: string }[]; onPick: (id: string) => void }) {
  return (
    <div className="grow">
      <RowName {...w} />
      <span className="selectwrap">
        <select className="select small" aria-label={w.title} value={value} onChange={(e) => onPick(e.target.value)}>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
        <Icon name="chev" size={12} sw={1.6} />
      </span>
    </div>
  );
}

/** A group's heading, with its i when the whole group needs a word. */
export function Cap({ children, info, right }: { children: ReactNode; info?: ReactNode; right?: ReactNode }) {
  return (
    <div className="gcap sr-cap">
      <span className="sr-t">{children}{info && <Info>{info}</Info>}</span>
      {right}
    </div>
  );
}

export const ago = (at: number, now: number) => {
  const m = Math.round((now - at) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : resetLabel(at, now);
};
