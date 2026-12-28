/**
 * Which Surfers this is. The one you use (the released app in /Applications) and Surfers Dev (`make app-dev`, and every
 * server run from a checkout) can be open side by side, so nothing they keep may be shared: the data folder, port,
 * Keychain service, scratch folders and log folder all come from here.
 *
 * The shell says so with SURFERS_CHANNEL=dev. A server started from a checkout by hand is Dev too, unless
 * SURFERS_DATA_DIR says where to work (tests do), so `make start` can never open the data of the app you use.
 */
import './legacy-env.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { takeEnv } from './take-env.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Is `dir` (this file's folder) in a checkout: app/src/server or app/dist/server? The app carries no src-tauri. */
export const inCheckout = (dir = here) => fs.existsSync(path.join(dir, '..', '..', 'src-tauri'));

/** Sets the channel of a server started by hand. Only for the server itself: tests and the CLI import these files too. */
export function pickChannel(env: NodeJS.ProcessEnv, script: string | undefined, dir = here): void {
  const isServer = !!script && path.dirname(path.resolve(script)) === dir && /^main\.[jt]s$/.test(path.basename(script));
  if (isServer && !env.SURFERS_CHANNEL && !env.SURFERS_DATA_DIR && inCheckout(dir)) env.SURFERS_CHANNEL = 'dev';
}
pickChannel(process.env, process.argv[1]);

export const isDev = () => process.env.SURFERS_CHANNEL === 'dev';

/** The port when SURFERS_PORT doesn't say. */
export const usualPort = () => (isDev() ? 4327 : 4317);
export const chosenPort = () => Number(process.env.SURFERS_PORT || usualPort());

/** Surfers Dev's own data folder. */
export function devDataDir(home = os.homedir(), platform = process.platform): string {
  return platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Surfers Dev') : path.join(home, '.surfers-dev');
}

/** The folder in the temp folder that tasks' scratch folders go in. */
export const scratchName = () => (isDev() ? 'surfers-dev' : 'surfers');

/** The log folder the shell writes to. Taken out of the environment, so nothing the app starts logs there. */
const shellLogDir = takeEnv('SURFERS_LOG_DIR');
export function macLogDir(home = os.homedir()): string {
  return shellLogDir || path.join(home, 'Library', 'Logs', isDev() ? 'com.heysurfers.mac.dev' : 'com.heysurfers.mac');
}

/**
 * The installed app this server belongs to (its path in /Applications), once one opened a window on it. From then on
 * only an installed app may move the server to another build or stop it. A Surfers.app left in some checkout has the
 * same data folder, and opening it used to move your chats onto whatever branch it was built from.
 */
let home = takeEnv('SURFERS_HOME_APP');

/** An app in /Applications or ~/Applications: not one in a checkout, a mounted .dmg or the Trash. */
export function isInstalled(app: unknown, homeDir = os.homedir()): app is string {
  if (typeof app !== 'string' || !app.endsWith('.app') || app.split('/').includes('..')) return false;
  return ['/Applications/', path.posix.join(homeDir, 'Applications') + '/'].some((d) => app.startsWith(d));
}

export const homeApp = () => home;
/** A window of this app opened. */
export function sawApp(app: unknown): void {
  if (isInstalled(app)) home = app;
}
/** May this app (missing: a build from before it said) move or stop the server? Yes until an installed one has it, or once that is gone. */
export const mayTakeOver = (from: unknown) => !home || !fs.existsSync(home) || isInstalled(from);
