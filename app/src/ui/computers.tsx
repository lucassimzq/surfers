/**
 * Sandbox computers: small Linux desktops with Chromium in Docker on this Mac. They are where
 * agents (and you) browse: each project picks one,
 * and its pane beside the chat shows that sandbox's live screen.
 */
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { ComputersView, ExternalContainer, PairCodeView, Project, SandboxExecResult, SandboxImage, SandboxStorageInfo, SandboxView, SandboxViewport, Snapshot } from '../shared/types';
import { formatBytes } from '../shared/format';
import { accessoryOf, avatarOf } from '../shared/avatars';
import { usingComputer } from '../shared/groups';
import type { Ctx } from './App';
import { api, getActiveRemote } from './api';
import { Avatar } from './avatar';
import { Icon, useOutside } from './ui';
import { Glide, usePresence } from './motion';
import { confirmFirst, copyText, onMenu, toast, toastError, copyToast } from './menu';
import { LIVE, screenStep } from './screen-watch';
import { Foam } from './surf';
import { EGO_LITE_ID, MY_BROWSER_KEY } from '../shared/my-browser';
import { MAC, isMac, altGr } from './platform';

export const IMAGES: { id: SandboxImage; name: string; sub: string }[] = [
  { id: 'chromium', name: 'Chromium desktop', sub: 'Debian, a light desktop and Chromium' },
  { id: 'dev', name: 'Dev box', sub: 'Adds Node, Python, Git, and curl with Shell on' },
];

const VIEWPORT_OPTIONS: { id: SandboxViewport; label: string; short: string }[] = [
  { id: '1440x900', label: '1440×900', short: 'Desktop' },
  { id: '1920x1080', label: '1920×1080', short: 'Wide' },
  { id: '390x844', label: '390×844', short: 'Mobile' },
];

function dockerExecCmd(s: SandboxView): string {
  const c = s.containerName || 'surfers-sbx-' + s.id;
  return s.attached ? `docker exec -it ${c} sh` : `docker exec -it -u agent ${c} bash`;
}

/* ───────────── State: one poller shared by every view that shows computers ───────────── */

let view: ComputersView | null = null;
let viewError: string | null = null;
let users = 0;
// Views that show computers themselves (Settings › Computers, a sandbox screen): Docker is asked every 5 s while one is
// open. Anything else that only needs a name or a dot (task cards, chips) is fine with once a minute.
let watchers = 0;
let timer: number | undefined;
let every = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export async function refreshComputers() {
  try {
    view = await api<ComputersView>('GET', '/api/computers');
    viewError = null;
    emit();
  } catch (e) {
    viewError = (e as Error).message || "Couldn't load sandboxes";
    emit();
  }
}
const onEvent = () => void refreshComputers();
const onVisible = () => {
  if (!document.hidden) void refreshComputers();
};
/** Docker starting or stopping outside the app sends no event, so look again now and then (paused while hidden). */
function schedule() {
  const want = !users ? 0 : watchers ? 5000 : 60_000;
  if (want === every) return;
  clearInterval(timer);
  every = want;
  if (want)
    timer = window.setInterval(() => {
      if (!document.hidden) void refreshComputers();
    }, want);
}
function retain(watch: boolean) {
  if (users++ === 0) {
    void refreshComputers();
    window.addEventListener('surfers-computers', onEvent);
    document.addEventListener('visibilitychange', onVisible);
  } else if (watch && watchers === 0) void refreshComputers();
  if (watch) watchers++;
  schedule();
  return () => {
    if (watch) watchers--;
    if (--users === 0) {
      window.removeEventListener('surfers-computers', onEvent);
      document.removeEventListener('visibilitychange', onVisible);
    }
    schedule();
  };
}

/** The sandboxes and Docker's state, shared by every view. watch: this view shows computers, so look every 5 s. */
export function useComputers(watch = false): ComputersView | null {
  useEffect(() => retain(watch), [watch]);
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => view,
  );
}

function useComputersError(): string | null {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => viewError,
  );
}

/* ───────────── Sign-in / 2FA handoff state (shared between chat, side panel and group threads) ───────────── */

export interface ComputerHandoffState {
  projectId: string;
  taskId: string;
  questionId: string;
  site?: string;
  reason?: string;
}

let activeHandoff: ComputerHandoffState | null = null;
const handoffSubs = new Set<() => void>();
const emitHandoff = () => handoffSubs.forEach((f) => f());

export function startComputerHandoff(h: ComputerHandoffState) {
  activeHandoff = h;
  emitHandoff();
}

export function clearComputerHandoff() {
  if (!activeHandoff) return;
  activeHandoff = null;
  emitHandoff();
}

export function useComputerHandoff(): ComputerHandoffState | null {
  return useSyncExternalStore(
    (f) => (handoffSubs.add(f), () => void handoffSubs.delete(f)),
    () => activeHandoff,
  );
}

/** Crew members assigned to a sandbox (local or remote), and who is actively driving or queued on it right now. */
export function sandboxCrew(snap: Snapshot, s: SandboxView): { assigned: Project[]; driving: Project | null; queued: Project[] } {
  const key = sandboxKey(s);
  const assigned = snap.projects.filter((p) => p.computer === key);
  const byId = (id?: string) => (id ? snap.projects.find((p) => p.id === id) || null : null);
  let driving = byId(s.active?.current?.projectId);
  if (!driving && s.state === 'running') {
    const liveTask = snap.tasks.find((t) => usingComputer(t) && assigned.some((p) => p.id === t.projectId));
    if (liveTask) driving = byId(liveTask.projectId);
  }
  const queuedIds = new Set<string>();
  const queued: Project[] = [];
  for (const q of s.active?.queued || []) {
    if (q.projectId === driving?.id || queuedIds.has(q.projectId)) continue;
    const p = byId(q.projectId);
    if (p) {
      queuedIds.add(p.id);
      queued.push(p);
    }
  }
  return { assigned, driving, queued };
}

/* Which computer each project's agents use is saved on the project, so its agents know too. */
function pickFor(ctx: Ctx, projectId: string, key: string | null) {
  void ctx.run(() => api('PATCH', `/api/projects/${projectId}`, { computer: key || '' }));
}

const localKey = (id: string) => 'local:' + id;
const remoteKey = (id: string) => 'remote:' + id;
/** The project computer key for a sandbox, a remote server or My browser. */
export const computerKey = (s: SandboxView) => (s.location === 'mac' ? MY_BROWSER_KEY : s.location === 'remote' ? remoteKey(s.id) : localKey(s.id));
const sandboxKey = computerKey;

export interface Picked {
  key: string;
  /** Null when it can't be found right now (removed, or a sandbox from an older version on another device). */
  sandbox: SandboxView | null;
  name: string;
}

export function resolveComputer(v: ComputersView | null, key: string): Picked {
  const [kind, a] = key.split(':');
  const s =
    kind === 'local'
      ? v?.local.find((x) => x.id === a) || null
      : kind === 'remote'
        ? (v?.remote || []).find((x) => x.id === a) || null
        : kind === 'mac'
          ? v?.mac || null
          : null;
  return { key, sandbox: s, name: s?.name || (kind === 'remote' ? 'Remote server' : kind === 'mac' ? 'My browser' : 'Sandbox') };
}

/** The sandbox a project's agents use, or null when none is picked yet. */
export function useProjectComputer(project: Project): Picked | null {
  const v = useComputers();
  return project.computer ? resolveComputer(v, project.computer) : null;
}

export function stateLabel(s: SandboxView): string {
  if (s.location === 'mac') return s.state === 'running' ? 'Open' : s.state === 'offline' ? 'No Chrome on this Mac' : 'Closed · opens when used';
  if (s.waking) return 'Waking up';
  if (s.state === 'waiting') return 'Waiting for approval';
  if (s.state === 'installing') return s.progress !== undefined ? `${s.step || 'Installing'} ${s.progress}%` : s.step || 'Installing';
  if (s.state === 'failed') return s.step || 'Install failed';
  if (s.state === 'offline') return 'Offline';
  if (s.location === 'remote') return 'Online';
  return s.state === 'running' ? 'Running' : 'Stopped';
}

/** What Docker runs in here, by name: "OrbStack", "Docker Desktop", or just "Docker". */
/** Where to get Docker: Docker Desktop's own page for this system. */
const DOCKER_LINK = isMac ? 'https://docs.docker.com/desktop/setup/install/mac-install/' : 'https://docs.docker.com/desktop/setup/install/windows-install/';

export const dockerApp = (v: ComputersView | null) => v?.docker.app || 'Docker';

/** Why an offline sandbox is offline, as a sentence. */
export function offlineWhy(v: ComputersView | null): string {
  if (v?.docker.state === 'missing') return `Docker isn't installed on this ${MAC}.`;
  if (v?.docker.state === 'stopped') return `${dockerApp(v)} isn't running.`;
  return 'It was deleted outside the app.';
}

/*
 * Pressing Open OrbStack starts the sandbox once Docker is up, which takes a while. Until then (or
 * up to 2 minutes) its screen says so instead of flicking between Offline and Stopped.
 */
const opening = new Map<string, number>();
export function openDocker(ctx: Ctx, start?: string) {
  if (start) opening.set(start, Date.now() + 120_000);
  emit();
  void ctx.run(() =>
    api('POST', '/api/computers/docker/open', start ? { start } : {}).then(refreshComputers, (e) => {
      if (start) opening.delete(start);
      emit();
      throw e;
    }),
  );
}
function isOpening(s: SandboxView) {
  const until = opening.get(s.id) || 0;
  if (s.state === 'running' || s.state === 'failed' || until < Date.now()) opening.delete(s.id);
  return opening.has(s.id);
}

function Dot({ s }: { s: SandboxView | null }) {
  const cls = !s
    ? ''
    : s.state === 'waiting'
      ? ' need'
      : s.waking || s.state === 'installing'
        ? ' busy'
        : s.state === 'running'
          ? ' on'
          : s.state === 'failed'
            ? ' bad'
            : s.state === 'offline'
              ? ' off'
              : '';
  return <span className={'cm-dot' + cls} aria-hidden="true" />;
}

/* ───────────── Settings: this Mac's sandboxes & paired remote servers ───────────── */

