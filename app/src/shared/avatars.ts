// Project and bot avatars: the 12 Surfers single-color brilliant cats (all 3/4 right, vertical pill eyes,
// organic blink, optional tonal surfer accessories — none by default) plus their matching chat bubble tones.
// This file lists the cats, accessories, tones, name hints and fallback hash so the Mac and the phone stay in lockstep.

export type AvatarId = string;
export type AvatarAccessoryId = string;

export type AvatarTone = {
  fill: string;
  fillLight?: string;
  shade: string;
  shadeLight?: string;
  eye: string;
  eyeLight?: string;
  bubbleDark: string;
  bubbleLight: string;
  bubbleTextDark: string;
  bubbleTextLight: string;
  mentionDark?: string;
  mentionLight?: string;
};

export type AvatarDef = {
  id: AvatarId;
  name: string;
  about: string;
  defaultAccessory: AvatarAccessoryId;
  tone: AvatarTone;
};

export type AvatarAccessoryDef = {
  id: AvatarAccessoryId;
  name: string;
};

/** Every cat color, Cobalt (british-shorthair, the app's own face) first. Keeps legacy IDs for compatibility. */
export const AVATARS: AvatarDef[] = [
  {
    id: 'british-shorthair',
    name: 'Cobalt',
    about: 'Cool-headed problem solver',
    defaultAccessory: 'none',
    tone: { fill: '#5E92FF', shade: '#3A6CD9', eye: '#091020', bubbleDark: '#355FD1', bubbleLight: '#2D55C4', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'calico',
    name: 'Tangerine',
    about: 'Bright ideas and creative work',
    defaultAccessory: 'none',
    tone: { fill: '#FF7D45', shade: '#D95823', eye: '#1A0C06', bubbleDark: '#C84B1B', bubbleLight: '#BD4416', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'maine-coon',
    name: 'Violet',
    about: 'Daily planner and quick reminders',
    defaultAccessory: 'none',
    tone: { fill: '#9B7BFF', shade: '#7454D9', eye: '#100C1A', bubbleDark: '#6944D6', bubbleLight: '#633FD1', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'orange-tabby',
    name: 'Coral',
    about: 'Morning briefings',
    defaultAccessory: 'none',
    tone: { fill: '#FF6B7E', shade: '#D94659', eye: '#1C0A0D', bubbleDark: '#C4384E', bubbleLight: '#B83046', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'siamese',
    name: 'Mint',
    about: 'Inbox summaries and gathering',
    defaultAccessory: 'none',
    tone: { fill: '#4DE0B8', shade: '#29B892', eye: '#081A15', bubbleDark: '#167A62', bubbleLight: '#137059', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'tuxedo',
    name: 'Sky',
    about: 'Budgets and side quests',
    defaultAccessory: 'none',
    tone: { fill: '#4CC3FF', shade: '#249BD6', eye: '#08141C', bubbleDark: '#1973B8', bubbleLight: '#1569AB', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'bombay',
    name: 'Graphite',
    about: 'Sharp focus and sprints',
    defaultAccessory: 'none',
    tone: { fill: '#4A4E5B', fillLight: '#6B7080', shade: '#6A6F80', shadeLight: '#4E5362', eye: '#F3F3F5', eyeLight: '#FFFFFF', bubbleDark: '#2C303A', bubbleLight: '#3B3F4C', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FF8A4F', mentionLight: '#FF8A4F' },
  },
  {
    id: 'ragdoll',
    name: 'Orchid',
    about: 'Calm routines',
    defaultAccessory: 'none',
    tone: { fill: '#D57BFF', shade: '#AE52D9', eye: '#180B1F', bubbleDark: '#8F3EC0', bubbleLight: '#8435B5', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'silver-tabby',
    name: 'Emerald',
    about: 'Fast lookups and errands',
    defaultAccessory: 'none',
    tone: { fill: '#4CD97B', shade: '#2AB358', eye: '#081A0E', bubbleDark: '#1A7D41', bubbleLight: '#16733A', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'bengal',
    name: 'Amber',
    about: 'Upbeat companion',
    defaultAccessory: 'none',
    tone: { fill: '#FFA93A', shade: '#D68218', eye: '#1C1105', bubbleDark: '#A85E08', bubbleLight: '#9C5506', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'abyssinian',
    name: 'Berry',
    about: 'Brainstorms and language practice',
    defaultAccessory: 'none',
    tone: { fill: '#F25C96', shade: '#CC3771', eye: '#1C0911', bubbleDark: '#B82E66', bubbleLight: '#AD265D', bubbleTextDark: '#FFFFFF', bubbleTextLight: '#FFFFFF', mentionDark: '#FFFFFF', mentionLight: '#FFFFFF' },
  },
  {
    id: 'snow-white',
    name: 'Snow',
    about: 'Check-ins and everyday habits',
    defaultAccessory: 'none',
    tone: { fill: '#F3F3F5', fillLight: '#22242A', shade: '#C8C9CE', shadeLight: '#4A4E59', eye: '#111216', eyeLight: '#F3F3F5', bubbleDark: '#F3F3F5', bubbleLight: '#141518', bubbleTextDark: '#0B0B0D', bubbleTextLight: '#FFFFFF' },
  },
];

export const CAPTAIN_TONE: AvatarTone = {
  fill: '#8E94A0',
  fillLight: '#6F7582',
  shade: '#636975',
  shadeLight: '#4A4F5A',
  eye: '#141518',
  eyeLight: '#FFFFFF',
  bubbleDark: '#F3F3F5',
  bubbleLight: '#141518',
  bubbleTextDark: '#0B0B0D',
  bubbleTextLight: '#FFFFFF',
};

export const AVATAR_ACCESSORIES: AvatarAccessoryDef[] = [
  { id: 'none', name: 'None' },
  { id: 'backwards-cap', name: 'Backwards cap' },
  { id: 'hibiscus', name: 'Hibiscus' },
  { id: 'beanie', name: 'Beanie' },
  { id: 'sunglasses', name: 'Surfer shades' },
  { id: 'straw-hat', name: 'Straw hat' },
  { id: 'bucket-hat', name: 'Bucket hat' },
  { id: 'goggles', name: 'Dive goggles' },
  { id: 'seashell', name: 'Shell clip' },
  { id: 'bandana', name: 'Headband' },
  { id: 'surfboard', name: 'Mini surfboard' },
  { id: 'sailor-cap', name: 'Skipper cap' },
  { id: 'lei', name: 'Flower lei' },
];

export const AVATAR_IDS = AVATARS.map((a) => a.id);
export const AVATAR_ACCESSORY_IDS = AVATAR_ACCESSORIES.map((a) => a.id);

export const isAvatarId = (a: unknown): a is AvatarId => typeof a === 'string' && AVATAR_IDS.includes(a);
export const isAvatarAccessoryId = (a: unknown): a is AvatarAccessoryId => typeof a === 'string' && AVATAR_ACCESSORY_IDS.includes(a);

export const avatarDef = (id: AvatarId): AvatarDef => AVATARS.find((a) => a.id === id) || AVATARS[0];
export const avatarName = (id: AvatarId) => avatarDef(id).name;
export const avatarTone = (id: AvatarId): AvatarTone => (id === 'captain' ? CAPTAIN_TONE : avatarDef(id).tone);
export const defaultAccessoryOf = (id: AvatarId): AvatarAccessoryId => avatarDef(id).defaultAccessory;

export const accessoryDef = (id: AvatarAccessoryId): AvatarAccessoryDef => AVATAR_ACCESSORIES.find((a) => a.id === id) || AVATAR_ACCESSORIES[0];
export const accessoryName = (id: AvatarAccessoryId) => accessoryDef(id).name;

/** The app's own face, for tips and empty screens. */
export const APP_AVATAR: AvatarId = 'british-shorthair';

/** A first guess from the name, used until someone picks one. Plain word match, nothing clever. The phone has the same list. */
const HINTS: [RegExp, AvatarId][] = [
  [/budget|money|financ|spend|expense|price|shop|invoice|tax/i, 'tuxedo'],
  [/chat|inbox|mail|email|support|reply|message/i, 'siamese'],
  [/coffee|morning|daily|brief|news|weather/i, 'orange-tabby'],
  [/learn|study|note|language|read|book|course/i, 'abyssinian'],
  [/habit|garden|grow|plant|health|gym|fit|workout/i, 'snow-white'],
  [/calm|routine|mind|meditat|sleep/i, 'ragdoll'],
  [/plan|remind|todo|calendar|schedule/i, 'maine-coon'],
  [/focus|sprint|productiv|launch|deploy|ship|release|startup/i, 'bombay'],
  [/game|fun|party|play|photo|video|camera|film|music/i, 'bengal'],
  [/idea|brain|think|strategy|design|portfolio|art|brand|logo|ui\b|figma/i, 'calico'],
  [/job|hunt|search|find|research|watch|lookup/i, 'silver-tabby'],
  [/api|server|backend|infra|build|fix|bug|app|web|site|code|dev|secur|auth/i, 'british-shorthair'],
];

export function suggestAvatar(name: string): AvatarId {
  return HINTS.find(([re]) => re.test(name))?.[1] || 'maine-coon';
}

/** A face picked from the id, for a project that has none (or an old shape). The phone does the same sum. */
export function avatarOf(p: { id: string; avatar?: string }): AvatarId {
  if (p.avatar && isAvatarId(p.avatar)) return p.avatar;
  let h = 0;
  for (const c of p.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_IDS[h % AVATAR_IDS.length];
}

/** The project's accessory: its explicit pick (including 'none'), else its cat breed's default surfer accessory. */
export function accessoryOf(p: { id: string; avatar?: string; avatarAccessory?: string }): AvatarAccessoryId {
  if (p.avatarAccessory && isAvatarAccessoryId(p.avatarAccessory)) return p.avatarAccessory;
  return defaultAccessoryOf(avatarOf(p));
}

/**
 * Faces for projects made before the Surfers cat set (old ocean animals, open-bot-avatar shapes, or none): the least
 * used cat each time, in sidebar order, so the first dozen don't repeat. Changes the projects in place.
 */
export function giveFaces(projects: { id: string; avatar?: string }[]): void {
  const used = new Map(AVATAR_IDS.map((a) => [a, 0]));
  for (const p of projects) if (p.avatar && isAvatarId(p.avatar)) used.set(p.avatar, used.get(p.avatar)! + 1);
  for (const p of projects) {
    if (p.avatar && isAvatarId(p.avatar)) continue;
    const least = Math.min(...used.values());
    // Among the least used, the one the id points at, so the pick doesn't depend only on order.
    const pool = AVATAR_IDS.filter((a) => used.get(a) === least);
    const own = avatarOf({ id: p.id });
    const face = pool.includes(own) ? own : pool[0];
    p.avatar = face;
    used.set(face, least + 1);
  }
}
