import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentId } from '../shared/types';
import type { UpdateCard as Card, UpdateItemId } from '../shared/updates';
import type { Ctx } from './App';
import { AgentMark } from './agents';
import { api } from './api';
import { LogoMark } from './avatar';
import { useEscape } from './escape';
import { withUndo } from './menu';
import { beforeRestart } from './restart';
import { Icon, NeedMark } from './ui';

/**
 * The update card (owner's pick 2026-12-24): above your name, for the AI tools and Surfers itself. The server writes its
 * words (shared/updates.ts); this draws them. With the sidebar closed it is a small button beside the sidebar's own.
 */

type Act = 'install' | 'anyway' | 'later' | 'close';

function useUpdateActs(ctx: Ctx) {
  const [busy, setBusy] = useState<Act | null>(null);
  return {
    busy,
    go: async (act: Act) => {
      if (busy) return;
      setBusy(act);
      if ((act === 'install' || act === 'anyway') && ctx.snap.updateCard?.icon === 'surfers') await beforeRestart();
      const ok = await ctx.run(() => (act === 'anyway' ? api('POST', '/api/updates/install', { anyway: true }) : api('POST', '/api/updates/' + act)));
      setBusy(null);
      if (ok && act === 'later') withUndo('Put off. It’s still in Settings', { undo: () => ctx.run(() => api('POST', '/api/updates/undo-later')) });
    },
  };
}
type Acts = ReturnType<typeof useUpdateActs>;

function Mark({ id }: { id: UpdateItemId }) {
  return <span className="up-ic" aria-hidden="true">{id === 'surfers' ? <LogoMark size={18} /> : <AgentMark id={id} />}</span>;
}

function Lead({ c }: { c: Card }) {
  if (c.tone === 'need') return <NeedMark bare />;
  if (c.tone === 'ok') return <span className="up-ok" aria-hidden="true"><Icon name="check" size={16} sw={1.8} /></span>;
  return c.icon ? <Mark id={c.icon} /> : null;
}

function Body({ c, acts }: { c: Card; acts: Acts }) {
  return (
    <>
      <h4 className={'up-t' + (c.tone === 'bad' ? ' bad' : '')}><Lead c={c} /><span>{c.title}</span></h4>
      {c.note && <p className="up-n">{c.note}</p>}
      {c.items && (
        <ul className="up-list">
          {c.items.map((x) => (
            <li key={x.id}>
              <Mark id={x.id} />
              <span><b>{x.name} {x.version}</b>{x.notes && <span>{x.notes}</span>}</span>
              {x.state === 'done' ? <span className="up-ok" aria-label="Updated"><Icon name="check" size={14} sw={1.8} /></span> : x.state === 'now' ? <span className="btn-spin up-now" aria-label="Updating" /> : null}
            </li>
          ))}
        </ul>
      )}
      {c.sub && <p className="up-s">{c.sub}</p>}
      {c.kind === 'updating' && <span className="cc-bar" role="progressbar" aria-label={c.title} aria-valuenow={c.progress}>{c.progress === undefined ? <i /> : <b style={{ width: c.progress + '%' }} />}</span>}
      {(c.act || c.alt || c.later || c.close) && (
        <div className="up-act">
          {c.later && <button type="button" className="btn small quiet" disabled={!!acts.busy} onClick={() => void acts.go('later')}>Later</button>}
          {c.close && <button type="button" className="btn small quiet" disabled={!!acts.busy} onClick={() => void acts.go('close')}>{c.close}</button>}
          {c.alt && <button type="button" className="btn small quiet" disabled={!!acts.busy} onClick={() => void acts.go('anyway')}>{c.alt}</button>}
          {c.act && <button type="button" className="btn small" disabled={!!acts.busy} onClick={() => void acts.go('install')} data-update-go>{acts.busy === 'install' && c.act === 'Restart now' ? 'Restarting…' : c.act}</button>}
        </div>
      )}
    </>
  );
}

/** In the sidebar, above your name. */
export function UpdateCard({ ctx }: { ctx: Ctx }) {
  const c = ctx.snap.updateCard;
  const acts = useUpdateActs(ctx);
  if (!c) return null;
  return <section className="up-card" role="status" aria-label="Updates" data-update-card={c.kind}><Body c={c} acts={acts} /></section>;
}

/** With the sidebar closed: one click updates, the arrow shows the card. Headers on the left start after it (--up-w). */
export function UpdateButton({ ctx }: { ctx: Ctx }) {
  const c = ctx.snap.updateCard;
  const acts = useUpdateActs(ctx);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const short = c?.short;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!box.current) return;
    root.style.setProperty('--up-w', Math.ceil(box.current.offsetWidth) + 8 + 'px');
    return () => void root.style.removeProperty('--up-w');
  }, [short, c?.kind]);
  useEscape(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !(e.target as Element).closest?.('.up-mini, .up-pop') && setOpen(false);
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [open]);
  // A failure says why at once, and a question shows its answers: their few words alone don't.
  useEffect(() => {
    if (c?.kind === 'failed' || c?.kind === 'ask') setOpen(true);
    if (!c) setOpen(false);
  }, [c?.kind]);
  if (!c) return null;
  const lead = c.kind === 'updating' || c.kind === 'waiting' || c.kind === 'finishing' ? <span className="btn-spin" /> : c.tone === 'ok' ? <Icon name="check" size={14} sw={1.8} /> : c.tone === 'need' ? <NeedMark bare /> : null;
  return (
    <>
      <div ref={box} className={'up-mini' + (c.tone === 'need' ? ' need' : c.act && c.tone !== 'bad' ? '' : ' soft') + (c.tone === 'bad' ? ' bad' : '')} data-update-button={c.kind}>
        <button type="button" disabled={!!acts.busy} onClick={() => (c.act && c.kind !== 'ask' ? (setOpen(false), void acts.go('install')) : setOpen(!open))}>{lead}{c.short}</button>
        <button type="button" className="up-more" aria-label="What’s new" aria-expanded={open} data-tip={open ? undefined : 'What’s new'} onClick={() => setOpen(!open)}><Icon name="chev" size={12} /></button>
      </div>
      {open && <section className="up-pop" aria-label="Updates"><Body c={c} acts={acts} /></section>}
    </>
  );
}

/** Over the message box of a chat whose AI can't run until it's updated. */
export function UpdateStrip({ ctx, agent }: { ctx: Ctx; agent: AgentId }) {
  const c = ctx.snap.updateCard;
  const acts = useUpdateActs(ctx);
  if (c?.tone !== 'need' || c.agent !== agent) return null;
  return (
    <div className="composer-limit" role="status" data-update-strip={agent}>
      <span className="up-t"><NeedMark bare /><span>{c.title}</span></span>
      <button type="button" className="btn small" disabled={!!acts.busy} onClick={() => void acts.go('install')}>Update</button>
    </div>
  );
}