export function ComputersSettings({ ctx }: { ctx: Ctx }) {
  const v = useComputers(true);
  const error = useComputersError();
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [configuring, setConfiguring] = useState<{ location: 'local' | 'remote'; id: string } | null>(null);
  // Shown from the moment you press Install until the real row arrives, so there's no blank gap.
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (pending && v?.local.some((s) => s.name === pending)) setPending(null);
  }, [v, pending]);
  if (!v) {
    if (error) {
      return (
        <div className="group" role="alert">
          <div className="grow">
            <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b>Couldn't load sandboxes</b><span>{error}</span></span>
            <button className="btn small quiet" onClick={() => void refreshComputers()}>Retry</button>
          </div>
        </div>
      );
    }
    return <Foam />;
  }
  const remotes = v.remote || [];
  const allSandboxes = [...v.local, ...remotes];
  const detail = configuring
    ? (configuring.location === 'remote' ? remotes : v.local).find((s) => s.id === configuring.id) || null
    : null;
  if (detail) return <SandboxDetail ctx={ctx} s={detail} onBack={() => setConfiguring(null)} />;
  const docker = v.docker.state;
  const autoStartDocker = ctx.snap.settings?.autoStartDocker !== false;
  return (
    <>
      <div data-computers>
        <p className="set-intro">A sandbox gives crew members a computer with a browser to use sites on. Crew sharing one sandbox share its logins and Downloads.</p>
        <div className="gcap">
          <span>On this {MAC}</span>
          <span>Optional</span>
        </div>
        <div className="group">
          {v.docker.canOpen && (
            <label className="grow" style={{ cursor: 'pointer' }}>
              <span className="frow-name">
                <b>Auto-start {dockerApp(v)} when a crew needs a browser</b>
                <span>Wakes Docker quietly in the background instead of failing the turn</span>
              </span>
              <input
                type="checkbox"
                className="cm-switch"
                aria-label={`Auto-start ${dockerApp(v)} when needed`}
                checked={autoStartDocker}
                onChange={(e) => void ctx.run(() => api('PATCH', '/api/settings', { autoStartDocker: e.target.checked }))}
              />
            </label>
          )}
          {v.local.map((s) => (
            <SandboxRow key={s.id} ctx={ctx} s={s} all={allSandboxes} docker={v.docker.state} onConfigure={() => setConfiguring({ location: 'local', id: s.id })} />
          ))}
          {pending && !v.local.some((s) => s.name === pending) && (
            <div className="grow cm-row" data-computer={pending} data-state="installing">
              <span className="cm-dot busy" />
              <span className="frow-name"><b>{pending}</b><span>Starting</span></span>
              <span className="cm-bar indet" role="progressbar" aria-label="Progress"><span /></span>
            </div>
          )}
          {docker !== 'ok' ? (
            <div className="grow" data-docker-missing>
              <span className="frow-name">
                <b>{v.wakingDocker ? `Starting ${dockerApp(v)}…` : docker === 'missing' ? "Docker isn't installed" : `${dockerApp(v)} isn't running`}</b>
                {docker === 'stopped' && v.local.some((s) => s.state === 'offline') && (
                  <span>{v.wakingDocker ? 'Resuming your sandboxes automatically' : "Your sandboxes come back when it's open"}</span>
                )}
              </span>
              {v.wakingDocker ? (
                <span className="cm-dot busy" aria-label="Starting" />
              ) : docker === 'stopped' && v.docker.canOpen ? (
                <button className="btn small" onClick={() => openDocker(ctx)}>Open {dockerApp(v)}</button>
              ) : (
                <button className="btn small quiet" onClick={() => void refreshComputers()}>Check again</button>
              )}
              {docker === 'missing' && <a className="btn small" href={DOCKER_LINK} target="_blank" rel="noreferrer">Get Docker</a>}
            </div>
          ) : adding ? (
            <AddSandbox ctx={ctx} taken={v.local.map((s) => s.name)} onStart={setPending} onFail={() => setPending(null)} onDone={() => setAdding(false)} />
          ) : (
            <button className="grow cm-add" data-add-computer onClick={() => setAdding(true)}>
              <Icon name="plus" size={16} />
              <span>Add a sandbox</span>
            </button>
          )}
        </div>

        <div className="gcap" style={{ marginTop: 22 }}>
          <span>Your remote servers (BYO VPS)</span>
          <span>End-to-end encrypted</span>
        </div>
        <div className="group" data-remote-computers>
          {remotes.map((s) => (
            <RemoteSandboxRow key={s.id} ctx={ctx} s={s} all={allSandboxes} onConfigure={() => setConfiguring({ location: 'remote', id: s.id })} />
          ))}
          {pairing ? (
            <PairRemoteCard existingIds={remotes.map((r) => r.id)} onDone={() => setPairing(false)} />
          ) : v.relaySignedIn === false ? (
            <div className="grow">
              <span className="frow-name">
                <b>Sign in to pair remote servers</b>
                <span>Connect your own Linux VPS over the Surfers Relay with no open ports.</span>
              </span>
              <button className="btn small quiet" onClick={() => ctx.openSettings('accounts')}>Open Account</button>
            </div>
          ) : (
            <button className="grow cm-add" data-add-remote onClick={() => setPairing(true)}>
              <Icon name="plus" size={16} />
              <span>Connect a remote server (VPS)</span>
            </button>
          )}
        </div>
        {/* My browser drives a browser on this Mac (mac-browser.ts finds none elsewhere). */}
        {isMac && <MyBrowserSettings ctx={ctx} v={v} />}
      </div>
    </>
  );
}

/** Experimental: My browser, Chrome on this Mac with your sign-ins (mac-browser.ts on the server). */
function MyBrowserSettings({ ctx, v }: { ctx: Ctx; v: ComputersView }) {
  const on = !!ctx.snap.settings?.myBrowser;
  const m = v.mac;
  const using = ctx.snap.projects.filter((p) => p.computer === MY_BROWSER_KEY);
  const allowed = ctx.snap.projects.filter((p) => p.browserSites?.length);
  const turn = (next: boolean) => void ctx.run(() => api('PATCH', '/api/settings', { myBrowser: next }).then(refreshComputers));
  const act = (p: Promise<unknown>) => void ctx.run(() => p.then(refreshComputers));
  const forget = () =>
    confirmFirst({
      title: 'Forget all sign-ins in My browser?',
      body: <>My browser closes and its Surfers profile is deleted: every sign-in, cookie and download in it. Your everyday Chrome isn't touched.</>,
      action: 'Forget sign-ins',
      run: () => api('DELETE', '/api/computers/mac/profile').then(refreshComputers),
    });
  const egoPicked = m?.browserId === EGO_LITE_ID;
  const ego = !!m?.egoTools;
  const turnEgo = (next: boolean) => void ctx.run(() => api('PATCH', '/api/settings', { myBrowserEgoTools: next }).then(refreshComputers));
  const removeSite = (p: Project, site: string) => void ctx.run(() => api('PATCH', `/api/projects/${p.id}`, { browserSites: (p.browserSites || []).filter((x) => x !== site) }));
  return (
    <>
      <div className="gcap" style={{ marginTop: 22 }}>
        <span>My browser</span>
        <span>Experimental</span>
      </div>
      <div className="group" data-my-browser>
        <label className="grow" style={{ cursor: 'pointer' }}>
          <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
            <b>Let crew use a browser on this Mac</b>
            <span>Chrome, Brave, Ego Lite or another Chromium browser opens with its own Surfers profile, separate from the one you use every day. Sign in there to the sites crew may use. They ask you before each new site.</span>
          </span>
          <input type="checkbox" className="cm-switch" aria-label="My browser" checked={on} onChange={(e) => turn(e.target.checked)} />
        </label>
        {on && m && (m.browsers?.length || 0) > 0 && (
          <div className="grow" data-my-browser-pick>
            <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
              <b>Browser</b>
              <span>{!m.browsers!.find((b) => b.id === m.browserId)?.tested ? 'Not tried with Surfers yet: it may not open for crew. Each browser keeps its own sign-ins.' : 'Any Chromium browser on this Mac. Each keeps its own sign-ins.'}</span>
            </span>
            <span className="selectwrap">
              <select className="select small" aria-label="Browser for My browser" value={m.browserId || ''} onChange={(e) => void ctx.run(() => api('PATCH', '/api/settings', { myBrowserApp: e.target.value }).then(refreshComputers))}>
                {m.browsers!.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}{b.tested ? '' : ' (not tested)'}</option>
                ))}
              </select>
              <Icon name="chev" size={12} sw={1.6} />
            </span>
          </div>
        )}
        {on && m && egoPicked && (
          <label className="grow" style={{ cursor: 'pointer' }} data-ego-tools>
            <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
              <b>Use Ego's own tools</b>
              <span>Crew drive your everyday Ego Lite with Ego's own tool, using the sign-ins you already have there. Surfers can't ask you before each new site in this mode, and you watch crew in Ego Lite, not in the Computer tab. Crew still ask before anything final, like submitting or paying.</span>
            </span>
            <input type="checkbox" className="cm-switch" aria-label="Use Ego's own tools" checked={!!ctx.snap.settings?.myBrowserEgoTools} onChange={(e) => turnEgo(e.target.checked)} />
          </label>
        )}
        {on && m && ego && (
          <div className="grow cm-row" data-computer="My browser" data-state={m.state}>
            <Dot s={m} />
            <span className="frow-name cm-row-main">
              <b>Ego Lite</b>
              <span className="cm-step">{['Your everyday Ego Lite', using.length ? `Used by ${using.slice(0, 2).map((p) => p.name).join(', ')}${using.length > 2 ? ` +${using.length - 2}` : ''}` : ''].filter(Boolean).join(' · ')}</span>
            </span>
            <button className="btn small" data-ego-open onClick={() => act(api('POST', '/api/computers/mac/open'))}>Open Ego Lite</button>
          </div>
        )}
        {on && m && !ego && (
          <div className="grow cm-row" data-computer="My browser" data-state={m.state}>
            <Dot s={m} />
            <span className="frow-name cm-row-main">
              <b>My browser</b>
              <span className="cm-step">
                {m.state === 'offline' ? m.step : [m.browser, stateLabel(m), using.length ? `Used by ${using.slice(0, 2).map((p) => p.name).join(', ')}${using.length > 2 ? ` +${using.length - 2}` : ''}` : ''].filter(Boolean).join(' · ')}
              </span>
            </span>
            {m.state === 'offline' ? (
              <a className="btn small" href="https://www.google.com/chrome/" target="_blank" rel="noreferrer">Get Chrome</a>
            ) : (
              <>
                <button className="btn small" data-my-browser-open onClick={() => act(api('POST', '/api/computers/mac/open'))}>Open to sign in</button>
                {m.state === 'running' && <button className="btn small quiet" onClick={() => act(api('POST', '/api/computers/mac/stop'))}>Close</button>}
              </>
            )}
          </div>
        )}
        {on &&
          !ego &&
          allowed.map((p) => (
            <div key={p.id} className="grow" data-browser-sites={p.name}>
              <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={20} />
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
                <b>{p.name} may use</b>
                <span className="mb-sites">
                  {(p.browserSites || []).map((site) => (
                    <span key={site} className="cm-tag mb-site">
                      {site}
                      <button className="mb-site-x" aria-label={`Stop ${p.name} using ${site}`} data-tip="Remove" onClick={() => removeSite(p, site)}>
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  ))}
                </span>
              </span>
            </div>
          ))}
        {on && m?.signedIn && (
          <div className="grow">
            <span className="frow-name"><b>Sign-ins</b><span>Saved in My browser's own profile on this Mac</span></span>
            <button className="btn small quiet danger-text" onClick={forget}>Forget all sign-ins</button>
          </div>
        )}
      </div>
    </>
  );
}

