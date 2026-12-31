import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { backdropRef } from './backdrop';
import type { AgentId, DevView, FoundMcpView, McpCatalogEntry, McpServer, McpToolRule, McpUseBy, NotifyPrefs, Project } from '../shared/types';
import { AUTOFIX_TRIES } from '../shared/types';
import { toolLine, UPDATE_TOOLS } from '../shared/updates';
import { formatBytes } from '../shared/format';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { Icon } from './ui';
import { AccountsSection, GitAccounts } from './dialogs';
import { askTalk, deleteNames, getNames, stopNames, talkSettings, useTalk } from './talk';
import { Cap, Info, PickRow, RowName, SetRow, SwitchRow } from './set-row';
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
import { ConnectSheet, Gallery, GoogleSetup, GrafanaSheet, LaterPage, Mono, canAddAnother, useCatalog, type AddKind } from './mcp-gallery';
import { LimitPick, OwnAccountSheet, limitWord } from './app-accounts';
import { ACCOUNT_MAX, accountsOf, appGroups, appName, limitOf, toolRule, type AppGroup } from '../shared/app-accounts';
import { safeHost } from '../shared/safe-host';
import { Foam } from './surf';
import { isMac, SHOW_IN_FINDER, vault, MAC } from './platform';
import { setSideLook, useSideLook } from './side-look';
import { setTheme, themeMode, type ThemeMode } from './theme';
import type { SideLook } from '../shared/side';
import { RemoteAccountDetail } from './remote-accounts';

export type SettingsSection = 'general' | 'accounts' | 'models' | 'usage' | 'git' | 'mcp' | 'computers' | 'routines' | 'storage' | 'devices' | 'developer' | 'about';

type NavTab = 'general' | 'accounts' | 'models' | 'usage' | 'git' | 'mcp' | 'computers' | 'routines' | 'storage' | 'developer';

/** Named after what's in them, in three quiet groups: you, your crew, this computer. */
const NAV_TABS: { id: NavTab; label: string; icon: string; gap?: boolean }[] = [
  { id: 'general', label: 'General', icon: 'sliders' },
  { id: 'accounts', label: 'Account', icon: 'person' },
  { id: 'models', label: 'AI', icon: 'layers', gap: true },
  { id: 'usage', label: 'Usage', icon: 'chart-column' },
  { id: 'git', label: 'Git', icon: 'git' },
  { id: 'mcp', label: 'Apps', icon: 'plug' },
  { id: 'computers', label: 'Computers', icon: 'screen' },
  { id: 'routines', label: 'Routines', icon: 'clock' },
  { id: 'storage', label: 'Storage', icon: 'folder', gap: true },
  { id: 'developer', label: 'Developer', icon: 'code' },
];

/** The page a link opens. Older names keep working: About is on General, devices are on Account. */
export const pageOf = (s: SettingsSection): NavTab => (s === 'about' ? 'general' : s === 'devices' ? 'accounts' : s);

export const USE_BY_LABEL: Record<McpUseBy, string> = { all: 'All', tasks: 'Tasks only', lead: 'Chat only' };
const RULE_LABEL: Record<McpToolRule, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

