import type { AvatarId } from './avatars.js';

/*
 * What an agent at work looks like (owner's pick 2026-12-31, "Their coat"): a small flat shape in its own cat's fur that
 * says what it is doing. The cat's head while it thinks, a magnifier when it looks something up, a book, a page, a
 * terminal. ui/work-mark.tsx draws it; the iPhone's Sources/Model/JobLook.swift has the same words, shapes and furs, and
 * test/job-look.test.ts holds the two to each other.
 */

export type Job = 'think' | 'look' | 'read' | 'make' | 'run' | 'ask' | 'rest';
export const JOBS: Job[] = ['think', 'look', 'read', 'make', 'run', 'ask', 'rest'];

/** The first word of what it is doing, without "ing". Anything else is thinking. */
export const JOB_WORDS: [Job, string][] = [
  ['look', 'search|look|find|check|brows|explor|open|visit|watch|compar|verify|measur|inspect'],
  ['read', 'read|review|study|go|learn'],
  ['make', 'edit|writ|mak|build|creat|draw|draft|add|fix|chang|updat|design|generat|mov|renam|clean|polish|refactor|remov|sett|prepar|sav'],
  ['run', 'runn|us|test|install|commit|push|merg|deploy|start'],
];
/** And how a step starts as the engines write it down: "Edited styles.css". */
export const JOB_STEPS: [Job, string][] = [
  ['look', 'Searched|Looked|Opened|Checked|Asked'],
  ['read', 'Read'],
  ['make', 'Edited|Wrote|Made|Created|Saved|Changed'],
  ['run', 'Ran|Used|Started|Installed'],
];
const RULES = [
  ...JOB_WORDS.map(([job, words]) => [job, new RegExp(`^(?:${words})ing\\b`, 'i')] as const),
  ...JOB_STEPS.map(([job, words]) => [job, new RegExp(`^(?:${words})\\b`)] as const),
];

/**
 * What it looks like: its last step says so, whatever it writes about it meanwhile ("Now the pane UI" while it edits a
 * file); then the words themselves: "Searching the web" is a magnifier.
 */
export function jobOf(words: string, step?: string): Job {
  for (const s of [step, words]) {
    const job = s && RULES.find(([, re]) => re.test(s.trim()))?.[0];
    if (job) return job;
  }
  return 'think';
}

/** One colour, or one for light and one for dark: black fur is lifted in the dark, as in the iPhone's cats. */
export type FurColor = string | [light: string, dark: string];
export interface Fur {
  coat: FurColor;
  /** Eyes, and everything written on it. */
  ink: string;
  /** The marking at the top left, and how it is drawn. */
  near?: FurColor;
  how?: 'patch' | 'stripes' | 'spots' | 'hood';
  /** The patch at the bottom right. */
  far?: FurColor;
  /** What sticks out of the coat: the magnifier's handle. */
  handle: FurColor;
}

const DARK = '#231E1B';
/** The colours are the cats' own (PALETTES and BreedMarkings in ui/cat-svg.tsx). */
export const FURS: Record<AvatarId, Fur> = {
  'british-shorthair': { coat: '#8E9BB0', ink: DARK, far: '#B4BECE', handle: '#8E9BB0' },
  calico: { coat: '#FFFBF4', ink: DARK, near: '#EB893D', far: ['#393432', '#5A5451'], handle: '#EB893D' },
  'maine-coon': { coat: '#A37C58', ink: DARK, near: '#593D27', how: 'stripes', far: '#F5EBD9', handle: '#A37C58' },
  'orange-tabby': { coat: '#F39B4A', ink: DARK, near: '#D46B21', how: 'stripes', far: '#FFF0DA', handle: '#F39B4A' },
  siamese: { coat: '#F6EDE0', ink: DARK, near: ['#5A4438', '#8B6F5F'], far: '#B79E8D', handle: '#8B6F5F' },
  tuxedo: { coat: '#FCFAF6', ink: DARK, near: ['#32353C', '#626673'], how: 'hood', handle: ['#32353C', '#626673'] },
  bombay: { coat: ['#2E3037', '#626673'], ink: '#F7CA57', far: ['#464A55', '#787C8A'], handle: ['#2E3037', '#626673'] },
  ragdoll: { coat: '#FBF9F5', ink: DARK, near: '#89776D', far: '#B5A399', handle: '#89776D' },
  'silver-tabby': { coat: '#CFD6DE', ink: DARK, near: '#5B6370', how: 'stripes', far: '#F5F7FA', handle: ['#8D96A3', '#CFD6DE'] },
  bengal: { coat: '#E3A94D', ink: DARK, near: '#73461E', how: 'spots', far: '#FDF4E4', handle: '#E3A94D' },
  abyssinian: { coat: '#CC724C', ink: DARK, near: '#853B20', far: '#F9EBD9', handle: '#CC724C' },
  'snow-white': { coat: '#FFFFFF', ink: DARK, handle: '#EC99A6' },
};
export const furOf = (id: AvatarId): Fur => FURS[id] || FURS['british-shorthair'];

