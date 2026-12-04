import { describe, expect, it } from 'vitest';
import { FINDER, isMac, isWindows, keys, MAC, TERMINAL, vault } from '../src/ui/platform';
import { busyLabel, waitLine } from '../src/ui/connect-stage';

const WIN = process.platform === 'win32';

describe('the window’s words for the computer it runs on (ui/platform.ts)', () => {
  it('knows a Mac from Windows, also under Node, which calls a Mac "darwin"', () => {
    expect(isWindows).toBe(WIN);
    expect(isMac).toBe(process.platform === 'darwin');
  });

  it('writes shortcuts the way the computer does', () => {
    expect(keys('⌥⌘N', true)).toBe('⌥⌘N');
    expect(keys('⌥⌘N', false)).toBe('Ctrl+Alt+N');
    expect(keys('⌘⌫', false)).toBe('Ctrl+Backspace');
    expect(keys('⇧⌘↩', false)).toBe('Ctrl+Shift+Enter');
  });

  it('never says Mac, Finder, Terminal or Keychain on Windows', () => {
    const said = [MAC, FINDER, TERMINAL, vault('your Keychain'), waitLine('grok'), busyLabel('grok'), busyLabel('claude')].join(' | ');
    if (WIN) expect(said).not.toMatch(/Mac|Finder|Terminal|Keychain/);
    else if (isMac) expect(said).toBe('Mac | Finder | Terminal | your Keychain | Finish signing in, in Terminal | Opening Terminal… | Opening Terminal…');
  });
});
