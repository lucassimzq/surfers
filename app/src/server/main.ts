import { startToken } from './start-env.js';
import { chosenPort, homeApp, isDev, macLogDir, mayTakeOver, sawApp } from './channel.js';
import { claimDataDir, releaseDataDir } from './data-lock.js';
import type { SendOpts } from './queue-manager.js';
import { AgentProcesses } from './agent-processes.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { findProgramFile, isWin, launchApart, openConsole, startLine, MAC, fileNameAnywhere } from './platform.js';
import { fileURLToPath } from 'node:url';
import type { AccountsView, AgentModel, ApiEndpoint, Folder, ClaudeCodeView, SandboxViewport, Project, RemoteAccountSummary } from '../shared/types.js';
import { needsNow } from '../shared/task-sections.js';
import { isAgent } from '../shared/types.js';
import { APP_AVATAR, AVATARS, AVATAR_ACCESSORIES } from '../shared/avatars.js';
import { usageSpend } from '../shared/usage-spend.js';
import { Store, HttpError, defaultDataDir } from './store.js';
import { recentRepos } from './setup.js';
import { SETUP_ITEMS, type SetupItemId, type SetupState } from '../shared/setup.js';
import { FIRST_FROM, StateDeltaTracker, firstState, recentState } from './state-delta.js';
import { dataFolders, moveDataFolder, moveScratchRoot, pickDataDir } from './data-move.js';
import type { FileInput } from './memory.js';
import { OpenAIImages } from './openai.js';
import { LocalModels } from './local-models.js';
import { ImageMakers } from './image-makers.js';
import { Orchestrator, imagesOn } from './orchestrator.js';
import { AgentRouter, FakeEngine, type Engine } from './engine.js';
import { CodexEngine } from './codex-engine.js';
import { AcpEngine, type OpencodePrep } from './acp-engine.js';
import { agySignedIn } from './antigravity.js';
import { MainAgents, endpointKey, findProgram, forgetProgram, grokAuthForget, grokPlanSignedIn } from './agents.js';
import { checkEndpoint, endpointId, endpointModels, sameHost } from './api-endpoints.js';
import { opencodeSetup } from './opencode.js';
import { askOpenrouterCredit, checkOpenrouterKey, openrouterSignIn } from './openrouter.js';
import { ProgramInstalls } from './program-install.js';
import { SdkEngine } from './sdk-engine.js';
import { ClaudeForSdk, sizeLine } from './claude-download.js';
import { PlanUsageWatch, askAntigravity, askClaudeCode, fromAntigravity, fromClaude, fromCodex, isUsageAgent, type ClaudeUsageReply } from './plan-usage.js';
import { fakeSignIn as fakeAiSignIn } from './sign-in-errors.js';
import { macSignInScript, windowsSignInScript } from './terminal-script.js';
import { CliEngine, ClaudeEngine, claudeCodeStatus, claudeSignOut, claudeCodeUpdate, claudeVersion, findClaude, updateClaudeCode } from './cli-engine.js';
import { askClaudeModels } from './claude-models.js';
import { UpdateCenter } from './updates.js';
import { fakeUpdateTools, updateTools } from './update-tools.js';
import { isUpdateTool } from '../shared/updates.js';
import { AppUpdateWatch, fakeShell, type ShellReport } from './app-update.js';
import { TurnToolServer } from './turn-tools.js';
import { makeSecrets, type Secrets } from './secrets.js';
import { cloneRepo, describeFolder, listFolders } from './git.js';
import { Bitbucket, GitHub } from './hosts.js';
import { FakeGitHubSignIn, GhSignIn, type GitHubSignIn } from './github-auth.js';
import { Sandboxes } from './sandboxes.js';
import { RemoteSandboxes } from './remote-sandboxes.js';
import { MacBrowser, findBrowser, listBrowsers, openEgoLite } from './mac-browser.js';
import { EgoWatch, assignSpaces, spaceFor, type EgoSpace } from './ego-watch.js';
import { EGO_LITE_ID, MY_BROWSER_KEY } from '../shared/my-browser.js';
import { RelayLink } from './relay-link.js';
import { RemoteAccounts } from './remote-accounts.js';
import { DeviceNews } from './device-news.js';
import { KeepAwake } from './keep-awake.js';
import { readText, safeColour } from './task-files.js';
import { asking, logOpen, oneLine, wouldRun } from './open-log.js';
import { rawMime } from '../shared/file-kinds.js';
import { isOwnServerUrl } from '../shared/links.js';
import { McpLibrary, type AccountPick } from './mcp.js';
import { Recorder } from './recorder.js';
import { type GhRun, ghFetch, ghPath, ghRunner, ghToken, listGitHubRepos } from './gh-cli.js';
import { RELAY_PATH, relay } from './mcp-relay.js';
import { refuse, screenPath } from './sandbox-proxy.js';
import { FrameServer, PAGE_MAX, windowPolicy } from './frame-server.js';
import { blankKeys } from './log-keys.js';
import type { ComputersView, SandboxImage } from '../shared/types.js';
import { Notifier, noteAction, type NoteAction, type NotifySinks } from './notify.js';
import { RelayPush } from './phone-push.js';
import { LiveWork } from './live-work.js';
import { awayFromMac } from './away.js';
import { DaemonController, cleanOldDaemonBuilds, readBuildId, writeRestartIntent, type StagedBuild } from './daemon.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface AppOptions {
  dataDir?: string;
  port?: number;
  engine?: Engine;
  secrets?: Secrets;
  token?: string;
  fetch?: typeof fetch;
  /** Replaces Settings' Sign in with GitHub (gh auth login). */
  githubSignIn?: GitHubSignIn;
  /** The gh CLI: the app's only way to GitHub. Default: the installed gh (none under SURFERS_GH=off). */
  gh?: GhRun;
  /** Skip checking every MCP server at start (tests). */
  noMcpCheck?: boolean;
  /** Opens every web page the app opens (sign-ins, links, GitHub). Default: your browser. Tests swap it. */
  openUrl?: (url: string) => void;
  /** Show the welcome until signed in. Default: on, except on the fake engine (or SURFERS_SIGN_IN=required). */
  signInRequired?: boolean;
  /** The relay your devices meet at. Default: the live one, or SURFERS_RELAY_URL. */
  relayUrl?: string;
  /** Tests: whether you're away from the Mac. Default: away.ts. */
  away?: () => Promise<boolean>;
  /** Tests: where Mac notifications go instead of the app's shell, and how long to gather them. */
  notify?: Partial<Pick<NotifySinks, 'show' | 'hide' | 'badge'>>;
  notifyGroupMs?: number;
  /**
   * Start-up chores (clearing old scratch folders, the Mac's facts, checking every MCP server, the first pull
   * request check) wait until a few seconds after the window has its first state, so the server listens and
   * answers sooner. On for the app itself; tests leave it off and get them at once.
   */
  deferChores?: boolean;
  /** Override build identity (tests). Default: buildId from dist/build.json or SURFERS_BUILD_ID. */
  buildId?: string;
  /** Override persistent daemon mode (tests). Default: SURFERS_DAEMON === '1'. */
  persistent?: boolean;
  /** Tests: intercept daemon handoff instead of closing and spawning a new process. */
  onSwap?: (target: StagedBuild, opts: { force: boolean }) => Promise<void>;
}

/** How a message is sent: 'after' waits for the work to end, 'interrupt' is an older iPhone's Send now. */
const sendMode = (m: unknown): SendOpts['mode'] => (m === 'after' || m === 'interrupt' ? m : undefined);

/**
 * The sidecar: state, agents and git, behind a small JSON API on 127.0.0.1.
 * Every /api call needs the per-launch token, and the Host header must be local,
 * so a web page in your browser cannot drive it.
 */
