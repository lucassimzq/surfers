/**
 * Google's Antigravity CLI (`agy`) as a main agent. Checked against agy 1.5.15 (Nov 2026):
 * - `agy acp` speaks ACP. Signed out, session/new answers "Authentication required"; signed in, it just works.
 * - Its Google sign-in is ACP authenticate {methodId:'oauth-personal'}: agy opens your browser itself and keeps the
 *   sign-in in the Keychain (service "gemini", account "antigravity"), or in a file when the Keychain is slow.
 *   It notes the way you signed in at ~/.gemini/antigravity-cli/cache/acp-auth-state.json.
 * - It uses your own ~/.gemini/antigravity-cli, so a sign-in you made with agy yourself works here too.
 * The app only checks that the sign-in is there; it never reads it.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const agyDir = (home = os.homedir()) => path.join(home, '.gemini', 'antigravity-cli');

/** How agy last signed in ('oauth-personal', 'gemini-api-key', …), or '' when it never did. */
export function agyMethod(home = os.homedir()): string {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(agyDir(home), 'cache', 'acp-auth-state.json'), 'utf8'))?.methodId || '');
  } catch {
    return '';
  }
}

/** Whether agy keeps a Google sign-in in the Keychain. Looks only at the entry's name, never its secret. */
function keychainHas(): Promise<boolean> {
  // Windows: agy keeps it in Credential Manager, whose entries `cmdkey /list` names (never their secrets). When
  // that can't be asked, the way it last signed in is taken at its word; a stale one fails the turn with agy's own error.
  if (process.platform === 'win32')
    return new Promise((resolve) => execFile('cmdkey.exe', ['/list'], { timeout: 5000, windowsHide: true }, (e, out) => resolve(e ? true : /antigravity/i.test(String(out)))));
  if (process.platform !== 'darwin') return Promise.resolve(false);
  return new Promise((resolve) => execFile('/usr/bin/security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity'], { timeout: 5000 }, (e) => resolve(!e)));
}

let cached: { at: number; home: string; yes: boolean } | undefined;

/** Signed in to Antigravity with a Google account: it signed in that way last and the sign-in is still kept. */
export async function agySignedIn(home = os.homedir(), fresh = false): Promise<boolean> {
  if (!fresh && cached && cached.home === home && Date.now() - cached.at < 5000) return cached.yes;
  const yes = agyMethod(home).startsWith('oauth') && (fs.existsSync(path.join(agyDir(home), 'antigravity-oauth-token')) || (await keychainHas()));
  cached = { at: Date.now(), home, yes };
  return yes;
}

/** Forget the last look, after a sign-in or sign-out. */
export function agyForget() {
  cached = undefined;
}
