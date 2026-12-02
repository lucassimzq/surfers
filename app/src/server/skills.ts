import { z } from 'zod';
import { SHARED_SKILLS, type Project, type Skill, type Snapshot } from '../shared/types.js';
import { cleanSlug, skillsOf, titleFromSlug } from '../shared/skills.js';
import type { ToolSpec } from './engine.js';
import { HttpError, newId } from './store.js';

const short = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export interface SkillInput {
  slug?: string;
  title?: string;
  summary?: string;
  body?: string;
  shared?: boolean;
  projectId?: string;
}

/**
 * First-class Skills library (portable SKILL.md playbooks).
 * Mirrors MemoryLibrary's index-first progressive loading: sessions get a 1-line index per skill
 * and call read_skill only when a task matches, or save_skill when asked to turn a workflow into a skill.
 */
export class SkillLibrary {
  constructor(private data: () => Snapshot, private changed: () => void) {}

  private get all(): Skill[] {
    const d = this.data();
    return (d.skills ??= []);
  }

  tree(projectId: string) {
    return skillsOf(this.data(), projectId);
  }

  get(id: string): Skill {
    const s = this.all.find((x) => x.id === id);
    if (!s) throw new HttpError(404, 'That skill was deleted');
    return s;
  }

  find(projectId: string, slugOrTitle: string, shared?: boolean): Skill | undefined {
    const slug = cleanSlug(slugOrTitle);
    const low = String(slugOrTitle || '').trim().toLowerCase();
    const match = (owner: string) =>
      this.all.find((s) => s.projectId === owner && (s.slug === slug || s.title.toLowerCase() === low));
    if (shared === true) return match(SHARED_SKILLS);
    if (shared === false) return match(projectId);
    return match(projectId) || match(SHARED_SKILLS);
  }

  create(projectId: string, input: SkillInput, opts?: { fromAgent?: boolean }): Skill {
    const owner = input.shared ? SHARED_SKILLS : projectId;
    const title = short(input.title, 80) || (input.slug ? titleFromSlug(cleanSlug(input.slug)) : '');
    const slug = cleanSlug(input.slug || title);
    if (!slug) throw new HttpError(400, 'Give the skill a name, like "PR review checklist".');
    if (this.all.some((s) => s.projectId === owner && s.slug === slug)) {
      throw new HttpError(409, `There is already a skill called "${slug}" in ${input.shared ? 'shared skills' : 'this crew'}.`);
    }
    const now = Date.now();
    const skill: Skill = {
      id: newId('sk'),
      projectId: owner,
      slug,
      title: title || titleFromSlug(slug),
      summary: short(input.summary, 240),
      body: String(input.body ?? '').trim(),
      createdAt: now,
      updatedAt: now,
      ...(opts?.fromAgent ? { unseen: true } : {}),
    };
    this.all.push(skill);
    this.changed();
    return skill;
  }

  update(id: string, input: SkillInput, opts?: { fromAgent?: boolean }): Skill {
    const s = this.get(id);
    const toShared = input.shared ?? s.projectId === SHARED_SKILLS;
    let owner = s.projectId;
    if (toShared) owner = SHARED_SKILLS;
    else if (s.projectId === SHARED_SKILLS) {
      if (!input.projectId || !this.data().projects.some((p) => p.id === input.projectId)) {
        throw new HttpError(400, 'Say which crew member this skill moves to');
      }
      owner = input.projectId;
    }
    const nextSlug = input.slug !== undefined ? cleanSlug(input.slug) : s.slug;
    if (!nextSlug) throw new HttpError(400, 'Give the skill a valid name.');
    if ((owner !== s.projectId || nextSlug !== s.slug) && this.all.some((x) => x.id !== s.id && x.projectId === owner && x.slug === nextSlug)) {
      throw new HttpError(409, `There is already a skill called "${nextSlug}" there.`);
    }
    s.projectId = owner;
    s.slug = nextSlug;
    if (input.title !== undefined) s.title = short(input.title, 80) || titleFromSlug(nextSlug);
    if (input.summary !== undefined) s.summary = short(input.summary, 240);
    if (input.body !== undefined) s.body = String(input.body).trim();
    if (opts?.fromAgent) s.unseen = true;
    s.updatedAt = Date.now();
    this.changed();
    return s;
  }

  remove(id: string): Skill {
    const s = this.get(id);
    const d = this.data();
    d.skills = (d.skills || []).filter((x) => x.id !== id);
    this.changed();
    return s;
  }

