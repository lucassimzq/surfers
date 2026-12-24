import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type Permission, type PreCheck, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { Scratch } from '../src/server/scratch';
import { riskOf, riskyCommand, scratchOnly, type TaskPaths } from '../src/server/safe-commands';
import { scratchRule } from '../src/server/prompts';

// Skipped on Windows for now: the ask-first rules only know Mac paths so far.
const WIN = process.platform === 'win32';

/* Each task's scratch folder (its TMPDIR): passed to the agent, cleared by the app, and deletes in it never ask. */

const OLD = "Delete these folders? rm can't be undone.";

let tmp: string;
let task: TaskPaths;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scratch-')));
  const scratch = path.join(tmp, 'tasks', 't_1');
  fs.mkdirSync(scratch, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'work'));
  // The task started after these were made, so none of them is its own.
  task = { scratch, cwd: path.join(tmp, 'work'), since: Date.now() + 60_000 };
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('deletes inside the scratch folder', () => {
  it.skipIf(WIN)('never ask, however the folder is named', () => {
    for (const c of [
      'rm -rf $TMPDIR/out',
      'rm -rf "$TMPDIR/shots"',
      'rm -rf ${TMPDIR}/a $TMP/b $TEMP/c',
      `rm -rf ${task.scratch}/build && rm ${task.scratch}/x.txt`,
      'rm -rf $TMPDIR/*',
      'cd $TMPDIR && rm -rf build',
      'rmdir $TMPDIR/empty',
      'rm -rf "$TMPDIR"',
    ]) {
      expect(scratchOnly(c, task), c).toBe(true);
      expect(riskOf(c, task), c).toBeUndefined();
    }
  });

  it.skipIf(WIN)('ask with the old warning when the path gets out', () => {
    fs.symlinkSync(task.cwd, path.join(task.scratch, 'link'));
    fs.mkdirSync(path.join(tmp, 'tasks', 't_2'));
    for (const c of [
      'rm -rf $TMPDIR/..',
      'rm -rf $TMPDIR/../..',
      `rm -rf ${task.scratch}/../t_2`,
      'rm -rf $TMPDIR/link',
      'rm -rf $TMPDIR/link/..',
      'rm -rf $TMPDIR*',
      'rm -rf $TMPDIR/*/x',
      'rm -rf $TMPDIR/$OTHER',
      'cd $TMPDIR/.. && rm -rf *',
      'sudo rm -rf $TMPDIR/x',
    ]) {
      expect(scratchOnly(c, task), c).toBe(false);
      expect(riskyCommand(c, task), c).toBe(OLD);
    }
    // The folders holding the scratch folder are never the task's own, even ones made after it started.
    expect(riskyCommand('rm -rf $TMPDIR/..', { ...task, since: 0 })).toBe(OLD);
  });

  it.skipIf(!WIN)('never ask on Windows either, in any of the ways a path is written there', () => {
    // As Git Bash writes it (/c/Users/me/…) and with forward slashes (C:/Users/me/…).
    const fwd = task.scratch.replace(/\\/g, '/');
    const bash = '/' + fwd[0].toLowerCase() + fwd.slice(2);
    for (const c of [
      'rm -rf $TMPDIR/out',
      'rm -rf "$TMPDIR/shots"',
      'rm -rf ${TMPDIR}/a $TMP/b $TEMP/c',
      'rm -rf $TMPDIR/*',
      'cd $TMPDIR && rm -rf build',
      'rm -rf "$TMPDIR"',
      `rm -rf "${task.scratch}\\build"`,
      `rm -rf "${fwd}/build" && rm "${fwd}/x.txt"`,
      `rm -rf ${bash}/build`,
      `rm -rf "${fwd.toUpperCase()}/build"`,
      `cd "${fwd}" && rm -rf build`,
    ]) {
      expect(scratchOnly(c, task), c).toBe(true);
      expect(riskOf(c, task), c).toBeUndefined();
    }
    fs.mkdirSync(path.join(tmp, 'tasks', 't_2'));
    for (const c of [
      'rm -rf $TMPDIR/..',
      'rm -rf $TMPDIR/../..',
      `rm -rf "${fwd}/../t_2"`,
      `rm -rf ${bash}/../t_2`,
      'rm -rf $TMPDIR*',
      'rm -rf $TMPDIR/*/x',
      'rm -rf $TMPDIR/$OTHER',
      'cd $TMPDIR/.. && rm -rf *',
      'rm -rf /usr/x',
      'rm -rf C:\\x',
      // Bash drops unquoted backslashes, so this names nothing of the task's.
      `rm -rf ${task.scratch}\\build`,
    ]) {
      expect(scratchOnly(c, task), c).toBe(false);
    }
  });

  it('only covers commands that are nothing but those deletes', () => {
    expect(scratchOnly('rm -rf $TMPDIR/x && npm test', task)).toBe(false);
    expect(scratchOnly('rm -rf build', task)).toBe(false);
    // A force push next to it still asks as a force push.
    expect(riskyCommand('rm -rf $TMPDIR/x; git push -f', task)).toMatch(/^Force push\?/);
  });
});

