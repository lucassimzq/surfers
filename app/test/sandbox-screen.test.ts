import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { KEEP_SCREEN_UP, SCREEN_STOPPED, Sandboxes, displayGone, dockerfile } from '../src/server/sandboxes.js';

// Skipped on Windows for now: the stand-in docker is a shell script.
const WIN = process.platform === 'win32';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-screen-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const tool = (dir: string, name: string, body: string) => fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });

/*
 * The keep-up script, run for real with stand-ins for the sandbox's programs. A file in `up/` means that
 * program is running; every start goes into `log`, so the order shows.
 */
describe('the keep-up script', () => {
  const dir = path.join(root, 'script');
  const bin = path.join(dir, 'bin');
  const up = path.join(dir, 'up');
  const log = path.join(dir, 'log');
  fs.mkdirSync(bin, { recursive: true });
  const say = (what: string) => `echo "${what}" >> "${log}"`;
  // The display answers while Xvfb runs, unless it's hung.
  tool(bin, 'xdotool', `[ -f "${up}/Xvfb" ] && [ ! -f "${up}/hung" ]`);
  tool(bin, 'pgrep', `[ "$1" = -f ] && n=websockify || n="$2"; [ -f "${up}/$n" ]`);
  tool(bin, 'pkill', `${say('pkill $*')}; for n in "$@"; do /bin/rm -f "${up}/$n"; done; [ "$*" = "-9 -x Xvfb" ] && /bin/rm -f "${up}/hung"; true`);
  tool(bin, 'setsid', 'exec "$@"');
  tool(bin, 'rm', say('rm $*'));
  tool(bin, 'find', say('find'));
  tool(bin, 'Xvfb', `${say('Xvfb $*')}; [ -f "${dir}/broken" ] || touch "${up}/Xvfb"`);
  tool(bin, 'su', `case "$3" in *openbox*) ${say('openbox')}; touch "${up}/openbox" ;; *tint2*) ${say('tint2')}; touch "${up}/tint2" ;; esac`);
  tool(bin, 'x11vnc', `${say('x11vnc $*')}; touch "${up}/x11vnc"`);
  tool(bin, 'websockify', `${say('websockify $*')}; touch "${up}/websockify"`);

  const running = (...names: string[]) => {
    fs.rmSync(up, { recursive: true, force: true });
    fs.mkdirSync(up);
    for (const n of names) fs.writeFileSync(path.join(up, n), '');
  };
  const runScript = () =>
    new Promise<{ code: number; out: string; err: string; log: string[] }>((resolve) => {
      execFile('sh', ['-c', KEEP_SCREEN_UP], { env: { ...process.env, PATH: bin + ':' + process.env.PATH, SCREEN: '1280x800' } }, (e, out, err) => {
        const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
        resolve({ code: e ? Number(e.code) : 0, out: String(out), err: String(err), log: lines });
      });
    });
  beforeEach(() => {
    fs.rmSync(log, { force: true });
    fs.rmSync(path.join(dir, 'broken'), { force: true });
  });

  it('brings the whole screen back in order, display first, after clearing its stale lock', async () => {
    running('websockify');
    const r = await runScript();
    expect(r.code).toBe(0);
    // The desktop starts in the background, so its two programs may log in either order; what it printed shows the order it ran.
    const order = r.log.map((l) => l.split(' ')[0]).filter((w) => w !== 'pkill' && w !== 'find');
    expect(order.slice(0, 2)).toEqual(['rm', 'Xvfb']);
    expect(order.slice(2).sort()).toEqual(['openbox', 'tint2', 'x11vnc']);
    expect(r.log[0]).toBe('rm -f /tmp/.X1-lock /tmp/.X11-unix/X1');
    // Same flags as the first start.
    expect(r.log).toContain('Xvfb :1 -screen 0 1280x800x24 -nolisten tcp');
    expect(r.log).toContain('x11vnc -display :1 -forever -shared -rfbauth /etc/surfers/vncpass -rfbport 5900 -localhost -quiet -bg -o /tmp/x11vnc.log');
    expect(r.out.trim().split('\n')).toEqual([
      'the display (Xvfb) had stopped, started it again',
      'the desktop (openbox) had stopped, started it again',
      'the task bar (tint2) had stopped, started it again',
      'the screen server (x11vnc) had stopped, started it again',
    ]);
  });

  it('starts websockify last when it stopped too', async () => {
    running();
    const r = await runScript();
    // The desktop starts in the background and may log late, so only the screen server's place is fixed: before websockify, which is last.
    const order = r.log.map((l) => l.split(' ')[0]).filter((w) => w !== 'pkill' && w !== 'find');
    expect(order.at(-1)).toBe('websockify');
    expect(order.indexOf('x11vnc')).toBeGreaterThan(-1);
    expect(order.indexOf('x11vnc')).toBeLessThan(order.indexOf('websockify'));
  });

  it('does nothing when everything runs', async () => {
    running('Xvfb', 'openbox', 'tint2', 'x11vnc', 'websockify');
    const r = await runScript();
    expect(r).toMatchObject({ code: 0, out: '' });
    // Only the look for crash dumps.
    expect(r.log).toEqual(['find']);
  });

  it('leaves a running display alone and only restarts the screen server', async () => {
    running('Xvfb', 'openbox', 'tint2', 'websockify');
    const r = await runScript();
    expect(r.log.map((l) => l.split(' ')[0]).filter((w) => w !== 'find')).toEqual(['x11vnc']);
    expect(r.log.join('\n')).not.toContain('/tmp/.X1-lock');
  });

  it('replaces a display that runs but no longer answers', async () => {
    running('Xvfb', 'hung', 'openbox', 'tint2', 'x11vnc', 'websockify');
    const r = await runScript();
    expect(r.code).toBe(0);
    expect(r.log.slice(0, 3)).toEqual(['pkill -9 -x Xvfb', 'rm -f /tmp/.X1-lock /tmp/.X11-unix/X1', 'Xvfb :1 -screen 0 1280x800x24 -nolisten tcp']);
    // The old screen server showed the old display, so it's replaced too.
    expect(r.log).toContain('pkill -x x11vnc');
    expect(r.log.at(-1)).toMatch(/^x11vnc /);
  }, 20_000);

  it('fails and says why when the display will not start, without starting the rest', async () => {
    running();
    fs.writeFileSync(path.join(dir, 'broken'), '');
    const r = await runScript();
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('the display (Xvfb) would not start');
    expect(r.log.some((l) => /^(openbox|tint2|x11vnc|websockify)/.test(l))).toBe(false);
  }, 20_000);
});

