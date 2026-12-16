/**
 * Signing in to Surfers: the welcome with the motto, Apple, Google and email codes, waiting for another device of yours
 * to allow this Mac, and the dialog that allows a new device here. The account and devices live on the relay
 * (app/src/server/relay-link.ts); Settings, Accounts and Devices show them (devices-settings.tsx).
 *
 * A Mac that isn't signed in opens on the welcome. "Use offline" under the buttons opens the app without an account:
 * everything on this Mac works, only the iPhone (relay, pairing, notifications) needs one. It stays that way after a
 * restart, with no nagging; Settings, Accounts signs in any time. The app never signs you out by itself.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { backdropRef } from './backdrop';
import type { RelayDeviceView, RelayMethod, RelayView, RelayWaitView } from '../shared/types';
import { localApi as api } from './api';
import { AppAvatar } from './avatar';
import { useEscape } from './escape';
import { toast } from './menu';
import { reduced } from './motion';
import { Icon, when } from './ui';
import { MAC, drag } from './platform';
import { dayAndTime, getsIn, timeLeft } from '../shared/join-wait';

/** Your account as the server sees it, fresh on every "relay" event and every 30 s ("last seen" has no event). */
export function useRelay() {
  const [v, setV] = useState<RelayView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(
    () =>
      api<RelayView>('GET', '/api/relay').then(
        (r) => (setV(r), setError(null)),
        (e) => setError((e as Error).message || "Couldn't load account status"),
      ),
    [],
  );
  useEffect(() => {
    void refresh();
    window.addEventListener('surfers-relay', refresh);
    const t = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('surfers-relay', refresh);
      clearInterval(t);
    };
  }, [refresh]);
  return [v, setV, error, refresh] as const;
}

/** The whole window is the welcome (or waiting, or refused) until this Mac is signed in and allowed. */
export function gated(v: RelayView | null): boolean {
  if (!v) return false;
  return !!v.waiting || !!v.refused || (!!v.required && !v.signedIn && !v.skipped);
}

/** Opens the sign-in sheet from anywhere (the bar, Settings, Accounts). */
export function openSignIn() {
  window.dispatchEvent(new CustomEvent('surfers-sign-in'));
}
/** Opens the allow dialog for one device asking to join (Review in Settings, Devices). */
export function reviewDevice(id: string) {
  window.dispatchEvent(new CustomEvent('surfers-review-device', { detail: id }));
}

export const METHOD_NAME: Record<RelayMethod, string> = { apple: 'Apple', google: 'Google', email: 'Email' };
// Kind 'mac' is any desktop: a Windows PC signs in as one too (the iPhone finds the desktop by it). Its model line says which.
const KIND_NAME = { iphone: 'iPhone', mac: 'computer', computer: 'computer', viewer: 'remote viewer' } as const;

/** What Surfers counts, word for word on the welcome, in Settings and on the iPhone. */
export function CountsList() {
  return (
    <ul className="au-counts">
      <li>That you signed up, and the days you use Surfers</li>
      <li>Your devices, with their app and system versions</li>
      <li>Which AIs you connect, by name only</li>
      <li>Never your chats, files, prompts or projects</li>
    </ul>
  );
}

/* ───────────── The motto ───────────── */

const WORDS = ['Smart', 'Utility', 'Robots', 'For', 'Everyday', 'Routine', 'Solutions'];

/**
 * The logo bobs on a wave; under "Welcome to", the motto rises in word by word, folds down to its initials and
 * becomes "Surfers" in Pacifico. Plays once each time the welcome opens; with Reduce Motion it starts finished.
 * Screen readers hear the whole motto.
 */
