import { useEffect, useRef, useState } from 'react';
import type { HubModel, ImageMakersView, InstallStep, LocalModelView } from '../shared/types';
import type { Ctx } from './App';
import { api, isUnreachable } from './api';
import { useEscape } from './escape';
import { Icon } from './ui';
import { confirmFirst, onMenu, openMenu } from './menu';
import { MainAgentsSection, connectAgent } from './agents';
import { PlanUsageGroups } from './usage';
import type { SettingsSection } from './settings';
import { Foam } from './surf';
import { SHOW_IN_FINDER, MAC } from './platform';

/**
 * Settings, Agents and models. Models agents can use, by kind; images is the first kind:
 * who draws when an agent calls make_image. OpenAI, models installed on
 * this Mac (with a browser to find them), and your own servers. One is the Default; a project
 * can pick another in its settings.
 */

export const gb = (b: number) => {
  const g = b / 1e9;
  return g >= 10 ? `${Math.round(g)} GB` : `${g.toFixed(1)} GB`;
};

const STEPS: { id: InstallStep; label: string }[] = [
  { id: 'tools', label: 'Python tools' },
  { id: 'runtime', label: 'Runner' },
  { id: 'weights', label: 'Model files' },
  { id: 'test', label: 'Test image' },
];

/** Sizes that fit: peak memory under three quarters of this Mac's, and the download under its free disk. */
export function fits(v: { memoryGB: number | null; bytes: number }, mac: ImageMakersView['mac'], have = 0) {
  const mem = v.memoryGB === null ? null : v.memoryGB <= mac.memoryGB * 0.75;
  const disk = v.bytes - have <= mac.freeBytes;
  return { mem, disk, ok: mem !== false && disk };
}

/** How long the page waits for the server before it says so, instead of showing the loading foam forever. */
export const MAKERS_TIMEOUT_MS = 15_000;
/** While it couldn't load, it tries again by itself this often (the server may be starting again). */
export const MAKERS_RETRY_MS = 5_000;

function useMakers() {
  const [view, setView] = useState<ImageMakersView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api<ImageMakersView>('GET', '/api/image-makers', undefined, { timeoutMs: MAKERS_TIMEOUT_MS })
      .then((v) => (setView(v), setError(null)))
      .catch((e: Error) =>
        setError(
          isUnreachable(e)
            ? "Can't reach Surfers' background server, so this page couldn't load. It starts again by itself, and this page tries again every few seconds."
            : e.message || "Couldn't load AI & Usage.",
        ),
      );
  useEffect(() => void load(), []);
  // Nothing to show yet and it failed: keep trying quietly, so it fills in as soon as the server answers.
  useEffect(() => {
    if (!error || view) return;
    const t = setTimeout(load, MAKERS_RETRY_MS);
    return () => clearTimeout(t);
  }, [error, view]);
  // Installs move on in the background: check every second while one runs.
  const busy = view?.local.some((m) => m.state === 'installing');
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, [busy]);
  return { view, setView, load, error };
}

