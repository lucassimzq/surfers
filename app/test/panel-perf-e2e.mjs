// The side panel opens and closes without dropping frames, over a long chat, and the chat keeps your place.
// Runs the built app on the fake engine in WebKit (what the Mac app runs in), or BROWSER=chrome.
// The test serves its own lead chat (220+ messages, task cards, code blocks) on top of the real state, then opens
// and closes the panel with the name pill, at the end of the chat and while reading further up, and records the time
// between frames (requestAnimationFrame) for each slide, and where the row being read sits after each frame. It also counts how often the chat's message list renders.
// Run: npm run build && node test/panel-perf-e2e.mjs   (or make panel-perf-e2e)
// TRACE=1 prints every frame of every slide.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { routeScene } from './scene-route.mjs';
import { testPort } from './test-port.mjs';
const pw = createRequire(import.meta.url)('playwright');
const engine = process.env.BROWSER || 'webkit';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-panel-'));
const dir = path.join(root, 'kl'); fs.mkdirSync(dir);
const g = (...a) => execFileSync('git', a, { cwd: dir });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const browser = engine === 'chrome' ? await pw.chromium.launch({ channel: 'chrome' }) : await pw[engine].launch();
const port = testPort(5800, 400);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: path.join(root, 'data'), SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; // set when an agent of the app runs this; the server would quit at once
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));

// ---------- the chat the test serves ----------
const T0 = Date.now() - 6 * 3600e3;
const scene = { pid: '', messages: [], tasks: [] };
let n = 0;
let lastState = 0, states = 0; // when the window last asked for the state, and how often
const msg = (role, extra = {}) => ({ id: 'pm' + ++n, projectId: scene.pid, role, text: '', at: T0 + n * 60e3, ...extra });
const CODE = '```ts\n' + Array.from({ length: 8 }, (_, j) => `const value${j} = items.filter((it) => it.projectId === project.id && it.unseen).map((it) => it.title); // line ${j}`).join('\n') + '\n```';
const reply = (i) => [
  `Reply ${i}. I read the chat code and the panel, then changed how the sheet narrows so the text doesn't rewrap on every frame. Here is what changed and why, in a few plain sentences that wrap over several lines at this width.`,
  i % 2 ? CODE : '- The panel slides in over the chat\n- The chat settles its width once\n- Your place in the chat stays where it was',
  `That is part ${i} done. **Next** I'll look at \`views.tsx\` and \`styles.css\` again and check the e2e scripts still pass.`,
].join('\n\n');
const run = { live: false, startedAt: T0, endedAt: T0 + 95e3, phases: [
  { title: 'Reading the brief', state: 'done', steps: ['Read views.tsx', 'Read styles.css'], startedAt: T0, endedAt: T0 + 30e3 },
  { title: 'Making the change', state: 'done', steps: ['Edited views.tsx'], startedAt: T0 + 30e3, endedAt: T0 + 80e3 },
] };
const task = (i) => ({ id: 'pt' + i, projectId: scene.pid, title: `Task ${i}: tidy part ${i} of the app`, brief: 'x', agent: 'claude', model: '', effort: 'medium', status: i % 3 ? 'ready' : 'working', busy: !(i % 3), line: 'Edited views.tsx.', steps: [], branch: 'fix/t' + i, dir: '', folders: [], worktrees: [], allowShell: false, createdAt: T0, updatedAt: T0 });
function build(pid) {
  scene.pid = pid;
  for (let i = 0; i < 20; i++) scene.tasks.push(task(i));
  for (let i = 0; i < 60; i++) {
    scene.messages.push(msg('user', { text: `Question ${i}: what about part ${i} of the panel and the chat?` }));
    scene.messages.push(msg('run', { run }));
    scene.messages.push(msg('assistant', { text: reply(i) }));
    if (i % 3 === 1) scene.messages.push(msg('card', { cardTaskId: 'pt' + ((i - 1) / 3) }));
  }
}

