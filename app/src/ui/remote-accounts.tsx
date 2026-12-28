/**
 * Remote Surfers accounts on desktop: sign in to another account (e.g. Personal) with email + 6-digit OTP,
 * switch between local and remote accounts in the sidebar (⌃⌘1 / ⌃⌘2), see connection status, and manage
 * remote accounts in Settings. Nothing personal is stored on disk here; all work runs on the remote host computer.
 */
import { Cap, RowName } from './set-row';
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { RelayView, RemoteAccountView } from '../shared/types';
import { resolveRemoteStatus, type RemoteLoadError, type RemoteStatus } from '../shared/remote-status';
export { resolveRemoteStatus, type RemoteLoadError, type RemoteStatus };
import { localApi } from './api';
import { backdropRef } from './backdrop';
import { useEscape } from './escape';
import { confirmFirst, toast, toastError } from './menu';
import { usePresence } from './motion';
import { MAC, isMac, keys as shortcut } from './platform';
import { WaitSteps } from './sign-in';
import { Icon, NeedMark, useOutside, when } from './ui';

export function useRemoteAccounts() {
  const [accounts, setAccounts] = useState<RemoteAccountView[]>([]);
  const refresh = useCallback(
    () =>
      localApi<{ accounts: RemoteAccountView[] }>('GET', '/api/remote-accounts')
        .then((r) => setAccounts(Array.isArray(r?.accounts) ? r.accounts : []))
        .catch(() => undefined),
    [],
  );
  const upsert = useCallback((added: RemoteAccountView) => {
    setAccounts((prev) => {
      const idx = prev.findIndex((a) => a.id === added.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = added;
        return next;
      }
      return [...prev, added];
    });
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('surfers-remote-accounts', refresh);
    const t = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('surfers-remote-accounts', refresh);
      clearInterval(t);
    };
  }, [refresh]);
  return [accounts, refresh, upsert] as const;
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

/** What a remote account's connection is doing, in a word or two. */
const statusWord = (status: RemoteStatus): string =>
  status === 'live'
    ? 'Live'
    : status === 'loading'
      ? 'Connecting…'
      : status === 'waiting'
        ? 'Waiting for Allow'
        : status === 'too_old'
          ? 'Update needed'
          : status === 'error'
            ? 'Not answering'
            : status === 'refused'
              ? 'Not allowed'
              : 'Offline';

/** Monogram circle using SVG text centred on its exact midpoint. */
function AccountTile({ letter, remote, offline }: { letter: string; remote?: boolean; offline?: boolean }) {
  return (
    <span
      className={'ra-tile' + (offline ? ' off' : remote ? ' rem' : '')}
      aria-hidden="true"
      data-icheck-skip
    >
      {letter}
    </span>
  );
}

/**
 * The account you are in, at the bottom left where you are (owner's pick, 2026-12-22): its name and the computer it runs
 * on, with every account in the menu above it. Only there with a second account, so one account sees nothing extra.
 * When another account needs you, the line under the name says which, with the yellow dot.
 */