export function ImageMakersSettings({ ctx, section, onSection }: { ctx: Ctx; section?: SettingsSection; onSection?: (s: SettingsSection) => void }) {
  const { view, setView, load, error } = useMakers();
  const [tab, setTab] = useState<'ai' | 'usage' | 'images'>(section === 'usage' ? 'usage' : 'ai');
  const [page, setPage] = useState<'list' | 'browse'>('list');
  const [install, setInstall] = useState<LocalModelView | null>(null);
  const [addServer, setAddServer] = useState(false);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (section === 'usage') setTab('usage');
    else if (section === 'models') setTab((t) => (t === 'usage' ? 'ai' : t));
  }, [section]);
  // When an install ends, the rest of the app hears about the new maker.
  useEffect(() => {
    const busy = !!view?.local.some((m) => m.state === 'installing');
    if (wasBusy.current && !busy) ctx.refreshAcc().catch(() => {});
    wasBusy.current = busy;
  }, [view]);

  const selectTab = (next: 'ai' | 'usage' | 'images') => {
    setTab(next);
    onSection?.(next === 'usage' ? 'usage' : 'models');
  };
  const subtabs = ctx.acc.images ? (
    <div className="set-subtabs" role="tablist" aria-label="Connected AIs and plan usage">
      <button type="button" role="tab" aria-selected={tab === 'ai'} className={tab === 'ai' ? 'on' : ''} onClick={() => selectTab('ai')} data-settings-tab="ai">
        Connected AIs
      </button>
      <button type="button" role="tab" aria-selected={tab === 'usage'} className={tab === 'usage' ? 'on' : ''} onClick={() => selectTab('usage')} data-settings-tab="usage">
        Plan usage
      </button>
      {ctx.acc.images && (
        <button type="button" role="tab" aria-selected={tab === 'images'} className={tab === 'images' ? 'on' : ''} onClick={() => selectTab('images')} data-settings-tab="images">
          Image models
        </button>
      )}
    </div>
  ) : null;

  if (tab === 'usage') {
    return (
      <div className="set-detail" data-image-makers>
        <div className="set-narrow">
          <div className="im-title">
            <div>
              <h2 className="set-h">AI &amp; Usage</h2>
              <p className="set-intro">Connected AIs, default models, and live plan usage limits.</p>
            </div>
          </div>
          {subtabs || (
            <button type="button" className="set-back" onClick={() => selectTab('ai')}>
              <Icon name="back" size={14} />
              Connected AIs
            </button>
          )}
          <PlanUsageGroups ctx={ctx} showEmpty />
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="set-detail">
        <div className="set-narrow">
          <h2 className="set-h">AI &amp; Usage</h2>
          {subtabs}
          {error ? (
            <div className="set-load-err" role="alert" data-makers-error>
              <p className="au-err">{error}</p>
              <button type="button" className="btn" onClick={() => void load()}>
                Try again
              </button>
            </div>
          ) : (
            <Foam />
          )}
        </div>
      </div>
    );
  }
  const act = (fn: () => Promise<ImageMakersView>) => ctx.run(async () => (setView(await fn()), await ctx.refreshAcc()));
  const sheets = (
    <>
      {install && (
        <InstallSheet
          model={install}
          mac={view.mac}
          onClose={() => setInstall(null)}
          onInstall={async (variant, accept) => {
            const ok = await act(() => api('POST', `/api/image-models/${install.id}/install`, { variant, accept }));
            if (ok) {
              setInstall(null);
              setPage('list');
            }
          }}
        />
      )}
      {addServer && (
        <ServerSheet
          onClose={() => setAddServer(false)}
          onAdd={async (b) => {
            const ok = await act(() => api('POST', '/api/image-servers', b));
            if (ok) {
              setAddServer(false);
              setPage('list');
            }
          }}
        />
      )}
    </>
  );
  if (page === 'browse')
    return (
      <>
        <Browse view={view} onBack={() => setPage('list')} onInstall={setInstall} onServer={() => setAddServer(true)} />
        {sheets}
      </>
    );

  const setDefault = (id: string) => act(() => api('PATCH', '/api/image-makers', { default: id }));
  const def = view.default || view.makers.find((m) => m.ready)?.id;
  const radio = (id: string, ready: boolean, name: string) => (
    <button className="im-radio" role="radio" aria-checked={def === id} aria-label={`Use ${name} by default`} disabled={!ready} title={ready ? 'Default' : 'Not ready yet'} onClick={() => void setDefault(id)}>
      <span className="cm-radio" />
    </button>
  );
  const openai = view.makers.find((m) => m.id === 'openai');
  const local = view.local.filter((m) => m.state !== 'none');

  return (
    <div className="set-detail" data-image-makers>
      <div className="set-narrow">
        <div className="im-title">
          <div>
            <h2 className="set-h">AI &amp; Usage</h2>
            <p className="set-intro">Connected AIs, default models, and live plan usage limits.</p>
          </div>
          {ctx.acc.images && tab === 'images' && !view.localUnsupported && (
            <button className="btn small" onClick={() => setPage('browse')} data-browse>Browse models…</button>
          )}
        </div>
        {subtabs}
        {tab === 'ai' && <MainAgentsSection ctx={ctx} />}
        {ctx.acc.images && tab === 'images' && (
        <section className="im-kind" aria-label="Images">
        <p>Crew ask for an image and the one marked Default draws it. Any crew member can pick another in its settings.</p>
        {openai && (
          <div>
            <div className="gcap"><span>Online</span><span>Default</span></div>
            <div className="group" role="radiogroup" aria-label="Online image makers">
              <div className="grow">
                <span className="frow-name"><b>OpenAI</b><span>{openai.detail}</span></span>
                <button className="btn small quiet" onClick={() => connectAgent('codex')} title="Images use your ChatGPT connection">{openai.ready ? 'Change' : 'Set up'}</button>
                {radio('openai', openai.ready, 'OpenAI')}
              </div>
            </div>
          </div>
        )}
        <div>
          <div className="gcap"><span>On this {MAC}</span><span>{gb(view.mac.freeBytes)} free</span></div>
          <div className="group" role="radiogroup" aria-label={`Image models on this ${MAC}`}>
            {local.map((m) => (
              <LocalRow key={m.id} m={m} radio={radio('local:' + m.id, m.state === 'ready', m.name)} act={act} onResume={() => setInstall(m)} />
            ))}
            {!local.length && (
              <div className="grow" data-local-none>
                <span className="frow-name"><span>{view.localUnsupported || `No image models on this ${MAC} yet`}</span></span>
                {!view.localUnsupported && <button className="btn small quiet" onClick={() => setPage('browse')}>Browse…</button>}
              </div>
            )}
          </div>
        </div>
        <div>
          <div className="gcap"><span>Your servers</span></div>
          <div className="group" role="radiogroup" aria-label="Your image servers">
            {view.servers.map((s) => (
              <div className="grow" key={s.id} onContextMenu={onMenu(() => [{ label: 'Remove…', danger: true, run: () => removeServer(s.id, s.name) }])}>
                <span className="frow-name"><b>{s.name}</b><span>{s.url}{s.model ? ` · ${s.model}` : ''}</span></span>
                <button className="iconbtn" aria-label={`More for ${s.name}`} onClick={(e) => openMenu(e.clientX, e.clientY, [{ label: 'Remove…', danger: true, run: () => removeServer(s.id, s.name) }], e.currentTarget)}>
                  <Icon name="more" size={15} />
                </button>
                {radio('server:' + s.id, true, s.name)}
              </div>
            ))}
            <div className="grow">
              <span className="frow-name"><span>Anything that answers OpenAI's images API</span></span>
              <button className="btn small quiet" onClick={() => setAddServer(true)}>Add a server…</button>
            </div>
          </div>
        </div>
        </section>
        )}
      </div>
      {sheets}
    </div>
  );

  function removeServer(id: string, name: string) {
    confirmFirst({
      title: `Remove ${name}?`,
      body: 'Projects that use it go back to your Default. The server itself is not touched.',
      action: 'Remove',
      run: async () => (setView(await api('DELETE', `/api/image-servers/${id}`)), await ctx.refreshAcc()),
      done: `${name} removed`,
    });
  }
}