/**
 * The shapes, in a 24-unit square: the outline, two strokes on it, and where its markings are (x, y, size of the one at
 * the top left, then of the one at the bottom right). Only M, L, H, V, C and A, so the iPhone can read the same words.
 */
export const JOB_SHAPES: Record<Job, { outline: string; a: string; b: string; fur: [number, number, number, number, number, number] }> = {
  think: { outline: 'head', a: 'M11.53 12.77L11.63 14.46', b: 'M17.02 12.47L17.11 14.1', fur: [5.5, 5.6, 4.6, 17.6, 18.2, 3.2] },
  look: { outline: 'M10.6 3.2A7.4 7.4 0 0 1 10.6 18A7.4 7.4 0 0 1 10.6 3.2', a: 'M16.1 16.1L20.8 20.8', b: 'M7.4 10.6A3.2 3.2 0 0 1 10.6 7.4', fur: [5, 5, 4.6, 16, 15, 3] },
  read: { outline: 'M12 6.3C10 4.9 7.4 4.3 4 4.4A1.2 1.2 0 0 0 2.8 5.6V16.6A1.2 1.2 0 0 0 4 17.8C7.4 17.7 10 18.3 12 19.7C14 18.3 16.6 17.7 20 17.8A1.2 1.2 0 0 0 21.2 16.6V5.6A1.2 1.2 0 0 0 20 4.4C16.6 4.3 14 4.9 12 6.3', a: 'M12 6.3V19.7', b: 'M15.6 9.6C16.4 9.4 17.1 9.3 17.9 9.2', fur: [4, 5, 5, 20, 19, 3.4] },
  make: { outline: 'M8.2 2.8H15.8A3.6 3.6 0 0 1 19.4 6.4V17.6A3.6 3.6 0 0 1 15.8 21.2H8.2A3.6 3.6 0 0 1 4.6 17.6V6.4A3.6 3.6 0 0 1 8.2 2.8', a: 'M8.6 9.2H15.4', b: 'M8.6 13.4H13', fur: [5.5, 4, 5, 18.6, 20, 3.4] },
  run: { outline: 'M6.4 4.2H17.6A3.6 3.6 0 0 1 21.2 7.8V16.2A3.6 3.6 0 0 1 17.6 19.8H6.4A3.6 3.6 0 0 1 2.8 16.2V7.8A3.6 3.6 0 0 1 6.4 4.2', a: 'M7.6 9L10.8 12L7.6 15', b: 'M13.4 15H16.6', fur: [4, 5, 4.6, 20, 18.8, 3.2] },
  ask: { outline: 'M12 2.8A9 9 0 1 1 8 20.05L3.4 21.2L4.55 16.6A9 9 0 0 1 12 2.8', a: 'M9.5 9.4A2.6 2.6 0 0 1 14.6 10.1C14.6 11.8 12.1 12.3 12.1 13.6', b: 'M12.1 16.7L12.11 16.7', fur: [5, 5.6, 4.6, 18.6, 17.6, 3.2] },
  rest: { outline: 'low head', a: 'M9.7 15.2A1.55 1.25 0 0 0 12.7 15.1', b: 'M15.4 14.9A1.5 1.25 0 0 0 18.3 14.7', fur: [5.5, 7.6, 4.6, 17.6, 19, 3.2] },
};
/** The markings that aren't a round patch, in a square of their own from -1 to 1 (the hood goes on over the whole top). */
export const FUR_DRAWN = {
  stripes: 'M-1 0.3L-0.1 1.2M-0.7 -0.7L0.5 0.5M0.3 -1L1.2 -0.1',
  spots: 'M0.32 0A0.36 0.3 0 1 1 -0.4 0A0.36 0.3 0 1 1 0.32 0M1.36 -0.3A0.28 0.22 0 1 1 0.8 -0.3A0.28 0.22 0 1 1 1.36 -0.3M0.36 1A0.28 0.24 0 1 1 -0.2 1A0.28 0.24 0 1 1 0.36 1',
  hood: 'M-1.6 -1.6H4V0.4C3.2 0.35 2.8 -0.1 2.2 0.4C1.6 -0.1 0.9 -0.05 0.4 0.5C0 0.95 -0.7 1.2 -1.6 1.25',
};
/** How far down the resting cat's head is, and how flat. */
export const LOW = { flat: 0.82, down: 2 };
/** Around the head: how big it is in the square, and its own middle (as CAT_VIEWBOX). */
export const HEAD_IN = { scale: 0.2555, x: 59.67, y: 63.7 };