export async function startApp(opts: AppOptions = {}) {
  const dataDir = opts.dataDir || defaultDataDir();
  const chores: (() => void)[] = [];
  let choresDue = false;
  /** Runs fn now, or with the start-up chores (AppOptions.deferChores). */
  const chore = (fn: () => void) => (opts.deferChores && !choresDue ? chores.push(fn) : fn());
  const runChores = (afterMs: number) => {
    if (choresDue) return;
    choresDue = true;
    setTimeout(() => {
      for (const fn of chores.splice(0)) {
        try {
          fn();
        } catch (e) {
          console.error('[start-up chore]', e);
        }
      }
    }, afterMs);
  };
  const store = new Store(dataDir);
  // The phone's delta cursor carries on across a restart (saved on quit), so a phone isn't sent everything again.
  const cursorFile = path.join(dataDir, 'phone-cursor.json');
  const stateFile = path.join(dataDir, 'state.json');
  const stateDelta = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
  // The Mac window's own small changes (/api/state/window), kept apart from the phone's so neither moves the other's
  // cursor on. Not kept across a restart: the window then takes one full copy.
  const windowDelta = new StateDeltaTracker(undefined, { window: true });
  const secrets = opts.secrets || makeSecrets(dataDir);
  // The app's own tools, for runs that go through your installed Claude Code instead of the Agent SDK.
  const turnTools = new TurnToolServer();
  // Claude Code processes from a launch that was killed before it could stop them are stopped now.
  const procs = new AgentProcesses(dataDir);
  const reaped = procs.reapLeftovers();
  if (reaped.length) console.log(`Stopped ${reaped.length} agent run(s) left over from the last launch.`);
  const fx = opts.fetch || fetch;
  const fakeMode = opts.engine ? opts.engine.kind === 'fake' : process.env.SURFERS_ENGINE === 'fake';
  const openai: OpenAIImages = new OpenAIImages(dataDir, secrets, fx, fakeMode, {
    app: process.env.SURFERS_APP_VERSION,
    test: async (bin) => (await import('./codex-check.js')).checkCodex(bin, { dir: path.join(dataDir, 'codex', 'check'), procs }),
    models: async (bin) => (await new CodexEngine({ codexPath: () => bin, home: openai.home }, turnTools, procs).models()).length > 0,
    busy: () => orch.turnsOf('codex') > 0,
    onBack: (from, to) => updates.wentBack('codex', from, to),
  });
  // The main agents. Claude runs through the Agent SDK or your Claude Code; the others through their makers' own programs.
  const codexEngine = new CodexEngine(openai, turnTools, procs);
  // Missing programs the Connect sheet installs: Gemini CLI into the app's folder, Claude Code and Grok Build with their makers' scripts.
  const installs = new ProgramInstalls(dataDir, {
    fx,
    fake: fakeMode,
    find: (a) => (a === 'claude' ? findClaude() : findProgram(a)),
    onChange: (a) => {
      forgetProgram(a === 'antigravity' ? 'agy' : a);
      if (a === 'claude') {
        ccStatus = null;
        claudeForSdk.forget();
      }
      if (a === 'grok') grokAuthForget();
      void agents.one(a).catch(() => undefined);
      // OpenRouter and Your own API run on OpenCode too.
      if (a === 'opencode') for (const b of ['openrouter', 'custom'] as const) void agents.one(b).catch(() => undefined);
      if (a === 'opencode' && !installs.state('opencode')) void agents.refreshModels('openrouter', true).catch(() => undefined);
      if (a === 'grok' && !installs.state('grok')) void agents.refreshModels('grok', true).catch(() => undefined);
      tell('agents');
    },
    onReplace: (a) => a === 'antigravity' && antigravityEngine.renew(),
  });
  // Claude Code and Antigravity stay open for a conversation's next message: a few at a time, for ten minutes.
  const keep = { max: 4, idleMs: 10 * 60_000 };
  const grokEngine = new AcpEngine({ agent: 'grok', find: () => findProgram('grok'), dataDir, signedIn: async () => grokPlanSignedIn(await findProgram('grok'), true) }, turnTools, procs);
  // Your own Gemini CLI first; else the copy the app installed.
  const geminiEngine = new AcpEngine({ agent: 'gemini', find: async () => (await findProgram('gemini')) || installs.ownGemini(), dataDir }, turnTools, procs);
  // Antigravity: your own agy first; else the copy the app installed. It runs on your Google AI plan when signed in.
  const antigravityEngine = new AcpEngine({ agent: 'antigravity', find: async () => (await findProgram('agy')) || installs.ownAgy(), dataDir, signedIn: () => agySignedIn() }, turnTools, procs, keep);
  // OpenCode, OpenRouter and Your own API: the app's own pinned OpenCode, with this turn's providers and keys (opencode.ts).
  const opencodeEngine: AcpEngine = new AcpEngine(
    {
      agent: 'opencode',
      find: async () => installs.ownOpencode(),
      dataDir,
      prepare: async ({ agent, model, agentKey, servers, instructions }): Promise<OpencodePrep> => {
        const a = agent === 'openrouter' || agent === 'custom' ? agent : 'opencode';
        const eps = agents.endpoints;
        // No model picked means the AI's own default: OpenRouter's Auto Router, or your first endpoint's first model.
        const picked = model || (a === 'openrouter' ? 'openrouter/auto' : a === 'custom' ? endpointModels(eps)[0]?.id || '' : '');
        if (a === 'custom' && !picked) throw new Error('Add an endpoint with a model under Your own API in Settings > AI.');
        const setup = opencodeSetup({ agent: a, model: picked, key: agentKey, endpoints: a === 'custom' ? eps : [], endpointKeys: a === 'custom' ? await agents.endpointKeys() : {}, servers, instructions });
        const price = a === 'openrouter' ? agents.modelsOf('openrouter').list.find((m: AgentModel) => m.id === picked)?.price : undefined;
        return { ...setup, ...(price ? { price } : {}) };
      },
      askKey: async (key) => ({ left: (await askOpenrouterCredit(fx, key))?.credit?.left }),
    },
    turnTools,
    procs,
  );
  // Set once the Claude Code finder below exists.
  let sdkClaudePath: () => Promise<string | undefined> = async () => undefined;
  const cliEngine = new CliEngine(turnTools, undefined, procs, keep);
  const engine =
    opts.engine ||
    (fakeMode
      ? new FakeEngine()
      : new AgentRouter({ claude: new ClaudeEngine(new SdkEngine(procs, () => sdkClaudePath()), cliEngine), codex: codexEngine, grok: grokEngine, gemini: geminiEngine, antigravity: antigravityEngine, opencode: opencodeEngine, openrouter: opencodeEngine, custom: opencodeEngine }));
  const logins: { bitbucket?: string } = {};
  const orch = new Orchestrator(store, engine, secrets, fx);
  orch.gh = 'gh' in opts ? opts.gh : ghRunner();
  // GitHub is gh's sign-in only. Who gh is signed in as, asked at most every 30 seconds (Settings polls accounts).
  let ghWho: { at: number; login?: string } | undefined;
  // The last login gh answered, kept across launches (github-login.json), so the first screen needn't wait on
  // GitHub. Only a login is kept: signed out (or offline), the next launch asks again before answering.
  const ghFile = path.join(dataDir, 'github-login.json');
  let ghKnown: { login: string } | undefined;
  try {
    const j = JSON.parse(fs.readFileSync(ghFile, 'utf8'));
    if (typeof j.login === 'string' && j.login) ghKnown = { login: j.login };
  } catch {
    /* never asked yet */
  }
  let ghAsking: Promise<string | undefined> | null = null;
  /** Tells open windows that Accounts changed (set once tell exists, below). */
  let accountsChanged = () => {};
  const ghAsk = async (gh: GhRun): Promise<string | undefined> => {
    const login = await new GitHub('gh', ghFetch(gh)).whoami().catch(() => undefined);
    ghWho = { at: Date.now(), login };
    if (ghKnown?.login !== login) {
      // Accounts may have answered the old login: the window asks again.
      if (ghKnown) accountsChanged();
      ghKnown = login ? { login } : undefined;
      try {
        if (ghKnown) fs.writeFileSync(ghFile, JSON.stringify(ghKnown));
        else fs.rmSync(ghFile, { force: true });
      } catch {
        /* kept in memory only */
      }
    }
    return login;
  };
  const ghLogin = async (fresh = false): Promise<string | undefined> => {
    if (!orch.gh) return undefined;
    if (!fresh && ghWho && Date.now() - ghWho.at < 30_000) return ghWho.login;
    if (fresh) return ghAsk(orch.gh);
    ghAsking ||= ghAsk(orch.gh).finally(() => (ghAsking = null));
    return ghAsking;
  };
  /** Who gh is signed in as for Accounts: the last known login at once, asked again in the background when due. */
  const ghLoginNow = async (): Promise<string | undefined> => {
    if (!orch.gh) return undefined;
    if (ghWho && Date.now() - ghWho.at < 30_000) return ghWho.login;
    if (!ghKnown) return ghLogin();
    void ghLogin().catch(() => undefined);
    return ghKnown.login;
  };
  const fakeSignIn = engine.kind === 'fake' && !opts.githubSignIn ? new FakeGitHubSignIn() : undefined;
  const githubSignIn: GitHubSignIn = opts.githubSignIn || fakeSignIn || new GhSignIn(() => ghLogin(true));
  // The app's own GitHub sign-in is gone (gh's is used): forget any token it saved.
  void Promise.all((['github', 'github-refresh', 'github-expires'] as const).map((n) => secrets.remove(n))).catch(() => undefined);
  // Deferred: in the background; tests (not deferred): at once, as before.
  chore(() => (opts.deferChores ? void orch.sweepDisk() : orch.sweepScratch()));
  // And once a day. By the clock, looked at every hour: a timer of a day stands still while the Mac sleeps.
  let tidied = Date.now();
  const tidyTimer = setInterval(() => {
    void orch.tidyMemory();
    if (Date.now() - tidied < 86400_000) return;
    tidied = Date.now();
    void orch.tidyDaily().catch((e) => console.error('[daily clean-up]', e));
  }, 3600_000);
  tidyTimer.unref();
  const localModels = new LocalModels(dataDir, { fx, fake: engine.kind === 'fake' });
  const makers = new ImageMakers(dataDir, localModels, openai, fx, engine.kind === 'fake');
  orch.makers = makers;
  // Claude Code for Claude on an API key: yours if it's on this Mac, else the app downloads its own copy.
  const claudeForSdk = new ClaudeForSdk(dataDir, fx);
  sdkClaudePath = () => claudeForSdk.path();
  let ccStatus: { at: number; view: ClaudeCodeView } | null = null;
  let ccPending: Promise<ClaudeCodeView> | null = null;
  const CC_TTL = 30_000;
  const CC_QUICK_TTL = 60_000;
  const askClaudeStatus = (find?: () => Promise<string | undefined>): Promise<ClaudeCodeView> => {
    if (ccPending) return ccPending;
    ccPending = claudeCodeStatus(find)
      .then((view) => {
        ccStatus = { at: Date.now(), view };
        return view;
      })
      .finally(() => {
        ccPending = null;
      });
    return ccPending;
  };
  const claudeCodeNow = async () => {
    if (ccStatus && Date.now() - ccStatus.at <= CC_TTL) return ccStatus.view;
    return askClaudeStatus(() => claudeForSdk.installed());
  };
  /** Claude's row on an API key. With a key and no Claude Code anywhere, the download starts by itself. */
  async function claudeOnKey(key: boolean) {
    const found = await claudeForSdk.resolve();
    const dl = claudeForSdk.state;
    if (key && found) return { ready: true, plan: false, key, line: 'Connected · Claude API key, billed per use', tone: 'ok' as const };
    if (key && dl?.state === 'failed') return { ready: false, plan: false, key, line: `Couldn’t download Claude Code · ${/fetch failed|ENOTFOUND|ECONN|network/i.test(dl.error || '') ? 'check your internet connection' : dl.error}`, tone: 'need' as const, retry: true };
    if (key) {
      if (!dl) void claudeForSdk.download();
      const st = claudeForSdk.state;
      return { ready: false, plan: false, key, line: `Downloading Claude Code… ${st?.progress ?? 0}%${st?.got ? ' · ' + sizeLine(st.got, st.total) : ''}`, tone: 'work' as const, waiting: 'install' as const, progress: st?.progress ?? 0, since: st?.since };
    }
    let line = 'Not connected · downloads Claude Code when you connect';
    if (found?.from === 'mac') {
      const st = await claudeCodeNow();
      line = `Not connected · Claude Code${st.version ? ' ' + st.version : ''} is on this ${MAC}${st.signedIn ? ' and signed in' : ''}`;
    } else if (found) line = 'Not connected · Claude Code is downloaded';
    return { ready: false, plan: false, key, line, tone: '' as const };
  }
  const agents: MainAgents = new MainAgents({
    store,
    secrets,
    openai,
    codex: codexEngine,
    grok: grokEngine,
    gemini: geminiEngine,
    antigravity: antigravityEngine,
    opencode: opencodeEngine,
    fx,
    openrouterSignIn: (signal) => openrouterSignIn({ fx, open: opts.openUrl || openBrowser, signal }),
    terminal: (argv) => openInTerminal(dataDir, argv),
    installs,
    fake: fakeMode,
    claudeDownload: () => claudeForSdk.download(),
    // Claude's models come from Claude Code: yours, else the app's own copy for Claude on an API key.
    claudeModels: {
      ask: async () => {
        const bin = (await findClaude()) || claudeForSdk.ownPath();
        if (!bin) throw new Error(`Claude Code isn't on this ${MAC}`);
        const [list, version] = await Promise.all([askClaudeModels(bin, path.join(dataDir, 'usage')), claudeVersion(bin)]);
        return { list, version };
      },
    },
    // Each AI's list: what your plan or key can use, as its own program said. A chat on a model that left the
    // list moves to the AI's default and says so (Orchestrator.fitModels).
    modelsFile: path.join(dataDir, 'agent-models.json'),
    lostFile: path.join(dataDir, 'sign-ins-lost.json'),
    claudeForget: () => void (ccStatus = null),
    claudeSignOut: async () => {
      if (fakeMode) return void (fakeClaudeAccount.out = true);
      const bin = await findClaude();
      if (!bin) return;
      try {
        await claudeSignOut(bin);
      } finally {
        // An answer from before the sign-out mustn't be the one that's kept.
        await ccPending?.catch(() => undefined);
        ccStatus = null;
      }
    },
    claudeSignIn: async () => {
      if (fakeMode) {
        if (!fakeClaudeAccount.out) fakeClaudeAccount.org++;
        fakeClaudeAccount.out = false;
        return;
      }
      const bin = await findClaude();
      if (!bin) throw new Error(`Claude Code isn't installed on this ${MAC} yet.`);
      if (process.platform !== 'darwin' && !isWin) throw new Error(`Run "${bin} auth login" in a terminal, then try again.`);
      ccStatus = null;
      return openInTerminal(dataDir, [bin, 'auth', 'login', '--claudeai']);
    },
    onModels: (a) => {
      tell('agents');
      orch.fitModels(a);
    },
    onConnection: (a) => {
      tell('agents');
      if (isUsageAgent(a)) void usage.refresh(a, true);
    },
    onAccount: (a) => {
      tell('agents');
      if (isUsageAgent(a)) void usage.switched(a);
    },
    onChange: () => {
      tell('agents');
    },
    claude: async (quick) => {
      const via = store.data.settings?.claudeVia || 'api-key';
      const key = !!(await secrets.get('claude'));
      // The fake engine needs no key, so Claude counts as connected there (SURFERS_FAKE_CLAUDE=off shows the not-connected screens).
      // SURFERS_FAKE_SIGNIN_EXPIRED=claude: Claude is on a (fake) plan whose sign-in has expired.
      if (fakeMode && fakeAiSignIn.expired.has('claude')) return { ready: true, plan: true, key, line: 'Connected · your Pro or Max plan through Claude Code', tone: 'ok' };
      if (via === 'api-key' && fakeMode && !key && process.env.SURFERS_FAKE_CLAUDE !== 'off') return { ready: true, plan: false, key, line: 'Connected · fake engine, no key needed', tone: 'ok' };
      if (via === 'api-key' && fakeMode) return { ready: key, plan: false, key, line: key ? 'Connected · Claude API key, billed per use' : 'Not connected · your Claude plan or an API key', tone: key ? 'ok' : '' };
      if (via === 'api-key') return claudeOnKey(key);
      // Cache signed-in answers (60 s for quick/background checks, 30 s for UI loads) and share one in-flight
      // `claude auth status` across concurrent callers so polling never stacks duplicate CLI processes.
      let st: ClaudeCodeView;
      const ttl = quick ? CC_QUICK_TTL : CC_TTL;
      if (fakeMode) st = fakeClaudeCode();
      else if (ccStatus && (ccStatus.view.signedIn || quick) && Date.now() - ccStatus.at <= ttl) st = ccStatus.view;
      else st = await askClaudeStatus();
      if (st.broken) {
        return { ready: false, plan: false, key, line: st.error || "Claude Code couldn't start · its program file looks incomplete. Try again or reinstall it.", tone: 'need', broken: true, error: st.error };
      }
      return { ready: st.signedIn, plan: st.signedIn, key, line: !st.path ? 'Not connected · Claude Code isn’t installed' : st.signedIn ? 'Connected · your Pro or Max plan through Claude Code' : 'Not connected · sign in to Claude Code', tone: st.signedIn ? 'ok' : 'need', account: st.account };
    },
  });
  orch.agents = agents;
  openai.onChange = () => {
    void agents.one('codex').catch(() => undefined);
    tell('agents');
  };
  claudeForSdk.onChange = () => {
    void agents.one('claude').catch(() => undefined);
    tell('agents');
  };
  // Plan limits for Claude (Claude Code sign-in) and ChatGPT (ChatGPT plan through Codex), from their own programs.
  // The fake engine makes up Claude numbers, so the ring shows in the demo.
  const usage = new PlanUsageWatch(store, {
    claude: async () => {
      if ((store.data.settings?.claudeVia || 'api-key') !== 'claude-code') return null;
      if (fakeMode) {
        const u = fromClaude(fakeClaudeUsage(), store.data.usage?.claude);
        // Close is Claude Code's own warning, which /usage data doesn't carry; the fake engine stands in for it.
        if (u && process.env.SURFERS_FAKE_USAGE === 'close') u.warnUntil = u.session?.resetsAt;
        return u;
      }
      const bin = await findClaude();
      return bin ? fromClaude(await askClaudeCode(bin, path.join(dataDir, 'usage')), store.data.usage?.claude) : null;
    },
    codex: async () => {
      if (fakeMode || !(await agents.ready('codex'))) return null;
      const r = await codexEngine.rateLimits();
      return r ? fromCodex(r) : null;
    },
    // OpenRouter: your key's credit (used, limit, left, today), from OpenRouter itself.
    openrouter: async () => {
      const key = await secrets.get('openrouter');
      if (!key) return null;
      if (fakeMode) return { credit: { used: 4.12, limit: 20, left: 15.88, today: 0.38 }, checkedAt: Date.now() };
      return askOpenrouterCredit(fx, key);
    },
    antigravity: async () => {
      if (fakeMode || !(await agySignedIn(undefined, true))) return null;
      const bin = (await findProgram('agy')) || installs.ownAgy();
      if (!bin) return null;
      const r = await askAntigravity(bin, path.join(dataDir, 'usage'));
      return r ? fromAntigravity(r) : null;
    },
  });
  // Re-attachable shell channel: writes to stdout when started with SURFERS_PARENT_PIPE=1, and broadcasts over
  // /api/shell/events SSE when running as a persistent background daemon (SURFERS_DAEMON=1).
  const shellClients = new Set<http.ServerResponse>();
  const pipeShell = process.env.SURFERS_PARENT_PIPE === '1';
  const persistentDaemon = opts.persistent ?? process.env.SURFERS_DAEMON === '1';
  const hasShell = () => pipeShell || persistentDaemon || shellClients.size > 0;
  const emitShell = (line: string) => {
    if (pipeShell) process.stdout.write(line + '\n');
    for (const c of shellClients) if (!c.writableEnded) c.write(`data: ${line}\n\n`);
  };

  usage.notify = (title, body) => {
    // The Mac app reads "Notify: <json>" and shows a notification.
    if (hasShell()) emitShell('Notify: ' + JSON.stringify({ title, body }));
  };
  usage.onReset = () => void orch.checkWaiting().catch(() => undefined);
  /**
   * Your own API's Test: how to talk to the URL and which models it offers. Editing an endpoint without typing the
   * key again uses the saved one, but only while the URL stays on the same server: a key never goes anywhere it wasn't
   * saved for. The fake engine answers without going anywhere (a URL with "fail" in it fails).
   */
  const endpointCheck = async (b: any) => {
    const baseUrl = String(b?.baseUrl || '').trim();
    const format = b?.format === 'openai' || b?.format === 'anthropic' ? (b.format as 'openai' | 'anthropic') : undefined;
    const typed = Array.isArray(b?.models) ? (b.models as unknown[]).map((m) => String(m).trim()).filter(Boolean) : [];
    const was = typeof b?.id === 'string' ? agents.endpoints.find((e) => e.id === b.id) : undefined;
    const key = String(b?.key || '').trim() || (was && sameHost(was.baseUrl, baseUrl) ? await secrets.get(endpointKey(was.id)) : undefined) || undefined;
    if (fakeMode) {
      if (!/^https?:\/\/\S+/.test(baseUrl)) throw new HttpError(400, `Type the whole URL, starting with https:// (or http:// for a server on this ${MAC}).`);
      if (/fail/.test(baseUrl)) throw new HttpError(400, `Couldn’t reach it, or it doesn’t speak the OpenAI or Anthropic format. Check the URL; for a server on this ${MAC}, check it’s running.`);
      const f = format || (/anthropic/.test(baseUrl) ? 'anthropic' : 'openai');
      return { format: f, baseUrl: baseUrl.replace(/\/+$/, ''), models: /minimax/.test(baseUrl) ? [...new Set([...typed, 'MiniMax-M3.1-Flash'])] : typed.length ? typed : f === 'anthropic' ? ['kimi-k3', 'kimi-k3-turbo'] : ['qwen4-coder:32b', 'llama5:8b', 'devstral-3'] };
    }
    return checkEndpoint(fx, { baseUrl, format, key, models: typed }).catch((e) => Promise.reject(new HttpError(400, (e as Error).message)));
  };
  orch.usage = usage;
  usage.start();
  // Updates of the Mac app itself (app-update.ts): the shell does the work, asked with "Update: {json}" on stdout.
  // On the fake engine, SURFERS_FAKE_APP_UPDATE=1 (or =fail) stands in for the shell, for the demo and e2e scripts.
  const fakeAppUpdate = fakeMode ? process.env.SURFERS_FAKE_APP_UPDATE : undefined;
  let fakeReport: (r: ShellReport) => void = () => undefined;
  // In the background the server lives through a restart of the window. On Windows it ends with it.
  const restartStops = fakeAppUpdate ? process.env.SURFERS_FAKE_RESTART === 'stops' : !persistentDaemon;
  /** What a planned restart cuts off, so the next start picks it up (Orchestrator.autoResumePlanned). */
  const noteRestart = (reason: 'swap' | 'update') => {
    const w = orch.activeWork();
    const tasks = [...w.tasks, ...w.asks];
    if (tasks.length || w.leads.length) writeRestartIntent(dataDir, { at: Date.now(), reason, tasks, leads: w.leads });
  };
  const appUpdates = new AppUpdateWatch(
    store,
    fakeAppUpdate
      ? fakeShell((r) => fakeReport(r), { fail: fakeAppUpdate === 'fail', failInstall: fakeAppUpdate === 'fail-install' })
      : (pipeShell || persistentDaemon) && !isDev() // Surfers Dev is built from the code: no release may replace it.
        ? (op) => emitShell('Update: ' + JSON.stringify(op))
        : null,
    fakeAppUpdate ? process.env.SURFERS_APP_VERSION || '0.1.0' : process.env.SURFERS_APP_VERSION,
    undefined,
    {
      stops: restartStops,
      jobs: () => orch.activeWork().count,
      cut: () => noteRestart('update'),
    },
  );
  fakeReport = (r) => appUpdates.report(r);
  // Newer versions of the AI tools, and the update card for them and for Surfers (updates.ts). Not on the fake engine
  // unless SURFERS_FAKE_UPDATES says so (update-tools.ts).
  const fakeUpdates = fakeMode ? process.env.SURFERS_FAKE_UPDATES : undefined;
  const updates = new UpdateCenter(store, {
    tools: fakeMode
      ? fakeUpdates ? fakeUpdateTools(fakeUpdates) : {}
      : updateTools({
          fx,
          installs,
          find: findProgram,
          codex: {
            inUse: () => openai.codexInUse(),
            next: (v) => openai.codexNext(v),
            recheck: () => openai.codexRecheck(),
            update: (v, testing) => openai.updateCodex(v, testing),
            back: () => openai.codexBack(),
            forgive: (v) => openai.codexForgive(v),
          },
          claudeCheck: () => claudeCodeUpdate({ fresh: true, fetchFn: fx }),
          claudeUpdate: async () => {
            const r = await updateClaudeCode();
            ccStatus = null;
            claudeForSdk.forget();
            cliEngine.renew();
            return r;
          },
          // A new version that starts but can't list its models any more is broken; a sign-in or a slow answer isn't that.
          verify: async (id) => {
            if (!(await agents.ready(id)) || agents.modelsBroke(id)) return undefined;
            await agents.refreshModels(id, true);
            return agents.modelsBroke(id);
          },
          changed: (id) => forgetProgram(id === 'antigravity' ? 'agy' : id),
        }),
    app: appUpdates,
    stops: restartStops,
    jobs: (id) => (id ? orch.turnsOf(id) : orch.activeWork().count),
    // A Claude Code updated outside the app (or by itself) gets its model list asked again too.
    onChecked: (id, current) => id === 'claude' && current && void agents.refreshClaude(false, current),
    onUpdated: (id, needed) => {
      if (needed) orch.programUpdated(id);
      void agents.refreshModels(id, true).catch(() => undefined);
      tell('agents');
    },
  });
  orch.updates = updates;
  appUpdates.onSet = () => updates.refresh();
  if (!fakeMode || fakeUpdates) updates.start(fakeMode ? 500 : 20_000);
  appUpdates.start(fakeAppUpdate ? 500 : 20_000);
  // Every connected AI's model list: asked at start (a few seconds in, from the copy on disk until then), then
  // again whenever it's an hour old. Checked every 5 minutes so a Mac waking from sleep catches up promptly without
  // churning background CLI checks.
  void agents.fetchOpencode().catch(() => undefined);
  setTimeout(() => void agents.checkAll(), fakeMode ? 500 : 8_000).unref();
  const modelsTimer = setInterval(() => void agents.checkAll(), 5 * 60_000);
  modelsTimer.unref();
  orch.startPolling(!opts.deferChores);
  chore(() => orch.checkPrsNow());
  // Messages waiting for an AI go out once one can take them: connected, switched to, or past its plan limit.
  const waitTimer = setInterval(() => void orch.checkWaiting().catch(() => undefined), 3000);
  waitTimer.unref();
  const recorder = new Recorder(dataDir);
  orch.recorder = recorder;
  const mcp = new McpLibrary(store, secrets, () => ghToken(orch.gh));
  /** Hands a page to the browser. Every route that opens one goes through this or openExternal(…, opts.openUrl). */
  const openPage = opts.openUrl || openBrowser;
  mcp.oauth.open = openPage;
  // Agents reach servers you signed in to through /mcp-relay, with this secret instead of the token.
  const relaySecret = crypto.randomBytes(24).toString('hex');
  orch.mcp = mcp;
  if (!opts.noMcpCheck) chore(() => mcp.checkAll());
  // On the fake engine or another data folder (a demo, a test), only the sandboxes this folder made: yours stay out
  // of reach. A stand-in docker (SURFERS_DOCKER, the e2e scripts) lists only the test's own, so it is left whole.
  const ownSandboxesOnly = !process.env.SURFERS_DOCKER && (fakeMode || path.resolve(dataDir) !== path.resolve(pickDataDir()));
  const sandboxes = new Sandboxes(undefined, dataDir, ownSandboxesOnly);
  sandboxes.autoStartDocker = () => store.data.settings?.autoStartDocker !== false;
  sandboxes.onChange = () => {
    tell('computers');
  };
  // Sandboxes that are already running get their network setting now, not when you next open Computers.
  if (!ownSandboxesOnly) chore(() => void sandboxes.list().catch(() => undefined));
  // Your account and devices: your iPhone reaches this Mac through the relay once you sign in (Settings, Accounts; the list is in Settings, Devices).
  const relayLink = new RelayLink(dataDir, secrets, opts.relayUrl);
  const remoteAccounts = new RemoteAccounts(dataDir, secrets, opts.relayUrl);
  const keepAwake = new KeepAwake(fakeMode);
  keepAwake.set(!!store.data.settings?.keepAwake);
  const remoteSandboxes = new RemoteSandboxes(relayLink, dataDir);
  // Experimental: My browser, a Chrome on this Mac with its own profile that you sign in to (mac-browser.ts).
  const macBrowser = new MacBrowser(dataDir, () => tell('computers'));
  macBrowser.prefer = () => store.data.settings?.myBrowserApp;
  const myBrowserOn = () => !!store.data.settings?.myBrowser;
  const needMyBrowser = () => {
    if (!myBrowserOn()) throw new HttpError(409, 'My browser is turned off. Turn it on in Settings, Computers.');
  };
  // "Use Ego's own tools": crew drive your everyday Ego Lite with its ego-browser CLI (ego-tools.ts). Only while Ego Lite is the pick.
  const egoToolsOn = () => myBrowserOn() && !!store.data.settings?.myBrowserEgoTools && findBrowser(store.data.settings?.myBrowserApp)?.id === EGO_LITE_ID;
  /** Surfers' own screen on My browser: not in Ego mode, where your everyday Ego Lite is the browser and Surfers starts none. */
  const needOwnScreen = () => {
    needMyBrowser();
    if (egoToolsOn()) throw new HttpError(409, "Crew use Ego Lite's own tools, so watch them in Ego Lite. Turn off \"Use my own Ego Lite\" in Settings, Computers to use Surfers' screen.");
  };
  orch.egoMode = (p) => p.computer === MY_BROWSER_KEY && egoToolsOn();
  // Ego mode: Surfers looks at crew's Task Spaces through Ego's own CLI, for the live view and the Working line (ego-watch.ts).
  const egoWatch = new EgoWatch(dataDir);
  const egoProject = (id: string) => {
    const p = store.project(id);
    if (!orch.egoMode(p)) throw new HttpError(409, "This crew member doesn't use Ego Lite's own tools.");
    return p;
  };
  // While a crew member on Ego works and has a Space open, it counts as using its computer, whatever AI drives it
  // (some never show Surfers their commands). Every 5 s, and only while such a task is working.
  // Each look also works out who opened which space (assignSpaces), so several crew on Ego each show their own.
  const egoCrews = () => store.data.projects.filter((p) => orch.egoMode(p));
  const egoLook = (spaces: EgoSpace[]) => {
    const crews = egoCrews();
    const working = store.data.tasks.filter((t) => t.status === 'working' && crews.some((c) => c.id === t.projectId));
    const owned = assignSpaces(
      spaces,
      crews.map((c) => ({ id: c.id, name: c.name, spaces: c.egoSpaces || [], working: working.some((t) => t.projectId === c.id), egoAt: orch.egoAt(c.id) })),
    );
    let changed = false;
    for (const c of crews) {
      const ids = owned.get(c.id) || [];
      if (ids.join() !== (c.egoSpaces || []).join()) {
        if (ids.length) c.egoSpaces = ids;
        else delete c.egoSpaces;
        changed = true;
      }
    }
    for (const t of working) {
      if (!spaceOf(store.project(t.projectId), spaces)) continue;
      t.computerAt = Date.now();
      changed = true;
    }
    if (changed) store.changed();
  };
  /** A crew member's open space: its own first, never one known to be another's. */
  const spaceOf = (p: Project, spaces: EgoSpace[]) =>
    spaceFor(p.name, spaces, p.egoSpaces || [], egoCrews().filter((c) => c.id !== p.id).flatMap((c) => c.egoSpaces || []));
  const egoTimer = setInterval(() => {
    if (!egoToolsOn() || !egoWatch.available()) return;
    const crews = egoCrews();
    // Only while a crew member on Ego works, or has spaces to let go of once they close.
    if (!crews.some((c) => c.egoSpaces?.length) && !store.data.tasks.some((t) => t.status === 'working' && crews.some((c) => c.id === t.projectId))) return;
    void egoWatch.spaces().then(egoLook).catch(() => undefined);
  }, 4000);
  egoTimer.unref();
  remoteSandboxes.onChange = () => {
    tell('computers');
  };
  relayLink.openUrl = openPage;
  mcp.googleBroker = () => (relayLink.signedInReady() ? relayLink : undefined);
  // Surfers needs an account before the app opens; the fake engine skips that (demos, screenshots, tests).
  relayLink.required = opts.signInRequired ?? (!fakeMode || process.env.SURFERS_SIGN_IN === 'required');
  // What Surfers counts about this Mac: app and macOS versions, the model, and which AIs are connected, by name.
  let macInfo: ReturnType<typeof macFacts> | undefined;
  const facts = () => (macInfo ||= macFacts());
  chore(() => void facts());
  relayLink.counts = async () => {
    const [facts_, view] = await Promise.all([facts(), agents.view(true).catch(() => null)]);
    const ais = view ? view.agents.filter((a) => a.ready).map((a) => a.id).sort() : undefined;
    return { ...facts_, ...(ais ? { ais } : {}) };
  };
  relayLink.accounts = async () => {
    const a = await accounts();
    return { claude: { set: a.claude.set }, github: { set: a.github.set, login: a.github.login }, bitbucket: { set: a.bitbucket.set, login: a.bitbucket.login } };
  };
  // Your phone opening the app (or coming back to it) checks open pull requests, at most every 15 seconds.
  let phoneChecked = 0;
  relayLink.onDeviceOnline = () => {
    if (Date.now() - phoneChecked < 15_000) return;
    phoneChecked = Date.now();
    void orch.refreshPrs().catch(() => undefined);
  };
  relayLink.onHook = (ev) => {
    // The routine's own token must come with it: its id alone starts nothing (fireWebhook checks they belong together).
    if (!ev.token) return;
    void orch.fireWebhook({ routineId: ev.routineId, token: ev.token, event: ev.event, body: ev.body }).catch((e) => {
      if (!(e instanceof HttpError && e.status === 404)) console.error('[webhook]', e);
    });
  };
  relayLink.onPrNudge = (nudge) => {
    void orch.handlePrNudge(nudge).catch((e) => console.error('[pr-nudge]', e));
  };
  relayLink.onGitHubAppChange = () => {
    orch.reschedulePrs();
  };
  orch.isWebhookCovered = (owner, repo) => relayLink.isRepoCoveredByWebhook(owner, repo);
  // Tasks get computer_ tools when their project uses a sandbox, here or on a paired remote server.
  orch.computerFor = async (p, task) => {
    const [kind, a] = (p.computer || '').split(':');
    const actor = { projectId: p.id, ...(task ? { taskId: task.id } : {}), label: p.name };
    if (kind === 'local') {
      const s = (await sandboxes.list()).find((x) => x.id === a);
      if (s?.state === 'offline') {
        const d = await sandboxes.docker();
        if (!d.canOpen || !sandboxes.autoStartDocker()) {
          const why = s.step || 'offline';
          return { label: s.name, key: p.computer, act: async () => { throw new Error(`${s.name} is offline: ${why}. Ask the user to open it, then try again.`); } };
        }
      }
      return s
        ? {
            label: s.name,
            key: p.computer,
            shell: s.shell,
            viewport: s.viewport,
            localhostBridge: s.attached ? s.localhostBridge : !!s.localhostBridge,
            act: (x) => sandboxes.act(a, x, actor),
          }
        : null;
    }
    if (kind === 'mac') {
      if (!myBrowserOn()) return null;
      // Ego mode: no Surfers screen and no separate Ego instance, so the CLI can only reach your everyday Ego Lite.
      if (egoToolsOn()) return { label: 'Ego Lite', key: p.computer, myBrowser: true, egoTools: true, crew: p.name, act: async () => { throw new Error("Use Ego Lite's own ego-browser command line in this mode."); } };
      return { label: 'My browser', key: p.computer, myBrowser: true, act: (x) => macBrowser.act(x), currentUrl: () => macBrowser.currentUrl() };
    }
    if (kind === 'remote') {
      const s = remoteSandboxes.list().find((x) => x.id === a);
      if (!s) return null;
      if (s.state !== 'running') {
        const why = s.step || s.state;
        return { label: s.name, key: p.computer, act: async () => { throw new Error(`${s.name} is offline (${why}). Ask the user to check surfers-node on that server.`); } };
      }
      return {
        label: s.name,
        key: p.computer,
        os: /win/i.test(s.imageName || '') ? 'windows' : 'linux',
        shell: s.shell,
        viewport: s.viewport,
        act: (x) => remoteSandboxes.act(a, x, actor),
      };
    }
    return null;
  };
  async function computers(): Promise<ComputersView> {
    const [docker, local] = await Promise.all([sandboxes.docker(), sandboxes.list()]);
    const mac = myBrowserOn() ? await macBrowser.view() : undefined;
    // Ego mode: the browser is your everyday Ego Lite, ready whenever it's installed; Surfers' own profile isn't used.
    if (mac && egoToolsOn()) Object.assign(mac, { egoTools: true, state: 'running', signedIn: false });
    return { docker, wakingDocker: sandboxes.isWakingDocker(), local, remote: remoteSandboxes.list(), relaySignedIn: relayLink.signedInReady(), ...(mac ? { mac } : {}) };
  }
  // The window's key. The background server makes a new one each time it starts, and everyone who may have it reads it
  // from runtime.json (the Mac app's shell loads the window again after a swap). So one that got out stops working at
  // the next update, and an older build that still hands its own over (SURFERS_TOKEN) isn't listened to.
  const token = opts.token || (persistentDaemon ? '' : startToken) || crypto.randomBytes(24).toString('hex');
  const uiDir = path.join(here, '..', 'ui');

  const clients = new Set<http.ServerResponse>();
  /** Tells every open window, and your devices connected through the relay, that something changed. */
  function tell(what: 'changed' | 'computers' | 'relay' | 'agents' | 'accounts' | 'remote-accounts' | `data:${string}`) {
    for (const c of clients) if (!c.writableEnded) c.write(`data: ${what}\n\n`);
    // Accounts stay on the Mac (the phone reads only its few fields through the relay's own accounts call).
    if (what !== 'relay' && what !== 'accounts' && what !== 'remote-accounts') relayLink.event(what);
    if (what === 'agents') void relayLink.report();
  }
  accountsChanged = () => tell('accounts');
  orch.onDataChanged = (projectId) => tell(`data:${projectId}`);
  // A reply being written (M06): to the Mac's own windows, connected desktop viewers, and a phone that has its chat open.
  relayLink.liveNow = () => orch.live.now();
  orch.onLive = (ev) => {
    const line = `data: live ${JSON.stringify(ev)}\n\n`;
    for (const c of clients) if (!c.writableEnded) c.write(line);
    relayLink.pushLive(ev);
  };
  const summaryOfState = (): RemoteAccountSummary => {
    let working = 0;
    let needs = 0;
    let ready = 0;
    let unread = 0;
    const now = Date.now();
    for (const t of store.data.tasks) {
      if (t.status === 'working') working++;
      else if (needsNow(t, now)) needs++;
      else if (t.status === 'ready') ready++;
    }
    for (const p of store.data.projects) {
      if (p.leadBusy) working++;
      if (p.unread) unread++;
    }
    for (const m of store.data.messages) {
      if ((m.role === 'form' && m.form?.status === 'open') || m.blocked) needs++;
    }
    return { working, needs, ready, unread };
  };
  remoteAccounts.counts = () => facts();
  remoteAccounts.excludeDeviceId = () => relayLink.view().devices.find((d) => d.me)?.id;
  remoteAccounts.onChange = () => tell('remote-accounts');
  // Something changed on the other computer: windows that keep a copy of that account catch up when they get to it.
  const farChanged = new Map<string, NodeJS.Timeout>();
  remoteAccounts.onNews = (id) => {
    if (farChanged.has(id) || !clients.size) return;
    farChanged.set(
      id,
      setTimeout(() => {
        farChanged.delete(id);
        for (const c of clients) if (!c.writableEnded) c.write(`data: remote-changed ${id}\n\n`);
      }, FAR_NEWS_MS),
    );
  };
  // A comment line now and then, so an open event stream isn't dropped as idle.
  const heartbeat = setInterval(() => {
    for (const c of clients) if (!c.writableEnded) c.write(': ping\n\n');
    for (const c of shellClients) if (!c.writableEnded) c.write(': ping\n\n');
  }, 20_000);
  let pending: NodeJS.Timeout | null = null;
  // The Mac app reads "Badge: <n>" and puts it on the Dock icon: the number of things that need you.
  // It waits a moment, so a question answered right away never blinks on the Dock.
  let badge = -1;
  let dockTimer: NodeJS.Timeout | null = null;
  const tellDock = () => {
    if (dockTimer) clearTimeout(dockTimer);
    dockTimer = setTimeout(() => {
      dockTimer = null;
      const n = notifier.badge;
      if (n !== badge && hasShell()) emitShell(`Badge: ${n}`);
      badge = n;
    }, 1500);
  };

  // Notifications (notify.ts): on the Mac through the app's shell ("Notify: {json}" and "Unnotify: [ids]"),
  // and pushed to your iPhone, sealed, through the relay (phone-push.ts) while you're away from the Mac.
  const push = new RelayPush(relayLink);
  const notifier = new Notifier(
    {
      show: (n) => hasShell() && emitShell('Notify: ' + JSON.stringify(n)),
      hide: (ids) => hasShell() && emitShell('Unnotify: ' + JSON.stringify(ids)),
      badge: () => tellDock(),
      ...opts.notify,
      push,
      away: opts.away || (() => awayFromMac()),
    },
    opts.notifyGroupMs,
  );
  notifier.check(store.data);
  // Work your phone shows on its Lock Screen, moved along through the relay.
  const liveWork = new LiveWork({
    data: () => store.data,
    send: (to, p) => relayLink.workTo(to, p),
    asks: (chat, since) => notifier.waits(chat, since),
    file: path.join(dataDir, 'live-work.json'),
  });
  relayLink.work = liveWork;
  const deviceNews = new DeviceNews(
    (n) => hasShell() && emitShell('Notify: ' + JSON.stringify(n)),
    (ids) => hasShell() && emitShell('Unnotify: ' + JSON.stringify(ids)),
  );
  relayLink.onChange = () => {
    deviceNews.check(relayLink.view().devices);
    tell('relay');
    tell('computers');
    void notifier.pushWhenAway();
  };
  /** A button on a Mac notification, passed on by the app's shell. Open asks the window to show that chat. */
  const notifyAction = (a: NoteAction) =>
    noteAction(a, {
      answer: (taskId, askId, answer) => orch.answer(taskId, askId, answer),
      merge: (taskId) => orch.mergeFromNote(taskId),
      open: (projectId, taskId) => {
        const line = `data: open ${JSON.stringify({ projectId, taskId })}\n\n`;
        for (const c of clients) if (!c.writableEnded) c.write(line);
      },
    });

  const buildId = opts.buildId ?? readBuildId(path.join(here, '..'));
  let closeApp: () => Promise<void> = async () => undefined;
  let listenPort = opts.port ?? chosenPort();
  // Sandbox screens and pages load from their own address, which only the app's window may frame (frame-server.ts).
  // In dev the window comes from Vite.
  const devWindow = process.env.SURFERS_UI_URL ? [new URL(process.env.SURFERS_UI_URL).origin] : [];
  const frames = new FrameServer(sandboxes, () => [`http://127.0.0.1:${listenPort}`, `http://localhost:${listenPort}`, ...devWindow]);
  orch.streamPage = () => frames.stream();
  const daemon = new DaemonController(buildId, persistentDaemon, {
    activeCount: () => orch.activeWork().count,
    onState: (state) => {
      store.data.daemon = state;
      updates.refresh();
      store.changed();
    },
    onSwap: async (target, { force }) => {
      if (opts.onSwap) {
        await opts.onSwap(target, { force });
        return;
      }
      // Forced: what it cuts off. Not forced: a command waiting for your OK, which is asked again.
      noteRestart('swap');
      emitShell('Swap: ' + JSON.stringify({ port: listenPort, buildId: target.buildId }));
      for (const c of clients) if (!c.writableEnded) c.write('data: swapping\n\n');
      await new Promise((r) => setTimeout(r, 150));
      await closeApp();
      const logDir = daemonLogDir(dataDir);
      let logFd: number | 'ignore' = 'ignore';
      try {
        fs.mkdirSync(logDir, { recursive: true });
        logFd = fs.openSync(path.join(logDir, 'sidecar.log'), 'a', 0o600);
      } catch {}
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.SURFERS_PARENT_PIPE;
      delete env.AO_PARENT_PIPE;
      env.SURFERS_DAEMON = '1';
      env.SURFERS_PORT = String(listenPort);
      env.SURFERS_BUILD_ID = target.buildId;
      if (target.version) env.SURFERS_APP_VERSION = target.version;
      if (homeApp()) env.SURFERS_HOME_APP = homeApp();
      if (process.platform === 'darwin') env.SURFERS_LOG_DIR = logDir;
      const child = spawn(target.nodePath, [target.serverPath], {
        cwd: dataDir,
        env,
        detached: true,
        stdio: ['ignore', logFd, logFd],
      });
      child.unref();
      if (typeof logFd === 'number') {
        try { fs.closeSync(logFd); } catch {}
      }
      process.exit(0);
    },
  });
  orch.isDraining = () => daemon.isDraining() || appUpdates.waiting;
  if (buildId || persistentDaemon) store.data.daemon = daemon.getState();

  relayLink.summarySupplier = summaryOfState;
  store.onChange(() => {
    daemon.checkDrain();
    appUpdates.worked();
    if (store.data.updateCard?.icon === 'surfers') updates.refresh();
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      tell('changed');
      notifier.check(store.data);
      liveWork.check();
      if (relayLink.hasViewers()) relayLink.pushSummary(summaryOfState());
    }, 60);
  });

  async function accounts(): Promise<AccountsView> {
    // Independent parts side by side; GitHub from the last known login (refreshed in the background).
    const [bb, bbu, cl, who, openaiView, imageMakers] = await Promise.all([
      secrets.get('bitbucket'),
      secrets.get('bitbucket-user'),
      secrets.get('claude'),
      fakeSignIn?.login ?? ghLoginNow(),
      openai.view(),
      makers.summary(),
    ]);
    return {
      github: { set: !!who, login: who, gh: !!fakeSignIn || (!!orch.gh && ('gh' in opts || !!ghPath())) },
      openai: openaiView,
      imageMakers,
      bitbucket: { set: !!(bb && bbu), login: logins.bitbucket || bbu },
      claude: { set: !!cl, via: store.data.settings?.claudeVia || 'api-key' },
      // A Mac asks with its own dialog; on Windows the app's window shows Windows' picker (not the browser version).
      canPickFolder: process.platform === 'darwin' || (isWin && process.env.SURFERS_PARENT_PIPE === '1'),
      engine: engine.kind,
      inApp: hasShell(),
      systemNotifications,
      setup: engine.kind !== 'fake' || process.env.SURFERS_SETUP === '1',
      devTools: recorder.built,
      images: imagesOn(),
    };
  }

  const dev = () => {
    if (!recorder.built) throw new HttpError(404, 'Not found');
    return recorder;
  };

  let ownOrigin = '';
  const routes: [string, RegExp, (m: RegExpMatchArray, body: any, url: URL) => Promise<unknown>][] = [
    ['GET', /^\/api\/state$/, async () => (runChores(3000), store.data)],
    ['GET', /^\/api\/state\/delta$/, async (_m, _b, url) => stateDelta.response(store.data, store.seq, url.searchParams.get('since'), () => store.takeDirty())],
    // The Mac window: a full copy first (or whenever its cursor is unknown), then only what changed. docs/decisions.md
    [
      'GET',
      /^\/api\/state\/window$/,
      async (_m, _b, url) => {
        // A window that just opened asks for a small copy first (each chat's newest messages) and draws that, then
        // asks for everything: with a long history the whole state takes a second to send and read.
        const recent = Number(url.searchParams.get('recent'));
        // The same from another computer of yours, where it all crosses the internet: only what the first screen needs.
        if (url.searchParams.get('first') && !url.searchParams.get('since')) {
          if (store.data.messages.length > FIRST_FROM) return { full: true, cursor: '', partial: true, state: firstState(store.data) };
          return windowDelta.response(store.data, store.seq, null, () => store.takeDirty('window'));
        }
        if (recent > 0 && !url.searchParams.get('since') && store.data.messages.length > recent * 4) return { full: true, cursor: '', partial: true, state: recentState(store.data, recent) };
        const out = windowDelta.response(store.data, store.seq, url.searchParams.get('since'), () => store.takeDirty('window'));
        if (out.full) runChores(3000);
        return out;
      },
    ],
    ['GET', /^\/api\/accounts$/, async () => accounts()],
    // Settings, Usage: tokens of the last few days by AI, crew member and task (shared/usage-spend.ts).
    ['GET', /^\/api\/usage\/spend$/, async (_m, _b, url) => usageSpend(orch.usageLog.rows(), store.data, Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 7)))],
    // First-run setup (shared/setup.ts): git repos you worked on lately, and where setup stands on this Mac.
    ['GET', /^\/api\/setup\/repos$/, async () => recentRepos(process.env.SURFERS_SETUP_HOME || os.homedir())],
    [
      'PUT',
      /^\/api\/setup$/,
      async (_m, b) => {
        const was = store.data.settings?.setup || {};
        const at = Date.now();
        const next: SetupState = { ...was };
        if (b?.shown && !was.shownAt) next.shownAt = at;
        if (b?.done && !was.doneAt) next.doneAt = at;
        if (b?.hidden) next.hiddenAt = at;
        if (typeof b?.skip === 'string' && (SETUP_ITEMS as readonly string[]).includes(b.skip)) next.skipped = [...new Set([...(was.skipped || []), b.skip as SetupItemId])];
        store.data.settings = { ...store.data.settings, setup: next };
        store.changed();
        return next;
      },
    ],

    [
      'POST',
      /^\/api\/accounts$/,
      async (_m, b) => {
        const value = String(b.value || '').trim();
        if (!value) throw new HttpError(400, 'Paste the token first');
        if (b.name === 'claude') {
          if (!/^sk-ant-/.test(value)) throw new HttpError(400, 'That does not look like a Claude API key. It starts with sk-ant-.');
          await secrets.set('claude', value);
          if (agents.lostSignIn('claude') === 'key') agents.clearLost('claude');
          void agents.one('claude').catch(() => undefined);
        } else if (b.name === 'openai') {
          await openai.saveKey(value).catch((e) => Promise.reject(new HttpError(400, e.message)));
          if (agents.lostSignIn('codex') === 'key') agents.clearLost('codex');
          void agents.one('codex').catch(() => undefined);
        } else if (b.name === 'openrouter' || b.name === 'opencode') {
          if (b.name === 'openrouter') await checkOpenrouterKey(value, fakeMode ? undefined : fx).catch((e) => Promise.reject(new HttpError(400, (e as Error).message)));
          else if (!/^[\w.-]{20,}$/.test(value)) throw new HttpError(400, 'That doesn’t look like an OpenCode Console key.');
          await secrets.set(b.name, value);
          if (agents.lostSignIn(b.name) === 'key') agents.clearLost(b.name);
          // Both run on the app's own OpenCode: a key with nothing to run it on starts the download.
          if (!installs.ownOpencode() && !(fakeMode && installs.fakeInstalled('opencode'))) void agents.install(b.name).catch(() => undefined);
          void agents.one(b.name).catch(() => undefined);
          tell('agents');
        } else if (b.name === 'xai' || b.name === 'gemini') {
          await checkAgentKey(b.name, value, fakeMode ? undefined : fx);
          await secrets.set(b.name, value);
          // A new key for an AI that refused its old one: the card turns into Try again.
          for (const a of b.name === 'xai' ? (['grok'] as const) : (['gemini', 'antigravity'] as const)) if (agents.lostSignIn(a) === 'key') agents.clearLost(a);
          if (b.name === 'xai') void agents.one('grok').catch(() => undefined);
          else {
            void agents.one('gemini').catch(() => undefined);
            void agents.one('antigravity').catch(() => undefined);
          }
          tell('agents');
        } else if (b.name === 'bitbucket') {
          const user = String(b.user || '').trim();
          if (!user) throw new HttpError(400, 'Add your Bitbucket email or username');
          try {
            logins.bitbucket = await new Bitbucket(user, value, fx).whoami();
          } catch (e) {
            throw new HttpError(400, 'Bitbucket did not accept that: ' + (e as Error).message);
          }
          await secrets.set('bitbucket-user', user);
          await secrets.set('bitbucket', value);
        } else throw new HttpError(400, 'Unknown account');
        return accounts();
      },
    ],
    // GitHub sign-in signs in the gh CLI (gh auth login --web): POST starts it, GET reports progress, DELETE cancels it.
    // Starting sign-in also copies the code to the clipboard (macOS) and opens GitHub's page in the default browser.
    [
      'POST',
      /^\/api\/accounts\/github\/device$/,
      async () => {
        const st = await githubSignIn.start().catch((e) => Promise.reject(new HttpError(400, e.message)));
        if (st.status !== 'waiting' || engine.kind === 'fake') return { ...st, copied: false };
        const copied = await copyToClipboard(st.userCode);
        if (/^https:\/\/github\.com\//.test(st.verificationUri)) openPage(st.verificationUri);
        return { ...st, copied };
      },
    ],
    [
      'GET',
      /^\/api\/accounts\/github\/device$/,
      async () => {
        return githubSignIn.state();
      },
    ],
    // The Mac app's web view does not open new windows, so the server opens GitHub's page in the default browser.
    [
      'POST',
      /^\/api\/accounts\/github\/open$/,
      async () => {
        const st = githubSignIn.state();
        if (st.status !== 'waiting' || !/^https:\/\/github\.com\//.test(st.verificationUri)) throw new HttpError(400, 'No sign-in in progress');
        if (engine.kind !== 'fake') openPage(st.verificationUri);
        return { ok: true };
      },
    ],
    // How Claude is paid for: your API key, or your own Claude Code sign-in (Pro or Max plan).
    [
      'POST',
      /^\/api\/accounts\/claude\/via$/,
      async (_m, b) => {
        if (b.via !== 'api-key' && b.via !== 'claude-code') throw new HttpError(400, 'Pick API key or Claude Code');
        // Picking another way to pay isn't a sign-in that expired.
        if (store.data.settings?.claudeVia !== b.via) agents.signedOut('claude');
        store.data.settings = { ...store.data.settings, claudeVia: b.via };
        store.changed();
        ccStatus = null;
        void agents.one('claude').catch(() => undefined);
        void usage.refresh('claude', true);
        return accounts();
      },
    ],
    // Your installed Claude Code: found or not, and signed in or not. Never its token.
    ['GET', /^\/api\/accounts\/claude-code$/, async () => (engine.kind === 'fake' ? fakeClaudeCode() : { ...(await claudeCodeStatus()), appCopy: !!claudeForSdk.ownPath() })],
    // The Mac app's own update: Update (Ask) or Restart now (Download first), Later, Check now, and the "Updated" note seen.
    ['POST', /^\/api\/app-update\/install$/, async (_m, b) => {
      if (!fakeAppUpdate && !pipeShell && !shellClients.size) throw new HttpError(409, `Open Surfers on your ${isWin ? 'PC' : 'Mac'} to update it.`);
      return appUpdates.install(b?.anyway === true);
    }],
    ['POST', /^\/api\/app-update\/cancel$/, async () => (appUpdates.cancel(), appUpdates.state)],
    ['POST', /^\/api\/app-update\/later$/, async (_m, b) => (appUpdates.later(typeof b?.version === 'string' ? b.version : undefined), appUpdates.state)],
    ['POST', /^\/api\/app-update\/check$/, async () => (appUpdates.check(true), appUpdates.state)],
    ['POST', /^\/api\/app-update\/seen$/, async () => (appUpdates.seen(), appUpdates.state)],
    // The update card's buttons (updates.ts), from any window or the phone. install takes a tool's id from Settings.
    ['POST', /^\/api\/updates\/install$/, async (_m, b) => {
      const c = store.data.updateCard;
      // Restarting Surfers takes its window: with only the background server running there's nothing to restart.
      if (!b?.id && c?.icon === 'surfers' && !fakeAppUpdate && !pipeShell && !shellClients.size) throw new HttpError(409, `Open Surfers on your ${isWin ? 'PC' : 'Mac'} to update it.`);
      const r = updates.install(isUpdateTool(b?.id) ? b.id : undefined, b?.anyway === true);
      if (!r.ok) throw new HttpError(409, r.error || 'There’s nothing to update any more.');
      return r;
    }],
    ['POST', /^\/api\/updates\/later$/, async () => (updates.later(), { ok: true })],
    ['POST', /^\/api\/updates\/undo-later$/, async () => (updates.undoLater(), { ok: true })],
    ['POST', /^\/api\/updates\/close$/, async () => (updates.close(), { ok: true })],
    ['POST', /^\/api\/updates\/check$/, async (_m, b) => (await updates.check(isUpdateTool(b?.id) ? [b.id] : undefined), updates.state)],
    // Back to the version before this one, and trying a version again that was held back (Codex).
    ['POST', /^\/api\/updates\/(back|again)$/, async (m, b) => {
      const r = isUpdateTool(b?.id) ? await (m[1] === 'back' ? updates.back(b.id) : updates.again(b.id)) : { ok: false };
      if (!r.ok) throw new HttpError(409, 'That version isn’t there any more, or an update is going on.');
      return r;
    }],
    // Sign-in happens in Claude Code's own flow, in Terminal: the app only opens it.
    [
      'POST',
      /^\/api\/accounts\/claude-code\/sign-in$/,
      async () => {
        if (engine.kind === 'fake') return { opened: false };
        const bin = await findClaude();
        if (!bin) throw new HttpError(400, `Claude Code isn't installed on this ${MAC} yet.`);
        if (process.platform !== 'darwin' && !isWin) throw new HttpError(400, `Run "${bin} auth login" in a terminal, then check again.`);
        await openInTerminal(dataDir, [bin, 'auth', 'login', '--claudeai']);
        return { opened: true };
      },
    ],
    [
      'POST',
      /^\/api\/accounts\/claude-code\/install$/,
      async () => {
        // Anthropic's installer, in the background; the Connect sheet shows progress from Claude's row.
        ccStatus = null;
        claudeForSdk.forget();
        await agents.install('claude', { program: true });
        return { ok: true };
      },
    ],
    ['DELETE', /^\/api\/accounts\/github\/device$/, async () => (githubSignIn.cancel(), { status: 'idle' })],
    // OpenAI with your ChatGPT plan: POST downloads Codex if needed and starts its sign-in (it opens
    // OpenAI's page in your browser); GET /api/accounts reports progress; DELETE cancels or signs out.
    [
      'POST',
      /^\/api\/accounts\/openai\/chatgpt$/,
      async () => {
        void openai.startSignIn().catch(() => undefined);
        return accounts();
      },
    ],
    [
      'POST',
      /^\/api\/accounts\/openai\/open$/,
      async () => {
        const url = openai.signInUrl();
        if (!url || !/^https:\/\/[\w.-]*(openai|chatgpt)\.com\//.test(url)) throw new HttpError(400, 'No sign-in in progress');
        if (engine.kind !== 'fake') openPage(url);
        return { ok: true };
      },
    ],
    [
      'DELETE',
      /^\/api\/accounts\/openai\/chatgpt$/,
      async () => {
        if (openai.signingIn) openai.cancelSignIn();
        else {
          agents.signedOut('codex');
          await openai.signOut();
          void agents.one('codex').catch(() => undefined);
          void usage.refresh('codex', true);
        }
        return accounts();
      },
    ],
    [
      'DELETE',
      /^\/api\/accounts\/(claude|bitbucket|openai|xai|gemini|openrouter|opencode)$/,
      async (m) => {
        await secrets.remove(m[1] as 'claude');
        if (m[1] === 'openrouter' || m[1] === 'opencode') {
          void agents.one(m[1]).catch(() => undefined);
          if (m[1] === 'openrouter') void usage.refresh('openrouter', true);
          tell('agents');
        }
        if (m[1] === 'bitbucket') await secrets.remove('bitbucket-user');
        delete logins[m[1] as 'bitbucket'];
        if (m[1] === 'claude') void agents.one('claude').catch(() => undefined);
        else if (m[1] === 'openai') void agents.one('codex').catch(() => undefined);
        else if (m[1] === 'xai') void agents.one('grok').catch(() => undefined);
        else if (m[1] === 'gemini') {
          void agents.one('gemini').catch(() => undefined);
          void agents.one('antigravity').catch(() => undefined);
        }
        return accounts();
      },
    ],
    // Main agents: who can do the work, and which models each offers. Sign-ins happen in each agent's own program.
    [
      'GET',
      /^\/api\/agents$/,
      async () => {
        const v = await agents.view();
        // Settings > AI is open: fresh plan numbers too (at most once a minute).
        void usage.refreshAll();
        // Connected agents are asked for their models in the background (MainAgents.one); onModels tells the UI.
        return v;
      },
    ],
    [
      'POST',
      /^\/api\/agents\/default$/,
      async (_m, b) => {
        if (!isAgent(b.agent)) throw new HttpError(400, 'Unknown agent');
        agents.setDefault(b.agent);
        return agents.view();
      },
    ],
    [
      'POST',
      /^\/api\/agents\/(claude|codex|grok|gemini|antigravity|opencode|openrouter|custom)\/install$/,
      async (m, b) => {
        if (m[1] === 'claude') {
          ccStatus = null;
          claudeForSdk.forget();
        }
        await agents.install(m[1] as 'grok', { program: b?.program === true, upgrade: b?.upgrade === true }).catch((e) => Promise.reject(e instanceof HttpError ? e : new HttpError(400, (e as Error).message)));
        return agents.view();
      },
    ],
    // Sign in again, from the chat's card, the model picker, Settings or the phone: straight into the AI's own
    // sign-in (Claude Code's in Terminal, ChatGPT's and Google's in the browser), no Connect sheet in between.
    [
      'POST',
      /^\/api\/agents\/(claude|codex|grok|gemini|antigravity|openrouter)\/sign-in-again$/,
      async (m) => {
        if (m[1] === 'claude') ccStatus = null;
        await agents.signInAgain(m[1] as 'claude').catch((e) => Promise.reject(e instanceof HttpError ? e : new HttpError(400, (e as Error).message)));
        return agents.view();
      },
    ],
    [
      'POST',
      /^\/api\/agents\/(codex|grok|antigravity|opencode|openrouter)\/sign-in$/,
      async (m) => {
        await agents.signIn(m[1] as 'grok').catch((e) => Promise.reject(e instanceof HttpError ? e : new HttpError(400, (e as Error).message)));
        return agents.view();
      },
    ],
    [
      'DELETE',
      /^\/api\/agents\/(claude|codex|grok|antigravity|openrouter)\/sign-in$/,
      async (m) => {
        // Cancel only: a sign-in that finished as you pressed it stays. Signing out is its own request, below.
        if (m[1] === 'codex') openai.cancelSignIn();
        else agents.cancelSignIn(m[1] as 'grok');
        return agents.view();
      },
    ],
    // Signs out of the plan in the AI's own program. Claude Code, Grok Build and Antigravity CLI share that sign-in
    // with the terminal; the app's Codex keeps its own.
    [
      'POST',
      /^\/api\/agents\/(claude|codex|grok|antigravity|opencode|openrouter)\/sign-out$/,
      async (m) => {
        const a = m[1] as 'claude';
        await agents.signOut(a).catch((e) => Promise.reject(e instanceof HttpError ? e : new HttpError(400, (e as Error).message)));
        if (isUsageAgent(a)) void usage.refresh(a, true);
        return agents.view();
      },
    ],
    [
      'POST',
      /^\/api\/agents\/(claude|codex|grok|gemini|antigravity|opencode|openrouter|custom)\/models$/,
      async (m, b) => {
        // { soon: true } from a model menu opening: ask only when the list is over a minute old, and don't wait.
        if (b?.soon) void agents.refreshModels(m[1] as 'grok', false, 60_000);
        else await agents.refreshModels(m[1] as 'grok', true);
        return agents.view();
      },
    ],
    // Your own API: Test an endpoint (its format and models), add one (its key goes in the Keychain), remove one.
    [
      'POST',
      /^\/api\/agents\/custom\/test$/,
      async (_m, b) => endpointCheck(b),
    ],
    [
      'POST',
      /^\/api\/agents\/custom\/endpoints$/,
      async (_m, b) => {
        const name = String(b?.name || '').trim().slice(0, 40);
        if (!name) throw new HttpError(400, 'Give it a name');
        const key = String(b?.key || '').trim();
        const c = await endpointCheck(b);
        const models = (Array.isArray(b?.models) && b.models.length ? (b.models as unknown[]).map((m) => String(m).trim()).filter(Boolean) : c.models).slice(0, 200);
        if (!models.length) throw new HttpError(400, 'It listed no models. Type the model names it offers.');
        const eps = agents.endpoints;
        const was = typeof b?.id === 'string' ? eps.find((e) => e.id === b.id) : undefined;
        const ep: ApiEndpoint = { id: was?.id || endpointId(name, eps.map((e) => e.id)), name, baseUrl: c.baseUrl, format: c.format, models };
        if (key) await secrets.set(endpointKey(ep.id), key);
        else if (was && !sameHost(was.baseUrl, ep.baseUrl)) await secrets.remove(endpointKey(ep.id));
        store.data.settings = { ...store.data.settings, apiEndpoints: was ? eps.map((e) => (e.id === ep.id ? ep : e)) : [...eps, ep] };
        store.changed();
        if (!installs.ownOpencode() && !(fakeMode && installs.fakeInstalled('opencode'))) void agents.install('custom').catch(() => undefined);
        orch.fitModels('custom');
        tell('agents');
        return agents.view();
      },
    ],
    [
      'DELETE',
      /^\/api\/agents\/custom\/endpoints\/([\w-]+)$/,
      async (m) => {
        const eps = agents.endpoints;
        if (!eps.some((e) => e.id === m[1])) throw new HttpError(404, 'No such endpoint');
        store.data.settings = { ...store.data.settings, apiEndpoints: eps.filter((e) => e.id !== m[1]) };
        store.changed();
        await secrets.remove(endpointKey(m[1]));
        orch.fitModels('custom');
        tell('agents');
        return agents.view();
      },
    ],
    ['GET', /^\/api\/folders$/, async (_m, _b, u) => listOrFail(u.searchParams.get('path') || '')],
    ['POST', /^\/api\/folders\/describe$/, async (_m, b) => describeFolder(String(b.path || '')).catch((e) => Promise.reject(new HttpError(400, e.message)))],
    [
      'POST',
      /^\/api\/folders\/pick$/,
      async () => {
        // Windows: the app's window opens Windows' own picker (the shell's "Pick:" line, answered on stdin).
        if (isWin && process.env.SURFERS_PARENT_PIPE === '1') {
          logOpen('a folder picker', '');
          const picked = await askShell('Pick', { title: 'Add a folder to this project' });
          if (!picked?.path) return { cancelled: true };
          return describeFolder(String(picked.path));
        }
        if (process.platform !== 'darwin') throw new HttpError(501, 'The folder picker needs the Surfers app. Type the path instead.');
        logOpen('a folder picker', '');
        const p = await new Promise<string>((resolve) =>
          execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Add a folder to this project")'], (err, out) => resolve(err ? '' : out.trim())),
        );
        if (!p) return { cancelled: true };
        return describeFolder(p);
      },
    ],
    [
      'POST',
      /^\/api\/open$/,
      async (_m, b) => {
        // The Mac window has no tabs, so links that would open a new tab go to the default browser.
        const link = String(b.url || '');
        if (!/^https?:\/\//.test(link)) throw new HttpError(400, 'Only web links can be opened');
        if (ownOrigin && isOwnServerUrl(link, ownOrigin)) throw new HttpError(400, 'That link points to Surfers itself');
        openPage(link);
        return { ok: true };
      },
    ],
    // MCP servers: the library in Settings. Secret values go to the Keychain and never come back out.
    ['GET', /^\/api\/mcp\/secrets$/, async () => mcp.secretsSet()],
    ['POST', /^\/api\/mcp$/, async (_m, b) => mcp.add(b)],
    ['POST', /^\/api\/mcp\/import$/, async (_m, b) => mcp.importJson(String(b.json || ''))],
    // Servers already set up in Claude Code, Codex, Grok Build or Gemini CLI.
    ['GET', /^\/api\/mcp\/found$/, async () => mcp.found()],
    ['POST', /^\/api\/mcp\/found$/, async (_m, b) => mcp.importFound(b.picks)],
    ['PATCH', /^\/api\/mcp\/([\w-]+)$/, async (m, b) => mcp.update(m[1], b)],
    ['DELETE', /^\/api\/mcp\/([\w-]+)$/, async (m) => mcp.remove(m[1])],
    // Another account of a server you added yourself. Gallery apps add theirs through the gallery.
    ['POST', /^\/api\/mcp\/([\w-]+)\/accounts$/, async (m, b) => mcp.addAccount(m[1], b)],
    ['POST', /^\/api\/mcp\/([\w-]+)\/check$/, async (m) => mcp.check(m[1])],
    // The gallery and browser sign-in.
    ['GET', /^\/api\/mcp-catalog$/, async () => mcp.catalog()],
    ['POST', /^\/api\/mcp-catalog\/grafana\/form$/, async (_m, b) => mcp.addGrafana({ url: b.url, token: b.token, username: b.username, password: b.password, orgId: b.orgId, ...accountPick(b), onByDefault: b.onByDefault === undefined ? undefined : !!b.onByDefault })],
    ['POST', /^\/api\/mcp-catalog\/([\w-]+)$/, async (m, b) => mcp.addFromCatalog(m[1], { ...accountPick(b), onByDefault: b.onByDefault === undefined ? undefined : !!b.onByDefault, site: typeof b.site === 'string' && b.site ? b.site : undefined })],
    ['POST', /^\/api\/mcp-google-client$/, async (_m, b) => mcp.setGoogleClient(String(b.clientId || ''), String(b.clientSecret || ''))],
    ['POST', /^\/api\/mcp\/([\w-]+)\/sign-in$/, async (m) => mcp.signIn(m[1])],
    ['POST', /^\/api\/mcp\/([\w-]+)\/sign-in\/cancel$/, async (m) => mcp.cancelSignIn(m[1])],
    ['POST', /^\/api\/mcp\/([\w-]+)\/sign-out$/, async (m) => mcp.signOut(m[1])],
    // Avatars: the 12 surfer cats, mix-and-match accessories and the app's own. Drawn as standard SVGs in each app.
    ['GET', /^\/api\/avatars$/, async () => ({ avatars: AVATARS, accessories: AVATAR_ACCESSORIES, app: APP_AVATAR })],
    ['POST', /^\/api\/projects$/, async (_m, b) => orch.createProject(b)],
    // The sidebar order, the owner's own: { ids }, listed ones first. Answers the projects in their new order.
    ['PUT', /^\/api\/projects\/order$/, async (_m, b) => ({ ids: orch.orderProjects(b.ids) })],
    ['PATCH', /^\/api\/projects\/([\w-]+)$/, async (m, b) => {
      const p = await orch.updateProject(m[1], b);
      void orch.checkWaiting();
      return p;
    }],
    // Workflows from Settings: steps a project's or bot's tasks follow. Running tasks keep their own copy.
    ['POST', /^\/api\/workflows$/, async (_m, b) => orch.workflows.create(b)],
    ['PATCH', /^\/api\/workflows\/([\w-]+)$/, async (m, b) => orch.workflows.update(m[1], b)],
    ['DELETE', /^\/api\/workflows\/([\w-]+)$/, async (m) => orch.workflows.remove(m[1])],
    // Routines: recurring scheduled work and event-driven Loops (GitHub events + webhooks).
    ['GET', /^\/api\/routines$/, async (_m, _b, url) => orch.routines.list(url.searchParams.get('projectId') || undefined)],
    ['POST', /^\/api\/routines$/, async (_m, b) => {
      const r = orch.routines.create(b as any);
      if (r.trigger?.kind === 'webhook') void relayLink.registerWebhook(r.id, r.trigger.token);
      return r;
    }],
    ['PATCH', /^\/api\/routines\/([\w-]+)$/, async (m, b) => {
      const r = orch.routines.update(m[1], b as any);
      if (r.trigger?.kind === 'webhook') void relayLink.registerWebhook(r.id, r.trigger.token);
      else void relayLink.deleteWebhook(r.id);
      return r;
    }],
    ['DELETE', /^\/api\/routines\/([\w-]+)$/, async (m) => {
      const out = orch.routines.remove(m[1]);
      void relayLink.deleteWebhook(m[1]);
      return out;
    }],
    ['POST', /^\/api\/routines\/([\w-]+)\/run$/, async (m) => orch.runRoutineNow(m[1])],
    ['PATCH', /^\/api\/routine-settings$/, async (_m, b) => orch.routines.updateSettings(b as any)],
    // The phone's one Settings switch: autofix on or off. Its own route, so the phone can't reach the other toggles.
    ['PATCH', /^\/api\/settings\/pr-autofix$/, async (_m, b) => {
      if (typeof b.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
      store.data.settings = { ...store.data.settings, prAutofix: b.on };
      store.changed();
      return { prAutofix: b.on };
    }],
    // App-wide settings toggles (e.g. auto-start Docker/OrbStack when a crew needs its computer).
    ['PATCH', /^\/api\/settings$/, async (_m, b) => {
      const next = { ...store.data.settings };
      if (typeof b.autoStartDocker === 'boolean') next.autoStartDocker = b.autoStartDocker;
      if (typeof b.prAutofix === 'boolean') next.prAutofix = b.prAutofix;
      if (typeof b.keepAwake === 'boolean') {
        next.keepAwake = b.keepAwake;
        keepAwake.set(b.keepAwake);
      }
      if (typeof b.myBrowser === 'boolean') next.myBrowser = b.myBrowser;
      const egoChanged = typeof b.myBrowserEgoTools === 'boolean' && b.myBrowserEgoTools !== !!next.myBrowserEgoTools;
      if (egoChanged) next.myBrowserEgoTools = b.myBrowserEgoTools as boolean;
      const switchBrowser = typeof b.myBrowserApp === 'string' && b.myBrowserApp !== next.myBrowserApp;
      if (switchBrowser) {
        if (!listBrowsers().some((x) => x.id === b.myBrowserApp)) throw new HttpError(400, 'That browser is not on this Mac');
        // The old one closes; the new one starts with its own profile next time crew use it.
        await macBrowser.stop().catch(() => undefined);
        next.myBrowserApp = b.myBrowserApp as string;
      }
      if (b.notify && typeof b.notify === 'object') {
        const n = { ...next.notify };
        for (const k of ['needs', 'ready', 'done'] as const) if (typeof b.notify[k] === 'boolean') n[k] = b.notify[k];
        next.notify = n;
      }
      const modeChanged = (b.appUpdates === 'auto' || b.appUpdates === 'ask' || b.appUpdates === 'download') && b.appUpdates !== next.appUpdates;
      if (modeChanged) next.appUpdates = b.appUpdates;
      const autoChanged = typeof b.toolUpdates === 'boolean' && b.toolUpdates !== next.toolUpdates;
      if (autoChanged) next.toolUpdates = b.toolUpdates;
      store.data.settings = next;
      store.changed();
      if (modeChanged) appUpdates.modeChanged();
      if (modeChanged || autoChanged) updates.refresh();
      if (autoChanged) void updates.auto();
      // Turning Ego mode on closes Surfers' own Ego Lite, so ego-browser can only reach your everyday one.
      if (egoChanged && b.myBrowserEgoTools) await macBrowser.stop().catch(() => undefined);
      if (switchBrowser || egoChanged) tell('computers');
      if (typeof b.myBrowser === 'boolean') {
        // Turning it off closes it and takes it away from crew; sign-ins stay in its profile until Forget.
        if (!b.myBrowser) {
          await macBrowser.stop().catch(() => undefined);
          for (const p of store.data.projects) if (p.computer === MY_BROWSER_KEY) await orch.updateProject(p.id, { computer: null });
        }
        tell('computers');
      }
      return next;
    }],
    // 1-step GitHub repo picker & clone from URL.
    ['GET', /^\/api\/github\/repos$/, async (_m, _b, url) => ({ repos: await listGitHubRepos(orch.gh, Number(url.searchParams.get('limit') || 40)) })],
    ['POST', /^\/api\/folders\/clone$/, async (_m, b) => {
      try {
        return await cloneRepo(String(b.url || ''), typeof b.dest === 'string' && b.dest.trim() ? b.dest : undefined);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }],
    // First-class Skills library (SKILL.md playbooks per crew and shared across all crew).
    ['GET', /^\/api\/projects\/([\w-]+)\/skills$/, async (m) => (store.project(m[1]), orch.skills.tree(m[1]))],
    ['POST', /^\/api\/projects\/([\w-]+)\/skills$/, async (m, b) => (store.project(m[1]), orch.skills.create(m[1], b))],
    ['PATCH', /^\/api\/skills\/([\w-]+)$/, async (m, b) => orch.skills.update(m[1], b)],
    ['DELETE', /^\/api\/skills\/([\w-]+)$/, async (m) => orch.skills.remove(m[1])],
    ['POST', /^\/api\/skills\/([\w-]+)\/seen$/, async (m) => (orch.skills.markSeen(m[1]), { ok: true })],
    // Surfers CLI & local MCP bridge info (for Settings > Apps & Tools).
    ['GET', /^\/api\/cli-bridge$/, async () => {
      const addr = server.address() as { port: number } | null;
      const p = addr?.port || chosenPort();
      const distDir = path.resolve(here, '..');
      return {
        port: p,
        dataDir,
        cliPath: path.join(distDir, 'cli', 'surfers-cli.js'),
        mcpPath: path.join(distDir, 'cli', 'surfers-mcp.js'),
        relayWebhookBase: relayLink.signedInReady() ? `${relayLink.relayUrl.replace(/\/+$/, '')}/v1/hook` : undefined,
        localWebhookBase: `http://127.0.0.1:${p}/api/hooks`,
      };
    }],
    // Try again on a message waiting for an AI (after a plan limit, say).
    ['POST', /^\/api\/projects\/([\w-]+)\/retry$/, async (m) => (orch.retryWaiting(m[1]), { ok: true })],
    // One-time tips you've seen, so neither the Mac nor the phone shows them again.
    ['POST', /^\/api\/tips$/, async (_m, b) => {
      const id = String(b.id || '');
      if (!/^[a-z-]{1,40}$/.test(id)) throw new HttpError(400, 'Unknown tip');
      const seen = new Set(store.data.settings?.tipsSeen || []);
      seen.add(id);
      store.data.settings = { ...store.data.settings, tipsSeen: [...seen] };
      store.changed();
      return { tipsSeen: [...seen] };
    }],
    ['POST', /^\/api\/projects\/([\w-]+)\/messages$/, async (m, b) => orch.sendLead(m[1], String(b.text || ''), b.attachments, { mode: sendMode(b.mode), idempotencyKey: typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined })],
    ['POST', /^\/api\/tasks\/([\w-]+)\/messages$/, async (m, b) => orch.sendTask(m[1], String(b.text || ''), undefined, b.attachments, { mode: sendMode(b.mode), idempotencyKey: typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined })],
    // Queued prompts: edit, cancel, promote to run now (interjecting if busy), or resume a paused queue.
    ['PATCH', /^\/api\/queued\/([\w-]+)$/, async (m, b) => orch.editQueued(m[1], String(b.text || ''))],
    ['DELETE', /^\/api\/queued\/([\w-]+)$/, async (m) => orch.cancelQueued(m[1])],
    ['POST', /^\/api\/queued\/([\w-]+)\/send-now$/, async (m) => orch.sendQueuedNow(m[1])],
    ['POST', /^\/api\/projects\/([\w-]+)\/queue\/resume$/, async (m) => orch.resumeQueue(m[1])],
    ['POST', /^\/api\/tasks\/([\w-]+)\/queue\/resume$/, async (m) => {
      const t = store.task(m[1]);
      return orch.resumeQueue(t.projectId, t.id);
    }],
    ['POST', /^\/api\/projects\/([\w-]+)\/queued$/, async (m, b) => orch.schedulePrompt({ projectId: m[1], text: String(b.text || ''), attachments: b.attachments, kind: b.kind, runAt: b.runAt, afterTaskId: b.afterTaskId })],
    ['POST', /^\/api\/tasks\/([\w-]+)\/queued$/, async (m, b) => {
      const t = store.task(m[1]);
      return orch.schedulePrompt({ projectId: t.projectId, taskId: t.id, text: String(b.text || ''), attachments: b.attachments, kind: b.kind, runAt: b.runAt, afterTaskId: b.afterTaskId });
    }],
    ['POST', /^\/api\/tasks\/([\w-]+)\/answer$/, async (m, b) => orch.answer(m[1], String(b.questionId || ''), String(b.answer || ''))],
    // Forms an agent asked with ask_form: keep your draft as you type, then send it.
    ['POST', /^\/api\/forms\/([\w-]+)\/draft$/, async (m, b) => orch.saveFormDraft(m[1], b.draft, b.step)],
    ['POST', /^\/api\/forms\/([\w-]+)\/answer$/, async (m, b) => orch.answerForm(m[1], b.draft)],
    ['PATCH', /^\/api\/tasks\/([\w-]+)$/, async (m, b) => orch.setTaskModel(m[1], b.model, b.effort, b.agent, b.handover)],
    // Try again on a task (aborts a stalled turn and retries, or retries after an error).
    ['POST', /^\/api\/tasks\/([\w-]+)\/retry$/, async (m) => (orch.retryTask(m[1]), { ok: true })],
    // Reply in thread / Move to a thread on a message in a bot's chat: the task working on it, new or already there.
    ['POST', /^\/api\/messages\/([\w-]+)\/thread$/, async (m) => orch.threadFrom(m[1])],
    // App-managed background jobs: inspect full tail log or stop a running job.
    ['GET', /^\/api\/jobs\/([\w-]+)\/log$/, async (m, _b, url) => orch.jobLog(m[1], Number(url.searchParams.get('lines') || 120), url.searchParams.get('full') === '1')],
    ['POST', /^\/api\/jobs\/([\w-]+)\/stop$/, async (m) => orch.jobs.stop(m[1])],
    // Right-click menus: stop, delete and "Show in Finder" for projects, bots and tasks.
    ['POST', /^\/api\/tasks\/([\w-]+)\/stop$/, async (m) => orch.stopTask(m[1])],
    // Task copies (git worktrees): bring in the base branch's newer changes, Project settings, Settings > Storage.
    ['POST', /^\/api\/tasks\/([\w-]+)\/update-base$/, async (m) => orch.updateFromBase(m[1])],
    ['GET', /^\/api\/projects\/([\w-]+)\/copy-settings$/, async (m) => orch.copySettings(m[1])],
    // Commits as: who the project's commits are by (Details, More). PUT takes { use, name?, email? }.
    ['GET', /^\/api\/projects\/([\w-]+)\/commit-as$/, async (m) => orch.commitAsView(m[1])],
    ['PUT', /^\/api\/projects\/([\w-]+)\/commit-as$/, async (m, b) => orch.setCommitAs(m[1], b)],
    ['GET', /^\/api\/copies$/, async (_m, _b, url) => orch.copies(url.searchParams.get('sizes') === '1')],
    ['POST', /^\/api\/copies\/remove$/, async (_m, b) => orch.removeLeftovers(Array.isArray(b.paths) ? b.paths.map(String) : [])],
    ['POST', /^\/api\/tasks\/([\w-]+)\/copy\/terminal$/, async (m, b) => openTerminal(orch.copyFolder(m[1], String(b.folder || '')))],
    ['POST', /^\/api\/tasks\/([\w-]+)\/copy\/editor$/, async (m, b) => openInVSCode(orch.copyFolder(m[1], String(b.folder || '')))],
    ['POST', /^\/api\/tasks\/([\w-]+)\/copy\/show$/, async (m, b) => showFolder(orch.copyFolder(m[1], String(b.folder || '')))],
    // A bot asked for a folder, an app, a computer or images: you give it (or say not now) on the card.
    ['POST', /^\/api\/access\/([\w-]+)$/, async (m, b) => orch.answerAccess(m[1], { give: b.give !== false, path: b.path ? String(b.path) : undefined, canChange: b.canChange === true, mcp: b.mcp ? String(b.mcp) : undefined, computer: b.computer ? String(b.computer) : undefined })],
    // Groups: a chat with several bots. Every message you post there starts a thread.
    ['POST', /^\/api\/groups$/, async (_m, b) => orch.createGroup(b)],
    ['PATCH', /^\/api\/groups\/([\w-]+)$/, async (m, b) => orch.updateGroup(m[1], b)],
    ['DELETE', /^\/api\/groups\/([\w-]+)$/, async (m, b) => orch.deleteGroup(m[1], {
      deleteCrew: Array.isArray(b.deleteCrew) ? b.deleteCrew.map(String) : undefined,
      keepHidden: b.keepHidden === true,
    })],
    ['GET', /^\/api\/pages\/writing\/([\w-]+)$/, async (m) => {
      const page = frames.soFar(m[1]);
      if (!page) throw new HttpError(404, 'This page is gone.');
      return page;
    }],
    ['POST', /^\/api\/groups\/([\w-]+)\/messages$/, async (m, b) => orch.postInGroup(m[1], String(b.text || ''), b.attachments, b.models, typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined)],
    ['POST', /^\/api\/groups\/([\w-]+)\/seen$/, async (m) => orch.seenGroup(m[1])],
    ['POST', /^\/api\/threads\/([\w-]+)\/messages$/, async (m, b) => orch.postInThread(m[1], String(b.text || ''), b.attachments, b.models, typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined)],
    ['POST', /^\/api\/threads\/([\w-]+)\/answer$/, async (m, b) => orch.answerThread(m[1], String(b.answer || ''))],
    ['POST', /^\/api\/threads\/([\w-]+)\/stop$/, async (m) => orch.stopThread(m[1])],
    ['POST', /^\/api\/threads\/([\w-]+)\/seen$/, async (m) => orch.seenThread(m[1])],
    ['POST', /^\/api\/threads\/([\w-]+)\/resolve$/, async (m) => orch.resolveThread(m[1])],
    // Unread badges: the window tells the server what you have looked at.
    ['POST', /^\/api\/projects\/([\w-]+)\/seen$/, async (m) => orch.seenProject(m[1])],
    ['POST', /^\/api\/(?:projects|groups)\/([\w-]+)\/unread$/, async (m) => orch.markUnread(m[1])],
    ['POST', /^\/api\/messages\/([\w-]+)\/react$/, async (m, b) => orch.reactToMessage(m[1], String(b.emoji || ''))],
    ['POST', /^\/api\/tasks\/([\w-]+)\/seen$/, async (m) => orch.seenTask(m[1])],
    ['DELETE', /^\/api\/tasks\/([\w-]+)$/, async (m) => orch.deleteTask(m[1])],
    // An image an agent made: once more with the same prompt, show it in Finder, or copy it.
    ['POST', /^\/api\/images\/([\w-]+)\/retry$/, async (m) => orch.retryImage(m[1])],
    // Image makers: Settings > AI. GET reports install progress; the page polls while one runs.
    ['GET', /^\/api\/image-makers$/, async () => makers.view()],
    ['PATCH', /^\/api\/image-makers$/, async (_m, b) => (bad(() => makers.setDefault(b.default || null)), makers.view())],
    ['GET', /^\/api\/image-models\/search$/, async (_m, _b, url) => {
      try {
        return { hub: await localModels.search(url.searchParams.get('q') || '') };
      } catch (e) {
        return { hub: [], error: (e as Error).message };
      }
    }],
    ['POST', /^\/api\/image-models\/([\w-]+)\/install$/, async (m, b) => (bad(() => localModels.install(m[1], String(b.variant || ''), b.accept === true, makers.mac().freeBytes)), makers.view())],
    ['POST', /^\/api\/image-models\/([\w-]+)\/pause$/, async (m) => (localModels.pause(m[1]), makers.view())],
    ['POST', /^\/api\/image-models\/([\w-]+)\/test$/, async (m) => {
      await localModels.test(m[1]).catch((e) => Promise.reject(new HttpError(400, e.message)));
      return makers.view();
    }],
    ['POST', /^\/api\/image-models\/([\w-]+)\/reveal$/, async (m) => (bad(() => localModels.model(m[1])), showFolder(localModels.weightsDir(m[1])))],
    ['DELETE', /^\/api\/image-models\/([\w-]+)$/, async (m) => {
      bad(() => localModels.model(m[1]));
      await localModels.remove(m[1]);
      makers.forget('local:' + m[1]);
      return makers.view();
    }],
    ['POST', /^\/api\/image-servers$/, async (_m, b) => (bad(() => makers.addServer(b)), makers.view())],
    ['DELETE', /^\/api\/image-servers\/([\w-]+)$/, async (m) => (makers.removeServer(m[1]), makers.view())],
    // An artifact in the chat: open the kept copy in the Mac's own app (a browser, for a page), or show it in Finder.
    // A PDF on a Mac opens in Preview by name (the Open in Preview button), whatever app the Mac has for PDFs.
    ['POST', /^\/api\/artifacts\/([\w-]+)\/open$/, async (m, b) => (b.app === 'preview' ? openInPreview(orch.artifactFile(m[1])) : showFolder(orch.artifactFile(m[1])))],
    ['POST', /^\/api\/artifacts\/([\w-]+)\/reveal$/, async (m) => revealFile(orch.artifactFile(m[1]))],
    ['POST', /^\/api\/images\/([\w-]+)\/reveal$/, async (m) => revealFile(orch.imageFile(m[1]))],
    // You are dragging a file out of a chat: the app's window carries the file itself (src-tauri/src/drag_out.rs).
    ['POST', /^\/api\/projects\/([\w-]+)\/files\/([\w-]+)\/drag$/, async (m, b) => {
      const file = orch.files.fileOf(m[1], m[2], String(b.name || ''));
      if (hasShell()) emitShell('Drag: ' + JSON.stringify({ path: file }));
      return { ok: true };
    }],
    ['POST', /^\/api\/images\/([\w-]+)\/copy$/, async (m) => ({ copied: await copyImage(orch.imageFile(m[1])) })],
    ['POST', /^\/api\/tasks\/([\w-]+)\/show$/, async (m) => showFolder(orch.folderToShow('task', m[1]))],
    ['POST', /^\/api\/projects\/([\w-]+)\/stop$/, async (m) => orch.stopProject(m[1])],
    // Export everything to Downloads, as JSON any tool can read.
    ['POST', /^\/api\/export$/, async () => ({ path: saveToDownloads(`Surfers export ${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(orch.exportAll(), null, 2)) })],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/export$/, async (m) => {
      const md = orch.memoryMarkdown(m[1]);
      return { path: saveToDownloads(`${fileNameAnywhere(md.name.replace(/[\\/:*?"<>|]/g, '-'))} memory.md`, md.text) };
    }],
    ['POST', /^\/api\/delete-everything$/, async (_m, b) => {
      if (b.confirm !== 'delete') throw new HttpError(400, 'Confirm first');
      const ids = store.data.projects.map((p) => p.id);
      await orch.deleteAll();
      for (const id of ids) await recorder.dropProject(id);
      return { ok: true };
    }],
    // Git folders you worked in lately, for New project.
    ['GET', /^\/api\/folders\/recent$/, async () => recentGitFolders(store.data.projects.flatMap((p) => p.folders.map((f) => f.path)))],
    ['DELETE', /^\/api\/projects\/([\w-]+)$/, async (m) => (await orch.deleteProject(m[1]), await recorder.dropProject(m[1]))],
    // Developer mode. Not in a public release build: every route answers 404 there.
    ['GET', /^\/api\/dev$/, async () => dev().view()],
    ['PATCH', /^\/api\/dev$/, async (_m, b) => dev().update(b)],
    ['DELETE', /^\/api\/dev\/recordings$/, async () => dev().dropAll()],
    ['POST', /^\/api\/dev\/show$/, async () => {
      const r = dev();
      fs.mkdirSync(r.dir, { recursive: true, mode: 0o700 });
      return showFolder(r.dir);
    }],
    ['GET', /^\/api\/dev\/recordings\/([\w-]+)\/(rec_[0-9a-f]+)$/, async (m) => ({ calls: await dev().read(m[1], m[2]) })],
    ['POST', /^\/api\/projects\/([\w-]+)\/show$/, async (m, b) => showFolder(orch.folderToShow('project', m[1], b.folder ? String(b.folder) : undefined))],
    ['GET', /^\/api\/tasks\/([\w-]+)\/review$/, async (m) => orch.review(m[1])],
    // The PR workspace (pr-workspace.tsx, docs/phone-api.md): changes straight from the task's copy, PR details from the host.
    ['GET', /^\/api\/tasks\/([\w-]+)\/changes$/, async (m) => orch.taskChanges(m[1])],
    ['GET', /^\/api\/tasks\/([\w-]+)\/changes\/file$/, async (m, _b, url) => orch.taskFileDiff(m[1], url.searchParams.get('folder') || '', url.searchParams.get('path') || '')],
    // Every file's diff in one go; max: the most text to send, for a phone away from home.
    ['GET', /^\/api\/tasks\/([\w-]+)\/changes\/diffs$/, async (m, _b, url) => orch.taskDiffs(m[1], url.searchParams.get('folder') || '', Number(url.searchParams.get('max')) || undefined)],
    ['GET', /^\/api\/prs\/([\w-]+)\/diffs$/, async (m, _b, url) => orch.prDiffs(m[1], Number(url.searchParams.get('max')) || undefined)],
    ['GET', /^\/api\/prs\/([\w-]+)\/changes$/, async (m) => orch.prChanges(m[1])],
    ['GET', /^\/api\/prs\/([\w-]+)\/file$/, async (m, _b, url) => orch.prFileDiff(m[1], url.searchParams.get('path') || '')],
    // What a pull request link in a chat shows when you point at it.
    ['GET', /^\/api\/pr-card$/, async (_m, _b, url) => orch.prCards.get(url.searchParams.get('url') || '')],
    ['GET', /^\/api\/prs\/([\w-]+)\/details$/, async (m, _b, url) => orch.prDetails(m[1], url.searchParams.get('fresh') === '1')],
    ['GET', /^\/api\/prs\/([\w-]+)\/checks$/, async (m) => orch.prChecks(m[1])],
    ['GET', /^\/api\/prs\/([\w-]+)\/checks\/(\d+)\/log$/, async (m) => orch.prCheckLog(m[1], Number(m[2]))],
    ['POST', /^\/api\/prs\/([\w-]+)\/checks\/(\d+)\/rerun$/, async (m) => orch.prRerun(m[1], Number(m[2]))],
    ['POST', /^\/api\/prs\/([\w-]+)\/auto-merge$/, async (m, b) => orch.enableAutoMerge(m[1], b?.method === 'merge' || b?.method === 'rebase' ? b.method : 'squash')],
    ['DELETE', /^\/api\/prs\/([\w-]+)\/auto-merge$/, async (m) => orch.disableAutoMerge(m[1])],
    // Autofix (docs/phone-api.md): { off: true|false } turns it off or on for one pull request; /fix is Fix checks, a try now with the logs.
    ['POST', /^\/api\/prs\/([\w-]+)\/autofix$/, async (m, b) => orch.setPrAutofix(m[1], b?.off === true)],
    ['POST', /^\/api\/prs\/([\w-]+)\/fix$/, async (m) => orch.fixPrNow(m[1])],
    ['POST', /^\/api\/prs\/([\w-]+)\/untrack$/, async (m) => orch.untrackPr(m[1])],
    ['POST', /^\/api\/tasks\/([\w-]+)\/merge$/, async (m) => orch.merge(m[1])],
    // Merge on a Ready notification: the same as merge_task (pull requests merged on their host, local repos here).
    ['POST', /^\/api\/tasks\/([\w-]+)\/merge-task$/, async (m) => ({ said: await orch.mergeFromNote(m[1]) })],
    ['POST', /^\/api\/tasks\/([\w-]+)\/open-pr$/, async (m) => orch.openPr(m[1])],
    ['POST', /^\/api\/tasks\/([\w-]+)\/send-back$/, async (m, b) => orch.sendBack(m[1], String(b.note || ''))],
    ['POST', /^\/api\/tasks\/([\w-]+)\/done$/, async (m) => orch.resolveTask(m[1])],
    ['POST', /^\/api\/tasks\/([\w-]+)\/files\/open$/, async (m, b) => showFolder(orch.taskFile(m[1], String(b.path || '')))],
    ['POST', /^\/api\/tasks\/([\w-]+)\/files\/reveal$/, async (m, b) => revealFile(orch.taskFile(m[1], String(b.path || '')))],
    // A local file or relative path link clicked inside a chat reply.
    ['GET', /^\/api\/chat-file\/info$/, async (_m, _b, url) => {
      const r = orch.chatFile({
        href: url.searchParams.get('href') || '',
        projectId: url.searchParams.get('projectId') || undefined,
        taskId: url.searchParams.get('taskId') || undefined,
        groupId: url.searchParams.get('groupId') || undefined,
      });
      return { path: r.displayPath, size: r.size };
    }],
    ['GET', /^\/api\/chat-file\/text$/, async (_m, _b, url) => {
      const r = orch.chatFile({
        href: url.searchParams.get('href') || '',
        projectId: url.searchParams.get('projectId') || undefined,
        taskId: url.searchParams.get('taskId') || undefined,
        groupId: url.searchParams.get('groupId') || undefined,
      });
      const out = readText(r.file);
      if (url.searchParams.get('colour') !== '1' || out.binary) return out;
      return { ...out, lines: safeColour(r.displayPath, out.text) };
    }],
    ['POST', /^\/api\/chat-file\/open$/, async (_m, b) => showFolder(orch.chatFile({
      href: String(b.href || ''),
      projectId: b.projectId ? String(b.projectId) : undefined,
      taskId: b.taskId ? String(b.taskId) : undefined,
      groupId: b.groupId ? String(b.groupId) : undefined,
    }).file)],
    ['POST', /^\/api\/chat-file\/reveal$/, async (_m, b) => revealFile(orch.chatFile({
      href: String(b.href || ''),
      projectId: b.projectId ? String(b.projectId) : undefined,
      taskId: b.taskId ? String(b.taskId) : undefined,
      groupId: b.groupId ? String(b.groupId) : undefined,
    }).file)],
    // The in-app viewer: a task's file as text (first 2 MB). Images and PDFs come from /files/raw instead.
    // With colour=1 (the phone), code also comes as one line of HTML each, in Review's six colours, or lines: null when plain.
    ['GET', /^\/api\/tasks\/([\w-]+)\/files\/text$/, async (m, _b, url) => {
      const rel = url.searchParams.get('path') || '';
      const out = readText(orch.taskFile(m[1], rel));
      if (url.searchParams.get('colour') !== '1' || out.binary) return out;
      return { ...out, lines: safeColour(rel, out.text) };
    }],
    // Memory: notes. Without fileId a note goes among the older notes (what older phone builds send).
    ['POST', /^\/api\/notes$/, async (_m, b) => orch.addNote(String(b.projectId || ''), String(b.text || ''), 'From you', b.fileId ? String(b.fileId) : undefined)],
    ['POST', /^\/api\/notes\/([\w-]+)\/keep$/, async (m) => orch.keepNote(m[1])],
    ['DELETE', /^\/api\/notes\/([\w-]+)$/, async (m) => orch.dropNote(m[1])],
    ['PATCH', /^\/api\/notes\/([\w-]+)$/, async (m, b) =>
      orch.editNote(m[1], String(b.text || ''), b.fileId !== undefined ? { projectId: String(b.projectId || ''), fileId: b.fileId === null ? null : String(b.fileId) } : undefined)],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/seen$/, async (m, b) => orch.seenNotes(m[1], b.unsorted === true)],
    // Memory: the library of files (docs/phone-api.md, Memory library).
    ['GET', /^\/api\/projects\/([\w-]+)\/memory$/, async (m) => (store.project(m[1]), orch.memory.tree(m[1]))],
    ['GET', /^\/api\/projects\/([\w-]+)\/memory\/markdown$/, async (m) => orch.memoryMarkdown(m[1])],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/files$/, async (m, b) => (store.project(m[1]), orch.memory.createFile(m[1], memoryFileBody(b)))],
    ['GET', /^\/api\/memory\/files\/([\w-]+)$/, async (m) => {
      const file = orch.memory.file(m[1]);
      return { file, notes: orch.memory.notesOf(file.id) };
    }],
    ['PATCH', /^\/api\/memory\/files\/([\w-]+)$/, async (m, b) => orch.memory.updateFile(m[1], { ...memoryFileBody(b), ...(b.projectId ? { projectId: String(b.projectId) } : {}) })],
    ['DELETE', /^\/api\/memory\/files\/([\w-]+)$/, async (m) => orch.memory.deleteFile(m[1])],
    ['POST', /^\/api\/memory\/files\/([\w-]+)\/seen$/, async (m) => orch.memory.seenFile(m[1])],
    ['POST', /^\/api\/memory\/files\/([\w-]+)\/notes$/, async (m, b) => orch.memory.addNote(m[1], String(b.text || ''), 'From you')],
    ['POST', /^\/api\/memory\/restore$/, async (_m, b) => orch.memory.restore(Array.isArray(b.files) ? b.files : [])],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/folders\/move$/, async (m, b) =>
      (store.project(m[1]), orch.memory.moveFolder(m[1], { shared: b.shared === true, folder: String(b.folder || ''), to: String(b.to ?? ''), ...(typeof b.toShared === 'boolean' ? { toShared: b.toShared } : {}) }))],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/folders\/delete$/, async (m, b) => (store.project(m[1]), { files: orch.memory.deleteFolder(m[1], b.shared === true, String(b.folder || '')) })],
    // "Sort into files": an agent groups the older notes; the owner accepts (maybe changed) or discards it.
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/sort$/, async (m) => orch.sortMemory(m[1])],
    ['POST', /^\/api\/projects\/([\w-]+)\/memory\/sort\/accept$/, async (m, b) => orch.acceptSort(m[1], b.files)],
    ['DELETE', /^\/api\/projects\/([\w-]+)\/memory\/sort$/, async (m) => orch.discardSort(m[1])],
    // Recent changes: what was added, changed and removed, and Undo. The old address is what phones before 2026-12-31 use.
    ['GET', /^\/api\/projects\/([\w-]+)\/memory\/changes$/, async (m) => (store.project(m[1]), { changes: orch.memory.changes(m[1]) })],
    // The weekly clean-up, on or off.
    ['POST', /^\/api\/memory\/tidy$/, async (_m, b) => {
      if (typeof b.on !== 'boolean') throw new HttpError(400, 'Say on or off');
      store.data.settings = { ...store.data.settings, memoryTidy: b.on };
      store.changed();
      return { memoryTidy: b.on };
    }],
    ['POST', /^\/api\/memory\/changes\/([\w-]+)\/undo$/, async (m) => orch.memory.undo(m[1])],
    ['POST', /^\/api\/messages\/([\w-]+)\/undo-memory$/, async (m) => orch.memory.undo(m[1])],
    // Live bot data stores (backing window.surfers.data in artifacts).
    ['GET', /^\/api\/projects\/([\w-]+)\/data$/, async (m) => orch.readData(m[1])],
    ['POST', /^\/api\/projects\/([\w-]+)\/data\/mutate$/, async (m, b) => orch.mutateData(m[1], b as unknown as import('../shared/types.js').DataMutation)],
    ['POST', /^\/api\/messages\/([\w-]+)\/undo-data$/, async (m) => orch.undoData(m[1])],
    ['POST', /^\/api\/prs\/refresh$/, async () => orch.refreshPrs()],
    // Instant GitHub PR webhooks via the official Surfers GitHub App on Relay.
    ['GET', /^\/api\/github\/app$/, async () => relayLink.refreshGitHubApp()],
    ['POST', /^\/api\/github\/app\/install$/, async () => {
      const r = await relayLink.startGitHubAppInstall();
      try {
        openExternal(r.url, opts.openUrl);
      } catch {}
      return r;
    }],
    ['DELETE', /^\/api\/github\/app\/(\d{1,20})$/, async (m) => relayLink.removeGitHubAppInstall(m[1])],
    ['POST', /^\/api\/open-external$/, async (_m, b) => {
      const link = String(b.url || '');
      if (ownOrigin && isOwnServerUrl(link, ownOrigin)) throw new HttpError(400, 'That link points to Surfers itself');
      return openExternal(link, opts.openUrl);
    }],
    // Sandbox computers, through Docker on this Mac.
    ['GET', /^\/api\/computers$/, async () => computers()],
    // "Open in the sandbox" on a link: opens it in the project's sandbox.
    ['POST', /^\/api\/projects\/([\w-]+)\/computer\/open$/, async (m, b) => {
      const c = await orch.computerFor(store.project(m[1]));
      if (!c) throw new HttpError(400, 'Pick a sandbox for this project first');
      await c.act({ action: 'open_url', url: String(b.url || '') });
      return { ok: true };
    }],
    ['GET', /^\/api\/computers\/containers$/, async () => ({ containers: await sandboxes.listExternalContainers() })],
    ['POST', /^\/api\/computers$/, async (_m, b) => {
      const opts = {
        customImage: typeof b.customImage === 'string' ? b.customImage : undefined,
        autoWrap: typeof b.autoWrap === 'boolean' ? b.autoWrap : undefined,
        viewport: typeof b.viewport === 'string' ? (b.viewport as SandboxViewport) : undefined,
        shell: typeof b.shell === 'boolean' ? b.shell : undefined,
        localhostBridge: typeof b.localhostBridge === 'boolean' ? b.localhostBridge : undefined,
      };
      if (typeof b.existingContainer === 'string' && b.existingContainer.trim()) {
        return sandboxes.attach(String(b.name || ''), b.existingContainer, opts);
      }
      return sandboxes.install(String(b.name || ''), String(b.image || 'chromium') as SandboxImage, opts);
    }],
    ['PATCH', /^\/api\/computers\/([\w-]+)$/, async (m, b) => sandboxes.configure(m[1], {
      ...(typeof b.name === 'string' ? { name: b.name } : {}),
      ...(typeof b.shell === 'boolean' ? { shell: b.shell } : {}),
      ...(typeof b.localhostBridge === 'boolean' ? { localhostBridge: b.localhostBridge } : {}),
      ...(typeof b.viewport === 'string' ? { viewport: b.viewport as SandboxViewport } : {}),
    })],
    ['POST', /^\/api\/computers\/([\w-]+)\/exec$/, async (m, b) => sandboxes.execShell(m[1], String(b.command || ''), typeof b.timeout === 'number' ? b.timeout : undefined)],
    ['POST', /^\/api\/computers\/([\w-]+)\/terminal$/, async (m) => sandboxes.openTerminal(m[1])],
    ['GET', /^\/api\/computers\/([\w-]+)\/storage$/, async (m) => sandboxes.storage(m[1])],
    ['POST', /^\/api\/computers\/([\w-]+)\/clean$/, async (m) => sandboxes.cleanCache(m[1])],
    ['POST', /^\/api\/computers\/([\w-]+)\/reset$/, async (m) => sandboxes.resetBrowser(m[1])],
    // Remote computers (BYO VPS / Surfers Cloud paired via E2E Relay).
    ['POST', /^\/api\/computers\/pair$/, async (_m, b) => remoteSandboxes.createPair(typeof b.name === 'string' ? b.name : undefined)],
    // My browser (experimental). Before the general /api/computers/:id routes, which would take "mac" as an id.
    ['POST', /^\/api\/computers\/mac\/open$/, async () => {
      needMyBrowser();
      // Ego mode: your everyday Ego Lite, as you'd open it yourself (no separate profile, no DevTools).
      if (egoToolsOn()) return (openEgoLite(findBrowser(EGO_LITE_ID)), { ok: true });
      await macBrowser.start(true);
      tell('computers');
      return { ok: true };
    }],
    ['POST', /^\/api\/computers\/mac\/front$/, async () => {
      needMyBrowser();
      if (egoToolsOn()) return (openEgoLite(findBrowser(EGO_LITE_ID)), { ok: true });
      await macBrowser.front();
      return { ok: true };
    }],
    ['POST', /^\/api\/computers\/mac\/stop$/, async () => (await macBrowser.stop(), { ok: true })],
    ['DELETE', /^\/api\/computers\/mac\/profile$/, async () => (await macBrowser.forget(), { ok: true })],
    ['GET', /^\/api\/computers\/mac\/frame$/, async (_m, _b, u) => (needOwnScreen(), macBrowser.frame(Number(u.searchParams.get('q')) || 55))],
    // Ego mode: the crew member's open Task Space, and a screenshot of its tab in front, for the Computer tab.
    ['GET', /^\/api\/projects\/([\w-]+)\/ego$/, async (m) => {
      const p = egoProject(m[1]);
      if (!egoWatch.available()) return { available: false };
      const spaces = await egoWatch.spaces().catch(() => [] as EgoSpace[]);
      egoLook(spaces);
      const space = spaceOf(p, spaces);
      return { available: true, ...(space ? { space: { id: space.id, name: space.name, ownership: space.ownership } } : {}) };
    }],
    ['GET', /^\/api\/projects\/([\w-]+)\/ego\/frame$/, async (m) => {
      const p = egoProject(m[1]);
      const space = spaceOf(p, await egoWatch.spaces());
      if (!space) throw new HttpError(404, `${p.name} has no Space open in Ego Lite right now.`);
      try {
        return await egoWatch.frame(space);
      } catch (e) {
        throw new HttpError(502, (e as Error).message);
      }
    }],
    ['POST', /^\/api\/computers\/mac\/act$/, async (_m, b) => (needOwnScreen(), macBrowser.act(b as never))],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/allow$/, async (m) => (await remoteSandboxes.allow(m[1]), { ok: true })],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/deny$/, async (m) => (await remoteSandboxes.deny(m[1]), { ok: true })],
    ['PATCH', /^\/api\/computers\/remote\/([\w-]+)$/, async (m, b) => remoteSandboxes.configure(m[1], {
      ...(typeof b.name === 'string' ? { name: b.name } : {}),
      ...(typeof b.shell === 'boolean' ? { shell: b.shell } : {}),
      ...(typeof b.viewport === 'string' ? { viewport: b.viewport as SandboxViewport } : {}),
    })],
    ['DELETE', /^\/api\/computers\/remote\/([\w-]+)$/, async (m) => (await remoteSandboxes.remove(m[1]), { ok: true })],
    ['GET', /^\/api\/computers\/remote\/([\w-]+)\/frame$/, async (m, _b, u) => remoteSandboxes.frame(m[1], Number(u.searchParams.get('q')) || 55)],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/act$/, async (m, b) => remoteSandboxes.act(m[1], b as never)],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/exec$/, async (m, b) => remoteSandboxes.execShell(m[1], String(b.command || ''), typeof b.timeout === 'number' ? b.timeout : undefined)],
    ['GET', /^\/api\/computers\/remote\/([\w-]+)\/downloads$/, async (m) => ({ files: await remoteSandboxes.files(m[1]) })],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/open$/, async (m, b) => ({ text: (await remoteSandboxes.act(m[1], { action: 'open_file', name: String(b.file || '') })).text })],
    ['POST', /^\/api\/computers\/remote\/([\w-]+)\/downloads$/, async (m, b) => remoteSandboxes.saveDownload(m[1], String(b.file || ''))],
    // Opens OrbStack or Docker Desktop, and starts the sandbox once Docker answers.
    ['POST', /^\/api\/computers\/docker\/open$/, async (_m, b) => sandboxes.openDocker(/^[\w-]+$/.test(String(b.start || '')) ? String(b.start) : undefined)],
    ['POST', /^\/api\/computers\/([\w-]+)\/start$/, async (m) => sandboxes.start(m[1])],
    ['POST', /^\/api\/computers\/([\w-]+)\/stop$/, async (m) => sandboxes.stop(m[1])],
    ['DELETE', /^\/api\/computers\/([\w-]+)$/, async (m) => sandboxes.remove(m[1])],
    ['POST', /^\/api\/computers\/([\w-]+)\/screen$/, async (m) => {
      const { ticket, password } = await sandboxes.viewTicket(m[1], 'local');
      return { url: frames.origin + screenPath(ticket, password) };
    }],
    // The screen stopped: start its parts again, or failing that, the whole sandbox.
    ['POST', /^\/api\/computers\/([\w-]+)\/screen\/restart$/, async (m) => sandboxes.restartScreen(m[1])],
    ['POST', /^\/api\/computers\/([\w-]+)\/restart$/, async (m) => sandboxes.restart(m[1])],
    ['GET', /^\/api\/computers\/([\w-]+)\/downloads$/, async (m) => ({ files: await sandboxes.files(m[1]) })],
    ['POST', /^\/api\/computers\/([\w-]+)\/open$/, async (m, b) => ({ text: (await sandboxes.act(m[1], { action: 'open_file', name: String(b.file || '') })).text })],
    ['POST', /^\/api\/computers\/([\w-]+)\/downloads$/, async (m, b) => sandboxes.saveDownload(m[1], String(b.file || ''))],
    // Your account and devices, through the relay.
    ['GET', /^\/api\/relay$/, async () => relayLink.view()],
    // Notifications: the chat the window shows, so none is shown for it. Not for phones.
    [
      'POST',
      /^\/api\/viewing$/,
      async (_m, b) => {
        notifier.viewing = b.looking && typeof b.projectId === 'string' ? { projectId: b.projectId, taskId: typeof b.taskId === 'string' ? b.taskId : null } : null;
        return { ok: true };
      },
    ],
    ['POST', /^\/api\/relay\/sign-in$/, async (_m, b) => (await relayLink.signIn(b?.method === 'apple' ? 'apple' : 'google'), relayLink.view())],
    ['POST', /^\/api\/relay\/email$/, async (_m, b) => (await relayLink.emailStart(String(b?.email || '')), relayLink.view())],
    ['POST', /^\/api\/relay\/email\/verify$/, async (_m, b) => (await relayLink.emailVerify(String(b?.code || '')), relayLink.view())],
    ['POST', /^\/api\/relay\/email\/cancel$/, async () => (relayLink.emailCancel(), relayLink.view())],
    ['POST', /^\/api\/relay\/check$/, async () => (await relayLink.checkRelay(), relayLink.view())],
    ['POST', /^\/api\/relay\/skip$/, async () => (relayLink.skipOffline(), relayLink.view())],
    ['POST', /^\/api\/relay\/wait$/, async () => (await relayLink.askToWait(), relayLink.view())],
    ['POST', /^\/api\/relay\/start-over$/, async () => (await relayLink.startOver(), relayLink.view())],
    ['POST', /^\/api\/relay\/devices\/([\w-]+)\/(allow|deny)$/, async (m) => (await relayLink.answerDevice(m[1], m[2] === 'allow'), relayLink.view())],
    ['POST', /^\/api\/relay\/devices\/([\w-]+)\/mine$/, async (m) => (relayLink.knowDevice(m[1]), relayLink.view())],
    ['DELETE', /^\/api\/relay\/account$/, async () => (await relayLink.deleteAccount(), relayLink.view())],
    // Your iPhone joins this account from a QR code in Setup: a single-use 10-minute code, no sign-in on the phone.
    ['POST', /^\/api\/relay\/iphone-code$/, async () => relayLink.createPhoneCode()],
    ['POST', /^\/api\/relay\/sign-in\/reopen$/, async () => (relayLink.reopen(), relayLink.view())],
    ['POST', /^\/api\/relay\/sign-in\/cancel$/, async () => (relayLink.cancelSignIn(), relayLink.view())],
    ['POST', /^\/api\/relay\/reconnect$/, async () => (relayLink.reconnect(), relayLink.view())],
    ['POST', /^\/api\/relay\/sign-out$/, async () => (await relayLink.signOut(), relayLink.view())],
    // Settings, Account, Ways to sign in: link Google or Apple to this account, or remove a way in.
    ['POST', /^\/api\/relay\/link$/, async (_m, b) => (await relayLink.link(b?.method === 'apple' ? 'apple' : 'google'), relayLink.view())],
    ['POST', /^\/api\/relay\/link\/reopen$/, async () => (relayLink.linkReopen(), relayLink.view())],
    ['POST', /^\/api\/relay\/link\/cancel$/, async () => (relayLink.cancelLink(), relayLink.view())],
    ['POST', /^\/api\/relay\/link\/dismiss$/, async () => (relayLink.dismissLinkProblem(), relayLink.view())],
    ['DELETE', /^\/api\/relay\/logins\/(apple|google|email)$/, async (m) => (await relayLink.unlink(m[1] as 'apple' | 'google' | 'email'), relayLink.view())],
    ['DELETE', /^\/api\/relay\/devices\/([\w-]+)$/, async (m) => (await relayLink.removeDevice(m[1]), relayLink.view())],
    // Persistent daemon lifecycle & re-attachable shell IPC (Mac app).
    ['GET', /^\/api\/daemon\/status$/, async () => ({
      pid: process.pid,
      port: listenPort,
      version: process.env.SURFERS_APP_VERSION,
      ...daemon.getState(),
      activeCount: orch.activeWork().count,
    })],
    ['POST', /^\/api\/daemon\/stage$/, async (_m, b) => {
      const nextBuildId = typeof b?.buildId === 'string' ? b.buildId.trim() : '';
      const nodePath = typeof b?.nodePath === 'string' ? b.nodePath.trim() : '';
      const serverPath = typeof b?.serverPath === 'string' ? b.serverPath.trim() : '';
      const version = typeof b?.version === 'string' ? b.version.trim() : undefined;
      if (!nextBuildId || !nodePath || !serverPath) throw new HttpError(400, 'buildId, nodePath, and serverPath are required');
      if (!fs.existsSync(nodePath) || !fs.existsSync(serverPath)) throw new HttpError(400, 'Staged daemon files do not exist');
      if (!mayTakeOver(b?.from)) throw new HttpError(409, `This server belongs to ${homeApp()}. Only an app in Applications can move it to another build.`);
      return daemon.stage({ buildId: nextBuildId, nodePath, serverPath, version, force: b?.force === true });
    }],
    ['POST', /^\/api\/daemon\/restart-now$/, async () => daemon.restartNow()],
    ['POST', /^\/api\/daemon\/shutdown$/, async (_m, b) => {
      if (!mayTakeOver(b?.from)) throw new HttpError(409, `This server belongs to ${homeApp()}. Only an app in Applications can stop it.`);
      // Stopped on purpose (`make app-stop`): an open window must not start it again (daemon.rs, start_shell_bridge).
      emitShell('Shutdown: {}');
      setTimeout(() => void closeApp().then(() => process.exit(0)), 50).unref();
      return { ok: true };
    }],
    ['POST', /^\/api\/shell\/command$/, async (_m, b) => {
      const kind = typeof b?.kind === 'string' ? b.kind : '';
      if (kind === 'action') {
        void notifyAction(b.data);
        return { ok: true };
      }
      if (kind === 'update') {
        appUpdates.report(b.data);
        return { ok: true };
      }
      if (kind === 'picked') {
        answerShell(typeof b.data === 'string' ? b.data : JSON.stringify(b.data));
        return { ok: true };
      }
      if (kind === 'notifications') {
        shellNotifications(b.data);
        return { ok: true };
      }
      throw new HttpError(400, 'Unknown shell command');
    }],
    // Remote accounts signed in on this computer as a 'viewer' (e.g. Personal running on Home PC).
    ['GET', /^\/api\/remote-accounts$/, async () => ({ accounts: remoteAccounts.list() })],
    ['POST', /^\/api\/remote-accounts\/email\/start$/, async (_m, b) => remoteAccounts.emailStart(String(b?.email || ''))],
    ['POST', /^\/api\/remote-accounts\/email\/verify$/, async (_m, b) => remoteAccounts.emailVerify({
      email: String(b?.email || ''),
      code: String(b?.code || ''),
      label: typeof b?.label === 'string' ? b.label : undefined,
      muteNotifications: typeof b?.muteNotifications === 'boolean' ? b.muteNotifications : undefined,
    })],
    ['PATCH', /^\/api\/remote-accounts\/(ra_[\w-]+)$/, async (m, b) => remoteAccounts.update(m[1], {
      label: typeof b?.label === 'string' ? b.label : undefined,
      muteNotifications: typeof b?.muteNotifications === 'boolean' ? b.muteNotifications : undefined,
      pickedHostId: b?.pickedHostId === null || typeof b?.pickedHostId === 'string' ? b.pickedHostId : undefined,
    })],
    ['DELETE', /^\/api\/remote-accounts\/(ra_[\w-]+)$/, async (m) => {
      await remoteAccounts.remove(m[1]);
      return { ok: true };
    }],
    ['POST', /^\/api\/remote-accounts\/(ra_[\w-]+)\/wait$/, async (m) => remoteAccounts.askToWait(m[1])],
    ['POST', /^\/api\/remote-accounts\/(ra_[\w-]+)\/reconnect$/, async (m) => remoteAccounts.reconnect(m[1])],
  ];

  const REMOTE_PROXY_PATH = /^\/api\/r\/(ra_[\w-]+)(\/.*)$/;

  /** One /api call, after the caller has checked who is asking. */
  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const rp = url.pathname.match(REMOTE_PROXY_PATH);
    if (rp) {
      const link = remoteAccounts.get(rp[1]);
      if (!link) return send(res, 404, { error: 'Remote account not found.' });
      const innerPath = '/api' + rp[2];
      if (innerPath === '/api/events' && req.method === 'GET') {
        return link.addEventClient(req, res);
      }
      let rawBody: Buffer | null = null;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const c of req) {
          total += (c as Buffer).length;
          if (total > 32 * 1024 * 1024) return send(res, 413, { error: 'Payload too large' });
          chunks.push(c as Buffer);
        }
        rawBody = chunks.length ? Buffer.concat(chunks) : null;
      }
      const fwdHeaders: Record<string, string> = {};
      for (const k of ['content-type', 'x-surfers-name', 'x-ao-name']) {
        const v = req.headers[k];
        if (typeof v === 'string') fwdHeaders[k] = v;
      }
      // Uploads and full state snapshots get more headroom; initial recent state & regular calls fail fast so loading never hangs.
      const isUpload = req.method === 'POST' && /\/uploads$/.test(innerPath);
      const isFullState = req.method === 'GET' && (innerPath === '/api/state' || (innerPath === '/api/state/window' && !url.search));
      const timeoutMs = isUpload ? 60_000 : isFullState ? 30_000 : 15_000;
      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.on('close', onClose);
      try {
        const ans = await link.proxy(req.method || 'GET', innerPath + url.search, fwdHeaders, rawBody, timeoutMs, ac.signal);
        if (res.writableEnded || ac.signal.aborted) return;
        res.writeHead(ans.status, ans.headers);
        res.end(ans.body);
      } finally {
        res.off('close', onClose);
      }
      return;
    }
    if (url.pathname === '/api/shell/events') {
      sawApp(url.searchParams.get('from'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: Badge: ${notifier.badge}\n\n`);
      shellClients.add(res);
      req.on('close', () => {
        shellClients.delete(res);
      });
      return;
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('data: changed\n\n');
      // A window opened mid-reply draws the words written so far.
      for (const ev of orch.live.now()) res.write(`data: live ${JSON.stringify(ev)}\n\n`);
      // And what it missed of the other accounts while the stream was down.
      for (const a of remoteAccounts.list()) if (a.host?.online) res.write(`data: remote-changed ${a.id}\n\n`);
      clients.add(res);
      req.on('close', () => {
        clients.delete(res);
        // No window open: nothing is on screen.
        if (!clients.size) notifier.viewing = null;
      });
      return;
    }
    // An attached file, shown in the chat.
    const fm = req.method === 'GET' && url.pathname.match(FILE_PATH);
    if (fm) {
      try {
        const file = orch.files.fileOf(fm[1], fm[2], decodeURIComponent(fm[3]));
        const mime = orch.files.resolve(fm[1], [{ id: fm[2], name: path.basename(file) }])[0].mime;
        // Only images show inline; anything else downloads, so a file you attached never runs as a page here.
        const inline = /^image\/(png|jpeg|gif|webp)$/.test(mime);
        res.writeHead(200, {
          'Content-Type': inline ? mime : 'application/octet-stream',
          'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(path.basename(file)),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, max-age=31536000, immutable',
        });
        fs.createReadStream(file).pipe(res);
        return;
      } catch (e) {
        return send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
      }
    }
    // A task's file itself, for the viewer: images and PDFs show inline. Anything else only downloads (the phone
    // previews or shares it), so nothing here can run as a page.
    const rm = req.method === 'GET' && url.pathname.match(TASK_RAW_PATH);
    if (rm) {
      try {
        const file = orch.taskFile(rm[1], url.searchParams.get('path') || '');
        const mime = rawMime(file);
        res.writeHead(200, {
          'Content-Type': mime || 'application/octet-stream',
          'Content-Length': fs.statSync(file).size,
          'Content-Disposition': (mime ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(path.basename(file)),
          'X-Content-Type-Options': 'nosniff',
          // An SVG is a document that could carry script: sandboxed, it draws and does nothing else.
          ...(mime === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" } : {}),
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(file).pipe(res);
        return;
      } catch (e) {
        return send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
      }
    }
    if (req.method === 'GET' && CHAT_FILE_RAW_PATH.test(url.pathname)) {
      try {
        const { file } = orch.chatFile({
          href: url.searchParams.get('href') || '',
          projectId: url.searchParams.get('projectId') || undefined,
          taskId: url.searchParams.get('taskId') || undefined,
          groupId: url.searchParams.get('groupId') || undefined,
        });
        const mime = rawMime(file);
        res.writeHead(200, {
          'Content-Type': mime || 'application/octet-stream',
          'Content-Length': fs.statSync(file).size,
          'Content-Disposition': (mime ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(path.basename(file)),
          'X-Content-Type-Options': 'nosniff',
          ...(mime === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" } : {}),
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(file).pipe(res);
        return;
      } catch (e) {
        return send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
      }
    }
    // Attaching a file: the body is the file itself, not JSON.
    const um = req.method === 'POST' && url.pathname.match(/^\/api\/projects\/([\w-]+)\/uploads$/);
    if (um) {
      try {
        // A bot's chat, or a group's: a group keeps its own files and gives them to the bots that pick up the thread.
        if (!orch.hasGroup(um[1])) store.project(um[1]);
        const name = decodeURIComponent(String(header(req, 'name') || 'file'));
        return send(res, 200, await orch.files.save(um[1], name, String(req.headers['content-type'] || ''), req));
      } catch (e) {
        req.resume();
        const status = e instanceof HttpError ? e.status : 500;
        if (status === 500) console.error(e);
        return send(res, status, { error: (e as Error).message });
      }
    }
    // A page the window is about to show: the body is the HTML itself, the answer its address on the frames' server.
    if (req.method === 'POST' && url.pathname === '/api/pages') {
      const html = await readBody(req, PAGE_MAX);
      return html ? send(res, 200, { url: frames.page(html.toString('utf8')) }) : send(res, 413, { error: 'That page is too big to show here.' });
    }
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return send(res, 404, { error: 'Not found' });
    try {
      const body = req.method === 'GET' ? {} : await readJson(req, res);
      const out = await asking.run(`${req.method} ${url.pathname}`, () => route[2](url.pathname.match(route[1])!, body, url));
      // A key, sign-in or default changed: every window (and the phone) looks at the AIs again.
      if (req.method !== 'GET' && /^\/api\/(accounts|agents)\b/.test(url.pathname)) tell('agents');
      return send(res, 200, out ?? { ok: true });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: (e as Error).message, ...(e instanceof HttpError ? e.extra : undefined) });
    }
  }

  // One request must never stop the server. An address that can't be read (`//`, a broken %-code) or anything else
  // that throws while answering gets a 400, with or without a token.
  const server = http.createServer((req, res) => {
    answer(req, res).catch((e) => {
      console.error('[request] ' + oneLine(String((e as Error)?.message || e)));
      if (res.headersSent) res.destroy();
      else send(res, 400, { error: 'Bad request' });
    });
  });
  const answer = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const hostOk = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
    if (!hostOk) return send(res, 403, { error: 'Local requests only' });
    if (turnTools.handle(req, res, url.pathname)) return;
    const rm = url.pathname.match(RELAY_PATH);
    if (rm) {
      const given = header(req, 'relay');
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') || typeof given !== 'string' || !safeEqual(given, relaySecret)) {
        req.resume();
        return send(res, 401, { error: 'Not allowed' });
      }
      const target = mcp.relayTarget(rm[1]);
      if (!target) {
        req.resume();
        return send(res, 404, { error: 'No such server' });
      }
      return void relay(req, res, target).catch((e) => {
        console.error(e);
        if (!res.headersSent) send(res, 500, { error: 'Relay failed' });
        else res.end();
      });
    }
    // Local webhook receiver for event-driven Routines: authenticated strictly by the routine's secret hk_ token.
    const localHook = req.method === 'POST' && url.pathname.match(/^\/api\/hooks\/([A-Za-z0-9_-]+)$/);
    if (localHook) {
      return void (async () => {
        try {
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const c of req) {
            total += (c as Buffer).length;
            if (total > 64 * 1024) return send(res, 413, { error: 'Payload too large' });
            chunks.push(c as Buffer);
          }
          const body = Buffer.concat(chunks).toString('utf8');
          const ev = String(req.headers['x-github-event'] || req.headers['x-event-type'] || '') || undefined;
          const out = await orch.fireWebhook({ token: localHook[1], event: ev, body });
          send(res, 202, { ok: true, ...out });
        } catch (e) {
          send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
        }
      })();
    }
    if (url.pathname.startsWith('/api/')) {
      // EventSource and <img> cannot send headers, so the event stream and attached files take the token in the query.
      const rp = url.pathname.match(REMOTE_PROXY_PATH);
      const effectivePath = rp ? '/api' + rp[2] : url.pathname;
      const inQuery = effectivePath === '/api/events' || effectivePath === '/api/shell/events' || (req.method === 'GET' && (FILE_PATH.test(effectivePath) || TASK_RAW_PATH.test(effectivePath) || CHAT_FILE_RAW_PATH.test(effectivePath)));
      const given = (inQuery && url.searchParams.get('t')) || header(req, 'token');
      if (!given || !safeEqual(String(given), token)) return send(res, 401, { error: 'Missing or wrong token. Open the link the app printed.' });
      return api(req, res, url);
    }
    return serveStatic(uiDir, url.pathname, res, windowPolicy(frames.origin));
  };

  // No websockets here: the only one, a sandbox's screen, is on the frames' own address.
  server.on('upgrade', (_req, socket) => refuse(socket, 404));

  // First, so the window's policy can name it.
  await frames.listen();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? chosenPort(), '127.0.0.1', resolve);
  }).catch(async (e) => {
    await frames.close();
    throw e;
  });
  const port = (server.address() as { port: number }).port;
  listenPort = port;
  ownOrigin = `http://127.0.0.1:${port}`;
  // No window asked for the state (a server on its own): the chores run a little later anyway.
  if (opts.deferChores) setTimeout(() => runChores(0), 10_000).unref();
  mcp.relay = { base: `http://127.0.0.1:${port}/mcp-relay`, secret: relaySecret };
  turnTools.base = `http://127.0.0.1:${port}`;
  // Auto-resume any tasks interrupted by a planned restart (forced daemon swap or app update).
  orch.autoResumePlanned();
  // A request from your phone, already opened and checked by relayLink, runs as if this Mac's window sent it.
  // Sandbox screens reach your phone through the relay too (screen-relay.ts), with tickets only that phone can use.
  relayLink.screens = sandboxes;
  relayLink.local = async (method, p, headers, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { ...headers, 'x-surfers-token': token }, body: body ?? undefined });
    const out: Record<string, string> = {};
    for (const k of ['content-type', 'content-disposition']) {
      const v = r.headers.get(k);
      if (v) out[k] = v;
    }
    return { status: r.status, headers: out, body: Buffer.from(await r.arrayBuffer()) };
  };
  relayLink.pushSummary(summaryOfState(), true);
  // Load saved relay credentials before writing runtime.json so the window's first /api/relay sees signedIn immediately.
  await relayLink.start();
  void remoteAccounts.start();
  const runtimeFile = path.join(dataDir, 'runtime.json');
  try {
    fs.writeFileSync(
      runtimeFile,
      JSON.stringify({
        port,
        token,
        pid: process.pid,
        ...(buildId ? { buildId } : {}),
        ...(persistentDaemon ? { persistent: true } : {}),
      }),
      { mode: 0o600 },
    );
  } catch {}
  if (persistentDaemon && buildId) cleanOldDaemonBuilds(dataDir, [buildId]);
  closeApp = async () => {
    if (dockTimer) clearTimeout(dockTimer);
    daemon.stop();
    notifier.stop();
    liveWork.close();
    keepAwake.stop();
    clearInterval(heartbeat);
    for (const t of farChanged.values()) clearTimeout(t);
    clearInterval(waitTimer);
    clearInterval(tidyTimer);
    clearInterval(egoTimer);
    clearInterval(modelsTimer);
    orch.stop();
    usage.stop();
    updates.stop();
    appUpdates.stop();
    // Don't rely on the aborts above finishing before the process exits: stop every agent process now.
    cliEngine.close();
    procs.stopAll();
    relayLink.stop();
    remoteAccounts.stop();
    githubSignIn.cancel();
    mcp.oauth.stop();
    for (const c of clients) c.end();
    for (const c of shellClients) c.end();
    server.closeAllConnections();
    await Promise.all([new Promise((r) => server.close(r)), frames.close()]);
    store.close();
    orch.usageLog.save();
    stateDelta.save(cursorFile, store.data, store.seq, stateFile);
    recorder.close();
    try {
      const cur = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
      if (cur?.pid === process.pid) fs.unlinkSync(runtimeFile);
    } catch {}
    releaseDataDir(dataDir);
  };
  return {
    port,
    token,
    // In dev the UI is served by Vite on another port, so SURFERS_UI_URL points the printed link there.
    url: `${process.env.SURFERS_UI_URL || `http://127.0.0.1:${port}`}/?t=${token}`,
    orch,
    store,
    mcp,
    relayLink,
    remoteAccounts,
    keepAwake,
    tellDock,
    notifier,
    notifyAction,
    appUpdates,
    daemon,
    close: closeApp,
  };
}

