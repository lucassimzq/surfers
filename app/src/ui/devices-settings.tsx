/**
 * Your Surfers account and the devices on it (Settings, Account).
 * Your iPhone signs in with the same account and reaches this Mac from anywhere, through the relay. Signing in itself
 * (the welcome, the sheet, allowing a new device) lives in sign-in.tsx.
 */
import type { RelayDeviceView, RelayLogin, RelayMethod, RelayView } from '../shared/types';
import type { Ctx } from './App';
import { localApi as api } from './api';
import { confirmFirst, toast, toastError } from './menu';
import { RemoteAccountsSection } from './remote-accounts';
import { APPLE, CountsList, GOOGLE, MAIL, METHOD_NAME, joinLine, openSignIn, reviewDevice, useRelay } from './sign-in';
import { Cap, SetRow } from './set-row';
import { Icon, when } from './ui';
import { Foam } from './surf';
import { MAC } from './platform';
import { getsIn } from '../shared/join-wait';

/** Settings, Account: who you are and Sign out, the ways to sign in, your devices, other accounts, then what Surfers counts and Delete account. */
export function YourAccount({ ctx }: { ctx: Ctx }) {
  const [v, setV, error, refresh] = useRelay();
  if (!v) {
    return (
      <div>
        {error ? (
          <div className="group" role="alert">
            <div className="grow">
              <span className="frow-name dv-text"><b>Couldn't load your account</b><span>{error}</span></span>
              <button className="btn small quiet" onClick={() => void refresh()}>Retry</button>
            </div>
          </div>
        ) : (
          <Foam />
        )}
      </div>
    );
  }
  const send = (path: string) => void ctx.run(() => api<RelayView>('POST', path).then(setV));
  const name = v.account?.name || v.account?.email || 'Your account';
  const sub = v.account?.name ? v.account.email : '';
  return (
    <>
      <div className="group">
        {v.signingIn ? (
          <div className="grow dv-row" data-account-state="signing-in">
            <span className="dv-spin" aria-hidden="true" />
            <span className="frow-name dv-text"><b>Finish in your browser</b><span>Pick your {METHOD_NAME[v.signingIn.method || 'google']} account in the window that just opened.</span></span>
            <button className="btn small quiet" onClick={() => send('/api/relay/sign-in/reopen')}>Open it again</button>
            <button className="btn small quiet" onClick={() => send('/api/relay/sign-in/cancel')}>Cancel</button>
          </div>
        ) : !v.signedIn ? (
          <div className="grow dv-row" data-account-state="signed-out">
            <span className="frow-name dv-text">
              <b>Not signed in</b>
              <span>{v.reachable === false ? `You're offline. Everything on this ${MAC} still works.` : 'Sign in to use Surfers on your iPhone too.'}</span>
            </span>
            <button className="btn small" disabled={v.reachable === false} onClick={openSignIn} data-sign-in-open>Sign in</button>
          </div>
        ) : (
          <div className="grow dv-row" data-account-state="signed-in">
            <span className="dv-av" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>
            <span className="frow-name dv-text"><b>{name}</b>{sub && <span>{sub}</span>}</span>
            <button className="btn small quiet" onClick={() => signOut(setV)}>Sign out</button>
          </div>
        )}
        {v.problem && !v.signingIn && (
          <div className="grow" role="alert">
            <span className="frow-name dv-text">{v.signedIn && <b>Not connected</b>}<span className="dv-problem">{v.problem}</span></span>
            {v.signedIn && <button className="btn small quiet" onClick={() => send('/api/relay/reconnect')}>Try again</button>}
          </div>
        )}
      </div>
      {v.signedIn && <WaysToSignIn ctx={ctx} v={v} setV={setV} />}
      {v.signedIn && <Devices v={v} setV={setV} />}
      <RemoteAccountsSection onOpenAccount={ctx.switchAccount ? (id) => ctx.switchAccount!(id) : undefined} />
      {v.signedIn && (
        <div className="group">
          <SetRow title="What Surfers counts" info={<CountsList />} />
          <SetRow title="Delete account"><button className="btn small quiet danger-text" onClick={() => deleteAccount(v, setV)}>Delete…</button></SetRow>
        </div>
      )}
    </>
  );
}

