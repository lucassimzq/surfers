import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Snapshot } from '../shared/types';
import { cardFresh, cardWhy, linkState, prAge, prRef, type PrCard, type PrCardAnswer, type PrCardError, type PrLinkState, type PrRef } from '../shared/pr-link';
import { api, getActiveRemote } from './api';
import { copyToast, onLinkMenu } from './menu';
import { Icon } from './ui';

/*
 * Pull request links in chats (owner's pick, 2026-12-23): an icon in front (green open, purple merged for good, grey
 * draft or closed), a card with the details when you point at it, a click that opens your browser, and Open in browser
 * and Copy link on right-click. Checks and reviews stay on the PRs pill, so a link only ever says these few things.
 */

/** Point at a link this long before its card opens, so passing over one doesn't. */
const REST_MS = 250;
/** Time to move from the link onto its card. */
const LEAVE_MS = 160;
const GAP = 8;

// What this window knows about linked pull requests: the tracked ones and the merged ones from the state, and cards.
let tracked = new Map<string, PrLinkState>();
let merged: ReadonlySet<string> = new Set();
const cards = new Map<string, { card: PrCard; at: number }>();
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
const tell = () => listeners.forEach((f) => f());

/** Takes the pull requests from a new state. Nothing (another account is opening) also forgets the cards. */
export function knowPrs(snap: Pick<Snapshot, 'prs' | 'settings'> | null) {
  const next = new Map<string, PrLinkState>();
  for (const r of snap?.prs || []) {
    const key = prRef(r.url)?.key;
    const s = linkState(r);
    if (key && s) next.set(key, s);
  }
  tracked = next;
  merged = new Set(snap?.settings?.mergedPrs);
  if (!snap) cards.clear();
  tell();
}

/** Another profile shows: the cards its own GitHub sign-in may read aren't these. */
export function forgetPrCards() {
  cards.clear();
  tell();
}

/** Merged wins whoever says it: it is final. Else what Surfers tracks, else the last card, else open. */
export function stateOf(key: string): PrLinkState {
  const t = tracked.get(key);
  const c = cards.get(key)?.card.state;
  if (merged.has(key) || t === 'merged' || c === 'merged') return 'merged';
  return t || c || 'open';
}

const LOOK: Record<PrLinkState, { icon: string; tone: string; word: string }> = {
  open: { icon: 'pr', tone: 'ready', word: 'Open' },
  draft: { icon: 'pr-draft', tone: 'quiet', word: 'Draft' },
  closed: { icon: 'pr-closed', tone: 'quiet', word: 'Closed' },
  merged: { icon: 'merged', tone: 'merged', word: 'Merged' },
};

export function PrLink({ href, to, onLink, children }: { href: string; to: PrRef; onLink?: (url: string, where: 'here' | 'external') => void; children: ReactNode }) {
  const state = useSyncExternalStore(subscribe, () => stateOf(to.key), () => stateOf(to.key));
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const later = (on: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(on), ms);
  };
  const close = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = () => {
    close();
    if (onLink) onLink(href, 'external');
    else window.open(href, '_blank', 'noopener,noreferrer');
  };
  const look = LOOK[state];
  // The icon never ends a line without the word it belongs to.
  const words = typeof children === 'string' ? children : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? (children[0] as string) : null;
  const cut = words ? words.search(/\s/) : -1;
  const icon = <Icon name={look.icon} size={14} />;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={'lnk-btn pr-link pr-' + look.tone}
        data-pr={to.key}
        aria-label={`${words || `Pull request ${to.number}`}, ${look.word.toLowerCase()} pull request`}
        onClick={go}
        onMouseEnter={() => later(true, REST_MS)}
        onMouseLeave={() => later(false, LEAVE_MS)}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && later(true, REST_MS)}
        onBlur={close}
        onContextMenu={(e) => {
          close();
          onLinkMenu(() => [
            { label: 'Open in browser', run: go },
            { label: 'Copy link', run: () => void copyToast(href, 'Link copied') },
          ])(e);
        }}
      >
        {words === null ? <>{icon}<u>{children}</u></> : cut < 0 ? <span className="pr-link-head">{icon}<u>{words}</u></span> : <><span className="pr-link-head">{icon}<u>{words.slice(0, cut)}</u></span><u>{words.slice(cut)}</u></>}
      </button>
      {open && createPortal(<Card to={to} href={href} anchor={anchor.current} onEnter={() => clearTimeout(timer.current)} onLeave={() => later(false, LEAVE_MS)} onClose={close} />, document.body)}
    </>
  );
}