const res = { engine };
try {
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctxB.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('surfers-work', 'away'); // so the name opens and closes the whole column
    // Time spent in ResizeObserver callbacks (the chat's place keeping), per slide.
    window.__roMs = 0;
    const RO = window.ResizeObserver;
    window.ResizeObserver = class extends RO { constructor(cb) { super((...a) => { const t = performance.now(); cb(...a); window.__roMs += performance.now() - t; }); } };
    // Counts renders of the lead chat through React's devtools hook, with no help from the app: after each commit,
    // the chat's .chatbody fiber is a new object only when the chat rendered (a memoised chat that skipped keeps it).
    let last = null;
    window.__chatRenders = 0;
    const find = (f) => {
      for (const stack = [f]; stack.length; ) {
        const x = stack.pop();
        if (x.type === 'div' && x.memoizedProps?.className === 'chatbody') return x;
        if (x.sibling) stack.push(x.sibling);
        if (x.child) stack.push(x.child);
      }
      return null;
    };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true, isDisabled: false, renderers: new Map(), inject: () => 1, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id, root) {
        const f = find(root.current);
        if (f && last && f !== last) window.__chatRenders++;
        last = f;
      },
    };
  });
  // The scene goes on top of the real state, through the window's own small-change route (scene-route.mjs).
  await routeScene(page, (s) => {
    if (scene.pid) {
      s.tasks = [...scene.tasks, ...s.tasks];
      s.messages = [...scene.messages, ...s.messages];
      s.projects = s.projects.map((p) => (p.id === scene.pid ? { ...p, seenAt: Date.now() + 864e5 } : p));
      s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
    }
  }, { onServe: () => { lastState = Date.now(); states++; } });
  const r = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: JSON.stringify({ name: 'KL', folders: [dir] }) });
  const made = await r.text();
  assert.ok(r.ok, made);
  build(JSON.parse(made).id ?? (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-surfers-token': 'e2e' } })).json()).projects.find((p) => p.name === 'KL').id);
  await page.goto(`http://127.0.0.1:${port}/?t=e2e`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^KL\b/ }).first().click();
  // A task shows as a card, or as a thread under the message of yours that asked for it.
  await page.locator('.task-card, .wrow').first().waitFor();
  await page.waitForTimeout(1200);
  // The server sends a change or two in the first seconds (the project's folder looked at): a new state renders the
  // chat, which is not the panel's doing. Measure once the state has been quiet for 2 s;
  // the server's own update every 15 s can still land in a slide, so `slide` leaves its redraw out.
  for (let i = 0; i < 40 && Date.now() - lastState < 2000; i++) await page.waitForTimeout(250);
  console.log(`quiet ${Date.now() - lastState} ms after the last state, ${states} states so far`);
  if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS }); // for trying things out
  res.messages = await page.locator('[aria-label="Chat"] .chatcol > *').count();
  const sc = page.locator('[aria-label="Chat"] .scroll').first();

  // One slide: click the pill, then record every frame for a while. The first delta is the click to the first frame.
  const slide = async (label) => {
    const before = states;
    const r = await slideOnce(label);
    return { ...r, renders: Math.max(0, r.renders - (states - before)) };
  };
  const slideOnce = (label) => page.evaluate(async (label) => {
    const el = document.querySelector('[aria-label="Chat"] .scroll');
    const top = el.getBoundingClientRect().top;
    const rows = [...el.firstElementChild.children];
    const row = rows.find((r) => r.getBoundingClientRect().height > 0 && r.getBoundingClientRect().top >= top - 0.5);
    const y0 = row.getBoundingClientRect().top - top;
    const gap0 = el.scrollHeight - el.clientHeight - el.scrollTop;
    const renders0 = window.__chatRenders || 0;
    window.__roMs = 0;
    let worst = 0, maxGap = 0;
    const deltas = [];
    const t0 = performance.now();
    document.querySelector('.head-pill').click();
    await null; // React commits a click in a microtask queued before this one
    const tClick = performance.now() - t0; // React's work for the click, and any layout it forced
    void el.scrollHeight;
    const tLayout = performance.now() - t0 - tClick; // the layout left after that
    let last = t0;
    // Where things sit is read after each frame is drawn (a message posted from requestAnimationFrame), not in it,
    // which would force a layout before the chat's own corrections ran.
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      worst = Math.max(worst, row.isConnected ? Math.abs(row.getBoundingClientRect().top - el.getBoundingClientRect().top - y0) : 9999);
      maxGap = Math.max(maxGap, el.scrollHeight - el.clientHeight - el.scrollTop);
      xs.push(Math.round(document.querySelector('.panel-in').getBoundingClientRect().left)); // where it is drawn, however it moves
    };
    const xs = [];
    await new Promise((done) => {
      const f = (t) => {
        deltas.push(t - last); last = t;
        ch.port2.postMessage(0);
        if (t - t0 < 700) requestAnimationFrame(f); else setTimeout(done, 20);
      };
      requestAnimationFrame(f);
    });
    ch.port1.close();
    const after = row.isConnected ? row.getBoundingClientRect().top - el.getBoundingClientRect().top - y0 : 9999;
    return { label, deltas, xs, ro: window.__roMs, tClick, tLayout, worst, after, gap0, maxGap, renders: (window.__chatRenders || 0) - renders0 };
  }, label);
  // Per slide: the click to the first frame, the click to the first frame the panel moved in, the frames while it
  // moved (each step's time, and the biggest step as a share of the way: a slide that skips shows a big one).
  const sum = (s) => {
    const moving = s.xs.map((x, i) => i > 0 && x !== s.xs[i - 1]).map((m, i) => (m ? i : -1)).filter((i) => i >= 0);
    const travel = Math.max(...s.xs) - Math.min(...s.xs) || 1;
    const slide = moving.map((i) => s.deltas[i]);
    const sorted = [...slide].sort((a, b) => a - b);
    return {
      first: Math.round(s.deltas[0]),
      start: Math.round(s.deltas.slice(0, (moving[0] ?? 0) + 1).reduce((a, b) => a + b, 0)),
      slideMax: Math.round(Math.max(0, ...slide)),
      slideP95: Math.round(sorted[Math.floor(sorted.length * 0.95)] || 0),
      slow: slide.filter((x) => x > 25).length,
      steps: slide.length,
      bigStep: Math.round((Math.max(0, ...moving.map((i) => Math.abs(s.xs[i] - s.xs[i - 1]))) / travel) * 100),
      moved: Math.round(s.worst * 10) / 10,
      settledOff: Math.round(s.after * 10) / 10,
      maxGap: Math.round(s.maxGap),
      renders: s.renders,
    };
  };
  const runs = [];
  const go = async (label) => {
    const s = await slide(label);
    if (process.env.TRACE) console.log(label, `click ${Math.round(s.tClick)}ms, layout ${Math.round(s.tLayout)}ms, resize observers ${Math.round(s.ro)}ms, frames`, s.deltas.map((x) => Math.round(x)).join(' '), '| panel x', s.xs.slice(0, 8).join(' '));
    runs.push({ label, ...sum(s), gap0: Math.round(s.gap0) });
    await page.waitForTimeout(400);
  };
  // Frames with nothing going on, to compare with.
  res.idle = await page.evaluate(() => new Promise((done) => {
    const d = []; let last = performance.now();
    const f = (t) => { d.push(t - last); last = t; if (d.length < 40) requestAnimationFrame(f); else done(Math.round(d.slice(2).reduce((a, b) => Math.max(a, b), 0))); };
    requestAnimationFrame(f);
  }));
  // Warm up once (first mount of the panel's content).
  await go('warm open'); await go('warm close');
  for (let i = 0; i < 3; i++) { await go('open at end'); await go('close at end'); }
  // Further up, reading.
  const b = await sc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -600); await page.waitForTimeout(40); }
  await page.waitForTimeout(1000);
  for (let i = 0; i < 3; i++) { await go('open reading'); await go('close reading'); }
  res.runs = runs;
  // Reduced motion: no slide, a fade only.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  await page.waitForTimeout(400); // the last slide is over
  const rm = await slide('reduced open');
  res.reducedMoved = new Set(rm.xs).size > 1;
  res.reducedOpen = await page.locator('.panel.in .panel-in').evaluate((el) => getComputedStyle(el).visibility === 'visible');
} catch (e) { if (process.env.SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.SHOTS, 'panel-perf-failed.png') }); throw e; } finally { await browser.close(); server.kill(); }

