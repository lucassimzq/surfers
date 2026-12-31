// Every browser test (test/<name>-e2e.mjs), what it covers, and which ones to run for a change (e2e-run.mjs, `make e2e`).
//
// covers  the source files it is about (paths under src/, * matches anything but a slash). A new screen or test gets a
//         line here; test/e2e-list.test.ts fails when one is missing.
// tour    walks every main screen, so it runs when a file that all screens share changes, or one no test covers.
// alone   measures time or frames, so it runs on its own after the others.
// needs   'relay' (its own local relay: relay/node_modules), 'chrome' (Google Chrome), 'sandbox' (Docker with a sandbox
//         image). Without it the test is skipped, and the run says so.
// byName  never picked and not in the full set: it needs something you start yourself (Docker, `make relay-dev`).
import path from 'node:path';

export const E2E = {
  accounts: { covers: ['ui/app-accounts.tsx', 'ui/mcp-gallery.tsx', 'ui/settings.tsx', 'shared/app-accounts.ts', 'server/accounts.ts', 'server/mcp.ts', 'server/grafana-mcp.ts'] },
  'ai-account': { covers: ['ui/agents.tsx', 'ui/connect-stage.ts', 'shared/ai-account.ts', 'server/sign-in-errors.ts'] },
  'artifact-window': { covers: ['ui/artifact-window.tsx', 'ui/artifact-place.ts', 'ui/artifact.tsx', 'shared/artifact-notes.ts', 'shared/page-frame.ts'] },
  'artifact-close': { covers: ['ui/artifact-window.tsx', 'ui/pr-workspace.tsx', 'ui/App.tsx'] },
  attach: { covers: ['ui/attach.tsx', 'ui/sent-previews.ts'] },
  'box-room': { covers: ['ui/ui.tsx', 'ui/box-motion.ts', 'ui/editor.tsx'] },
  'box-grow': { covers: ['ui/box-motion.ts', 'ui/editor.tsx', 'ui/attach.tsx'], alone: true },
  'chat-jump': { covers: ['ui/palette.tsx', 'ui/msg-index.ts', 'ui/find.tsx'] },
  'chat-pin': { covers: ['ui/live-text.ts', 'ui/scrollbars.ts', 'ui/working.tsx'] },
  'chat-scroll': { covers: ['ui/crew-chat.tsx', 'ui/msg-index.ts', 'ui/scoped-ctx.ts'] },
  'chat-send': { covers: ['ui/lift.ts', 'ui/pending-send.ts', 'ui/last-sent.ts', 'ui/editor.tsx'] },
  choices: { covers: ['ui/reply-format.ts', 'ui/pending-answer.ts', 'ui/forms.tsx', 'ui/artifact.tsx', 'shared/forms.ts', 'shared/chat-artifacts.ts'] },
  'code-copy': { covers: ['ui/copy-ui.tsx', 'ui/markdown.ts', 'shared/syntax.ts'] },
  computers: { covers: ['ui/computers.tsx'], byName: 'needs Docker (make devices-e2e)' },
  connect: { covers: ['ui/agents.tsx', 'ui/connect-stage.ts', 'ui/install-bar.tsx', 'ui/dialogs.tsx', 'shared/install-plan.ts'] },
  'control-scale': { covers: ['ui/crew-chat.tsx', 'ui/details.tsx', 'ui/frame.tsx', 'ui/job.tsx'], tour: true },
  corners: { covers: ['ui/frame.tsx', 'ui/details.tsx', 'ui/pane.tsx'], tour: true },
  drop: { covers: ['ui/attach.tsx'] },
  dropdowns: { covers: ['ui/menu.tsx', 'ui/remote-accounts.tsx'], tour: true },
  'work-mark': { covers: ['ui/work-mark.tsx', 'ui/working.tsx', 'shared/job-look.ts'] },
  frost: { covers: ['ui/making.ts', 'ui/artifact.tsx', 'server/page-writing.ts', 'server/live-text.ts', 'server/frame-server.ts'] },
  find: { covers: ['ui/find.tsx', 'shared/find.ts', 'shared/page-frame.ts'] },
  'group-squeeze': { covers: ['ui/groups.tsx', 'ui/threads.tsx'] },
  'handoff-wait': { covers: ['ui/crew-talk.tsx', 'shared/handoff-wait.ts'] },
  highlight: { covers: ['ui/motion.tsx', 'ui/settings.tsx', 'ui/inspector.tsx'] },
  'icon-centre': { covers: ['ui/lucide.ts', 'ui/brand-icons.ts', 'ui/agent-logos.ts', 'ui/cat-svg.tsx', 'ui/avatar.tsx'], tour: true },
  'join-wait': { covers: ['ui/sign-in.tsx', 'ui/devices-settings.tsx', 'shared/join-wait.ts', 'server/relay-link.ts'], needs: 'relay' },
  lifecycle: { covers: ['ui/task-cards.tsx', 'ui/task-prs.tsx', 'ui/task-report.tsx', 'shared/next-steps.ts', 'shared/task-meta.ts'] },
  'live-reply': { covers: ['ui/working.tsx', 'ui/live-text.ts', 'ui/state-apply.ts'] },
  talk: { covers: ['ui/talk.ts', 'ui/talk-bar.tsx', 'ui/editor.tsx', 'shared/said.ts'] },
  'talk-while': { covers: ['ui/app-sent.tsx', 'ui/ui.tsx', 'shared/live.ts', 'server/live-chats.ts'] },
  'job-reports': { covers: ['ui/app-sent.tsx', 'ui/runs.tsx', 'shared/app-sent.ts'] },
  'quiet-lines': { covers: ['shared/pr-line.ts', 'shared/data-line.ts', 'server/quiet-lines.ts', 'ui/app-sent.tsx', 'ui/task-report.tsx', 'ui/msg-index.ts'] },
  memory: { covers: ['ui/memory.tsx', 'shared/memory.ts', 'server/memory.ts', 'server/memory-log.ts', 'server/memory-tidy.ts', 'ui/details.tsx'] },
  'local-models': { covers: ['ui/image-makers.tsx'] },
  'long-chat-scroll': { covers: ['ui/scrollbars.ts', 'ui/msg-index.ts'] },
  'md-artifact': { covers: ['ui/markdown.ts', 'ui/artifact.tsx', 'ui/file-viewer.tsx', 'ui/review-syntax*.ts', 'shared/syntax.ts'] },
  reactions: { covers: ['ui/reaction.tsx', 'shared/reactions.ts', 'server/reactions.ts'] },
  'message-buttons': { covers: ['ui/message-keys.ts', 'ui/reply-format.ts'] },
  'my-browser': { covers: ['ui/pane.tsx', 'ui/screen-watch.ts', 'shared/my-browser.ts', 'server/mac-browser.ts'], needs: 'chrome' },
  'native-feel': { covers: ['ui/hands.ts', 'ui/pops.ts', 'ui/lists.ts', 'ui/page-keys.ts', 'ui/menu-bar.ts', 'ui/mac.ts', 'ui/drag-out.ts', 'ui/tooltip.ts', 'ui/side-list.tsx'], tour: true },
  'page-rules': { covers: ['server/frame-server.ts', 'ui/page-src.ts', 'ui/page-tap.ts', 'shared/page-frame.ts'] },
  'panel-perf': { covers: ['ui/frame.tsx', 'ui/scoped-ctx.ts'], alone: true },
  'pdf-artifact': { covers: ['ui/pdf-view.tsx', 'shared/pdf-zoom.ts'] },
  pins: { covers: ['ui/latest-list.tsx', 'ui/palette.tsx', 'shared/order.ts', 'shared/unread.ts'] },
  grow: { covers: ['ui/grow.ts', 'ui/artifact-window.tsx', 'ui/pops.ts', 'ui/frame.tsx'] },
  places: { covers: ['ui/travel.ts', 'ui/work.tsx', 'ui/side-list.tsx'] },
  'plain-chat': { covers: ['ui/crew-chat.tsx', 'shared/crew-chat.ts', 'shared/bot-threads.ts'] },
  'plus-menu': { covers: ['ui/usage.tsx', 'ui/side-dock.tsx', 'ui/menu.tsx'], needs: 'chrome' },
  'pr-link': { covers: ['ui/pr-link.tsx', 'ui/task-prs.tsx', 'shared/pr-link.ts', 'shared/links.ts', 'server/pr-cards.ts'] },
  'pr-workspace': { covers: ['ui/pr-workspace.tsx', 'ui/pr-tabs.tsx', 'ui/pr-files.ts', 'ui/pr-file-view.tsx', 'ui/diff-view.tsx', 'ui/task-prs.tsx', 'ui/pr-ask.ts', 'ui/review-colour.ts', 'shared/pr-*.ts'] },
  'profile-switch': { covers: ['ui/profiles.ts', 'ui/chat-place.tsx', 'ui/active-remote.ts', 'ui/api.ts', 'ui/remote-accounts.tsx', 'ui/live-text.ts', 'ui/pending-send.ts', 'ui/storage.ts', 'server/state-delta.ts', 'server/remote-accounts.ts'] },
  progress: { covers: ['ui/runs.tsx', 'shared/progress.ts', 'shared/plain-step.ts', 'server/telling.ts'] },
  relay: { covers: ['server/relay-link.ts'], byName: 'needs `make relay-dev` running (make relay-e2e)' },
  'remote-accounts': { covers: ['ui/remote-accounts.tsx', 'ui/active-remote.ts', 'ui/surf.tsx', 'server/remote-accounts.ts', 'server/relay-link.ts'], needs: 'relay' },
  review: { covers: ['ui/lazy-screen.tsx', 'ui/per-list.ts', 'ui/groups.tsx', 'ui/routines.tsx', 'ui/scoped-ctx.ts', 'ui/box-focus.ts'] },
  'sandbox-offline': { covers: ['ui/computers.tsx'] },
  'sandbox-screen': { covers: ['ui/computers.tsx', 'ui/pane.tsx', 'ui/screen-watch.ts', 'server/sandbox-network.ts', 'server/sandbox-proxy.ts'], needs: 'sandbox' },
  scale: { covers: ['ui/msg-index.ts', 'ui/state-apply.ts', 'server/store.ts'], alone: true },
  'server-down': { covers: ['ui/api.ts', 'ui/load-failed.tsx'] },
  settings: { covers: ['ui/settings.tsx', 'ui/set-row.tsx', 'ui/agents.tsx', 'ui/image-makers.tsx', 'ui/devices-settings.tsx', 'ui/usage-settings.tsx', 'ui/app-update.tsx', 'shared/updates.ts', 'server/updates.ts'] },
  setup: { covers: ['ui/setup.tsx', 'shared/setup.ts'] },
  side: { covers: ['ui/App.tsx', 'ui/side-list.tsx', 'ui/side-dock.tsx', 'shared/side.ts', 'shared/spaces.ts', 'shared/order.ts'] },
  'side-classic': { covers: ['ui/App.tsx', 'ui/side-list.tsx', 'ui/side-look.ts', 'ui/side-dock.tsx', 'shared/side.ts'] },
  spacing: { covers: ['ui/runs.tsx', 'ui/task-cards.tsx', 'ui/reply-format.ts'] },
  speed: { covers: ['ui/per-list.ts', 'ui/state-apply.ts'], alone: true },
  'task-branch': { covers: ['ui/crew-chat.tsx', 'ui/task-names.ts', 'shared/crew-chat.ts', 'shared/bot-threads.ts'] },
  tap: { covers: ['ui/tap.tsx', 'ui/offers.ts', 'ui/task-cards.tsx', 'ui/pending-send.ts', 'shared/next-steps.ts'] },
  'thread-artifact-split': { covers: ['ui/threads.tsx', 'ui/groups.tsx', 'ui/artifact-window.tsx'], needs: 'chrome' },
  updates: { covers: ['ui/update-card.tsx', 'ui/app-update.tsx', 'ui/side-dock.tsx', 'shared/updates.ts', 'server/updates.ts', 'server/update-tools.ts', 'server/app-update.ts'] },
  tooltips: { covers: ['ui/tooltip.ts'], tour: true },
  usage: { covers: ['ui/token-usage.tsx', 'shared/token-use.ts'] },
  'third-party': { covers: ['ui/agents.tsx', 'ui/usage-settings.tsx', 'shared/api-presets.ts', 'server/opencode.ts', 'server/openrouter.ts', 'server/api-endpoints.ts'] },
  'usage-tab': { covers: ['ui/usage-settings.tsx', 'ui/usage.tsx', 'shared/usage-*.ts'] },
  'wide-code': { covers: ['ui/markdown.ts'] },
  work: { covers: ['ui/work.tsx', 'ui/job.tsx', 'ui/frame.tsx', 'ui/details.tsx', 'shared/task-sections.ts'] },
  window: { covers: ['ui/dialogs.tsx', 'ui/api.ts', 'ui/draft-keep.ts', 'ui/box-focus.ts', 'ui/App.tsx'] },
};

