/**
 * Decides which shell commands a task may run without asking.
 * A command runs on its own only when every part of it (split on |, ;, &&, ||) is read-only,
 * or matches a command you chose "Always allow" for in this project.
 * Anything this file can't read with confidence asks you.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWin, realPath } from './platform.js';

/**
 * The shell command in a Claude Code tool call, or undefined when the tool takes none. The same rules hold for every
 * tool that runs one: Monitor starts a command and reads along.
 */
export function shellCommand(name: string, input: Record<string, unknown>): string | undefined {
  const command = typeof input.command === 'string' ? input.command : '';
  return name === 'Bash' || (name === 'Monitor' && command) ? command : undefined;
}

export interface CommandCheck {
  /** Every part is read-only or allowed by a rule. */
  safe: boolean;
  /** A rule to offer as "Always allow <rule>", when the parts that asked share one. */
  suggest?: string;
}

/** Read-only with any arguments. */
const ANY_ARGS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep',
  'which', 'type', 'stat', 'du', 'df', 'basename', 'dirname', 'realpath', 'readlink',
  'cut', 'tr', 'diff', 'cmp', 'comm', 'nl', 'true', 'false', 'date', 'whoami', 'uname',
  'jq', 'column', 'cd', 'test', '[', 'md5sum', 'shasum', 'sha256sum', 'hostname', 'id',
]);

/**
 * Programs where `--version` only prints a version and stops. There is no rule for "any program":
 * `sh -v` and `python3 -v` are not version checks, they run whatever is piped in.
 */
const VERSION_LONG = new Set([
  'node', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'git', 'python', 'python3', 'pip', 'pip3', 'ruby', 'go', 'cargo', 'rustc',
  'rustup', 'java', 'swift', 'tsc', 'docker', 'gh', 'make', 'cmake', 'brew', 'curl', 'claude', 'codex', 'gemini',
]);
/** The same for the short forms, only where that letter means "version" and nothing else. */
const VERSION_SHORT: Record<string, Set<string>> = {
  '-v': new Set(['node', 'npm', 'pnpm', 'yarn', 'bun']),
  '-V': new Set(['python', 'python3', 'pip', 'pip3', 'cargo', 'rustc', 'rustup', 'curl', 'deno']),
  version: new Set(['git', 'go', 'docker']),
};

/** Read-only git subcommands, with any arguments (writes like --output are caught below). */
const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'ls-files', 'ls-tree', 'rev-parse', 'blame', 'grep', 'describe',
  'shortlog', 'cat-file', 'show-ref', 'merge-base', 'name-rev', 'for-each-ref', 'rev-list',
  'count-objects', 'whatchanged', 'diff-tree', 'diff-files', 'diff-index', 'check-ignore',
]);

/** Never offered as a one-word "Always allow": they run whatever comes after them. */
const NO_SHORT_RULE = new Set([
  'sh', 'bash', 'zsh', 'fish', 'python', 'python3', 'node', 'deno', 'bun', 'ruby', 'perl', 'php',
  'npx', 'pnpx', 'env', 'xargs', 'eval', 'exec', 'command', 'nohup', 'time', 'timeout', 'watch',
]);
/** Never offered at all. */
const NO_RULE = new Set(['sudo', 'su', 'rm', 'rmdir', 'dd', 'mkfs', 'chmod', 'chown', 'eval', 'exec']);

