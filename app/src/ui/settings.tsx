import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { backdropRef } from './backdrop';
import type { AgentId, DevView, FoundMcpView, McpCatalogEntry, McpServer, McpToolRule, McpUseBy, NotifyPrefs, Project } from '../shared/types';
import { AUTOFIX_TRIES } from '../shared/types';
import { formatBytes } from '../shared/format';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { Icon } from './ui';
import { AccountsSection, ClaudeCodeUpdate } from './dialogs';
import { ImageMakersSettings } from './image-makers';
import { UsageSettings } from './usage-settings';
import { ComputersSettings } from './computers';
import { RoutinesSettings } from './routines';
import { AboutSettings, DaemonUpdateNotice } from './app-update';
import { CopiesStorage } from './copy-ui';
import { Glide } from './motion';
import { confirmFirst, copyText, onMenu, toast, copyToast } from './menu';
import { LoadFailed, useLoaded } from './load-failed';
import { SavedMark, useSaved } from './saved-mark';
import { AgentMark } from './agents';
import { ConnectSheet, Gallery, GoogleSetup, GrafanaSheet, LaterPage, Mono, useCatalog, type AddKind } from './mcp-gallery';
import { Foam } from './surf';
import { isMac, SHOW_IN_FINDER, vault, MAC } from './platform';
import { setTheme, themeMode, type ThemeMode } from './theme';
import { RemoteAccountDetail } from './remote-accounts';

export type SettingsSection = 'general' | 'accounts' | 'models' | 'usage' | 'mcp' | 'computers' | 'routines' | 'storage' | 'devices' | 'developer' | 'about';

type NavTab = 'general' | 'models' | 'usage' | 'mcp' | 'routines' | 'accounts' | 'advanced';

const NAV_TABS: { id: NavTab; label: string; icon: ReactNode }[] = [
  { id: 'general', label: 'General', icon: <Icon name="sliders" size={16} /> },
  { id: 'models', label: 'AI', icon: <Icon name="layers" size={16} /> },
  { id: 'usage', label: 'Usage', icon: <Icon name="chart-column" size={16} /> },
  { id: 'mcp', label: 'Apps', icon: <Icon name="plug" size={16} /> },
  { id: 'routines', label: 'Routines', icon: <Icon name="clock" size={16} /> },
  { id: 'accounts', label: 'Account', icon: <Icon name="person" size={16} /> },
  { id: 'advanced', label: 'Advanced', icon: <Icon name="settings" size={16} /> },
];

/** Maps any legacy or deep-linked SettingsSection onto one of the seven sections. About lives under General. */
function navOf(s: SettingsSection): NavTab {
  if (s === 'models') return 'models';
  if (s === 'usage') return 'usage';
  if (s === 'about' || s === 'general') return 'general';
  if (s === 'routines') return 'routines';
  if (s === 'devices' || s === 'accounts') return 'accounts';
  if (s === 'computers' || s === 'storage' || s === 'developer') return 'advanced';
  return 'mcp';
}

export const USE_BY_LABEL: Record<McpUseBy, string> = { all: 'All', tasks: 'Tasks only', lead: 'Chat only' };
const RULE_LABEL: Record<McpToolRule, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

