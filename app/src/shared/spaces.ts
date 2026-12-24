import { chatShape } from './crew-chat.js';
import type { Project } from './types.js';

/*
 * One app, two features (owner's pick 2026-12-20, "Crews and Projects"). Crews is who you talk to: crew with no repo,
 * and groups. Projects is where code gets built: every crew that has a git repo, with its jobs under it in sections (task-sections.ts). The Mac's rail
 * switches between the two; each has its own list and nothing of the other's on screen.
 */
export type Space = 'crews' | 'projects';

export const SPACES: Space[] = ['crews', 'projects'];

export const SPACE_LABEL: Record<Space, string> = { crews: 'Crews', projects: 'Projects' };

/** Where a crew lives: a repo makes it a project, anything else is a crew you chat with. */
export const spaceOf = (p: Pick<Project, 'folders'> | undefined): Space => (chatShape(p) === 'work' ? 'projects' : 'crews');
