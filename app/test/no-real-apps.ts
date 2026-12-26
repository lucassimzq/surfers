// Unit tests run on the owner's Mac, so one that reaches the app's real "open" opens a page, Finder or Terminal in
// front of them. setup.ts calls blockRealApps() before every test file: starting such a program throws instead, and the
// test fails with what it tried to open. Only programs started from the test's own process are seen.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

/** The programs that put something on your screen (without .exe or .cmd). */
const OPENERS = new Set(['open', 'xdg-open', 'osascript', 'explorer', 'wt', 'code']);
const SYSTEM = /^(\/usr\/bin|\/bin|[a-z]:\/windows(\/.*)?)$/i;

/** Would starting this open a page or an app? A test's own stand-in, by its full path in a temp folder, would not. */
export function opensApp(file: string, args: readonly string[] = []): boolean {
  const at = file.replace(/\\/g, '/');
  const dir = path.posix.dirname(at);
  if (dir !== '.' && !SYSTEM.test(dir)) return false;
  const name = path.posix.basename(at).toLowerCase().replace(/\.(exe|cmd)$/, '');
  // Windows opens a console window with cmd.exe /c start "<title>" …
  return OPENERS.has(name) || (name === 'cmd' && args.some((a) => /^start\b/i.test(a)));
}

const blocked: string[] = [];
/** What was refused since the last call. */
export const takeBlocked = () => blocked.splice(0);

function check(file: unknown, args: unknown) {
  const list = Array.isArray(args) ? args.map(String) : [];
  if (!opensApp(String(file), list)) return;
  const say = `This test tried to open a real app: ${[file, ...list].join(' ')}. Pass openUrl to startApp for web pages, or fake what opens it.`;
  blocked.push(say);
  throw new Error(say);
}

const DONE = Symbol.for('surfers.no-real-apps');

export function blockRealApps() {
  const all = cp as unknown as Record<string | symbol, any>;
  if (all[DONE]) return;
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const real = all[name];
    const guarded = (file: unknown, args: unknown, ...rest: unknown[]) => (check(file, args), real(file, args, ...rest));
    const promised = real[promisify.custom];
    if (promised) Object.defineProperty(guarded, promisify.custom, { value: async (file: unknown, args: unknown, ...rest: unknown[]) => (check(file, args), promised(file, args, ...rest)) });
    all[name] = guarded;
  }
  Object.defineProperty(all, DONE, { value: true });
  // So `import { execFile } from 'node:child_process'` gets these too.
  syncBuiltinESMExports();
}
