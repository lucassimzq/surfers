/**
 * The local picture of an image you just sent, by attachment id.
 *
 * The message box already holds a decoded local copy of each attached picture. The sent bubble used to drop it and
 * load the picture back from the server: an empty bubble first, then a jump once the full-size file had come and
 * decoded, worse the bigger the picture. Now the bubble draws the local copy at once. Only the newest few are kept
 * (each holds the whole file in memory); an older bubble reads the server's copy, which is cached by then.
 */
export const KEPT = 24;

const kept = new Map<string, string>();
let revoke: (url: string) => void = (url) => URL.revokeObjectURL(url);

/** Keeps a sent picture's local copy for its bubble. Returns the urls let go to make room. */
export function keepPreview(id: string, url: string): string[] {
  kept.delete(id);
  kept.set(id, url);
  const gone: string[] = [];
  while (kept.size > KEPT) {
    const [old, oldUrl] = kept.entries().next().value!;
    kept.delete(old);
    gone.push(oldUrl);
    revoke(oldUrl);
  }
  return gone;
}

/** The local copy to draw for a sent picture, if it is still kept. */
export function localPreview(id: string): string | undefined {
  return kept.get(id);
}

/** Whether a local picture is in use by a sent bubble, so the message box must not free it. */
export function isKept(url: string): boolean {
  for (const u of kept.values()) if (u === url) return true;
  return false;
}

/** Tests: start empty, and see what is freed. */
export function resetPreviews(onRevoke?: (url: string) => void): void {
  kept.clear();
  revoke = onRevoke || ((url) => URL.revokeObjectURL(url));
}
