import { useEffect, useRef, useState } from 'react';
import { claudeCardState, claudeUpdateDot, type ClaudeCardState } from '../shared/types';
import { UpdateCard } from './claude-update-card';
import type { Ctx } from './App';
import { api } from './api';
import { Icon, useOutside } from './ui';
import { usePresence } from './motion';
import { keys } from './platform';

/** How long the card stays after an update worked. */
export const DONE_CLOSE_MS = 4000;

/**
 * The gear at the bottom of the sidebar. When a newer Claude Code is out (the background check, claude-update.ts),
 * it wears an 8px yellow dot and a click opens a small card above it instead of Settings: Update or Later.
 * Without the dot it opens Settings, as always. Decided 2026-11-22 (decisions.md, "How the owner learns about
 * Claude Code updates").
 */
export function ClaudeGear({ ctx, onSettings }: { ctx: Ctx; onSettings: () => void }) {
  const cc = ctx.snap.claudeCode;
  const dot = claudeUpdateDot(cc);
  // When the card opened (0: closed). Results from before it opened aren't its business.
  const [openedAt, setOpenedAt] = useState(0);
  const [asked, setAsked] = useState(false);
  const open = openedAt > 0;
  const close = () => {
    setOpenedAt(0);
    setAsked(false);
  };
  const ref = useOutside(open, close);
  let state = open ? claudeCardState(cc, openedAt) : null;
  // Update was pressed and the server hasn't said it's running yet.
  if (asked && state?.kind === 'offer') state = { kind: 'updating', latest: state.latest };
  // Keep the last state while the card fades out.
  const last = useRef<ClaudeCardState | null>(null);
  if (state) last.current = state;
  const [shown, leaving] = usePresence(open && !!state);
  const kind = state?.kind;
  useEffect(() => {
    if (kind !== 'done') return;
    const t = setTimeout(close, DONE_CLOSE_MS);
    return () => clearTimeout(t);
  }, [kind]);
  // Nothing left to say (updated from Settings, or a newer check says it's current): the card goes.
  useEffect(() => {
    if (open && !state) close();
  }, [open, state]);

  const update = () => {
    setAsked(true);
    // Progress and the outcome come through the snapshot, the same state Settings shows.
    void api('POST', '/api/accounts/claude-code/update').catch(() => undefined);
  };
  const later = (version: string) => {
    close();
    void ctx.run(() => api('POST', '/api/accounts/claude-code/update/later', { version }));
  };
  const s = state || last.current;
  return (
    <div className="gear-wrap" ref={ref}>
      <button
        className={'iconbtn side-gear' + (open ? ' open' : '')}
        aria-label={dot ? 'Settings, Claude Code update available' : 'Settings'}
        data-tip={open ? undefined : dot ? 'Claude Code update available' : `Settings  ${keys('⌘,')}`}
        aria-expanded={dot || open ? open : undefined}
        data-claude-update={dot ? 'dot' : undefined}
        onClick={() => (open ? close() : dot ? setOpenedAt(Date.now()) : onSettings())}
      >
        <Icon name="settings" />
        {dot && <span className="gear-dot" aria-hidden="true" />}
      </button>
      {shown && s && (
        <div className={'cc-pop' + (leaving ? ' leaving' : '')} role="dialog" aria-label="Claude Code update" data-cc-card={s.kind}>
          <UpdateCard s={s} onUpdate={update} onLater={later} onClose={close} onSettings={() => (close(), ctx.openSettings('models'))} />
        </div>
      )}
    </div>
  );
}