/** A model on this Mac: installing (steps and a bar), stopped, failed, or ready. */
function LocalRow({ m, radio, act, onResume }: { m: LocalModelView; radio: JSX.Element; act: (fn: () => Promise<ImageMakersView>) => Promise<boolean>; onResume: () => void }) {
  const [testing, setTesting] = useState(false);
  const eta = useEta(m.state === 'installing' && m.step === 'weights' ? m.done : undefined, m.total);
  const variant = m.variants.find((v) => v.id === m.variant);
  const remove = () =>
    confirmFirst({
      title: `Remove ${m.name}?`,
      body: <>Deletes its model files{m.used ? <> (<b>{gb(m.used)}</b>)</> : null} and its Python from this {MAC}. Projects that use it go back to your Default.</>,
      action: 'Remove',
      run: () => act(() => api('DELETE', `/api/image-models/${m.id}`)),
      done: `${m.name} removed`,
    });
  const menu = (x: number, y: number, el: HTMLElement | null) =>
    openMenu(x, y, [{ label: SHOW_IN_FINDER, run: () => void api('POST', `/api/image-models/${m.id}/reveal`) }, '-', { label: 'Remove…', danger: true, run: remove }], el);

  if (m.state === 'installing') {
    const at = STEPS.findIndex((s) => s.id === m.step);
    const pct = m.step === 'weights' && m.total ? Math.min(100, ((m.done || 0) / m.total) * 100) : ((at + 0.5) / STEPS.length) * 100;
    const what =
      m.step === 'tools' ? 'Getting Python tools'
      : m.step === 'runtime' ? `Installing ${m.runner.name}`
      : m.step === 'weights' ? `Downloading the model · ${gb(m.done || 0)} of ${gb(m.total || 0)}${eta ? ` · ${eta}` : ''}`
      : 'Making a test image';
    return (
      <div className="grow im-installing" data-installing={m.id}>
        <div className="im-top">
          <span className="frow-name"><b>{m.name}</b><span style={{ color: 'var(--ink2)' }}>{what}</span></span>
          <button className="btn small quiet" onClick={() => void act(() => api('POST', `/api/image-models/${m.id}/pause`))}>Pause</button>
        </div>
        <span className="cm-bar" style={{ width: '100%' }} role="progressbar" aria-valuenow={Math.round(pct)} aria-label="Install progress"><span style={{ width: pct + '%' }} /></span>
        <div className="im-steps">
          {STEPS.map((s, i) => (
            <span key={s.id} className={i < at ? 'done' : i === at ? 'now' : ''}>
              {i < at ? <Icon name="check" size={12} sw={2.2} /> : <i />}
              {s.label}
            </span>
          ))}
        </div>
      </div>
    );
  }
  if (m.state === 'paused' || m.state === 'failed')
    return (
      <div className="grow" data-model-row={m.id}>
        <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
          <b>{m.name}</b>
          <span>{m.state === 'failed' ? m.error : `Stopped · ${gb(m.done || 0)} of ${gb(m.total || 0)} downloaded`}</span>
        </span>
        <button className="btn small" onClick={onResume}>{m.state === 'failed' ? 'Try again' : 'Resume'}</button>
        <button className="iconbtn" aria-label={`More for ${m.name}`} onClick={(e) => menu(e.clientX, e.clientY, e.currentTarget)}><Icon name="more" size={15} /></button>
        {radio}
      </div>
    );
  return (
    <div className="grow" data-model-row={m.id} onContextMenu={(e) => (e.preventDefault(), menu(e.clientX, e.clientY, e.currentTarget))}>
      <span className="frow-name">
        <b>{m.name}</b>
        <span className={testing ? '' : 'im-ok'}>{testing ? 'Making a test image…' : `Ready${variant ? ` · ${variant.name}` : ''}${m.testSeconds !== undefined ? ` · test image took ${m.testSeconds} s` : ''}`}</span>
      </span>
      <button
        className="btn small quiet"
        disabled={testing}
        onClick={async () => {
          setTesting(true);
          await act(() => api('POST', `/api/image-models/${m.id}/test`));
          setTesting(false);
        }}
      >
        Make a test image
      </button>
      <button className="iconbtn" aria-label={`More for ${m.name}`} onClick={(e) => menu(e.clientX, e.clientY, e.currentTarget)}><Icon name="more" size={15} /></button>
      {radio}
    </div>
  );
}

