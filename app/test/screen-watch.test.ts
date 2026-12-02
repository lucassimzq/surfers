import { describe, expect, it } from 'vitest';
import { LIVE, MAX_DROPS, WINDOW_MS, screenStep, type ScreenEvent, type ScreenWatch } from '../src/ui/screen-watch';
import { RETRY_SCRIPT } from '../src/server/sandbox-proxy.js';

const play = (events: ScreenEvent[], from: ScreenWatch = LIVE) => events.reduce(screenStep, from);
const drops = (...at: number[]) => at.map((t): ScreenEvent => ({ type: 'drop', at: t }));

describe('the sandbox screen stops retrying after quick drops', () => {
  it('stops after 3 drops within 20 seconds', () => {
    expect(MAX_DROPS).toBe(3);
    expect(WINDOW_MS).toBe(20_000);
    expect(play(drops(0, 1000)).phase).toBe('live');
    expect(play(drops(0, 1000, 3000))).toEqual({ phase: 'stopped', drops: [] });
  });

  it('keeps going when drops are spread out, like a dropped link now and then', () => {
    expect(play(drops(0, 15_000, 30_000, 45_000)).phase).toBe('live');
  });

  it('ignores more drops once stopped, so nothing flashes', () => {
    expect(play(drops(0, 1, 2, 3, 4)).phase).toBe('stopped');
  });

  it('Restart screen shows Starting the screen, then the screen or Restart sandbox', () => {
    const stopped = play(drops(0, 1, 2));
    const healing = screenStep(stopped, { type: 'heal' });
    expect(healing.phase).toBe('healing');
    expect(screenStep(healing, { type: 'healed' })).toEqual(LIVE);
    const failed = screenStep(healing, { type: 'heal-failed' });
    expect(failed.phase).toBe('failed');
    expect(screenStep(failed, { type: 'restart' }).phase).toBe('restarting');
  });

  it('starts counting again after a restart', () => {
    const back = play([...drops(0, 1, 2), { type: 'heal' }, { type: 'healed' }, ...drops(3, 4)]);
    expect(back.phase).toBe('live');
  });

  it('the screen page tells the pane about drops', () => {
    expect(RETRY_SCRIPT).toContain("parent.postMessage({ surfersScreen: 'drop' }, '*')");
  });
});
