import { useEffect, useState, type ReactNode } from 'react';
import type { Ctx } from './App';
import { CaptainAvatar } from './avatar';
import { YOU_NAME } from './threads';
import { useAgents } from './agents';
import { SettingsGear } from './app-update';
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
 * Bottom left is you: your face and name, or the account you are in once there are several (AccountSwitcher), and
 * Settings. No plan usage here (owner, 2026-12-22): every crew member and job can run on another AI, so each chat's own
 * ring sits by its model name, and all plans are in Settings, Usage.
 */
export function SideDock({
  ctx,
  down,
  onSettings,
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
}) {
  const { view } = useAgents();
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
            <span className="me">
              <CaptainAvatar size={28} />
              <b>{YOU_NAME}</b>
            </span>
          ))}
        <SettingsGear ctx={ctx} onSettings={onSettings} />
      </div>
    </div>
  );
}