export function Motto() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [still] = useState(reduced);
  const [step, setStep] = useState<'' | 'go' | 'fold' | 'big'>(still ? 'big' : '');
  useLayoutEffect(() => {
    if (still || !ref.current) return;
    // Each tail folds from its own width, so the words close up evenly.
    ref.current.querySelectorAll<HTMLElement>('.tail').forEach((t, i) => {
      t.style.setProperty('--w', t.scrollWidth + 2 + 'px');
      t.style.transitionDelay = i * 0.04 + 's';
    });
    const f = requestAnimationFrame(() => setStep('go'));
    const a = window.setTimeout(() => setStep('fold'), 1500);
    const b = window.setTimeout(() => setStep('big'), 2050);
    return () => (cancelAnimationFrame(f), clearTimeout(a), clearTimeout(b));
  }, [still]);
  const cls = step === 'big' ? 'go fold big' : step === 'fold' ? 'go fold' : step;
  return (
    <>
      <div className={'mt-surf' + (still ? ' mt-done' : '')}>
        <span className="mt-av"><AppAvatar size={88} /></span>
        <div className="mt-wave" aria-hidden="true">
          <svg viewBox="0 0 300 12"><path d="M0 6 Q12.5 0 25 6 T50 6 T75 6 T100 6 T125 6 T150 6 T175 6 T200 6 T225 6 T250 6 T275 6 T300 6" /></svg>
        </div>
      </div>
      <div className={'mt-head' + (still ? ' mt-done' : '')}>
        <h1>Welcome to</h1>
        <p ref={ref} className={'mt ' + cls} role="heading" aria-level={1} aria-label="Surfers: Smart Utility Robots For Everyday Routine Solutions" data-motto={step || 'start'}>
          {WORDS.map((w, i) => (
            <span key={w} className="w" style={{ ['--i' as string]: i }} aria-hidden="true">
              <b>{w[0]}</b>
              <span className="tail">{w.slice(1)}</span>
            </span>
          ))}
        </p>
      </div>
    </>
  );
}

/* ───────────── The steps ───────────── */

export const APPLE = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.220-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);
export const GOOGLE = (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);
export const MAIL = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m4 7 8 6 8-6" />
  </svg>
);

type Set = (v: RelayView) => void;

