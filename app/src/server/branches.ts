/**
 * Branch names for tasks: always type/slug, like fix/login-button (the owner's rule).
 * The app names a task's branch itself, and blocks shell commands that make a branch with any other name.
 */

export const BRANCH_TYPES = ['feature', 'fix', 'chore', 'docs', 'refactor', 'test'] as const;
export type BranchType = (typeof BRANCH_TYPES)[number];

const VALID = new RegExp(`^(${BRANCH_TYPES.join('|')})/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$`);

export function validBranch(name: string): boolean {
  return VALID.test(name) && !name.includes('..') && !name.endsWith('.lock') && !name.endsWith('.');
}

/** Words that say nothing about the change, left out of a branch slug. */
const FILLER = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'in', 'on', 'with']);
/** Leading verbs that the type already says. */
const TYPE_VERBS: Record<BranchType, string[]> = {
  fix: ['fix', 'fixes', 'fixed'],
  feature: ['add', 'adds', 'build', 'make'],
  chore: ['chore'],
  docs: ['document', 'docs'],
  refactor: ['refactor'],
  test: ['test', 'tests'],
};

/** A short slug from a title: lowercase words joined by -, at most 40 characters, cut at a word. */
export function branchSlug(title: string, type: BranchType): string {
  let words = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length > 1 && TYPE_VERBS[type].includes(words[0])) words = words.slice(1);
  const kept = words.filter((w) => !FILLER.has(w));
  if (kept.length) words = kept;
  let out = '';
  for (const w of words) {
    const next = out ? out + '-' + w : w;
    if (next.length > 40) break;
    out = next;
  }
  return out || words[0]?.slice(0, 40) || 'task';
}

/** Guesses the type from the title when the lead didn't give one. */
export function guessType(title: string): BranchType {
  const t = title.toLowerCase();
  if (/\b(fix|bug|broken|crash|error|wrong|doesn'?t|does not|isn'?t)\b/.test(t)) return 'fix';
  if (/\b(readme|docs?|document)\b/.test(t)) return 'docs';
  if (/\b(refactor|clean ?up|tidy|rename)\b/.test(t)) return 'refactor';
  if (/\b(tests?|coverage)\b/.test(t)) return 'test';
  if (/\b(bump|upgrade|update deps|dependenc|chore|ci)\b/.test(t)) return 'chore';
  return 'feature';
}

export function asBranchType(s: unknown): BranchType | undefined {
  const v = String(s || '').trim().toLowerCase().replace(/\/$/, '');
  if (v === 'feat') return 'feature';
  return (BRANCH_TYPES as readonly string[]).includes(v) ? (v as BranchType) : undefined;
}

/** type/slug, with -2, -3… added while taken says the name is in use. */
export function pickBranch(type: BranchType, title: string, taken: (name: string) => boolean): string {
  const base = type + '/' + branchSlug(title, type);
  if (!taken(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken(base + '-' + i)) return base + '-' + i;
  return base + '-' + Date.now().toString(36);
}

/**
 * The branch names a shell command would create: git checkout -b/-B, git switch -c/-C/--create,
 * git branch <name> (not when listing, deleting or showing), git worktree add -b, git push … :<name>.
 * Best effort on plain commands. It reads the words, it is not a shell.
 */
export function branchesMadeBy(command: string): string[] {
  const out: string[] = [];
  for (const part of command.split(/&&|\|\||;|\||\n/)) {
    const w = part.trim().split(/\s+/).filter(Boolean);
    let i = w.indexOf('git');
    if (i < 0) continue;
    i++;
    // Skip git's own options like -C dir or -c key=value.
    while (i < w.length && w[i].startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    const sub = w[i];
    const rest = w.slice(i + 1);
    const after = (flags: string[]) => {
      const k = rest.findIndex((x) => flags.includes(x));
      return k >= 0 ? rest[k + 1] : undefined;
    };
    let name: string | undefined;
    if (sub === 'checkout') name = after(['-b', '-B']);
    else if (sub === 'switch') name = after(['-c', '-C', '--create', '--force-create']) || rest.find((x) => x.startsWith('--create='))?.slice(9);
    else if (sub === 'worktree' && rest[0] === 'add') name = after(['-b', '-B']);
    else if (sub === 'branch') {
      const listing = rest.some((x) => /^(-d|-D|--delete|-l|--list|-a|--all|-r|--remotes|-v|-vv|--show-current|--contains|--merged|--no-merged|-u|--set-upstream-to|--unset-upstream|--edit-description)$/.test(x) || x.startsWith('--set-upstream-to=') || x.startsWith('--format'));
      if (!listing) {
        const moving = rest.findIndex((x) => x === '-m' || x === '-M' || x === '--move' || x === '-c' || x === '-C' || x === '--copy');
        const names = rest.filter((x) => !x.startsWith('-'));
        // git branch -m new  or  git branch -m old new: the last name is the new one.
        name = moving >= 0 ? names[names.length - 1] : names[0];
      }
    } else if (sub === 'push') {
      const spec = rest.filter((x) => !x.startsWith('-'))[1];
      if (spec?.includes(':')) {
        const dst = spec.split(':')[1].replace(/^refs\/heads\//, '');
        if (dst) name = dst;
      }
    }
    if (name) out.push(name.replace(/^['"]|['"]$/g, ''));
  }
  return out;
}

/** What the agent is told when a command would make a branch with the wrong name. */
export function branchRuleMessage(bad: string, own: string): string {
  return `Branch names must be type/slug, like fix/login-button or chore/bump-deps (types: ${BRANCH_TYPES.join(', ')}). "${bad}" isn't. Stay on ${own}, or pick a name in that form.`;
}

