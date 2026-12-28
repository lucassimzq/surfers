import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { AgentAccount, AgentId, AgentModel, AgentView, AgentsView, ApiEndpointView, ClaudeCodeView, Effort, InstallProgress, PlanUsage } from '../shared/types';
import { AGENTS, AGENT_IDS, AGENT_NOTES, agentLabel, defaultModel, isOpencodeAgent, menuModels, pickEffort, pickModel } from '../shared/types';
import { accountLine, needsNewKey, sameAccount, signInAgainWords, signOutWords, workingOn, type SignInWords } from '../shared/ai-account';
import { API_PRESETS, isLocalUrl, modelsAfterTest } from '../shared/api-presets';
import type { Ctx } from './App';
import { api, getActiveRemote, isAborted, type ProfileId } from './api';
import { onForgetProfile, speaksFor } from './active-remote';
import { useEscape } from './escape';
import { confirmFirst, copyText, onMenu, openMenuUnder, toast, toastError, type MenuItem } from './menu';
import { installPlans, installShell, type InstallPlan } from '../shared/install-plan';
import { InstallBar, InstallWait } from './install-bar';
import { isUpdateTool, toolLine } from '../shared/updates';
import { Info } from './set-row';
import { EffortSlider, Icon, effortLabel } from './ui';
import { DONE_MS, PLAN_RISK, busyLabel, canStart, connectStage, doneLine, planRiskSeenKey, waitLine } from './connect-stage';
import { ANTIGRAVITY_LOGO, CLAUDE_LOGO, CUSTOM_API_LOGO, GEMINI_LOGO, GEMINI_WASHES, GROK_LOGO, OPENAI_LOGO, OPENCODE_LOGO, OPENROUTER_LOGO } from './agent-logos';
import { Foam } from './surf';
import { isWindows, vault, MAC, TERMINAL } from './platform';

/**
 * Main agents in the UI: who does a project's work. Claude, ChatGPT (through Codex), Grok (Grok Build), Gemini
 * (Gemini CLI) and Antigravity (Antigravity CLI). Sign-ins happen in each agent's own program; the app only keeps API keys, in the Keychain.
 */

/** The Keychain name of each agent's API key. Your own API keeps one per endpoint (EndpointSheet). */
const KEY_NAME: Record<AgentId, string> = { claude: 'claude', codex: 'openai', grok: 'xai', gemini: 'gemini', antigravity: 'gemini', opencode: 'opencode', openrouter: 'openrouter', custom: '' };
const KEY_HELP: Record<AgentId, { href: string; label: string; placeholder: string; maker: string; keyName?: string }> = {
  claude: { href: 'https://console.anthropic.com/settings/keys', label: 'Get a key from the Claude Console', placeholder: 'sk-ant-…', maker: 'Anthropic', keyName: 'Claude API key' },
  codex: { href: 'https://platform.openai.com/api-keys', label: 'Get a key from OpenAI', placeholder: 'sk-…', maker: 'OpenAI' },
  grok: { href: 'https://console.x.ai', label: 'Get a key from xAI', placeholder: 'xai-…', maker: 'xAI' },
  gemini: { href: 'https://aistudio.google.com/apikey', label: 'Get a key from Google AI Studio', placeholder: 'AIza…', maker: 'Google', keyName: 'Gemini API key' },
  antigravity: { href: 'https://aistudio.google.com/apikey', label: 'Get a key from Google AI Studio', placeholder: 'AIza…', maker: 'Google', keyName: 'Gemini API key' },
  opencode: { href: 'https://opencode.ai/auth', label: 'Get a key from OpenCode', placeholder: 'Your OpenCode Console key', maker: 'OpenCode', keyName: 'OpenCode Console key' },
  openrouter: { href: 'https://openrouter.ai/settings/keys', label: 'Get a key from OpenRouter', placeholder: 'sk-or-v1-…', maker: 'OpenRouter', keyName: 'OpenRouter key' },
  custom: { href: '', label: '', placeholder: '', maker: 'the endpoint' },
};
/** What the plan sign-in uses, in the maker's words. `label` names the way in when it isn't a plan. */
const PLAN: Partial<Record<AgentId, { button: string; text: string; label?: string }>> = {
  opencode: { label: 'Free models', button: 'Use free models', text: 'OpenCode’s free models, no account needed. Which models are free changes from time to time.' },
  openrouter: { label: 'Sign in with OpenRouter', button: 'Sign in with OpenRouter', text: 'Opens OpenRouter in your browser, which hands the app a key for the Keychain. Billed per use from your OpenRouter credit.' },
  claude: { button: 'Sign in with Claude Code', text: `Uses your Pro or Max plan through Claude Code on this ${MAC}. You sign in to Claude Code in ${TERMINAL}; the app never sees it.` },
  codex: { button: 'Sign in with ChatGPT', text: 'Uses your ChatGPT plan. Codex opens your browser and keeps the sign-in itself; the app never sees it.' },
  grok: { button: 'Sign in with Grok', text: `Uses your Grok Build, SuperGrok or X Premium+ plan. Grok Build signs you in, in ${TERMINAL}, and keeps the sign-in itself.` },
  antigravity: { button: 'Sign in with Google', text: 'Uses your Google AI Pro or Ultra plan. Antigravity CLI opens your browser and keeps the sign-in itself; the app never sees it.' },
};

/*
 * One copy of the agents for the whole window, like the Computers list: a dozen places show it (the sidebar, every
 * question card, Settings), and each used to fetch /api/agents on its own, which on the real engine runs
 * `claude auth status` and Keychain reads every time. Loads together: a load asked for while one runs waits for it
 * and goes once more after.
 */
let agentsView: AgentsView | null = null;
/** Each profile's own, so switching shows it at once while it is asked again. */
const agentsKept = new Map<ProfileId, AgentsView>();
onForgetProfile((id) => agentsKept.delete(id));
let agentsError: string | null = null;
let agentUsers = 0;
let loading: Promise<void> | null = null;
let again = false;
let pollTimer: number | undefined;
const agentSubs = new Set<() => void>();
const agentsChanged = () => {
  agentSubs.forEach((f) => f());
  // While an interactive sign-in or install is under way, look again shortly (model refreshes push over SSE).
  const busy = !!agentsView?.agents.some((a) => a.waiting);
  if (busy && agentUsers && pollTimer === undefined)
    pollTimer = window.setInterval(() => {
      if (!document.hidden) void loadAgents();
    }, 2000);
  if ((!busy || !agentUsers) && pollTimer !== undefined) (clearInterval(pollTimer), (pollTimer = undefined));
};
function setAgentsView(v: AgentsView) {
  // An answer that comes after you switched belongs to the profile it was asked in.
  const other = speaksFor();
  agentsKept.set(other ? other.id : getActiveRemote(), v);
  if (other) return;
  saySignedIn(v);
  agentsView = v;
  agentsError = null;
  agentsChanged();
}
export function resetAgentsForAccount(fetchNow = true): void {
  agentsView = agentsKept.get(getActiveRemote()) || null;
  agentsError = null;
  agentsChanged();
  if (fetchNow) void loadAgents();
}
function loadAgents(): Promise<void> {
  if (loading) {
    again = true;
    return loading;
  }
  loading = (async () => {
    try {
      do {
        again = false;
        const target = getActiveRemote();
        try {
          const v = await api<AgentsView>('GET', '/api/agents');
          if (getActiveRemote() === target) setAgentsView(v);
        } catch (e) {
          if (isAborted(e) || getActiveRemote() !== target) continue;
          agentsError = (e as Error).message || "Couldn't load agents";
          agentsChanged();
        }
      } while (again);
    } finally {
      loading = null;
    }
  })();
  return loading;
}
const onAgentsEvent = () => void loadAgents();
function retainAgents() {
  if (agentUsers++ === 0) {
    window.addEventListener('surfers-agents', onAgentsEvent);
    void loadAgents();
  } else if (!agentsView && !loading) void loadAgents();
  return () => {
    if (--agentUsers === 0) {
      window.removeEventListener('surfers-agents', onAgentsEvent);
      agentsChanged();
    }
  };
}
const subscribeAgents = (f: () => void) => (agentSubs.add(f), () => void agentSubs.delete(f));

