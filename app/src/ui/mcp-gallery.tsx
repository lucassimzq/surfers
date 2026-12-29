/**
 * Settings › MCP servers › Add: the gallery of official servers, the sign-in sheet,
 * and the pages for services that need more than one click (Google, Slack).
 */
import { useEffect, useState } from 'react';
import type { McpCatalogEntry, McpCatalogView, McpServer } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { Icon } from './ui';
import { confirmFirst, copyText } from './menu';
import { BRAND_ICONS } from './brand-icons';
import { LoadFailed } from './load-failed';
import { Foam } from './surf';
import { vault, MAC } from './platform';
import { safeHost } from '../shared/safe-host';
import { AccountNames, LimitPick, NEW_ACCOUNT, OFF_FOR_NOW, accountBody, accountReady } from './app-accounts';

export type AddKind = 'url' | 'cmd' | 'json';
/** The six apps on the first Apps screen. Search and Browse all still reach the rest. */
const POPULAR = ['notion', 'linear', 'atlassian', 'sentry', 'datadog', 'github'];

export function useCatalog(deps: unknown[] = []) {
  const [cat, setCat] = useState<McpCatalogView | null>(null);
  // Why the catalog isn't there, when asking for it failed: the screen offers Try again instead of waiting forever.
  const [error, setError] = useState('');
  const reload = () =>
    api<McpCatalogView>('GET', '/api/mcp-catalog').then(
      (c) => (setCat(c), setError('')),
      (e: Error) => setError(e.message || 'Something went wrong.'),
    );
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { cat, error, reload };
}

/** An app you use already takes another account. GitHub borrows the one sign-in on this computer, so it can't. */
export function canAddAnother(e: McpCatalogEntry, have: McpServer[]): boolean {
  return e.auth !== 'github' && e.auth !== 'later' && (have.length > 1 || have.some((s) => s.status === 'connected' || !!s.account));
}

/** The service's logo on a tile (see brand-icons.ts), or its first letter when there's no logo. */
export function Mono({ name, id, size }: { name: string; id?: string; size?: 'sm' | 'lg' }) {
  const icon = id ? BRAND_ICONS[id] : undefined;
  const cls = 'mcp-mono' + (size ? ' ' + size : '');
  if (!icon) return <span className={cls} aria-hidden>{name.replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase()}</span>;
  return (
    <span className={cls + ' logo tone-' + icon.tone} style={{ '--brand': icon.hex } as React.CSSProperties} aria-hidden>
      <svg viewBox="0 0 24 24" fill="currentColor"><path d={icon.path} /></svg>
    </span>
  );
}

function openLink(url: string) {
  void api('POST', '/api/open', { url }).catch(() => window.open(url, '_blank'));
}