describe('new sandboxes', () => {
  const file = dockerfile('chromium');
  it('run the same keep-up script from surfers-start, so the display is restarted if it exits', () => {
    expect(file).toContain("cat > /usr/local/bin/surfers-screen <<'EOF'\n#!/bin/sh\n" + KEEP_SCREEN_UP + 'EOF');
    expect(file).toMatch(/while true; do \/usr\/local\/bin\/surfers-screen; sleep 30; done/);
  });
  it("can't pile up Chromium's leftover metrics files, crash dumps or core files", () => {
    expect(file).toContain('RUN touch /home/agent/.chromium/BrowserMetrics /home/agent/.chromium/DeferredBrowserMetrics');
    expect(file).toContain('ulimit -c 0');
    expect(file).toContain('--disable-breakpad');
  });
  it('back off when Chromium keeps failing right after it starts, up to a minute', () => {
    expect(file).toContain('then pause=$((pause * 2)); [ $pause -gt 60 ] && pause=60; else pause=1; fi');
  });
  it('wait for the display before opening Chromium, instead of failing every second', () => {
    const loop = file.slice(file.lastIndexOf('while true; do'));
    expect(loop.indexOf('until xdotool getdisplaygeometry')).toBeGreaterThan(-1);
    expect(loop.indexOf('until xdotool getdisplaygeometry')).toBeLessThan(loop.indexOf('chromium --no-sandbox'));
  });
});

/*
 * The agent tools: a stand-in docker CLI whose display is gone until the heal (docker exec as root, the
 * keep-up script) brings it back. `healable` says whether it can.
 */
