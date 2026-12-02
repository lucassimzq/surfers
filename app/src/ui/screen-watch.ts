/**
 * The sandbox screen in the pane reconnects on its own when its connection drops. When the screen is
 * really gone that turns into endless flashing, so after a few quick drops the pane stops trying and
 * offers Restart screen instead (then Restart sandbox, if that didn't help).
 */

/** This many drops within WINDOW_MS stop the retrying. */
export const MAX_DROPS = 3;
export const WINDOW_MS = 20_000;

export type ScreenPhase =
  /** Showing the screen (or connecting to it). */
  | 'live'
  /** Gave up after quick drops: "The sandbox screen stopped." with Restart screen. */
  | 'stopped'
  /** Restart screen is running: "Starting the screen…". */
  | 'healing'
  /** Restart screen didn't help: offers Restart sandbox. */
  | 'failed'
  /** Restart sandbox is running. */
  | 'restarting';

export interface ScreenWatch {
  phase: ScreenPhase;
  /** When the recent drops happened, only while live. */
  drops: number[];
}

export type ScreenEvent =
  | { type: 'drop'; at: number }
  | { type: 'heal' }
  | { type: 'restart' }
  | { type: 'healed' }
  | { type: 'heal-failed' };

export const LIVE: ScreenWatch = { phase: 'live', drops: [] };

export function screenStep(s: ScreenWatch, e: ScreenEvent): ScreenWatch {
  switch (e.type) {
    case 'drop': {
      if (s.phase !== 'live') return s;
      // A connection that holds and drops counts too, so flapping stops as well; old drops age out.
      const drops = [...s.drops.filter((t) => t > e.at - WINDOW_MS), e.at];
      return drops.length >= MAX_DROPS ? { phase: 'stopped', drops: [] } : { phase: 'live', drops };
    }
    case 'heal':
      return { phase: 'healing', drops: [] };
    case 'restart':
      return { phase: 'restarting', drops: [] };
    case 'healed':
      return LIVE;
    case 'heal-failed':
      return { phase: 'failed', drops: [] };
  }
}
