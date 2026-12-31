import { useEffect, useState, type ReactNode } from 'react';
import type { Ctx } from './App';
import { CaptainAvatar } from './avatar';
import { YOU_NAME } from './threads';
import { useAgents } from './agents';
import { useUpdatedNote } from './app-update';
import { Icon } from './ui';
import { keys as shortcut } from './platform';
import { SIDE_FACE } from './side-list';
import { useRestartGuard } from './restart';
import { UpdateCard } from './update-card';

/**
 * A lost connection shows whatever else the dock says (it used to hide behind running work), after a moment so a blink
 * of the stream says nothing. alone: the sidebar is closed, so it floats by itself under the sidebar's button.
 */
export function ConnLost({ down, alone }: { down: boolean; alone?: boolean }) {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!down) return setLost(false);
    const t = window.setTimeout(() => setLost(true), 1200);
    return () => window.clearTimeout(t);
  }, [down]);
  if (!lost) return null;
  return (
    <div className={'side-status conn-lost' + (alone ? ' alone' : '')} role="status" data-conn-lost data-tip="Surfers lost its background server. What you see may be out of date until it is back.">
      <span className="dot" aria-hidden="true" />
      <span className="conn-lost-t">Reconnecting…</span>
    </div>
  );
}

/**
 * The sidebar's foot (owner's pick 2026-12-28, after the iPhone's): you at the left, then Search and New. You is your
 * face and name, a click from Settings; with several accounts it is the one you are in, and its menu has the others and
 * Settings (AccountSwitcher). No plan usage here (owner, 2026-12-22): every crew member and job can run on another AI,
 * so each chat's own ring sits by its model name, and all plans are in Settings, Usage.
 */
export function SideDock({
  ctx,
  down,
  onSettings,
  onSearch,
  onNew,
  off,
  account,
  top,
}: {
  ctx: Ctx;
  /** Shown above the dock's own row: the setup ring (setup.tsx). */
  top?: ReactNode;
  /** The account switcher, once there is more than one account. */
  account?: ReactNode;
  down: boolean;
  onSettings: () => void;
  onSearch: () => void;
  /** Opens the New menu from its button. */
  onNew: (button: HTMLElement) => void;
  /** Another account that isn't live yet: nothing to search or add to. */
  off?: boolean;
}) {
  const { view } = useAgents();
  // About this computer's own app, not the one of another account you look at.
  useUpdatedNote(ctx.remoteAccount ? undefined : ctx.snap.appUpdate);
  useRestartGuard(ctx.remoteAccount ? undefined : ctx.snap.appUpdate);
  const none = !!view && !view.agents.some((a) => a.ready);
  const connect = (
    <button className="side-status need" onClick={() => ctx.openSettings('models')} data-connect-ai>
      <span className="dot" aria-hidden="true" />
      <span style={{ flex: 1 }}>Connect an AI</span>
    </button>
  );
  return (
    <div className="side-dock">
      {top}
      <ConnLost down={down} />
      <UpdateCard ctx={ctx} />
      {none && account && connect}
      <div className="side-foot-wrap">
        {account ||
          (none ? (
            connect
          ) : (
            <button type="button" className="me-btn" aria-label={`${YOU_NAME}, open Settings`} data-tip={`Settings  ${shortcut('⌘,')}`} data-open-settings onClick={onSettings}>
              <CaptainAvatar size={SIDE_FACE} />
              <span className="me-t"><b>{YOU_NAME}</b></span>
            </button>
          ))}
        <button type="button" className="iconbtn" aria-label="Search" data-tip={`Search  ${shortcut('⌘K')}`} disabled={off} onClick={onSearch}>
          <Icon name="search" />
        </button>
        <button type="button" className="iconbtn" aria-label="New" aria-haspopup="menu" data-tip="New" disabled={off} onClick={(e) => onNew(e.currentTarget)}>
          <Icon name="plus" />
        </button>
      </div>
    </div>
  );
}