/** Settings: the pages on the left, one column on the right. Each setting is one row (set-row.tsx). */
export function Settings({ ctx, section, onSection, onClose, closing }: { ctx: Ctx; section: SettingsSection; onSection: (s: SettingsSection) => void; onClose: () => void; closing?: boolean }) {
  useEscape(!closing, onClose);
  const remote = ctx.remoteAccount || null;
  const devTools = !remote && !!ctx.acc.devTools;
  const page = pageOf(section) === 'developer' && !devTools ? 'general' : pageOf(section);
  const hostName = remote?.host?.name || 'your remote computer';
  const remoteOnlyNote = (what: string) => (
    <div className="group"><SetRow title={`Managed on ${hostName}`} help={`${what} never leave that computer.`} /></div>
  );
  const updates = remote ? 0 : UPDATE_TOOLS.filter((id) => toolLine(id, ctx.snap.updates)?.act === 'update').length;
  return (
    <div ref={backdropRef} className={'backdrop' + (closing ? ' closing' : '')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog setwin" role="dialog" aria-modal="true" aria-label="Settings">
        <Glide items="button" current="[aria-current]" className="set-nav" data-list="" role="navigation" aria-label="Settings sections">
          <h1>Settings</h1>
          {NAV_TABS.filter((t) => t.id !== 'developer' || devTools).map((t) => (
            <button key={t.id} data-press data-list-item className={t.gap ? 'gap' : undefined} aria-current={t.id === page ? 'page' : undefined} onClick={() => onSection(t.id)}>
              <Icon name={t.icon} size={16} />
              <span>{t.label}</span>
              {t.id === 'models' && updates > 0 && <span className="set-count" aria-hidden="true" data-tip={updates === 1 ? '1 update' : `${updates} updates`}>{updates}</span>}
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
          {page === 'general' && <Page title="General"><GeneralSettings ctx={ctx} /></Page>}
          {page === 'accounts' && (
            <Page title="Account">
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
          {page === 'models' && (remote ? <Page title="AI">{remoteOnlyNote('AI sign-ins and keys')}</Page> : <ImageMakersSettings ctx={ctx} />)}
          {page === 'usage' && <UsageSettings ctx={ctx} />}
          {page === 'git' && <Page title="Git"><GitSettings ctx={ctx} /></Page>}
          {page === 'mcp' && (remote ? <Page title="Apps">{remoteOnlyNote('App sign-ins and secrets')}</Page> : <McpSettings ctx={ctx} />)}
          {page === 'computers' && <Page title="Computers"><ComputersSettings ctx={ctx} /></Page>}
          {page === 'routines' && <RoutinesSettings ctx={ctx} />}
          {page === 'storage' && (
            <Page title="Storage">
              <CopiesStorage ctx={ctx} />
              {!remote && <YourData ctx={ctx} />}
            </Page>
          )}
          {page === 'developer' && <Page title="Developer"><DeveloperSettings ctx={ctx} /></Page>}
          <button className="iconbtn set-close" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

const THEMES: { id: ThemeMode; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];
const NOTIFY: { id: keyof NotifyPrefs; label: string }[] = [
  { id: 'needs', label: 'Needs you' },
  { id: 'ready', label: 'Ready' },
  { id: 'done', label: 'Replies and updates' },
];

const LOOKS: { id: SideLook; label: string }[] = [
  { id: 'classic', label: 'Classic' },
  { id: 'compact', label: 'Compact' },
];

/** Theme and the sidebar's look (both kept on this computer), staying awake, what notifies (the phone follows it) and Surfers' own version. */
function GeneralSettings({ ctx }: { ctx: Ctx }) {
  const [mode, setMode] = useState<ThemeMode>(themeMode());
  const look = useSideLook();
  const prefs = ctx.snap.settings?.notify || {};
  const remote = !!ctx.remoteAccount;
  const set = (b: object) => ctx.run(() => api('PATCH', '/api/settings', b));
  return (
    <>
      <div className="group">
        <SetRow title="Theme" info="Artifacts and Apps always follow your system.">
          <div className="set-seg set-theme" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={mode === t.id} aria-selected={mode === t.id} onClick={() => (setTheme(t.id), setMode(t.id))}>
                {t.label}
              </button>
            ))}
          </div>
        </SetRow>
        <SetRow title="Sidebar" info="Classic shows your pins and latest chats with their last words, and keeps the rest one press away. Compact shows every chat on one line.">
          <div className="set-seg set-theme" role="radiogroup" aria-label="Sidebar">
            {LOOKS.map((l) => (
              <button key={l.id} type="button" role="radio" aria-checked={look === l.id} aria-selected={look === l.id} onClick={() => setSideLook(l.id)}>
                {l.label}
              </button>
            ))}
          </div>
        </SetRow>
        {!remote && <SwitchRow title={`Keep this ${MAC} awake while plugged in`} info="So your iPhone and other computers can always reach Surfers." on={!!ctx.snap.settings?.keepAwake} onSet={(v) => set({ keepAwake: v })} />}
      </div>
      {!remote && (
        <div>
          <Cap info="On this computer and your iPhone. To quiet one crew member, right-click it in the sidebar and pick Mute notifications.">Notifications</Cap>
          {/* The switches can be on while the system keeps every notification back: say so, and where to fix it. */}
          {ctx.acc.systemNotifications === 'denied' && (
            <p className="notify-off" role="status" data-notify-off>
              <Icon name="warn" size={16} />
              <span>Notifications for Surfers are off in System Settings, so nothing shows on this {MAC}. Turn them on under Notifications, Surfers.</span>
            </p>
          )}
          <div className="group">
            {NOTIFY.map((n) => <SwitchRow key={n.id} title={n.label} on={prefs[n.id] !== false} onSet={(v) => set({ notify: { [n.id]: v } })} />)}
          </div>
        </div>
      )}
      <TalkSettings />
      {!remote && (
        <div>
          <Cap>Surfers</Cap>
          <AboutSettings ctx={ctx} />
          <DaemonUpdateNotice ctx={ctx} />
        </div>
      )}
    </>
  );
}

/** Talk instead of type (talk.ts). Kept on this Mac, and only there where it can listen. */
function TalkSettings() {
  const t = useTalk();
  useEffect(() => askTalk(), []);
  if (!t.can) return null;
  const { have, pct } = t.names;
  const getting = pct !== undefined;
  const fix = talkSettings.fix();
  return (
    <div data-talk-settings>
      <Cap info="Press the microphone in the message box, or ⌘D. Hold either to talk only while you hold. What you say turns into words on this Mac: no sound is saved, and none leaves it.">Talk instead of type</Cap>
      <div className="group">
        <PickRow
          title="Language you speak"
          value={talkSettings.lang() || t.lang}
          options={t.langs.map((l) => ({ id: l.id, label: l.name }))}
          onPick={talkSettings.setLang}
        />
        {have ? (
          <>
            <SwitchRow title="Get names right when I stop" info="A second look at what you said, with your crew, projects and names from the chat in mind. It takes about a second." on={fix} onSet={async (v) => (talkSettings.setFix(v), true)} />
            <SetRow title="File for names" help="574 MB on this Mac">
              <button className="btn quiet small" onClick={() => confirmFirst({ title: 'Delete the file for names?', body: 'You can still talk. Names like Tauri and Redis come out wrong more often. Get it again any time.', action: 'Delete', run: async () => deleteNames() })}>Delete</button>
            </SetRow>
          </>
        ) : (
          <SetRow title="Get names right when I stop" help={getting ? `Downloading, ${pct}% of 574 MB` : 'Needs a 574 MB file, once. It stays on this Mac.'} info="A second look at what you said, with your crew, projects and names from the chat in mind. It takes about a second.">
            {getting ? <button className="btn quiet small" onClick={stopNames}>Stop</button> : <button className="btn quiet small" onClick={getNames}>Get it</button>}
          </SetRow>
        )}
        <SwitchRow title="Send when I say “send it”" info="Only when they are the last words and you go quiet. They don’t go in the message." on={talkSettings.voice()} onSet={async (v) => (talkSettings.setVoice(v), true)} />
      </div>
    </div>
  );
}

/** Your repos' sign-ins, and what crew do with pull requests. */
function GitSettings({ ctx }: { ctx: Ctx }) {
  const remote = !!ctx.remoteAccount;
  return (
    <>
      {!remote && <GitAccounts ctx={ctx} />}
      <div>
        <Cap>Pull requests</Cap>
        <div className="group">
          <SwitchRow
            title="Fix failing checks automatically"
            info={`The crew member reads the log, fixes it and pushes, up to ${AUTOFIX_TRIES} times. To turn it off for one pull request, open its ⋯ menu.`}
            on={ctx.snap.settings?.prAutofix !== false}
            onSet={(v) => ctx.run(() => (remote ? api('PATCH', '/api/settings/pr-autofix', { on: v }) : api('PATCH', '/api/settings', { prAutofix: v })))}
          />
        </div>
      </div>
    </>
  );
}

/** right: what belongs beside the title, like Check for updates, on the cards' right edge. */
export function Page({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-detail">
      <div className="set-narrow">
        <div className="set-top"><h2 className="set-h">{title}</h2>{right}</div>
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
        <div className="group" data-mcp-found>
          <SetRow title={`${found.count} more found in ${found.tools.map((t) => t.label).join(', ')}`}>
            <button className="btn small quiet" onClick={() => setOpen(true)}>Import…</button>
          </SetRow>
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
            <div className="gcap"><span className="row" style={{ gap: 8 }}><AgentMark id={TOOL_AGENT[t.tool]} />{t.label}</span><span title={t.file}>{t.servers.length} {t.servers.length === 1 ? 'server' : 'servers'}</span></div>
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
          <div className="gcap"><span className="row" style={{ gap: 8 }}>{missing.map((t) => <span key={t} className="row" style={{ gap: 4 }}><AgentMark id={TOOL_AGENT[t]} />{TOOL_LABEL[t]}</span>)}</span><span>Nothing found</span></div>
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

/** Where an account is, to tell it from its app's others. */
const placeOf = (s: McpServer) => s.address || safeHost(s.url) || undefined;

/** An app with several accounts: its name over them, and + for one more. */
function AppHead({ g, onAnother }: { g: AppGroup; onAnother: () => void }) {
  return (
    <div className="grow acct-head" data-app={g.name}>
      <Mono name={g.name} id={g.servers[0].catalogId} size="sm" />
      <RowName title={g.name} />
      <button type="button" className="iconbtn" aria-label={`Add another ${g.name} account`} data-tip="Add another account" onClick={onAnother}><Icon name="plus" size={14} /></button>
    </div>
  );
}

type McpView = 'home' | string | 'new' | `own:${AddKind}` | `setup:${string}`;

function McpSettings({ ctx }: { ctx: Ctx }) {
  const servers = ctx.snap.mcpServers || [];
  const [sel, setSel] = useState<McpView>('home');
  const [sheet, setSheet] = useState<{ entry: McpCatalogEntry | null; serverId?: string; form?: boolean; another?: McpServer[] } | null>(null);
  /** Another account of a server you added yourself. */
  const [own, setOwn] = useState<McpServer | null>(null);
  const { cat } = useCatalog();
  // When no servers are connected yet and at home, go straight to the spacious list + gallery CTA.
  const view: McpView = sel === 'home' && servers.length === 0 ? 'new' : sel;
  const current = view !== 'home' ? servers.find((s) => s.id === view) : undefined;
  const saved = useSecretsSet(servers);
  const entryOf = (id: string) => cat?.entries.find((e) => e.id === id);
  const pick = (e: McpCatalogEntry) => {
    const have = servers.filter((s) => s.catalogId === e.id);
    // Pressing an app you have means you want a second account of it.
    if (canAddAnother(e, have)) return setSheet({ entry: e, form: !!e.form, another: have });
    const had = have[0];
    if (had?.status === 'connected') return setSel(had.id);
    if (e.auth === 'google' && !cat?.googleRelay) return setSel(`setup:${e.id}`);
    if (e.auth === 'later') return setSel(`setup:${e.id}`);
    setSheet({ entry: e, form: !!e.form, serverId: had?.id });
  };
  const addAnother = (s: McpServer) => {
    const e = s.catalogId ? entryOf(s.catalogId) : undefined;
    if (e) setSheet({ entry: e, form: !!e.form, another: accountsOf(s, servers) });
    else if (!s.catalogId) setOwn(s);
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
          onAnother={current.auth === 'github' || accountsOf(current, servers).length > 1 ? undefined : () => addAnother(current)}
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
            <div className="set-top">
              <h2 className="set-h">Apps</h2>
              <button className="btn small quiet" onClick={() => setSel('new')} data-add-mcp>
                <Icon name="plus" size={13} />
                Add
              </button>
            </div>
            <div className="group">
              {appGroups(servers).flatMap((g) => (g.servers.length > 1 ? [<AppHead key={g.key} g={g} onAnother={() => addAnother(g.servers[0])} />] : []).concat(g.servers.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={'grow mcp-home-row' + (g.servers.length > 1 ? ' acct-row' : '')}
                  onClick={() => setSel(s.id)}
                  onContextMenu={onMenu(() => [
                    ...(s.auth === 'oauth' ? [{ label: 'Sign in again', run: () => setSheet({ entry: s.catalogId ? entryOf(s.catalogId) || null : null, serverId: s.id }) }] : []),
                    { label: 'Check again', run: () => void ctx.run(() => api('POST', `/api/mcp/${s.id}/check`)) },
                    '-',
                    { label: 'Remove…', danger: true, run: () => removeServer(s) },
                  ])}
                  data-mcp={s.name}
                >
                  {g.servers.length > 1 ? null : s.catalogId ? <Mono name={s.name} id={s.catalogId} size="sm" /> : <span className={'cm-dot ' + dotClass(s)} />}
                  {g.servers.length > 1 ? <RowName title={s.account || s.name} help={placeOf(s)} /> : <RowName title={s.name} />}
                  <span className={'sr-v' + (dotClass(s) === 'need' ? ' sr-warn' : dotClass(s) === 'bad' ? ' bad' : '')}>{[limitWord(s), statusText(s)].filter(Boolean).join(' · ')}</span>
                  <Icon name="fwd" size={14} className="faint" />
                </button>
              ))))}
            </div>
            <FoundBanner ctx={ctx} />
            <CliBridgeCard />
          </div>
        </div>
      )}
      {sheet?.form && sheet.entry ? (
        <GrafanaSheet
          key={'form' + sheet.entry.id}
          ctx={ctx}
          entry={sheet.entry}
          serverId={sheet.serverId}
          another={sheet.another}
          onClose={() => setSheet(null)}
          onCloud={() => setSheet({ entry: sheet.entry, serverId: sheet.serverId, another: sheet.another })}
          onDone={(id) => {
            const more = !!sheet.another;
            setSheet(null);
            setSel(more ? 'home' : id);
          }}
        />
      ) : sheet && (
        <ConnectSheet
          key={(sheet.entry?.id || '') + (sheet.serverId || '')}
          ctx={ctx}
          entry={sheet.entry}
          serverId={sheet.serverId}
          another={sheet.another}
          onClose={() => setSheet(null)}
          onDone={(id) => {
            const more = !!sheet.another;
            setSheet(null);
            setSel(more ? 'home' : id);
          }}
        />
      )}
      {own && (
        <OwnAccountSheet
          from={own}
          have={accountsOf(own, servers)}
          onClose={() => setOwn(null)}
          onDone={() => {
            setOwn(null);
            setSel('home');
          }}
          onSignIn={(id) => {
            setOwn(null);
            setSheet({ entry: null, serverId: id, another: accountsOf(own, servers) });
          }}
        />
      )}
    </>
  );
}

/** Local CLI & MCP bridge card: lets terminal Claude Code, Codex, or Cursor query Surfers crew, memory, and Apps. */
function CliBridgeCard() {
  const { data: info, error, loading, reload } = useLoaded(() => api<{ cliPath: string; mcpPath: string }>('GET', '/api/cli-bridge'));
  const cap = <Cap>Advanced</Cap>;
  if (!info)
    return error ? (
      <div>
        {cap}
        <LoadFailed what="the CLI and MCP commands" error={error} loading={loading} onRetry={() => void reload()} />
      </div>
    ) : null;
  const cliCmd = `node "${info.cliPath}" status`;
  const mcpCmd = `claude mcp add surfers -- node "${info.mcpPath}"`;
  return (
    <div>
      {cap}
      <div className="group">
        <SetRow title={`Surfers in ${isMac ? 'Terminal' : 'PowerShell'}`} info={<span className="mono">{cliCmd}</span>}>
          <button type="button" className="btn small quiet" onClick={() => void copyToast(cliCmd, 'CLI command copied')}>Copy command</button>
        </SetRow>
        <SetRow title="Surfers for Claude Code, Codex and Cursor" info={<>Adds Surfers as an MCP server, so they can ask your crew. <span className="mono">{mcpCmd}</span></>}>
          <button type="button" className="btn small quiet" onClick={() => void copyToast(mcpCmd, 'MCP command copied')}>Copy command</button>
        </SetRow>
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

/** An account's name, changed in place. */
function NameRow({ s, onSave }: { s: McpServer; onSave: (v: string) => Promise<boolean> }) {
  const [v, setV] = useState<string | null>(null);
  const save = async () => {
    if (!v?.trim()) return;
    if (v.trim() === s.account || (await onSave(v))) setV(null);
  };
  if (v === null)
    return (
      <div className="grow" data-account-name>
        <span className="lbl">Name</span>
        <span style={{ flex: 1, fontSize: 14 }}>{s.account}</span>
        <button className="btn small quiet" onClick={() => setV(s.account || '')}>Rename</button>
      </div>
    );
  return (
    <div className="grow" data-account-name>
      <label className="lbl" htmlFor="acct-name">Name</label>
      <input id="acct-name" className="set-field" autoFocus value={v} maxLength={ACCOUNT_MAX} autoComplete="off" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => (e.key === 'Enter' ? void save() : e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setV(null)))} />
      <button className="btn small quiet" onClick={() => setV(null)}>Cancel</button>
      <button className="btn small" disabled={!v.trim()} onClick={() => void save()}>Save</button>
    </div>
  );
}

/** `plain`: a label in words rather than a variable's name. `shown`: a value that is no secret, like an address. */
function SecretRow({ label, saved, onSave, onRemove, placeholder, plain = label === 'Token', shown }: { label: string; plain?: boolean; shown?: string; saved: boolean; onSave: (v: string) => Promise<boolean>; onRemove?: () => void; placeholder?: string }) {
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
        <span className={'lbl' + (plain ? '' : ' mono')} style={plain ? undefined : { fontSize: 13 }}>{label}</span>
        <input
          autoFocus
          type={shown ? 'text' : 'password'}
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
      <span className={'lbl' + (plain ? '' : ' mono')} style={plain ? undefined : { fontSize: 13 }}>{label}</span>
      <span style={{ flex: 1, minWidth: 0, color: shown ? 'var(--ink)' : 'var(--ink2)', fontSize: 14, overflowWrap: 'anywhere' }}>{shown ? shown : saved ? `Saved in ${vault('Keychain')}` : 'Not set'}</span>
      {saved && onRemove && <button className="btn small quiet" onClick={onRemove}>Remove</button>}
      <button className={'btn small' + (saved ? ' quiet' : '')} onClick={() => setEditing(true)}>{saved ? 'Change' : 'Add'}</button>
    </div>
  );
}

const SHOWN = 12;

/** Grafana's settings by what they are, not by the names its server reads them under. */
const GRAFANA_LABEL: Record<string, string> = { GRAFANA_URL: 'Address', GRAFANA_SERVICE_ACCOUNT_TOKEN: 'Token', GRAFANA_USERNAME: 'Username', GRAFANA_PASSWORD: 'Password', GRAFANA_ORG_ID: 'Org ID' };

function ServerDetail({ ctx, s, saved, onBack, onRemoved, onSignIn, onAnother }: { ctx: Ctx; s: McpServer; saved: string[]; onBack: () => void; onRemoved: () => void; onSignIn: () => void; onAnother?: () => void }) {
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
  const asks = s.tools.filter((t) => toolRule(s, t.name) === 'ask').length;
  const limit = limitOf(s);
  const grafana = s.catalogId === 'grafana' && s.kind === 'local';
  return (
    <div className="set-detail" data-mcp-detail={s.name}>
      <div className="set-narrow">
        <button type="button" className="set-back" onClick={onBack}>
          <Icon name="back" size={14} />
          Apps
        </button>
        <div className="row" style={{ gap: 12, paddingRight: 36 }}>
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
          <Cap info={s.kind === 'local' ? `Runs on this ${MAC}. Its secrets are passed to it as environment variables.` : s.auth === 'oauth' ? <>Your sign-in is kept in {vault('the macOS Keychain')}. Agents never see it. Signing out removes it from this {MAC}.</> : undefined}>Connection</Cap>
          <div className="group">
            {s.account && <NameRow s={s} onSave={(account) => patch({ account })} />}
            {s.kind === 'remote' && s.auth ? (
              <>
                <div className="grow" data-account>
                  <span className="lbl">Account</span>
                  <span style={{ flex: 1, color: 'var(--ink)', fontSize: 14 }}>
                    {s.auth === 'github' ? 'Your GitHub account' : s.status === 'needs-auth' ? 'Not signed in' : 'Signed in · renews on its own'}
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
                  <input id="mcp-url" value={url} aria-invalid={urlSaved.state === 'failed' || undefined} onChange={(e) => setUrl(e.target.value)} data-ends-on-press onBlur={saveUrl} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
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
            ) : grafana ? null : (
              <div className="grow">
                <label className="lbl" htmlFor="mcp-cmd">Command</label>
                <input id="mcp-cmd" className="mono" value={cmd} aria-invalid={cmdSaved.state === 'failed' || undefined} onChange={(e) => setCmd(e.target.value)} data-ends-on-press onBlur={saveCmd} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                <SavedMark state={cmdSaved.state} onRetry={saveCmd} />
              </div>
            )}
            {!s.auth && extraSecrets.map((k) => (
              <SecretRow key={k} label={(grafana && GRAFANA_LABEL[k]) || k} plain={grafana && !!GRAFANA_LABEL[k]} shown={grafana && k === 'GRAFANA_URL' ? s.address : undefined} saved={saved.includes(k)} onSave={(v) => patch({ secrets: { [k]: v } })} onRemove={grafana && k !== 'GRAFANA_ORG_ID' ? undefined : () => removeSecret(s, k, () => api('PATCH', `/api/mcp/${s.id}`, { secrets: { [k]: '' } }))} />
            ))}
            {s.auth || grafana ? null : newKey !== null ? (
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
        </div>
        <div>
          <LimitPick value={limit} onPick={(l) => void patch({ limit: l })} />
          {limit !== 'all' && s.tools.length > 0 && !s.tools.some((t) => t.readOnly) && (
            <p className="muted set-note" data-unmarked>{appName(s)} doesn't say which of its tools only read, so {limit === 'read' ? 'all of them are blocked' : 'each one asks first'}.</p>
          )}
        </div>
        <div className="group">
          <SetRow title="Who can use it" info="Tasks only leaves out the crew member's own chat."><Select label="Use by" value={s.useBy} options={USE_BY_LABEL} onChange={(useBy) => void patch({ useBy })} /></SetRow>
          <SwitchRow title="On for new crew members" info="You can still turn it off for each one." on={s.onByDefault} onSet={(onByDefault) => patch({ onByDefault })} />
        </div>
        <div>
          <div className="gcap" style={{ alignItems: 'center' }}>
            <span className="sr-t">Tools{asks > 0 && <Info>Ask: a task stops and waits for your OK each time. A crew member's own chat can't ask, so it can't use these.</Info>}</span>
            <span className="row" style={{ gap: 8 }}>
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
                {toolRule(s, t.name) !== (s.rules[t.name] || s.newTools) ? <span className="sr-v acct-ruled">{limit === 'read' ? 'Blocked' : 'Asks first'}</span> : <Select label={'Rule for ' + t.name} value={s.rules[t.name] || s.newTools} options={RULE_LABEL} onChange={(r) => void patch({ rules: { [t.name]: r } })} />}
              </div>
            ))}
            {!q && !all && tools.length > SHOWN && (
              <button className="grow cm-add" style={{ fontSize: 14 }} onClick={() => setAll(true)}>Show all {tools.length} tools</button>
            )}
          </div>
        </div>
        {onAnother && (
          <div className="group">
            <button type="button" className="grow set-li" onClick={onAnother} data-add-account>
              <Icon name="plus" size={14} />
              <span className="frow-name set-stack"><b>Add another account</b><span>Like prod next to non-prod</span></span>
            </button>
          </div>
        )}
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
  const asking = servers.filter((s) => on.has(s.id) && s.useBy !== 'lead' && (s.newTools === 'ask' || limitOf(s) === 'ask' || Object.values(s.rules).includes('ask')));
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
        {appGroups(servers).flatMap((g) => (g.servers.length > 1 ? [
          <div className="grow acct-head" key={g.key} data-app={g.name}>
            <Mono name={g.name} id={g.servers[0].catalogId} size="sm" />
            <span className="frow-name"><b>{g.name}</b></span>
          </div>,
        ] : []).concat(g.servers.map((s) => (
          <label className={'grow' + (g.servers.length > 1 ? ' acct-row' : '')} key={s.id} data-mcp-switch={s.name}>
            {g.servers.length > 1 ? null : <span className={'cm-dot ' + dotClass(s)} />}
            <span className="frow-name"><b>{g.servers.length > 1 ? s.account || s.name : s.name}</b><span>{[limitWord(s), s.useBy !== 'all' || g.servers.length < 2 ? USE_BY_LABEL[s.useBy] : '', g.servers.length > 1 && s.status !== 'connected' ? statusText(s) : ''].filter(Boolean).join(' · ')}</span></span>
            <input type="checkbox" className="cm-switch" aria-label={'Use ' + s.name} checked={on.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
          </label>
        ))))}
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
          <SwitchRow
            title="Record raw requests"
            help="Keeps file contents and command output as they are"
            warn
            info={`Saves every request the app sends to Claude and every reply, on this ${MAC} only, and turns itself off after 24 hours. Your Claude API key, git sign-ins and app secrets are taken out first.${ctx.acc.claude.via === 'claude-code' ? ' Runs on your Claude Code sign-in are not recorded.' : ''} Open a recording with the code icon under a reply.`}
            on={v.recording}
            onSet={(on) => ctx.run(() => api<DevView>('PATCH', '/api/dev', { recording: on }).then(setV))}
          />
          <PickRow title="Keep recordings for" value={String(v.keepDays)} options={Object.entries(KEEP).map(([id, label]) => ({ id, label }))} onPick={(d) => patch({ keepDays: Number(d) })} />
        </div>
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
      <Cap>Your data</Cap>
      <div className="group">
        <SetRow title="Export everything" info="Chats, memory, tasks and App data as one JSON file. It works whichever AI you move to.">
          <button className="btn small quiet" disabled={exporting} aria-busy={exporting || undefined} onClick={() => void exportAll()}>{exporting ? 'Exporting…' : 'Export'}</button>
        </SetRow>
        <SetRow title="Delete everything" help="Removes your whole crew. Your folders and branches stay.">
          <button className="btn small quiet danger-text" disabled={n === 0} onClick={deleteAll}>Delete…</button>
        </SetRow>
      </div>
    </div>
  );
}