describe('computer tools on a dead display', () => {
  const dir = path.join(root, 'tools');
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'log');
  const bin = path.join(dir, 'docker');
  tool(
    dir,
    'docker',
    `case "$1" in
  ps) echo '{"Names":"surfers-sbx-aaaa1111","State":"running","Labels":"surfers.sandbox=1,surfers.sandbox.id=aaaa1111,surfers.sandbox.name=Linux 1,surfers.sandbox.image=chromium"}'; exit 0 ;;
  context) echo orbstack; exit 0 ;;
  version) echo 27.0; exit 0 ;;
esac
if [ "$1" = exec ] && [ "$2" = surfers-sbx-aaaa1111 ]; then
  echo heal >> "${log}"
  [ -f "${dir}/healable" ] || { echo "the display (Xvfb) would not start" >&2; exit 1; }
  touch "${dir}/display"; echo "the display (Xvfb) had stopped, started it again"; exit 0
fi
if [ "$1" = exec ] && [ "$2" = -u ]; then
  case "$*" in
    *scrot*) [ -f "${dir}/display" ] || { echo "scrot: Can't open X display. It *is* running, yeah? [:1]" >&2; exit 2; }; echo shot >> "${log}"; printf 'JPEG'; exit 0 ;;
    *xdotool*) [ -f "${dir}/display" ] || { echo "Error: Can't open display: (null)" >&2; echo "Failed creating new xdo instance." >&2; exit 1; }; echo "xdotool" >> "${log}"; echo "Chromium"; exit 0 ;;
  esac
fi
exit 0`,
  );
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  let s: Sandboxes;
  beforeEach(() => {
    for (const f of [log, 'display', 'healable'].map((f) => path.resolve(dir, f))) fs.rmSync(f, { force: true });
    s = new Sandboxes(bin);
    s.chromiumWait = 0;
  });

  it('knows a dead display from its error', () => {
    expect(displayGone({ stderr: "scrot: Can't open X display. It *is* running, yeah? [:1]" })).toBe(true);
    expect(displayGone({ message: "Command failed\nError: Can't open display: (null)" })).toBe(true);
    expect(displayGone({ stderr: 'No such file' })).toBe(false);
  });

  it.skipIf(WIN)('heals the screen and retries a screenshot once', async () => {
    fs.writeFileSync(path.join(dir, 'healable'), '');
    const r = await s.act('aaaa1111', { action: 'screenshot' });
    expect(r.image).toBe(Buffer.from('JPEG').toString('base64'));
    expect(calls()).toEqual(['heal', 'shot']);
  });

  it.skipIf(WIN)('retries only the step that failed, so a click happens once', async () => {
    fs.writeFileSync(path.join(dir, 'healable'), '');
    const r = await s.act('aaaa1111', { action: 'click', x: 10, y: 20 });
    expect(r.text).toBe('Clicked at 10, 20.');
    expect(calls()).toEqual(['heal', 'xdotool', 'shot']);
  });

  it.skipIf(WIN)("says plainly that the screen stopped when it can't be restarted", async () => {
    await expect(s.act('aaaa1111', { action: 'screenshot' })).rejects.toThrow(SCREEN_STOPPED);
    await expect(s.act('aaaa1111', { action: 'screenshot' })).rejects.not.toThrow(/scrot/);
    // One heal per try, then it gives up.
    expect(calls()).toEqual(['heal', 'heal']);
  });

  it.skipIf(WIN)('shares one heal between calls that overlap, and checks at most every 3 s unless asked', async () => {
    fs.writeFileSync(path.join(dir, 'healable'), '');
    const [a, b] = await Promise.all([s.healScreen('aaaa1111'), s.healScreen('aaaa1111')]);
    expect(a).toEqual({ ok: true, restarted: ['the display (Xvfb) had stopped, started it again'] });
    expect(b).toBe(a);
    await s.healScreen('aaaa1111');
    expect(calls()).toEqual(['heal']);
    await s.healScreen('aaaa1111', true);
    expect(calls()).toEqual(['heal', 'heal']);
  });

  it.skipIf(WIN)('Restart screen fails with a plain sentence', async () => {
    await expect(s.restartScreen('aaaa1111')).rejects.toThrow(SCREEN_STOPPED);
    fs.writeFileSync(path.join(dir, 'healable'), '');
    await expect(s.restartScreen('aaaa1111')).resolves.toEqual({ restarted: ['the display (Xvfb) had stopped, started it again'] });
  });
});
