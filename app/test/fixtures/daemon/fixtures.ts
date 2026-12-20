// The daemon's wire contract with Surfers Build (build-app/, Rust + GPUI), frozen as typed examples. tsc checks each
// one against the daemon's own types (tsconfig.contract.json), daemon-contract.test.ts writes them out as the .json
// files next to this one and fails when those drift, and build-app/crates/daemon-client/tests/fixtures.rs reads the
// same .json files with serde. Change a shape here, run `UPDATE_FIXTURES=1 npx vitest run test/daemon-contract.test.ts`,
// then make build-check. contract.json lists the keys the Rust client can't do without; the test checks the real
// daemon sends them.
import type { StateDeltaResponse } from '../../../src/server/state-delta.js';
import type { BackgroundJob, DiffText, LiveText, Message, PrCheck, Project, PullRequest, Snapshot, Task, TaskChanges } from '../../../src/shared/types.js';

const AT = 1_766_217_600_000;

/** <dataDir>/runtime.json, written by the daemon (main.ts) once it listens. */
export const runtime = { port: 4317, token: 'tok_fixture', pid: 4242, buildId: 'b_fixture', persistent: true };

export const project: Project = {
  id: 'p_build',
  kind: 'bot',
  name: 'Surfers Dev',
  job: 'Work on every surfers request',
  face: 'k',
  avatar: 'tuxedo',
  folders: [{ path: '/Users/me/code/surfers', name: 'surfers', isGit: true, host: 'github', owner: 'heysurfers', repo: 'surfers' }],
  agent: 'claude',
  model: 'claude-opus-5-5',
  effort: 'high',
  leadBusy: false,
  pending: [],
  createdAt: AT,
  lastActivity: AT + 60_000,
  lastLine: 'Working on 1 thing',
  space: 'build',
};

export const personal: Project = {
  id: 'p_life',
  kind: 'bot',
  name: 'Spending Tracker',
  face: 'r',
  folders: [],
  model: '',
  effort: 'medium',
  leadBusy: false,
  pending: [],
  createdAt: AT,
  lastActivity: AT,
  lastLine: 'Nothing running',
};

export const task: Task = {
  id: 't_gpui',
  projectId: 'p_build',
  title: 'Build Surfers Build in GPUI',
  brief: 'Bootstrap build-app/',
  agent: 'claude',
  model: 'claude-opus-5-5',
  effort: 'high',
  status: 'working',
  busy: true,
  line: 'Writing the diff view',
  steps: ['Edit diff.rs'],
  branch: 'feature/surfers-build-app-rust-gpui',
  dir: '/Users/me/Library/Application Support/Surfers/tasks/t_gpui',
  folders: ['/Users/me/code/surfers'],
  worktrees: [
    {
      folderPath: '/Users/me/code/surfers',
      folderName: 'surfers',
      path: '/Users/me/code/surfers/.surfers/worktrees/feature-surfers-build-app-rust-gpui',
      baseBranch: 'main',
      baseCommit: '6af5399',
      merged: false,
      changed: ['build-app/Cargo.toml'],
    },
  ],
  allowShell: false,
  createdAt: AT,
  updatedAt: AT + 60_000,
  checklist: [
    { text: 'Daemon space contract', done: true },
    { text: 'Three-pane cockpit', done: false },
  ],
  nextSteps: [{ label: 'Open PR', recommended: true }, { label: 'Take screenshots' }],
  question: { id: 'q_1', kind: 'permission', text: 'Run cargo build?', options: ['Allow', 'Always allow', 'Deny'], detail: 'cargo build -p surfers-build' },
  hasChanges: true,
};

export const messages: Message[] = [
  { id: 'm_user', projectId: 'p_build', taskId: 't_gpui', role: 'user', text: 'Build the cockpit', at: AT, delivery: 'read' },
  {
    id: 'm_run',
    projectId: 'p_build',
    taskId: 't_gpui',
    role: 'run',
    text: '',
    at: AT + 1000,
    run: { live: true, startedAt: AT + 1000, phases: [{ title: 'Reading the daemon', state: 'done', steps: ['Read main.ts', 'Read state-delta.ts'] }, { title: 'Building it', state: 'live', steps: ['Edit main.rs'] }] },
  },
  { id: 'm_reply', projectId: 'p_build', taskId: 't_gpui', role: 'assistant', text: 'Pick one:\n\n> [!CHOOSE] Which layout?\n> - A · Three panes (recommended)\n> - B · Two panes', at: AT + 2000, by: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } },
  { id: 'm_art', projectId: 'p_build', taskId: 't_gpui', role: 'artifact', text: 'Cockpit mock', at: AT + 3000, attachments: [{ id: 'f_mock', name: 'cockpit.html', size: 2048, mime: 'text/html' }], artifact: {} },
];

export const pr: PullRequest = {
  id: 'pr_134',
  projectId: 'p_build',
  taskId: 't_gpui',
  folderName: 'surfers',
  host: 'github',
  number: 134,
  url: 'https://github.com/heysurfers/surfers/pull/134',
  title: 'Build Surfers Build in GPUI',
  state: 'open',
  checks: 'pass',
  branch: 'feature/surfers-build-app-rust-gpui',
  base: 'main',
  mergeable: 'clean',
  updatedAt: AT + 60_000,
};

