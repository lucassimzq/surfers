/**
 * Remote Surfers accounts on desktop: sign in to another account (e.g. Personal) with email + 6-digit OTP,
 * switch between local and remote accounts in the sidebar (⌃⌘1 / ⌃⌘2), see connection status, and manage
 * remote accounts in Settings. Nothing personal is stored on disk here; all work runs on the remote host computer.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { RelayView, RemoteAccountView } from '../shared/types';
import { localApi } from './api';
import { backdropRef } from './backdrop';
import { useEscape } from './escape';
import { confirmFirst, openMenu, toast, toastError } from './menu';
import { usePresence } from './motion';
import { MAC, isMac } from './platform';
import { WaitSteps } from './sign-in';
import { Icon, useOutside, when } from './ui';

export function useRemoteAccounts() {
  const [accounts, setAccounts] = useState<RemoteAccountView[]>([]);
  const refresh = useCallback(
    () =>
      localApi<{ accounts: RemoteAccountView[] }>('GET', '/api/remote-accounts')
        .then((r) => setAccounts(Array.isArray(r?.accounts) ? r.accounts : []))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    void refresh();
    window.addEventListener('surfers-remote-accounts', refresh);
    const t = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('surfers-remote-accounts', refresh);
      clearInterval(t);
    };
  }, [refresh]);
  return [accounts, refresh] as const;
}

/** Opens the "Add remote account" email + OTP dialog from anywhere (switcher popover, Settings → Account). */
export function openAddRemoteAccount() {
  window.dispatchEvent(new CustomEvent('surfers-add-remote'));
}

function initialOf(name: string): string {
  const s = name.trim();
  return (s[0] || 'A').toUpperCase();
}

function lastSeenLabel(ts: number | null): string {
  if (!ts) return 'Offline';
  if (Date.now() - ts < 90_000) return 'Last seen just now';
  const w = when(ts);
  return /^\d/.test(w) ? 'Last seen ' + w : 'Last seen ' + w.toLowerCase();
}

function switchKey(index: number): string {
  return isMac ? `⌃⌘${index}` : `Ctrl+Alt+${index}`;
}

/** Monogram circle using SVG text centred on its exact midpoint. */
function AccountTile({ letter, remote, offline, lg }: { letter: string; remote?: boolean; offline?: boolean; lg?: boolean }) {
  return (
    <span
      className={'ra-tile' + (lg ? ' lg' : '') + (offline ? ' off' : remote ? ' rem' : '')}
      aria-hidden="true"
      data-icheck-skip
    >
      {letter}
    </span>
  );
}

/**
 * Compact account switcher pill in the sidebar's top bar. Hidden when no remote accounts are connected,
 * so single-account users never see extra chrome.
 */