export function AccountSwitcher({
  accounts,
  activeId,
  activeStatus,
  localLabel,
  localNeeds,
  localWorking,
  onPick,
  onPickHost,
  onSettings,
}: {
  accounts: RemoteAccountView[];
  activeId: string | null;
  activeStatus?: RemoteStatus | null;
  localLabel: string;
  localNeeds: number;
  localWorking: number;
  onPick: (id: string | null) => void;
  /** Another of the account's computers to run on, when it has several. */
  onPickHost: (id: string, hostId: string) => void;
  onSettings: () => void;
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
  const activeOffline = !!active && (activeStatus ? activeStatus === 'offline' || activeStatus === 'refused' || activeStatus === 'too_old' || activeStatus === 'error' : !active.host?.online);

  // Another account with something waiting on you: the first one, by name.
  const other = active && localNeeds > 0 ? localLabel : accounts.find((a) => a.id !== active?.id && (a.summary?.needs || 0) > 0)?.label;
  const activeDot = activeStatus === 'live' ? 'ra-gdot' : activeStatus === 'loading' ? 'ra-loaddot' : activeStatus === 'waiting' ? 'ra-ydot' : 'ra-offdot';
  // The state comes first when it isn't simply live, so a long computer name never cuts it off.
  const host = active?.host?.name;
  const here = !active ? `This ${MAC}` : activeStatus === 'live' ? `${host || 'Remote computer'} · Live` : [statusWord(activeStatus || 'offline'), activeStatus === 'waiting' ? '' : host].filter(Boolean).join(' · ');

  const localSub = localNeeds
    ? `This ${MAC} · ${localNeeds} needs you`
    : localWorking
      ? `This ${MAC} · ${localWorking} working`
      : localLabel === `This ${MAC}` ? 'Here' : `This ${MAC}`;

  return (
    <div className="ra-sw-wrap" ref={wrapRef} data-tauri-drag-region="false">
      <button
        type="button"
        className={'me-btn' + (open ? ' open' : '')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${label}. ${other ? `${other} needs you` : here}`}
        data-tip={`${label} · ${other ? `${other} needs you` : here}`}
        data-account-switcher
        onClick={() => setOpen((v) => !v)}
      >
        <span className="me-face">
          <AccountTile letter={initialOf(label)} remote={!!active} offline={activeOffline} />
        </span>
        <span className="me-t">
          <b>{label}</b>
          <small data-account-line={active ? activeStatus || 'offline' : 'local'}>
            {other ? <NeedMark bare /> : active ? <span className={activeDot} aria-hidden="true" /> : null}
            <span>{other ? `${other} needs you` : here}</span>
          </small>
        </span>
        <Icon name="chev" size={14} className="me-chev" />
      </button>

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
            <AccountTile letter={initialOf(localLabel)} />
            <span className="ra-pop-m">
              <b>{localLabel}</b>
              <small>{localSub}</small>
            </span>
            {localNeeds > 0 && active && <NeedMark />}
            {!active ? <Icon name="check" size={15} /> : <kbd>{switchKey(1)}</kbd>}
          </button>

          {accounts.map((a, idx) => {
            const isCur = active?.id === a.id;
            const rowWaiting = !!a.waiting;
            const rowRefused = !!a.refused;
            const rowTooOld = !!a.host?.tooOld || (isCur && activeStatus === 'too_old');
            const rowLoading = isCur && activeStatus === 'loading';
            const rowError = isCur && activeStatus === 'error';
            const rowLive = isCur ? activeStatus === 'live' : !!a.live && !!a.host?.online && !rowTooOld;
            const rowOnline = !!a.host?.online && !rowWaiting && !rowRefused && !rowTooOld;
            const needs = a.summary?.needs || 0;
            const working = a.summary?.working || 0;
            const hostName = a.host?.name || (rowWaiting ? 'Waiting for Allow' : 'No computer online');
            const dotClass = rowLive ? 'ra-gdot' : rowLoading ? 'ra-loaddot' : rowWaiting ? 'ra-ydot' : 'ra-offdot';
            const sub = rowWaiting
              ? `Waiting for Allow · ${a.waiting!.number}`
              : rowRefused
                ? 'Not allowed'
                : rowTooOld
                  ? `${hostName} · Update needed`
                  : rowLoading
                    ? `${hostName} · Connecting…`
                    : rowError
                      ? `${hostName} · Not answering`
                      : rowLive
                        ? needs
                          ? `${hostName} · ${needs} needs you`
                          : working
                            ? `${hostName} · ${working} working`
                            : `${hostName} · Live`
                        : rowOnline
                          ? `${hostName} · Online`
                          : `${hostName} · ${lastSeenLabel(a.host?.lastSeenAt ?? null)}`;
            return (
              <Fragment key={a.id}>
              <button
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
                <AccountTile letter={initialOf(a.label)} remote offline={rowRefused || rowTooOld || rowError || (!rowOnline && !rowWaiting)} />
                <span className="ra-pop-m">
                  <b>{a.label}</b>
                  <small>
                    <span className={dotClass} aria-hidden="true" />
                    <span>{sub}</span>
                  </small>
                </span>
                {needs > 0 && !isCur && <NeedMark />}
                {isCur ? <Icon name="check" size={15} /> : idx < 8 ? <kbd>{switchKey(idx + 2)}</kbd> : null}
              </button>
              {/* The account you are in runs on one of several computers: pick which. */}
              {isCur && a.hosts.length > 1 && a.hosts.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={h.id === a.host?.id}
                  className="ra-pop-row ra-pop-host"
                  data-pick-host={h.id}
                  onClick={() => {
                    setOpen(false);
                    onPickHost(a.id, h.id);
                  }}
                >
                  <span className={h.online ? 'ra-gdot' : 'ra-offdot'} aria-hidden="true" />
                  <span className="ra-pop-m">{h.name}</span>
                  {h.id === a.host?.id && <Icon name="check" size={13} />}
                </button>
              ))}
              </Fragment>
            );
          })}

          <hr />
          <button
            type="button"
            role="menuitem"
            className="ra-pop-row ra-pop-add"
            data-open-settings
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <span className="ra-pop-ic"><Icon name="settings" /></span>
            <span className="ra-pop-m">Settings</span>
            <kbd>{shortcut('⌘,')}</kbd>
          </button>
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
            <span className="ra-pop-ic"><Icon name="plus" /></span>
            <span className="ra-pop-m">Add remote account…</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Shown in the main pane when switched to a remote account that isn't live yet (waiting, offline, too old, or timed out). */
export function RemoteOfflineScreen({
  account,
  status,
  error,
  localLabel,
  onRetry,
  onBackLocal,
}: {
  account: RemoteAccountView;
  status: RemoteStatus;
  error?: RemoteLoadError | null;
  localLabel: string;
  onRetry: () => void;
  onBackLocal: () => void;
}) {
  const [waitError, setWaitError] = useState('');
  if (status === 'waiting' && account.waiting) {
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
  if (status === 'refused') {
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
  if (status === 'too_old') {
    const ver = account.host?.appVersion ? ` (${account.host.appVersion})` : '';
    return (
      <main className="main ra-offline" data-remote-state="too_old">
        <div className="ra-offline-box">
          <div className="ra-offline-ic"><Icon name="warn" size={22} /></div>
          <h2>Update Surfers on {hostName}</h2>
          <p>
            {hostName} is running an older version of Surfers{ver} that can’t serve remote accounts yet. Update it to 0.2.0 or later, then try again.
          </p>
          <div className="ra-offline-acts">
            <button type="button" className="btn small" onClick={onRetry}>Try again</button>
            <button type="button" className="btn small quiet" onClick={onBackLocal}>Back to {localLabel}</button>
          </div>
        </div>
      </main>
    );
  }
  if (status === 'error') {
    return (
      <main className="main ra-offline" data-remote-state="error">
        <div className="ra-offline-box">
          <div className="ra-offline-ic"><Icon name="wifi-off" size={22} /></div>
          <h2>{hostName} didn’t answer</h2>
          <p>
            {error?.maybeOldVersion
              ? `${hostName} appears online, but didn’t respond. Make sure it’s awake and updated to Surfers 0.2.0 or later, then try again.`
              : `${error?.message || `Couldn’t load ${account.label} from ${hostName}.`} Make sure it’s awake and Surfers is open there.`}
          </p>
          <div className="ra-offline-acts">
            <button type="button" className="btn small" onClick={onRetry}>Try again</button>
            <button type="button" className="btn small quiet" onClick={onBackLocal}>Back to {localLabel}</button>
          </div>
        </div>
      </main>
    );
  }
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
      onAdded(added);
      // After the switch to it, which puts away what the profile you left was saying.
      if (!added.waiting) toast(`Connected ${added.label}`);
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
    <div data-remote-accounts-settings>
      <Cap info="Opens the Surfers on your other computer. Its chats, files and AI usage stay there.">Other accounts on this {MAC}</Cap>
      <div className="group">
        {accounts.map((a) => {
          const online = !!a.host?.online && !a.waiting && !a.refused && !a.host?.tooOld;
          const live = online && !!a.live;
          const hostName = a.host?.name || (a.waiting ? 'Waiting for Allow' : 'No host online');
          return (
            <div key={a.id} className="grow dv-row" data-remote-row={a.label}>
              <AccountTile letter={initialOf(a.label)} remote offline={!online} />
              <span className="frow-name dv-text">
                <b>{a.label}{a.account?.email ? <span className="faint" style={{ fontWeight: 400, marginLeft: 6 }}>{a.account.email}</span> : null}</b>
                <span>
                  {a.waiting
                    ? `Waiting for Allow · ${a.waiting.number}`
                    : a.host?.tooOld
                      ? `${hostName} · Update needed`
                      : live
                        ? <><span className="dv-on" aria-hidden="true" />{hostName} · Live</>
                        : online
                          ? `${hostName} · Online`
                          : `${hostName} · ${lastSeenLabel(a.host?.lastSeenAt ?? null)}`}
                  {a.muteNotifications ? ' · Notifications muted' : ''}
                </span>
              </span>
              {onOpenAccount && <button type="button" className="btn small quiet" onClick={() => onOpenAccount(a.id)}>Switch</button>}
              <button type="button" className="btn small quiet" onClick={() => disconnect(a)}>Disconnect</button>
            </div>
          );
        })}
        <button type="button" className="grow" onClick={openAddRemoteAccount} data-add-remote-btn>
          <span className="sr-lead"><Icon name="plus" size={16} /></span>
          <RowName title="Add remote account" />
        </button>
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
          <AccountTile letter={initialOf(account.label)} remote offline={!account.host?.online} />
          <span className="frow-name dv-text">
            <b>{account.label}</b>
            <span>{account.account?.email || 'Signed in'} · running on {hostName}</span>
          </span>
          <button type="button" className="btn small quiet" onClick={disconnect}>Disconnect</button>
        </div>
        <div className="grow">
          <RowName title="Name in the switcher" />
          <input
            type="text"
            className="ra-inline-in"
            maxLength={32}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            data-ends-on-press
            onBlur={() => void saveLabel()}
            onKeyDown={(e) => e.key === 'Enter' && void saveLabel()}
          />
        </div>
        <label className="grow">
          <RowName title={`Mute its notifications on this ${MAC}`} />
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