export function Gallery({ ctx, onPick, onOwn, onGoogleClient, onBack }: { ctx: Ctx; onPick: (e: McpCatalogEntry) => void; onOwn: (k: AddKind) => void; onGoogleClient: () => void; onBack?: () => void }) {
  const servers = ctx.snap.mcpServers || [];
  const { cat, error: catError, reload: reloadCat } = useCatalog([servers.length]);
  const [q, setQ] = useState('');
  const [browse, setBrowse] = useState(false);
  const entries = cat?.entries || [];
  const text = q.trim().toLowerCase();
  const match = (e: McpCatalogEntry) => !text || `${e.name} ${e.blurb} ${e.by}`.toLowerCase().includes(text);
  // Google is one click when Surfers can sign you in with its own Google client (signed in to Surfers).
  const googleQuick = !!cat?.googleRelay;
  const matched = entries.filter(match);
  const popular = POPULAR.map((id) => matched.find((e) => e.id === id)).filter((e): e is McpCatalogEntry => !!e);
  const shown = text || browse ? matched : popular;
  const tile = (e: McpCatalogEntry) => {
    const have = servers.filter((s) => s.catalogId === e.id);
    const added = have[0];
    const tag =
      canAddAnother(e, have) ? <span className="mcp-tag">Add another</span> :
      added?.signIn?.state === 'waiting' ? <span className="mcp-tag">Signing in…</span>
      : added?.status === 'connected' ? <span className="mcp-tag done">Added</span>
      : added?.status === 'needs-auth' && added.tools.length > 0 ? <span className="mcp-tag">Sign in again</span>
      : e.form || (e.auth === 'google' && !googleQuick) ? <span className="mcp-tag">Setup</span>
      : e.auth === 'later' ? <span className="mcp-tag">Later</span>
      : <span className="mcp-tag">Sign in</span>;
    return (
      <button key={e.id} className="mcp-tile" onClick={() => onPick(e)} data-catalog={e.id}>
        <Mono name={e.name} id={e.id} />
        <span className="t"><b>{e.name}</b><span>{e.blurb}</span></span>
        {tag}
      </button>
    );
  };
  return (
    <div className="set-detail" data-mcp-gallery>
      <div className="set-narrow">
        {/* Title, search and categories stay put; only the servers scroll, fading out under them. */}
        <div className="mcp-gal-head">
        {onBack && (
          <button type="button" className="set-back" onClick={onBack}>
            <Icon name="back" size={14} />
            Apps
          </button>
        )}
        <div className="set-top"><h2 className="set-h">Add an app</h2></div>
        <label className="set-search" style={{ marginBottom: 0 }}>
          <Icon name="search" size={14} />
          <input autoFocus placeholder="Search Notion, Linear, Gmail…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search servers" />
        </label>
        </div>
        {!cat && (catError ? <LoadFailed what="the apps" error={catError} onRetry={() => void reloadCat()} /> : <Foam rows={4} />)}
        {shown.length > 0 && (
          <div>
            <div className="gcap"><span>{text ? 'Matches' : browse ? 'All apps' : 'Popular'}</span><span>{shown.length}</span></div>
            <div className="mcp-gal">{shown.map(tile)}</div>
            {googleQuick && shown.some((e) => e.auth === 'google') && (
              <button className="linkbtn" style={{ fontSize: 13, color: 'var(--ink3)', fontWeight: 400, marginTop: 8 }} onClick={onGoogleClient} data-google-own>
                {cat?.googleClient ? 'Google signs in with your own Google Cloud client' : 'Use your own Google Cloud client instead'}
              </button>
            )}
          </div>
        )}
        {cat && !text && !browse && entries.length > popular.length && (
          <div className="group">
            <button type="button" className="grow set-li" onClick={() => setBrowse(true)} data-browse-apps>
              <Icon name="plus" size={14} />
              <span className="frow-name"><b>Browse all apps</b></span>
              <span className="faint">{entries.length}</span>
            </button>
          </div>
        )}
        {cat && !shown.length && (
          <div className="group">
            <div className="grow"><span className="frow-name" style={{ whiteSpace: 'normal' }}><span style={{ fontSize: 14, color: 'var(--ink2)' }}>Nothing here matches “{q}”. Add it yourself below.</span></span></div>
          </div>
        )}
        <div>
          <div className="gcap"><span>Not in the list?</span></div>
          <div className="group">
            <button className="grow set-li" onClick={() => onOwn('url')} data-own="url">
              <span className="mcp-mono sm"><Icon name="up" size={13} /></span>
              <span className="frow-name set-stack"><b>Paste a URL</b><span>A remote server. You can sign in or add a token after</span></span>
            </button>
            <button className="grow set-li" onClick={() => onOwn('cmd')} data-own="cmd">
              <span className="mcp-mono sm"><Icon name="term" size={13} /></span>
              <span className="frow-name set-stack"><b>Run a command</b><span>A local server, like npx -y …</span></span>
            </button>
            <button className="grow set-li" onClick={() => onOwn('json')} data-own="json">
              <span className="mcp-mono sm"><Icon name="file" size={13} /></span>
              <span className="frow-name set-stack"><b>Paste JSON</b><span>The mcpServers snippet from setup steps</span></span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

type Step = 'ask' | 'wait' | 'done' | 'error';

/**
 * The sheet for one-click servers: what will happen, then "Finish in your browser" while it waits,
 * then a check mark. Follows the server's sign-in state from the snapshot, so it also works for
 * "Sign in again" on a server you already have. `another`: the accounts of the app you have, when this adds one more.
 */
export function ConnectSheet({ ctx, entry, serverId, another, onClose, onDone }: { ctx: Ctx; entry: McpCatalogEntry | null; serverId?: string; another?: McpServer[]; onClose: () => void; onDone: (id: string) => void }) {
  const [step, setStep] = useState<Step>('ask');
  const [id, setId] = useState<string | undefined>(serverId);
  const [onNew, setOnNew] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(NEW_ACCOUNT);
  const s: McpServer | undefined = id ? (ctx.snap.mcpServers || []).find((x) => x.id === id) : undefined;
  // Services with a server per region (Datadog): the one you're on now, else the default.
  const sites = entry?.sites || [];
  const [siteId, setSiteId] = useState(() => (sites.find((x) => x.url === s?.url) || sites[0])?.id || '');
  const site = sites.find((x) => x.id === siteId);
  const name = s?.account ? s.name : entry?.name || s?.name || 'Server';
  const host = site?.host || entry?.host || safeHost(s?.url) || 'the service';
  const github = entry?.auth === 'github' || s?.auth === 'github';
  const needGitHub = github && !ctx.acc.github.set;

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  // Watch the server: the sign-in ends with a check (connected) or an error.
  useEffect(() => {
    if (step !== 'wait' || !s) return;
    if (s.signIn?.state === 'error') {
      setErr(s.signIn.error);
      setStep('error');
    } else if (!s.signIn && s.status === 'connected') setStep('done');
    else if (!s.signIn && (s.status === 'failed' || (github && s.status === 'needs-auth'))) {
      setErr(s.error || "Signed in, but couldn't connect");
      setStep('error');
    }
  }, [step, s?.signIn, s?.status]);
  useEffect(() => {
    if (step !== 'done' || !id) return;
    const t = setTimeout(() => onDone(id), 1100);
    return () => clearTimeout(t);
  }, [step, id]);
  useEscape(true, () => {
    void cancel();
  });

  const go = async () => {
    if (busy || (another && !id && !accountReady(draft, another))) return;
    setErr('');
    setBusy(true);
    try {
      // A site entry always goes through the gallery, so a different site moves the server there; so does a Grafana
      // with a token that switches to Grafana Cloud's sign-in.
      if (entry && (!id || site || s?.kind === 'local')) {
        const r = await api<{ server: McpServer; url?: string }>('POST', `/api/mcp-catalog/${entry.id}`, { ...(id ? { server: id } : another ? accountBody(draft, another) : { onByDefault: onNew }), ...(site ? { site: site.id } : {}) });
        setId(r.server.id);
        setStep(github ? (r.server.status === 'connected' ? 'done' : 'wait') : 'wait');
      } else if (id) {
        await api('POST', `/api/mcp/${id}/sign-in`);
        setStep('wait');
      }
    } catch (e) {
      setErr((e as Error).message);
      // Names to change are on the first step.
      setStep(another && !id ? 'ask' : 'error');
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    // A new account that didn't finish its sign-in goes away again with this.
    if ((step === 'wait' || another) && id && !github) await api('POST', `/api/mcp/${id}/sign-in/cancel`).catch(() => undefined);
    onClose();
  };

  let body;
  if (step === 'ask')
    body = (
      <>
        {another && !id ? <h2>Add another {name} account</h2> : <div className="row" style={{ gap: 12 }}>
          <Mono name={name} id={entry?.id || s?.catalogId} size="lg" />
          <div><h2>{id ? `Sign in to ${name}` : `Connect ${name}`}</h2><span className="faint" style={{ fontSize: 13 }}>{entry ? `Official · run by ${entry.by}` : host}</span></div>
        </div>}
        <p>
          {needGitHub
            ? 'This uses your GitHub account. Sign in to GitHub first.'
            : github
              ? 'Uses the GitHub account you already signed in with. Nothing opens.'
              : site
                ? `Pick the site your ${name} account is on, the address you see when you log in. Your browser opens it to approve.`
                : `Your browser opens ${host}. Choose what agents may see, approve, and come back here.`}
        </p>
        {another && !id && <AccountNames have={another} draft={draft} onDraft={setDraft} disabled={busy} onEnter={() => void go()} />}
        {site && (
          <div className="group">
            <div className="grow">
              <label className="lbl" htmlFor="mcp-site" style={{ width: 'auto' }}>Site</label>
              <span className="selectwrap" style={{ flex: 1 }}>
                <select id="mcp-site" className="select" style={{ width: '100%' }} value={siteId} onChange={(e) => setSiteId(e.target.value)} data-site>
                  {sites.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                <Icon name="chev" size={12} sw={1.6} />
              </span>
            </div>
          </div>
        )}
        {another && !id && (
          <>
            <LimitPick value={draft.limit} onPick={(limit) => setDraft({ ...draft, limit })} disabled={busy} />
            <p className="acct-note">Your browser may still be signed in to the other account. Switch there before you approve. {OFF_FOR_NOW}</p>
            {err && <p className="confirm-err" role="alert" style={{ color: 'var(--del)', fontSize: 13 }}>{err}</p>}
          </>
        )}
        {!needGitHub && !id && !another && (
          <div className="group">
            <label className="grow" style={{ cursor: 'pointer' }}>
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b style={{ fontWeight: 500 }}>Turn on for new crew members</b><span>Existing ones stay off until you switch it on there</span></span>
              <input type="checkbox" className="cm-switch" checked={onNew} onChange={(e) => setOnNew(e.target.checked)} aria-label="On for new crew members" />
            </label>
          </div>
        )}
        <div className="mcp-sheet-foot">
          <button className="btn small quiet" onClick={() => void cancel()}>Cancel</button>
          {needGitHub ? (
            <button className="btn small" onClick={() => (onClose(), ctx.openSettings('git'))}>Open Git settings</button>
          ) : (
            <button className="btn small" autoFocus={!another} disabled={busy || (!!another && !id && !accountReady(draft, another))} aria-busy={busy || undefined} onClick={() => void go()} data-connect>
              {busy && <span className="btn-spin" aria-hidden="true" />}
              {busy ? 'Connecting…' : github ? 'Connect' : 'Continue in browser'}
            </button>
          )}
        </div>
      </>
    );
  else if (step === 'wait')
    body = (
      <>
        <div className="row" style={{ gap: 12 }}>
          <Mono name={name} id={entry?.id || s?.catalogId} size="lg" />
          <div><h2>{github ? 'Connecting…' : 'Finish in your browser'}</h2><span className="faint" style={{ fontSize: 13 }}>{github ? 'Checking GitHub' : `Waiting for ${host}…`}</span></div>
        </div>
        <div className="mcp-bar"><span /></div>
        {!github && <p>Approve on {host} and this closes by itself. You can keep using the app.</p>}
        <div className="mcp-sheet-foot" style={{ justifyContent: 'space-between' }}>
          {!github && s?.signIn?.state === 'waiting' && s.signIn.url ? (
            <button className="btn small quiet" onClick={() => void copyText((s.signIn as { url: string }).url).then((ok) => ok && setCopied(true))}>
              <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? 'Copied' : 'Copy link'}
            </button>
          ) : (
            <span />
          )}
          <button className="btn small quiet" onClick={() => void cancel()}>Cancel</button>
        </div>
      </>
    );
  else if (step === 'done')
    body = (
      <div className="mcp-done">
        <div className="mcp-ok"><Icon name="check" size={22} sw={2.4} /></div>
        <h2>{name} is connected</h2>
        <p>{s ? `${s.tools.length} ${s.tools.length === 1 ? 'tool' : 'tools'}.` : ''} {s?.onByDefault ? 'New crew members get it.' : 'Turn it on for a crew member to use it.'}</p>
      </div>
    );
  else
    body = (
      <>
        <div className="row" style={{ gap: 12 }}>
          <Mono name={name} id={entry?.id || s?.catalogId} size="lg" />
          <div><h2>{name} wasn't connected</h2><span className="faint" style={{ fontSize: 13 }}>Nothing was saved</span></div>
        </div>
        <p>{err}</p>
        <div className="mcp-sheet-foot">
          <button className="btn small quiet" onClick={() => void cancel()}>Close</button>
          {/* Site entries go back to the menu: the wrong site is the likeliest reason it failed. */}
          <button className="btn small" onClick={() => (site ? setStep('ask') : void go())}>Try again</button>
        </div>
      </>
    );
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && step !== 'wait' && void cancel()}>
      <div className="mcp-sheet" role="dialog" aria-modal="true" aria-label={another ? `Add another ${entry?.name || name} account` : `Connect ${name}`} data-connect-sheet={step}>{body}</div>
    </div>
  );
}

const GRAFANA_TOKEN_HELP = 'https://grafana.com/docs/grafana/latest/administration/service-accounts/';

/** Where to make a service account token on the Grafana you typed, or Grafana's guide until there's a URL. */
function grafanaTokenPage(url: string): string {
  const v = url.trim();
  if (!v) return GRAFANA_TOKEN_HELP;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : 'https://' + v);
    return u.origin + u.pathname.replace(/\/+$/, '') + '/org/serviceaccounts';
  } catch {
    return GRAFANA_TOKEN_HELP;
  }
}