const LOGIN_ICON: Record<RelayMethod, JSX.Element> = { email: MAIL, google: GOOGLE, apple: APPLE };

/**
 * Settings, Account, "Ways to sign in": email, Google and Apple, each on its own row. Link opens the browser and joins
 * that way in to this account, whatever its email; Remove shows once there are two, and never for a way in whose email
 * another one shares (the relay joins those by email anyway). Google and Apple show only when the relay offers them.
 */
function WaysToSignIn({ ctx, v, setV }: { ctx: Ctx; v: RelayView; setV: (v: RelayView) => void }) {
  const logins = v.account?.logins || [];
  const send = (method: string, path: string, body?: unknown) => void ctx.run(() => api<RelayView>(method, path, body).then(setV));
  const offered = (m: RelayMethod) => !!v.offers?.includes(m) || logins.some((l) => l.method === m);
  const shown = (['email', 'google', 'apple'] as const).filter((m) => m === 'email' || offered(m));
  const removable = (l: RelayLogin) => logins.length > 1 && !logins.some((o) => o !== l && o.email && o.email === l.email);
  return (
    <div data-ways-to-sign-in>
      <Cap info="Use any of these on a new computer or iPhone. They all open this one account, with the same devices.">Ways to sign in</Cap>
      <div className="group">
        {shown.map((method) => {
          const login = logins.find((l) => l.method === method);
          const icon = <span className={'ws-ico ' + method} aria-hidden="true">{LOGIN_ICON[method]}</span>;
          if (method === 'email') {
            // Email codes work for any address a way in verified, so it shows even before it was used.
            const address = login?.email || logins.find((l) => l.email)?.email || v.account?.email;
            if (!address) return null;
            return (
              <div key={method} className="grow dv-row" data-login="email">
                {icon}
                <span className="frow-name dv-text"><b>Email</b><span>{login ? address : `Codes to ${address} work too`}</span></span>
                {login && removable(login) && <button className="btn small quiet" onClick={() => unlink(method, setV)}>Remove</button>}
              </div>
            );
          }
          if (v.linking?.method === method) {
            return (
              <div key={method} className="grow dv-row" data-login={method} data-linking>
                <span className="dv-spin" aria-hidden="true" />
                <span className="frow-name dv-text"><b>Finish in your browser</b><span>Pick your {METHOD_NAME[method]} account in the window that just opened.</span></span>
                <button className="btn small quiet" onClick={() => send('POST', '/api/relay/link/reopen')}>Open it again</button>
                <button className="btn small quiet" onClick={() => send('POST', '/api/relay/link/cancel')}>Cancel</button>
              </div>
            );
          }
          const problem = v.linkProblem?.method === method ? v.linkProblem.message : '';
          return (
            <div key={method} className="grow dv-row" data-login={method}>
              {icon}
              <span className="frow-name dv-text">
                <b>{METHOD_NAME[method]}</b>
                {problem ? <span className="dv-problem" role="alert">{problem}</span> : <span>{login ? login.email || 'Linked' : 'Not linked'}</span>}
              </span>
              {login ? (
                removable(login) && <button className="btn small quiet" onClick={() => unlink(method, setV)}>Remove</button>
              ) : (
                <button className="btn small" disabled={!!v.linking || v.reachable === false} onClick={() => send('POST', '/api/relay/link', { method })}>
                  {problem ? 'Try another' : 'Link'}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function unlink(method: RelayMethod, done: (v: RelayView) => void) {
  confirmFirst({
    title: `Remove ${METHOD_NAME[method]}?`,
    body: <>You won't be able to sign in with {METHOD_NAME[method]} anymore. Devices already signed in stay signed in.</>,
    action: 'Remove',
    done: `Removed ${METHOD_NAME[method]}`,
    run: () => api<RelayView>('DELETE', `/api/relay/logins/${method}`).then(done),
  });
}

/** Every device on your account, with Remove; one asking to join has Review. */
function Devices({ v, setV }: { v: RelayView; setV: (v: RelayView) => void }) {
  return (
    <div data-devices="signed-in">
      <Cap>Devices</Cap>
      <div className="group">
        {v.devices.map((d) => (
          <div key={d.id} className="grow dv-row" data-device={d.name}>
            <span className="dv-icon" aria-hidden="true"><Icon name={d.kind === 'iphone' ? 'phone' : 'laptop'} size={18} /></span>
            <span className="frow-name dv-text">
              <b>
                {d.name}
                {d.kind === 'viewer' && <span className="au-tag">Remote view</span>}
                {d.waiting ? <span className="au-tag wait">Wants to join</span> : (d.gotIn || isNew(d)) && <span className="au-tag new">New</span>}
              </b>
              <span>{line(d, v.connected)}</span>
            </span>
            {(d.waiting || d.gotIn) && <button className="btn small" onClick={() => reviewDevice(d.id)}>Review</button>}
            {!d.me && <button className="btn small quiet" onClick={() => remove(d, setV)}>{d.waiting ? "Don't allow" : 'Remove'}</button>}
          </div>
        ))}
        {v.devices.length === 1 && (
          <div className="grow dv-row">
            <span className="frow-name dv-text"><span>Sign in on your iPhone with the same account and allow it here.</span></span>
          </div>
        )}
      </div>
    </div>
  );
}

function line(d: RelayDeviceView, connected: boolean) {
  if (d.me) return connected ? `This ${MAC}` : `This ${MAC} · connecting`;
  if (d.waiting) return d.waitUntil ? `Gets in ${getsIn(d.waitUntil)} unless you say no` : joinLine(d);
  if (d.gotIn) return 'Got in after 24 hours without your Allow';
  // Notifications need nothing set up: the phone signs up with the relay when you allow them there.
  const suffix = d.kind === 'viewer' ? ' · no local data' : d.push ? ' · Notifications on' : '';
  if (d.online) return <><span className="dv-on" aria-hidden="true" />Connected{suffix}</>;
  return (d.lastSeenAt ? 'Last seen ' + seen(d.lastSeenAt) : 'Not connected') + suffix;
}

/** Joined in the last day: worth a second look if you don't recognise it. */
function isNew(d: RelayDeviceView) {
  return !d.me && !!d.createdAt && Date.now() - d.createdAt < 86_400_000;
}

function seen(ts: number) {
  if (Date.now() - ts < 90_000) return 'just now';
  const w = when(ts);
  return /^\d/.test(w) ? 'today at ' + w : w === 'Yesterday' ? 'yesterday' : 'on ' + w;
}

function remove(d: RelayDeviceView, done: (v: RelayView) => void) {
  // Not allowing a waiting device is a safety step: when it didn't go through, say so (the device still waits).
  if (d.waiting)
    return void api<RelayView>('POST', `/api/relay/devices/${d.id}/deny`).then(
      (v) => (done(v), toast(`Didn't allow ${d.name}`)),
      (e: Error) => toastError(`${d.name} is still waiting. ${e.message}`),
    );
  confirmFirst({
    title: `Remove ${d.name}?`,
    body: <>It's signed out and can't reach this {MAC} until it signs in and you allow it again.</>,
    action: 'Remove',
    done: `Removed ${d.name}`,
    run: () => api<RelayView>('DELETE', `/api/relay/devices/${d.id}`).then(done),
  });
}

function signOut(done: (v: RelayView) => void) {
  confirmFirst({
    title: 'Sign out of Surfers?',
    body: <>Your iPhone stops reaching this {MAC}. Your crew stays here. You'll sign in again to keep using Surfers.</>,
    action: 'Sign out',
    done: 'Signed out',
    run: () => api<RelayView>('POST', '/api/relay/sign-out').then(done),
  });
}

function deleteAccount(v: RelayView, done: (v: RelayView) => void) {
  const others = v.devices.some((d) => !d.me);
  confirmFirst({
    title: 'Delete your Surfers account?',
    body: <>This signs out {others ? `your other devices and this ${MAC}` : `this ${MAC}`} and erases your account from our servers. Your crew and chats stay on this {MAC}.</>,
    action: 'Delete account',
    done: 'Deleted your Surfers account',
    run: () => api<RelayView>('DELETE', '/api/relay/account').then(done),
  });
}