/** Settings: seven sections on the left and a spacious single-column detail view on the right. */
export function Settings({ ctx, section, onSection, onClose, closing }: { ctx: Ctx; section: SettingsSection; onSection: (s: SettingsSection) => void; onClose: () => void; closing?: boolean }) {
  useEscape(!closing, onClose);
  const activeTab = navOf(section);
  const remote = ctx.remoteAccount || null;
  const hostName = remote?.host?.name || 'your remote computer';
  const remoteOnlyNote = (what: string) => (
    <div className="group">
      <div className="grow dv-row">
        <span className="frow-name dv-text">
          <b>Managed on {hostName}</b>
          <span>{what} stay on {hostName} so secrets and local programs never leave that computer.</span>
        </span>
      </div>
    </div>
  );
  return (
    <div ref={backdropRef} className={'backdrop' + (closing ? ' closing' : '')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog setwin" role="dialog" aria-modal="true" aria-label="Settings">
        <Glide items="button" current="[aria-current]" className="set-nav" role="navigation" aria-label="Settings sections">
          <h1>Settings</h1>
          {NAV_TABS.map((s) => (
            <button
              key={s.id}
              aria-current={s.id === activeTab ? 'page' : undefined}
              onClick={() => {
                if (s.id === 'advanced') {
                  if (navOf(section) !== 'advanced') onSection('computers');
                  return;
                }
                onSection(s.id === 'general' && section === 'about' ? 'about' : s.id);
              }}
            >
              {s.icon}
              <span>{s.label}</span>
            </button>
          ))}
          <span style={{ flex: 1 }} />
          {remote && (
            <div className="ra-set-badge" data-remote-settings-banner>
              <span className={remote.host?.online ? 'ra-gdot' : 'ra-offdot'} aria-hidden="true" />
              <span><b>{remote.label}</b> · {hostName}</span>
            </div>
          )}
          {ctx.acc.engine === 'fake' && <p className="faint" style={{ margin: '0 10px', fontSize: 13 }}>Running on the fake engine. No agent calls are made.</p>}
        </Glide>
        <div className="set-body">
          {activeTab === 'general' && (
            <Page
              title="General"
              intro={remote ? `Remote settings for ${remote.label} on ${hostName}.` : 'How Surfers looks, what it tells you about, and this copy of the app.'}
            >
              <GeneralSettings ctx={ctx} />
              {!remote && (
                <div>
                  <div className="gcap"><span>About</span></div>
                  <AboutSettings ctx={ctx} />
                  <DaemonUpdateNotice ctx={ctx} />
                  <ClaudeCodeUpdate ctx={ctx} />
                </div>
              )}
            </Page>
          )}
          {activeTab === 'models' && (
            remote ? (
              <Page title="AI" intro={`Connected AIs on ${hostName}.`}>
                {remoteOnlyNote('AI sign-ins, API keys and CLI installs')}
              </Page>
            ) : (
              <ImageMakersSettings ctx={ctx} />
            )
          )}
          {activeTab === 'usage' && <UsageSettings ctx={ctx} />}
          {activeTab === 'mcp' && (
            remote ? (
              <Page title="Apps" intro={`Connectors and MCP servers on ${hostName}.`}>
                {remoteOnlyNote('Connectors, OAuth sign-ins and MCP secrets')}
              </Page>
            ) : (
              <McpSettings ctx={ctx} />
            )
          )}
          {activeTab === 'routines' && (
            <Page title="Routines" intro="Work that runs on a schedule, without you starting it.">
              <RoutinesSettings ctx={ctx} />
            </Page>
          )}
          {activeTab === 'advanced' && (
            <Page
              title="Advanced"
              intro={remote ? `Sandboxes and task copies on ${hostName}.` : 'Sandboxes your crew can browse in, and the copies and data kept on this computer.'}
              subtabs={
                <div className="set-subtabs" role="tablist" aria-label="Advanced">
                  <button type="button" role="tab" aria-selected={section !== 'storage' && section !== 'developer'} className={section !== 'storage' && section !== 'developer' ? 'on' : ''} onClick={() => onSection('computers')}>
                    Sandboxes
                  </button>
                  <button type="button" role="tab" aria-selected={section === 'storage'} className={section === 'storage' ? 'on' : ''} onClick={() => onSection('storage')}>
                    Storage
                  </button>
                  {!remote && ctx.acc.devTools && (
                    <button type="button" role="tab" aria-selected={section === 'developer'} className={section === 'developer' ? 'on' : ''} onClick={() => onSection('developer')}>
                      Developer
                    </button>
                  )}
                </div>
              }
            >
              {!remote && section === 'developer' && ctx.acc.devTools ? (
                <DeveloperSettings ctx={ctx} />
              ) : section === 'storage' ? (
                <>
                  {!remote && <YourData ctx={ctx} />}
                  <CopiesStorage ctx={ctx} />
                </>
              ) : (
                <ComputersSettings ctx={ctx} />
              )}
            </Page>
          )}
          {activeTab === 'accounts' && (
            <Page
              title="Account"
              intro={remote ? `How ${remote.label} connects to this ${MAC}.` : 'Your Surfers account, paired devices, and connected Git accounts.'}
            >
              {remote ? (
                <RemoteAccountDetail
                  account={remote}
                  onBackLocal={() => {
                    ctx.switchAccount?.(null);
                    onClose();
                  }}
                />
              ) : (
                <AccountsSection ctx={ctx} />
              )}
            </Page>
          )}
          <button className="iconbtn set-close" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

const THEMES: { id: ThemeMode; label: string }[] = [
  { id: 'system', label: 'Match system' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];
const NOTIFY: { id: keyof NotifyPrefs; label: string; note: string }[] = [
  { id: 'needs', label: 'Needs you', note: 'A question or a permission is waiting on you' },
  { id: 'ready', label: 'Ready', note: 'A task finished and is ready to look at' },
  { id: 'done', label: 'Replies and Resolved', note: 'A crew member replied, or a task was resolved' },
];

/**
 * A switch for a setting kept on the server: it moves the moment you press it, and goes back if the save failed
 * (ctx.run has said why). Your press shows until the app's state has the same answer.
 */
function SavedSwitch({ on, label, onSet }: { on: boolean; label: string; onSet: (v: boolean) => Promise<boolean> }) {
  const [want, setWant] = useState<boolean | null>(null);
  useEffect(() => {
    if (want === on) setWant(null);
  }, [on, want]);
  return (
    <input
      type="checkbox"
      className="cm-switch"
      aria-label={label}
      checked={want ?? on}
      onChange={(e) => {
        const v = e.target.checked;
        setWant(v);
        void onSet(v).then((ok) => !ok && setWant(null));
      }}
    />
  );
}

/** Appearance (kept on this computer) and which things notify (kept with the app's settings, so the phone follows). */
function GeneralSettings({ ctx }: { ctx: Ctx }) {
  const [mode, setMode] = useState<ThemeMode>(themeMode());
  const prefs = ctx.snap.settings?.notify || {};
  const remote = !!ctx.remoteAccount;
  return (
    <>
      <div>
        <div className="gcap"><span>Appearance</span></div>
        <div className="group">
          <div className="grow">
            <span className="frow-name">
              <b>Theme</b>
              <span>Artifacts and Apps keep following your system</span>
            </span>
            <div className="set-seg set-theme" role="radiogroup" aria-label="Theme">
              {THEMES.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={mode === t.id} aria-selected={mode === t.id} onClick={() => (setTheme(t.id), setMode(t.id))}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      {!remote && (
        <div>
          <div className="gcap"><span>Notifications</span><span>On this computer and your iPhone</span></div>
          {/* The switches can be on while the system keeps every notification back: say so, and where to fix it. */}
          {ctx.acc.systemNotifications === 'denied' && (
            <p className="notify-off" role="status" data-notify-off>
              <Icon name="warn" size={16} />
              <span>Notifications for Surfers are off in System Settings, so nothing shows on this {MAC}. Turn them on under Notifications, Surfers.</span>
            </p>
          )}
          <div className="group">
            {NOTIFY.map((n) => (
              <label key={n.id} className="grow" style={{ cursor: 'pointer' }}>
                <span className="frow-name">
                  <b>{n.label}</b>
                  <span>{n.note}</span>
                </span>
                <SavedSwitch label={n.label} on={prefs[n.id] !== false} onSet={(v) => ctx.run(() => api('PATCH', '/api/settings', { notify: { [n.id]: v } }))} />
              </label>
            ))}
          </div>
          <p className="set-note faint">To quiet one crew member, right-click it in the sidebar and pick Mute notifications.</p>
        </div>
      )}
      {!remote && (
        <div>
          <div className="gcap"><span>Stay reachable</span></div>
          <div className="group">
            <label className="grow" style={{ cursor: 'pointer' }}>
              <span className="frow-name">
                <b>Keep this {MAC} awake while plugged in</b>
                <span>Prevents sleep on power so your work computer and iPhone can always reach Surfers.</span>
              </span>
              <SavedSwitch
                label={`Keep this ${MAC} awake while plugged in`}
                on={!!ctx.snap.settings?.keepAwake}
                onSet={(v) => ctx.run(() => api('PATCH', '/api/settings', { keepAwake: v }))}
              />
            </label>
          </div>
        </div>
      )}
      <div>
        <div className="gcap"><span>Pull requests</span></div>
        <div className="group">
          <label className="grow" style={{ cursor: 'pointer' }}>
            <span className="frow-name">
              <b>Fix failing CI automatically</b>
              <span>When a check fails on a crew member's pull request, they read the log, fix it and push. Up to {AUTOFIX_TRIES} tries per pull request.</span>
            </span>
            <SavedSwitch
              label="Fix failing CI automatically"
              on={ctx.snap.settings?.prAutofix !== false}
              onSet={(v) => ctx.run(() => (remote ? api('PATCH', '/api/settings/pr-autofix', { on: v }) : api('PATCH', '/api/settings', { prAutofix: v })))}
            />
          </label>
        </div>
        <p className="set-note faint">To turn it off for one pull request, open its ⋯ menu in the PR panel.</p>
      </div>
    </>
  );
}

function Page({ title, intro, subtabs, children }: { title: string; intro?: string; subtabs?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-detail">
      <div className="set-narrow">
        <div>
          <h2 className="set-h">{title}</h2>
          {intro && <p className="set-intro">{intro}</p>}
        </div>
        {subtabs}
        {children}
      </div>
    </div>
  );
}

/* ───────────── MCP servers ───────────── */

/** "Found 4 servers in your other AI tools": only while there are some you haven't brought in. */
function FoundBanner({ ctx }: { ctx: Ctx }) {
  const [found, setFound] = useState<FoundMcpView | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => void api<FoundMcpView>('GET', '/api/mcp/found').then(setFound, () => setFound(null));
  useEffect(load, [(ctx.snap.mcpServers || []).length]);
  if (!found?.count && !open) return null;
  return (
    <>
      {!!found?.count && (
        <div className="mcp-found" data-mcp-found>
          <span><b>Found {found.count} {found.count === 1 ? 'server' : 'servers'} in your other AI tools</b>{found.tools.map((t) => t.label).join(', ')}</span>
          <button className="btn small" onClick={() => setOpen(true)}>Import…</button>
        </div>
      )}
      {open && found && <ImportSheet ctx={ctx} found={found} onClose={() => (setOpen(false), load())} />}
    </>
  );
}

const TOOL_LABEL: Record<FoundMcpView['tools'][number]['tool'], string> = { 'claude-code': 'Claude Code', codex: 'Codex', grok: 'Grok Build', gemini: 'Gemini CLI' };
const TOOL_AGENT: Record<FoundMcpView['tools'][number]['tool'], AgentId> = { 'claude-code': 'claude', codex: 'codex', grok: 'grok', gemini: 'gemini' };

/**
 * Import from your AI tools: each tool's servers with a box to tick. Ones you already have are skipped.
 * Nothing changes in those tools; secrets go to the Keychain like any other server's.
 */
function ImportSheet({ ctx, found, onClose }: { ctx: Ctx; found: FoundMcpView; onClose: () => void }) {
  const key = (t: string, n: string) => t + '/' + n;
  const [picked, setPicked] = useState<Set<string>>(() => new Set(found.tools.flatMap((t) => t.servers.filter((x) => !x.have).map((x) => key(t.tool, x.name)))));
  const [busy, setBusy] = useState(false);
  const missing = (Object.keys(TOOL_LABEL) as FoundMcpView['tools'][number]['tool'][]).filter((t) => !found.tools.some((x) => x.tool === t));
  useEscape(true, onClose);
  const toggle = (k: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });
  const go = async () => {
    setBusy(true);
    const picks = [...picked].map((k) => ({ tool: k.split('/')[0], name: k.split('/').slice(1).join('/') }));
    const ok = await ctx.run(async () => {
      const added = await api<McpServer[]>('POST', '/api/mcp/found', { picks });
      toast(`Imported ${added.length} ${added.length === 1 ? 'server' : 'servers'}`);
    });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mcp-sheet im-sheet" role="dialog" aria-modal="true" aria-label="Import from your AI tools" data-import-sheet>
        <h2>Import from your AI tools</h2>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--ink2)' }}>Found on this {MAC}. Pick what to bring. Nothing changes in those tools, and every AI here can use what you import.</p>
        {found.tools.map((t) => (
          <div key={t.tool}>
            <div className="gcap"><span className="row" style={{ gap: 6 }}><AgentMark id={TOOL_AGENT[t.tool]} />{t.label}</span><span title={t.file}>{t.servers.length} {t.servers.length === 1 ? 'server' : 'servers'}</span></div>
            <div className="group">
              {t.servers.map((x) => (
                <label key={x.name + x.line} className={'grow np-folder' + (x.have ? ' is-have' : '')}>
                  <input type="checkbox" className="np-check" disabled={x.have} checked={!x.have && picked.has(key(t.tool, x.name))} onChange={() => toggle(key(t.tool, x.name))} />
                  <span className="frow-name" style={{ whiteSpace: 'normal' }}><b>{x.name}</b><span>{x.have ? 'Already here, skipped' : (x.kind === 'remote' ? 'Remote · ' : 'Command · ') + x.line + (x.secrets.length ? ` · brings ${x.secrets.join(', ')}` : '')}</span></span>
                </label>
              ))}
            </div>
          </div>
        ))}
        {missing.length > 0 && (
          <div className="gcap"><span className="row" style={{ gap: 6 }}>{missing.map((t) => <span key={t} className="row" style={{ gap: 4 }}><AgentMark id={TOOL_AGENT[t]} />{TOOL_LABEL[t]}</span>)}</span><span>Nothing found</span></div>
        )}
        <div className="mcp-sheet-foot">
          <button className="btn small quiet" onClick={onClose}>Cancel</button>
          <button className="btn small" disabled={!picked.size || busy} onClick={() => void go()}>Import {picked.size}</button>
        </div>
      </div>
    </div>
  );
}

function dotClass(s: McpServer) {
  if (s.signIn?.state === 'waiting') return 'busy';
  if (s.status === 'needs-auth' && s.auth) return 'need';
  return s.status === 'connected' ? 'on' : s.status === 'checking' ? 'busy' : s.status === 'unknown' ? '' : 'bad';
}

function kindText(s: McpServer) {
  if (s.kind === 'local') return 'Local';
  if (s.auth === 'oauth' && s.status === 'connected') return 'Signed in';
  if (s.auth === 'github' && s.status === 'connected') return 'GitHub account';
  return 'Remote';
}

function statusText(s: McpServer) {
  if (s.signIn?.state === 'waiting') return 'Signing in…';
  if (s.status === 'checking') return 'Checking';
  if (s.status === 'needs-auth') return s.auth ? 'Sign in again' : 'Needs sign-in';
  if (s.status === 'failed') return "Couldn't connect";
  if (s.status === 'unknown') return 'Not checked yet';
  return `${s.tools.length} ${s.tools.length === 1 ? 'tool' : 'tools'}`;
}

function useSecretsSet(servers: McpServer[]) {
  const [set, setSet] = useState<Record<string, string[]>>({});
  const sig = servers.map((s) => s.id + ':' + s.secrets.join(',')).join('|');
  useEffect(() => {
    let on = true;
    api<Record<string, string[]>>('GET', '/api/mcp/secrets').then((r) => on && setSet(r)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, [sig]);
  return set;
}

type McpView = 'home' | string | 'new' | `own:${AddKind}` | `setup:${string}`;

function McpSettings({ ctx }: { ctx: Ctx }) {
  const servers = ctx.snap.mcpServers || [];
  const [sel, setSel] = useState<McpView>('home');
  const [sheet, setSheet] = useState<{ entry: McpCatalogEntry | null; serverId?: string; form?: boolean } | null>(null);
  const { cat } = useCatalog();
  // When no servers are connected yet and at home, go straight to the spacious list + gallery CTA.
  const view: McpView = sel === 'home' && servers.length === 0 ? 'new' : sel;
  const current = view !== 'home' ? servers.find((s) => s.id === view) : undefined;
  const saved = useSecretsSet(servers);
  const entryOf = (id: string) => cat?.entries.find((e) => e.id === id);
  const pick = (e: McpCatalogEntry) => {
    const had = servers.find((s) => s.catalogId === e.id);
    if (had?.status === 'connected') return setSel(had.id);
    if (e.auth === 'google' && !cat?.googleRelay) return setSel(`setup:${e.id}`);
    if (e.auth === 'later') return setSel(`setup:${e.id}`);
    setSheet({ entry: e, form: !!e.form });
  };
  const setupEntry = view.startsWith('setup:') ? entryOf(view.slice(6)) : undefined;
  return (
    <>
      {current ? (
        <ServerDetail
          key={current.id}
          ctx={ctx}
          s={current}
          saved={saved[current.id] || []}
          onBack={() => setSel('home')}
          onRemoved={() => setSel('home')}
          onSignIn={() => setSheet({ entry: current.catalogId ? entryOf(current.catalogId) || null : null, serverId: current.id })}
        />
      ) : view.startsWith('own:') ? (
        <AddServer key={view} ctx={ctx} initial={view.slice(4) as AddKind} onBack={() => setSel('new')} onAdded={(id) => setSel(id)} />
      ) : setupEntry?.auth === 'google' ? (
        <GoogleSetup
          key={setupEntry.id}
          ctx={ctx}
          entry={setupEntry}
          onBack={() => setSel('new')}
          onSignIn={() => {
            const had = servers.find((s) => s.catalogId === setupEntry.id);
            setSheet({ entry: setupEntry, serverId: had?.id });
          }}
        />
      ) : setupEntry ? (
        <LaterPage entry={setupEntry} onBack={() => setSel('new')} onOwn={(k) => setSel(`own:${k}`)} />
      ) : view === 'new' ? (
        <Gallery
          ctx={ctx}
          onPick={pick}
          onOwn={(k) => setSel(`own:${k}`)}
          onGoogleClient={() => setSel('setup:gmail')}
          onBack={servers.length > 0 ? () => setSel('home') : undefined}
        />
      ) : (
        <div className="set-detail" data-mcp-home>
          <div className="set-narrow">
            <div className="im-title" style={{ paddingRight: 36 }}>
              <div>
                <h2 className="set-h">Apps</h2>
                <p className="set-intro">Apps and MCP servers your crew can use, whichever AI they run on. Turn them on per crew member.</p>
              </div>
              <button className="btn small row" style={{ gap: 6 }} onClick={() => setSel('new')} data-add-mcp>
                <Icon name="plus" size={13} />
                Add
              </button>
            </div>
            <FoundBanner ctx={ctx} />
            <div>
              <div className="gcap">
                <span>Connected ({servers.length})</span>
                <span>Click to configure</span>
              </div>
              <div className="group">
                {servers.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="grow mcp-home-row"
                    onClick={() => setSel(s.id)}
                    onContextMenu={onMenu(() => [
                      ...(s.auth === 'oauth' ? [{ label: 'Sign in again', run: () => setSheet({ entry: s.catalogId ? entryOf(s.catalogId) || null : null, serverId: s.id }) }] : []),
                      { label: 'Check again', run: () => void ctx.run(() => api('POST', `/api/mcp/${s.id}/check`)) },
                      '-',
                      { label: 'Remove…', danger: true, run: () => removeServer(s) },
                    ])}
                    data-mcp={s.name}
                  >
                    {s.catalogId ? <Mono name={s.name} id={s.catalogId} size="sm" /> : <span className={'cm-dot ' + dotClass(s)} />}
                    <span className="frow-name set-stack">
                      <b>{s.name}</b>
                      <span>{kindText(s) + ' · ' + statusText(s)}</span>
                    </span>
                    <span className={'cm-dot ' + dotClass(s)} />
                    <Icon name="fwd" size={14} className="faint" />
                  </button>
                ))}
              </div>
            </div>
            <CliBridgeCard />
          </div>
        </div>
      )}
      {sheet?.form && sheet.entry ? (
        <GrafanaSheet
          key={'form' + sheet.entry.id}
          ctx={ctx}
          entry={sheet.entry}
          onClose={() => setSheet(null)}
          onCloud={() => setSheet({ entry: sheet.entry })}
          onDone={(id) => {
            setSheet(null);
            setSel(id);
          }}
        />
      ) : sheet && (
        <ConnectSheet
          key={(sheet.entry?.id || '') + (sheet.serverId || '')}
          ctx={ctx}
          entry={sheet.entry}
          serverId={sheet.serverId}
          onClose={() => setSheet(null)}
          onDone={(id) => {
            setSheet(null);
            setSel(id);
          }}
        />
      )}
    </>
  );
}

/** Local CLI & MCP bridge card: lets terminal Claude Code, Codex, or Cursor query Surfers crew, memory, and Apps. */
function CliBridgeCard() {
  const { data: info, error, loading, reload } = useLoaded(() => api<{ cliPath: string; mcpPath: string }>('GET', '/api/cli-bridge'));
  const cap = (
    <div className="gcap">
      <span>{isMac ? 'Terminal' : 'Command line'} &amp; external agents</span>
      <span>Local bridge</span>
    </div>
  );
  if (!info)
    return error ? (
      <div style={{ marginTop: 18 }}>
        {cap}
        <LoadFailed what="the CLI and MCP commands" error={error} loading={loading} onRetry={() => void reload()} />
      </div>
    ) : null;
  const cliCmd = `node "${info.cliPath}" status`;
  const mcpCmd = `claude mcp add surfers -- node "${info.mcpPath}"`;
  return (
    <div style={{ marginTop: 18 }}>
      {cap}
      <div className="group">
        <div className="grow">
          <span className="frow-name set-stack">
            <b>Surfers CLI</b>
            <span className="mono" style={{ fontSize: 12 }}>{cliCmd}</span>
          </span>
          <button type="button" className="btn small quiet" onClick={() => void copyToast(cliCmd, 'CLI command copied')}>
            Copy
          </button>
        </div>
        <div className="grow">
          <span className="frow-name set-stack">
            <b>Connect Claude Code / Codex / Cursor (MCP)</b>
            <span className="mono" style={{ fontSize: 12 }}>{mcpCmd}</span>
          </span>
          <button type="button" className="btn small quiet" onClick={() => void copyToast(mcpCmd, 'MCP command copied')}>
            Copy
          </button>
        </div>
      </div>
    </div>
  );
}

function Select<T extends string>({ value, options, onChange, label, small = true }: { value: T; options: Record<T, string>; onChange: (v: T) => void; label: string; small?: boolean }) {
  return (
    <span className="selectwrap">
      <select className={'select' + (small ? ' small' : '')} aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {(Object.keys(options) as T[]).map((k) => (
          <option key={k} value={k}>{options[k]}</option>
        ))}
      </select>
      <Icon name="chev" size={12} sw={1.6} />
    </span>
  );
}

/** Asks first: the server goes from every project and bot, and its saved secrets are deleted. */
function removeServer(s: McpServer, then?: () => void) {
  confirmFirst({
    title: `Remove ${s.name}?`,
    body:
      s.auth === 'oauth' ? <>It's removed from every crew member, and <b>your sign-in is deleted from this {MAC}</b>.</>
      : s.secrets.length ? <>It's removed from every crew member, and <b>its saved {s.secrets.length === 1 ? 'secret is' : 'secrets are'} deleted</b>.</>
      : "It's removed from every crew member.",
    action: 'Remove',
    done: `Removed ${s.name}`,
    run: async () => {
      await api('DELETE', `/api/mcp/${s.id}`);
      then?.();
    },
  });
}

/** A saved secret is gone once removed, so it asks first. */
function removeSecret(s: McpServer, label: string, run: () => Promise<unknown>) {
  confirmFirst({
    title: `Delete ${s.name}'s ${label === 'Token' ? 'token' : label}?`,
    body: `${s.name} may stop working until you paste it again.`,
    action: 'Delete',
    done: label === 'Token' ? 'Token deleted' : 'Secret deleted',
    run,
  });
}

function SecretRow({ label, saved, onSave, onRemove, placeholder }: { label: string; saved: boolean; onSave: (v: string) => Promise<boolean>; onRemove?: () => void; placeholder?: string }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState('');
  const save = async () => {
    if (!v.trim()) return;
    if (await onSave(v)) {
      setEditing(false);
      setV('');
    }
  };
  if (editing)
    return (
      <div className="grow">
        <span className="lbl mono" style={{ fontSize: 13 }}>{label}</span>
        <input
          autoFocus
          type="password"
          placeholder={placeholder || 'Value'}
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => (e.key === 'Enter' ? void save() : e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setEditing(false)))}
          autoComplete="off"
        />
        <button className="btn small quiet" onClick={() => setEditing(false)}>Cancel</button>
        <button className="btn small" disabled={!v.trim()} onClick={() => void save()}>Save</button>
      </div>
    );
  return (
    <div className="grow">
      <span className={'lbl' + (label === 'Token' ? '' : ' mono')} style={label === 'Token' ? undefined : { fontSize: 13 }}>{label}</span>
      <span style={{ flex: 1, color: 'var(--ink2)', fontSize: 14 }}>{saved ? `Saved in ${vault('Keychain')}` : 'Not set'}</span>
      {saved && onRemove && <button className="btn small quiet" onClick={onRemove}>Remove</button>}
      <button className={'btn small' + (saved ? ' quiet' : '')} onClick={() => setEditing(true)}>{saved ? 'Change' : 'Add'}</button>
    </div>
  );
}

const SHOWN = 12;

function ServerDetail({ ctx, s, saved, onBack, onRemoved, onSignIn }: { ctx: Ctx; s: McpServer; saved: string[]; onBack: () => void; onRemoved: () => void; onSignIn: () => void }) {
  const patch = (b: object) => ctx.run(() => api('PATCH', `/api/mcp/${s.id}`, b));
  const [url, setUrl] = useState(s.url || '');
  const [cmd, setCmd] = useState(commandLine(s));
  // The URL and the command save when you leave them, and say whether they did.
  const urlSaved = useSaved();
  const cmdSaved = useSaved();
  const saveUrl = () => url !== s.url && void urlSaved.save(() => patch({ url }));
  const saveCmd = () => cmd !== commandLine(s) && void cmdSaved.save(() => patch({ commandLine: cmd }));
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [newVal, setNewVal] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const extraSecrets = s.secrets.filter((k) => !(s.kind === 'remote' && k === 'Authorization'));
  const waiting = s.signIn?.state === 'waiting';
  const tools = useMemo(() => s.tools.filter((t) => !q || (t.name + ' ' + t.description).toLowerCase().includes(q.toLowerCase())), [s.tools, q]);
  const shown = all || q ? tools : tools.slice(0, SHOWN);
  const asks = s.tools.filter((t) => (s.rules[t.name] || s.newTools) === 'ask').length;
  return (
    <div className="set-detail" data-mcp-detail={s.name}>
      <div className="set-narrow">
        <button type="button" className="set-back" onClick={onBack}>
          <Icon name="back" size={14} />
          Apps &amp; Tools
        </button>
        <div className="row" style={{ gap: 10, paddingRight: 36 }}>
          {s.catalogId && <Mono name={s.name} id={s.catalogId} />}
          <h2 className="set-h">{s.name}</h2>
          <span className="cm-status"><span className={'cm-dot ' + dotClass(s)} />{s.status === 'connected' ? 'Connected' : statusText(s)}</span>
        </div>
        {waiting && (
          <div className="group" data-signing-in>
            <div className="grow">
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b style={{ fontWeight: 500 }}>Finish signing in in your browser</b><span>This page updates when you're done.</span></span>
              {s.signIn?.state === 'waiting' && s.signIn.url && (
                <button className="btn small quiet" onClick={() => void copyText((s.signIn as { url: string }).url).then((ok) => ok && setCopied(true))}>{copied ? 'Copied' : 'Copy link'}</button>
              )}
              <button className="btn small quiet" onClick={() => void ctx.run(() => api('POST', `/api/mcp/${s.id}/sign-in/cancel`))}>Cancel</button>
            </div>
          </div>
        )}
        {!waiting && s.auth === 'oauth' && s.status === 'needs-auth' && (
          <div className="group mcp-warn" data-sign-in-again>
            <div className="grow">
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
                <b>{s.tools.length ? `Sign in again to keep using ${s.name}` : `Sign in to use ${s.name}`}</b>
                <span>{s.signIn?.state === 'error' ? s.signIn.error : s.error}{s.tools.length ? ` Agents skip ${s.name} until you do.` : ''}</span>
              </span>
              <button className="btn small" onClick={onSignIn}>Sign in</button>
            </div>
          </div>
        )}
        {!waiting && !(s.auth === 'oauth' && s.status === 'needs-auth') && (s.status === 'failed' || s.status === 'needs-auth') && (
          <div className="group">
            <div className="grow">
              <span className="frow-name" style={{ whiteSpace: 'normal' }}><span style={{ color: 'var(--ink2)', fontSize: 14 }}>{s.error}</span></span>
              <button className="btn small quiet" onClick={() => void ctx.run(() => api('POST', `/api/mcp/${s.id}/check`))}>Try again</button>
            </div>
          </div>
        )}
        <div>
          <div className="gcap"><span>Connection</span>{s.kind === 'local' && <span>Runs on this {MAC}</span>}</div>
          <div className="group">
            {s.kind === 'remote' && s.auth ? (
              <>
                <div className="grow" data-account>
                  <span className="lbl">Account</span>
                  <span style={{ flex: 1, color: 'var(--ink)', fontSize: 14 }}>
                    {s.auth === 'github' ? 'Your GitHub account from Accounts' : s.status === 'needs-auth' ? 'Not signed in' : 'Signed in · renews on its own'}
                  </span>
                  {s.auth === 'oauth' && s.status !== 'needs-auth' && (
                    <button
                      className="btn small quiet"
                      onClick={() =>
                        confirmFirst({
                          title: `Sign out of ${s.name}?`,
                          body: `Your sign-in is deleted from this ${MAC}. Agents can't use ${s.name} until you sign in again.`,
                          action: 'Sign out',
                          done: `Signed out of ${s.name}`,
                          run: () => api('POST', `/api/mcp/${s.id}/sign-out`),
                        })
                      }
                    >
                      Sign out
                    </button>
                  )}
                </div>
                <div className="grow">
                  <span className="lbl">URL</span>
                  <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.url}</span>
                </div>
              </>
            ) : s.kind === 'remote' ? (
              <>
                <div className="grow">
                  <label className="lbl" htmlFor="mcp-url">URL</label>
                  <input id="mcp-url" value={url} aria-invalid={urlSaved.state === 'failed' || undefined} onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                  <SavedMark state={urlSaved.state} onRetry={saveUrl} />
                </div>
                <SecretRow label="Token" placeholder="Token" saved={saved.includes('Authorization')} onSave={(token) => patch({ token })} onRemove={() => removeSecret(s, 'Token', () => api('PATCH', `/api/mcp/${s.id}`, { token: '' }))} />
                {s.status === 'needs-auth' && !saved.includes('Authorization') && (
                  <div className="grow">
                    <span className="lbl">Sign in</span>
                    <span style={{ flex: 1, color: 'var(--ink2)', fontSize: 14 }}>Or sign in through your browser, if the server supports it</span>
                    <button className="btn small" onClick={onSignIn}>Sign in</button>
                  </div>
                )}
              </>
            ) : (
              <div className="grow">
                <label className="lbl" htmlFor="mcp-cmd">Command</label>
                <input id="mcp-cmd" className="mono" value={cmd} aria-invalid={cmdSaved.state === 'failed' || undefined} onChange={(e) => setCmd(e.target.value)} onBlur={saveCmd} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                <SavedMark state={cmdSaved.state} onRetry={saveCmd} />
              </div>
            )}
            {!s.auth && extraSecrets.map((k) => (
              <SecretRow key={k} label={k} saved={saved.includes(k)} onSave={(v) => patch({ secrets: { [k]: v } })} onRemove={() => removeSecret(s, k, () => api('PATCH', `/api/mcp/${s.id}`, { secrets: { [k]: '' } }))} />
            ))}
            {s.auth ? null : newKey !== null ? (
              <div className="grow">
                <input autoFocus className="mono set-field" style={{ flex: '0 0 160px' }} placeholder={s.kind === 'local' ? 'NAME' : 'Header'} value={newKey} onChange={(e) => setNewKey(e.target.value)} />
                <input className="set-field" type="password" placeholder="Value" value={newVal} onChange={(e) => setNewVal(e.target.value)} autoComplete="off" />
                <button className="btn small quiet" onClick={() => (setNewKey(null), setNewVal(''))}>Cancel</button>
                <button
                  className="btn small"
                  disabled={!newKey.trim() || !newVal}
                  onClick={() => void patch({ secrets: { [newKey.trim()]: newVal } }).then((ok) => ok && (setNewKey(null), setNewVal('')))}
                >
                  Save
                </button>
              </div>
            ) : (
              <button className="grow cm-add" style={{ fontSize: 14 }} onClick={() => setNewKey('')}>
                <Icon name="plus" size={14} />
                <span>{s.kind === 'local' ? 'Add a secret' : 'Add a header'}</span>
              </button>
            )}
          </div>
          {s.kind === 'local' && <p className="faint set-note">Secrets are passed to the program as environment variables.</p>}
          {s.auth === 'oauth' && <p className="faint set-note">Your sign-in is kept in {vault('the macOS Keychain')}. Agents never see it. Signing out removes it from this {MAC}.</p>}
        </div>
        <div className="set-two">
          <div>
            <div className="gcap"><span>Use by</span></div>
            <div className="group" style={{ height: 'calc(100% - 25px)' }}>
              <div className="grow" style={{ flex: 1 }}>
                <span className="frow-name set-stack"><b style={{ fontWeight: 500 }}>Who can call it</b><span>Tasks only skips the crew member's chat</span></span>
                <Select label="Use by" value={s.useBy} options={USE_BY_LABEL} small={false} onChange={(useBy) => void patch({ useBy })} />
              </div>
            </div>
          </div>
          <div>
            <div className="gcap"><span>New crew members</span></div>
            <div className="group" style={{ height: 'calc(100% - 25px)' }}>
              <label className="grow" style={{ flex: 1, cursor: 'pointer' }}>
                <span className="frow-name set-stack"><b style={{ fontWeight: 500 }}>On by default</b><span>You can still turn it off per project</span></span>
                <input type="checkbox" className="cm-switch" checked={s.onByDefault} onChange={(e) => void patch({ onByDefault: e.target.checked })} />
              </label>
            </div>
          </div>
        </div>
        <div>
          <div className="gcap" style={{ alignItems: 'center' }}>
            <span>Tools</span>
            <span className="row" style={{ gap: 6 }}>
              New tools <Select label="Rule for new tools" value={s.newTools} options={RULE_LABEL} onChange={(newTools) => void patch({ newTools })} />
            </span>
          </div>
          {s.tools.length > SHOWN && (
            <div className="set-search">
              <Icon name="search" size={14} />
              <input placeholder={`Search ${s.tools.length} tools`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tools" />
            </div>
          )}
          <div className="group">
            {!s.tools.length && (
              <div className="grow">
                <span className="faint" style={{ fontSize: 14 }}>{s.status === 'connected' ? 'This server has no tools.' : 'Its tools show here once it connects.'}</span>
              </div>
            )}
            {shown.map((t) => (
              <div className="grow" key={t.name} data-tool={t.name}>
                <b className="mono set-tool">{t.name}</b>
                <span className="set-tool-desc" title={t.description}>{t.description}</span>
                <Select label={'Rule for ' + t.name} value={s.rules[t.name] || s.newTools} options={RULE_LABEL} onChange={(r) => void patch({ rules: { [t.name]: r } })} />
              </div>
            ))}
            {!q && !all && tools.length > SHOWN && (
              <button className="grow cm-add" style={{ fontSize: 14 }} onClick={() => setAll(true)}>Show all {tools.length} tools</button>
            )}
          </div>
          {asks > 0 && <p className="faint set-note">Ask: a task stops and waits for your OK each time. A crew member's own chat can't ask, so it can't use these.</p>}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn small quiet danger-text" onClick={() => removeServer(s, onRemoved)}>Remove {s.name}…</button>
        </div>
      </div>
    </div>
  );
}

function commandLine(s: McpServer) {
  return [s.command || '', ...(s.args || [])].map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

const ADD_TABS: { id: AddKind; label: string }[] = [
  { id: 'url', label: 'Paste a URL' },
  { id: 'cmd', label: 'Run a command' },
  { id: 'json', label: 'Paste JSON' },
];

function countJson(text: string): number | null {
  try {
    const raw = JSON.parse(text);
    const map = raw?.mcpServers ?? raw;
    return map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map).length : null;
  } catch {
    return null;
  }
}

function AddServer({ ctx, initial, onBack, onAdded }: { ctx: Ctx; initial: AddKind; onBack: () => void; onAdded: (id: string) => void }) {
  const [kind, setKind] = useState<AddKind>(initial);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [cmd, setCmd] = useState('');
  const [secrets, setSecrets] = useState<{ k: string; v: string }[]>([]);
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  const found = kind === 'json' ? countJson(json) : null;
  const ready = kind === 'json' ? !!found : !!name.trim() && (kind === 'url' ? !!url.trim() : !!cmd.trim());
  const add = async () => {
    if (!ready) return;
    setBusy(true);
    await ctx.run(async () => {
      if (kind === 'json') {
        const r = await api<McpServer[]>('POST', '/api/mcp/import', { json });
        onAdded(r[0].id);
      } else {
        const body =
          kind === 'url'
            ? { name, kind: 'remote', url, token }
            : { name, kind: 'local', commandLine: cmd, secrets: Object.fromEntries(secrets.filter((x) => x.k.trim()).map((x) => [x.k.trim(), x.v])) };
        const r = await api<McpServer>('POST', '/api/mcp', body);
        onAdded(r.id);
      }
    });
    setBusy(false);
  };
  const enter = (e: React.KeyboardEvent) => e.key === 'Enter' && void add();
  return (
    <div className="set-detail" data-mcp-add>
      <div className="set-narrow">
        <div style={{ paddingRight: 36 }}>
          <h2 className="set-h">Add your own server</h2>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 14 }}>Most services show a URL or a JSON snippet in their setup steps.</p>
        </div>
        <div className="set-seg" role="tablist">
          {ADD_TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={kind === t.id} onClick={() => setKind(t.id)}>{t.label}</button>
          ))}
        </div>
        {kind === 'url' && (
          <>
            <div className="group">
              <div className="grow">
                <label className="lbl" htmlFor="add-name">Name</label>
                <input id="add-name" autoFocus placeholder="Linear" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enter} />
              </div>
              <div className="grow">
                <label className="lbl" htmlFor="add-url">URL</label>
                <input id="add-url" placeholder="https://mcp.example.com/mcp" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={enter} />
              </div>
              <div className="grow">
                <label className="lbl" htmlFor="add-token">Token</label>
                <input id="add-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={enter} autoComplete="off" />
                <span className="faint" style={{ fontSize: 13 }}>Optional</span>
              </div>
            </div>
            <p className="faint set-note">Leave the token empty if the server has a sign-in: you can sign in after adding it. A token is saved in {vault('your Keychain')} and sent as the Authorization header. Agents never see it.</p>
          </>
        )}
        {kind === 'cmd' && (
          <>
            <div className="group">
              <div className="grow">
                <label className="lbl" htmlFor="add-name">Name</label>
                <input id="add-name" autoFocus placeholder="Postgres" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enter} />
              </div>
              <div className="grow">
                <label className="lbl" htmlFor="add-cmd">Command</label>
                <input id="add-cmd" className="mono" placeholder="npx -y @scope/server" value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={enter} />
              </div>
              {secrets.map((x, i) => (
                <div className="grow" key={i}>
                  <span className="lbl">{i === 0 ? 'Secrets' : ''}</span>
                  <input className="mono set-field" style={{ flex: '0 0 170px' }} placeholder="NAME" value={x.k} onChange={(e) => setSecrets(secrets.map((y, j) => (j === i ? { ...y, k: e.target.value } : y)))} />
                  <input className="set-field" type="password" placeholder="Value" value={x.v} onChange={(e) => setSecrets(secrets.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} autoComplete="off" />
                  <button className="x" aria-label="Remove secret" onClick={() => setSecrets(secrets.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button>
                </div>
              ))}
              <button className="grow cm-add" style={{ fontSize: 14 }} onClick={() => setSecrets([...secrets, { k: '', v: '' }])}>
                <Icon name="plus" size={14} />
                <span>Add a secret</span>
              </button>
            </div>
            <p className="muted set-note">This runs on your {MAC} with your access to files. Only add commands you trust.</p>
          </>
        )}
        {kind === 'json' && (
          <>
            <div className="group">
              <div className="grow" style={{ padding: '12px 14px' }}>
                <textarea
                  autoFocus
                  className="mono"
                  rows={10}
                  style={{ fontSize: 13, resize: 'none' }}
                  placeholder={'{\n  "mcpServers": {\n    "sentry": { "type": "http", "url": "https://mcp.sentry.dev/mcp" }\n  }\n}'}
                  value={json}
                  onChange={(e) => setJson(e.target.value)}
                  spellCheck={false}
                  aria-label="Server JSON"
                />
              </div>
            </div>
            <p className="faint set-note">
              {json.trim() && found === null ? "That isn't valid JSON yet." : `The format most MCP servers show in their setup steps. Env and header values go to ${vault('your Keychain')}.`}
            </p>
          </>
        )}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn small quiet" onClick={onBack}>Back</button>
          <button className="btn small" disabled={!ready || busy} onClick={() => void add()}>
            {busy ? 'Adding…' : kind === 'json' && found ? `Add ${found} ${found === 1 ? 'server' : 'servers'}` : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────── In project and bot settings ───────────── */

/** `bare` leaves out the title, for the side panel's MCP servers page, which has its own. */
export function ProjectMcp({ ctx, project, bare }: { ctx: Ctx; project: Project; bare?: boolean }) {
  const servers = ctx.snap.mcpServers || [];
  const on = new Set(project.mcp || []);
  const toggle = (id: string, v: boolean) =>
    void ctx.run(() => api('PATCH', `/api/projects/${project.id}`, { mcp: v ? [...on, id] : [...on].filter((x) => x !== id) }));
  const asking = servers.filter((s) => on.has(s.id) && s.useBy !== 'lead' && (s.newTools === 'ask' || Object.values(s.rules).includes('ask')));
  return (
    <div data-project-mcp>
      <div className="gcap">
        <span>{bare ? '' : 'MCP servers'}</span>
        <button className="linkbtn" style={{ fontSize: 13, color: 'var(--ink3)', fontWeight: 400 }} onClick={() => ctx.openSettings('mcp')}>Manage in Settings</button>
      </div>
      <div className="group">
        {!servers.length && (
          <div className="grow">
            <span className="frow-name"><span style={{ fontSize: 14, color: 'var(--ink2)' }}>No MCP servers yet</span></span>
            <button className="btn small quiet" onClick={() => ctx.openSettings('mcp')}>Add one</button>
          </div>
        )}
        {servers.map((s) => (
          <label className="grow" key={s.id} style={{ cursor: 'pointer' }} data-mcp-switch={s.name}>
            <span className={'cm-dot ' + dotClass(s)} />
            <span className="frow-name"><b>{s.name}</b><span>{USE_BY_LABEL[s.useBy]}</span></span>
            <input type="checkbox" className="cm-switch" aria-label={'Use ' + s.name} checked={on.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
          </label>
        ))}
      </div>
      {asking.length > 0 && (
        <p className="muted set-note" style={{ marginTop: 6 }}>
          {asking.map((s) => s.name).join(', ')} {asking.length === 1 ? 'has' : 'have'} tools set to Ask. Nobody may be watching this crew member, so it will stop and wait for you there.
        </p>
      )}
    </div>
  );
}

/* ───────────── Developer ───────────── */

const KEEP: Record<string, string> = { '1': '1 day', '7': '7 days', '30': '30 days' };

/** "stops in 23 h", "stops in 40 min". */
function stopsIn(until: number): string {
  const min = Math.max(1, Math.round((until - Date.now()) / 60000));
  return min < 60 ? `stops in ${min} min` : `stops in ${Math.round(min / 60)} h`;
}

/** Developer mode: record the raw requests to Claude. Only in builds from source. */
function DeveloperSettings({ ctx }: { ctx: Ctx }) {
  const [v, setV] = useState<DevView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api<DevView>('GET', '/api/dev').then(
      (d) => (setV(d), setError(null)),
      (e) => setError((e as Error).message || "Couldn't load developer settings"),
    );
  useEffect(() => {
    void load();
  }, []);
  const patch = (b: Partial<{ recording: boolean; keepDays: number }>) => void ctx.run(() => api<DevView>('PATCH', '/api/dev', b).then(setV));
  if (!v) {
    if (error) {
      return (
        <div className="group" role="alert">
          <div className="grow">
            <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b>Couldn't load developer settings</b><span>{error}</span></span>
            <button className="btn small quiet" onClick={() => void load()}>Retry</button>
          </div>
        </div>
      );
    }
    return <Foam />;
  }
  return (
    <>
      <div>
        <div className="group">
          <label className="grow cm-share">
            <span className="frow-name">
              <b>Record raw requests</b>
              <span className="dev-wrap">Saves every request the app sends to Claude and every reply, on this {MAC} only. Turns itself off after 24 hours.{ctx.acc.claude.via === 'claude-code' ? ' Runs on your Claude Code sign-in are not recorded.' : ''}</span>
            </span>
            <input type="checkbox" role="switch" className="cm-switch" checked={v.recording} onChange={(e) => patch({ recording: e.target.checked })} />
          </label>
          <div className="grow cm-share">
            <span className="frow-name">
              <b>Keep recordings for</b>
              <span>Older ones are deleted on their own.</span>
            </span>
            <Select label="Keep recordings for" value={String(v.keepDays)} options={KEEP} onChange={(d) => patch({ keepDays: Number(d) })} />
          </div>
          <div className="grow cm-share">
            <span className="frow-name">
              <b>Taken out before saving</b>
              <span className="dev-wrap">Your Claude API key, git sign-ins and the secrets of your MCP servers. File contents and command output are kept as they are.</span>
            </span>
          </div>
        </div>
        <p className="set-note faint">Open a recording with the code icon under a reply.</p>
      </div>
      <div>
        <div className="group">
          <div className="grow cm-share" data-recordings>
            <span className="frow-name">
              <b>Recordings</b>
              <span>
                {v.runs ? `${v.runs} ${v.runs === 1 ? 'turn' : 'turns'} · ${formatBytes(v.bytes)}` : 'None yet'}
                {v.recording && v.until ? ' · ' + stopsIn(v.until) : ''}
              </span>
            </span>
            <button className="btn small quiet" onClick={() => void ctx.run(() => api('POST', '/api/dev/show'))}>{SHOW_IN_FINDER}</button>
            {v.runs > 0 && (
              <button
                className="btn small quiet danger-text"
                onClick={() =>
                  confirmFirst({
                    title: 'Delete all recordings?',
                    body: <>Every saved request and reply is deleted from this {MAC}. <b>Your chats stay.</b></>,
                    action: 'Delete',
                    done: 'Deleted recordings',
                    run: async () => setV(await api<DevView>('DELETE', '/api/dev/recordings')),
                  })
                }
              >
                Delete all…
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/** Settings, Storage: take everything with you, or remove it all from this Mac. */
function YourData({ ctx }: { ctx: Ctx }) {
  const n = ctx.snap.projects.length;
  const [exporting, setExporting] = useState(false);
  const exportAll = async () => {
    if (exporting) return;
    setExporting(true);
    await ctx.run(async () => (await api('POST', '/api/export'), toast('Saved to Downloads')));
    setExporting(false);
  };
  const deleteAll = () =>
    confirmFirst({
      title: 'Delete everything?',
      body: (
        <>
          {n === 1 ? 'Your 1 crew member is' : `All ${n} crew members are`} deleted from this app, with <b>their chats, tasks, memory and Apps</b>, and your MCP servers. Your own folders, git branches and saved keys stay. Export first if you might want any of it.
        </>
      ),
      action: 'Delete everything',
      done: 'Everything was deleted',
      run: () => api('POST', '/api/delete-everything', { confirm: 'delete' }),
    });
  return (
    <div data-your-data>
      <div className="gcap"><span>Your data</span></div>
      <div className="group">
        <div className="grow">
          <span className="frow-name"><b>Export everything</b><span>Chats, memory, tasks and App data as one JSON file. It works whichever AI you move to.</span></span>
          <button className="btn small" disabled={exporting} aria-busy={exporting || undefined} onClick={() => void exportAll()}>{exporting ? 'Exporting…' : 'Export'}</button>
        </div>
        <div className="grow">
          <span className="frow-name"><b>Delete everything</b><span>Removes your whole crew from this {MAC}. Your folders and branches stay.</span></span>
          <button className="btn small quiet danger-text" disabled={n === 0} onClick={deleteAll}>Delete…</button>
        </div>
      </div>
    </div>
  );
}