function removeRemoteComputer(s: SandboxView, onRemoved?: () => void) {
  confirmFirst({
    title: `Disconnect ${s.name}?`,
    body: <>Revokes this server's Relay access right away. <b>Files and containers on your VPS stay untouched.</b></>,
    action: 'Disconnect',
    done: `Disconnected ${s.name}`,
    run: async () => {
      await api('DELETE', `/api/computers/remote/${s.id}`);
      await refreshComputers();
      onRemoved?.();
    },
  });
}

function RemoteSandboxRow({ ctx, s, all, onConfigure }: { ctx: Ctx; s: SandboxView; all: SandboxView[]; onConfigure: () => void }) {
  const act = (p: Promise<unknown>) => void ctx.run(() => p.then(refreshComputers));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(s.name);
  const undo = useRef(false);
  useEffect(() => {
    if (!editing) setDraft(s.name);
  }, [s.name, editing]);
  const finishRename = () => {
    setEditing(false);
    const next = draft.trim();
    if (undo.current || !next || next === s.name) {
      undo.current = false;
      setDraft(s.name);
      return;
    }
    void ctx.run(() => api('PATCH', `/api/computers/remote/${s.id}`, { name: next }).then(refreshComputers));
  };
  const { assigned, driving, queued } = sandboxCrew(ctx.snap, s);
  const waiting = s.state === 'waiting';
  const meta = [s.place, s.shell ? 'Shell on' : ''].filter(Boolean).join(' · ');
  return (
    <div
      className="grow cm-row"
      data-remote-computer={s.id}
      data-state={s.state}
      onContextMenu={onMenu(() => [
        ...(!waiting ? [{ label: 'Settings…', run: onConfigure }, { label: 'Rename…', run: () => setEditing(true) }, '-' as const] : []),
        { label: waiting ? 'Deny' : 'Disconnect…', danger: true, run: () => (waiting ? act(api('POST', `/api/computers/remote/${s.id}/deny`)) : removeRemoteComputer(s)) },
      ])}
    >
      <Dot s={s} />
      <span className="frow-name cm-row-main">
        {editing ? (
          <input
            className="cm-rename-input"
            aria-label="Remote server name"
            autoFocus
            value={draft}
            maxLength={40}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={finishRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                undo.current = true;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="cm-rename-btn"
            aria-label={`${s.name}, rename remote server`}
            title="Click to rename"
            disabled={waiting}
            onClick={() => setEditing(true)}
          >
            <b>{s.name}</b>
            <span className="cm-tag">VPS</span>
            {!waiting && <span className="cm-rename-hint" aria-hidden="true">Rename</span>}
          </button>
        )}
        <span className="cm-step">
          {waiting ? (
            <>Match the 2-digit number printed on your server, then allow it</>
          ) : driving ? (
            <span className="cm-driving-text">{driving.name} is using it{queued.length ? ` · ${queued.length} queued` : ''}</span>
          ) : (
            <>
              {stateLabel(s)}
              {meta ? ' · ' + meta : ''}
            </>
          )}
        </span>
      </span>
      {waiting ? (
        <>
          {s.pairNumber && <span className="cm-pair-badge" title="Verification number">{s.pairNumber}</span>}
          <button className="btn small" onClick={() => act(api('POST', `/api/computers/remote/${s.id}/allow`))}>Allow</button>
          <button className="btn small quiet" onClick={() => act(api('POST', `/api/computers/remote/${s.id}/deny`))}>Deny</button>
        </>
      ) : (
        <>
          <CrewAccessPill ctx={ctx} s={s} all={all} assigned={assigned} driving={driving} />
          <button className="iconbtn cm-cfg-btn" aria-label={'Settings for ' + s.name} title="Server settings" onClick={onConfigure}>
            <Icon name="fwd" size={14} />
          </button>
          <button className="x" aria-label={'Disconnect ' + s.name} title="Disconnect" onClick={() => removeRemoteComputer(s)}>
            <Icon name="close" size={14} />
          </button>
        </>
      )}
    </div>
  );
}

function PairRemoteCard({ existingIds, onDone }: { existingIds: string[]; onDone: () => void }) {
  const [name, setName] = useState('Hetzner VPS');
  const [mode, setMode] = useState<'docker' | 'script'>('docker');
  const [pair, setPair] = useState<PairCodeView | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const initialIds = useRef(new Set(existingIds));

  // Automatically close the pairing card once the new server appears in the list.
  useEffect(() => {
    if (!pair) return;
    if (existingIds.some((id) => !initialIds.current.has(id))) {
      toast('Remote server connected');
      onDone();
    }
  }, [existingIds, pair, onDone]);

  useEffect(() => {
    if (!pair) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pair]);

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api<PairCodeView>('POST', '/api/computers/pair', { name: name.trim() || undefined });
      setPair(r);
    } catch (e) {
      toastError((e as Error).message || "Couldn't create pairing code");
    } finally {
      setBusy(false);
    }
  };

  const remainingSec = pair ? Math.max(0, Math.floor((pair.expiresAt - now) / 1000)) : 0;
  const mins = Math.floor(remainingSec / 60);
  const secs = String(remainingSec % 60).padStart(2, '0');
  const cmd = pair ? (mode === 'docker' ? pair.dockerCommand : pair.scriptCommand) : '';

  return (
    <div className="grow cm-pair-card" data-pair-form onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onDone())}>
      {!pair ? (
        <>
          <div className="cm-adv-row">
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
              <b>Pair a Linux server</b>
              <span>Runs surfers-node outbound over WebSocket. No open ports or static IP needed.</span>
            </span>
          </div>
          <input
            aria-label="Server name"
            className="cm-name"
            placeholder="e.g. Hetzner Frankfurt"
            value={name}
            maxLength={40}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void generate()}
          />
          <div className="row">
            <span className="faint" style={{ fontSize: 12.5, flex: 1 }}>Single-use code, valid for 10 minutes</span>
            <button type="button" className="btn small quiet" onClick={onDone}>Cancel</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => void generate()}>
              {busy ? 'Creating…' : 'Create pairing command'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="cm-adv-row">
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
              <b>Run this once on your server</b>
              {/* The code is long now (it can't be guessed) and is already inside the command below, so only its time shows. */}
              <span>{remainingSec > 0 ? `The command works for ${mins}:${secs}` : 'The command expired'}</span>
            </span>
            <div className="cm-seg" role="group" aria-label="Install method">
              <button type="button" aria-pressed={mode === 'docker'} onClick={() => setMode('docker')}>Docker</button>
              <button type="button" aria-pressed={mode === 'script'} onClick={() => setMode('script')}>Linux script</button>
            </div>
          </div>
          <div className="cm-pair-cmd" data-pair-command>{cmd}</div>
          <div className="cm-pair-meta">
            <span>{remainingSec > 0 ? 'Waiting for server to connect…' : 'Code expired. Create a new one to try again.'}</span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn small quiet" onClick={onDone}>Close</button>
              {remainingSec === 0 ? (
                <button type="button" className="btn small" disabled={busy} onClick={() => void generate()}>New code</button>
              ) : (
                <button type="button" className="btn small" onClick={() => void copyToast(cmd, 'Command copied')}>Copy command</button>
              )}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** Removing runs docker rm -f, so everything on it goes. Attached containers are only detached; failed installs don't ask. */
function removeComputer(s: SandboxView) {
  const run = async () => {
    await api('DELETE', `/api/computers/${s.id}`);
    await refreshComputers();
  };
  if (s.state === 'failed') return void run().then(() => toast(`Removed ${s.name}`), (e: Error) => toastError(e.message));
  if (s.attached) {
    return confirmFirst({
      title: `Detach ${s.name}?`,
      body: <>Surfers stops showing it. <b>Your Docker container stays untouched.</b></>,
      action: 'Detach',
      done: `Detached ${s.name}`,
      run,
    });
  }
  // Offline because Docker is closed: it can't be deleted yet, so say when it will be.
  const later = s.state === 'offline' && s.step !== 'Not found in Docker';
  confirmFirst({
    title: `Remove ${s.name}?`,
    body: later ? (
      <>It goes from the app now, and is deleted from Docker with <b>everything on it</b> the next time Docker runs.</>
    ) : s.state === 'offline' ? (
      <>The app stops showing it. It's no longer in Docker, so there's nothing else to delete.</>
    ) : (
      <>The sandbox is deleted from this {MAC} with <b>everything on it</b>, including sites you signed in to in its browser.</>
    ),
    action: 'Remove',
    done: `Removed ${s.name}`,
    run,
  });
}

function SandboxRow({ ctx, s, all, docker, onConfigure }: { ctx: Ctx; s: SandboxView; all: SandboxView[]; docker: ComputersView['docker']['state']; onConfigure: () => void }) {
  const act = (p: Promise<unknown>) => void ctx.run(() => p.then(refreshComputers));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(s.name);
  const undo = useRef(false);
  useEffect(() => {
    if (!editing) setDraft(s.name);
  }, [s.name, editing]);
  const finishRename = () => {
    setEditing(false);
    const next = draft.trim();
    if (undo.current || !next || next === s.name) {
      undo.current = false;
      setDraft(s.name);
      return;
    }
    void ctx.run(() => api('PATCH', `/api/computers/${s.id}`, { name: next }).then(refreshComputers));
  };
  // Right after an install finishes, the dot pops and a check draws in for a moment.
  const was = useRef(s.state);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const before = was.current;
    was.current = s.state;
    if (before !== 'installing' || s.state !== 'running') return;
    setReady(true);
    const t = setTimeout(() => setReady(false), 1700);
    return () => clearTimeout(t);
  }, [s.state]);
  const { assigned, driving, queued } = sandboxCrew(ctx.snap, s);
  // Starting and stopping take Docker a few seconds: the button says so, and a second press does nothing.
  const [turning, setTurning] = useState<'start' | 'stop' | null>(null);
  const turn = async (to: 'start' | 'stop') => {
    if (turning) return;
    setTurning(to);
    await ctx.run(() => api('POST', `/api/computers/${s.id}/${to}`).then(refreshComputers));
    setTurning(null);
  };
  // A crew member in the middle of something on it gets asked about first.
  const stop = () => {
    if (!driving) return void turn('stop');
    confirmFirst({
      title: `Stop ${s.name}?`,
      body: <><b>{driving.name} is using it right now</b>{queued.length ? `, and ${queued.length} more ${queued.length === 1 ? 'is' : 'are'} waiting for it` : ''}. What it's doing there is cut off. Nothing on the sandbox is deleted, and it starts again when a crew member needs it.</>,
      action: 'Stop',
      calm: true,
      run: async () => {
        setTurning('stop');
        try {
          await api('POST', `/api/computers/${s.id}/stop`);
          await refreshComputers();
        } finally {
          setTurning(null);
        }
      },
    });
  };
  const sizeNote = s.sizeBytes && s.state !== 'installing' && s.state !== 'failed' ? ' · ' + formatBytes(s.sizeBytes) : '';
  const extras = [s.shell ? 'Shell on' : '', s.localhostBridge ? `${MAC} localhost` : ''].filter(Boolean).join(' · ');
  return (
    <div
      className={'grow cm-row' + (ready ? ' ready' : '')}
      data-computer={s.name}
      data-state={s.state}
      onContextMenu={onMenu(() => [
        ...(s.state !== 'installing' && s.state !== 'failed' ? [{ label: 'Settings…', run: onConfigure }, { label: 'Rename…', run: () => setEditing(true) }] : []),
        ...(s.state === 'running' ? [{ label: 'Copy docker exec', run: () => void copyToast(dockerExecCmd(s), 'Command copied') }, { label: 'Stop', disabled: !!turning, run: stop }] : []),
        ...(s.state === 'stopped' ? [{ label: 'Start', disabled: !!turning, run: () => void turn('start') }] : []),
        '-' as const,
        {
          label: s.state === 'installing' ? 'Cancel install' : s.attached ? 'Detach…' : 'Remove…',
          danger: true,
          run: () =>
            s.state === 'installing'
              ? act(api('DELETE', `/api/computers/${s.id}`))
              : removeComputer(s),
        },
      ])}
    >
      <Dot s={s} />
      <span className="frow-name cm-row-main" title={s.state === 'failed' ? s.step : undefined}>
        {editing ? (
          <input
            className="cm-rename-input"
            aria-label="Sandbox name"
            autoFocus
            value={draft}
            maxLength={40}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={finishRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                undo.current = true;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="cm-rename-btn"
            aria-label={`${s.name}, rename sandbox`}
            title="Click to rename"
            disabled={s.state === 'installing'}
            onClick={() => setEditing(true)}
          >
            <b>{s.name}</b>
            {s.state !== 'installing' && <span className="cm-rename-hint" aria-hidden="true">Rename</span>}
          </button>
        )}
        <span key={s.state + (s.step || '') + (driving?.id || '')} className="cm-step">
          {driving ? (
            <>
              <span className="cm-driving-text">{driving.name} is using it{queued.length ? ` · ${queued.length} queued` : ''}</span>
              {s.imageName ? ' · ' + s.imageName : ''}
              {sizeNote}
            </>
          ) : (
            <>
              {stateLabel(s)}
              {/* While Docker is closed, the row under the list already says why. */}
              {s.state === 'offline' ? (docker === 'ok' ? ' · ' + (s.step || '') : '') : s.imageName && s.state !== 'failed' ? ' · ' + s.imageName : ''}
              {extras ? ' · ' + extras : ''}
              {sizeNote}
            </>
          )}
        </span>
      </span>
      {s.state !== 'installing' && s.state !== 'failed' && (
        <CrewAccessPill ctx={ctx} s={s} all={all} assigned={assigned} driving={driving} />
      )}
      {ready && (
        <span className="cm-check" aria-hidden="true">
          <Icon name="check" size={15} sw={2} />
        </span>
      )}
      {s.state === 'installing' &&
        (s.progress !== undefined ? (
          <span className="cm-bar" role="progressbar" aria-valuenow={s.progress} aria-label="Progress"><span style={{ width: s.progress + '%' }} /></span>
        ) : (
          <span className="cm-bar indet" role="progressbar" aria-label="Progress"><span /></span>
        ))}
      {s.state === 'running' && <button className="btn small quiet" disabled={!!turning} aria-busy={turning === 'stop' || undefined} onClick={stop}>{turning === 'stop' ? 'Stopping…' : 'Stop'}</button>}
      {s.state === 'stopped' && <button className="btn small quiet" disabled={!!turning} aria-busy={turning === 'start' || undefined} onClick={() => void turn('start')}>{turning === 'start' ? 'Starting…' : 'Start'}</button>}
      {s.state !== 'installing' && s.state !== 'failed' && (
        <button className="iconbtn cm-cfg-btn" aria-label={'Settings for ' + s.name} title="Sandbox settings" onClick={onConfigure}>
          <Icon name="fwd" size={14} />
        </button>
      )}
      {s.state === 'installing' ? (
        <button className="btn small quiet" onClick={() => act(api('DELETE', `/api/computers/${s.id}`))}>Cancel</button>
      ) : (
        <button className="x" aria-label={(s.attached ? 'Detach ' : 'Remove ') + s.name} title={s.attached ? 'Detach' : 'Remove'} onClick={() => removeComputer(s)}>
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}

/** Detail sub-page inside Settings → Computers: capabilities, direct Mac connect, and storage maintenance. */
function SandboxDetail({ ctx, s, onBack }: { ctx: Ctx; s: SandboxView; onBack: () => void }) {
  const isRemote = s.location === 'remote';
  const base = isRemote ? `/api/computers/remote/${s.id}` : `/api/computers/${s.id}`;
  const [storage, setStorage] = useState<SandboxStorageInfo | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resizing, setResizing] = useState(false);
  const loadStorage = () => (isRemote ? Promise.resolve() : api<SandboxStorageInfo>('GET', `${base}/storage`).then(setStorage, () => undefined));
  useEffect(() => {
    void loadStorage();
  }, [s.id, s.state, isRemote]);

  const patch = (body: Partial<SandboxView>, msg?: string) =>
    void ctx.run(async () => {
      const now = await api<SandboxView>('PATCH', base, body);
      await refreshComputers();
      if (body.localhostBridge === false && now.networkError) throw new Error(`Couldn't turn this off: ${now.networkError}`);
      if (msg) toast(msg);
    });

  const setViewport = (viewport: SandboxViewport) => {
    if ((s.viewport || '1440x900') === viewport) return;
    setResizing(true);
    void ctx
      .run(async () => {
        await api('PATCH', base, { viewport });
        await refreshComputers();
        toast(`Screen size → ${viewport.replace('x', '×')}`);
      })
      .finally(() => setResizing(false));
  };

  const cleanCache = () => {
    setCleaning(true);
    void ctx
      .run(async () => {
        const r = await api<{ freedBytes: number }>('POST', `${base}/clean`);
        await refreshComputers();
        await loadStorage();
        toast(r.freedBytes > 0 ? `Freed ${formatBytes(r.freedBytes)} · logins kept` : 'Browser cache is already clean');
      })
      .finally(() => setCleaning(false));
  };

  const resetBrowser = () =>
    confirmFirst({
      title: `Reset ${s.name}'s browser?`,
      body: <>Clears cookies, open tabs, and Downloads. <b>The sandbox name and crew access stay.</b></>,
      action: 'Reset',
      done: `Reset ${s.name}'s browser`,
      run: async () => {
        setResetting(true);
        try {
          await api('POST', `${base}/reset`);
          await refreshComputers();
          await loadStorage();
        } finally {
          setResetting(false);
        }
      },
    });

  const execCmd = dockerExecCmd(s);
  const openTerm = () =>
    void ctx.run(async () => {
      const r = await api<{ command: string; opened: boolean }>('POST', `${base}/terminal`);
      if (!r.opened) {
        await copyText(r.command);
        toast('Command copied. Paste it in a terminal.');
      }
    });

  const total = storage?.totalBytes || s.sizeBytes || 0;
  const baseBytes = storage?.baseBytes || 0;
  const cache = storage?.cacheBytes || 0;
  const dl = storage?.downloadsBytes || 0;

  return (
    <div className="cm-detail" data-sandbox-detail={s.id}>
      <button type="button" className="ps-back" onClick={onBack}>
        <Icon name="back" size={16} />
        <span>Computers</span>
      </button>
      <div className="cm-detail-head">
        <Dot s={s} />
        <h3>{s.name}</h3>
        {isRemote && <span className="cm-tag">VPS</span>}
        {isRemote && <span className="cm-tag add">E2E encrypted</span>}
        {s.place && <span className="cm-tag">{s.place}</span>}
        {s.shell && <span className="cm-tag work">Shell on</span>}
        {!isRemote && s.localhostBridge && <span className="cm-tag add">{MAC} localhost</span>}
        {!isRemote && s.attached && <span className="cm-tag">Attached</span>}
      </div>

      <div>
        <div className="gcap"><span>Capabilities</span><span>Applies to crew using this {isRemote ? 'server' : 'sandbox'}</span></div>
        <div className="group">
          <label className="grow cm-share">
            <span className="frow-name">
              <b>Shell access (computer_exec)</b>
              <span>Lets crew run Linux commands inside this {isRemote ? 'server' : 'sandbox'}, and shows a Shell tab.</span>
            </span>
            <input
              type="checkbox"
              className="cm-switch"
              checked={!!s.shell}
              onChange={(e) => patch({ shell: e.target.checked }, e.target.checked ? 'Shell access turned on' : 'Shell access turned off')}
            />
          </label>
          {!isRemote && (
            <label className="grow cm-share">
              <span className="frow-name">
                <b>Reach apps on this {MAC}</b>
                <span>
                  {s.networkError
                    ? `Couldn't be turned off, so this sandbox still reaches apps on this ${MAC}: ${s.networkError}.`
                    : `Lets this sandbox open your local dev servers at http://host.docker.internal:<port>. ${s.attached ? 'An attached container keeps its own network either way.' : `Off, it can't reach this ${MAC} or your other containers.`}`}
                </span>
              </span>
              <input
                type="checkbox"
                className="cm-switch"
                checked={!!s.localhostBridge}
                onChange={(e) => patch({ localhostBridge: e.target.checked }, e.target.checked ? `${MAC} localhost bridge enabled` : `${MAC} localhost bridge disabled`)}
              />
            </label>
          )}
          {!s.attached && (
            <div className="grow cm-share" style={{ flexWrap: 'wrap' }}>
              <span className="frow-name">
                <b>Screen size</b>
                <span>Switch resolution for desktop or mobile testing.</span>
              </span>
              <div className="cm-seg" role="group" aria-label="Screen size">
                {VIEWPORT_OPTIONS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    disabled={resizing}
                    aria-pressed={(s.viewport || '1440x900') === v.id}
                    onClick={() => setViewport(v.id)}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {isRemote ? (
        <div>
          <div className="gcap"><span>Connection</span><span>Outbound WebSocket via Surfers Relay</span></div>
          <div className="group">
            <div className="grow cm-share" style={{ flexWrap: 'wrap' }}>
              <span className="frow-name">
                <b>{stateLabel(s)}{s.place ? ' · ' + s.place : ''}</b>
                <span>All actions, screenshots, and files are end-to-end encrypted between this {MAC} and your server.</span>
              </span>
              <button type="button" className="btn small quiet" onClick={() => removeRemoteComputer(s, onBack)}>Disconnect…</button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div>
            <div className="gcap"><span>Connect from this {MAC}</span><span>For debugging and installing tools</span></div>
            <div className="group">
              <div className="grow cm-share" style={{ flexWrap: 'wrap' }}>
                <span className="frow-name">
                  <b>Direct shell</b>
                  <span className="mono">{execCmd}</span>
                </span>
                <span className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn small quiet" onClick={() => void copyToast(execCmd, 'Command copied')}>Copy</button>
                  {s.state === 'running' && <button type="button" className="btn small quiet" onClick={openTerm}>{isMac ? 'Open Terminal' : 'Open a console window'}</button>}
                </span>
              </div>
            </div>
          </div>

          {!s.attached && (
            <div>
              <div className="gcap"><span>Storage and maintenance</span><span>{total ? formatBytes(total) + ' used' : 'Start to inspect'}</span></div>
              <div className="group">
                <div className="grow cm-disk">
                  {total > 0 && (
                    <>
                      <div className="cm-disk-bar" aria-hidden="true">
                        <span className="cm-disk-base" style={{ width: `${(baseBytes / total) * 100}%` }} />
                        <span className="cm-disk-cache" style={{ width: `${(cache / total) * 100}%` }} />
                        <span className="cm-disk-dl" style={{ width: `${(dl / total) * 100}%` }} />
                      </div>
                      <div className="cm-disk-legend">
                        <span><i className="cm-sw base" />Base · {formatBytes(baseBytes)}</span>
                        <span><i className="cm-sw cache" />Browser cache · {formatBytes(cache)}</span>
                        <span><i className="cm-sw dl" />Downloads · {formatBytes(dl)}</span>
                      </div>
                    </>
                  )}
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn small quiet" disabled={s.state !== 'running' || cleaning} onClick={cleanCache}>
                      {cleaning ? 'Cleaning…' : 'Clean browser cache'}
                    </button>
                    <button type="button" className="btn small quiet" disabled={s.state !== 'running' || resetting} onClick={resetBrowser}>
                      {resetting ? 'Resetting…' : 'Reset browser to fresh…'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Shows which crew members can reach this sandbox, and lets you grant or revoke access in one click. */
function CrewAccessPill({ ctx, s, all, assigned, driving }: { ctx: Ctx; s: SandboxView; all: SandboxView[]; assigned: Project[]; driving: Project | null }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const [shown, closing] = usePresence(open, 100);
  const [at, setAt] = useState<React.CSSProperties>({});
  const key = sandboxKey(s);
  const toggleOpen = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt({ position: 'fixed', top: r.bottom + 6, right: Math.max(12, window.innerWidth - r.right) });
    setOpen((o) => !o);
  };
  const toggleCrew = (p: Project) => {
    const here = p.computer === key;
    pickFor(ctx, p.id, here ? null : key);
  };
  const label = assigned.length === 0 ? 'No crew' : assigned.length === 1 ? assigned[0].name : `${assigned.length} crew`;
  return (
    <div ref={ref} className="cm-crew-wrap">
      <button
        type="button"
        className={'cm-crew-pill' + (assigned.length ? '' : ' empty')}
        data-crew-pill={s.id}
        aria-haspopup="menu"
        aria-expanded={open}
        title={assigned.length ? `Crew with access: ${assigned.map((p) => p.name).join(', ')}` : 'Assign crew members to this sandbox'}
        onClick={toggleOpen}
      >
        {assigned.length > 0 && (
          <span className="cm-av-stack" aria-hidden="true">
            {assigned.slice(0, 3).map((p) => (
              <span key={p.id} className={'cm-av-ring' + (driving?.id === p.id ? ' live' : '')}>
                <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={18} />
              </span>
            ))}
          </span>
        )}
        <span className="cm-crew-label">{label}</span>
      </button>
      {shown && (
        <Glide items=".poprow" className={'menu cm-menu cm-crew-menu' + (closing ? ' closing' : '')} role="menu" style={at}>
          <div className="cm-pop-title">Crew with access to {s.name}</div>
          {ctx.snap.projects.length === 0 ? (
            <div className="cm-pop-note">No crew members yet.</div>
          ) : (
            ctx.snap.projects.map((p) => {
              const here = p.computer === key;
              const other = p.computer && !here ? all.find((x) => sandboxKey(x) === p.computer) : null;
              const sub = here ? (driving?.id === p.id ? 'Using it right now' : 'Can reach this sandbox') : other ? `Uses ${other.name}` : 'No sandbox yet';
              return (
                <button key={p.id} role="menuitemcheckbox" aria-checked={here} className="poprow" onClick={() => toggleCrew(p)}>
                  <span className={'cm-av-ring' + (driving?.id === p.id ? ' live' : '')}>
                    <Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={22} />
                  </span>
                  <span className="t"><b>{p.name}</b><span>{sub}</span></span>
                  {here && <Icon name="check" size={15} />}
                </button>
              );
            })
          )}
          {assigned.length > 1 && (
            <div className="cm-pop-note">These {assigned.length} crew members share browser logins, open tabs, and Downloads.</div>
          )}
        </Glide>
      )}
    </div>
  );
}

function AddSandbox({ ctx, taken, onStart, onFail, onDone }: { ctx: Ctx; taken: string[]; onStart: (name: string) => void; onFail: () => void; onDone: () => void }) {
  const [name, setName] = useState(() => {
    let n = taken.length + 1;
    while (taken.includes('Linux ' + n)) n++;
    return 'Linux ' + n;
  });
  const [image, setImage] = useState<SandboxImage>('chromium');
  const [advOpen, setAdvOpen] = useState(false);
  const [source, setSource] = useState<'preset' | 'custom' | 'existing'>('preset');
  const [customImage, setCustomImage] = useState('');
  const [autoWrap, setAutoWrap] = useState(true);
  const [existing, setExisting] = useState<ExternalContainer[]>([]);
  const [loadingExisting, setLoadingExisting] = useState(false);
  const [pickedExisting, setPickedExisting] = useState('');
  const [viewport, setViewport] = useState<SandboxViewport>('1440x900');
  const [shell, setShell] = useState(false);
  const [localhostBridge, setLocalhostBridge] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.select(), []);
  useEffect(() => {
    if (source !== 'existing') return;
    setLoadingExisting(true);
    api<{ containers: ExternalContainer[] }>('GET', '/api/computers/containers')
      .then((r) => {
        setExisting(r.containers);
        if (!pickedExisting && r.containers[0]) setPickedExisting(r.containers[0].name);
      })
      .finally(() => setLoadingExisting(false));
  }, [source]);
  const pickPreset = (id: SandboxImage) => {
    setImage(id);
    setSource('preset');
    setShell(id === 'dev');
  };
  const canSubmit = !!name.trim() && (source === 'preset' || (source === 'custom' && !!customImage.trim()) || (source === 'existing' && !!pickedExisting));
  const go = () => {
    if (!canSubmit) return;
    const n = name.trim();
    const body =
      source === 'existing'
        ? { name: n, existingContainer: pickedExisting, viewport, shell, localhostBridge }
        : source === 'custom'
          ? { name: n, image: 'custom', customImage: customImage.trim(), autoWrap, viewport, shell, localhostBridge }
          : { name: n, image, viewport, shell, localhostBridge };
    onStart(n);
    void ctx.run(() => api('POST', '/api/computers', body).then(refreshComputers, (e) => (onFail(), Promise.reject(e))));
    onDone();
  };
  return (
    <div className="grow cm-form" data-add-form onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onDone())}>
      <input ref={first} aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} className="cm-name" />
      <div className="cm-images" role="radiogroup" aria-label="What to install">
        {IMAGES.map((i) => (
          <button key={i.id} type="button" role="radio" aria-checked={source === 'preset' && image === i.id} className="cm-image" onClick={() => pickPreset(i.id)}>
            <span className="cm-radio" />
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}><b>{i.name}</b><span>{i.sub}</span></span>
          </button>
        ))}
      </div>
      <button type="button" className="cm-adv-toggle" data-adv-toggle aria-expanded={advOpen} onClick={() => setAdvOpen((o) => !o)}>
        <Icon name={advOpen ? 'chev' : 'fwd'} size={13} />
        <span>Custom image and advanced options</span>
      </button>
      {advOpen && (
        <div className="cm-adv-box">
          <div className="cm-adv-row">
            <span className="cm-adv-lbl">Source</span>
            <div className="cm-seg" role="group" aria-label="Sandbox source">
              <button type="button" aria-pressed={source === 'preset'} onClick={() => setSource('preset')}>Preset</button>
              <button type="button" aria-pressed={source === 'custom'} onClick={() => setSource('custom')}>Custom image</button>
              <button type="button" aria-pressed={source === 'existing'} onClick={() => (setSource('existing'), setShell(true))}>Existing container</button>
            </div>
          </div>
          {source === 'custom' && (
            <div className="cm-adv-col">
              <input
                className="cm-name mono"
                aria-label="Docker image"
                placeholder="e.g. ubuntu:24.04 or mcr.microsoft.com/playwright:noble"
                value={customImage}
                onChange={(e) => setCustomImage(e.target.value)}
              />
              <label className="cm-adv-row" style={{ cursor: 'pointer' }}>
                <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
                  <b>Add Surfers screen automatically</b>
                  <span>Wraps your image with a virtual display and Chromium</span>
                </span>
                <input type="checkbox" className="cm-switch" checked={autoWrap} onChange={(e) => setAutoWrap(e.target.checked)} />
              </label>
            </div>
          )}
          {source === 'existing' && (
            <div className="cm-adv-col">
              {loadingExisting ? (
                <span className="faint" style={{ fontSize: 13 }}>Looking for containers…</span>
              ) : existing.length === 0 ? (
                <span className="faint" style={{ fontSize: 13 }}>No other Docker containers found on this {MAC}.</span>
              ) : (
                existing.map((c) => (
                  <button key={c.name} type="button" role="radio" aria-checked={pickedExisting === c.name} className="cm-image" onClick={() => setPickedExisting(c.name)}>
                    <span className="cm-radio" />
                    <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
                      <b className="mono">{c.name}</b>
                      <span>{c.image} · {c.state === 'running' ? 'Running' : 'Stopped'}{c.hasNoVnc ? ' · port 6080' : ''}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
          <div className="cm-sep" />
          <div className="cm-adv-row">
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
              <b>Screen size</b>
              <span>Default viewport for Chromium</span>
            </span>
            <div className="cm-seg" role="group" aria-label="Screen size">
              {VIEWPORT_OPTIONS.map((v) => (
                <button key={v.id} type="button" aria-pressed={viewport === v.id} onClick={() => setViewport(v.id)}>{v.short}</button>
              ))}
            </div>
          </div>
          <label className="cm-adv-row" style={{ cursor: 'pointer' }}>
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
              <b>Shell access (computer_exec)</b>
              <span>Lets crew run Linux commands inside this sandbox</span>
            </span>
            <input type="checkbox" className="cm-switch" checked={shell} onChange={(e) => setShell(e.target.checked)} />
          </label>
          <label className="cm-adv-row" style={{ cursor: 'pointer' }}>
            <span className="frow-name" style={{ flexDirection: 'column', gap: 0 }}>
              <b>Reach apps on this {MAC}</b>
              <span>Allows opening localhost dev servers via host.docker.internal</span>
            </span>
            <input type="checkbox" className="cm-switch" checked={localhostBridge} onChange={(e) => setLocalhostBridge(e.target.checked)} />
          </label>
        </div>
      )}
      <div className="row">
        <span className="faint" style={{ fontSize: 13, flex: 1 }}>
          {source === 'existing' ? 'Attaches without restarting your container' : 'The first one takes a few minutes to download'}
        </span>
        <button type="button" className="btn small quiet" onClick={onDone}>Cancel</button>
        <button type="button" className="btn small" disabled={!canSubmit} onClick={go}>{source === 'existing' ? 'Attach' : 'Install'}</button>
      </div>
    </div>
  );
}

/* ───────────── The picker: which computer this project uses ───────────── */

export function ComputerPicker({ ctx, project, align = 'right' }: { ctx: Ctx; project: Project; align?: 'left' | 'right' }) {
  const v = useComputers();
  const current = useProjectComputer(project);
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const [shown, closing] = usePresence(open, 100);
  // Fixed to the window, so the tab strip's scrolling does not clip the menu.
  const [at, setAt] = useState<React.CSSProperties>({});
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(align === 'left' ? { position: 'fixed', top: r.bottom + 6, left: r.left, right: 'auto', transformOrigin: 'top left' } : { position: 'fixed', top: r.bottom + 6, right: window.innerWidth - r.right });
    setOpen((o) => !o);
    void refreshComputers();
  };
  const choose = (key: string | null, s?: SandboxView) => {
    pickFor(ctx, project.id, key);
    if (s && key?.startsWith('local:') && s.state === 'stopped') void ctx.run(() => api('POST', `/api/computers/${s.id}/start`).then(refreshComputers));
    setOpen(false);
  };
  const row = (key: string, s: SandboxView, sub: string, peers: Project[]) => (
    <button key={key} role="menuitemradio" aria-checked={current?.key === key} className="poprow" disabled={s.state === 'installing' || s.state === 'failed'} onClick={() => choose(key, s)}>
      <Dot s={s} />
      <span className="t"><b>{s.name}</b><span>{sub}</span></span>
      {peers.length > 0 && (
        <span className="cm-av-stack" aria-hidden="true">
          {peers.slice(0, 2).map((p) => (
            <span key={p.id} className="cm-av-ring"><Avatar id={avatarOf(p)} accessory={accessoryOf(p)} size={16} /></span>
          ))}
        </span>
      )}
      {current?.key === key && <Icon name="check" size={15} />}
    </button>
  );
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="cm-pick" data-computer-picker aria-haspopup="menu" aria-expanded={open} title="Which computer agents use" onClick={toggle}>
        <Icon name="screen" size={15} />
        <span>{current ? current.name : 'Pick a sandbox'}</span>
        <Icon name="chev" size={13} />
      </button>
      {shown && (
        <Glide items=".poprow" className={'menu cm-menu' + (closing ? ' closing' : '')} role="menu" style={at}>
          <button role="menuitemradio" aria-checked={!current} className="poprow" onClick={() => choose(null)}>
            <span className="t"><b>None</b><span>No sandbox for {project.name}</span></span>
            {!current && <Icon name="check" size={15} />}
          </button>
          {(v?.local || []).map((s) => {
            const peers = ctx.snap.projects.filter((p) => p.id !== project.id && p.computer === localKey(s.id));
            const shared = peers.length ? `Shared with ${peers.slice(0, 2).map((p) => p.name).join(', ')}${peers.length > 2 ? ` +${peers.length - 2}` : ''}` : '';
            const status = s.state === 'stopped' ? 'Stopped · wakes when used' : s.state === 'offline' ? 'Offline · ' + offlineWhy(v).replace(/\.$/, '') : stateLabel(s);
            return row(localKey(s.id), s, shared ? `${status} · ${shared}` : status, peers);
          })}
          {(v?.remote || [])
            .filter((s) => s.state !== 'waiting')
            .map((s) => {
              const key = remoteKey(s.id);
              const peers = ctx.snap.projects.filter((p) => p.id !== project.id && p.computer === key);
              const shared = peers.length ? `Shared with ${peers.slice(0, 2).map((p) => p.name).join(', ')}${peers.length > 2 ? ` +${peers.length - 2}` : ''}` : '';
              const status = [stateLabel(s), 'VPS', s.place].filter(Boolean).join(' · ');
              return row(key, s, shared ? `${status} · ${shared}` : status, peers);
            })}
          {v?.mac && v.mac.state !== 'offline' && row(MY_BROWSER_KEY, v.mac, 'Your sign-ins · asks before each new site', [])}
          <div className="cm-sep" />
          <button className="poprow" onClick={() => (setOpen(false), ctx.openSettings('computers'))}>
            <Icon name="plus" size={16} />
            <span className="t"><b>Add or pair a sandbox</b></span>
          </button>
        </Glide>
      )}
    </div>
  );
}

/* ───────────── The pane: the sandbox's live screen ───────────── */

/** No sandbox picked yet: say what this pane is for and how to get one. */
export function NoSandbox({ ctx, project, corner, onClose }: { ctx: Ctx; project: Project; corner: React.ReactNode; onClose: () => void }) {
  const v = useComputers(true);
  const any = (v?.local.length || 0) + (v?.remote || []).filter((s) => s.state !== 'waiting').length + (v?.mac ? 1 : 0) > 0;
  return (
    <div className="b-wrap" data-sandbox="">
      <div className="b-tabs cm-head">
        <ComputerPicker ctx={ctx} project={project} align="left" />
        {corner}
      </div>
      <div className="b-empty" style={{ borderRadius: 12 }}>
        <span className="pill-opt">Optional</span>
        <p className="muted">{any ? 'Pick the sandbox this crew member uses. Agents browse there, and you can watch and take over.' : `Agents can test sites in a sandbox: a small Linux computer with Chromium, on this ${MAC} or on your own VPS.`}</p>
        {!any && (
          <div className="block-acts">
            <button className="btn" onClick={() => ctx.openSettings('computers')}>Add a sandbox</button>
            <button className="btn quiet" onClick={onClose}>Not now</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The live screen. `watch` keeps your clicks out (the side panel, until Take control); `driving` outlines it while they go through. */
export function SandboxScreen({
  ctx,
  project,
  picked,
  corner,
  watch,
  driving,
  handoff,
  onHandoffDone,
}: {
  ctx: Ctx;
  project: Project;
  picked: Picked;
  corner: React.ReactNode;
  watch?: boolean;
  driving?: boolean;
  handoff?: ComputerHandoffState | null;
  onHandoffDone?: () => void;
}) {
  const v = useComputers(true);
  const s = picked.sandbox;
  const isRemote = picked.key.startsWith('remote:');
  const onMyBrowser = picked.key === MY_BROWSER_KEY;
  // My browser's page is whatever size its Chrome window is: the pane takes its shape from the frames.
  const [macShape, setMacShape] = useState('');
  const waking = !!s && !isRemote && !onMyBrowser && (isOpening(s) || !!s.waking);
  const running = s?.state === 'running';
  const live = s ? sandboxCrew(ctx.snap, s) : { assigned: [], driving: null, queued: [] };
  const [handingBack, setHandingBack] = useState(false);
  const [paneMode, setPaneMode] = useState<'screen' | 'shell'>('screen');
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    if (!s?.shell && paneMode === 'shell') setPaneMode('screen');
  }, [s?.shell, paneMode]);
  useEffect(() => {
    if (handoff) setPaneMode('screen');
  }, [handoff?.questionId]);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const id = picked.key.split(':')[1];
  // After a few quick drops the screen stops retrying and offers Restart screen (screen-watch.ts).
  const [watchState, see] = useReducer(screenStep, LIVE);
  const phase = watchState.phase;
  // A new frame after a restart, so noVNC starts over instead of waiting out its retry delay.
  const [frameKey, setFrameKey] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    setUrl('');
    setError('');
    see({ type: 'healed' });
    if (!running || isRemote || onMyBrowser) return;
    let gone = false;
    api<{ url: string }>('POST', `/api/computers/${id}/screen`).then(
      // Only a sandbox's screen on this computer goes in the frame: while you view another computer, this address is its.
      (r) => !gone && (!getActiveRemote() && /^http:\/\/127\.0\.0\.1:\d+\/sbx\/[\w-]+\//.test(r.url) ? setUrl(r.url) : setError('This screen can’t be shown here.')),
      (e) => !gone && setError((e as Error).message),
    );
    return () => void (gone = true);
  }, [picked.key, running, isRemote]);

  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source && e.source === frame.current?.contentWindow && e.data?.surfersScreen === 'drop') see({ type: 'drop', at: Date.now() });
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  const restartScreen = () => {
    see({ type: 'heal' });
    api('POST', `/api/computers/${id}/screen/restart`).then(
      () => (setFrameKey((k) => k + 1), see({ type: 'healed' })),
      () => see({ type: 'heal-failed' }),
    );
  };
  const restartSandbox = () =>
    confirmFirst({
      title: `Restart ${picked.name}?`,
      body: <>The pages open in its Chromium will close. Its files and downloads stay.</>,
      action: 'Restart',
      run: async () => {
        see({ type: 'restart' });
        try {
          await api('POST', `/api/computers/${id}/restart`);
        } catch (e) {
          see({ type: 'heal-failed' });
          throw e;
        }
        setFrameKey((k) => k + 1);
        see({ type: 'healed' });
      },
    });

  const switchViewport = (viewport: SandboxViewport) => {
    if (!s || (s.viewport || '1440x900') === viewport) return;
    setResizing(true);
    void ctx
      .run(async () => {
        await api('PATCH', isRemote ? `/api/computers/remote/${id}` : `/api/computers/${id}`, { viewport });
        await refreshComputers();
        setFrameKey((k) => k + 1);
      })
      .finally(() => setResizing(false));
  };
  const vp = s?.viewport || '1440x900';
  const [vpW, vpH] = vp.split('x').map(Number);
  const screenReady = isRemote || onMyBrowser ? running : phase === 'live' && !!url;
  // Take over on My browser: the real Chrome window comes to the front on the Mac, where passkeys and Touch ID work.
  const showChrome = () => void ctx.run(() => api('POST', '/api/computers/mac/front'));
  useEffect(() => {
    if (onMyBrowser && handoff && running) showChrome();
  }, [onMyBrowser, handoff?.questionId, running]);

  return (
    <div className="b-wrap" data-sandbox={picked.name}>
      <div className="b-tabs cm-head">
        <ComputerPicker ctx={ctx} project={project} align="left" />
        {s && running && s.shell && (
          <div className="cm-seg" role="tablist" aria-label="Sandbox view">
            <button type="button" role="tab" aria-selected={paneMode === 'screen'} aria-pressed={paneMode === 'screen'} onClick={() => setPaneMode('screen')}>Screen</button>
            <button type="button" role="tab" aria-selected={paneMode === 'shell'} aria-pressed={paneMode === 'shell'} onClick={() => setPaneMode('shell')}>Shell</button>
          </div>
        )}
        {s && running && paneMode === 'screen' && !s.attached && !onMyBrowser && (
          <div className="cm-seg cm-vp-seg" role="group" aria-label="Viewport size">
            {VIEWPORT_OPTIONS.map((v) => (
              <button key={v.id} type="button" disabled={resizing} aria-pressed={vp === v.id} title={v.label} onClick={() => switchViewport(v.id)}>
                {v.short}
              </button>
            ))}
          </div>
        )}
        {s && !s.egoTools && (
          <span className="cm-status">
            <Dot s={waking ? { ...s, state: 'installing' } : s} />
            {waking ? 'Starting' : stateLabel(s)}
            {isRemote ? (s.place ? ' · ' + s.place : ' · VPS') : onMyBrowser ? '' : s.localhostBridge ? ' · localhost' : ''}
          </span>
        )}
        {s && onMyBrowser && running && !s.egoTools && (
          <button className="btn small quiet" data-show-chrome onClick={showChrome}>Show {s.browser || 'browser'}</button>
        )}
        {corner}
      </div>
      {!s ? (
        <div className="b-empty" style={{ borderRadius: 12 }}>
          <p className="muted">This sandbox isn't available right now.</p>
          <button className="btn quiet" onClick={() => ctx.openSettings('computers')}>Open Settings</button>
        </div>
      ) : onMyBrowser && s.egoTools ? (
        <EgoLive ctx={ctx} project={project} s={s} />
      ) : !running ? (
        <div className="b-empty" style={{ borderRadius: 12 }}>
          <div className={'b-progress b-progress-top' + (s.state === 'installing' || waking ? ' on' : '')} aria-hidden="true" />
          {onMyBrowser ? (
            s.state === 'offline' ? (
              <>
                <p className="muted" data-offline>My browser needs a Chromium browser on this Mac, like Chrome, Brave, Edge or Ego Lite.</p>
                <a className="btn quiet" href="https://www.google.com/chrome/" target="_blank" rel="noreferrer">Get Chrome</a>
              </>
            ) : (
              <>
                <p className="muted" data-closed>My browser is closed. It opens in the background when crew use it.</p>
                <button className="btn" onClick={() => void ctx.run(() => api('POST', '/api/computers/mac/open').then(refreshComputers))}>Open My browser</button>
              </>
            )
          ) : isRemote ? (
            <>
              <p className="muted" data-offline>
                {s.state === 'waiting'
                  ? `${s.name} is waiting for your approval in Settings → Computers.`
                  : `${s.name} is offline. Make sure surfers-node is running on that server.`}
              </p>
              <button className="btn quiet" onClick={() => ctx.openSettings('computers')}>Open Settings</button>
            </>
          ) : waking ? (
            <p className="muted" data-waking>{v?.docker.state === 'ok' ? `Starting ${s.name}` : `Opening ${dockerApp(v)}`}</p>
          ) : s.state === 'offline' ? (
            <>
              <p className="muted" data-offline>{s.name} is offline. {offlineWhy(v)}</p>
              {v?.docker.state === 'stopped' && v.docker.canOpen ? (
                <button className="btn" onClick={() => openDocker(ctx, s.id)}>Open {dockerApp(v)}</button>
              ) : v?.docker.state === 'stopped' ? (
                <p className="faint">Open {dockerApp(v)} and it comes back here.</p>
              ) : v?.docker.state === 'missing' ? (
                <a className="btn" href={DOCKER_LINK} target="_blank" rel="noreferrer">Get Docker</a>
              ) : (
                <button className="btn quiet" onClick={() => ctx.openSettings('computers')}>Open Settings</button>
              )}
            </>
          ) : s.state === 'stopped' ? (
            <>
              <p className="muted">{s.name} is stopped. It wakes automatically when a crew uses it.</p>
              <button className="btn" onClick={() => void ctx.run(() => api('POST', `/api/computers/${id}/start`).then(refreshComputers))}>Start now</button>
            </>
          ) : (
            <p className="muted">{s.state === 'failed' ? `Install failed: ${s.step}` : `Setting up ${s.name}. ${stateLabel(s)}`}</p>
          )}
        </div>
      ) : paneMode === 'shell' ? (
        <div className="b-frame cm-body" style={{ borderRadius: 12 }}>
          <SandboxShell id={id} s={s} remote={isRemote} />
        </div>
      ) : (
        <div className="b-frame cm-body" style={{ borderRadius: 12 }}>
          <div
            className={'cm-screen' + (watch ? ' watch' : '') + (driving ? ' driving' : '') + (vp === '390x844' ? ' is-mobile' : '')}
            style={{ aspectRatio: onMyBrowser && macShape ? macShape : `${vpW || 1440} / ${vpH || 900}` }}
          >
            {isRemote || onMyBrowser ? (
              <RemoteScreenCanvas id={id} s={s} watch={watch} driving={driving} frameKey={frameKey} base={onMyBrowser ? '/api/computers/mac' : undefined} onShape={onMyBrowser ? setMacShape : undefined} />
            ) : phase !== 'live' ? (
              <div className="cm-stopped" data-screen-state={phase}>
                <div className={'b-progress b-progress-top' + (phase === 'healing' || phase === 'restarting' ? ' on' : '')} aria-hidden="true" />
                {phase === 'healing' ? (
                  <p className="muted">Starting the screen…</p>
                ) : phase === 'restarting' ? (
                  <p className="muted">Restarting {s.name}…</p>
                ) : (
                  <>
                    <p className="muted">The sandbox screen stopped.{phase === 'failed' && " Restarting it didn't help."}</p>
                    {phase === 'stopped' ? (
                      <button className="btn" onClick={restartScreen}>Restart screen</button>
                    ) : (
                      <button className="btn" onClick={restartSandbox}>Restart sandbox</button>
                    )}
                  </>
                )}
              </div>
            ) : url ? (
              // The container serves this page, from an address of its own (server/frame-server.ts). It may run and
              // keep noVNC's settings there, but not open windows or take the app's window anywhere.
              <iframe ref={frame} key={frameKey} className="cm-frame" src={url} title={`${s.name} screen`} sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock" allow="clipboard-read; clipboard-write" />
            ) : (
              <span className="faint">{error || 'Connecting'}</span>
            )}
            {screenReady && (driving || live.driving) && !handoff && (
              <div className="cm-screen-pill" data-screen-driver>
                {driving ? (
                  <>
                    <span className="cm-dot on" aria-hidden="true" />
                    <span>You're in control</span>
                  </>
                ) : live.driving ? (
                  <>
                    <span className="cm-av-ring live"><Avatar id={avatarOf(live.driving)} accessory={accessoryOf(live.driving)} size={16} /></span>
                    <span>
                      {live.driving.name} {live.queued.length ? `driving · ${live.queued.map((q) => q.name).join(', ')} queued` : 'is driving'}
                    </span>
                  </>
                ) : null}
              </div>
            )}
            {screenReady && handoff && (
              <div className="cm-handoff-bar" data-handoff-bar>
                <span className="cm-handoff-who">
                  <Avatar id={avatarOf(project)} accessory={accessoryOf(project)} size={20} />
                  <span>{handoff.site ? `Signing in to ${handoff.site}` : `Taking over for ${project.name}`}{onMyBrowser ? ` in ${s.browser || 'My browser'}` : ''}</span>
                </span>
                {onMyBrowser && <button className="btn small quiet" onClick={showChrome}>Show {s.browser || 'browser'}</button>}
                <button
                  className="btn small"
                  disabled={handingBack}
                  onClick={() => {
                    setHandingBack(true);
                    void ctx
                      .run(() => api('POST', `/api/tasks/${handoff.taskId}/answer`, { questionId: handoff.questionId, answer: 'Done — hand back' }))
                      .finally(() => {
                        setHandingBack(false);
                        clearComputerHandoff();
                        onHandoffDone?.();
                      });
                  }}
                >
                  {handingBack ? 'Handing back…' : 'Done, hand back'}
                </button>
              </div>
            )}
          </div>
          {/* Left empty for now: routines will go here. */}
          <div className="cm-below" />
        </div>
      )}
    </div>
  );
}

/** Adaptive JPEG screen stream + direct mouse/keyboard forwarding for E2E remote servers. */
/**
 * Ego mode: the crew member's open Task Space, live, from screenshots Surfers takes through Ego's own CLI (ego-watch.ts).
 * Watch only: taking over happens in Ego Lite, which hands control back and forth itself.
 */
function EgoLive({ ctx, project, s }: { ctx: Ctx; project: Project; s: SandboxView }) {
  const [state, setState] = useState<{ available?: boolean; space?: { id: number; name: string; ownership: string } } | null>(null);
  const [shape, setShape] = useState('16 / 10');
  useEffect(() => {
    let live = true;
    const look = () => {
      if (document.hidden) return;
      void api<{ available?: boolean; space?: { id: number; name: string; ownership: string } }>('GET', `/api/projects/${project.id}/ego`)
        .then((r) => live && setState(r))
        .catch(() => live && setState({ available: true }));
    };
    look();
    const t = window.setInterval(look, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [project.id]);
  const open = () => void ctx.run(() => api('POST', '/api/computers/mac/open'));
  const space = state?.space;
  if (space && space.ownership !== 'user' && space.ownership !== 'agentDelegatedToUser') {
    return (
      <div className="b-frame cm-body" style={{ borderRadius: 12 }} data-ego-live={space.name}>
        <div className="cm-screen watch" style={{ aspectRatio: shape }}>
          <RemoteScreenCanvas id={`ego-${project.id}-${space.id}`} s={s} watch frameKey={space.id} base={`/api/projects/${project.id}/ego`} onShape={setShape} />
        </div>
        <div className="cm-ego-cap">
          <span className="faint">Space · {space.name}</span>
          <button className="btn small quiet" onClick={open}>Open Ego Lite</button>
        </div>
      </div>
    );
  }
  return (
    <div className="b-empty" style={{ borderRadius: 12 }} data-ego-tools>
      <p className="muted">
        {state?.available === false
          ? "Ego Lite's ego-browser tool isn't installed yet. Open Ego Lite once and it installs itself."
          : space?.ownership === 'agentDelegatedToUser'
            ? `${project.name} handed you its Space "${space.name}". Finish the step in Ego Lite.`
            : `${project.name} has no Space open in Ego Lite right now. When it uses the browser, you'll see it here.`}
      </p>
      <button className="btn" onClick={open}>Open Ego Lite</button>
    </div>
  );
}

function RemoteScreenCanvas({ id, s, watch, driving, frameKey, base = `/api/computers/remote/${id}`, onShape }: { id: string; s: SandboxView; watch?: boolean; driving?: boolean; frameKey: number; base?: string; onShape?: (ratio: string) => void }) {
  const [frame, setFrame] = useState<{ image: string; width: number; height: number; mime?: string } | null>(null);
  const [err, setErr] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);
  const busyRef = useRef(false);
  const interactive = !watch || !!driving;

  const pull = async () => {
    if (busyRef.current || document.hidden) return;
    busyRef.current = true;
    try {
      const q = driving ? 65 : 50;
      const f = await api<{ image: string; width: number; height: number; mime?: string }>('GET', `${base}/frame?q=${q}`);
      setFrame(f);
      if (onShape && f.width && f.height) onShape(`${f.width} / ${f.height}`);
      setErr('');
    } catch (e) {
      setErr((e as Error).message || 'Screen unavailable');
    } finally {
      busyRef.current = false;
    }
  };

  useEffect(() => {
    setFrame(null);
    setErr('');
    void pull();
    const ms = driving ? 900 : 1600;
    const t = window.setInterval(() => void pull(), ms);
    return () => clearInterval(t);
  }, [id, driving, frameKey, base]);

  const sendAct = async (body: Record<string, unknown>) => {
    try {
      const r = await api<{ image?: string }>('POST', `${base}/act`, body);
      if (r.image && frame) setFrame({ ...frame, image: r.image });
      else void pull();
    } catch {
      /* next frame poll reflects state */
    }
  };

  const toCoords = (e: React.MouseEvent) => {
    const img = imgRef.current;
    if (!img || !frame) return null;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.round(((e.clientX - rect.left) / rect.width) * frame.width);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * frame.height);
    return { x: Math.max(0, Math.min(frame.width - 1, x)), y: Math.max(0, Math.min(frame.height - 1, y)) };
  };

  const onClick = (e: React.MouseEvent<HTMLDivElement>, double = false) => {
    if (!interactive) return;
    const pt = toCoords(e);
    if (!pt) return;
    e.currentTarget.focus();
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    void sendAct({ action: 'click', x: pt.x, y: pt.y, button, double });
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!interactive) return;
    const pt = toCoords(e);
    if (!pt) return;
    void sendAct({ action: 'scroll', x: pt.x, y: pt.y, direction: e.deltaY > 0 ? 'down' : 'up', distance: 'small' });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!interactive) return;
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
    e.preventDefault();
    const special: Record<string, string> = {
      Enter: 'Return',
      Backspace: 'BackSpace',
      Escape: 'Escape',
      Tab: 'Tab',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'Page_Up',
      PageDown: 'Page_Down',
    };
    // AltGr types a character (Windows reports it as Ctrl+Alt): it falls through to typing below.
    if ((e.ctrlKey || e.metaKey || e.altKey) && !(altGr(e) && e.key.length === 1)) {
      const mod = e.altKey ? 'alt' : 'ctrl';
      const k = special[e.key] || e.key.toLowerCase();
      void sendAct({ action: 'key', keys: `${mod}+${k}` });
      return;
    }
    if (special[e.key]) {
      void sendAct({ action: 'key', keys: special[e.key] });
      return;
    }
    if (e.key.length === 1) {
      void sendAct({ action: 'type', text: e.key });
    }
  };

  return (
    <div
      className="cm-remote-canvas"
      data-remote-screen={id}
      tabIndex={interactive ? 0 : -1}
      onClick={(e) => onClick(e, false)}
      onDoubleClick={(e) => onClick(e, true)}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
    >
      {frame ? (
        <img ref={imgRef} className="cm-remote-img" src={`data:${frame.mime || 'image/jpeg'};base64,${frame.image}`} alt={`${s.name} screen`} draggable={false} />
      ) : (
        <span className="faint">{err || (s.location === 'mac' ? 'Connecting…' : 'Connecting over Relay…')}</span>
      )}
    </div>
  );
}

function SandboxShell({ id, s, remote }: { id: string; s: SandboxView; remote?: boolean }) {
  const [entries, setEntries] = useState<{ cmd: string; out: string; err: string; code: number }[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [histIdx, setHistIdx] = useState(-1);
  const outRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
  }, [entries, busy]);
  const runCmd = async () => {
    const cmd = input.trim();
    if (!cmd || busy) return;
    setInput('');
    setHistIdx(-1);
    if (cmd === 'clear') {
      setEntries([]);
      return;
    }
    setBusy(true);
    try {
      const r = await api<SandboxExecResult>('POST', remote ? `/api/computers/remote/${id}/exec` : `/api/computers/${id}/exec`, { command: cmd });
      setEntries((prev) => [...prev.slice(-40), { cmd, out: r.stdout, err: r.stderr, code: r.exitCode }]);
    } catch (e) {
      setEntries((prev) => [...prev.slice(-40), { cmd, out: '', err: (e as Error).message, code: 1 }]);
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runCmd();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(entries.length - 1, histIdx + 1);
      if (next >= 0 && entries[entries.length - 1 - next]) {
        setHistIdx(next);
        setInput(entries[entries.length - 1 - next].cmd);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = histIdx - 1;
      if (next < 0) {
        setHistIdx(-1);
        setInput('');
      } else if (entries[entries.length - 1 - next]) {
        setHistIdx(next);
        setInput(entries[entries.length - 1 - next].cmd);
      }
    }
  };
  const prompt = remote ? `${s.name}:~$` : s.attached ? `${s.containerName || s.name}:~$` : 'agent@sandbox:~$';
  return (
    <div className="cm-shell" data-sandbox-shell>
      <div className="cm-shell-out" ref={outRef}>
        {entries.length === 0 && (
          <div className="cm-shell-welcome">
            {remote ? `Shell inside ${s.name}. Commands run on your remote server over E2E encrypted Relay.` : `Shell inside ${s.name}. Commands run in the Linux container, not on your ${MAC}.`}
          </div>
        )}
        {entries.map((e, i) => (
          <div key={i} className="cm-shell-entry">
            <div className="cm-shell-cmd">
              <span className="cm-shell-p">{prompt}</span>
              <span>{e.cmd}</span>
              {e.code !== 0 && <span className="cm-shell-code">exit {e.code}</span>}
            </div>
            {e.out && <pre className="cm-shell-pre">{e.out}</pre>}
            {e.err && <pre className="cm-shell-pre err">{e.err}</pre>}
          </div>
        ))}
        {busy && <div className="cm-shell-welcome">Running…</div>}
      </div>
      <div className="cm-shell-bar">
        <span className="cm-shell-p">{prompt}</span>
        <input
          className="cm-shell-in"
          aria-label="Run shell command in sandbox"
          placeholder="Type a command and press Enter…"
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
        />
        {!remote && <button type="button" className="btn small quiet" onClick={() => void copyToast(dockerExecCmd(s), 'Command copied')}>Copy docker exec</button>}
      </div>
    </div>
  );
}