/** Asks the server for a card and keeps it. Undefined when it came, else why it didn't. */
async function ask(to: PrRef, href: string): Promise<PrCardError | undefined> {
  const profile = getActiveRemote();
  let a: PrCardAnswer;
  try {
    a = await api<PrCardAnswer>('GET', '/api/pr-card?url=' + encodeURIComponent(href), undefined, { timeoutMs: 20_000 });
  } catch {
    return 'unreachable';
  }
  if (getActiveRemote() !== profile) return 'unreachable';
  if ('error' in a) return a.error;
  cards.set(to.key, { card: a.card, at: Date.now() - a.age });
  tell();
  return undefined;
}

function Card({ to, href, anchor, onEnter, onLeave, onClose }: { to: PrRef; href: string; anchor: HTMLElement | null; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const had = useSyncExternalStore(subscribe, () => cards.get(to.key), () => cards.get(to.key));
  const known = useSyncExternalStore(subscribe, () => tracked.get(to.key), () => tracked.get(to.key));
  const [error, setError] = useState<PrCardError>();
  const box = useRef<HTMLDivElement>(null);
  // Over 5 minutes old, or Surfers knows better by now: what it said last shows while it is asked again.
  const fresh = !!had && cardFresh(had.card, Date.now() - had.at, known);
  useEffect(() => {
    if (fresh) return;
    let live = true;
    void ask(to, href).then((e) => live && setError(e));
    return () => {
      live = false;
    };
    // Once per opening, and again only when the tracked state moves on.
  }, [to.key, known]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Only the card closes: not the panel or the dialog under it.
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  });
  // Under the link's first line, above it when there is no room; measured again as its words come in.
  useLayoutEffect(() => {
    const el = box.current;
    const r = anchor?.getClientRects()[0];
    if (!el || !r) return;
    const under = r.bottom + GAP;
    const top = under + el.offsetHeight <= window.innerHeight - GAP ? under : Math.max(GAP, r.top - GAP - el.offsetHeight);
    el.style.left = Math.round(Math.max(GAP, Math.min(r.left - GAP, window.innerWidth - el.offsetWidth - GAP))) + 'px';
    el.style.top = Math.round(top) + 'px';
  });
  return (
    <div ref={box} className="pr-card" role="tooltip" data-floating="" onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <PrCardBody to={to} card={had?.card} error={had ? undefined : error} />
    </div>
  );
}

/** What the card says: the details, bars while they are on their way, or why they can't be shown. */
export function PrCardBody({ to, card, error }: { to: PrRef; card?: PrCard; error?: PrCardError }) {
  const [noFace, setNoFace] = useState(false);
  const where = <span className="pr-card-repo">{to.owner}/{to.repo} #{to.number}</span>;
  if (error) return <><b>Couldn't load the details</b>{where}<p>{cardWhy(error, to.host)}</p></>;
  if (!card) {
    return (
      <>
        <span className="sr" role="status">Loading</span>
        <i className="pr-sk pr-sk-title" aria-hidden="true" />
        {where}
        <i className="pr-sk pr-sk-line" aria-hidden="true" />
        <i className="pr-sk pr-sk-badge" aria-hidden="true" />
      </>
    );
  }
  const look = LOOK[card.state];
  const counts = card.added !== undefined || card.files !== undefined;
  return (
    <>
      <b>{card.title}</b>
      {where}
      <span className="pr-card-by">
        {card.avatar && !noFace && <img src={card.avatar} alt="" width={18} height={18} referrerPolicy="no-referrer" onError={() => setNoFace(true)} />}
        <span>
          {[card.author, card.createdAt && prAge(card.createdAt)].filter(Boolean).join(' · ')}
          {counts && (card.author || card.createdAt) && ' · '}
          {card.added !== undefined && <><span className="pr-card-add">+{card.added}</span> <span className="pr-card-del">−{card.removed || 0}</span></>}
          {card.added !== undefined && card.files !== undefined && ' · '}
          {card.files !== undefined && (card.files === 1 ? '1 file' : `${card.files} files`)}
        </span>
      </span>
      <span className={'pr-card-badge pr-' + look.tone}><Icon name={look.icon} size={14} />{look.word}</span>
    </>
  );
}