export function AccountSwitcher({
  accounts,
  activeId,
  localLabel,
  localNeeds,
  localWorking,
  collapsed,
  onPick,
}: {
  accounts: RemoteAccountView[];
  activeId: string | null;
  localLabel: string;
  localNeeds: number;
  localWorking: number;
  collapsed: boolean;
  onPick: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [shown, leaving] = usePresence(open);
  const wrapRef = useOutside(open, () => setOpen(false));
  useEscape(open, () => {
    setOpen(false);
    return true;
  });

  // Global ⌃⌘1 (local) and ⌃⌘2..⌃⌘9 (remote accounts) keyboard shortcuts.
  useEffect(() => {
    if (!accounts.length) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.ctrlKey && e.metaKey && !e.altKey && !e.shiftKey : e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey;
      if (!mod) return;
      const digit = Number(e.key);
      if (digit < 1 || digit > 9) return;
      if (digit === 1) {
        e.preventDefault();
        setOpen(false);
        onPick(null);
      } else {
        const target = accounts[digit - 2];
        if (!target) return;
        e.preventDefault();
        setOpen(false);
        onPick(target.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accounts, onPick]);

  if (!accounts.length) return null;

  const active = activeId ? accounts.find((a) => a.id === activeId) || null : null;
  const label = active ? active.label : localLabel;
  const activeOffline = !!active && !active.host?.online;

  // Yellow dot ONLY when an *inactive* account has something waiting on you (yellow = needs you).
  const otherNeeds = active
    ? localNeeds > 0 || accounts.some((a) => a.id !== active.id && (a.summary?.needs || 0) > 0)
    : accounts.some((a) => (a.summary?.needs || 0) > 0);

  const localSub = localNeeds
    ? `This ${MAC} · ${localNeeds} needs you`
    : localWorking
      ? `This ${MAC} · ${localWorking} working`
      : `This ${MAC}`;

  return (
    <div className="ra-sw-wrap" ref={wrapRef} data-tauri-drag-region="false">
      {collapsed ? (
        <button
          type="button"
          className="ra-rail-btn"
          aria-expanded={open}
          aria-label={`Switch account: ${label}`}
          data-tip={`${label} · Switch account`}
          data-account-switcher
          onClick={() => setOpen((v) => !v)}
        >
          <AccountTile letter={initialOf(label)} remote={!!active} offline={activeOffline} />
          {otherNeeds && <span className="ra-rail-dot" aria-label="Another account needs you" />}
        </button>
      ) : (
        <button
          type="button"
          className={'ra-pill' + (open ? ' open' : '')}
          aria-expanded={open}
          aria-label={`Account: ${label}`}
          data-account-switcher
          onClick={() => setOpen((v) => !v)}
        >
          <AccountTile letter={initialOf(label)} remote={!!active} offline={activeOffline} />
          <span className="ra-pill-name">{label}</span>
          {otherNeeds && <span className="ra-ydot" aria-label="Another account needs you" />}
          <Icon name="chev" size={12} />
        </button>
      )}

      {shown && (
        <div className={'ra-pop' + (leaving ? ' leaving' : '')} role="menu" aria-label="Switch account" data-account-menu>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!active}
            className="ra-pop-row"
            data-switch-account="local"
            onClick={() => {
              setOpen(false);
              onPick(null);
            }}
          >
            <AccountTile letter={initialOf(localLabel)} lg />
            <span className="ra-pop-m">
              <b>{localLabel}</b>
              <small>{localSub}</small>
            </span>
            {localNeeds > 0 && active && <span className="ra-ydot" aria-label={`${localNeeds} needs you`} />}
            {!active ? <Icon name="check" size={15} /> : <kbd>{switchKey(1)}</kbd>}
          </button>

          {accounts.map((a, idx) => {
            const isCur = active?.id === a.id;
            const online = !!a.host?.online;
            const needs = a.summary?.needs || 0;
            const working = a.summary?.working || 0;
            const hostName = a.host?.name || (a.waiting ? 'Waiting for approval' : 'No computer online');
            const sub = a.waiting
              ? `Confirm ${a.waiting.number} on another device`
              : online
                ? needs
                  ? `${hostName} · ${needs} needs you`
                  : working
                    ? `${hostName} · ${working} working`
                    : `${hostName} · Live`
                : `${hostName} · ${lastSeenLabel(a.host?.lastSeenAt ?? null)}`;
            return (
              <button
                key={a.id}
                type="button"
                role="menuitemradio"
                aria-checked={isCur}
                className="ra-pop-row"
                data-switch-account={a.id}
                onClick={() => {
                  setOpen(false);
                  onPick(a.id);
                }}
              >
                <AccountTile letter={initialOf(a.label)} remote offline={!online} lg />
                <span className="ra-pop-m">
                  <b>{a.label}</b>
                  <small>
                    <span className={online ? 'ra-gdot' : 'ra-offdot'} aria-hidden="true" />
                    <span>{sub}</span>
                  </small>
                </span>
                {needs > 0 && !isCur && <span className="ra-ydot" aria-label={`${needs} needs you`} />}
                {isCur ? <Icon name="check" size={15} /> : idx < 8 ? <kbd>{switchKey(idx + 2)}</kbd> : null}
              </button>
            );
          })}

          <hr />
          <button
            type="button"
            role="menuitem"
            className="ra-pop-row ra-pop-add"
            data-add-remote-account
            onClick={() => {
              setOpen(false);
              openAddRemoteAccount();
            }}
          >
            <span className="ra-pop-ic"><Icon name="plus" size={15} /></span>
            <span>Add remote account…</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Quiet strip above the bottom-left dock when viewing a remote account, showing which computer is running it. */
export function RemoteFooterStrip({
  account,
  onPickHost,
}: {
  account: RemoteAccountView;
  onPickHost: (hostId: string) => void;
}) {
  const online = !!account.host?.online;
  const hostName = account.host?.name || (account.waiting ? 'Waiting for approval' : 'Remote computer');
  const statusText = account.waiting
    ? `Code ${account.waiting.number}`
    : online
      ? 'Remote · Live'
      : lastSeenLabel(account.host?.lastSeenAt ?? null);
  const canPick = account.hosts.length > 1;
  return (
    <div
      className={'ra-strip' + (canPick ? ' clickable' : '')}
      role={canPick ? 'button' : 'status'}
      tabIndex={canPick ? 0 : undefined}
      data-remote-strip
      data-tip={`Chats, files and AI usage run on ${hostName}. Nothing personal is saved on this ${MAC}.`}
      onClick={(e) => {
        if (!canPick) return;
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(
          r.left,
          r.top - 8,
          account.hosts.map((h) => ({
            label: `${h.name}${h.online ? ' · Online' : ' · Offline'}`,
            run: () => onPickHost(h.id),
          })),
          e.currentTarget,
        );
      }}
    >
      <span className={online ? 'ra-gdot' : 'ra-offdot'} aria-hidden="true" />
      <b className="ra-strip-name">{hostName}</b>
      <span className="ra-strip-sub">{statusText}</span>
    </div>
  );
}

/** Shown in the main pane when switched to a remote account whose host computer is asleep, offline, or waiting approval. */
export function RemoteOfflineScreen({
  account,
  localLabel,
  onRetry,
  onBackLocal,
}: {
  account: RemoteAccountView;
  localLabel: string;
  onRetry: () => void;
  onBackLocal: () => void;
}) {
  const [waitError, setWaitError] = useState('');
  if (account.waiting) {
    return (
      <main className="main ra-offline" data-remote-state="waiting">
        <WaitSteps
          key={account.id}
          waiting={account.waiting}
          email={account.account?.email}
          error={waitError}
          start={() =>
            localApi('POST', `/api/remote-accounts/${account.id}/wait`).then(
              () => (setWaitError(''), true),
              (e: Error) => (setWaitError(e.message || 'Something went wrong. Try again.'), false),
            )
          }
          ask={
            <>
              <h1>Allow this {MAC}</h1>
              <p className="muted au-lede">Open Surfers on your other computer or iPhone signed in to <b>{account.label}</b>, check that the number matches, and press Allow.</p>
            </>
          }
          leave={<button type="button" className="linkbtn inline" onClick={onBackLocal}>Back to {localLabel}</button>}
        />
      </main>
    );
  }
  if (account.refused) {
    return (
      <main className="main ra-offline" data-remote-state="refused">
        <div className="ra-offline-box">
          <div className="ra-offline-ic"><Icon name="wifi-off" size={22} /></div>
          <h2>{account.refused === 'denied' ? 'Access wasn’t allowed' : 'Approval timed out'}</h2>
          <p>{account.refused === 'denied' ? 'Another device declined this computer. Disconnect and sign in again to retry.' : "Nobody answered in time. Disconnect and sign in again to retry. If you don't have your other device, you can get in without it."}</p>
          <div className="ra-offline-acts">
            <button type="button" className="btn small" onClick={onBackLocal}>Back to {localLabel}</button>
          </div>
        </div>
      </main>
    );
  }
  const hostName = account.host?.name || `${account.label} computer`;
  return (
    <main className="main ra-offline" data-remote-state="offline">
      <div className="ra-offline-box">
        <div className="ra-offline-ic"><Icon name="wifi-off" size={22} /></div>
        <h2>{account.hosts.length ? `${hostName} is offline` : `No online computer on ${account.label}`}</h2>
        <p>
          {account.hosts.length
            ? 'It’s asleep or Surfers is closed there. Everything reconnects automatically as soon as it wakes.'
            : `Open Surfers on your ${account.label} computer so this ${MAC} can connect to it.`}
        </p>
        <div className="ra-offline-acts">
          <button type="button" className="btn small" onClick={onRetry}>Try again</button>
          <button type="button" className="btn small quiet" onClick={onBackLocal}>Back to {localLabel}</button>
        </div>
      </div>
    </main>
  );
}

/** Email + 6-digit OTP dialog to connect a remote Surfers account (no personal laptop needed nearby). */
export function AddRemoteAccountDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (account: RemoteAccountView) => void;
}) {
  useEscape(true, onClose);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [label, setLabel] = useState('Personal');
  const [mute, setMute] = useState(true);
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [testCode, setTestCode] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resent, setResent] = useState(false);
  const boxRefs = useRef<(HTMLInputElement | null)[]>([]);

  const codeStr = digits.join('');

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault();
    const addr = email.trim();
    if (!addr) return setError('Enter your email address.');
    setBusy(true);
    setError('');
    try {
      const r = await localApi<{ sent: true; testCode?: string }>('POST', '/api/remote-accounts/email/start', { email: addr });
      setTestCode(r.testCode);
      setStep('code');
      setDigits(['', '', '', '', '', '']);
      setTimeout(() => boxRefs.current[0]?.focus(), 30);
    } catch (err) {
      setError((err as Error).message || 'Could not send sign-in code.');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await localApi<{ sent: true; testCode?: string }>('POST', '/api/remote-accounts/email/start', { email: email.trim() });
      setTestCode(r.testCode);
      setResent(true);
      setTimeout(() => setResent(false), 5000);
    } catch (err) {
      setError((err as Error).message || 'Could not send another code.');
    } finally {
      setBusy(false);
    }
  };

  const verify = async (overrideCode?: string) => {
    const code = (overrideCode ?? codeStr).replace(/\D/g, '');
    if (code.length !== 6) return setError('Enter all 6 digits from your email.');
    setBusy(true);
    setError('');
    try {
      const added = await localApi<RemoteAccountView>('POST', '/api/remote-accounts/email/verify', {
        email: email.trim(),
        code,
        label: label.trim() || 'Personal',
        muteNotifications: mute,
      });
      toast(`Connected ${added.label}`);
      onAdded(added);
    } catch (err) {
      setError((err as Error).message || 'That code didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const onDigit = (idx: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    if (!clean) {
      const next = [...digits];
      next[idx] = '';
      setDigits(next);
      return;
    }
    if (clean.length > 1) {
      const next = [...digits];
      for (let i = 0; i < 6 && idx + i < 6; i++) next[idx + i] = clean[i] || next[idx + i];
      setDigits(next);
      const focusIdx = Math.min(5, idx + clean.length);
      boxRefs.current[focusIdx]?.focus();
      if (next.every((d) => d)) void verify(next.join(''));
      return;
    }
    const next = [...digits];
    next[idx] = clean[0];
    setDigits(next);
    if (idx < 5) boxRefs.current[idx + 1]?.focus();
    else if (next.every((d) => d)) void verify(next.join(''));
  };

  return (
    <div ref={backdropRef} className="backdrop ra-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog ra-dlg" role="dialog" aria-modal="true" aria-label="Add a remote account" data-add-remote-dialog>
        <div className="ra-dlg-head">
          <h2>Add a remote account</h2>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <p className="ra-dlg-sub">
          Sign in with your other account’s email and a 6-digit code. All crew, files and AI usage stay on that computer—nothing personal is saved here.
        </p>

        {step === 'email' ? (
          <form onSubmit={sendCode}>
            <div className="ra-field">
              <label htmlFor="ra-email">Email address</label>
              <input
                id="ra-email"
                type="email"
                autoFocus
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="ra-field">
              <label htmlFor="ra-label">Account label</label>
              <input
                id="ra-label"
                type="text"
                maxLength={32}
                placeholder="Personal"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <label className="ra-mute-row">
              <input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} />
              <span>
                <b>Mute desktop notifications on this {MAC}</b>
                <small>Shows only a quiet dot in the switcher so personal alerts never pop up while sharing your screen.</small>
              </span>
            </label>
            {error && <p className="au-err" role="alert">{error}</p>}
            <div className="ra-dlg-foot">
              <span className="faint" style={{ fontSize: 12 }}>Works even if you signed up with Google</span>
              <div className="ra-dlg-acts">
                <button type="button" className="btn small quiet" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn small" disabled={busy || !email.trim()}>
                  {busy ? 'Sending…' : 'Send code'}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <form onSubmit={(e) => (e.preventDefault(), void verify())}>
            <div className="ra-field">
              <label>6-digit code sent to {email.trim()}</label>
              <div className="ra-otp-row" role="group" aria-label="6-digit sign-in code">
                {digits.map((d, idx) => (
                  <input
                    key={idx}
                    ref={(el) => {
                      boxRefs.current[idx] = el;
                    }}
                    className="ra-otp-box"
                    type="text"
                    inputMode="numeric"
                    autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                    maxLength={6}
                    aria-label={`Digit ${idx + 1}`}
                    value={d}
                    onChange={(e) => onDigit(idx, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Backspace' && !digits[idx] && idx > 0) boxRefs.current[idx - 1]?.focus();
                    }}
                  />
                ))}
              </div>
              <div className="ra-otp-meta">
                <span>
                  {testCode ? `Test code: ${testCode}` : resent ? 'Sent a new code' : 'Expires in 10 min'}
                </span>
                <span className="ra-otp-links">
                  <button type="button" className="linkbtn inline" disabled={busy} onClick={() => void resend()}>Send again</button>
                  {' · '}
                  <button type="button" className="linkbtn inline" onClick={() => (setStep('email'), setError(''))}>Change email</button>
                </span>
              </div>
            </div>
            <div className="ra-field">
              <label htmlFor="ra-label-2">Account label</label>
              <input
                id="ra-label-2"
                type="text"
                maxLength={32}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            {error && <p className="au-err" role="alert">{error}</p>}
            <div className="ra-dlg-foot">
              <div className="ra-dlg-acts" style={{ marginLeft: 'auto' }}>
                <button type="button" className="btn small quiet" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn small" disabled={busy || codeStr.length !== 6}>
                  {busy ? 'Connecting…' : `Connect ${label.trim() || 'Personal'}`}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/** Settings → Account (on local computer): list of connected remote accounts + "Add remote account" button. */
export function RemoteAccountsSection({ onOpenAccount }: { onOpenAccount?: (id: string) => void }) {
  const [accounts, refresh] = useRemoteAccounts();
  const disconnect = (a: RemoteAccountView) => {
    confirmFirst({
      title: `Disconnect ${a.label}?`,
      body: <>This {MAC} will sign out of {a.label} and forget its viewer key. Nothing on your {a.label} computer is affected.</>,
      action: 'Disconnect',
      done: `Disconnected ${a.label}`,
      run: () => localApi('DELETE', `/api/remote-accounts/${a.id}`).then(() => refresh()),
    });
  };
  return (
    <div style={{ marginTop: 22 }} data-remote-accounts-settings>
      <div className="gcap">
        <span>Other accounts on this {MAC}</span>
        <span>Runs on your other computer</span>
      </div>
      <div className="group">
        {accounts.map((a) => {
          const online = !!a.host?.online;
          const hostName = a.host?.name || (a.waiting ? 'Waiting for approval' : 'No host online');
          return (
            <div key={a.id} className="grow dv-row" data-remote-row={a.label}>
              <AccountTile letter={initialOf(a.label)} remote offline={!online} lg />
              <span className="frow-name dv-text">
                <b>{a.label}{a.account?.email ? <span className="faint" style={{ fontWeight: 400, marginLeft: 6 }}>{a.account.email}</span> : null}</b>
                <span>
                  {online ? <><span className="dv-on" aria-hidden="true" />{hostName} · Live</> : `${hostName} · ${lastSeenLabel(a.host?.lastSeenAt ?? null)}`}
                  {a.muteNotifications ? ' · Notifications muted' : ''}
                </span>
              </span>
              {onOpenAccount && <button type="button" className="btn small quiet" onClick={() => onOpenAccount(a.id)}>Switch</button>}
              <button type="button" className="btn small quiet" onClick={() => disconnect(a)}>Disconnect</button>
            </div>
          );
        })}
        <div className="grow dv-row">
          <span className="frow-name dv-text">
            <b>{accounts.length ? 'Connect another account' : 'Use your Personal account here'}</b>
            <span>Sign in with email + 6-digit code. Chats, files and AI usage stay on your other computer.</span>
          </span>
          <button type="button" className="btn small" onClick={openAddRemoteAccount} data-add-remote-btn>Add remote account</button>
        </div>
      </div>
    </div>
  );
}

/** Settings → Account while viewing a remote account: manage label, mute, host selection, or disconnect. */
export function RemoteAccountDetail({
  account,
  onBackLocal,
}: {
  account: RemoteAccountView;
  onBackLocal: () => void;
}) {
  const [label, setLabel] = useState(account.label);
  useEffect(() => setLabel(account.label), [account.label]);

  const saveLabel = async () => {
    const clean = label.trim();
    if (!clean || clean === account.label) return;
    try {
      await localApi('PATCH', `/api/remote-accounts/${account.id}`, { label: clean });
      toast('Saved label');
    } catch (e) {
      toastError((e as Error).message);
    }
  };

  const toggleMute = async (mute: boolean) => {
    try {
      await localApi('PATCH', `/api/remote-accounts/${account.id}`, { muteNotifications: mute });
    } catch (e) {
      toastError((e as Error).message);
    }
  };

  const disconnect = () => {
    confirmFirst({
      title: `Disconnect ${account.label}?`,
      body: <>This {MAC} will sign out of {account.label} and switch back to your local account. Nothing on your remote computer is changed.</>,
      action: 'Disconnect',
      done: `Disconnected ${account.label}`,
      run: async () => {
        await localApi('DELETE', `/api/remote-accounts/${account.id}`);
        onBackLocal();
      },
    });
  };

  const hostName = account.host?.name || 'Remote computer';
  return (
    <div data-remote-account-detail>
      <div className="gcap"><span>Remote account</span></div>
      <div className="group">
        <div className="grow dv-row">
          <AccountTile letter={initialOf(account.label)} remote offline={!account.host?.online} lg />
          <span className="frow-name dv-text">
            <b>{account.label}</b>
            <span>{account.account?.email || 'Signed in'} · running on {hostName}</span>
          </span>
          <button type="button" className="btn small quiet" onClick={disconnect}>Disconnect</button>
        </div>
        <div className="grow">
          <span className="frow-name"><b>Label in switcher</b><span>How this account appears on this {MAC}</span></span>
          <input
            type="text"
            className="ra-inline-in"
            maxLength={32}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => void saveLabel()}
            onKeyDown={(e) => e.key === 'Enter' && void saveLabel()}
          />
        </div>
        <label className="grow" style={{ cursor: 'pointer' }}>
          <span className="frow-name">
            <b>Mute desktop notifications on this {MAC}</b>
            <span>Keep only a quiet dot in the switcher so personal alerts never pop up here</span>
          </span>
          <input
            type="checkbox"
            className="cm-switch"
            checked={account.muteNotifications}
            onChange={(e) => void toggleMute(e.target.checked)}
          />
        </label>
      </div>
      {account.hosts.length > 1 && (
        <div style={{ marginTop: 22 }}>
          <div className="gcap"><span>Host computer</span></div>
          <div className="group">
            {account.hosts.map((h) => (
              <div key={h.id} className="grow dv-row">
                <span className="dv-icon" aria-hidden="true"><Icon name="laptop" size={18} /></span>
                <span className="frow-name dv-text">
                  <b>{h.name}</b>
                  <span>{h.online ? <><span className="dv-on" aria-hidden="true" />Connected</> : lastSeenLabel(h.lastSeenAt)}</span>
                </span>
                {account.host?.id === h.id ? (
                  <span className="faint" style={{ fontSize: 13 }}>Active</span>
                ) : (
                  <button
                    type="button"
                    className="btn small quiet"
                    onClick={() => void localApi('PATCH', `/api/remote-accounts/${account.id}`, { pickedHostId: h.id })}
                  >
                    Use
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="faint set-note">
        Ways to sign in, paired devices and deleting this account are managed directly on {hostName} or your iPhone.
      </p>
    </div>
  );
}

/** Friendly label for the local computer's own account in the switcher. */
export function localAccountLabel(relay: RelayView | null): string {
  const name = relay?.account?.name?.trim();
  if (name) return name.split(/\s+/)[0].slice(0, 16);
  return `This ${MAC}`;
}
