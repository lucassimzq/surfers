/**
 * Which profile this window shows: this computer's own (null), or another computer's account by id
 * (remote-accounts.tsx). Every request, and everything the window keeps in memory by chat or task, belongs to one
 * profile, and nothing of one may show, be saved or be sent in the other. The two can even hold the same ids (one Mac's
 * data moved to another), so ids alone never tell them apart: what is kept goes under scoped() keys.
 */
export type ProfileId = string | null;

let activeRemoteId: ProfileId = null;
/** Aborted on every account switch so reads still on their way to the other computer free their connections at once. */
let remoteAbort = new AbortController();

/** The other computer's account on screen, or null for this computer. */
export function getActiveRemote(): ProfileId {
  return activeRemoteId;
}

export function getRemoteSignal(): AbortSignal {
  return remoteAbort.signal;
}

export function setActiveRemote(id: ProfileId): void {
  if (id === activeRemoteId) return;
  remoteAbort.abort();
  remoteAbort = new AbortController();
  activeRemoteId = id;
}

// ---------- acting for a profile that isn't on screen (any more) ----------

let acting: { id: ProfileId } | null = null;

/** Runs fn as that profile: the requests it starts go there, whichever profile is on screen (Undo, Try again). */
export function runAs<T>(id: ProfileId, fn: () => T): T {
  const was = acting;
  acting = { id };
  try {
    return fn();
  } finally {
    acting = was;
  }
}

/**
 * Set for a moment when a request gets its answer. What waited for it carries on right then, in the same turn of the
 * event loop, and still speaks for the profile it asked, also when you have left that one meanwhile: its next write goes
 * there, and what it has to say (a toast) doesn't show over the other one.
 */
let answering: { id: ProfileId; over: Promise<void> } | null = null;
/** How many promise steps an answer may take to reach whoever awaits it. Drawing and effects come later than these. */
const STEPS = 24;

/** Before an answer is handed over. Answers that come in together go one after the other, never through each other. */
export async function answeredFor(id: ProfileId): Promise<void> {
  while (answering) await answering.over;
  let over!: () => void;
  answering = { id, over: new Promise((r) => (over = r)) };
  let n = 0;
  const step = () => {
    if (++n < STEPS) return queueMicrotask(step);
    answering = null;
    over();
  };
  queueMicrotask(step);
}

/** The profile a write started now belongs to. */
export const writesTo = (): ProfileId => (acting ? acting.id : answering ? answering.id : activeRemoteId);
/** The profile a read started now belongs to: what is on screen, unless something runs as another. */
export const readsFrom = (): ProfileId => (acting ? acting.id : activeRemoteId);
/** The profile that has something to say now, when it isn't the one on screen. */
export const speaksFor = (): { id: ProfileId } | null => (answering && answering.id !== activeRemoteId ? answering : null);

// ---------- what is kept by chat, task or question ----------

const SEP = '|';

/** The key something is kept under: this computer's own as it is (saved ones keep working), another's with its account. */
export const scoped = (key: string, id: ProfileId = activeRemoteId): string => (id ? id + SEP + key : key);

/** Whose key this is. Ids and chat names never hold the separator. */
export function profileOf(key: string): ProfileId {
  const i = key.indexOf(SEP);
  return i > 0 ? key.slice(0, i) : null;
}

const forgetters = new Set<(id: string) => void>();

/** Called when a profile is signed out or removed: whatever a module keeps for it goes. */
export function onForgetProfile(f: (id: string) => void): void {
  forgetters.add(f);
}

export function forgetProfile(id: string): void {
  for (const f of forgetters) f(id);
}

/** Drops a profile's entries from a map kept under scoped() keys. */
export function forgetIn(map: Map<string, unknown>, id: string): void {
  for (const k of [...map.keys()]) if (profileOf(k) === id) map.delete(k);
}