const FILE_PATH = /^\/api\/projects\/([\w-]+)\/files\/(f_[\w-]+)\/([^/]+)$/;
const TASK_RAW_PATH = /^\/api\/tasks\/([\w-]+)\/files\/raw$/;
const CHAT_FILE_RAW_PATH = /^\/api\/chat-file\/raw$/;

/** The parts of a memory file a request may set. Left out: unchanged (or the default, for a new file). */
function memoryFileBody(b: any): FileInput {
  const out: FileInput = {};
  if (b.path !== undefined) out.path = String(b.path);
  if (typeof b.shared === 'boolean') out.shared = b.shared;
  if (b.title !== undefined) out.title = String(b.title);
  if (b.summary !== undefined) out.summary = String(b.summary);
  return out;
}

function listOrFail(p: string) {
  try {
    return listFolders(p);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** A request's whole body, or null when it is over the limit (what still arrives is dropped). */
async function readBody(req: http.IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    total += (c as Buffer).length;
    if (total <= max) chunks.push(c as Buffer);
    else chunks.length = 0;
  }
  return total <= max ? Buffer.concat(chunks) : null;
}

function readJson(req: http.IncomingMessage, res: http.ServerResponse): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    let over = false;
    req.on('data', (c) => {
      // Past the limit nothing more is kept: what still arrives is dropped, and the connection closes a moment after
      // the 413 is out. Not at once: closing with the client's bytes still unread resets the connection, and on
      // Windows the client then loses the answer it hadn't read yet.
      if (over) return;
      raw += c;
      if (raw.length <= 1e6) return;
      over = true;
      raw = '';
      res.once('finish', () => setTimeout(() => req.destroy(), 1000).unref());
      reject(new HttpError(413, 'Too large'));
    });
    // An upload that stops halfway settles too.
    req.on('error', () => reject(new HttpError(400, 'The request was cut off')));
    req.on('close', () => !req.complete && reject(new HttpError(400, 'The request was cut off')));
    req.on('end', () => {
      if (over) return;
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new HttpError(400, 'Bad JSON'));
      }
    });
  });
}

