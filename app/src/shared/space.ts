// Which app a crew, group or notification belongs to (docs/surfers-build-gpui.md): Surfers (the personal messenger,
// 'personal') or Surfers Build (the Rust + GPUI coding cockpit in build-app/, 'build'). Both apps attach to the same
// daemon; this decides what each one lists and which one a notification opens. Surfers Build reads the same rule in
// build-app/crates/daemon-client/src/space.rs, so keep the two in step.
import type { Group, Project, Space } from './types.js';

export type { Space };

export const SPACES: readonly Space[] = ['personal', 'build'];

export function isSpace(v: unknown): v is Space {
  return v === 'personal' || v === 'build';
}

/** A crew's space: the one you set, else 'build' when it was given a git repo, else 'personal'. */
export function spaceOf(p: Pick<Project, 'space' | 'folders'>): Space {
  if (isSpace(p.space)) return p.space;
  // Older saved crews (and partial ones in notification builds) can come without a folders list.
  return (p.folders ?? []).some((f) => f.isGit) ? 'build' : 'personal';
}

/** A group's space: the one you set, else 'build' only when every crew in it is a build crew. */
export function spaceOfGroup(g: Pick<Group, 'space' | 'members'>, projects: readonly Pick<Project, 'id' | 'space' | 'folders'>[]): Space {
  if (isSpace(g.space)) return g.space;
  const members = g.members.map((id) => projects.find((p) => p.id === id)).filter((p): p is Pick<Project, 'id' | 'space' | 'folders'> => !!p);
  return members.length > 0 && members.every((p) => spaceOf(p) === 'build') ? 'build' : 'personal';
}

/** The deep link Surfers Build opens a job by (registered in its Info.plist as the surfers-build scheme). */
export const BUILD_SCHEME = 'surfers-build';

export function buildTaskLink(taskId: string): string {
  return `${BUILD_SCHEME}://task/${encodeURIComponent(taskId)}`;
}

export function buildProjectLink(projectId: string): string {
  return `${BUILD_SCHEME}://project/${encodeURIComponent(projectId)}`;
}

/** What a surfers-build:// link points at, or null when it isn't one. */
export function parseBuildLink(url: string): { kind: 'task' | 'project'; id: string } | null {
  const m = /^surfers-build:\/\/(task|project)\/([^/?#]+)\/?(?:[?#].*)?$/.exec(url.trim());
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[2]);
    return /^[\w-]+$/.test(id) ? { kind: m[1] as 'task' | 'project', id } : null;
  } catch {
    return null;
  }
}

/**
 * Which attached app shows a notification about something in `space`: its own app when that one is attached, else
 * whichever app is (so nothing is lost when only one is installed). Null when no app is attached at all.
 */
export function noteApp(space: Space | undefined, attached: ReadonlySet<Space>): Space | null {
  const want = space ?? 'personal';
  if (attached.has(want)) return want;
  if (attached.has('personal')) return 'personal';
  if (attached.has('build')) return 'build';
  return null;
}