/** Files that draw parts of every screen: a change there is matched by the class names on the changed lines, plus the tour. */
export const SHARED = ['ui/App.tsx', 'ui/views.tsx', 'ui/ui.tsx', 'ui/styles.css', 'ui/menu.tsx', 'ui/motion.tsx', 'ui/frame.tsx'];

/** What runs the tests, so a change here isn't a change to any of them. */
const RUNNER = ['test/e2e-run.mjs', 'test/e2e-list.mjs', 'test/known-bad.mjs', 'test/test-port.mjs', 'test/stand-in-apps.mjs'];

const matches = (glob, file) => new RegExp('^' + glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$').test(file);
export const testsOf = (file) => Object.keys(E2E).filter((n) => E2E[n].covers.some((g) => matches(g, file)));

/** A class name says something about a change only when few tests and few source files use it (`pin-btn`, not `row`). */
const FEW_TESTS = 6;
const FEW_FILES = 2;
const uses = (text, cls) => new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text);

/**
 * The browser tests a change needs, each with the reason. `files` are paths under src/ (ui/…, shared/…, server/…) or
 * test/…; `classes` the class names on changed lines of the shared files; `read(path)` gives a file's text.
 */
export function pickTests({ files, classes = [], read, uiFiles = [] }) {
  const picked = new Map();
  const add = (names, why) => { for (const n of names) if (E2E[n] && !E2E[n].byName && !picked.has(n)) picked.set(n, why); };
  const own = (f) => /^test\/(.+)-e2e\.mjs$/.exec(f)?.[1];
  add(files.map(own).filter(Boolean), 'the test itself changed');
  const names = Object.keys(E2E);
  const texts = new Map(names.map((n) => [n, read(`test/${n}-e2e.mjs`)]));
  for (const f of files) if (/^test\/[\w-]+\.mjs$/.test(f) && !own(f) && !RUNNER.includes(f)) add(names.filter((n) => texts.get(n).includes(path.basename(f))), f);
  for (const f of files) add(testsOf(f), f);
  const sources = new Map(uiFiles.map((f) => [f, read(f)]));
  for (const c of new Set(classes)) {
    const by = names.filter((n) => uses(texts.get(n), c));
    if (by.length <= FEW_TESTS) add(by, `.${c}`);
    const inFiles = uiFiles.filter((f) => !SHARED.includes(f) && uses(sources.get(f), c));
    if (inFiles.length <= FEW_FILES) for (const f of inFiles) add(testsOf(f), `.${c} in ${f}`);
  }
  const ui = files.filter((f) => f.startsWith('ui/'));
  const wide = ui.find((f) => SHARED.includes(f)) ?? ui.find((f) => !testsOf(f).length);
  if (wide) add(names.filter((n) => E2E[n].tour), `${wide}, which many screens share`);
  return picked;
}

/** Class names on the changed lines of a stylesheet (the rule each line sits in) and of a component (nearby markup). */
export function changedClasses(file, text, lines) {
  const all = text.split('\n');
  const found = new Set();
  const take = (s) => { for (const m of s.matchAll(file.endsWith('.css') ? /\.([a-z][\w-]*)/g : /(?<=["'`\s])([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?=["'`\s])/g)) found.add(m[1]); };
  for (const n of lines) {
    let at = n - 1;
    if (file.endsWith('.css')) while (at > 0 && !(all[at] ?? '').includes('{')) at--;
    take((all[at] ?? '').split('{')[0] + (file.endsWith('.css') ? '' : all[at] ?? ''));
  }
  return [...found];
}

/** The new-file line numbers a `git diff -U0` touches. */
export function changedLines(diff) {
  const out = [];
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const from = Number(m[1]);
    const n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < Math.max(n, 1); i++) out.push(from + i);
  }
  return out;
}