export const job: BackgroundJob = {
  id: 'j_build',
  projectId: 'p_build',
  taskId: 't_gpui',
  label: 'cargo build',
  command: 'cargo build -p surfers-build',
  cwd: 'build-app',
  status: 'running',
  startedAt: AT + 5000,
  tail: '   Compiling gpui v0.3.0\n   Compiling surfers-build v0.1.0',
};

const snapshot: Snapshot = {
  projects: [project, personal],
  tasks: [task],
  messages,
  prs: [pr],
  notes: [],
  jobs: [job],
  groups: [{ id: 'g_team', name: 'Surfers team', members: ['p_build'], createdAt: AT, lastActivity: AT, lastLine: 'No threads yet' }],
  threads: [],
  usage: { claude: { session: { pct: 42, resetsAt: AT + 3_600_000 }, week: { pct: 18, resetsAt: AT + 6 * 86_400_000 }, checkedAt: AT } },
  daemon: { buildId: 'b_fixture', persistent: true },
};

/** GET /api/state/window: the first full copy. */
export const stateWindowFull: StateDeltaResponse = { full: true, cursor: 'e1:7', state: snapshot };

/** GET /api/state/window?since=e1:7: only what changed. */
export const stateWindowDelta: StateDeltaResponse = {
  full: false,
  cursor: 'e1:8',
  collections: {
    tasks: { upsert: [{ ...task, status: 'needs', busy: false, line: 'Needs you: Run cargo build?' }] },
    messages: { upsert: [{ id: 'm_done', projectId: 'p_build', taskId: 't_gpui', role: 'assistant', text: 'Built it.', at: AT + 9000 }], moveToEnd: ['m_run'] },
    jobs: { remove: ['j_build'] },
  },
  values: { daemon: { buildId: 'b_fixture', persistent: true } },
  sizes: { tasks: 1, messages: 5, jobs: 0 },
};

/** Nothing changed since the cursor. */
export const stateWindowUnchanged: StateDeltaResponse = { full: false, cursor: 'e1:8', unchanged: true };

/** One "live" event on /api/events: words of a reply still being written (live-text.ts, every 80 ms at most). */
export const live: LiveText[] = [
  { key: 'task:t_gpui', turn: 'lt1', text: 'Writing the' },
  { key: 'task:t_gpui', turn: 'lt1', text: 'Writing the diff view now.', replacedBy: 'm_done' },
  { key: 'lead:p_build', turn: 'lt2', text: '', clear: true },
];

/** The /api/events stream as the daemon writes it: "changed" pokes, live words, data writes and pings. */
export const eventsSse = [
  'data: changed',
  '',
  ...live.flatMap((ev) => ['data: live ' + JSON.stringify(ev), '']),
  'data: data:p_build',
  '',
  'data: agents',
  '',
  ': ping',
  '',
  '',
].join('\n');

/** The /api/shell/events stream (main.ts): Dock badge, notifications routed by space, taking them back. */
export const shellSse = [
  'data: Badge: 1',
  '',
  'data: Notify: ' + JSON.stringify({ id: 'needs:t_gpui:q_1', kind: 'needs', category: 'NEEDS_PERMISSION', projectId: 'p_build', taskId: 't_gpui', askId: 'q_1', title: 'Build Surfers Build in GPUI', body: 'Needs you: cargo build -p surfers-build', space: 'build', open: 'surfers-build://task/t_gpui' }),
  '',
  'data: Unnotify: ["needs:t_gpui:q_1"]',
  '',
  '',
].join('\n');

/** GET /api/tasks/:id/changes */
export const taskChanges: TaskChanges = {
  taskId: 't_gpui',
  repos: [
    {
      taskId: 't_gpui',
      folderName: 'surfers',
      branch: 'feature/surfers-build-app-rust-gpui',
      baseBranch: 'main',
      files: [
        { path: 'build-app/Cargo.toml', added: 24, removed: 0, status: 'A' },
        { path: 'app/src/shared/space.ts', added: 60, removed: 0, status: 'A' },
        { path: 'Makefile', added: 12, removed: 1, status: 'M' },
      ],
      uncommitted: 1,
    },
  ],
};

/** GET /api/tasks/:id/changes/file?folder=&path= */
export const diffText: DiffText = {
  diff: [
    'diff --git a/Makefile b/Makefile',
    'index 1111111..2222222 100644',
    '--- a/Makefile',
    '+++ b/Makefile',
    '@@ -153,3 +153,4 @@ check: typecheck test relay-check style-check',
    ' ##@ Checks',
    '-check: typecheck test relay-check style-check',
    '+check: typecheck test relay-check style-check build-check',
    '+build-check: ## Check and test Surfers Build',
    ' style-check:',
    '',
  ].join('\n'),
};

/** GET /api/prs/:id/checks */
export const prChecks: { checks: PrCheck[]; summary: PullRequest['checks']; at: number } = {
  checks: [
    { id: 'c1', name: 'App', app: 'GitHub Actions', state: 'pass', job: 101 },
    { id: 'c2', name: 'Surfers Build', app: 'GitHub Actions', state: 'running', job: 102 },
  ],
  summary: 'pending',
  at: AT + 60_000,
};

/** Every fixture, by the file it is written to. */
export const FIXTURES: Record<string, unknown> = {
  'runtime.json': runtime,
  'state-window-full.json': stateWindowFull,
  'state-window-delta.json': stateWindowDelta,
  'state-window-unchanged.json': stateWindowUnchanged,
  'task-changes.json': taskChanges,
  'diff-text.json': diffText,
  'pr-checks.json': prChecks,
  'events.sse': eventsSse,
  'shell-events.sse': shellSse,
};