/** The agents as the Mac has them now. Refreshes when the server says something changed, and every 2 s while a sign-in or install runs. */
export function useAgents() {
  useEffect(retainAgents, []);
  const view = useSyncExternalStore(subscribeAgents, () => agentsView);
  const error = useSyncExternalStore(subscribeAgents, () => agentsError);
  return { view, setView: setAgentsView, load: loadAgents, error };
}

/** Opens the Connect sheet for an agent from anywhere: the chat, New project, Settings. ConnectHost shows it. */
export function connectAgent(id: AgentId, how?: 'plan' | 'key') {
  window.dispatchEvent(new CustomEvent('surfers-connect', { detail: { id, how } }));
}

/**
 * Sign in again, after an AI's sign-in expired: straight into its own sign-in (Claude Code's in Terminal, ChatGPT's
 * and Google's in the browser, Grok Build's in Terminal), no Connect sheet. A refused API key (and Gemini, which only
 * takes a key) opens the sheet on the key instead. The rows look again every 2 s while the sign-in waits.
 */
export async function signInAgain(id: AgentId): Promise<void> {
  const a = agentsView?.agents.find((x) => x.id === id);
  if (needsNewKey(id, a?.expired)) return connectAgent(id, 'key');
  setAgentsView(await api<AgentsView>('POST', `/api/agents/${id}/sign-in-again`));
  window.dispatchEvent(new Event('surfers-agents'));
}

/**
 * Sign-ins started here on an AI that was already signed in, and who it was. When one is over, say who it is now: the
 * browser goes by whoever is signed in there, so it can come back with the same account or organization you wanted to leave.
 */
const switching = new Map<AgentId, { from?: AgentAccount; until: number }>();
function saySignedIn(v: AgentsView) {
  for (const [id, s] of switching) {
    const a = v.agents.find((x) => x.id === id);
    if (!a || a.waiting === 'sign-in') continue;
    // ChatGPT's account is read just after its sign-in ends, so it comes with a later look.
    if (a.plan && !a.account && id === 'codex' && Date.now() < s.until) continue;
    switching.delete(id);
    if (!a.plan || !a.account || Date.now() > s.until) continue;
    const name = agentLabel(id);
    if (s.from && sameAccount(s.from, a.account)) toast(`${name} is still signed in as ${accountLine(a.account)}. To change it, switch account in your browser first.`);
    else toast(`${name} is now signed in as ${accountLine(a.account)}`);
  }
}

/** Signs in again on purpose, to change account or organization. */
async function changeAccount(a: AgentView): Promise<void> {
  const v = await api<AgentsView>('POST', `/api/agents/${a.id}/sign-in-again`);
  switching.set(a.id, { from: a.account, until: Date.now() + 10 * 60_000 });
  setAgentsView(v);
}

/** The words of a sign-in question, one short paragraph each. */
const Lines = ({ w }: { w: SignInWords }) => (
  <span className="ag-ask">
    {w.lines.map((l) => (
      <span key={l}>{l}</span>
    ))}
  </span>
);

/** "Sign in to Claude", or "Update API key" when what stopped working is a key. */
export function signInWord(a: Pick<AgentView, 'id' | 'expired'> | undefined, id: AgentId): string {
  return needsNewKey(id, a?.expired) ? 'Update API key' : `Sign in to ${agentLabel(id)}`;
}

/** Opens one of Your own API's endpoints to edit, in the Add endpoint sheet. */
export function openEndpoint(endpoint: string) {
  window.dispatchEvent(new CustomEvent('surfers-connect', { detail: { id: 'custom', endpoint } }));
}

/** Shows the Connect sheet when something asks for it. Lives once in the app. */
export function ConnectHost({ ctx }: { ctx: Ctx }) {
  const { view, setView, load } = useAgents();
  const [open, setOpen] = useState<{ id: AgentId; how?: 'plan' | 'key'; endpoint?: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      setOpen((e as CustomEvent).detail);
      void load();
    };
    window.addEventListener('surfers-connect', on);
    return () => window.removeEventListener('surfers-connect', on);
  }, []);
  const a = open && view?.agents.find((x) => x.id === open.id);
  if (!a) return null;
  if (a.id === 'custom') return <EndpointSheet ctx={ctx} a={a} edit={open!.endpoint} onView={(v) => (setView(v), window.dispatchEvent(new Event('surfers-agents')))} onClose={() => setOpen(null)} />;
  return (
    <ConnectSheet
      ctx={ctx}
      a={a}
      how={open!.how}
      onView={(v) => (setView(v), window.dispatchEvent(new Event('surfers-agents')))}
      onClose={() => setOpen(null)}
    />
  );
}

/** "Connected · your ChatGPT plan through Codex": the first part takes the row's colour, the rest stays quiet. */
export function StatusLine({ a }: { a: AgentView }) {
  const [head, ...rest] = a.line.split(' · ');
  return (
    <span className="ag-line">
      <span className={'acct-status ' + a.tone}>{head}</span>
      {rest.length > 0 && <span className="faint"> · {rest.join(' · ')}</span>}
    </span>
  );
}

/** Every model the agent's program said your sign-in can use (older ones too), or none before it has answered. */
export const modelsOf = (view: AgentsView | null, a: AgentId): AgentModel[] => view?.agents.find((x) => x.id === a)?.models || [];

/** Asks an AI's program for its models now (the ↻ in model menus); every open view reloads when it answers. */
export function refreshModels(a: AgentId): Promise<void> {
  return api('POST', `/api/agents/${a}/models`)
    .then(() => undefined)
    .catch((e) => toastError((e as Error).message))
    .finally(() => window.dispatchEvent(new Event('surfers-agents')));
}

/** "Default (GPT-6 Luna)": the menu entry for a model left to the AI. */
export const defaultEntry = (list: AgentModel[]) => {
  const d = defaultModel(list);
  return d ? `Default (${d.label})` : 'Its default';
};

/**
 * Under a model menu: whether the AI's models are known yet, and a ↻ to ask it again. The list comes only from the
 * AI's own program, so before it answers the menu offers just "Its default".
 */
export function ModelsState({ a }: { a: AgentView | undefined }) {
  const [asking, setAsking] = useState(false);
  if (!a) return null;
  const name = agentLabel(a.id);
  const again = () => {
    setAsking(true);
    void refreshModels(a.id).finally(() => setAsking(false));
  };
  const checking = asking || a.modelsChecking;
  const text = !a.ready && !a.models.length
    ? `Connect ${name} to see the models your plan allows.`
    : checking
      ? `Asking ${name} for its models…`
      : a.modelsError && (!a.models.length || a.modelsFrom === 'known')
        ? `Couldn't get ${name}'s models: ${a.modelsError}`
        : a.modelsFrom === 'known'
          ? `${name}'s usual models, until ${AGENTS[a.id].program} lists the ones your sign-in allows.`
          : a.models.length
          ? `The models your ${name} sign-in allows, checked every few minutes.`
          : `${name} hasn't listed its models yet.`;
  return (
    <div className="grow ag-models-state" data-models-state>
      <span className="faint" style={{ fontSize: 13, flex: 1 }}>{text}</span>
      {a.ready && (
        <button type="button" className="btn small quiet" disabled={checking} onClick={again} title={`Ask ${name} for its models again`} data-models-refresh>
          {checking ? 'Checking…' : '↻ Refresh'}
        </button>
      )}
    </div>
  );
}

