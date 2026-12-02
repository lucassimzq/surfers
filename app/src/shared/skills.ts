import { SHARED_SKILLS, type Skill, type Snapshot } from './types.js';

/** Normalizes a skill name/slug into clean kebab-case, e.g. "PR review checklist" -> "pr-review-checklist". */
export function cleanSlug(raw: unknown): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s;
}

export function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

export interface SkillsTree {
  crew: Skill[];
  shared: Skill[];
}

/** All skills visible to a crew member: its own first, then the shared library, sorted by title. */
export function skillsOf(snap: Snapshot, projectId: string): SkillsTree {
  const all = snap.skills || [];
  const byTitle = (a: Skill, b: Skill) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  return {
    crew: all.filter((s) => s.projectId === projectId).sort(byTitle),
    shared: all.filter((s) => s.projectId === SHARED_SKILLS).sort(byTitle),
  };
}

/** True when any skill visible to this crew was recently created/updated by an agent and not opened yet. */
export function skillsUnseen(snap: Snapshot, projectId: string): boolean {
  return (snap.skills || []).some((s) => s.unseen && (s.projectId === projectId || s.projectId === SHARED_SKILLS));
}

/** Serializes a skill as portable SKILL.md with YAML frontmatter. */
export function skillToMarkdown(s: Skill): string {
  const esc = (v: string) => v.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();
  return `---\nname: ${s.slug}\ntitle: "${esc(s.title)}"\ndescription: "${esc(s.summary)}"\n---\n\n${s.body.trim()}\n`;
}
