import { chatShape } from './crew-chat.js';
import { latestTasks } from './order.js';
import type { Project } from './types.js';

/*
 * One app, two features (owner's pick 2026-12-20, "Crews and Projects"). Crews is who you talk to: crew with no repo,
 * and groups. Projects is where code gets built: every crew that has a git repo, with its jobs under it. The Mac's rail
 * switches between the two; each has its own list and nothing of the other's on screen.
 */
export type Space = 'crews' | 'projects';

export const SPACES: Space[] = ['crews', 'projects'];

export const SPACE_LABEL: Record<Space, string> = { crews: 'Crews', projects: 'Projects' };

/** Where a crew lives: a repo makes it a project, anything else is a crew you chat with. */
export const spaceOf = (p: Pick<Project, 'folders'> | undefined): Space => (chatShape(p) === 'work' ? 'projects' : 'crews');

type Job = { id: string; status: string; createdAt: number; updatedAt: number };

const RANK: Record<string, number> = { needs: 0, working: 1, ready: 2 };

/**
 * A project's open jobs in the order its list shows them: what needs you first, then what is working, then what is
 * ready. Inside each, latest active first (latestTasks). Resolved jobs are left out: they fold into one line.
 */
export function projectJobs<T extends Job>(tasks: T[]): T[] {
  return latestTasks(tasks.filter((t) => t.status !== 'done'))
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (RANK[a.t.status] ?? 3) - (RANK[b.t.status] ?? 3) || a.i - b.i)
    .map((e) => e.t);
}

/** A project's resolved jobs, the one resolved last on top. */
export function resolvedJobs<T extends Job>(tasks: T[]): T[] {
  return tasks.filter((t) => t.status === 'done').sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/** How many resolved jobs a project's list shows once you open them; the rest stay behind "Show all". */
export const RESOLVED_SHOWN = 20;