/**
 * Grafana: any Grafana URL, Cloud or your own, with a service account token (or a username and password) and an
 * optional org ID. The app runs Grafana's own server on this Mac. Grafana Cloud's browser sign-in stays as a link.
 */
export function GrafanaSheet({ ctx, entry, serverId, another, onClose, onDone, onCloud }: { ctx: Ctx; entry: McpCatalogEntry; serverId?: string; another?: McpServer[]; onClose: () => void; onDone: (id: string) => void; onCloud: () => void }) {
  const had = serverId ? (ctx.snap.mcpServers || []).find((x) => x.id === serverId) : undefined;
  const [draft, setDraft] = useState(NEW_ACCOUNT);
  const [url, setUrl] = useState('');
  const [basic, setBasic] = useState(false);
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [orgId, setOrgId] = useState('');
  const [onNew, setOnNew] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<McpServer | null>(null);
  useEscape(true, () => !busy && onClose());
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => onDone(done.id), 1100);
    return () => clearTimeout(t);
  }, [done]);
  const ready = (!another || accountReady(draft, another)) && !!url.trim() && (basic ? !!username.trim() && !!password : !!token.trim());
  const go = async () => {
    if (busy || !ready) return;
    setErr('');
    setBusy(true);
    try {
      const r = await api<{ server: McpServer }>('POST', '/api/mcp-catalog/grafana/form', {
        url,
        ...(basic ? { username, password } : { token }),
        ...(orgId.trim() ? { orgId: orgId.trim() } : {}),
        ...(another ? accountBody(draft, another) : had ? { server: had.id } : { onByDefault: onNew }),
      });
      setDone(r.server);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const field = (id: string, label: string, value: string, set: (v: string) => void, opts: { placeholder: string; secret?: boolean; mono?: boolean; auto?: boolean }) => (
    <div className="grow">
      <label className="lbl" htmlFor={id}>{label}</label>
      <input
        id={id}
        className={'set-field' + (opts.mono === false ? '' : ' mono')}
        type={opts.secret ? 'password' : 'text'}
        placeholder={opts.placeholder}
        value={value}
        autoFocus={opts.auto}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void go()}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        data-grafana={id}
      />
    </div>
  );
  let body;
  if (done)
    body = (
      <div className="mcp-done">
        <div className="mcp-ok"><Icon name="check" size={22} sw={2.4} /></div>
        <h2>{done.name} is connected</h2>
        <p>{`${done.tools.length} ${done.tools.length === 1 ? 'tool' : 'tools'}.`} {done.onByDefault ? 'New crew members get it.' : 'Turn it on for a crew member to use it.'}</p>
      </div>
    );
  else
    body = (
      <>
        {another && !busy ? <h2>Add another {entry.name} account</h2> : <div className="row" style={{ gap: 12 }}>
          <Mono name={entry.name} id={entry.id} size="lg" />
          <div><h2>{busy ? 'Connecting…' : `Connect ${had?.name || entry.name}`}</h2><span className="faint" style={{ fontSize: 13 }}>{busy ? "Checking your Grafana. The first time, this also gets Grafana's server." : `Official · run by ${entry.by}`}</span></div>
        </div>}
        {busy ? (
          <div className="mcp-bar"><span /></div>
        ) : another ? null : (
          <p>Works with Grafana Cloud and your own Grafana. {basic ? 'Your password' : 'The token'} is kept in {vault('your Keychain')}. Agents never see it.</p>
        )}
        {another && <AccountNames have={another} draft={draft} onDraft={setDraft} disabled={busy} onEnter={() => void go()} />}
        <div className="group">
          {field('g-url', 'Grafana URL', url, setUrl, { placeholder: 'https://your-org.grafana.net', auto: !another })}
          {basic ? (
            <>
              {field('g-user', 'Username', username, setUsername, { placeholder: 'admin', mono: false })}
              {field('g-pass', 'Password', password, setPassword, { placeholder: 'Password', secret: true, mono: false })}
            </>
          ) : (
            field('g-token', 'Token', token, setToken, { placeholder: 'glsa_…', secret: true })
          )}
          {field('g-org', 'Org ID', orgId, setOrgId, { placeholder: 'Optional' })}
        </div>
        {!busy && (
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            {basic ? <span /> : <button className="linkbtn" style={{ fontSize: 13 }} onClick={() => openLink(grafanaTokenPage(url))} data-grafana-token-help>Make a token</button>}
            <button className="linkbtn" style={{ fontSize: 13 }} onClick={() => (setBasic(!basic), setErr(''))} data-grafana-basic>{basic ? 'Use a token instead (recommended)' : 'Use a username and password'}</button>
          </div>
        )}
        {another && (
          <>
            <LimitPick value={draft.limit} onPick={(limit) => setDraft({ ...draft, limit })} disabled={busy} />
            <p className="acct-note">{OFF_FOR_NOW}</p>
          </>
        )}
        {err && <p className="confirm-err" role="alert" style={{ color: 'var(--del)', fontSize: 13 }}>{err}</p>}
        {!busy && !had && !another && (
          <div className="group">
            <label className="grow" style={{ cursor: 'pointer' }}>
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b style={{ fontWeight: 500 }}>Turn on for new crew members</b><span>Existing ones stay off until you switch it on there</span></span>
              <input type="checkbox" className="cm-switch" checked={onNew} onChange={(e) => setOnNew(e.target.checked)} aria-label="On for new crew members" />
            </label>
          </div>
        )}
        {!busy && !another && (
          <button className="linkbtn" style={{ fontSize: 13, alignSelf: 'flex-start' }} onClick={onCloud} data-grafana-cloud>Grafana Cloud? Sign in with your browser instead</button>
        )}
        <div className="mcp-sheet-foot">
          {another && <button className="linkbtn acct-cloud" onClick={onCloud} disabled={busy} data-grafana-cloud>Use Grafana Cloud's sign-in</button>}
          <button className="btn small quiet" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn small" disabled={busy || !ready} aria-busy={busy || undefined} onClick={() => void go()} data-connect>
            {busy && <span className="btn-spin" aria-hidden="true" />}
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </>
    );
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={'mcp-sheet' + (another && !done ? ' acct-sheet' : '')} role="dialog" aria-modal="true" aria-label={another ? `Add another ${entry.name} account` : `Connect ${entry.name}`} data-grafana-sheet={done ? 'done' : busy ? 'wait' : 'ask'}>{body}</div>
    </div>
  );
}