// .mjs: pdf.js's worker, which WebKit refuses to start as anything but JavaScript.
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

function serveStatic(dir: string, pathname: string, res: http.ServerResponse, policy: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // A broken %-code in the address (/%E0%A4%A).
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }
  const rel = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(dir, rel);
  if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('UI not built. Run npm run build, or npm run dev for development.');
  }
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cacheControl(path.relative(dir, file)), 'X-Content-Type-Options': 'nosniff', ...(type.startsWith('text/html') ? { 'Content-Security-Policy': policy } : {}) });
  fs.createReadStream(file).pipe(res);
}

/**
 * How long the window may keep a UI file. Vite names what it builds into assets/ by content (index-BQ_w17FQ.js),
 * so those never change under their name and WebKit may keep them, and their compiled code, for good. index.html
 * names the current ones, so it is checked every launch.
 */
export function cacheControl(rel: string): string {
  return /^assets\/[^/]+-[\w-]{8,}\.\w+$/.test(rel.split(path.sep).join('/')) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

/** Puts text on the clipboard: pbcopy on a Mac, clip.exe on Windows. Resolves false anywhere else or on failure. */
function copyToClipboard(text: string): Promise<boolean> {
  if (process.platform !== 'darwin' && !isWin) return Promise.resolve(false);
  return new Promise((resolve) => {
    const p = spawn(isWin ? 'clip.exe' : 'pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    p.on('error', () => resolve(false));
    p.on('close', (code) => resolve(code === 0));
    p.stdin.end(text);
  });
}

/** Runs fn, turning its error into a 400 the page can show. */
function bad<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message);
  }
}

