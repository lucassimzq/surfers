import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import { runsWhenOpened } from '../shared/file-kinds.js';

/** Which /api call is running, so the log can say what opened Finder or another app. */
export const asking = new AsyncLocalStorage<string>();

/**
 * Text as one log line: line breaks and other control characters become a space. The app's shell reads our output
 * line by line and acts on lines like "Notify: …" or "Update: …", so a file name or link with a line break in it
 * must never start a line of its own.
 */
export const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

/**
 * One line in the log (sidecar.log in the Mac app) each time Surfers opens Finder, Terminal, a browser or a file's
 * app, with what asked for it, so "Finder keeps opening" can be traced to its cause.
 */
export function logOpen(what: string, target: string, by = asking.getStore()): string {
  const line = oneLine(`Opened ${what}${target ? ': ' + target : ''} (${by ? 'asked by ' + by : 'by the app itself'})`);
  console.log(line);
  return line;
}

/**
 * Would handing this path to the system's "open" run it instead of showing it (runsWhenOpened, with what the disk
 * says: is it a folder, is it marked executable, where does a link lead)? Those are shown in Finder instead.
 */
export function wouldRun(file: string): boolean {
  try {
    // A link named notes.pdf that leads to setup.command opens as the script.
    const real = fs.realpathSync(file);
    const st = fs.statSync(real);
    if (st.isDirectory()) return runsWhenOpened(real, { folder: true });
    // Windows has no executable mark: there the name alone decides.
    return runsWhenOpened(real, { executable: process.platform !== 'win32' && (st.mode & 0o111) !== 0 }) || runsWhenOpened(file);
  } catch {
    return runsWhenOpened(file);
  }
}

/** The `open …` commands in an agent's shell command (macOS's open: Finder, an app, a file), if any. */
export function shellOpens(command: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[;&|(\n]|\bthen\b|\bdo\b|\bxargs\b)\s*((?:\/usr\/bin\/)?open\s+[^;&|\n)]*)/g;
  for (let m; (m = re.exec(command)); ) out.push(m[1].trim());
  return out;
}