/**
 * Your own Google Cloud OAuth client for Google's servers. Optional once you're signed in to Surfers, which signs you in
 * with its own Google client; some companies only allow their own.
 */
export function GoogleSetup({ ctx, entry, onBack, onSignIn }: { ctx: Ctx; entry: McpCatalogEntry; onBack: () => void; onSignIn: () => void }) {
  const { cat, reload } = useCatalog();
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const has = !!cat?.googleClient;
  const relay = !!cat?.googleRelay;
  const save = async () => {
    setBusy(true);
    const ok = await ctx.run(() => api('POST', '/api/mcp-google-client', { clientId: id, clientSecret: secret }));
    setBusy(false);
    if (ok) {
      setId('');
      setSecret('');
      await reload();
    }
  };
  const apis = entry.apis || [];
  return (
    <div className="set-detail" data-google-setup={entry.id}>
      <div className="set-narrow">
        <div className="row" style={{ gap: 12, paddingRight: 36 }}>
          <Mono name={entry.name} id={entry.id} size="lg" />
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
            <h2 className="set-h">{entry.name}</h2>
            <span className="mcp-pill need">{relay ? 'Optional · your own Google Cloud client' : 'About 10 minutes, once'}</span>
          </div>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          {relay
            ? <>Surfers signs you in to Google with its own client, so you don't need this. Use your own Google Cloud client only if your company requires it. Once saved, Gmail, Calendar and Drive sign in with it.</>
            : <>Sign in to Surfers in Settings, Account and Google connects with one click. Or set up your own Google Cloud client once; the same client works for Gmail, Calendar and Drive after you turn on their APIs.</>}
        </p>
        <div>
          <div className="gcap"><span>Steps</span><button className="linkbtn" style={{ fontSize: 13, color: 'var(--ink3)', fontWeight: 400 }} onClick={() => openLink('https://developers.google.com/workspace/guides/configure-mcp-servers')}>Google's guide</button></div>
          <ol className="group mcp-steps">
            <li>
              <span>
                In a Google Cloud project, turn on {apis.map((a, i) => <span key={a}>{i > 0 && ' and '}<span className="mono">{a}</span></span>)}.{' '}
                <button className="mcp-copy" onClick={() => openLink('https://console.cloud.google.com/apis/library')}>Open</button>
              </span>
            </li>
            <li><span>Set up the consent screen (Google Auth Platform). If it's External, add yourself as a test user.</span></li>
            <li>
              <span>
                Create an OAuth client of type Web application, tick “Use this client for an AI-powered agent”, and add this redirect URI: <span className="mono">{cat?.googleRedirect || '…'}</span>{' '}
                <button className="mcp-copy" onClick={() => cat && void copyText(cat.googleRedirect).then((ok) => ok && setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
              </span>
            </li>
          </ol>
        </div>
        <div>
          <div className="gcap"><span>Your Google client</span><span>Saved in {vault('your Keychain')}</span></div>
          <div className="group">
            {has ? (
              <div className="grow">
                <span className="lbl">Client</span>
                <span style={{ flex: 1, color: 'var(--ink2)', fontSize: 14 }}>Saved</span>
                <button
                  className="btn small quiet"
                  onClick={() =>
                    confirmFirst({
                      title: 'Remove your Google client?',
                      body: relay
                        ? <>It's deleted from {vault('your Keychain')}. Gmail, Calendar and Drive sign in with Surfers' Google client next time.</>
                        : <>It's deleted from {vault('your Keychain')}. <b>Gmail, Calendar and Drive servers stop signing in</b> until you add it again.</>,
                      action: 'Remove',
                      done: 'Removed Google client',
                      run: async () => {
                        await api('POST', '/api/mcp-google-client', { clientId: '' });
                        await reload();
                      },
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ) : (
              <>
                <div className="grow">
                  <label className="lbl" htmlFor="g-id">Client ID</label>
                  <input id="g-id" className="set-field mono" placeholder="…apps.googleusercontent.com" value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" />
                </div>
                <div className="grow">
                  <label className="lbl" htmlFor="g-secret">Secret</label>
                  <input id="g-secret" className="set-field mono" type="password" placeholder="GOCSPX-…" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
                  <button className="btn small" disabled={!id.trim() || busy} onClick={() => void save()}>Save</button>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn small" disabled={!has && !relay} onClick={onSignIn} data-google-sign-in>Sign in with Google</button>
          <button className="btn small quiet" onClick={onBack}>Back</button>
        </div>
      </div>
    </div>
  );
}

/** Services we can't connect to yet, and why. Today that's Slack. */
export function LaterPage({ entry, onBack, onOwn }: { entry: McpCatalogEntry; onBack: () => void; onOwn: (k: AddKind) => void }) {
  return (
    <div className="set-detail" data-later={entry.id}>
      <div className="set-narrow">
        <div className="row" style={{ gap: 12, paddingRight: 36 }}>
          <Mono name={entry.name} id={entry.id} size="lg" />
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
            <h2 className="set-h">{entry.name}</h2>
            <span className="mcp-pill">Not open to this app yet</span>
          </div>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          {entry.by} runs an official MCP server, but only lets apps listed in the {entry.by} Marketplace (or built inside your own company) connect to it. Surfers isn't listed, so one-click sign-in can't work today.
        </p>
        <div className="group">
          <div className="grow">
            <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b style={{ fontWeight: 500 }}>What you can do now</b><span>Run a community {entry.name} server on your {MAC} with a token you make yourself.</span></span>
            <button className="btn small quiet" onClick={() => onOwn('cmd')}>Run a command</button>
          </div>
        </div>
        <div><button className="btn small quiet" onClick={onBack}>Back to the list</button></div>
      </div>
    </div>
  );
}