/** Opens Terminal in a folder: Terminal on a Mac, Windows Terminal or a console window on Windows. */
function openTerminal(dir: string) {
  logOpen('in Terminal', dir);
  if (process.platform === 'darwin') execFile('open', ['-a', 'Terminal', dir], () => undefined);
  else if (isWin) openConsole({ dir });
  else throw new HttpError(400, 'Opening a terminal isn’t set up for this system. Copy the folder path instead.');
  return { ok: true };
}

/** VS Code, then VS Code Insiders, by bundle id so it works wherever the app is installed. */
const VSCODE_IDS = ['com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders'];

/**
 * Questions the server asks the app's window (the Tauri shell), which only it can answer, like showing Windows'
 * folder picker. Asked as a "<Kind>: {json}" line on stdout with an id; the answer comes back on stdin with that id.
 */
const shellAsks = new Map<string, (answer: any) => void>();

function askShell(kind: 'Pick', body: Record<string, unknown>): Promise<any> {
  const id = crypto.randomBytes(6).toString('hex');
  return new Promise((resolve) => {
    shellAsks.set(id, resolve);
    console.log(`${kind}: ${JSON.stringify({ id, ...body })}`);
  });
}

/** Whether the system lets the app notify, as its shell last said (notify.rs report_status). Unknown until it says. */
let systemNotifications: 'granted' | 'denied' | 'unset' | undefined;
function shellNotifications(data: unknown) {
  const status = (data as { status?: unknown } | null)?.status;
  if (status === 'granted' || status === 'denied' || status === 'unset') systemNotifications = status;
}

