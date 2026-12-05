// Project and bot avatars: the 12 Surfers natural ink & fur cats (all 3/4 right, vertical pill eyes,
// organic blink, calm neutral coats, no accessories).
// This file lists the breeds, accessories (kept for API compatibility), name hints and fallback hash
// so the Mac and the phone stay in lockstep.

export type AvatarId = string;
export type AvatarAccessoryId = string;

export type AvatarDef = {
  id: AvatarId;
  name: string;
  about: string;
  defaultAccessory: AvatarAccessoryId;
};

export type AvatarAccessoryDef = {
  id: AvatarAccessoryId;
  name: string;
};

/** Every cat breed, British Shorthair first. */
export const AVATARS: AvatarDef[] = [
  { id: 'british-shorthair', name: 'British Shorthair', about: 'Cool-headed problem solver', defaultAccessory: 'none' },
  { id: 'calico', name: 'Calico', about: 'Bright ideas and creative work', defaultAccessory: 'none' },
  { id: 'maine-coon', name: 'Maine Coon', about: 'Daily planner and quick reminders', defaultAccessory: 'none' },
  { id: 'orange-tabby', name: 'Orange Tabby', about: 'Morning briefings', defaultAccessory: 'none' },
  { id: 'siamese', name: 'Siamese', about: 'Inbox summaries and gathering', defaultAccessory: 'none' },
  { id: 'tuxedo', name: 'Tuxedo', about: 'Budgets and side quests', defaultAccessory: 'none' },
  { id: 'bombay', name: 'Bombay', about: 'Sharp focus and sprints', defaultAccessory: 'none' },
  { id: 'ragdoll', name: 'Ragdoll', about: 'Calm routines', defaultAccessory: 'none' },
  { id: 'silver-tabby', name: 'Silver Tabby', about: 'Fast lookups and errands', defaultAccessory: 'none' },
  { id: 'bengal', name: 'Bengal', about: 'Upbeat companion', defaultAccessory: 'none' },
  { id: 'abyssinian', name: 'Abyssinian', about: 'Brainstorms and language practice', defaultAccessory: 'none' },
  { id: 'snow-white', name: 'Turkish Angora', about: 'Check-ins and everyday habits', defaultAccessory: 'none' },
];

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
