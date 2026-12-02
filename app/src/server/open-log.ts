import { AsyncLocalStorage } from 'node:async_hooks';

/** Which /api call is running, so the log can say what opened Finder or another app. */
export const asking = new AsyncLocalStorage<string>();

/**
 * One line in the log (sidecar.log in the Mac app) each time Surfers opens Finder, Terminal, a browser or a file's
 * app, with what asked for it, so "Finder keeps opening" can be traced to its cause.
 */
export function logOpen(what: string, target: string, by = asking.getStore()): string {
  const line = `Opened ${what}${target ? ': ' + target : ''} (${by ? 'asked by ' + by : 'by the app itself'})`;
  console.log(line);
  return line;
}

/** The `open …` commands in an agent's shell command (macOS's open: Finder, an app, a file), if any. */
export function shellOpens(command: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[;&|(\n]|\bthen\b|\bdo\b|\bxargs\b)\s*((?:\/usr\/bin\/)?open\s+[^;&|\n)]*)/g;
  for (let m; (m = re.exec(command)); ) out.push(m[1].trim());
  return out;
}