describe('deletes in the system temp folders', () => {
  it.skipIf(WIN)('get a clear card for a folder this task made', () => {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-own-')));
    try {
      const born = fs.statSync(made).birthtimeMs;
      const r = riskOf(`rm -rf ${made}`, { ...task, since: born - 1000, now: born + 20 * 60_000 });
      expect(r).toEqual({ text: 'Delete a temporary folder this task made 20 minutes ago?', detail: made });
    } finally {
      fs.rmSync(made, { recursive: true, force: true });
    }
  });

  it('do the same under /tmp', () => {
    if (!fs.existsSync('/tmp')) return;
    const made = fs.realpathSync(fs.mkdtempSync('/tmp/ao-own-'));
    try {
      const alias = made.replace(/^\/private\/tmp/, '/tmp');
      expect(riskOf(`rm -rf ${alias}`, { ...task, since: Date.now() - 60_000 })?.text).toBe('Delete a temporary folder this task made just now?');
    } finally {
      fs.rmSync(made, { recursive: true, force: true });
    }
  });

  it.skipIf(WIN)('keep the old warning for one older than the task, the temp folder itself, or a glob of it', () => {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-old-')));
    try {
      expect(riskOf(`rm -rf ${made}`, task)).toEqual({ text: OLD });
      for (const c of ['rm -rf /tmp', 'rm -rf /tmp/*', `rm -rf ${os.tmpdir()}`, `rm -rf ${os.tmpdir()}/*`, 'rm -rf /tmp/ao-not-there-at-all', `rm -rf ${tmp}/tasks/t_9`]) expect(riskOf(c, task), c).toEqual({ text: OLD });
    } finally {
      fs.rmSync(made, { recursive: true, force: true });
    }
  });

  it('keep the old warning for real folders', () => {
    for (const c of ['rm -rf ~/work', 'rm -rf /Users/me/app', 'rm -r ../other', 'rm -rf .', 'rm -rf $HOME']) expect(riskyCommand(c, task), c).toBe(OLD);
  });
});

