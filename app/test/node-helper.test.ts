// Node inside Surfers.app must never put a Dock icon up. Node checks in with Launch Services when a program sets
// its process title (npm, next dev and vite all do), using the Info.plist of the app it sits in, so a Node in
// Surfers.app/Contents/MacOS made every dev server an agent started a Foreground app: a blank "exec" icon in the
// Dock. scripts/node-helper.sh puts Node in a hidden, background-only helper app (LSBackgroundOnly) instead, which also keeps it out of the Force Quit window.
import { describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tauri = path.resolve(__dirname, '..', 'src-tauri');
const script = path.join(tauri, 'scripts', 'node-helper.sh');
const HELPER_NODE = 'Contents/Frameworks/Surfers Helper.app/Contents/MacOS/node';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** The Launch Services type of a running process ("Foreground", "UIElement", "BackgroundOnly"), once it checked in. */
async function lsType(pid: number): Promise<string | undefined> {
  for (let i = 0; i < 40; i++) {
    const out = execFileSync('lsappinfo', ['list'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const m = new RegExp(`pid = ${pid} .*?type="([^"]+)"`).exec(out);
    if (m) return m[1];
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

describe('the bundled Node helper', () => {
  it('is where the shell starts the server, and what signing and the build check expect', () => {
    expect(fs.readFileSync(path.join(tauri, 'src', 'main.rs'), 'utf8')).toContain('.join("Frameworks").join("Surfers Helper.app").join("Contents").join("MacOS").join("node")');
    expect(fs.readFileSync(path.join(tauri, 'scripts', 'bundle-macos.sh'), 'utf8')).toContain('scripts/node-helper.sh');
    expect(fs.readFileSync(path.join(tauri, 'scripts', 'sign-macos.sh'), 'utf8')).toContain('Contents/Frameworks/Surfers Helper.app"');
    const make = fs.readFileSync(path.resolve(tauri, '..', '..', 'Makefile'), 'utf8');
    expect(make).toContain(HELPER_NODE);
  });

  it.runIf(process.platform === 'darwin')('keeps programs that set a process title out of the Dock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-helper-'));
    const app = path.join(dir, 'Surfers.app');
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'node'), 'left over from an older build');
    const printed = execFileSync('bash', [script, app, process.execPath, 'test.surfers.node-helper'], { encoding: 'utf8' }).trim();
    expect(printed).toBe(path.join(app, HELPER_NODE));
    expect(fs.existsSync(path.join(app, 'Contents', 'MacOS', 'node'))).toBe(false);
    expect(fs.readFileSync(path.join(app, 'Contents/Frameworks/Surfers Helper.app/Contents/Info.plist'), 'utf8')).toMatch(/<key>LSBackgroundOnly<\/key><true\/>/);
    execFileSync('codesign', ['--force', '--sign', '-', printed], { stdio: 'ignore' });

    const child = spawn(printed, ['-e', 'process.title = "npm exec next dev"; setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
    try {
      const type = await lsType(child.pid!);
      // Not Foreground (a Dock icon) and not UIElement either: a UIElement "Surfers Helper" is listed in macOS's
      // Force Quit window, and force quitting it killed the background server (sending failed with "Load failed").
      expect(type).toBe('BackgroundOnly');
    } finally {
      child.kill();
      // Running the helper registers this throwaway app with Launch Services; take it back out so runs don't pile up.
      for (const bundle of [path.join(app, 'Contents/Frameworks/Surfers Helper.app'), app]) {
        try { execFileSync(LSREGISTER, ['-u', bundle], { stdio: 'ignore' }); } catch { /* best effort */ }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
