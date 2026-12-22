/**
 * First-run setup (owner's pick, 2026-12-03: "B · One screen"), the rules in shared/setup.ts:
 * - SetupScreen: after sign-in, a Mac with no crew opens on one screen with the AI, the newest git repo, a crew member
 *   made from it and a safe first job already filled in. Start makes the crew member and sends the job, so the first
 *   thing you see is your crew working in your own project. Every row has Change; Skip leaves the old empty window.
 * - SetupRing: what's left (iPhone, notifications, GitHub, Commits as) as a ring in the sidebar's dock, with the
 *   iPhone's QR code right in it.
 */
import { useEffect, useRef, useState } from 'react';
import { renderSVG } from 'uqr';
import type { AgentId, ClaudeCodeView, CommitAsView, Folder, Project, RelayView } from '../shared/types';
import { DEFAULT_EFFORT, agentLabel, defaultModel, pickEffort } from '../shared/types';
import { defaultAccessoryOf, suggestAvatar } from '../shared/avatars';
import { crewJob, crewName, firstJobs, pickAgent, setupCount, setupItems, showSetupRing, type RecentRepo, type SetupItem, type SetupItemId } from '../shared/setup';
import type { Ctx } from './App';
import { api } from './api';
import { Avatar } from './avatar';
import { AgentMark, connectAgent, modelsOf, useAgents } from './agents';
import { PLAN_RISK, planRiskSeenKey } from './connect-stage';
import { openMenu, toast } from './menu';
import { openSignIn } from './sign-in';
import { resumeSteps } from './resume-steps';
import { Foam } from './surf';
import { Icon } from './ui';
import { MAC, shortHome, drag } from './platform';

const home = shortHome;

/** "10 min ago", "yesterday", "3 days ago": when a repo last changed. */
export function agoLabel(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : 'a while ago';
}

const Tick = () => (
  <span className="su-tick" aria-label="Ready">
    <Icon name="check" size={12} sw={2.2} />
  </span>
);

type Project0 = { kind: 'repo'; repo: RecentRepo } | { kind: 'folder'; folder: Folder } | { kind: 'none' };