/** The agent's own logo. ChatGPT shows OpenAI's, since it runs through OpenAI's Codex. */
export function AgentMark({ id, big }: { id: AgentId; big?: boolean }) {
  const uid = useId().replace(/:/g, '');
  return (
    <svg className={'ag-mark ag-' + id + (big ? ' big' : '')} viewBox={id === 'openrouter' ? '0 .348 24 24' : '0 0 24 24'} aria-hidden="true" focusable="false">
      {id === 'claude' && <path d={CLAUDE_LOGO} fill="#D97757" />}
      {id === 'codex' && <path d={OPENAI_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'grok' && <path d={GROK_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'antigravity' && <path d={ANTIGRAVITY_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'opencode' && <path d={OPENCODE_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'openrouter' && <path d={OPENROUTER_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'custom' && <path d={CUSTOM_API_LOGO} fill="currentColor" fillRule="evenodd" />}
      {id === 'gemini' && (
        <>
          <defs>
            {GEMINI_WASHES.map((w, i) => (
              <linearGradient key={i} id={`${uid}-g${i}`} gradientUnits="userSpaceOnUse" x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2}>
                <stop stopColor={w.color} />
                <stop offset={w.stop} stopColor={w.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          {GEMINI_LOGO.map((d, i) => (
            <path key={i} d={d} fill={i === 0 ? '#3186FF' : `url(#${uid}-g${i - 1})`} />
          ))}
        </>
      )}
    </svg>
  );
}

/** Settings, AI: one row per AI with its account, its program's version and any update, and Add another AI. */
export function MainAgentsSection({ ctx }: { ctx: Ctx }) {
  const { view, setView, load, error } = useAgents();
  // One that isn't connected can still have an update waiting: then its row shows.
  const [adding, setAdding] = useState<boolean | null>(null);
  if (!view) {
    if (error) {
      const msg = /\bENOEXEC\b/.test(error) ? "A program file couldn't be started (it may be incomplete from an update). Try again or reinstall Claude Code." : error;
      return (
        <section className="im-kind" aria-label="Your AI" data-main-agents>
          <div className="group" role="alert">
            <div className="grow">
              <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}><b>Couldn't load agents</b><span>{msg}</span></span>
              <button className="btn small quiet" onClick={() => void load()}>Try again</button>
            </div>
          </div>
        </section>
      );
    }
    return (
      <section className="im-kind" aria-label="Your AI" data-main-agents>
        <Foam />
      </section>
    );
  }
  const act = (fn: () => Promise<AgentsView>) => ctx.run(async () => setView(await fn()));
  const connected = view.agents.filter((a) => a.ready || !!a.waiting || a.broken || a.retry);
  const rest = view.agents.filter((a) => !connected.includes(a));
  const row = (a: (typeof view.agents)[number]) => <AgentRow key={a.id} ctx={ctx} a={a} onConnect={(how) => connectAgent(a.id, how)} onReload={() => void load()} act={act} />;
  const showRest = adding ?? rest.some((a) => isUpdateTool(a.id) && toolLine(a.id, ctx.snap.updates)?.act === 'update');
  return (
    <section aria-label="Your AI" data-main-agents>
      <div className="group">
        {connected.map(row)}
        {rest.length > 0 && (
          <button type="button" className="grow" aria-expanded={showRest} onClick={() => setAdding(!showRest)} data-add-ai>
            <span className="sr-lead"><Icon name="plus" size={16} /></span>
            <span className="frow-name"><b>Add another AI</b></span>
          </button>
        )}
        {showRest && rest.map(row)}
      </div>
    </section>
  );
}

/**
 * An AI's program on this computer: its version, what the last check said, and one button (shared/updates.ts toolLine).
 * Update and the check work on this one only; Check for updates on top asks for all of them.
 */
function VersionCells({ ctx, a, bare }: { ctx: Ctx; a: AgentView; bare?: boolean }) {
  const u = ctx.snap.updates;
  // OpenCode comes with Surfers' own version, so its rows have none to check.
  const l = isUpdateTool(a.id) ? toolLine(a.id, u) : undefined;
  const name = agentLabel(a.id);
  if (!l || !isUpdateTool(a.id)) return bare ? null : <span className="sr-slot" />;
  const go = (what: 'install' | 'check') => void ctx.run(() => api('POST', '/api/updates/' + what, { id: a.id }));
  const spins = l.state === 'checking' || l.state === 'updating' || l.state === 'waiting';
  // Not connected: only an update worth a button, beside the ways to connect it.
  if (bare) return l.act === 'update' ? <button type="button" className="btn small" disabled={!!u?.run} onClick={() => go('install')}>Update</button> : null;
  return (
    <>
      <span className="sr-ver" role="status" data-tool={a.id} data-tool-state={l.state}>
        <b>{u!.tools[a.id]!.current}</b>
        <span>{l.text}</span>
      </span>
      <span className="sr-slot">
        {l.info && <Info about={`${name}’s version`}>{l.info}</Info>}
        {spins ? <span className="sr-spin"><span className="btn-spin" aria-hidden="true" /></span>
          : l.act === 'update' ? <button type="button" className="btn small" disabled={!!u?.run} onClick={() => go('install')}>{l.state === 'failed' ? 'Try again' : 'Update'}</button>
          : l.state === 'failed' ? <button type="button" className="btn small quiet" onClick={() => go('check')}>Try again</button>
          : <button type="button" className="iconbtn" aria-label={`Check ${name} for updates`} data-tip="Check for updates" onClick={() => go('check')}><Icon name="reload" size={15} /></button>}
      </span>
    </>
  );
}

/** "$15.88 of $20 left", or "$4.12 used" for a key with no limit: OpenRouter's credit as the row and menus say it. */
export function creditLabel(c: NonNullable<PlanUsage['credit']>): string {
  const usd = (n: number) => '$' + (n >= 100 ? Math.round(n).toString() : n.toFixed(2).replace(/\.00$/, ''));
  if (c.left !== undefined && c.limit !== undefined) return `${usd(c.left)} of ${usd(c.limit)} left`;
  return `${usd(c.used)} used`;
}

function AgentRow({ ctx, a: row, onConnect, onReload, act }: { ctx: Ctx; a: AgentView; onConnect: (how: 'plan' | 'key') => void; onReload: () => void; act: (fn: () => Promise<AgentsView>) => Promise<boolean> }) {
  const credit = row.ready ? ctx.snap?.usage?.[row.id]?.credit : undefined;
  const a = credit ? { ...row, line: `${row.line} · ${creditLabel(credit)}` } : row;
  const name = agentLabel(a.id);
  const install = () => act(() => api('POST', `/api/agents/${a.id}/install`));
  const reinstall = () => act(() => api('POST', `/api/agents/${a.id}/install`, { program: true }));
  const upgrade = () => act(() => api('POST', `/api/agents/${a.id}/install`, { upgrade: true }));
  const cancel = () => (switching.delete(a.id), act(() => api('DELETE', `/api/agents/${a.id}/sign-in`)));
  const claudeVia = ctx.acc.claude.via;
  const menu = () => {
    const items: MenuItem[] = [];
    if (isUpdateTool(a.id) && ctx.snap.updates?.tools[a.id]) items.push({ label: 'Check for updates', run: () => void ctx.run(() => api('POST', '/api/updates/check', { id: a.id })) });
    const tool = isUpdateTool(a.id) ? ctx.snap.updates?.tools[a.id] : undefined;
    if (tool?.held && tool.newest) items.push({ label: `Try ${tool.newest} again`, run: () => void ctx.run(() => api('POST', '/api/updates/again', { id: a.id })) });
    if (tool?.back) items.push({ label: `Go back to ${tool.back}`, run: () => void ctx.run(() => api('POST', '/api/updates/back', { id: a.id })).then((ok) => ok && toast(`${name} is back on ${tool.back}`)) });
    items.push({ label: 'Check for new models', run: () => void act(() => api('POST', `/api/agents/${a.id}/models`)).then((ok) => ok && toast(`${name}’s models are up to date`)) });
    if (a.upgrade && a.waiting !== 'install') items.push({ label: a.upgrade.label, run: () => void upgrade() });
    if (a.id === 'custom') {
      items.push({ label: 'Add endpoint…', run: () => connectAgent('custom') });
      for (const ep of a.endpoints || []) items.push({ label: `Edit ${ep.name}…`, run: () => openEndpoint(ep.id) });
      if (a.endpoints?.length) items.push('-');
      for (const ep of a.endpoints || []) items.push({ label: `Remove ${ep.name}…`, danger: true, run: () => removeEndpoint(ep) });
    }
    if (a.canPlan && a.canKey && a.id !== 'openrouter') items.push({ label: a.plan || (a.id === 'claude' && claudeVia === 'claude-code') ? 'Use an API key instead…' : a.id === 'opencode' ? 'Use free models instead…' : 'Use my plan instead…', run: () => onConnect(a.plan || (a.id === 'claude' && claudeVia === 'claude-code') ? 'key' : 'plan') });
    if (a.id === 'openrouter' && a.key) items.push({ label: 'Change key…', run: () => onConnect('key') });
    if (a.id === 'claude' && claudeVia === 'api-key' && a.key) items.push({ label: 'Change API key…', run: () => onConnect('key') });
    if (a.plan && a.id !== 'opencode') items.push({ label: 'Sign in again or switch account…', run: signInOther });
    if (a.plan || a.key) items.push('-');
    if (a.plan) items.push(a.id === 'opencode' ? { label: 'Stop using free models…', danger: true, run: stopFree } : { label: 'Sign out…', danger: true, run: signOut });
    if (a.key) items.push({ label: 'Delete API key…', danger: true, run: removeKey });
    return items;
  };
  const signOut = () => {
    // Claude's key isn't used while it's set to your plan, so signing out of the plan leaves it waiting.
    const w = signOutWords(a.id, workingOn(ctx.snap, a.id), { hasKey: a.key && a.id !== 'claude', images: a.id === 'codex' && !!ctx.acc.images });
    confirmFirst({
      title: w.title,
      body: <Lines w={w} />,
      action: 'Sign out',
      run: async () => setAgentsView(await api<AgentsView>('POST', `/api/agents/${a.id}/sign-out`)),
      done: `Signed out of ${name}`,
    });
  };
  const signInOther = () => {
    const w = signInAgainWords(a.id, workingOn(ctx.snap, a.id), { terminal: TERMINAL });
    confirmFirst({ title: w.title, body: <Lines w={w} />, action: 'Sign in again', calm: true, run: () => changeAccount(a) });
  };
  // OpenCode's free models have no account: there is nothing to sign out of, only to stop using.
  const stopFree = () =>
    confirmFirst({
      title: 'Stop using OpenCode’s free models?',
      body: a.key ? <>Crew members on OpenCode use your OpenCode Console key from now on, billed per use.</> : <>Crew members on OpenCode wait until you connect it again or switch them.</>,
      action: 'Stop using them',
      run: async () => setAgentsView(await api<AgentsView>('POST', '/api/agents/opencode/sign-out')),
      done: 'OpenCode’s free models are off',
    });
  const removeEndpoint = (ep: ApiEndpointView) =>
    confirmFirst({
      title: `Remove ${ep.name}?`,
      body: <>Its key is deleted from {vault('your Keychain')}. Projects on its models move to another of your endpoints, or wait until you add one.</>,
      action: 'Remove',
      run: () => act(() => api('DELETE', `/api/agents/custom/endpoints/${ep.id}`)),
      done: `Removed ${ep.name}`,
    });
  const removeKey = () => {
    const k = KEY_NAME[a.id];
    const sharedGemini = a.id === 'gemini' || a.id === 'antigravity';
    confirmFirst({
      title: `Delete the ${KEY_HELP[a.id].maker} API key?`,
      body: <>It's deleted from {vault('your Keychain')}.{sharedGemini ? ' Gemini and Antigravity share this key, so deleting it affects both.' : ''}{a.id === 'codex' && ctx.acc.images ? ' Images that use the OpenAI key stop too.' : ''}{a.plan ? '' : ` Messages to crew members on ${name} wait until you connect it again or switch them.`}</>,
      action: 'Delete',
      run: async () => {
        await api('DELETE', `/api/accounts/${k}`);
        await ctx.refreshAcc();
        return act(() => api('GET', '/api/agents'));
      },
      done: `Deleted the ${KEY_HELP[a.id].maker} API key`,
    });
  };

  let buttons: JSX.Element;
  if (a.waiting === 'sign-in') buttons = <button className="btn small quiet" onClick={() => void cancel()}>Cancel</button>;
  // Its sign-in expired: one button back into its own sign-in, the same as the chat's card.
  else if (a.expired && a.waiting !== 'install')
    buttons = (
      <button className="btn small" data-sign-in-again={a.id} onClick={() => void ctx.run(() => signInAgain(a.id))}>
        {needsNewKey(a.id, a.expired) ? 'Update API key' : 'Sign in again'}
      </button>
    );
  else if (a.waiting === 'install') buttons = <></>;
  else if (a.ready && a.id === 'custom') buttons = <button className="btn small quiet" onClick={() => connectAgent('custom')} data-add-endpoint>Add endpoint</button>;
  else if (a.ready)
    buttons = a.upgrade ? (
      <button className="btn small quiet" title={a.upgrade.note} onClick={() => void upgrade()} data-agent-upgrade={a.id}>
        {a.upgrade.label}
      </button>
    ) : (
      <></>
    );
  else if (a.broken)
    buttons = (
      <>
        <button className="btn small quiet" onClick={onReload}>Try again</button>
        <button className="btn small" onClick={() => void reinstall()}>Reinstall</button>
      </>
    );
  else if (a.retry) buttons = <button className="btn small" onClick={() => void (a.setup?.kind === 'upgrade' ? upgrade() : install())}>Try again</button>;
  else
    // Same two ways in for every AI: your plan, or an API key. Connect installs the program first when it's missing.
    // The same quiet buttons on every row: no AI is put ahead of the others (the owner's pick, 2026-12-03).
    buttons = (
      <>
        {a.upgrade && (
          <button className="btn small quiet" title={a.upgrade.note} onClick={() => void upgrade()} data-agent-upgrade={a.id}>
            {a.upgrade.label}
          </button>
        )}
        {a.canKey && <button className="btn small quiet" onClick={() => onConnect('key')}>Add API key</button>}
        {a.canPlan && <button className="btn small quiet" onClick={() => onConnect('plan')}>{a.id === 'opencode' ? 'Use free models' : a.id === 'openrouter' ? 'Sign in' : 'Use my plan'}</button>}
        {a.id === 'custom' && <button className="btn small quiet" onClick={() => connectAgent('custom')} data-add-endpoint>Add endpoint</button>}
      </>
    );
  const hasMenu = a.ready;
  // Connected and well: its version. Anything to do first (sign in, install, connect) takes that place.
  const calm = a.ready && !a.waiting && !a.expired && !a.upgrade;
  return (
    <div className="grow" data-agent-row={a.id} onContextMenu={hasMenu ? onMenu(menu) : undefined}>
      <AgentMark id={a.id} />
      <span className="frow-name set-stack" style={{ whiteSpace: 'normal' }}>
        <b>{name}</b>
        {calm && a.tone === 'ok' && a.line.startsWith('Connected · ') ? <span className="ag-line">{a.line.slice('Connected · '.length)}</span> : <StatusLine a={a} />}
        {a.waiting === 'install' && <InstallBar p={a.progress} label={`${a.setup?.kind === 'upgrade' ? 'Upgrading' : 'Installing'} ${AGENTS[a.id].program}`} />}
      </span>
      {calm && a.id !== 'custom' ? <VersionCells ctx={ctx} a={a} /> : <>{!a.ready && !a.waiting && <VersionCells ctx={ctx} a={a} bare />}{buttons}</>}
      {hasMenu && (
        <button className="iconbtn" aria-label={`More for ${name}`} aria-haspopup="menu" onClick={(e) => openMenuUnder(e.currentTarget, menu())}>
          <Icon name="more" size={15} />
        </button>
      )}
    </div>
  );
}

/**
 * Connect an agent: its plan sign-in (in the agent's own program) or an API key. Gemini has only the key: Google
 * stopped Gemini CLI's Google sign-in for personal plans on 2026-06-18. For Claude, whose maker's terms don't clearly
 * allow this, a short note says so until your first plan sign-in from here (PLAN_RISK).
 * When the program isn't on this Mac, the sheet starts with Install: it says what will run, the app installs it in
 * the background with progress here, and the sheet goes on to the key or sign-in (InstallStep). Claude works the same way: your plan is
 * your Claude Code sign-in, and picking one sets how Claude is paid for.
 *
 * A plan sign-in goes through the stages in connect-stage.ts: the button turns busy the moment it's clicked,
 * the waiting block shows while the agent's program waits for you, and the sheet ends on "… is connected"
 * (closing by itself) or on the reason it didn't work, with Try again.
 */
export function ConnectSheet({ ctx, a, how, onView, onClose }: { ctx: Ctx; a: AgentView; how?: 'plan' | 'key'; onView: (v: AgentsView) => void; onClose: () => void }) {
  const name = agentLabel(a.id);
  const claude = a.id === 'claude';
  const [pick, setPick] = useState<'plan' | 'key'>(a.canPlan ? how || 'plan' : 'key');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  // The plan sign-in: clicked and not answered yet, signed in from here, or why it didn't work.
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const [connected, setConnected] = useState(false);
  const [err, setErr] = useState('');
  // Claude Code on this Mac, for Claude's plan: installed? signed in? Waiting for Terminal?
  const [cc, setCc] = useState<ClaudeCodeView | null>(null);
  const [ccWait, setCcWait] = useState<'' | 'sign-in' | 'install'>('');
  // Claude Code is signed in, but you asked for another account: its row says when that sign-in is over.
  const [other, setOther] = useState(false);
  const help = KEY_HELP[a.id];
  const wasReady = useState(a.ready)[0];
  useEscape(true, onClose);
  const done = () => {
    toast(`${name} is connected`);
    onClose();
  };
  // Signed in with the plan from here: say so in the sheet, and let the rest of the app look again.
  const landed = () => {
    setConnected(true);
    window.dispatchEvent(new Event('surfers-agents'));
  };
  useEffect(() => {
    // The plan sign-in started here landed (Claude's says so from its own check). Otherwise close once it's
    // connected, whichever way; already connected (changing how) closes after the change instead.
    // OpenCode's free models and OpenRouter's sign-in count once the app's OpenCode is there to run them.
    if (started) {
      if ((isOpencodeAgent(a.id) ? a.ready : a.plan) && !claude) landed();
    } else if (a.ready && !wasReady) done();
  }, [a.ready, a.plan]);
  useEffect(() => {
    if (!other || starting || a.waiting === 'sign-in') return;
    setOther(false);
    if (a.plan) landed();
  }, [other, starting, a.waiting]);
  // The connected sheet closes by itself; Done closes it sooner.
  useEffect(() => {
    if (!connected) return;
    const t = setTimeout(onClose, DONE_MS);
    return () => clearTimeout(t);
  }, [connected]);
  const checkCc = () => api<ClaudeCodeView>('GET', '/api/accounts/claude-code').then(setCc, (e) => setCc({ signedIn: false, error: (e as Error).message }));
  useEffect(() => {
    if (claude) void checkCc();
  }, []);
  // While Terminal does Claude Code's install or sign-in, look again every few seconds.
  useEffect(() => {
    if (!ccWait) return;
    const t = setInterval(async () => {
      const next = await api<ClaudeCodeView>('GET', '/api/accounts/claude-code').catch(() => null);
      if (!next) return;
      setCc(next);
      if (ccWait === 'install' && next.path) setCcWait('');
      if (ccWait === 'sign-in' && next.signedIn) {
        setCcWait('');
        await ctx.refreshAcc();
        onView(await api<AgentsView>('GET', '/api/agents'));
        landed();
      }
    }, 2500);
    return () => clearInterval(t);
  }, [ccWait]);
  const go = async (fn: () => Promise<AgentsView>) => {
    setBusy(true);
    const ok = await ctx.run(async () => onView(await fn()));
    setBusy(false);
    return ok;
  };
  // OpenCode, OpenRouter and Your own API install OpenCode after the key or sign-in, like Codex does for ChatGPT.
  const needsInstall = claude ? !!cc && (!cc.path || !!cc.broken) : !a.installed && a.id !== 'codex' && !isOpencodeAgent(a.id);
  // Claude on an API key needs no Claude Code of yours (the app downloads its own), so only the plan asks to install.
  const installPlan = installPlans(isWindows)[a.id];
  const showInstall = needsInstall && !!installPlan && (!claude || pick === 'plan');
  const [installClicked, setInstallClicked] = useState(false);
  const installing = installClicked || a.setup?.state === 'installing';
  const installFailed = !installing && a.setup?.state === 'failed';
  // Was missing while this sheet was open, and now it's there: say so above the key or sign-in.
  const [wasMissing, setWasMissing] = useState(false);
  const justInstalled = wasMissing && !needsInstall;
  useEffect(() => {
    if (needsInstall) setWasMissing(true);
  }, [needsInstall]);
  // The click's answer came back and the row says it's installing (or it already failed or finished).
  useEffect(() => {
    if (installClicked && (a.setup || !needsInstall)) setInstallClicked(false);
  }, [a.setup, needsInstall]);
  useEffect(() => {
    if (claude && ccWait === 'install' && a.setup?.state === 'failed') setCcWait('');
  }, [a.setup?.state]);
  // ChatGPT's sign-in downloads Codex first when it's missing: to you that's still "opening".
  const downloading = a.id === 'codex' && a.waiting === 'install';
  const stage = connectStage({
    connected,
    starting,
    waiting: claude ? (ccWait === 'sign-in' || (other && a.waiting === 'sign-in') ? 'sign-in' : undefined) : a.waiting,
    downloading,
    error: err || (pick === 'plan' ? a.error : undefined),
  });
  const install = async () => {
    if (installing) return;
    setInstallClicked(true);
    const ok = await ctx.run(async () => {
      if (claude) {
        await api('POST', '/api/accounts/claude-code/install');
        setCcWait('install');
        onView(await api<AgentsView>('GET', '/api/agents'));
      } else onView(await api<AgentsView>('POST', `/api/agents/${a.id}/install`, { program: true }));
    });
    if (!ok) setInstallClicked(false);
  };
  const saveKey = async () => {
    let next: AgentsView | undefined;
    const ok = await go(async () => {
      await api('POST', '/api/accounts', { name: KEY_NAME[a.id], value: key });
      if (claude) await api('POST', '/api/accounts/claude/via', { via: 'api-key' });
      await ctx.refreshAcc();
      return (next = await api<AgentsView>('GET', '/api/agents'));
    });
    // Claude Code downloading after the key: the sheet stays open on its bar (fetching) and closes when Claude connects.
    if (ok && wasReady && next?.agents.find((x) => x.id === a.id)?.waiting !== 'install') done();
  };
  // Busy from the click on, before the server answers; clicks while busy or waiting do nothing.
  const signIn = async () => {
    if (!canStart(stage)) return;
    // Signing in with the note in view is having seen it: it doesn't show again on this Mac.
    if (risk) localStorage.setItem(planRiskSeenKey(a.id), '1');
    setErr('');
    setStarting(true);
    setStarted(true);
    try {
      if (!claude) onView(await api<AgentsView>('POST', `/api/agents/${a.id}/sign-in`));
      else {
        await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
        await ctx.refreshAcc();
        if (cc?.signedIn) {
          onView(await api<AgentsView>('GET', '/api/agents'));
          landed();
        } else {
          await api('POST', '/api/accounts/claude-code/sign-in');
          setCcWait('sign-in');
        }
      }
    } catch (e) {
      setErr((e as Error).message || 'Something went wrong.');
    } finally {
      setStarting(false);
    }
  };
  const signInElse = async () => {
    if (!canStart(stage)) return;
    if (risk) localStorage.setItem(planRiskSeenKey(a.id), '1');
    setErr('');
    setStarting(true);
    setStarted(true);
    try {
      await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
      await ctx.refreshAcc();
      await changeAccount({ ...a, account: cc?.account });
      setOther(true);
    } catch (e) {
      setErr((e as Error).message || 'Something went wrong.');
    } finally {
      setStarting(false);
    }
  };
  const cancelSignIn = () => {
    setStarted(false);
    switching.delete(a.id);
    setOther(false);
    if (claude && !other) setCcWait('');
    else void go(() => api('DELETE', `/api/agents/${a.id}/sign-in`));
  };
  const keyName = help.keyName || help.maker + ' API key';
  const planText = claude && cc?.signedIn ? `Claude Code on this ${MAC} is signed in${cc.account ? ` as ${accountLine(cc.account)}` : ' already'}. Crew members on Claude use that plan from now on.` : PLAN[a.id]?.text;
  const onPlan = pick === 'plan';
  const risk = PLAN_RISK[a.id];
  const [riskSeen] = useState(() => !!risk && localStorage.getItem(planRiskSeenKey(a.id)) === '1');
  // The app is downloading the program itself (Codex before ChatGPT's sign-in, Claude Code after you save a key):
  // the sheet stays on the bar until it's there, then goes on (to the browser, or to "connected").
  const fetching = a.waiting === 'install' && !showInstall;
  // Already connected and changing the key: nothing else closes the sheet once the download is in.
  const [fetched, setFetched] = useState(false);
  useEffect(() => {
    if (fetching) setFetched(true);
    else if (fetched && a.ready && wasReady) done();
  }, [fetching, a.ready]);
  const showRisk = !!risk && !riskSeen && onPlan && !showInstall && stage !== 'waiting' && !(claude && cc?.signedIn && a.plan);

  if (stage === 'connected')
    return (
      <ConnectLayer onClose={onClose} name={name} id={a.id} stage={stage}>
        <div className="ag-done" role="status">
          <span className="ag-done-mark" aria-hidden="true"><Icon name="check" size={22} /></span>
          <b>{name} is connected</b>
          <span>{doneLine(a.id)}</span>
        </div>
        <div className="mcp-sheet-foot">
          <button className="btn small" onClick={onClose} autoFocus>Done</button>
        </div>
      </ConnectLayer>
    );

  return (
    <ConnectLayer onClose={onClose} name={name} id={a.id} stage={onPlan ? stage : 'choose'}>
      <h2 className="ag-sheet-h"><AgentMark id={a.id} big />Connect {name}</h2>
      {fetching ? (
        <InstallWait program={AGENTS[a.id].program} p={a.progress} from={a.id === 'codex' ? 'From OpenAI’s releases on GitHub' : isOpencodeAgent(a.id) ? 'OpenCode runs it · from registry.npmjs.org' : 'From registry.npmjs.org'} />
      ) : onPlan && stage === 'waiting' ? (
        <div className="ag-wait" data-sign-in-wait>
          <b>{waitLine(a.id)}</b>
          <span className="cm-bar indet" style={{ width: '100%' }} role="progressbar" aria-label="Waiting for sign-in"><span /></span>
          <span className="faint">We’ll pick it up here as soon as you’re done.</span>
        </div>
      ) : (
        <>
          {justInstalled && (
            <div className="ag-installed" role="status" data-installed>
              <span aria-hidden="true"><Icon name="check" size={12} /></span>
              {AGENTS[a.id].program} is installed
            </div>
          )}
          {showInstall && !claude ? (
            <InstallStep id={a.id} plan={installPlan!} installing={installing} failed={installFailed} error={a.setup?.error} progress={a.progress} />
          ) : a.canPlan ? (
            <div className="im-opts" role="radiogroup" aria-label="How to connect">
              <button role="radio" aria-checked={onPlan} className="im-opt" disabled={stage === 'starting'} onClick={() => setPick('plan')}>
                <span className="cm-radio" />
                <span><b>{PLAN[a.id]?.label || 'Use my plan'}</b><span>{planText}</span></span>
              </button>
              <button role="radio" aria-checked={!onPlan} className="im-opt" disabled={stage === 'starting'} onClick={() => setPick('key')}>
                <span className="cm-radio" />
                <span><b>{keyName}</b><span>Pay per use, billed by {help.maker}. Saved in {vault('your Mac’s Keychain')}.</span></span>
              </button>
            </div>
          ) : (
            <p style={{ fontSize: 13, margin: 0 }}>Paste a {keyName}. It's billed by {help.maker} and saved in {vault('your Mac’s Keychain')}.{a.id === 'gemini' && ' Google no longer lets Gemini CLI use a Google AI Pro or Ultra plan, so a key is the only way here. Antigravity can use your plan.'}{a.id === 'antigravity' && ' It’s the same key Gemini uses.'}</p>
          )}
          {claude && onPlan && !showInstall && cc?.signedIn && stage !== 'starting' && (
            <div className="ag-other">
              <button type="button" className="ag-link" onClick={() => void signInElse()} data-sign-in-other>Sign in with another account or organization</button>
              <span className="faint">Also changes the account Claude Code uses in the terminal.</span>
            </div>
          )}
          {showRisk && (
            <div className="ag-risk" role="note" data-plan-risk>
              <b>Before you use your plan</b>
              <span>{risk!.text}</span>
            </div>
          )}
          {showInstall && claude && <InstallStep id={a.id} plan={installPlan!} installing={installing} failed={installFailed} error={a.setup?.error} progress={a.progress} />}
          {!showInstall && !onPlan && (
            <div className="group">
              <div className="grow">
                <label className="sr" htmlFor="ag-key">{keyName}</label>
                <input id="ag-key" type="password" autoFocus autoComplete="off" spellCheck={false} placeholder={help.placeholder} value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && void saveKey()} />
                <a className="faint" style={{ fontSize: 13, flex: 'none' }} href={help.href} target="_blank" rel="noreferrer">{help.label}</a>
              </div>
            </div>
          )}
          {onPlan && stage === 'failed' && (
            <div className="ag-fail" role="alert" data-sign-in-error>
              <b>Couldn’t connect {name}</b>
              <span>{err || a.error}</span>
            </div>
          )}
          {claude && !onPlan && cc && (
            <p className={'ag-cc-note' + (cc.path || cc.appCopy ? ' found' : '')}>
              {cc.path ? `Uses Claude Code already on this ${MAC}${cc.version ? ` (${cc.version})` : ''}.` : cc.appCopy ? 'Uses the copy of Claude Code the app downloaded.' : `Claude Code isn’t on this ${MAC}. The app downloads it (about 140 MB) after you save the key.`}
            </p>
          )}
        </>
      )}
      <div className="mcp-sheet-foot">
        {fetching ? (
          <button className="btn small quiet" onClick={onClose}>Close</button>
        ) : onPlan && stage === 'waiting' ? (
          <>
            <button className="btn small quiet" onClick={cancelSignIn}>Cancel</button>
            {a.id === 'codex' && <button className="btn small" onClick={() => void ctx.run(() => api('POST', '/api/accounts/openai/open'))}>Open browser again</button>}
          </>
        ) : (
          <>
            <button className="btn small quiet" onClick={onClose}>{installing ? 'Close' : 'Cancel'}</button>
            {showInstall ? (
              installing ? (
                <button className="btn small" aria-busy="true" aria-disabled="true" data-install>
                  <span className="btn-spin" aria-hidden="true" />
                  Installing…
                </button>
              ) : (
                <button className="btn small" onClick={() => void install()} data-install>
                  {installFailed ? 'Try again' : `Install ${AGENTS[a.id].program}`}
                </button>
              )
            ) : !onPlan ? (
              <button className="btn small" disabled={!key.trim() || busy} onClick={() => void saveKey()} data-save-key>Save key</button>
            ) : stage === 'starting' ? (
              <button className="btn small" aria-busy="true" aria-disabled="true" data-sign-in>
                <span className="btn-spin" aria-hidden="true" />
                {busyLabel(a.id, { downloading, signedIn: cc?.signedIn })}
              </button>
            ) : (
              <button className="btn small" disabled={busy || needsInstall || (claude && !cc)} onClick={() => void signIn()} data-sign-in>
                {stage === 'failed' ? 'Try again' : claude && cc?.signedIn ? 'Use my plan' : PLAN[a.id]!.button}
              </button>
            )}
          </>
        )}
      </div>
    </ConnectLayer>
  );
}

/**
 * Your own API's Add endpoint sheet: a preset or any URL, its key, and Test, which asks the URL for its models and
 * works out whether it speaks the OpenAI or the Anthropic format. Add saves it (the key in the Keychain); the app
 * installs OpenCode in the background if it isn't there yet, and the sheet waits on its bar. `edit` opens one you added.
 */
function EndpointSheet({ ctx, a, edit, onView, onClose }: { ctx: Ctx; a: AgentView; edit?: string; onView: (v: AgentsView) => void; onClose: () => void }) {
  const was = edit ? a.endpoints?.find((e) => e.id === edit) : undefined;
  const [preset, setPreset] = useState<string>('');
  const [name, setName] = useState(was?.name || '');
  const [url, setUrl] = useState(was?.baseUrl || '');
  const [key, setKey] = useState('');
  const [format, setFormat] = useState<'' | 'openai' | 'anthropic'>(was?.format || '');
  const [typed, setTyped] = useState(was ? was.models.join(', ') : '');
  const [test, setTest] = useState<{ state: 'idle' | 'busy' | 'ok' | 'failed'; text?: string; models?: string[]; unlisted?: boolean }>({ state: was ? 'ok' : 'idle', models: was?.models });
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  /** Goes up with every change and Test, so an answer about what you typed before is left out. */
  const asked = useRef(0);
  useEscape(true, onClose);
  const p = API_PRESETS.find((x) => x.id === preset);
  const local = isLocalUrl(url);
  const models = typed.split(/[\s,]+/).map((m) => m.trim()).filter(Boolean);
  const changed = () => {
    asked.current++;
    setTest((t) => (t.state === 'idle' ? t : { state: 'idle' }));
  };
  const pick = (id: string) => {
    const x = API_PRESETS.find((y) => y.id === id);
    setPreset(id);
    if (!x) return changed();
    setName(x.name);
    setUrl(x.baseUrl);
    setFormat(x.format);
    setTyped((x.models || []).join(', '));
    changed();
  };
  const body = () => ({ ...(was ? { id: was.id } : {}), name: name.trim(), baseUrl: url.trim(), format: format || undefined, key: key.trim() || undefined, models: test.unlisted || (!test.models?.length && models.length) ? models : undefined });
  const runTest = async () => {
    const mine = ++asked.current;
    setTest({ state: 'busy' });
    try {
      const r = await api<{ format: 'openai' | 'anthropic'; baseUrl: string; models: string[]; unlisted?: boolean }>('POST', '/api/agents/custom/test', { ...body(), models: models.length ? models : undefined });
      if (mine !== asked.current) return;
      setFormat(r.format);
      setUrl(r.baseUrl);
      const kept = modelsAfterTest(typed, p?.models, r);
      setTyped(kept);
      // Names you typed or saved stay as they are: then it says how many of the service's models those are.
      const n = kept.split(/[\s,]+/).filter(Boolean).length;
      const count = n === r.models.length ? `${n} model${n === 1 ? '' : 's'}` : `${n} of ${r.models.length} models`;
      setTest({ state: 'ok', models: r.models, unlisted: r.unlisted, text: r.unlisted ? 'It answered but lists no models. Type the names it offers.' : `Works · ${r.format === 'anthropic' ? 'Anthropic' : 'OpenAI'} format · ${count}` });
    } catch (e) {
      if (mine === asked.current) setTest({ state: 'failed', text: (e as Error).message || 'Something went wrong.' });
    }
  };
  const add = async () => {
    setBusy(true);
    const ok = await ctx.run(async () => onView(await api<AgentsView>('POST', '/api/agents/custom/endpoints', { ...body(), models: models.length ? models : test.models })));
    setBusy(false);
    if (ok) setAdded(true);
  };
  // Added: closes once OpenCode is there to run it (the sheet shows the download until then).
  const fetching = added && a.waiting === 'install';
  // It's saved, only OpenCode didn't arrive: the form is done, so there's just the reason and another try.
  const noProgram = added && !fetching && !a.ready && a.setup?.state === 'failed';
  const retry = () => ctx.run(async () => onView(await api<AgentsView>('POST', '/api/agents/custom/install', { program: true })));
  useEffect(() => {
    if (!added || fetching) return;
    if (a.ready) {
      toast(was ? `Saved ${name.trim()}` : `${name.trim()} is connected`);
      onClose();
    }
  }, [added, fetching, a.ready]);
  const canAdd = !added && !!name.trim() && !!url.trim() && test.state === 'ok' && (models.length > 0 || !!test.models?.length) && !busy;
  return (
    <div className="mcp-scrim ag-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mcp-sheet im-sheet" role="dialog" aria-modal="true" aria-label={was ? `Edit ${was.name}` : 'Add your own API'} data-endpoint-sheet data-test={test.state}>
        <h2 className="ag-sheet-h"><AgentMark id="custom" big />{was ? `Edit ${was.name}` : 'Add your own API'}</h2>
        {fetching ? (
          <InstallWait program="OpenCode" p={a.progress} from="OpenCode runs your endpoint · from registry.npmjs.org" />
        ) : noProgram ? (
          <div className="ag-fail" role="alert" data-install-error>
            <b>Couldn’t install OpenCode</b>
            <span>{a.setup?.error || 'Something went wrong.'} {name.trim()} is saved and works once OpenCode is there.</span>
          </div>
        ) : (
          <>
            <p className="ep-intro">Any server that speaks the OpenAI or Anthropic format: a provider, your company’s gateway, or a model running on this {MAC}.</p>
            {!was && (
              <div className="ep-presets" role="radiogroup" aria-label="Presets">
                {API_PRESETS.map((x) => (
                  <button key={x.id} type="button" role="radio" aria-checked={preset === x.id} className="ep-chip" onClick={() => pick(x.id)}>{x.name}</button>
                ))}
                <button type="button" role="radio" aria-checked={preset === 'other'} className="ep-chip" onClick={() => (setPreset('other'), setName(''), setUrl(''), setFormat(''), setTyped(''), changed())}>Other</button>
              </div>
            )}
            <div className="group">
              <div className="grow">
                <label className="lbl" htmlFor="ep-name">Name</label>
                <input id="ep-name" placeholder="My gateway" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="grow">
                <label className="lbl" htmlFor="ep-url">Base URL</label>
                <input id="ep-url" className="mono" placeholder="https://api.example.com/v1" spellCheck={false} value={url} onChange={(e) => (setUrl(e.target.value), changed())} />
              </div>
              <div className="grow">
                <label className="lbl" htmlFor="ep-key">API key</label>
                <input id="ep-key" className="mono" type="password" autoComplete="off" spellCheck={false} placeholder={was?.key ? 'Saved · type to replace' : local ? 'Only if your server asks for one' : ''} value={key} onChange={(e) => (setKey(e.target.value), changed())} onKeyDown={(e) => e.key === 'Enter' && url.trim() && void runTest()} />
                {p?.keyUrl && <a className="faint" style={{ fontSize: 13, flex: 'none' }} href={p.keyUrl} target="_blank" rel="noreferrer">Get a key</a>}
              </div>
              <div className="grow">
                <span className="lbl">Format</span>
                <div className="set-seg ep-seg" role="radiogroup" aria-label="Format">
                  {([['', 'Auto'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic']] as const).map(([id, label]) => (
                    <button key={id} role="radio" aria-checked={format === id} onClick={() => (setFormat(id), changed())}>{label}</button>
                  ))}
                </div>
              </div>
              {(test.unlisted || (test.state === 'ok' && !!typed) || (p?.models?.length ?? 0) > 0) && (
                <div className="grow">
                  <label className="lbl" htmlFor="ep-models">Models</label>
                  <input id="ep-models" className="mono" placeholder="model-name, another-model" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
                </div>
              )}
            </div>
            {test.state === 'ok' && test.text && <div className={'ep-test ' + (test.unlisted ? 'need' : 'ok')} role="status" data-endpoint-ok>{test.text}</div>}
            {test.state === 'failed' && (
              <div className="ag-fail" role="alert" data-endpoint-error>
                <b>Couldn’t use it</b>
                <span>{test.text}</span>
              </div>
            )}
            <p className="faint set-note">The key is saved in {vault('your Mac’s Keychain')}. OpenCode runs your endpoint’s models; the app installs it if needed.</p>
          </>
        )}
        <div className="mcp-sheet-foot">
          <button className="btn small quiet" onClick={onClose}>{fetching || noProgram ? 'Close' : 'Cancel'}</button>
          {noProgram && <button className="btn small" onClick={() => void retry()}>Try again</button>}
          {!fetching && !noProgram && (
            <>
              <button className={'btn small' + (test.state === 'ok' ? ' quiet' : '')} disabled={!url.trim() || test.state === 'busy'} aria-busy={test.state === 'busy'} onClick={() => void runTest()} data-endpoint-test>
                {test.state === 'busy' && <span className="btn-spin" aria-hidden="true" />}
                {test.state === 'busy' ? 'Testing…' : test.state === 'ok' ? 'Test again' : 'Test'}
              </button>
              {test.state === 'ok' && (
                <button className="btn small" disabled={!canAdd} onClick={() => void add()} data-endpoint-add>{was ? 'Save' : 'Add'}</button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Install in the Connect sheet, for a program that isn't on this Mac: first what will run (nothing runs before the
 * click), then a progress bar while the app installs it, or why it couldn't with the maker's command to run by hand
 * and their install guide. The sheet's foot holds the Install / Try again button.
 */
function InstallStep({ id, plan, installing, failed, error, progress }: { id: AgentId; plan: InstallPlan; installing: boolean; failed: boolean; error?: string; progress?: InstallProgress }) {
  const [yourself, setYourself] = useState(false);
  const program = AGENTS[id].program;
  if (installing) return <InstallWait program={program} p={progress} from={plan.from} />;
  const byHand = (
    <div className="ag-byhand">
      <span>{failed ? `Or install it yourself in ${installShell(isWindows)}, then come back:` : `Run this in ${installShell(isWindows)}, then come back:`}</span>
      <CommandLine text={plan.yourself} />
      <a className="faint" href={plan.docs} target="_blank" rel="noreferrer">{AGENTS[id].maker}’s install guide</a>
    </div>
  );
  if (failed)
    return (
      <>
        <div className="ag-fail" role="alert" data-install-error>
          <b>Couldn’t install {program}</b>
          <span>{error || 'Something went wrong.'}</span>
        </div>
        {byHand}
      </>
    );
  return (
    <>
      <div className="ag-connect" data-install-needed>
        <span className="t">{program} isn’t on this {MAC} yet. {agentLabel(id)} needs it to run.</span>
      </div>
      <div className="ag-what" data-install-plan>
        <b>What Install does</b>
        <ul>
          {plan.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        {plan.run && <CommandLine text={plan.run} />}
        <span>{plan.after}</span>
      </div>
      {yourself ? byHand : <button type="button" className="ag-link" onClick={() => setYourself(true)}>Install it yourself instead</button>}
    </>
  );
}

/** A command in a box with Copy. */
function CommandLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ag-cmd">
      <code>{text}</code>
      <button type="button" className="btn small quiet" onClick={() => void copyText(text).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/**
 * The Connect sheet's own layer. It sits above everything that can open it (Settings, New project, the
 * chat), with its dim over them, so whatever is underneath stays open and is back once the sheet closes.
 */
function ConnectLayer({ id, name, stage, onClose, children }: { id: AgentId; name: string; stage: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="mcp-scrim ag-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mcp-sheet im-sheet" role="dialog" aria-modal="true" aria-label={`Connect ${name}`} data-connect-sheet={id} data-stage={stage}>
        {children}
      </div>
    </div>
  );
}

/**
 * "Runs on": four tiles, one per agent. Connected ones say so in green; the others say Connect… and open the
 * Connect sheet in place, and the new project switches to it once it's connected.
 */
export function AgentPicker({ value, view, onChange, label = 'Runs on' }: { value: AgentId; view: AgentsView | null; onChange: (a: AgentId) => void; label?: string }) {
  const [asked, setAsked] = useState<AgentId | null>(null);
  // Picks the one you connected from here, once it's ready.
  useEffect(() => {
    if (asked && view?.agents.find((a) => a.id === asked)?.ready) {
      onChange(asked);
      setAsked(null);
    }
  }, [view, asked]);
  return (
    <div className="ag-pick" role="radiogroup" aria-label={label}>
      {AGENT_IDS.map((id) => {
        const v = view?.agents.find((a) => a.id === id);
        const ready = !v || v.ready;
        const state = !v ? '' : v.ready ? 'Connected' : v.waiting ? 'Connecting…' : 'Connect…';
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            className={'ag-tile' + (value === id ? ' on' : '') + (ready ? '' : ' off')}
            onClick={() => (ready ? onChange(id) : (setAsked(id), connectAgent(id)))}
            data-agent={id}
          >
            <AgentMark id={id} big />
            <span>{agentLabel(id)}</span>
            <small className={v?.ready ? 'ok' : ''}>{state}</small>
          </button>
        );
      })}
    </div>
  );
}

/** The quiet box: what works differently with this agent. */
export function AgentNotes({ id }: { id: AgentId }) {
  return (
    <div className="ag-notes" aria-label={`How ${agentLabel(id)} works here`}>
      {AGENT_NOTES[id].map((n) => (
        <div key={n.text}><span className="ic" aria-hidden="true">{n.mark}</span><span>{n.text}</span></div>
      ))}
    </div>
  );
}

/** The yellow line under the picker when the picked agent can't run yet (project settings: a project already on it). */
export function ConnectLine({ a }: { a: AgentView | undefined }) {
  if (!a || a.ready) return null;
  const name = agentLabel(a.id);
  return (
    <div className="ag-connect" data-connect-line>
      <span className="t">{a.waiting ? a.line : `${name} isn't connected. Messages wait until it is, or until you switch.`}</span>
      {!a.waiting && <button type="button" className="btn small" onClick={() => connectAgent(a.id)}>Connect {name}</button>}
    </div>
  );
}

/**
 * Agent, model and effort together, for the New project dialog and project settings. Model and effort fold
 * into one row ("Opus 5.5 · Medium", Change) since most people keep the agent's first model.
 * Changing the agent picks that agent's first model and the nearest effort it has.
 */
export function AgentModelFields({ view, agent, model, effort, onChange, idPrefix, folded = true }: {
  ctx?: Ctx;
  view: AgentsView | null;
  onView?: (v: AgentsView) => void;
  agent: AgentId;
  model: string;
  effort: Effort;
  onChange: (b: { agent: AgentId; model: string; effort: Effort }) => void;
  idPrefix: string;
  folded?: boolean;
}) {
  const [open, setOpen] = useState(!folded);
  const list = modelsOf(view, agent);
  const shown = menuModels(list);
  const m = model ? list.find((x) => x.id === model) : defaultModel(list);
  const v = view?.agents.find((a) => a.id === agent);
  const setAgent = (a: AgentId) => {
    if (a === agent) return;
    const l = modelsOf(view, a);
    const id = pickModel(a, undefined, l);
    onChange({ agent: a, model: id, effort: pickEffort(l.find((x) => x.id === id), effort) });
  };
  const setModel = (id: string) => onChange({ agent, model: id, effort: pickEffort(list.find((x) => x.id === id), effort) });
  const summary = (model ? m?.label || model : defaultEntry(list)) + (m && m.efforts.length > 1 ? ' · ' + effortLabel(effort) : '');
  return (
    <>
      <AgentPicker value={agent} view={view} onChange={setAgent} />
      {!folded && <ConnectLine a={v} />}
      {!open ? (
        <div className="group">
          <div className="grow">
            <span className="frow-name"><b>Model and effort</b><span>{summary}</span></span>
            <button type="button" className="btn small quiet" onClick={() => setOpen(true)} data-model-change>Change</button>
          </div>
        </div>
      ) : (
        <>
          <div className="group">
            <div className="grow">
              <label className="lbl" htmlFor={idPrefix + '-model'}>Model</label>
              <span style={{ flex: 1 }} />
              <span className="selectwrap">
                <select id={idPrefix + '-model'} className="select" value={model} onChange={(e) => setModel(e.target.value)}>
                  {(!model || !shown.length) && <option value="">{defaultEntry(list)}</option>}
                  {!!model && !shown.some((x) => x.id === model) && <option value={model}>{m?.label || model}</option>}
                  {shown.map((x) => (
                    <option key={x.id} value={x.id}>{x.label}</option>
                  ))}
                </select>
                <Icon name="chev" size={14} />
              </span>
            </div>
            <ModelsState a={v} />
            {m && m.efforts.length > 1 ? (
              <div className="grow" style={{ flexDirection: 'column', alignItems: 'stretch', padding: '12px 14px 6px', gap: 0 }}>
                <span className="muted" style={{ fontSize: 14 }}>Effort</span>
                <EffortSlider value={effort} stops={m.efforts} onChange={(e) => onChange({ agent, model, effort: e })} />
              </div>
            ) : (
              <div className="grow">
                <span className="lbl">Effort</span>
                <span style={{ flex: 1 }} />
                <span className="faint" style={{ fontSize: 13 }}>{agentLabel(agent)} picks its own</span>
              </div>
            )}
          </div>
          <AgentNotes id={agent} />
        </>
      )}
    </>
  );
}