function answerShell(json: string) {
  try {
    const answer = JSON.parse(json);
    const resolve = shellAsks.get(String(answer.id));
    shellAsks.delete(String(answer.id));
    resolve?.(answer);
  } catch {
    /* not ours */
  }
}

/** Opens a folder in VS Code: by bundle id on a Mac, with the `code` command elsewhere. A 400 when it isn't installed. */
async function openInVSCode(dir: string) {
  logOpen('in VS Code', dir);
  const run = (cmd: string, args: string[]) =>
    new Promise<boolean>((resolve) => {
      // Windows: `code` is code.cmd, which starts through cmd.exe (platform.ts).
      const s = startLine(cmd, args);
      execFile(s.file, s.args, { windowsHide: true, windowsVerbatimArguments: s.verbatim }, (err) => resolve(!err));
    });
  // Windows: started by the app's window, so VS Code stays open when Surfers quits.
  const code = isWin ? findProgramFile('code') : undefined;
  if (code && launchApart({ file: code, args: [dir], quiet: true })) return { ok: true };
  if (process.platform === 'darwin') {
    for (const id of VSCODE_IDS) if (await run('open', ['-b', id, dir])) return { ok: true };
  } else if (await run((isWin && findProgramFile('code')) || 'code', [dir])) return { ok: true };
  throw new HttpError(400, "VS Code isn't installed on this computer. Copy the folder path to open it in another editor.");
}