/** Splits a command line into its parts. Returns null if it has anything we don't read, like $(…), backticks or writes to a file. */
export function splitCommand(cmd: string): string[][] | null {
  const parts: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endPart = () => {
    endWord();
    if (words.length) parts.push(words);
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const next = cmd[i + 1];
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end < 0) return null;
      word += cmd.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        // As bash reads it: inside "…" a backslash only escapes $ ` " \ (and a line end); before anything else it stays.
        if (cmd[j] === '\\' && j + 1 < cmd.length && '$`"\\\n'.includes(cmd[j + 1])) {
          s += cmd[++j];
          continue;
        }
        if (cmd[j] === '`' || (cmd[j] === '$' && cmd[j + 1] === '(')) return null;
        s += cmd[j];
      }
      if (j >= cmd.length) return null;
      word += s;
      inWord = true;
      i = j;
      continue;
    }
    if (c === '\\') {
      if (next === '\n') {
        i++;
        continue;
      }
      if (next === undefined) return null;
      word += next;
      inWord = true;
      i++;
      continue;
    }
    if (c === '`' || (c === '$' && next === '(')) return null;
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      // Subshells and groups: only when they stand alone as a word; inside a word (like a regex) they're text.
      if (!inWord && (next === undefined || /\s/.test(next))) return null;
      // A ( outside quotes is never plain text to the shell, at the start of a word or stuck to one:
      // zsh runs code from it (`*(e:'cmd':)`, `*(+fn)`, `=(cmd)`, `${(e)x}`).
      if (c === '(') return null;
      word += c;
      inWord = true;
      continue;
    }
    if (c === '|' || c === ';' || c === '&' || c === '\n') {
      // 2>&1 and &>/dev/null are handled as redirects below.
      if (c === '&' && next === '>') {
        const rest = cmd.slice(i + 2).match(/^\s*(\S+)/);
        if (!rest || rest[1] !== '/dev/null') return null;
        endWord();
        i += 1 + rest[0].length;
        continue;
      }
      endPart();
      if ((c === '|' || c === '&') && next === c) i++;
      continue;
    }
    if (c === '>' || c === '<') {
      // Allowed: >/dev/null, 2>/dev/null, 2>&1, 1>&2, and reading a file with <. Not: >file, >>file, <<heredoc, <(…).
      const fd = inWord && /^\d$/.test(word) ? word : '';
      if (inWord && !fd) endWord();
      if (c === '<') {
        if (next === '<' || next === '(') return null;
        if (fd) return null;
        // Reading a file: skip the file name.
        const rest = cmd.slice(i + 1).match(/^\s*([^\s|;&<>]+)/);
        if (!rest) return null;
        // The name is skipped unread, so it must not be able to run anything: no $(…), backticks or zsh (…).
        if (/[(`]/.test(rest[1])) return null;
        i += rest[0].length;
        continue;
      }
      if (next === '(') return null;
      let j = i + 1;
      if (cmd[j] === '>') j++;
      if (cmd[j] === '&') {
        const m = cmd.slice(j + 1).match(/^[12]/);
        if (!m) return null;
        word = '';
        inWord = false;
        i = j + 1;
        continue;
      }
      const rest = cmd.slice(j).match(/^\s*([^\s|;&<>]+)/);
      if (!rest || rest[1] !== '/dev/null') return null;
      word = '';
      inWord = false;
      i = j + rest[0].length - 1;
      continue;
    }
    if (/\s/.test(c)) {
      endWord();
      continue;
    }
    word += c;
    inWord = true;
  }
  endPart();
  return parts;
}

/** A read-only part, like `git log -5` or `grep -i foo`. */
export function readOnly(words: string[]): boolean {
  const [cmd, ...args] = words;
  if (!cmd || cmd.includes('=') || cmd.startsWith('$')) return false;
  if (ANY_ARGS.has(cmd)) return true;
  // `node --version` and the like, for programs we know only print it.
  if (args.length === 1 && ((args[0] === '--version' && VERSION_LONG.has(cmd)) || VERSION_SHORT[args[0]]?.has(cmd))) return true;
  switch (cmd) {
    case 'git':
      return gitReadOnly(args);
    case 'find':
      return !args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a));
    case 'sort':
      // Not -o / --output (writes a file) or --compress-program (runs a program). Long flags may be cut short: --o, --co.
      return !args.some((a) => a === '-o' || /^--(o|co)/.test(a) || /^-[a-zA-Z]*o/.test(a));
    case 'sed':
      return sedPrintOnly(args);
    case 'uniq':
      // `uniq in out` writes out: at most one file name.
      return uniqFiles(args) <= 1;
    case 'tree':
      // Not -o file, or -R (which adds -o for every folder).
      return !args.some((a) => a.startsWith('--output') || /^-[a-zA-Z0-9]*[oR]/.test(a));
    case 'rg':
      // --pre and --hostname-bin run a program.
      return !args.some((a) => a.startsWith('--pre') || a.startsWith('--hostname-bin'));
    case 'ag':
      // --pager runs a program; ag also takes it cut short (--pag).
      return !args.some((a) => a.startsWith('--pa'));
    case 'file':
      // -C / --compile writes a magic file.
      return !args.some((a) => a.startsWith('--co') || /^-[a-zA-Z0-9]*C/.test(a));
    case 'npm':
    case 'pnpm':
    case 'yarn':
      return args.length > 0 && ['ls', 'list', 'why', 'view', 'info'].includes(args[0]) && !args.includes('--global') && !args.includes('-g');
    default:
      return false;
  }
}

/** sed that only prints lines: `sed -n '10,20p' file`, `sed -n -e 1p -e '$p' file`. Every script must be a plain print: no w, e, r, s, -i or -f. */
function sedPrintOnly(args: string[]): boolean {
  const print = (s: string | undefined) => s !== undefined && /^[\d,$ ]*p$/.test(s);
  let quiet = false;
  let scripts = 0;
  let words = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-') || a === '-') {
      // With no -e before it, the first plain word is the script. Later ones are files to read.
      if (!scripts && !words && !print(a)) return false;
      if (!scripts && !words) scripts++;
      words++;
      continue;
    }
    // Only -n, -E, -r and -e script, alone or joined (-nE, -ne). Anything else (-i, -f, -s, long flags) asks.
    if (!/^-[nEr]*e?$/.test(a)) return false;
    if (a.includes('n')) quiet = true;
    if (a.endsWith('e')) {
      if (!print(args[++i])) return false;
      scripts++;
    }
  }
  return quiet && scripts > 0;
}

/** How many file names a uniq command has (its second one is written). Flags that take a number skip it. */
function uniqFiles(args: string[]): number {
  let files = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return files + args.length - i - 1;
    if (a.startsWith('-') && a !== '-') {
      if (/^-[a-zA-Z]*[fsw]$/.test(a)) i++;
      continue;
    }
    files++;
  }
  return files;
}

function gitReadOnly(args: string[]): boolean {
  let i = 0;
  // Global flags before the subcommand. -c can set an alias or pager that runs anything, so it asks.
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') i += 2;
    else if (args[i] === '--no-pager' || args[i] === '-P') i++;
    else return false;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub) return false;
  // -O<cmd> / --open-files-in-pager=<cmd> run a program, also joined to the flag and cut short (--op), or behind other letters in git grep (-nO<cmd>).
  if (rest.some((a) => a.startsWith('--output') || a === '--ext-diff' || a.startsWith('--textconv') || /^(-O|--op)/.test(a) || (sub === 'grep' && /^-[a-zA-Z0-9]*O/.test(a)))) return false;
  if (GIT_READ.has(sub)) return true;
  const flagsOnly = rest.every((a) => a.startsWith('-'));
  switch (sub) {
    case 'branch':
      if (rest.some((a) => /^-(d|D|m|M|c|C|f|u)$|^--(delete|move|copy|force|set-upstream|set-upstream-to|unset-upstream|edit-description)/.test(a))) return false;
      return flagsOnly || rest.some((a) => /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)/.test(a));
    case 'tag':
      if (rest.some((a) => /^-(d|a|s|u|f|m|F)$|^--(delete|annotate|sign|force|message|file)/.test(a))) return false;
      return rest.length === 0 || rest.some((a) => a === '-l' || a === '--list');
    case 'remote':
      return rest.length === 0 || (rest.length === 1 && rest[0] === '-v') || rest[0] === 'show' || rest[0] === 'get-url';
    case 'stash':
      return rest[0] === 'list' || rest[0] === 'show';
    case 'worktree':
      return rest[0] === 'list';
    case 'config':
      return rest.some((a) => ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(a));
    case 'reflog':
      return rest.length === 0 || rest[0] === 'show' || rest[0].startsWith('-');
    case 'symbolic-ref':
      // Reading where a name points. -d deletes it, -m and a second name set it.
      return rest.every((a) => !a.startsWith('-') || ['-q', '--quiet', '--short', '--recurse', '--no-recurse'].includes(a)) && rest.filter((a) => !a.startsWith('-')).length <= 1;
    default:
      return false;
  }
}

/** Does this part match a rule like "npm test"? The rule's words must be the part's first words. */
export function matchesRule(words: string[], rule: string): boolean {
  const r = rule.trim().split(/\s+/).filter(Boolean);
  return r.length > 0 && r.length <= words.length && r.every((w, i) => words[i] === w);
}

/** The rule to offer for a part: `npm test`, `make build`, `npm run lint`. Undefined if no narrow rule fits. */
export function ruleFor(words: string[]): string | undefined {
  const [cmd, a, b] = words;
  if (!cmd || NO_RULE.has(cmd) || cmd.includes('=') || cmd.startsWith('$')) return undefined;
  const word = (w?: string) => w !== undefined && /^[\w@][\w.:@/-]*$/.test(w) && !w.startsWith('-');
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(cmd) && a === 'run') return word(b) ? `${cmd} run ${b}` : undefined;
  if (word(a)) return `${cmd} ${a}`;
  if (NO_SHORT_RULE.has(cmd)) return undefined;
  return cmd;
}

/** Checks a whole command line against the read-only list and the project's rules. */
export function checkCommand(command: string, rules: string[] = [], readOnlyRuns = true): CommandCheck {
  const parts = splitCommand(command);
  if (!parts || !parts.length) return { safe: false };
  const asking = parts.filter((w) => !(readOnlyRuns && readOnly(w)) && !rules.some((r) => matchesRule(w, r)));
  if (!asking.length) return { safe: true };
  const suggestions = new Set(asking.map(ruleFor));
  if (suggestions.size !== 1) return { safe: false };
  const [only] = suggestions;
  return { safe: false, suggest: only };
}

/**
 * Why a command can't be undone, or undefined. These ask the owner first in every command mode, even
 * "Run everything" or after "Allow for this task": a force push, deleting a remote branch or repo,
 * rewriting history, throwing away uncommitted work, or deleting folders outside the working folder.
 * Best effort on plain commands: it reads words, not shell expansions.
 */
export function riskyCommand(command: string, task?: TaskPaths): string | undefined {
  return riskOf(command, task)?.text;
}

/** What the permission card says for a risky command, and its detail line when that isn't the command itself. */
export interface Risk {
  text: string;
  detail?: string;
}

const DELETE_FOLDERS = 'Delete these folders? rm can\'t be undone.';

/** Like riskyCommand, with the card's wording. Given the task's paths, deletes inside its scratch folder aren't risky and temp folders it made get a clearer card. */
export function riskOf(command: string, task?: TaskPaths): Risk | undefined {
  let deletes = false;
  for (const part of command.split(/&&|\|\||;|\||\n/)) {
    const w = part.trim().split(/\s+/).filter(Boolean).map((x) => x.replace(/^['"]|['"]$/g, ''));
    while (w.length && /^(sudo|env|command|nohup|time|[A-Za-z_][A-Za-z0-9_]*=.*)$/.test(w[0])) w.shift();
    if (!w.length) continue;
    if (w[0] === 'git') {
      let i = 1;
      while (i < w.length && w[i].startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
      const sub = w[i];
      const rest = w.slice(i + 1);
      const flag = (re: RegExp) => rest.some((x) => re.test(x));
      if (sub === 'push') {
        if (flag(/^(--force|--force-with-lease|--force-if-includes|--mirror)(=.*)?$/) || flag(/^-[a-zA-Z]*f[a-zA-Z]*$/) || rest.some((x) => x.startsWith('+')))
          return { text: 'Force push? It replaces the branch on the remote, and the commits it drops are gone for everyone.' };
        if (flag(/^(--delete|-d)$/) || rest.some((x) => /^:[^:]+$/.test(x))) return { text: 'Delete a branch on the remote? It can\'t be undone from here.' };
      }
      if (sub === 'reset' && flag(/^--hard$/)) return { text: 'Throw away uncommitted changes? git reset --hard can\'t be undone.' };
      if (sub === 'clean' && flag(/^-[a-zA-Z]*f/)) return { text: 'Delete untracked files? git clean can\'t be undone.' };
      if (sub === 'branch' && (flag(/^-[a-zA-Z]*D/) || (flag(/^(--delete|-d)$/) && flag(/^(--force|-f)$/)))) return { text: 'Delete a branch that may not be merged? Its commits can be lost.' };
      if (sub === 'filter-branch' || sub === 'filter-repo') return { text: 'Rewrite the history of the repo? It can\'t be undone once pushed.' };
      if (sub === 'stash' && (rest[0] === 'clear' || rest[0] === 'drop')) return { text: 'Delete stashed changes? They can\'t be brought back.' };
    }
    if (w[0] === 'gh' && w.includes('delete')) return { text: 'Delete something on GitHub? It can\'t be undone.' };
    if (w[0] === 'rm' || w[0] === 'rmdir') {
      const flags = w.slice(1).filter((x) => x.startsWith('-'));
      const recursive = w[0] === 'rmdir' || flags.some((x) => /^-[a-zA-Z]*[rR]/.test(x) || x === '--recursive');
      const targets = w.slice(1).filter((x) => !x.startsWith('-'));
      // Inside the working folder (node_modules, dist) runs on its own. Outside it, or all of it, asks.
      if (recursive && targets.some(outsideLooking)) {
        if (!task) return { text: DELETE_FOLDERS };
        deletes = true;
      }
    }
  }
  if (!deletes || !task) return undefined;
  const found = sortDeletes(command, task);
  if (!found || found.other) return { text: DELETE_FOLDERS };
  if (!found.own.length) return undefined;
  const oldest = Math.max(...found.own.map((x) => x.age));
  const what = found.own.every((x) => x.folder) ? 'folder' : found.own.every((x) => !x.folder) ? 'file' : 'item';
  const text = found.own.length === 1 ? `Delete a temporary ${what} this task made ${ago(oldest)}?` : `Delete ${found.own.length} temporary ${what}s this task made, the oldest ${ago(oldest)}?`;
  return { text, detail: found.own.map((x) => x.path).join('\n') };
}

/** A delete target that names something outside the working folder, or all of it. Inside it (node_modules, dist) runs on its own. */
const outsideLooking = (x: string) => /^(\/|~|\$HOME|\$\{HOME\}|\$\{?(TMPDIR|TMP|TEMP)\}?|\.\.|[A-Za-z]:[\\/]|\\\\)/.test(x) || x === '.' || x === './' || x === '*' || x === '.*';

/** Where a task's commands run and its scratch folder, for telling its own temporary files from everything else. */
export interface TaskPaths {
  /** The task's scratch folder (its TMPDIR), symlinks resolved. */
  scratch: string;
  /** Where its commands start. */
  cwd: string;
  /** When the task started: temporary folders made after this, by you, are the task's own. */
  since: number;
  home?: string;
  now?: number;
}

const GLOB = /[*?[\]{}]/;

/** Follows the path one part at a time like the kernel does: symlinks resolved as they come, so link/.. goes where the link points. */
function physical(start: string, rest: string[]): string {
  let cur = start;
  for (let i = 0; i < rest.length; i++) {
    const part = rest[i];
    if (!part || part === '.') continue;
    if (part === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, part);
    try {
      cur = realPath(next);
    } catch {
      // Missing from here on: the rest can only be read as written.
      return path.resolve(next, ...rest.slice(i + 1).filter(Boolean));
    }
  }
  return cur;
}

const realOr = (p: string) => {
  try {
    return realPath(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * A word from a command as the path it names: ~, $HOME and $TMPDIR (or $TMP, $TEMP, the scratch folder) expanded,
 * relative to cwd, .. and symlinks resolved. A glob is only read in the last part, as the folder it sits in.
 * Undefined for anything else (other variables, globs higher up, .. after a glob).
 */
export function targetPath(word: string, task: TaskPaths, cwd = task.cwd): { path: string; glob: boolean } | undefined {
  const home = task.home ?? os.homedir();
  let w = word
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/^\$(HOME|\{HOME\})(?=[\\/]|$)/, home)
    .replace(/^\$(TMPDIR|TMP|TEMP|\{TMPDIR\}|\{TMP\}|\{TEMP\})(?=[\\/]|$)/, task.scratch);
  if (!w || w.includes('$') || w.startsWith('~')) return undefined;
  let parts: string[];
  let start: string;
  if (isWin) {
    // Git Bash writes drives as /c/Users/me and keeps /tmp for the temp folder. Any other /… is a folder inside Git
    // Bash itself, never the task's: not read here, so it asks.
    const drive = /^\/([A-Za-z])(?=\/|$)/.exec(w);
    if (drive) w = `${drive[1].toUpperCase()}:\\${w.slice(3)}`;
    else if (/^\/tmp(?=\/|$)/.test(w)) w = os.tmpdir() + w.slice(4);
    else if (/^[\\/]/.test(w)) return undefined;
    const abs = /^[A-Za-z]:(?=[\\/]|$)/.test(w);
    parts = (abs ? w.slice(2) : w).split(/[\\/]/);
    start = abs ? w.slice(0, 2).toUpperCase() + '\\' : realOr(cwd);
  } else {
    parts = w.split('/');
    start = w.startsWith('/') ? '/' : realOr(cwd);
  }
  const g = parts.findIndex((x) => GLOB.test(x));
  if (g < 0) return { path: physical(start, parts), glob: false };
  // Only the last part may be a glob, with nothing after it: deeper globs or a trailing slash can follow links out.
  if (g !== parts.length - 1) return undefined;
  return { path: physical(start, parts.slice(0, g)), glob: true };
}

/** Inside a folder, or the folder itself. Windows: either slash, and c:\Users is C:\users. */
const within = (dir: string, p: string) => {
  if (!isWin) return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
  const [d, q] = [dir, p].map((x) => x.replace(/\//g, '\\').toLowerCase());
  return q === d || q.startsWith(d.endsWith('\\') ? d : d + '\\');
};

/** The system's temp folders: /tmp, /private/tmp, /var/folders/…/T and os.tmpdir(), symlinks resolved. */
function tempRoots(): string[] {
  if (isWin) return [realOr(os.tmpdir())];
  return [...new Set(['/tmp', '/private/tmp', os.tmpdir()].map(realOr))];
}

/** Inside a system temp folder, not the folder itself. */
function inTemp(p: string): boolean {
  if (/^\/(private\/)?var\/folders\/[^/]+\/[^/]+\/T\/[^/]/.test(p)) return true;
  return tempRoots().some((r) => p !== r && within(r, p));
}

type Kind = { kind: 'scratch' } | { kind: 'own'; path: string; age: number; folder: boolean } | { kind: 'other' };

/** Is this delete target in the scratch folder, a temp folder this task made, or anything else? */
function kindOf(word: string, task: TaskPaths, cwd: string | undefined): Kind {
  const t = cwd === undefined && !(isWin ? /^(\/|~|\$|[A-Za-z]:[\\/])/ : /^(\/|~|\$)/).test(word) ? undefined : targetPath(word, task, cwd);
  if (!t) return { kind: 'other' };
  const scratch = realOr(task.scratch);
  if (within(scratch, t.path)) return { kind: 'scratch' };
  // Another task's scratch folder, or a folder holding this one's, is never the task's own, however new.
  if (t.glob || within(path.dirname(scratch), t.path) || within(t.path, scratch) || !inTemp(t.path)) return { kind: 'other' };
  try {
    const st = fs.lstatSync(t.path);
    const mine = typeof process.getuid !== 'function' || st.uid === process.getuid();
    const born = st.birthtimeMs || 0;
    if (!mine || !born || born < task.since) return { kind: 'other' };
    return { kind: 'own', path: t.path, age: Math.max(0, (task.now ?? Date.now()) - born), folder: st.isDirectory() };
  } catch {
    return { kind: 'other' };
  }
}

/** One part's words as the part runs them, or undefined for a part we don't read (sudo, env, …). */
function deletePart(words: string[]): { cmd: string; targets: string[] } | undefined {
  const [cmd, ...rest] = words;
  if (cmd !== 'rm' && cmd !== 'rmdir') return undefined;
  const i = rest.indexOf('--');
  const targets = i < 0 ? rest.filter((x) => !x.startsWith('-')) : [...rest.slice(0, i).filter((x) => !x.startsWith('-')), ...rest.slice(i + 1)];
  return { cmd, targets };
}

/** The folders a command's risky deletes name, sorted: the task's own temp ones, and whether any is something else. Undefined when the command can't be read. */
function sortDeletes(command: string, task: TaskPaths): { own: Extract<Kind, { kind: 'own' }>[]; other: boolean } | undefined {
  const parts = splitCommand(command);
  if (!parts) return undefined;
  const own: Extract<Kind, { kind: 'own' }>[] = [];
  let other = false;
  let cwd: string | undefined = task.cwd;
  for (const w of parts) {
    if (w[0] === 'cd') {
      cwd = w[1] ? targetPath(w[1], task, cwd)?.path : undefined;
      continue;
    }
    // sudo, env and the like: the delete runs as someone or something we don't check.
    if (/^(sudo|env|command|nohup|time|xargs|[A-Za-z_][A-Za-z0-9_]*=.*)$/.test(w[0] || '') && w.slice(1).some((x) => x === 'rm' || x === 'rmdir')) other = true;
    const d = deletePart(w);
    if (!d) continue;
    for (const x of d.targets.filter(outsideLooking)) {
      const k = kindOf(x, task, cwd);
      if (k.kind === 'own') own.push(k);
      else if (k.kind === 'other') other = true;
    }
  }
  return { own, other };
}

/** Only deletes inside the task's scratch folder (and cd): runs on its own in every mode. */
export function scratchOnly(command: string, task: TaskPaths): boolean {
  const parts = splitCommand(command);
  if (!parts?.length) return false;
  let cwd: string | undefined = task.cwd;
  let deletes = 0;
  for (const w of parts) {
    if (w[0] === 'cd') {
      if (!w[1]) return false;
      cwd = targetPath(w[1], task, cwd)?.path;
      if (!cwd) return false;
      continue;
    }
    const d = deletePart(w);
    if (!d || !d.targets.length) return false;
    if (!d.targets.every((x) => kindOf(x, task, cwd).kind === 'scratch')) return false;
    deletes++;
  }
  return deletes > 0;
}

/** "20 minutes ago", for the card. */
function ago(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m === 1 ? 'a minute ago' : `${m} minutes ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'a day ago' : `${d} days ago`;
}