/** The one setup screen. Covers the window until Start or Skip. */
export function SetupScreen({ ctx, onStarted }: { ctx: Ctx; onStarted: (p: Project) => void }) {
  const { view } = useAgents();
  const [cc, setCc] = useState<ClaudeCodeView | null>(null);
  const [repos, setRepos] = useState<RecentRepo[] | null>(null);
  const [where, setWhere] = useState<Project0 | null>(null);
  const [agentPick, setAgentPick] = useState<AgentId | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [editCrew, setEditCrew] = useState(false);
  const [first, setFirst] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // What Start has done so far, so pressing it again after a failure never adds a second crew member.
  const steps = useRef(new Set<string>());
  const made = useRef<Project | null>(null);

  useEffect(() => {
    void api('PUT', '/api/setup', { shown: true }).catch(() => undefined);
    void api<ClaudeCodeView>('GET', '/api/accounts/claude-code').then(setCc, () => setCc(null));
    void api<RecentRepo[]>('GET', '/api/setup/repos').then(
      (r) => (setRepos(r), setWhere((w) => w || (r[0] ? { kind: 'repo', repo: r[0] } : { kind: 'none' }))),
      () => (setRepos([]), setWhere((w) => w || { kind: 'none' })),
    );
  }, []);

  // The AI: your pick while it can still run, else the best one found (shared/setup.ts pickAgent).
  const agents = view?.agents || [];
  const auto = view ? pickAgent(agents, view.default, !!cc?.signedIn) : null;
  const pickable = (id: AgentId) => agents.some((a) => a.id === id && a.ready) || (id === 'claude' && !!cc?.signedIn);
  const chosen: { agent: AgentId; via?: 'claude-code' } | null =
    agentPick && pickable(agentPick) ? { agent: agentPick, ...(agentPick === 'claude' && !agents.find((a) => a.id === 'claude')?.ready ? { via: 'claude-code' as const } : {}) } : auto;
  const row = chosen ? agents.find((a) => a.id === chosen.agent) : undefined;
  const signingIn = agents.find((a) => a.waiting);

  const repoName = where?.kind === 'repo' ? where.repo.name : where?.kind === 'folder' ? where.folder.name : undefined;
  const crew = name ?? crewName(repoName);
  const does = job ?? crewJob(repoName);
  const avatar = suggestAvatar(crew + ' ' + does);
  const jobs = firstJobs(repoName);
  const firstJob = first ?? jobs[0]!;
  const risk = chosen && (chosen.via || (chosen.agent === 'claude' && row?.plan)) ? PLAN_RISK[chosen.agent] : undefined;
  const riskSeen = chosen ? localStorage.getItem(planRiskSeenKey(chosen.agent)) === '1' : true;

  const changeAi = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const ready = agents.filter((a) => a.ready || (a.id === 'claude' && cc?.signedIn));
    const rest = agents.filter((a) => !ready.includes(a));
    openMenu(
      r.left,
      r.bottom + 6,
      [
        ...ready.map((a) => ({ label: agentLabel(a.id) + (a.id === chosen?.agent ? ' ✓' : ''), run: () => setAgentPick(a.id) })),
        ...(rest.length ? ['-' as const, { head: 'Connect another' }, ...rest.map((a) => ({ label: agentLabel(a.id), run: () => connectAgent(a.id) }))] : []),
      ],
      el,
    );
  };

  const changeProject = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    openMenu(
      r.left,
      r.bottom + 6,
      [
        ...(repos || []).map((x) => ({ label: `${x.name}  ·  ${agoLabel(x.changedAt)}`, run: () => (setWhere({ kind: 'repo', repo: x }), setName(null), setJob(null), setFirst(null)) })),
        ...(repos?.length ? ['-' as const] : []),
        { label: 'Choose a folder…', run: () => void chooseFolder() },
        { label: 'No folder (not code)', run: () => (setWhere({ kind: 'none' }), setName(null), setJob(null), setFirst(null)) },
      ],
      el,
    );
  };

  const chooseFolder = async () => {
    if (!ctx.acc.canPickFolder) return ctx.openSettings();
    await ctx.run(async () => {
      const f = await api<Folder & { cancelled?: boolean }>('POST', '/api/folders/pick');
      if (!f.cancelled) (setWhere({ kind: 'folder', folder: f }), setName(null), setJob(null), setFirst(null));
    });
  };

  const start = async () => {
    if (!chosen || busy || !crew.trim()) return;
    setBusy(true);
    setError('');
    try {
      const m = defaultModel(modelsOf(view, chosen.agent));
      const path = where?.kind === 'repo' ? where.repo.path : where?.kind === 'folder' ? where.folder.path : undefined;
      if (risk) localStorage.setItem(planRiskSeenKey(chosen.agent), '1');
      // Until the crew member exists everything can safely run again (you may have picked another AI since).
      if (!made.current) steps.current.clear();
      await resumeSteps(steps.current, [
        // Claude Code was found signed in, but Claude still ran on an API key: Start switches it to your plan.
        ['via', async () => {
          if (chosen.via !== 'claude-code') return;
          await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
          await ctx.refreshAcc();
        }],
        ['default', async () => {
          if (view && view.default !== chosen.agent) await api('POST', '/api/agents/default', { agent: chosen.agent });
        }],
        ['crew', async () => {
          made.current = await api<Project>('POST', '/api/projects', {
            name: crew.trim(),
            kind: 'bot',
            job: does.trim() || undefined,
            folders: path ? [path] : [],
            agent: chosen.agent,
            model: m?.id || '',
            effort: pickEffort(m, DEFAULT_EFFORT),
            avatar,
          });
        }],
        ['job', async () => {
          if (firstJob.trim()) await api('POST', `/api/projects/${made.current!.id}/messages`, { text: firstJob.trim() });
        }],
        ['done', () => api('PUT', '/api/setup', { done: true })],
      ]);
      onStarted(made.current!);
    } catch (e) {
      setError((e as Error).message || "Couldn't start. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const skip = () => void ctx.run(() => api('PUT', '/api/setup', { done: true }));

  return (
    <div className="au-screen su-screen" data-tauri-drag-region={drag(true)} data-setup>
      <main className="au-main">
        <div className="au-step su-step">
          <h1>{chosen ? "You're all set" : 'One thing left'}</h1>
          <p className="muted au-lede">{chosen ? `We filled this in from your ${MAC}. Check it and start.` : 'Connect the AI your crew runs on. The rest is ready.'}</p>

          <div className="group su-rows">
            {/* The AI */}
            {!view ? (
              <div className="grow"><Foam rows={1} /></div>
            ) : chosen ? (
              <div className="grow" data-setup-row="ai">
                <Tick />
                <AgentMark id={chosen.agent} />
                <span className="frow-name"><b>{agentLabel(chosen.agent)}</b><span>{chosen.via ? 'Found Claude Code · signed in to your plan' : row?.line || 'Connected'}</span></span>
                <button className="linkbtn" aria-haspopup="menu" onClick={(e) => changeAi(e.currentTarget)}>Change</button>
              </div>
            ) : (
              <div className="grow su-need" data-setup-row="ai">
                <span className="su-todo" aria-hidden="true" />
                <span className="frow-name">
                  <b>Connect an AI</b>
                  <span>{signingIn ? (signingIn.waiting === 'install' ? `Getting ${agentLabel(signingIn.id)} ready…` : 'Finish signing in, in your browser') : 'Use a plan you already pay for'}</span>
                </span>
                {signingIn ? (
                  <span className="dv-spin" aria-hidden="true" />
                ) : (
                  <>
                    {/* Every AI gets the same quiet button: none is the app's pick. */}
                    <button className="btn small quiet" onClick={() => connectAgent('codex', 'plan')} data-connect="codex">ChatGPT</button>
                    <button className="btn small quiet" onClick={() => connectAgent('claude', 'plan')} data-connect="claude">Claude</button>
                    <button className="btn small quiet" onClick={() => ctx.openSettings('models')}>More</button>
                  </>
                )}
              </div>
            )}

            {/* The project */}
            {!where ? (
              <div className="grow"><Foam rows={1} /></div>
            ) : (
              <div className="grow" data-setup-row="project">
                <Tick />
                <span className="su-ic" aria-hidden="true"><Icon name={where.kind === 'none' ? 'folder' : 'git-branch'} size={15} /></span>
                <span className="frow-name">
                  {where.kind === 'repo' ? (
                    <><b>{where.repo.name}</b>{/* What it is comes first: a long path is cut at its end, and its last part is the name above anyway. */}<span>{repos?.[0] === where.repo ? 'your newest project' : agoLabel(where.repo.changedAt)} · {home(where.repo.path)}</span></>
                  ) : where.kind === 'folder' ? (
                    <><b>{where.folder.name}</b><span>{home(where.folder.path)}</span></>
                  ) : (
                    <><b>No folder</b><span>{repos?.length ? 'Your crew asks for folders when it needs them' : 'No git projects found · it can ask for folders later'}</span></>
                  )}
                </span>
                <button className="linkbtn" aria-haspopup="menu" onClick={(e) => changeProject(e.currentTarget)}>Change</button>
              </div>
            )}

            {/* The crew member */}
            <div className="grow" data-setup-row="crew">
              <Tick />
              <Avatar id={avatar} accessory={defaultAccessoryOf(avatar)} size={30} />
              <span className="frow-name"><b>{crew}</b><span>{does || 'Works out its job from your chat'}</span></span>
              <button className="linkbtn" onClick={() => setEditCrew(!editCrew)}>{editCrew ? 'Done' : 'Change'}</button>
            </div>
            {editCrew && (
              <div className="su-edit">
                <label className="lbl" htmlFor="su-name">Name</label>
                <input id="su-name" autoFocus value={crew} onChange={(e) => setName(e.target.value)} />
                <label className="lbl" htmlFor="su-job">What it does</label>
                <textarea id="su-job" rows={2} value={does} onChange={(e) => setJob(e.target.value)} placeholder="Optional" />
              </div>
            )}
          </div>

          <div className="su-first">
            <label className="lbl" htmlFor="su-first">First job</label>
            <input id="su-first" value={firstJob} onChange={(e) => setFirst(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void start()} data-first-job />
            <div className="su-chips">
              {jobs.filter((j) => j !== firstJob).slice(0, 2).map((j) => (
                <button key={j} className="su-chip" onClick={() => setFirst(j)}>{j}</button>
              ))}
            </div>
          </div>

          <button className="au-btn ink su-start" disabled={!chosen || busy || !crew.trim()} onClick={() => void start()} data-setup-start>
            {busy ? 'Starting…' : error && made.current ? 'Try again' : 'Start'}
          </button>
          {error && <p className="au-err" role="alert">{error}</p>}
          {risk && !riskSeen && <p className="au-fine su-risk">{risk.text}</p>}
          <p className="au-fine"><button className="linkbtn inline" onClick={skip} data-setup-skip>Skip</button> · Set things up yourself.</p>
        </div>
      </main>
    </div>
  );
}

/** The QR code of a link, as an SVG drawn by uqr (MIT). */
function Qr({ text }: { text: string }) {
  const svg = renderSVG(text, { border: 1, ecc: 'M', whiteColor: '#ffffff', blackColor: '#141518' });
  return <span className="su-qr" role="img" aria-label="QR code to add your iPhone" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** The iPhone's QR code, renewed before its 10 minutes run out. */
function PhoneQr({ relay }: { relay: RelayView | null }) {
  const [code, setCode] = useState<{ url: string; expiresAt: number } | null>(null);
  const [error, setError] = useState('');
  const signedIn = !!relay?.signedIn;
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    let t = 0;
    const get = () =>
      api<{ url: string; expiresAt: number }>('POST', '/api/relay/iphone-code').then(
        (c) => {
          if (!live) return;
          setCode(c);
          setError('');
          t = window.setTimeout(get, Math.max(30_000, c.expiresAt - Date.now() - 60_000));
        },
        (e) => live && setError((e as Error).message),
      );
    void get();
    return () => ((live = false), clearTimeout(t));
  }, [signedIn]);
  if (!signedIn)
    return (
      <div className="su-qrbox">
        <span className="frow-name"><b>Sign in first</b><span>Your iPhone joins the account on this {MAC}.</span></span>
        <button className="btn small" onClick={openSignIn}>Sign in</button>
      </div>
    );
  return (
    <div className="su-qrbox" data-phone-qr>
      {code ? <Qr text={code.url} /> : <span className="su-qr su-qr-wait"><span className="dv-spin" aria-hidden="true" /></span>}
      <span className="frow-name">
        <b>Scan with your iPhone's Camera</b>
        <span>{error || 'Opens Surfers and adds your iPhone. No sign-in, works once.'}</span>
      </span>
    </div>
  );
}

/** What to do about one ring item, as a button (or nothing when there's nothing to press here). */
function ItemAction({ ctx, item, def, commit, crew, onQr }: { ctx: Ctx; item: SetupItem; def: AgentId; commit: CommitAsView | null; crew?: Project; onQr: () => void }) {
  if (item.done) return null;
  if (item.id === 'ai') return <button className="btn small" onClick={() => connectAgent(def)}>Connect</button>;
  if (item.id === 'iphone') return <button className="btn small" onClick={onQr} data-show-qr>QR code</button>;
  if (item.id === 'github') return <button className="btn small" onClick={() => ctx.openSettings('accounts')}>Sign in</button>;
  if (item.id === 'commit' && crew && commit?.github)
    return (
      <button className="btn small" onClick={() => void ctx.run(() => api('PUT', `/api/projects/${crew.id}/commit-as`, { use: 'github' }).then(() => toast('Commits use your GitHub private email')))}>
        Use GitHub email
      </button>
    );
  return null;
}

/**
 * The ring in the sidebar's dock: setup left, done or skipped out of all. Click for the list; the iPhone's QR code
 * opens right in it, and closes by itself once the phone joins.
 */
export function SetupRing({ ctx, relay }: { ctx: Ctx; relay: RelayView | null }) {
  const { view } = useAgents();
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState(false);
  const [commit, setCommit] = useState<CommitAsView | null>(null);
  const crew = ctx.snap.projects.find((p) => p.kind === 'bot') || ctx.snap.projects[0];
  const gitCrew = crew?.folders.some((f) => f.isGit) ? crew : undefined;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!gitCrew) return setCommit(null);
    let live = true;
    void api<CommitAsView>('GET', `/api/projects/${gitCrew.id}/commit-as`).then((v) => live && setCommit(v), () => undefined);
    return () => void (live = false);
  }, [gitCrew?.id, JSON.stringify(gitCrew?.commitAs || null), ctx.acc.github.set]);

  const items = setupItems({ settings: ctx.snap.settings, agents: view?.agents || null, projects: ctx.snap.projects, relay, github: ctx.acc.github.set, githubLogin: ctx.acc.github.login, commit });

  // The phone joined while its QR code was up: say so and put the code away.
  const phones = items.find((i) => i.id === 'iphone')?.done;
  const was = useRef(phones);
  useEffect(() => {
    if (phones && !was.current) {
      toast('Your iPhone is in');
      setQr(false);
    }
    was.current = phones;
  }, [phones]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc));
  }, [open]);

  if (!showSetupRing(ctx.snap.settings, items)) return null;
  const { done, of } = setupCount(items);
  const skip = (id: SetupItemId) => void ctx.run(() => api('PUT', '/api/setup', { skip: id }));
  const left = items.filter((i) => !i.done && !i.skipped);
  const finished = items.filter((i) => i.done || i.skipped);
  const r = 8;
  const c = 2 * Math.PI * r;

  return (
    <div className="su-ring-wrap" ref={ref}>
      <button type="button" className={'act-strip su-strip' + (open ? ' open' : '')} aria-expanded={open} onClick={() => setOpen(!open)} data-setup-ring>
        <svg className="su-ring" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r={r} className="track" />
          <circle cx="10" cy="10" r={r} className="arc" strokeDasharray={`${(c * done) / of} ${c}`} />
        </svg>
        <span className="act-lbl">Setup {done} of {of}</span>
        <span className="su-left">{left.map((i) => SHORT[i.id]).slice(0, 2).join(', ')}</span>
        <Icon name="chev" size={12} className="act-chev" />
      </button>
      {open && (
        <div className="dock-pop su-pop" role="dialog" aria-label="Setup">
          <div className="dock-pop-head">
            <b>Setup {done} of {of}</b>
            <button className="linkbtn" onClick={() => void ctx.run(() => api('PUT', '/api/setup', { hidden: true }))}>Hide</button>
          </div>
          <div className="su-list">
            {left.map((i) => (
              <div key={i.id} className="su-item-wrap">
                <div className="su-item" data-setup-item={i.id}>
                  <span className="su-todo" aria-hidden="true" />
                  <span className="frow-name"><b>{i.title}</b><span>{i.line}</span></span>
                  {!i.waits && <ItemAction ctx={ctx} item={i} def={view?.default || 'claude'} commit={commit} crew={gitCrew} onQr={() => setQr(!qr)} />}
                  {i.id !== 'ai' && i.id !== 'crew' && (
                    <button className="iconbtn su-skip" aria-label={`Not now: ${i.title}`} data-tip="Not now" onClick={() => skip(i.id)}>
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </div>
                {i.id === 'iphone' && qr && <PhoneQr relay={relay} />}
              </div>
            ))}
          </div>
          {finished.length > 0 && (
            <p className="su-done">
              <Tick />
              <span>{finished.map((i) => (i.done ? i.title : `${i.title} (not now)`)).join(' · ')}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const SHORT: Record<SetupItemId, string> = { ai: 'AI', crew: 'crew', iphone: 'iPhone', notify: 'notifications', github: 'GitHub', commit: 'Commits as' };
