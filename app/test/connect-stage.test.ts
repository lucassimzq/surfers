import { describe, it, expect } from 'vitest';
import { busyLabel, canStart, connectStage, doneLine, PLAN_RISK, waitLine } from '../src/ui/connect-stage';

/** The Connect sheet's plan sign-in, stage by stage (the sheet renders from these). */
describe('Connect sheet stages', () => {
  it('is busy the moment the button is clicked, before the server answers', () => {
    expect(connectStage({ connected: false, starting: true })).toBe('starting');
    // A stale error from an earlier try doesn't show while the new one starts.
    expect(connectStage({ connected: false, starting: true, error: 'Sign-in did not finish.' })).toBe('starting');
    expect(busyLabel('codex')).toBe('Opening your browser…');
  });

  it('stays busy while the app downloads Codex first', () => {
    expect(connectStage({ connected: false, starting: false, waiting: 'install', downloading: true })).toBe('starting');
    expect(busyLabel('codex', { downloading: true })).toBe('Downloading Codex…');
  });

  it('waits once the server says the sign-in is waiting', () => {
    expect(connectStage({ connected: false, starting: false, waiting: 'sign-in' })).toBe('waiting');
    expect(waitLine('codex')).toBe('Finish signing in, in your browser');
    expect(waitLine('grok')).toBe(process.platform === 'win32' ? 'Finish signing in, in the console window' : 'Finish signing in, in Terminal');
    // Antigravity opens your browser itself, with no risk note before it.
    expect(busyLabel('antigravity')).toBe('Opening your browser…');
    expect(waitLine('antigravity')).toBe('Finish signing in, in your browser');
    expect(doneLine('antigravity')).toBe('Projects can run on your Google AI plan now.');
    // Only the plan whose maker's terms are unclear gets the note (Gemini has no plan sign-in).
    expect(Object.keys(PLAN_RISK)).toEqual(['claude']);
  });

  it('ends on connected, whatever else is still showing', () => {
    expect(connectStage({ connected: true, starting: false, waiting: 'sign-in', error: 'x' })).toBe('connected');
    expect(doneLine('codex')).toBe('Projects can run on your ChatGPT plan now.');
  });

  it('shows why it failed, and lets you try again', () => {
    const stage = connectStage({ connected: false, starting: false, error: 'Couldn’t download Codex. npm answered 503' });
    expect(stage).toBe('failed');
    expect(canStart(stage)).toBe(true);
  });

  it('ignores clicks while starting, waiting or connected', () => {
    expect(canStart('starting')).toBe(false);
    expect(canStart('waiting')).toBe(false);
    expect(canStart('connected')).toBe(false);
    expect(canStart('choose')).toBe(true);
  });

  it('a waiting install that isn’t a download (Grok in Terminal) doesn’t make the button busy', () => {
    expect(connectStage({ connected: false, starting: false, waiting: 'install' })).toBe('choose');
  });
});