/** One call to the server's /api/relay routes: the new view, or the error in words for the screen to show. */
function useSend(setV: Set) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = useCallback(
    async (method: string, path: string, body?: unknown) => {
      setBusy(true);
      setError('');
      try {
        const v = await api<RelayView>(method, path, body);
        setV(v);
        return true;
      } catch (e) {
        setError((e as Error).message || 'Something went wrong. Try again.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [setV],
  );
  return { send, error, setError, busy };
}

/**
 * The sign-in steps, the same on the full-window welcome and in the sheet: the buttons, then the browser wait or the
 * email and its code. Which one shows follows the server (a sign-in in the browser, a code sent), so a reload lands
 * on the same step.
 */
function SignInSteps({ v, setV, sheet }: { v: RelayView; setV: Set; sheet: boolean }) {
  const { send, error, setError, busy } = useSend(setV);
  const [typing, setTyping] = useState(false);
  const [address, setAddress] = useState(v.account?.email || '');
  // "Send again" says so right under the code boxes: the welcome screen has no toasts.
  const [resent, setResent] = useState(false);
  useEffect(() => {
    if (!resent) return;
    const t = setTimeout(() => setResent(false), 6000);
    return () => clearTimeout(t);
  }, [resent]);
  const offline = v.reachable === false;
  const offers = v.offers?.length ? v.offers : (['apple', 'google', 'email'] as RelayMethod[]);
  const back = (run: () => void) => (
    <button className="iconbtn au-back" aria-label="Back" onClick={run}>
      <Icon name="back" size={16} />
    </button>
  );
  const err = error && <p className="au-err" role="alert">{error}</p>;

  if (v.signingIn) {
    const name = METHOD_NAME[v.signingIn.method || 'google'];
    return (
      <div className="au-step" data-sign-in="browser">
        <AppAvatar size={sheet ? 72 : 88} />
        <h1>Finish in your browser</h1>
        <p className="muted au-lede">Pick your {name} account in the window that just opened.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <span className="dv-spin" aria-hidden="true" />
          <button className="btn small quiet" onClick={() => void send('POST', '/api/relay/sign-in/reopen')}>Open it again</button>
          <button className="btn small quiet" onClick={() => void send('POST', '/api/relay/sign-in/cancel')}>Cancel</button>
        </div>
        {err}
      </div>
    );
  }

  if (v.email) {
    const email = v.email;
    return (
      <div className="au-step" data-sign-in="code">
        {back(() => void send('POST', '/api/relay/email/cancel').then(() => setTyping(true)))}
        <h1>Check your email</h1>
        <p className="muted au-lede">Enter the code we sent to <b>{email.address}</b>.</p>
        <CodeBoxes
          key={email.address}
          disabled={busy}
          onCode={async (code) => {
            const ok = await send('POST', '/api/relay/email/verify', { code });
            return ok;
          }}
          onTyping={() => (setError(''), setResent(false))}
        />
        {err}
        {resent && !error && <p className="au-fine au-sent" role="status" data-code-resent>Sent a new code to {email.address}.</p>}
        {email.testCode && <p className="au-fine" data-test-code={email.testCode}>Test relay code: {email.testCode}</p>}
        <p className="au-fine">
          The code works for 10 minutes.{' '}
          <button className="linkbtn inline" disabled={busy} onClick={() => (setResent(false), void send('POST', '/api/relay/email', { email: email.address }).then(setResent))}>Send again</button>
          {' · '}
          <button className="linkbtn inline" onClick={() => void send('POST', '/api/relay/email/cancel').then(() => setTyping(true))}>Use a different email</button>
        </p>
      </div>
    );
  }

  if (typing) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      if (address.trim()) void send('POST', '/api/relay/email', { email: address });
    };
    return (
      <div className="au-step" data-sign-in="email">
        {back(() => (setTyping(false), setError('')))}
        <h1>Continue with email</h1>
        <p className="muted au-lede">We'll email you a 6-digit code. No password.</p>
        <form className="au-col" onSubmit={submit}>
          <label className="sr" htmlFor="au-email">Email</label>
          <input id="au-email" className="au-field" type="email" autoFocus autoComplete="email" placeholder="you@example.com" value={address} onChange={(e) => setAddress(e.target.value)} />
          <button className="au-btn ink" disabled={busy || offline || !address.trim()}>Send code</button>
        </form>
        {err}
      </div>
    );
  }

  return (
    <div className="au-step" data-sign-in="welcome">
      {sheet ? (
        <>
          <AppAvatar size={72} />
          <h1>Sign in to Surfers</h1>
        </>
      ) : (
        <Motto />
      )}
      <p className="muted au-lede">Sign in to get started. Use the same account on your iPhone.</p>
      {offline && <div className="au-off" role="status"><Icon name="warn" size={15} />You're offline, so you can't sign in yet.</div>}
      <div className="au-col">
        {offers.includes('apple') && (
          <button className="au-btn apple" disabled={offline || busy} onClick={() => void send('POST', '/api/relay/sign-in', { method: 'apple' })}>{APPLE}Continue with Apple</button>
        )}
        {offers.includes('google') && (
          <button className="au-btn google" disabled={offline || busy} onClick={() => void send('POST', '/api/relay/sign-in', { method: 'google' })} data-google-sign-in>{GOOGLE}Continue with Google</button>
        )}
        {offers.includes('email') && (
          <button className="au-btn mail" disabled={offline || busy} onClick={() => (setTyping(true), setError(''))}>{MAIL}Continue with email</button>
        )}
      </div>
      {err}
      {v.problem && !error && <p className="au-err" role="alert">{v.problem}</p>}
      {!sheet && (
        <p className="au-fine" data-use-offline>
          <button className="linkbtn inline" onClick={() => void send('POST', '/api/relay/skip')}>Use offline</button> · Everything works on this {MAC}. Sign in later in Settings to add your iPhone.
        </p>
      )}
      {!offline && <p className="au-fine">Surfers counts sign-ups, the days you use it, your devices and app versions, and which AIs you connect. Never your chats, files or prompts.</p>}
    </div>
  );
}