console.table(res.runs);
const pick = (re) => res.runs.filter((x) => re.test(x.label) && !/warm/.test(x.label));
const worstOf = (k, re = /./) => Math.max(...pick(re).map((x) => x[k]));
const summary = {
  engine, messages: res.messages, idleFrameMax: res.idle,
  firstFrameMax: worstOf('first'), startMax: worstOf('start'), slideFrameMax: worstOf('slideMax'), slideP95Max: worstOf('slideP95'),
  slowFramesMax: worstOf('slow'), bigStepMax: worstOf('bigStep'), rendersMax: worstOf('renders'),
  readingMoved: worstOf('moved', /reading/), readingSettledOff: Math.max(...pick(/reading/).map((x) => Math.abs(x.settledOff))), endGap: worstOf('maxGap', /at end/),
};
console.log(JSON.stringify(summary));
if (process.env.NO_ASSERT) process.exit(0);
// How smooth it looks, for a real Mac. SMOOTH_STRICT=0 skips only these three: GitHub's Macs drop frames with nothing going on.
if (process.env.SMOOTH_STRICT !== '0') {
  assert.ok(summary.bigStepMax <= 50, `the slide never skips ahead: at most half the way in one frame (${summary.bigStepMax}%)`);
  assert.ok(summary.slowFramesMax <= 2, `at most 2 slow frames (over 25ms) while the panel moves (${summary.slowFramesMax})`);
  assert.ok(summary.startMax <= 250, `the panel starts moving within 250ms of the click (${summary.startMax}ms)`);
}
assert.ok(!res.reducedMoved && res.reducedOpen, 'with reduced motion the panel fades in without sliding');
assert.equal(summary.rendersMax, 0, 'opening and closing the panel does not render the chat again');
assert.ok(summary.readingMoved <= 2 && summary.readingSettledOff <= 2, `the row being read stays put on every frame (moved ${summary.readingMoved}px at worst, ${summary.readingSettledOff}px once settled)`);
assert.ok(summary.endGap <= 1, `at the end of the chat it stays at the end (${summary.endGap}px off)`);
console.log(`The side panel slides smoothly (${engine}).`);