/** "about 6 min left", from how fast the last few seconds went. */
function useEta(done?: number, total?: number) {
  const samples = useRef<{ t: number; d: number }[]>([]);
  if (done === undefined || !total) {
    samples.current = [];
    return '';
  }
  const now = Date.now();
  const s = samples.current;
  if (!s.length || s[s.length - 1].d !== done) s.push({ t: now, d: done });
  while (s.length > 2 && now - s[0].t > 20000) s.shift();
  if (s.length < 3) return '';
  const rate = (s[s.length - 1].d - s[0].d) / ((s[s.length - 1].t - s[0].t) / 1000);
  if (rate <= 0) return '';
  const secs = (total - done) / rate;
  return secs < 90 ? 'about a minute left' : secs < 3600 ? `about ${Math.round(secs / 60)} min left` : `about ${(secs / 3600).toFixed(1)} h left`;
}

type Filter = 'all' | 'fits' | 'installed';
type Pick = { kind: 'catalog'; id: string } | { kind: 'hub'; row: HubModel };

/** Browse models: the app's list and a live Hugging Face search, side by side with the picked model's details. */
function Browse({ view, onBack, onInstall, onServer }: { view: ImageMakersView; onBack: () => void; onInstall: (m: LocalModelView) => void; onServer: () => void }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [hub, setHub] = useState<{ q: string; rows: HubModel[]; error?: string } | null>(null);
  const [pick, setPick] = useState<Pick | null>(view.local[0] ? { kind: 'catalog', id: view.local[0].id } : null);
  const text = q.trim().toLowerCase();

  // Hugging Face as you type, a moment after you stop.
  useEffect(() => {
    if (filter === 'installed') return;
    const want = q.trim();
    const t = setTimeout(() => {
      api<{ hub: HubModel[]; error?: string }>('GET', '/api/image-models/search?q=' + encodeURIComponent(want))
        .then((r) => setHub({ q: want, rows: r.hub, error: r.error }))
        .catch((e) => setHub({ q: want, rows: [], error: (e as Error).message }));
    }, want ? 300 : 0);
    return () => clearTimeout(t);
  }, [q, filter]);

  const fitsModel = (m: LocalModelView) => m.variants.some((v) => fits(v, view.mac).ok);
  const catalog = view.local.filter(
    (m) =>
      (!text || `${m.name} ${m.by} ${m.does} ${m.repos.join(' ')}`.toLowerCase().includes(text)) &&
      (filter !== 'installed' || m.state !== 'none') &&
      (filter !== 'fits' || fitsModel(m)),
  );
  const hubRows = filter === 'installed' ? [] : (hub?.rows || []).filter((r) => filter !== 'fits' || (r.catalog && fitsModel(view.local.find((m) => m.id === r.catalog)!)));
  const searching = filter !== 'installed' && (!hub || hub.q !== q.trim());
  const picked = pick?.kind === 'catalog' ? view.local.find((m) => m.id === pick.id) : pick?.kind === 'hub' && pick.row.catalog ? view.local.find((m) => m.id === pick.row.catalog) : undefined;

  const tag = (m: LocalModelView) =>
    m.state === 'ready' ? <span className="mcp-tag done">Installed</span>
    : m.state === 'installing' ? <span className="mcp-tag">Installing</span>
    : m.state === 'paused' || m.state === 'failed' ? <span className="mcp-tag">Stopped</span>
    : fitsModel(m) ? <span className="mcp-tag im-go">Ready to install</span>
    : m.variants.some((v) => fits(v, view.mac).mem !== false) ? <span className="mcp-tag">Needs more disk</span>
    : <span className="mcp-tag">Too big for this {MAC}</span>;

  return (
    <div className="set-detail im-browse" data-model-browser>
      <div className="im-head">
        <button className="btn small quiet" onClick={onBack}><Icon name="back" size={13} /> Agents and models</button>
        <h2 className="set-h">Browse models</h2>
        <span className="faint" style={{ fontSize: 13 }}>{view.mac.memoryGB} GB memory · {gb(view.mac.freeBytes)} free</span>
      </div>
      <div className="im-cols">
        <div className="im-list">
          <label className="set-search" style={{ margin: 0 }}>
            <Icon name="search" size={14} />
            <input autoFocus placeholder="Search, or paste a Hugging Face name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search models" />
          </label>
          <div className="mcp-cats" role="tablist">
            {(['all', 'fits', 'installed'] as Filter[]).map((f) => (
              <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'fits' ? `Fits this ${MAC}` : 'Installed'}</button>
            ))}
          </div>
          <div className="im-results">
            {(catalog.length > 0 || filter !== 'installed') && (
              <div className="gcap"><span>{filter === 'installed' ? `On this ${MAC}` : 'Image models in the app'}</span><span>{filter === 'installed' ? '' : 'one click to install'}</span></div>
            )}
            {catalog.map((m) => (
              <button key={m.id} className="im-item" aria-selected={pick?.kind === 'catalog' && pick.id === m.id} onClick={() => setPick({ kind: 'catalog', id: m.id })} data-catalog-item={m.id}>
                <span className="im-av">{m.by[0]}</span>
                <span className="t"><b>{m.name}</b><span>{m.by} · from {gb(Math.min(...m.variants.map((v) => v.bytes)))}</span></span>
                {tag(m)}
              </button>
            ))}
            {catalog.length === 0 && filter !== 'installed' && <p className="faint im-empty">Nothing in the app's list matches.</p>}
            {filter === 'installed' && catalog.length === 0 && <p className="faint im-empty">No models on this {MAC} yet.</p>}
            {filter !== 'installed' && (
              <>
                <div className="gcap" style={{ marginTop: 10 }}><span>From Hugging Face</span><span>{searching ? 'Searching…' : q.trim() ? '' : 'Most downloaded'}</span></div>
                {hub?.error && <p className="faint im-empty">{hub.error} The app's own list still works.</p>}
                {!hub?.error && !searching && hubRows.length === 0 && <p className="faint im-empty">No Hugging Face match{q.trim() ? ` for “${q.trim()}”` : ''}.</p>}
                {hubRows.map((r) => (
                  <button key={r.id} className="im-item" aria-selected={pick?.kind === 'hub' && pick.row.id === r.id} onClick={() => setPick({ kind: 'hub', row: r })} data-hub-item={r.id}>
                    <span className="im-av">{r.author[0]?.toUpperCase()}</span>
                    <span className="t"><b>{r.id}</b><span>{r.author} · {count(r.downloads)} downloads</span></span>
                    {r.catalog ? <span className="mcp-tag im-go">In the app</span> : <span className="mcp-tag">No runner</span>}
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
        <div className="im-detail">
          {picked ? (
            <ModelDetail m={picked} mac={view.mac} via={pick?.kind === 'hub' ? pick.row.id : undefined} onInstall={() => onInstall(picked)} />
          ) : pick?.kind === 'hub' ? (
            <HubDetail row={pick.row} onServer={onServer} />
          ) : (
            <p className="faint" style={{ margin: 0 }}>Pick a model to see its sizes.</p>
          )}
        </div>
      </div>
    </div>
  );
}

const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function ModelDetail({ m, mac, via, onInstall }: { m: LocalModelView; mac: ImageMakersView['mac']; via?: string; onInstall: () => void }) {
  const any = m.variants.some((v) => fits(v, mac).ok);
  return (
    <div className="im-det" data-model-detail={m.id}>
      <div>
        <h3>{m.name}</h3>
        <span className="faint" style={{ fontSize: 13 }}>
          {m.by} · <a href={m.page} target="_blank" rel="noreferrer">View on Hugging Face</a>
        </span>
      </div>
      {via && <p className="im-note">{via} is covered by this entry. Installing gets every file it needs.</p>}
      <dl className="im-facts">
        <dt>Does</dt><dd>{m.does}</dd>
        <dt>Runs with</dt><dd><a href={m.runner.source} target="_blank" rel="noreferrer">{m.runner.name}</a>{m.runner.packages[0].includes('==') ? ` ${m.runner.packages[0].split('==')[1]}` : ''}</dd>
      </dl>
      <div className="im-vars">
        {m.variants.map((v) => {
          const f = fits(v, mac);
          const mine = m.variant === v.id && m.state !== 'none';
          return (
            <div key={v.id} className="im-var">
              <b>{v.name}</b>
              <span>
                {gb(v.bytes)} download · {v.memoryGB === null ? "memory use not given" : `about ${v.memoryGB} GB memory`} ·{' '}
                {mine ? (m.state === 'ready' ? 'installed' : 'started') : !f.disk ? 'not enough free disk' : f.mem === false ? `needs more memory than this ${MAC} has` : f.mem ? <span className="im-ok">fits this {MAC}</span> : 'should fit on disk'}
              </span>
            </div>
          );
        })}
      </div>
      <div className="im-lic">
        <b>{m.licence.name}.</b> {m.licence.summary} <a href={m.licence.url} target="_blank" rel="noreferrer">Read the licence</a>
      </div>
      <div className="mcp-sheet-foot" style={{ justifyContent: 'flex-start' }}>
        {m.state === 'ready' ? (
          <span className="im-ok" style={{ fontSize: 14 }}><Icon name="check" size={13} sw={2.2} /> Installed</span>
        ) : m.state === 'installing' ? (
          <span className="faint" style={{ fontSize: 14 }}>Installing. Progress is under Agents and models.</span>
        ) : (
          <button className="btn small" disabled={!any} onClick={onInstall} data-install-open>{m.state === 'none' ? 'Install…' : 'Resume…'}</button>
        )}
      </div>
    </div>
  );
}

function HubDetail({ row, onServer }: { row: HubModel; onServer: () => void }) {
  const url = `https://huggingface.co/${row.id}`;
  return (
    <div className="im-det" data-hub-detail={row.id}>
      <div>
        <h3 style={{ overflowWrap: 'anywhere' }}>{row.id}</h3>
        <span className="faint" style={{ fontSize: 13 }}>{row.author} · {count(row.downloads)} downloads · {count(row.likes)} likes</span>
      </div>
      <p className="im-note">The app has no runner for this model, so it can't install it. If you run it yourself in a tool that answers OpenAI's images API, add that as your own server.</p>
      <div className="mcp-sheet-foot" style={{ justifyContent: 'flex-start' }}>
        <button className="btn small quiet" onClick={onServer}>Add a server…</button>
        <a className="btn small quiet" href={url} target="_blank" rel="noreferrer">View on Hugging Face</a>
      </div>
    </div>
  );
}

/** Before anything downloads: pick a size, read the licence, accept. */
function InstallSheet({ model, mac, onClose, onInstall }: { model: LocalModelView; mac: ImageMakersView['mac']; onClose: () => void; onInstall: (variant: string, accept: boolean) => Promise<void> }) {
  const first = model.variants.find((v) => v.id === model.variant) || model.variants.find((v) => fits(v, mac).ok) || model.variants[0];
  const [variant, setVariant] = useState(first.id);
  const [accept, setAccept] = useState(!!model.accepted);
  const [busy, setBusy] = useState(false);
  const v = model.variants.find((x) => x.id === variant)!;
  const have = model.variant === variant ? model.done || 0 : 0;
  const f = fits(v, mac, have);
  useEscape(true, onClose);
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mcp-sheet im-sheet" role="dialog" aria-modal="true" aria-label={`Install ${model.name}`} data-install-sheet>
        <h2>{model.state === 'none' ? 'Install' : 'Resume'} {model.name}</h2>
        <div className="im-opts" role="radiogroup" aria-label="Size">
          {model.variants.map((x) => {
            const ok = fits(x, mac, model.variant === x.id ? model.done || 0 : 0);
            return (
              <button key={x.id} role="radio" aria-checked={variant === x.id} className="im-opt" onClick={() => setVariant(x.id)}>
                <span className="cm-radio" />
                <span>
                  <b>{x.name}</b>
                  <span>{gb(x.bytes)} · {x.memoryGB === null ? 'memory use not given' : `about ${x.memoryGB} GB memory while drawing`}{!ok.disk ? ' · not enough free disk' : ok.mem === false ? ` · too big for this ${MAC}` : ''}</span>
                  <span>{x.detail}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="im-lic">
          <b>{model.licence.name}.</b> {model.licence.summary} <a href={model.licence.url} target="_blank" rel="noreferrer">Read the licence</a>
        </div>
        {model.accepted ? (
          <span className="faint" style={{ fontSize: 13 }}>You accepted the licence before.</span>
        ) : (
          <label className="im-check">
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
            I accept the licence
          </label>
        )}
        <p style={{ fontSize: 13 }}>The app also gets its own Python and {model.runner.name}. You can close Settings while it downloads; Pause keeps what's done.</p>
        <div className="mcp-sheet-foot" style={{ alignItems: 'center' }}>
          <span className="faint" style={{ flex: 1, fontSize: 13 }}>{f.disk ? `Uses ${gb(v.bytes - have)} of ${gb(mac.freeBytes)} free` : `Needs ${gb(v.bytes - have)}, ${gb(mac.freeBytes)} free`}</span>
          <button className="btn small quiet" onClick={onClose}>Cancel</button>
          <button
            className="btn small"
            disabled={!accept || !f.disk || busy}
            data-install
            onClick={async () => {
              setBusy(true);
              await onInstall(variant, accept);
              setBusy(false);
            }}
          >
            {model.state === 'none' ? 'Install' : 'Resume'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Your own server: a name, its address, and a model name if it serves more than one. */
function ServerSheet({ onClose, onAdd }: { onClose: () => void; onAdd: (b: { name: string; url: string; model: string }) => Promise<void> }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  useEscape(true, onClose);
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="mcp-sheet" role="dialog" aria-modal="true" aria-label="Add an image server" data-server-sheet onSubmit={(e) => (e.preventDefault(), void onAdd({ name, url, model }))}>
        <h2>Add an image server</h2>
        <p>A server you run that answers OpenAI's images API (POST /v1/images/generations). The app sends it the prompt and size.</p>
        <div className="group">
          <div className="grow"><label className="lbl" htmlFor="is-name">Name</label><input id="is-name" className="set-field" placeholder="Studio PC" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grow"><label className="lbl" htmlFor="is-url">Address</label><input id="is-url" className="set-field" autoFocus placeholder="http://localhost:8080" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
          <div className="grow"><label className="lbl" htmlFor="is-model">Model</label><input id="is-model" className="set-field" placeholder="Optional" value={model} onChange={(e) => setModel(e.target.value)} /></div>
        </div>
        <div className="mcp-sheet-foot">
          <button type="button" className="btn small quiet" onClick={onClose}>Cancel</button>
          <button className="btn small" disabled={!url.trim()}>Add</button>
        </div>
      </form>
    </div>
  );
}