  markSeen(id: string): void {
    const s = this.all.find((x) => x.id === id);
    if (!s || !s.unseen) return;
    delete s.unseen;
    this.changed();
  }

  /** Compact index block appended to system prompts so every crew knows which skills exist without loading bodies. */
  prompt(projectId: string): string {
    const { crew, shared } = this.tree(projectId);
    const lines: string[] = [];
    for (const s of crew) lines.push(`- crew · ${s.slug} (${s.title}): ${s.summary || 'Reusable playbook'}`);
    for (const s of shared) {
      if (crew.some((c) => c.slug === s.slug)) continue;
      lines.push(`- shared · ${s.slug} (${s.title}): ${s.summary || 'Reusable playbook'}`);
    }
    if (!lines.length) {
      return '\n\nSkills: no saved SKILL.md playbooks yet. When the owner asks to save a workflow or teach a repeatable task, call save_skill with clear step-by-step instructions.';
    }
    return (
      '\n\nSkills (reusable SKILL.md playbooks). Open a matching skill with read_skill before running that workflow; use save_skill when the owner asks to save or update a repeatable process:\n' +
      lines.join('\n')
    );
  }

  /** Agent tools for reading, saving, and deleting skills. */
  tools(project: Project, onEvent?: (note: string) => void): ToolSpec[] {
    return [
      {
        name: 'read_skill',
        description: 'Open a saved SKILL.md playbook by its slug (from the Skills index) to read its step-by-step instructions.',
        shape: {
          slug: z.string().describe('Skill slug, e.g. pr-review-checklist'),
          scope: z.enum(['crew', 'shared']).optional().describe('Optional scope when the same slug exists in both'),
        },
        run: async ({ slug, scope }) => {
          const shared = scope === 'shared' ? true : scope === 'crew' ? false : undefined;
          const s = this.find(project.id, slug, shared);
          if (!s) return `No skill found for "${slug}".`;
          return `# ${s.title} (${s.projectId === SHARED_SKILLS ? 'shared' : 'crew'} · ${s.slug})\n${s.summary ? s.summary + '\n\n' : '\n'}${s.body}`;
        },
      },
      {
        name: 'save_skill',
        description:
          'Save or update a reusable SKILL.md playbook (e.g. when the owner says "save how we just did that as a skill" or teaches a repeatable workflow).',
        shape: {
          slug: z.string().describe('Short kebab-case slug, e.g. weekly-finance-sort'),
          title: z.string().describe('Plain human title in sentence case'),
          summary: z.string().describe('One-line summary saying when to open and follow this skill'),
          body: z.string().describe('Clear step-by-step markdown instructions'),
          shared: z.boolean().optional().describe('True to share with all crew members; default false (this crew only)'),
        },
        run: async ({ slug, title, summary, body, shared }) => {
          const clean = cleanSlug(slug || title);
          if (!clean) return 'Could not save skill: provide a valid name.';
          const existing = this.find(project.id, clean, shared === true);
          if (existing && (shared === true ? existing.projectId === SHARED_SKILLS : existing.projectId === project.id)) {
            const updated = this.update(existing.id, { title, summary, body }, { fromAgent: true });
            onEvent?.(`Updated skill "${updated.title}" (${updated.projectId === SHARED_SKILLS ? 'shared' : 'crew'}).`);
            return `Updated skill "${updated.title}" (${updated.slug}).`;
          }
          const created = this.create(project.id, { slug: clean, title, summary, body, shared: shared === true }, { fromAgent: true });
          onEvent?.(`Saved skill "${created.title}" (${created.projectId === SHARED_SKILLS ? 'shared' : 'crew'}).`);
          return `Saved skill "${created.title}" (${created.slug}).`;
        },
      },
      {
        name: 'delete_skill',
        description: 'Delete a saved skill when the owner explicitly asks to remove it.',
        shape: {
          slug: z.string().describe('Skill slug to delete'),
          scope: z.enum(['crew', 'shared']).optional(),
        },
        run: async ({ slug, scope }) => {
          const shared = scope === 'shared' ? true : scope === 'crew' ? false : undefined;
          const s = this.find(project.id, slug, shared);
          if (!s) return `No skill found for "${slug}".`;
          this.remove(s.id);
          onEvent?.(`Removed skill "${s.title}".`);
          return `Deleted skill "${s.title}".`;
        },
      },
    ];
  }
}