/** Writes a file to your Downloads folder (a new name if one is there), shows it in Finder, and returns its path. */
function saveToDownloads(name: string, text: string): string {
  const dir = path.join(os.homedir(), 'Downloads');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name);
  let file = path.join(dir, name);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${path.basename(name, ext)} ${n}${ext}`);
  fs.writeFileSync(file, text);
  revealFile(file);
  return file;
}

const isFolder = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Makes the data folder the current folder, so nothing the app starts runs inside its own app bundle. */
export function moveOutOfAppBundle(dir: string): void {
  try {
    // Yours alone (0700), also when an older version made it readable by others. Windows keeps its own permissions.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!isWin) fs.chmodSync(dir, 0o700);
    process.chdir(dir);
  } catch (e) {
    console.error('Could not move into the data folder: ' + (e as Error).message);
  }
}

const RECENT_GIT_TTL_MS = 15_000;
/** News of another account's computer goes to the windows at most this often. */
const FAR_NEWS_MS = 1000;
let recentGitCache: { at: number; dirs: { dir: string; at: number }[] } | null = null;

async function scanRecentGitDirs(): Promise<{ dir: string; at: number }[]> {
  const now = Date.now();
  if (recentGitCache && now - recentGitCache.at < RECENT_GIT_TTL_MS) return recentGitCache.dirs;
  const home = os.homedir();
  const roots = ['code', 'Code', 'Developer', 'Projects', 'projects', 'src', 'dev', 'repos', 'git', 'GitHub', 'workspace'].map((d) => path.join(home, d));
  const seen = new Set<string>();
  const found: { dir: string; at: number }[] = [];
  await Promise.all(
    roots.map(async (root) => {
      let names: string[];
      try {
        names = await fs.promises.readdir(root);
      } catch {
        return;
      }
      await Promise.all(
        names.slice(0, 400).map(async (n) => {
          if (n.startsWith('.')) return;
          const dir = path.join(root, n);
          try {
            const st = await fs.promises.stat(path.join(dir, '.git'));
            const idx = await fs.promises.stat(path.join(dir, '.git', 'index')).then((s) => s.mtimeMs, () => st.mtimeMs);
            const real = await fs.promises.realpath(dir);
            if (!seen.has(real)) {
              seen.add(real);
              found.push({ dir: real, at: idx });
            }
          } catch {}
        }),
      );
    }),
  );
  recentGitCache = { at: Date.now(), dirs: found };
  return found;
}

/**
 * Up to 6 git folders you touched lately, from the places people keep code (~/code, ~/Developer, ~/Projects…),
 * one level down. Folders already in a project go last. Only reads folder names and dates.
 */
async function recentGitFolders(used: string[]): Promise<Folder[]> {
  const found = [...(await scanRecentGitDirs())];
  found.sort((a, b) => Number(used.includes(a.dir)) - Number(used.includes(b.dir)) || b.at - a.at);
  const out = await Promise.all(found.slice(0, 6).map((f) => describeFolder(f.dir).catch(() => null)));
  return out.filter((x): x is Folder => Boolean(x));
}

/** Selects the file in Finder (or opens its folder elsewhere). */
function revealFile(file: string) {
  logOpen('in Finder', file);
  if (process.platform === 'darwin') execFile('open', ['-R', file], () => undefined);
  // File Explorer selects the file too. It wants the comma form as one piece, and answers 1 even when it worked.
  else if (isWin) execFile('explorer.exe', [`/select,"${file}"`], { windowsVerbatimArguments: true }, () => undefined);
  else showFolder(path.dirname(file));
  return { ok: true };
}

/** Puts a PNG or GIF on the Mac clipboard as an image. Elsewhere the page copies it itself. */
function copyImage(file: string): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false);
  const kind = file.endsWith('.gif') ? 'GIFf' : 'PNGf';
  // The path goes in as an argument, never into the script text.
  const lines = ['on run argv', `set the clipboard to (read (POSIX file (item 1 of argv)) as «class ${kind}»)`, 'end run'];
  return new Promise((resolve) => execFile('osascript', [...lines.flatMap((l) => ['-e', l]), file], (err) => resolve(!err)));
}

/**
 * The fake engine's stand-in for Claude Code's /usage data: a session a third used, a week past half.
 * SURFERS_FAKE_USAGE=close or limited shows those states (the session at 92% or full, resetting in 70 minutes).
 */
function fakeClaudeUsage(): ClaudeUsageReply {
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  const mode = process.env.SURFERS_FAKE_USAGE;
  const session = mode === 'limited' ? 100 : mode === 'close' ? 92 : 34;
  return {
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization: session, resets_at: iso((mode ? 70 : 130) * 60_000) }, seven_day: { utilization: 61, resets_at: iso(4 * 24 * 3600_000) } },
  };
}

/** The fake engine's stand-in for your installed Claude Code, so Settings can be tried without one. SURFERS_FAKE_CLAUDE_CODE=signed-out signs it out. */
const fakeClaudeVersion = '2.5.3';
/** Who the fake Claude Code is signed in with: signing in again moves to the other organization. */
const fakeClaudeAccount = { out: false, org: 0 };
function fakeClaudeCode(): ClaudeCodeView {
  const signedIn = process.env.SURFERS_FAKE_CLAUDE_CODE !== 'signed-out' && !fakeClaudeAccount.out;
  const account = [{ org: 'Example Studio', plan: 'Team plan' }, { org: 'Northwind', plan: 'Enterprise plan' }][fakeClaudeAccount.org % 2];
  return { path: '/Users/you/.local/bin/claude', version: fakeClaudeVersion, signedIn, ...(signedIn ? { account: { email: 'sam@example.com', ...account } } : {}) };
}
/**
 * macOS: opens Terminal running one command, through a small .command file that deletes itself.
 * Opening a file needs no Automation permission, unlike scripting Terminal.
 * Answers with the file the command's exit code is written to once it ends (MainAgents.checkEnded reads it).
 */
async function openInTerminal(dataDir: string, argv: string[]): Promise<string> {
  const dir = path.join(dataDir, 'tmp');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ended = path.join(dir, `sign-in-ended-${crypto.randomBytes(4).toString('hex')}`);
  if (isWin) {
    // Windows: a console window running the same command, from a small .cmd file that deletes itself at the end.
    const file = path.join(dir, `sign-in-${crypto.randomBytes(4).toString('hex')}.cmd`);
    fs.writeFileSync(file, windowsSignInScript(argv, ended));
    await new Promise<void>((resolve, reject) =>
      openConsole({ command: `"${file}"` }, (e) => (e ? reject(new HttpError(500, "Couldn't open a console window: " + e.message)) : resolve())),
    );
    return ended;
  }
  const file = path.join(dir, `claude-sign-in-${crypto.randomBytes(4).toString('hex')}.command`);
  fs.writeFileSync(file, macSignInScript(file, argv, ended), { mode: 0o700 });
  await new Promise<void>((resolve, reject) => execFile('open', ['-a', 'Terminal', file], (e) => (e ? reject(new HttpError(500, "Couldn't open Terminal: " + e.message)) : resolve())));
  return ended;
}

/**
 * Checks a pasted xAI or Gemini key before saving it: its shape, then one free call (the models list).
 * Without fx (fake mode) only the shape is checked.
 */
export async function checkAgentKey(name: 'xai' | 'gemini', key: string, fx?: typeof fetch): Promise<void> {
  if (name === 'xai' && !/^xai-[\w-]{20,}$/.test(key)) throw new HttpError(400, 'That doesn’t look like an xAI API key. It starts with xai-.');
  if (name === 'gemini' && !/^AIza[\w-]{30,}$/.test(key)) throw new HttpError(400, 'That doesn’t look like a Gemini API key. It starts with AIza.');
  if (!fx) return;
  const res =
    name === 'xai'
      ? await fx('https://api.x.ai/v1/models', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15000) }).catch(() => null)
      : await fx('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!res) throw new HttpError(400, `Couldn't reach ${name === 'xai' ? 'xAI' : 'Google'} to check the key. Try again in a moment.`);
  if (res.status === 401 || res.status === 403 || res.status === 400) throw new HttpError(400, `${name === 'xai' ? 'xAI' : 'Google'} didn't accept that key.`);
  if (!res.ok) throw new HttpError(400, `${name === 'xai' ? 'xAI' : 'Google'} answered ${res.status}. Try again in a moment.`);
}

