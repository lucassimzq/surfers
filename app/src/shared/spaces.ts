import { chatShape } from './crew-chat.js';
import type { Project } from './types.js';

/*
 * What a crew is for. Crews is who you talk to: crew with no repo, and groups. Projects is where code gets built: every
 * crew that has a git repo, with its tasks under it. They are two sections of the sidebar's one list (side.ts).
 */
export type Space = 'crews' | 'projects';

/** Where a crew lives: a repo makes it a project, anything else is a crew you chat with. */
export const spaceOf = (p: Pick<Project, 'folders'> | undefined): Space => (chatShape(p) === 'work' ? 'projects' : 'crews');
