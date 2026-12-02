/**
 * Notes you pin on an artifact (a page, document or picture an agent showed you), and the one chat message they
 * become. The iPhone app writes the same message (ArtifactNotes in ArtifactViews.swift), so keep the two in step.
 */

export interface ArtifactPin {
  /** 1, 2, 3… in the order you dropped them. */
  n: number;
  /** Where on the artifact: 0 to 1 across its width. */
  x: number;
  /** Where on the artifact, in CSS pixels from the top of the page (scrolled pages included). */
  y: number;
  /** What the page says is there, like 'the "Continue" button'. Empty when there's nothing to name. */
  what: string;
  /** Your note. */
  note: string;
  /** The element it was dropped on, as the page found it (a CSS path and the offset into it), so the pin follows it when the page reflows or reloads. */
  anchor?: { path: string; dx: number; dy: number };
}

/** "At 42% across, 380px down" for a pin with nothing to name. */
export function pinPlace(p: Pick<ArtifactPin, 'x' | 'y'>): string {
  return `At ${Math.round(Math.min(1, Math.max(0, p.x)) * 100)}% across, ${Math.max(0, Math.round(p.y))}px down`;
}

/**
 * Your message about an artifact: what you typed, then the pinned notes as a numbered list, each saying where it is.
 *
 *   Make it warmer overall
 *
 *   Notes on "Onboarding mock" (v2):
 *   1. On the "Continue" button: say Get started
 *   2. At 42% across, 380px down: too grey
 */
export function artifactMessage(title: string, version: number, pins: ArtifactPin[], text: string): string {
  const said = text.trim();
  const notes = pins.filter((p) => p.note.trim());
  if (!notes.length) return said ? `About "${title}"${version > 1 ? ` (v${version})` : ''}: ${said}` : '';
  const head = `Notes on "${title}"${version > 1 ? ` (v${version})` : ''}:`;
  const lines = notes.map((p, i) => `${i + 1}. ${p.what ? 'On ' + p.what : pinPlace(p)}: ${p.note.trim().replace(/\s*\n\s*/g, ' ')}`);
  return [said, [head, ...lines].join('\n')].filter(Boolean).join('\n\n');
}