/**
 * One of the app's own request headers, x-surfers-<name>. Older phones and builds send x-ao-<name> (the Agent
 * Orchestrator name), which still counts when the new one is missing.
 */
export function header(req: Pick<http.IncomingMessage, 'headers'>, name: 'name' | 'relay' | 'token'): string | undefined {
  const v = req.headers['x-surfers-' + name] ?? req.headers['x-ao-' + name];
  return typeof v === 'string' ? v : undefined;
}

/** Is this a web link (http or https)? Anything else (file:, smb:, another app's own scheme) is never handed to the system to open. */
export function isWebLink(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Opens the link in the default browser. Best effort: if it fails, the printed link still works. Only http and https links. */
function openBrowser(url: string) {
  if (!isWebLink(url)) return void console.log('Not opened, only web links are: ' + oneLine(url.split(':')[0]).slice(0, 20));
  logOpen('in the browser', url.replace(/([?&#](t|token|code)=)[^&#]*/g, '$1…'));
  launchBrowser(url);
}

/** Starts the default browser on a link that was checked already. */
function launchBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  // explorer.exe answers 1 even when it opened the link, so only the others can say it failed.
  execFile(cmd, [url], (err) => err && !isWin && console.log('Could not open the browser. Open the link above yourself.'));
}

/** Where the background server's output goes: the Mac app's log folder (daemon.rs), or the data folder. */
const daemonLogDir = (dataDir: string) => (process.platform === 'darwin' ? macLogDir() : dataDir);

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  // The Mac app starts us inside Surfers.app. Everything we spawn without a folder of its own (claude doctor, installers,
  // login shells) would start there too, and a write inside an app bundle is what macOS reports as "Surfers was
  // prevented from modifying apps". The data folder is ours to write in.
  // Before anything reads it: the data folder of the Agent Orchestrator days moves to the Surfers one.
  if (!process.env.SURFERS_DATA_DIR && !isDev()) moveDataFolder({ ...dataFolders(), log: (l) => console.log(l) });
  // Tasks' scratch folders too (scratch.ts), so running tasks keep their temporary files.
  if (!process.env.SURFERS_SCRATCH_DIR && !isDev()) moveScratchRoot(os.tmpdir());
  moveOutOfAppBundle(defaultDataDir());
  // Before the state is read or anything starts: another server may have this folder (data-lock.ts).
  const other = claimDataDir(defaultDataDir());
  if (other !== undefined) {
    console.error(`${isDev() ? 'Surfers Dev' : 'Surfers'} is already running on ${defaultDataDir()} (process ${other}), so this one stopped before touching it. Quit that one first, or set SURFERS_DATA_DIR and SURFERS_PORT to run a separate one.`);
    process.exit(1);
  }
  process.on('exit', () => releaseDataDir(defaultDataDir()));
  if (isDev()) console.log(`Surfers Dev: its data is in ${defaultDataDir()}, apart from the app you use.`);
  startApp({ deferChores: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${chosenPort()} is already in use. Surfers is probably running already, as the app or from \`make start\` in a terminal. Quit that one and try again.`);
    } else console.error(e);
    process.exit(1);
  }).then((app) => {
    if (!app) return;
    console.log(`Surfers is running (${process.env.SURFERS_ENGINE === 'fake' ? 'fake engine' : 'Claude'}).`);
    // The background server's output goes to a log people attach to bug reports, so its link has no key in it. Started
    // any other way, whoever started it needs the whole link: the shell (which logs it without the key), or you.
    const background = process.env.SURFERS_DAEMON === '1';
    console.log('Open: ' + (background ? app.url.split('?')[0] : app.url));
    if (background) for (const f of ['sidecar.log', 'sidecar.prev.log']) void blankKeys(path.join(daemonLogDir(defaultDataDir()), f)).catch(() => undefined);
    app.tellDock();
    if (process.env.SURFERS_OPEN === '1') openBrowser(app.url);
    // Started and answering: from here on nothing a request or a background job throws may end the server (and cut
    // every running agent). It is logged and the server carries on. A failed start above still exits.
    const carryOn = (what: string) => (e: unknown) => {
      // Our own output is gone (whatever started us quit): there is nowhere to log to, so stop as before.
      if ((e as NodeJS.ErrnoException)?.code === 'EPIPE') process.exit(1);
      console.error(`[${what}]`, e);
    };
    process.on('unhandledRejection', carryOn('unhandled rejection'));
    process.on('uncaughtException', carryOn('uncaught error'));
    const stop = () => app.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    // Started by the Mac app: quit when the app goes away and closes our stdin.
    if (process.env.SURFERS_PARENT_PIPE === '1') {
      process.stdin.on('end', stop);
      // The app also writes "Action: {json}" when you press a button on one of our notifications.
      // And "Update: {json}" with how a check, download or install of a newer Surfers is going (app-update.ts).
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        if (line.startsWith('Update: ')) {
          try {
            app.appUpdates.report(JSON.parse(line.slice(8)));
          } catch {
            /* not ours */
          }
          return;
        }
        if (line.startsWith('Picked: ')) return answerShell(line.slice(8));
        if (line.startsWith('Notifications: ')) {
          try {
            shellNotifications(JSON.parse(line.slice(15)));
          } catch {
            /* not ours */
          }
          return;
        }
        if (!line.startsWith('Action: ')) return;
        try {
          void app.notifyAction(JSON.parse(line.slice(8)));
        } catch {
          /* not ours */
        }
      });
    }
  });
}

/**
 * Opens a folder the app already knows about in Finder (or the system file manager), or a file in its default app.
 * A file that would run when opened (a script, a program, an installer, an .app) is shown in Finder instead, so a
 * link in a file or a reply can only ever show it.
 */
function showFolder(dir: string) {
  if (wouldRun(dir)) return revealFile(dir);
  logOpen(isFolder(dir) ? 'in Finder' : 'in its app', dir);
  const [cmd, args] = process.platform === 'darwin' ? ['open', [dir]] : process.platform === 'win32' ? ['explorer.exe', [dir]] : ['xdg-open', [dir]];
  execFile(cmd, args, () => undefined);
  return { ok: true };
}

/** Opens a PDF in Preview on a Mac; anywhere else, in the computer's own app for PDFs. */
function openInPreview(file: string) {
  if (process.platform !== 'darwin' || !/\.pdf$/i.test(file)) return showFolder(file);
  logOpen('in Preview', file);
  execFile('open', ['-a', 'Preview', file], () => undefined);
  return { ok: true };
}

/** Opens a web link in the owner's own default browser, or with `open` (tests). Only http and https links. */
function openExternal(url: string, open: (url: string) => void = launchBrowser) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new HttpError(400, 'That is not a web address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'Only web links can be opened');
  logOpen('in the browser', u.origin + u.pathname);
  open(u.href);
  return { ok: true };
}

/** This Mac's app and macOS versions and its model ("MacBook Pro"), for what Surfers counts. Asked once per launch. */
async function macFacts(): Promise<{ appVersion?: string; osVersion?: string; model?: string }> {
  const run = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 5000 }, (err, out) => resolve(err ? '' : String(out).trim())));
  const appVersion = process.env.SURFERS_APP_VERSION || undefined;
  // Windows names itself in full ("Windows 11 Pro"); os.type() there is only "Windows_NT".
  if (process.platform !== 'darwin') return { appVersion, osVersion: (isWin ? os.version() : `${os.type()} ${os.release()}`).slice(0, 40) };
  const [osVersion, hw] = await Promise.all([run('sw_vers', ['-productVersion']), run('system_profiler', ['SPHardwareDataType'])]);
  const model = /Model Name:\s*(.+)/.exec(hw)?.[1]?.trim();
  return { appVersion, ...(osVersion ? { osVersion: 'macOS ' + osVersion } : {}), ...(model ? { model: model.slice(0, 40) } : {}) };
}

/** Which account a gallery request is about: one you have, or a new one with its name and limit. */
function accountPick(b: Record<string, unknown>): AccountPick {
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return { server: text(b.server), account: typeof b.account === 'string' ? b.account : undefined, current: text(b.current), limit: text(b.limit) };
}