describe('the scratch folder itself', () => {
  it('is made on demand, gives TMPDIR, TMP and TEMP, and goes', async () => {
    const s = new Scratch(path.join(tmp, 'root'));
    const env = s.env('t_a');
    expect(env.TMPDIR).toBe(path.join(tmp, 'root', 't_a'));
    expect(env).toEqual({ TMPDIR: env.TMPDIR, TMP: env.TMPDIR, TEMP: env.TMPDIR });
    expect(fs.statSync(env.TMPDIR).isDirectory()).toBe(true);
    fs.writeFileSync(path.join(env.TMPDIR, 'out.txt'), 'x');
    await s.remove('t_a');
    expect(fs.readdirSync(path.join(tmp, 'root'))).toEqual([]);
    await s.remove('t_never_made');
  });

  /** A program started with this working folder, as a task's shell leaves a test server behind. */
  const program = async (cwd: string, script = 'setInterval(() => {}, 1000)') => {
    const child = spawn(process.execPath, ['-e', script + '; console.log("up")'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((r) => child.stdout.once('data', r));
    const gone = new Promise<string | null>((r) => child.once('exit', (_c, sig) => r(sig)));
    return { child, gone };
  };

  it.skipIf(WIN)('stops what the task left running in it, and nothing else', { timeout: 20_000 }, async () => {
    const s = new Scratch(path.join(tmp, 'root'));
    const inside = path.join(s.make('t_a'), 'data');
    fs.mkdirSync(inside);
    // Another task whose id starts the same.
    const server = await program(inside);
    const stubborn = await program(inside, 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)');
    const other = await program(s.make('t_ab'));
    try {
      await s.remove('t_a');
      expect(await server.gone).toBe('SIGTERM');
      expect(await stubborn.gone).toBe('SIGKILL');
      expect(other.child.exitCode).toBeNull();
      expect(other.child.signalCode).toBeNull();
      expect(fs.readdirSync(path.join(tmp, 'root'))).toEqual(['t_ab']);
      // A task picked up again before that keeps its folder and its programs.
      fs.writeFileSync(path.join(s.dir('t_ab'), 'out.txt'), 'x');
      await s.remove('t_ab', () => false);
      expect(other.child.signalCode).toBeNull();
      expect(fs.readdirSync(s.dir('t_ab'))).toEqual(['out.txt']);
      // The sweep at start and once a day does the same for a Done task, and leaves a stranger's programs alone.
      await s.sweepLater(() => [{ id: 't_ab', status: 'done' }]);
      expect(await other.gone).toBe('SIGTERM');
      const stranger = await program(s.make('t_x'));
      const week = Date.now() / 1000 - 8 * 86400;
      fs.utimesSync(s.dir('t_x'), week, week);
      expect(await s.sweepLater(() => [])).toEqual(['t_x']);
      expect(stranger.child.signalCode).toBeNull();
      stranger.child.kill('SIGKILL');
    } finally {
      for (const p of [server, stubborn, other]) p.child.kill('SIGKILL');
    }
  });

  it('gives a task picked up again a fresh folder while the old one is still going', async () => {
    const s = new Scratch(path.join(tmp, 'root'));
    fs.writeFileSync(path.join(s.make('t_a'), 'old.txt'), 'x');
    const realRm = fs.promises.rm;
    let made = '';
    const spy = vi.spyOn(fs.promises, 'rm').mockImplementation(async (...a: Parameters<typeof realRm>) => {
      // You write to the task again while its old files are being removed: its next command makes a new file.
      made = path.join(s.env('t_a').TMPDIR, 'new.txt');
      fs.writeFileSync(made, 'y');
      return realRm(...a);
    });
    try {
      await s.remove('t_a');
      expect(fs.readdirSync(s.dir('t_a'))).toEqual(['new.txt']);
      expect(fs.readdirSync(path.join(tmp, 'root'))).toEqual(['t_a']);
      // One the app was closed on half way goes at the next sweep, without waiting a week.
      fs.mkdirSync(path.join(tmp, 'root', 't_a.going-1'));
      await s.sweepLater(() => [{ id: 't_a', status: 'working' }]);
      expect(fs.readdirSync(path.join(tmp, 'root'))).toEqual(['t_a']);
    } finally {
      spy.mockRestore();
    }
  });

  it('sweeps Done tasks and week-old strangers on start, keeping live tasks and recent strangers', () => {
    const s = new Scratch(path.join(tmp, 'root'));
    for (const id of ['live', 'done', 'old', 'new']) s.make(id);
    const week = Date.now() - 8 * 24 * 3600_000;
    fs.utimesSync(s.dir('old'), week / 1000, week / 1000);
    const gone = s.sweep([{ id: 'live', status: 'working' }, { id: 'done', status: 'done' }]);
    expect(gone.sort()).toEqual(['done', 'old']);
    expect(fs.readdirSync(path.join(tmp, 'root')).sort()).toEqual(['live', 'new']);
  });

  it('in the background, keeps the folder of a task picked up again while it sweeps (review)', async () => {
    const s = new Scratch(path.join(tmp, 'root'));
    for (const id of ['a', 'b']) s.make(id);
    const tasks = [{ id: 'a', status: 'done' }, { id: 'b', status: 'done' }];
    const realRm = fs.promises.rm;
    // You write to task b just as the sweep removes a's folder: b is working again.
    const spy = vi.spyOn(fs.promises, 'rm').mockImplementation(async (...a: Parameters<typeof realRm>) => {
      tasks.forEach((t) => (t.status = 'working'));
      return realRm(...a);
    });
    try {
      const gone = await s.sweepLater(() => tasks);
      expect(gone).toHaveLength(1);
      expect(fs.readdirSync(path.join(tmp, 'root'))).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('is named in one short rule in the task prompt', () => {
    expect(scratchRule('/x/t_1')).toBe(`- Put temporary files (test output, screenshots, downloads, scratch scripts) in $TMPDIR, your own scratch folder at /x/t_1. Don't use ${process.platform === 'win32' ? 'the system temp folder' : '/tmp'}. Don't delete temporary files; the app clears your scratch folder when the task is done.\n`);
  });
});

/** The fake engine, with task turns handed to the test's script first. */
class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

describe('a task and its scratch folder', { timeout: 20_000 }, () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  let engine: ScriptEngine;
  let data: string;
  const start = async (prep?: (dataDir: string) => void, more: { deferChores?: boolean } = {}) => {
    data = path.join(tmp, 'data');
    fs.mkdirSync(data, { recursive: true });
    prep?.(data);
    engine = new ScriptEngine();
    const was = process.env.SURFERS_SCRATCH_DIR;
    process.env.SURFERS_SCRATCH_DIR = path.join(tmp, 'root');
    try {
      app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', ...more });
    } finally {
      process.env.SURFERS_SCRATCH_DIR = was;
    }
  };
  afterEach(async () => app?.close());

  it.skipIf(WIN)('runs with TMPDIR set, is told about it, may write there, and loses the folder when Done', async () => {
    await start();
    const p = await app.orch.createProject({ name: 'Research' });
    app.store.project(p.id).commands = 'ask';
    let seen: { env?: Record<string, string>; system: string; roots?: string[]; rm?: PreCheck; write?: PreCheck } | undefined;
    engine.script = async (req) => {
      seen = {
        env: req.env,
        system: req.system,
        roots: req.writeRoots,
        rm: req.preCheck?.('Bash', { command: 'rm -rf $TMPDIR/shots' }),
        write: req.preCheck?.('Write', { file_path: path.join(req.env!.TMPDIR, 'out.txt') }),
      };
      fs.writeFileSync(path.join(req.env!.TMPDIR, 'out.txt'), 'x');
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Look it up', brief: 'Look it up' });
    await app.orch.idle();
    const dir = path.join(tmp, 'root', t.id);
    // Its scratch folder, next to the session size limit every Claude turn gets (token-use.ts).
    expect(seen!.env).toEqual({ TMPDIR: dir, TMP: dir, TEMP: dir, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000' });
    expect(seen!.system).toContain(`in $TMPDIR, your own scratch folder at ${dir}. Don't use /tmp.`);
    expect(seen!.roots).toContain(dir);
    // Even on Ask every time, its own temporary files never ask.
    expect(seen!.rm).toEqual({ decision: 'allow' });
    expect(seen!.write).toEqual({ decision: 'allow' });
    // The fake engine leaves results.md for the owner, so the task waits as Ready until they mark it done.
    expect(app.store.task(t.id).status).toBe('ready');
    expect(fs.existsSync(dir)).toBe(true);
    await app.orch.resolveTask(t.id);
    expect(app.store.task(t.id).status).toBe('done');
    await app.orch.idle();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it.skipIf(WIN)('asks with the clear card for a temp folder it made, and the old one for anything else', async () => {
    await start();
    const p = await app.orch.createProject({ name: 'Research' });
    // Made by the task, so after it started: a folder from before the task is never its own.
    let made = '';
    const answers: Permission[] = [];
    engine.script = async (req) => {
      made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-own-')));
      answers.push(await req.canUseTool('Bash', { command: `rm -rf ${made}` }));
      answers.push(await req.canUseTool('Bash', { command: 'rm -rf /tmp/*' }));
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Look it up', brief: 'Look it up' });
    const question = async () => {
      for (let i = 0; i < 100 && !app.store.task(t.id).question; i++) await new Promise((r) => setTimeout(r, 20));
      return app.store.task(t.id).question!;
    };
    let q = await question();
    expect(q).toMatchObject({ kind: 'permission', text: 'Delete a temporary folder this task made just now?', detail: made, options: ['Allow', 'Deny'] });
    app.orch.answer(t.id, q.id, 'Deny');
    q = await question();
    expect(q).toMatchObject({ kind: 'permission', text: OLD, detail: 'rm -rf /tmp/*', options: ['Allow', 'Deny'] });
    app.orch.answer(t.id, q.id, 'Deny');
    await app.orch.idle();
    expect(answers.every((a) => !a.allow)).toBe(true);
    fs.rmSync(made, { recursive: true, force: true });
  });

  it('sweeps a Done task’s leftover folder when the app starts', async () => {
    await start();
    const p = await app.orch.createProject({ name: 'Research' });
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Look it up', brief: 'Look it up' });
    await app.orch.idle();
    // It made a file, so it waits Ready until you mark it resolved.
    await app.orch.resolveTask(t.id);
    expect(app.store.task(t.id).status).toBe('done');
    await app.close();
    // Left behind, say the app quit before it could clear it.
    fs.mkdirSync(path.join(tmp, 'root', t.id), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'root', 't_someone_elses'), { recursive: true });
    await start();
    expect(fs.readdirSync(path.join(tmp, 'root'))).toEqual(['t_someone_elses']);
  });

  it('as the app, sweeps a few seconds after the window has its first state, not before it listens (M17)', { timeout: 15_000 }, async () => {
    fs.mkdirSync(path.join(tmp, 'root', 't_old'), { recursive: true });
    await start((d) => fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ projects: [], tasks: [{ id: 't_old', status: 'done', projectId: 'p', worktrees: [], folders: [], steps: [] }], messages: [], prs: [], notes: [] })), { deferChores: true });
    expect(fs.existsSync(path.join(tmp, 'root', 't_old'))).toBe(true);
    await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { 'x-surfers-token': 'tok' } });
    const end = Date.now() + 6000;
    while (fs.existsSync(path.join(tmp, 'root', 't_old')) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    expect(fs.existsSync(path.join(tmp, 'root', 't_old'))).toBe(false);
  });

  it('clears a deleted task’s folder', async () => {
    await start();
    const p = await app.orch.createProject({ name: 'Research' });
    engine.script = async () => ({ sessionId: 's' });
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Look it up', brief: 'Look it up' });
    await app.orch.idle();
    app.orch.scratch.make(t.id);
    await app.orch.deleteTask(t.id);
    await app.orch.idle();
    expect(fs.existsSync(path.join(tmp, 'root', t.id))).toBe(false);
  });
});