/** Six boxes for the email code. Typing (or pasting) the 6th digit sends it, with no button to press. */
function CodeBoxes({ onCode, onTyping, disabled }: { onCode: (code: string) => Promise<boolean>; onTyping: () => void; disabled: boolean }) {
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const sent = useRef('');
  useEffect(() => boxes.current[0]?.focus(), []);
  const fill = (from: number, text: string) => {
    const got = text.replace(/\D/g, '').slice(0, 6 - from).split('');
    if (!got.length) return;
    const next = [...digits];
    got.forEach((d, i) => (next[from + i] = d));
    setDigits(next);
    onTyping();
    boxes.current[Math.min(from + got.length, 5)]?.focus();
    const code = next.join('');
    if (code.length === 6 && code !== sent.current) {
      sent.current = code;
      void onCode(code).then((ok) => {
        if (ok) return;
        // Wrong or ran out: start again from the first box.
        sent.current = '';
        setDigits(['', '', '', '', '', '']);
        boxes.current[0]?.focus();
      });
    }
  };
  return (
    <div className="au-code" role="group" aria-label="6-digit code">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => (boxes.current[i] = el)}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${i + 1}`}
          maxLength={6}
          value={d}
          disabled={disabled}
          onChange={(e) => {
            const t = e.target.value;
            if (!t) {
              const next = [...digits];
              next[i] = '';
              setDigits(next);
              return;
            }
            fill(i, t.length > 1 && d ? t.replace(d, '') || t : t);
          }}
          onPaste={(e) => (e.preventDefault(), fill(i, e.clipboardData.getData('text')))}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !d && i > 0) {
              e.preventDefault();
              const next = [...digits];
              next[i - 1] = '';
              setDigits(next);
              boxes.current[i - 1]?.focus();
            } else if (e.key === 'ArrowLeft' && i > 0) boxes.current[i - 1]?.focus();
            else if (e.key === 'ArrowRight' && i < 5) boxes.current[i + 1]?.focus();
          }}
        />
      ))}
    </div>
  );
}

/* ───────────── The full window ───────────── */

/** The window before you're in: the welcome and its steps, or waiting for your iPhone, or refused. */
export function SignInScreen({ v, setV }: { v: RelayView; setV: Set }) {
  const { send, error } = useSend(setV);
  let inner: ReactNode;
  if (v.waiting) {
    inner = (
      <WaitSteps
        waiting={v.waiting}
        email={v.account?.email}
        start={() => send('POST', '/api/relay/wait')}
        error={error}
        ask={
          <>
            <AppAvatar size={72} />
            <h1>Allow this {MAC} on your other device</h1>
            <p className="muted au-lede">Open Surfers on your iPhone or another {MAC} you use. Check it shows this number, then click Allow.</p>
          </>
        }
        head={<AppAvatar size={72} />}
        leave={<button className="linkbtn inline" onClick={() => void send('POST', '/api/relay/start-over')}>Use a different account</button>}
      />
    );
  } else if (v.refused) {
    inner = (
      <div className="au-step" data-sign-in="refused">
        <AppAvatar size={72} />
        <h1>This {MAC} wasn't allowed</h1>
        <p className="muted au-lede">{v.refused === 'expired' ? "Nobody answered in time. Try again. If you don't have your other device, you can get in without it." : 'Your other device said no. If that was a mistake, try again.'}</p>
        <div className="au-col">
          <button className="au-btn ink" onClick={() => void send('POST', '/api/relay/start-over')}>Try again</button>
        </div>
        {error && <p className="au-err" role="alert">{error}</p>}
      </div>
    );
  } else inner = <SignInSteps v={v} setV={setV} sheet={false} />;
  return (
    <div className="au-screen" data-tauri-drag-region={drag(true)}>
      <main className="au-main">{inner}</main>
    </div>
  );
}

/**
 * Waiting for another device of yours to allow this one, and the way in without it: "I don't have my other device"
 * starts a 24-hour wait your devices can still say no to. The welcome and a remote account's pane both show it.
 */
export function WaitSteps({ waiting, email, start, error, ask, head, leave }: {
  waiting: RelayWaitView;
  email?: string | null;
  start: () => Promise<boolean>;
  error?: string;
  /** What the first step says above the number. */
  ask: ReactNode;
  /** The picture above the other two steps. */
  head?: ReactNode;
  /** The way out: another account, or back to yours. */
  leave: ReactNode;
}) {
  const [without, setWithout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const until = waiting.until;
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [until]);
  const number = <div className="au-match" aria-label={`Number ${waiting.number.split('').join(' ')}`}>{waiting.number}</div>;
  const said = error && <p className="au-err" role="alert">{error}</p>;
  if (until)
    return (
      <div className="au-step" data-sign-in="wait">
        {head}
        <h1>You'll be in {dayAndTime(until)}</h1>
        <p className="muted au-lede">You can close Surfers. To get in sooner, allow it on your other device. It shows this number.</p>
        {number}
        <div className="au-wait"><span className="dv-spin" aria-hidden="true" />{timeLeft(until)}</div>
        {said}
        <p className="au-fine">{leave}</p>
      </div>
    );
  if (without)
    return (
      <div className="au-step" data-sign-in="without">
        <button className="iconbtn au-back" aria-label="Back" onClick={() => setWithout(false)}><Icon name="back" size={16} /></button>
        {head}
        <h1>Get in without it</h1>
        <p className="muted au-lede">We'll tell your other devices that this {MAC} wants in. If none of them says no in 24 hours, it's in.</p>
        <div className="au-col">
          <button className="au-btn ink" disabled={busy} onClick={() => (setBusy(true), void start().finally(() => setBusy(false)))}>{busy ? 'Starting…' : 'Start the 24 hours'}</button>
        </div>
        {said}
        <p className="au-fine">{email ? "We'll email you too. " : ''}Found your device? Click Allow on it and you're in right away.</p>
      </div>
    );
  return (
    <div className="au-step" data-sign-in="waiting">
      {ask}
      {number}
      <div className="au-wait"><span className="dv-spin" aria-hidden="true" />Waiting for your other device…</div>
      {said}
      <button className="linkbtn au-without" onClick={() => setWithout(true)}>I don't have my other device</button>
      <p className="au-fine">Not nearby? The request waits there for 30 minutes. {leave}</p>
    </div>
  );
}

/** The sign-in steps in a sheet over the app (from Settings, Accounts). Closes itself once you're in. */
export function SignInSheet({ v, setV, onClose }: { v: RelayView; setV: Set; onClose: () => void }) {
  useEscape(true, onClose);
  useEffect(() => {
    if (v.signedIn) {
      onClose();
      toast('Signed in to Surfers');
    }
  }, [v.signedIn, onClose]);
  return (
    <div ref={backdropRef} className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog au-sheet" role="dialog" aria-modal="true" aria-label="Sign in to Surfers">
        <SignInSteps v={v} setV={setV} sheet />
        <button className="iconbtn set-close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );
}

/* ───────────── Allowing a new device ───────────── */

/** "Singapore · iPhone Air · just now": what you know about a device asking to join. */
export function joinLine(d: RelayDeviceView) {
  const ago = d.createdAt && Date.now() - d.createdAt > 90_000 ? when(d.createdAt) : 'just now';
  return [d.model, d.place, ago].filter(Boolean).join(' · ');
}

/**
 * "Allow a new iPhone?": opens by itself when a device asks to join your account, once per device and launch (Review
 * in Settings, Devices opens it again). The number is worked out on this Mac from the device's own key.
 */
export function ApproveHost({ v, setV }: { v: RelayView | null; setV: Set }) {
  const seen = useRef(new Set<string>());
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Asking to join, or in without your Allow (its 24 hours passed and nobody said no).
  const asking = v?.signedIn ? v.devices.filter((d) => (d.waiting || d.gotIn) && !d.me) : [];
  // One that starts its 24 hours, or gets in, is news: the dialog opens again.
  const newsKey = (d: RelayDeviceView) => d.id + (d.gotIn ? ':in' : d.waitUntil ? ':wait' : '');
  const askingIds = asking.map(newsKey).join(',');
  useEffect(() => {
    if (open) return;
    const next = asking.find((d) => !seen.current.has(newsKey(d)));
    if (next) {
      seen.current.add(newsKey(next));
      setOpen(next.id);
      setError('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askingIds, open]);
  useEffect(() => {
    const review = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      setError('');
      setOpen(id);
    };
    window.addEventListener('surfers-review-device', review);
    return () => window.removeEventListener('surfers-review-device', review);
  }, []);
  const d = open ? asking.find((x) => x.id === open) : undefined;
  // What the open dialog says counts as seen, even when it changed while open.
  const openNews = d && newsKey(d);
  useEffect(() => {
    if (openNews) seen.current.add(openNews);
  }, [openNews]);
  // Answered somewhere else (the iPhone, or it gave up): the dialog goes.
  useEffect(() => {
    if (open && v && !d) setOpen(null);
  }, [open, v, d]);
  useEscape(!!d, () => setOpen(null));
  if (!d) return null;
  const kind = KIND_NAME[d.kind];
  const act = async (method: string, path: string, done: string) => {
    setBusy(true);
    setError('');
    try {
      setV(await api<RelayView>(method, `/api/relay/devices/${d.id}${path}`));
      setOpen(null);
      toast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const title = d.gotIn ? `A new ${kind} got in` : d.waitUntil ? `A new ${kind} wants in` : `Allow a new ${kind}?`;
  return (
    <div ref={backdropRef} className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(null)}>
      <div className="dialog confirm au-approve" role="alertdialog" aria-modal="true" aria-label={title}>
        <h1>{title}</h1>
        <p className="muted">
          {d.gotIn
            ? "It waited 24 hours and nobody said no. If it isn't yours, remove it now."
            : d.waitUntil
              ? `It says it doesn't have your other device. If you do nothing, it gets in ${getsIn(d.waitUntil)}.`
              : "Someone just signed in to your Surfers account. Only allow it if it's you."}
        </p>
        <div className="au-who">
          <span className="dv-icon" aria-hidden="true"><Icon name={d.kind === 'iphone' ? 'phone' : 'laptop'} size={18} /></span>
          <span className="frow-name dv-text"><b>{d.name}</b><span>{joinLine(d)}</span></span>
        </div>
        {d.number && (
          <div className="au-num">
            <span className="au-match">{d.number}</span>
            <span className="muted">Check your {kind} shows the same number.</span>
          </div>
        )}
        {error && <p className="confirm-err" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {d.gotIn ? (
            <>
              <button className="btn quiet" disabled={busy} onClick={() => void act('DELETE', '', `Removed ${d.name}`)}>Remove it</button>
              <button className="btn" disabled={busy} onClick={() => void act('POST', '/mine', `Kept ${d.name}`)}>It's mine</button>
            </>
          ) : (
            <>
              <button className="btn quiet" disabled={busy} onClick={() => void act('POST', '/deny', `Didn't allow ${d.name}`)}>Don't allow</button>
              <button className="btn" disabled={busy} autoFocus={!d.waitUntil} onClick={() => void act('POST', '/allow', `Allowed ${d.name}`)}>{d.waitUntil ? 'Allow now' : 'Allow'}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
