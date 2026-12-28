/**
 * macOS asks "Surfers would like to access files in your Downloads folder" or says "Surfers was prevented from
 * modifying apps on your Mac" whenever anything the app starts (agents, their shell commands, the tools those run)
 * reaches a protected place, because macOS blames the app that started them. The owner's rule (2026-11-24): inside
 * the folders they gave, anything goes; read-only looks (ls, cat, grep) go anywhere; going into a folder macOS guards,
 * or changing or running anything outside the given folders, asks them first, with the agent's reason.
 *
 * Purely by name: nothing here reads the disk under a protected folder, since even a stat in there makes macOS ask.
 */
import { realPath } from './platform.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readOnly, shellCommand } from './safe-commands.js';

/** Folders under your home macOS guards with its own prompt (Files and Folders, iCloud, other apps' data). */
const HOME_FOLDERS: [string, string][] = [
  ['Downloads', 'Downloads folder'],
  ['Desktop', 'Desktop'],
  ['Documents', 'Documents folder'],
  ['Pictures', 'Pictures folder'],
  ['Movies', 'Movies folder'],
  ['Music', 'Music folder'],
  ['Library/Mobile Documents', 'iCloud Drive'],
  ['Library/CloudStorage', 'cloud drives (Dropbox, Google Drive, OneDrive)'],
  ['Library/Mail', 'Mail'],
  ['Library/Messages', 'Messages'],
  ['Library/Safari', 'Safari data'],
  ['Library/Calendars', 'Calendars'],
  ['Library/Application Support/AddressBook', 'Contacts'],
  ['Library/Containers', "other apps' data"],
  ['Library/Group Containers', "other apps' data"],
];

/**
 * Windows. The rules read every path in one spelling, the one Git Bash uses: C:\Users\me\repo, C:/Users/me/repo
 * and /c/Users/me/repo are all /c/Users/me/repo here, so the same checks work on both systems. Windows has its own
 * list of folders to ask about and of places programs live, and it has no prompts of its own to warn about.
 */
let WIN = process.platform === 'win32';

/** For tests: read paths the Windows way (or not), whatever this computer is. Returns what it was. */
export function windowsRules(on: boolean): boolean {
  const was = WIN;
  WIN = on;
  return was;
}

/** A Windows path in the rules' spelling; anything else as it is. */
export function unixPath(p: string): string {
  if (!WIN) return p;
  const m = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(p);
  if (m) return ('/' + m[1].toLowerCase() + '/' + (m[2] || '').replace(/\\/g, '/')).replace(/\/+$/, '') || '/';
  // \\server\share\folder, and relative paths written with backslashes.
  return /^\\\\/.test(p) || (!p.includes('/') && /^[\w.-]+\\/.test(p)) ? p.replace(/\\/g, '/') : p;
}

/** The rules' spelling back as Windows writes it, for what the owner reads: /c/Users/me becomes C:\Users\me. */
function shown(p: string): string {
  const m = WIN ? /^\/([a-z])(\/.*)?$/.exec(p) : null;
  return m ? `${m[1].toUpperCase()}:${(m[2] || '/').replace(/\//g, '\\')}` : p;
}

const homeDir = () => unixPath(os.homedir());
/** The temp folder, by its real name: Windows often hands out the short spelling (C:\Users\JOHNSM~1\…) of the same folder. Cached per tmpdir + mode. */
let cachedTemp: { key: string; val: string } | null = null;
const tempDir = () => {
  const raw = os.tmpdir();
  const key = (WIN ? 'w:' : 'p:') + raw;
  if (cachedTemp && cachedTemp.key === key) return cachedTemp.val;
  let val: string;
  try {
    val = unixPath(realPath(raw));
  } catch {
    val = unixPath(raw);
  }
  cachedTemp = { key, val };
  return val;
};

/** A command's name without its folder, or .exe on Windows. */
const program = (w: string) => {
  const name = path.posix.basename(unixPath(w));
  return WIN ? name.replace(/\.(exe|cmd|bat)$/i, '') : name;
};

/** The scope with its folders in the rules' spelling. */
function scoped(scope: PrivacyScope): PrivacyScope {
  if (!WIN) return scope;
  return { ...scope, allowed: scope.allowed.map(unixPath), cwd: unixPath(scope.cwd), ...(scope.home ? { home: unixPath(scope.home) } : {}), ...(scope.data ? { data: unixPath(scope.data) } : {}) };
}

/** Folders under your home to ask about on Windows. */
const HOME_FOLDERS_WIN: [string, string][] = [
  ['Downloads', 'Downloads folder'],
  ['Desktop', 'Desktop'],
  ['Documents', 'Documents folder'],
  ['Pictures', 'Pictures folder'],
  ['Videos', 'Videos folder'],
  ['Music', 'Music folder'],
  ['OneDrive', 'OneDrive'],
];

/** Where Windows keeps installed programs, on any drive. */
const WIN_PROGRAMS = /^\/[a-z]\/(Program Files|Program Files \(x86\))(\/|$)/i;
/** The system, installed programs and Git Bash's own folders: reads and runs there are everyday. */
const WIN_EVERYDAY = /^\/[a-z]\/(Windows|Program Files|Program Files \(x86\)|ProgramData)(\/|$)/i;
const BASH_FOLDERS = ['/usr', '/bin', '/etc', '/dev', '/tmp', '/proc', '/mingw64', '/mingw32', '/clangarm64'];

export interface PrivacyScope {
  /** Folders the owner gave or the app owns: project folders, the task's copies and scratch, uploads, the data folder. */
  allowed: string[];
  /** Where relative paths start. */
  cwd: string;
  home?: string;
  /** The app's data folder. The files in it that hold the app's own keys are never an agent's to open (KEY_FILES). */
  data?: string;
}

export interface PrivacyHit {
  /** folder: a protected folder; home: a search across your whole home (or the disk); apps: changing an app; outside: changing or running something outside the folders you gave; keys: the app's own keys, refused without asking you. */
  kind: 'folder' | 'home' | 'apps' | 'outside' | 'keys';
  /** What it reaches, in words: "Downloads folder", "apps on your Mac". Also the key for "Allow for this task". */
  label: string;
  /** The permission card's question. */
  text: string;
}

const within = (dir: string, p: string) => {
  // Windows doesn't tell upper from lower case in file names.
  if (WIN) [dir, p] = [dir.toLowerCase(), p.toLowerCase()];
  return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
};

/** Files in the data folder that hold the app's own keys. */
const KEY_FILES = ['runtime.json', 'relay.json', 'phone.json', 'secrets.json', 'secrets.win.json'];
/** Whether a path is one of those files, or a search that reads them. The data folder's old name still leads to it. */
function reachesKeys(p: string, how: 'read' | 'search' | 'write', data: string | undefined): boolean {
  if (!data) return false;
  const at = p.toLowerCase();
  const dir = data.toLowerCase();
  // Surfers and Surfers Dev (channel.ts) keep out of each other's too.
  const names = dir.match(/^(.*\/)(?:surfers|surfers dev|agent orchestrator)$/)?.[1];
  const dirs = names === undefined ? [dir] : ['surfers', 'surfers dev', 'agent orchestrator'].map((n) => names + n);
  return dirs.some((d) => (how === 'search' && at === d) || KEY_FILES.some((f) => at === `${d}/${f}`));
}

/** Inside an app bundle, or in /Applications or ~/Applications. */
export function inAppBundle(p: string, home = homeDir()): boolean {
  if (WIN) return WIN_PROGRAMS.test(p) || within(path.posix.join(home, 'AppData/Local/Programs'), p);
  return within('/Applications', p) || within(path.posix.join(home, 'Applications'), p) || p.split('/').some((s) => /\.app$/i.test(s));
}

/** The protected folder p is in, if any. */
function protectedFolder(p: string, home: string): string | undefined {
  for (const [rel, label] of WIN ? HOME_FOLDERS_WIN : HOME_FOLDERS) if (within(path.posix.join(home, rel), p)) return label;
  if (!WIN && within('/Volumes', p) && p !== '/Volumes') return 'external drives';
  return undefined;
}

/** A folder whose search walks into protected folders: your home, ~/Library, /Users or the whole disk. */
function holdsProtected(p: string, home: string): boolean {
  if (WIN) return p === '/' || /^\/[a-z]$/.test(p) || /^\/[a-z]\/users$/i.test(p) || within(p, home);
  return p === '/' || p === '/Users' || p === '/Volumes' || p === home || p === path.posix.join(home, 'Library');
}

/** "~/code/x" for a path under your home. */
export function tilde(p: string, home = homeDir()): string {
  // Windows has no ~ of its own: the owner reads the whole path, the way Explorer shows it.
  if (WIN) return shown(p);
  return p === home ? '~' : p.startsWith(home + '/') ? '~' + p.slice(home.length) : p;
}

function hit(kind: PrivacyHit['kind'], label: string, write = false): PrivacyHit {
  if (WIN) {
    if (kind === 'apps') return { kind, label, text: 'Change programs installed on your PC?' };
    if (kind === 'home') return { kind, label, text: `Search ${label}? It reaches Downloads, Desktop and Documents.` };
    if (kind === 'folder') return { kind, label, text: `Go into your ${label}?` };
  }
  if (kind === 'apps') return { kind, label, text: 'Change apps on your Mac? macOS will also ask you to let Surfers modify apps.' };
  if (kind === 'home') return { kind, label, text: `Search ${label}? It reaches Downloads, Desktop and Documents, so macOS will also ask you about each.` };
  if (kind === 'outside') return { kind, label, text: `${write ? 'Change or run something' : 'Work'} outside the folders you gave, in ${label}?` };
  return { kind, label, text: `Go into your ${label}? macOS will also ask you to let Surfers in.` };
}

/** Places reads and runs go every day: the system, installed tools, temp folders and Xcode's build output. Never "outside" in the asking sense. */
function everyday(p: string, home = homeDir()): boolean {
  if (WIN) return WIN_EVERYDAY.test(p) || BASH_FOLDERS.some((d) => within(d, p)) || within(tempDir(), p);
  if (within(path.posix.join(home, 'Library/Developer/Xcode/DerivedData'), p)) return true;
  if (['/usr', '/bin', '/sbin', '/System', '/Library', '/etc', '/private/etc', '/opt', '/dev', '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].some((d) => within(d, p))) return true;
  return within(tempDir(), p);
}

/** Installed tools under your home (~/.local/bin, ~/.nvm, ~/.cargo…): running them is everyday, changing them isn't. */
const toolDir = (p: string, home: string) =>
  within(home, p) && p !== home && (/^\/\.[^/]+\//.test(p.slice(home.length)) || (WIN && /^\/AppData\//i.test(p.slice(home.length))));

/** A word as the path it names: ~ and $HOME expanded, relative to cwd. Undefined for anything that isn't plainly a path. */
export function pathOf(word: string, scope: PrivacyScope): string | undefined {
  scope = scoped(scope);
  const home = scope.home ?? homeDir();
  let w = word.replace(/^['"]|['"]$/g, '');
  const eq = /^--?[A-Za-z][\w-]*=(.+)$/.exec(w);
  if (eq) w = eq[1];
  w = unixPath(w).replace(/^~(?=\/|$)/, home).replace(/^\$(HOME|\{HOME\}|USERPROFILE|\{USERPROFILE\}|env:USERPROFILE)(?=\/|$)/, home);
  if (!w || w.includes('$') || w.includes('`') || w.startsWith('~') || w.startsWith('-')) return undefined;
  // A glob only counts up to the folder it sits in.
  const parts = w.split('/');
  const g = parts.findIndex((x) => /[*?[\]{}]/.test(x));
  const fixed = g < 0 ? w : parts.slice(0, g).join('/') || (w.startsWith('/') ? '/' : '.');
  return path.posix.resolve(scope.cwd, fixed);
}

/**
 * What a path reaches. read: one file or folder; search: everything under it; write: changing it or running
 * something on it. Inside the folders you gave, anything goes. Reads go anywhere except the folders macOS guards.
 */
export function pathHit(p: string, how: 'read' | 'search' | 'write', scope: PrivacyScope): PrivacyHit | undefined {
  scope = scoped(scope);
  p = unixPath(p);
  const home = scope.home ?? homeDir();
  if (reachesKeys(p, how, scope.data)) return { kind: 'keys', label: 'Surfers’ own keys', text: 'Open the file that holds Surfers’ own keys?' };
  if (scope.allowed.some((a) => within(a, p))) return undefined;
  // A freshly built .app in a temp folder or Xcode's DerivedData isn't an installed app.
  const built = within(path.posix.join(home, 'Library/Developer'), p) || /^\/(private\/)?(tmp|var\/folders)\//.test(p) || within(tempDir(), p);
  if (how === 'write' && inAppBundle(p, home) && !built) return hit('apps', APPS());
  const f = protectedFolder(p, home);
  if (f) return hit('folder', f);
  // Searching a folder that only holds one of yours (a project inside ~/Documents) is still inside what you gave.
  if (how === 'search' && holdsProtected(p, home)) return hit('home', p === home ? 'your whole home folder' : p === '/' ? 'your whole disk' : p);
  if (how === 'write' && !everyday(p, home)) return hit('outside', tilde(p, home), true);
  return undefined;
}

/** What the card calls installed software, also the key for "Allow for this task". */
const APPS = () => (WIN ? 'programs on your PC' : 'apps on your Mac');

/** Commands that walk every folder under the ones they're given. */
const SEARCHES = new Set(['find', 'fd', 'fdfind', 'rg', 'ag', 'ack', 'du', 'tree', 'rsync']);
/** Change only the last path they're given. */
const COPIES = new Set(['cp', 'ditto', 'rsync', 'install', 'ln']);

/** Homebrew casks, the Mac App Store and system updates install into /Applications. */
function installsApps(w: string[]): boolean {
  const [cmd, sub, ...rest] = w;
  if (cmd === 'brew') {
    if (!['install', 'reinstall', 'upgrade', 'uninstall', 'remove', 'rm'].includes(sub)) return false;
    // `brew upgrade` on its own upgrades every cask too.
    return rest.includes('--cask') || rest.includes('--casks') || (sub === 'upgrade' && !rest.some((x) => !x.startsWith('-')));
  }
  if (cmd === 'mas') return ['install', 'upgrade', 'uninstall', 'purchase'].includes(sub);
  // Windows: winget, Chocolatey and Scoop install programs for the whole PC; msiexec runs an installer.
  if (cmd === 'winget' || cmd === 'choco' || cmd === 'scoop') return ['install', 'upgrade', 'uninstall', 'update', 'remove'].includes(sub);
  if (cmd === 'msiexec') return true;
  if (cmd === 'softwareupdate') return [sub, ...rest].some((x) => /^(-[a-zA-Z]*[ia][a-zA-Z]*|--install|--all)$/.test(x));
  return false;
}

/** One simple command of a shell line: its words, and the files its redirects write (> f, >> f) and read (< f). */
export interface ShellCommand {
  words: string[];
  writes: string[];
  reads: string[];
}

/**
 * A shell line as the simple commands it runs, the way the shell reads it: quotes kept as one word, heredoc
 * bodies and here-strings dropped (they're the command's input, not its arguments), redirects split out, and the
 * commands inside $(…), `…`, <(…) and (…) read as commands of their own. exact is false when a quote or $( never
 * closes; the commands read up to there still come back, heredocs already dropped.
 */
export function shellCommands(line: string): { commands: ShellCommand[]; exact: boolean } {
  const out: ShellCommand[] = [];
  let i = 0;
  let broken = false;
  const run = (closer: string) => {
    let cur: ShellCommand = { words: [], writes: [], reads: [] };
    let word = '';
    let inWord = false;
    let inDouble = false;
    /** Where the next word goes: a redirect's file, a heredoc's delimiter, or nowhere (a here-string). */
    let next: 'write' | 'read' | 'heredoc' | 'skip' | undefined;
    const heredocs: string[] = [];
    const endWord = () => {
      if (inWord) {
        if (next === 'write') cur.writes.push(word);
        else if (next === 'read') cur.reads.push(word);
        else if (next === 'heredoc') heredocs.push(word);
        // A lone { or } only groups commands.
        else if (next !== 'skip' && word !== '{' && word !== '}') cur.words.push(word);
        next = undefined;
      }
      word = '';
      inWord = false;
    };
    const endPart = () => {
      endWord();
      if (cur.words.length || cur.writes.length || cur.reads.length) out.push(cur);
      cur = { words: [], writes: [], reads: [] };
    };
    const nested = (to: string) => {
      run(to);
      // Stands for whatever the inner command prints: never a path we can read.
      word += '$(…)';
      inWord = true;
    };
    for (; i < line.length; i++) {
      const c = line[i];
      const after = line[i + 1];
      if (inDouble) {
        if (c === '"') inDouble = false;
        // Windows: "C:\Users\me" keeps its backslashes (bash keeps them too, before anything but " $ ` and \).
        else if (c === '\\' && after !== undefined && WIN && !'"$`\\'.includes(after)) word += c;
        else if (c === '\\' && after !== undefined) word += line[++i];
        else if (c === '$' && after === '(') {
          i += 2;
          nested(')');
        } else if (c === '`') {
          i++;
          nested('`');
        } else word += c;
        continue;
      }
      if (c === closer) {
        endPart();
        return;
      }
      if (c === "'") {
        const end = line.indexOf("'", i + 1);
        // Never closes: the rest is one word.
        if (end < 0) broken = true;
        word += line.slice(i + 1, end < 0 ? line.length : end);
        inWord = true;
        i = end < 0 ? line.length : end;
      } else if (c === '"') {
        inDouble = true;
        inWord = true;
      } else if (c === '\\' && WIN && after !== undefined && /[\w.]/.test(after)) {
        // Windows: a backslash before a name is a path's (C:\Users, as PowerShell and cmd write it). Bash would
        // drop it; reading it as a path asks once too often there, never once too few.
        word += c;
        inWord = true;
      } else if (c === '\\') {
        if (after !== '\n' && after !== undefined) {
          word += after;
          inWord = true;
        }
        i++;
      } else if (c === '$' && after === '(') {
        i += 2;
        nested(')');
      } else if (c === '`') {
        i++;
        nested('`');
      } else if ((c === '<' || c === '>') && after === '(') {
        // Process substitution <(…): its own commands.
        endWord();
        i += 2;
        run(')');
      } else if (c === '<' && after === '<') {
        endWord();
        if (line[i + 2] === '<') {
          next = 'skip';
          i += 2;
        } else {
          next = 'heredoc';
          i += line[i + 2] === '-' ? 2 : 1;
        }
      } else if (c === '<' || c === '>' || (c === '&' && after === '>')) {
        // 2>file and 2>&1: the fd number isn't a word.
        if (inWord && /^\d+$/.test(word)) {
          word = '';
          inWord = false;
        } else endWord();
        if (c === '&') i++;
        if (line[i + 1] === '>' || line[i + 1] === '|') i++;
        if (line[i + 1] === '&') {
          // Duplicating a descriptor (2>&1, >&-) names no file.
          i++;
          while (/[\d-]/.test(line[i + 1] ?? '')) i++;
        } else next = c === '<' ? 'read' : 'write';
      } else if (c === '|' || c === ';' || c === '&' || c === '\n' || c === '(' || c === ')') {
        endPart();
        if (c === '\n' && heredocs.length) {
          // Skip each heredoc's body, up to the line that holds only its delimiter.
          let pos = i + 1;
          for (const d of heredocs.splice(0)) {
            while (pos < line.length) {
              const e = line.indexOf('\n', pos);
              const text = line.slice(pos, e < 0 ? line.length : e);
              pos = e < 0 ? line.length : e + 1;
              if (text.replace(/^\t+/, '').trimEnd() === d) break;
            }
          }
          i = pos - 1;
        }
      } else if (c === '#' && !inWord) {
        const e = line.indexOf('\n', i);
        i = (e < 0 ? line.length : e) - 1;
      } else if (/\s/.test(c)) {
        endWord();
      } else {
        word += c;
        inWord = true;
      }
    }
    if (inDouble || closer) broken = true;
    endPart();
  };
  run('');
  return { commands: out, exact: !broken };
}

/** Words that are never a file: web addresses and multi-line text (an inline script, a message). */
const notPath = (x: string) => /^[a-z][\w+.-]*:\/\//i.test(x) || x.includes('\n');

/**
 * Whether a path outside the folders could be real: under your home, or under a top-level folder that exists.
 * An API route (/api/relay/skip) or a regex that happens to start with / names nothing on disk. Only ever stats
 * the top-level folder, never anything inside a protected one.
 */
function couldBeReal(p: string, home: string): boolean {
  // A regex or sed script cut at its first glob character leaves just /.
  if (p === '/') return false;
  if (within(home, p)) return true;
  const top = '/' + (p.split('/')[1] ?? '');
  try {
    if (WIN) {
      // /c/… is a drive: real when the folder under it exists (C:\Users). Anything else must be one of Git Bash's own folders.
      const drive = /^\/([a-z])(?:\/([^/]+))?/.exec(p);
      if (drive && (p.split('/')[1] ?? '').length === 1) return fs.existsSync(`${drive[1]}:/${drive[2] ?? ''}`);
      return BASH_FOLDERS.includes(top);
    }
    return fs.existsSync(top);
  } catch {
    return false;
  }
}

/** Shells that run the script they're given with -c. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
/** Words that start a command without being it. */
const PREFIX = /^(sudo|env|command|nohup|time|exec|xargs|caffeinate|if|then|else|elif|do|done|fi|esac|while|until|!|[A-Za-z_][A-Za-z0-9_]*=.*)$/;

/** Commands that run inside a container or on another machine: their paths aren't on this Mac. */
function elsewhere(w: string[]): boolean {
  const [cmd, sub] = [program(w[0]), w[1]];
  if (cmd === 'ssh') return true;
  return ['docker', 'podman', 'nerdctl', 'kubectl'].includes(cmd) && ['exec', 'run'].includes(sub) && !w.some((x) => /^(-v|--volume|--mount)(=|$)/.test(x));
}

/** The words of a command without what only starts it: sudo, VAR=x, timeout 20, then, do… */
function bare(words: string[]): string[] {
  const w = [...words];
  for (;;) {
    if (w.length && PREFIX.test(w[0])) w.shift();
    else if (w[0] === 'timeout' || w[0] === 'gtimeout' || w[0] === 'nice') {
      w.shift();
      while (w.length > 1 && (w[0].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(w[0]))) w.shift();
    } else return w;
  }
}

/** The first protected place a shell command reaches. Best effort: it reads words, not what the shell expands. */
export function commandHit(command: string, scope: PrivacyScope): PrivacyHit | undefined {
  scope = scoped(scope);
  const { commands: parts, exact } = shellCommands(command);
  // A line we can't fully read is never taken as read-only.
  const parsed = exact;
  const home = scope.home ?? homeDir();
  let cwd = scope.cwd;
  for (const part of parts) {
    // Windows: C:\… and C:/… words read as /c/…, so the checks below see one spelling.
    const w = bare(part.words).map((x) => (WIN && /^[A-Za-z]:[\\/]/.test(x) ? unixPath(x) : x));
    const here = { ...scope, cwd };
    // Files a redirect reads or writes: > out.txt changes it, whatever the command is.
    for (const [list, how] of [[part.reads, 'read'], [part.writes, 'write']] as const) {
      for (const x of list) {
        const p = notPath(x) ? undefined : pathOf(x, here);
        const h = p ? pathHit(p, how, here) : undefined;
        if (h && (h.kind !== 'outside' || couldBeReal(p!, home))) return h;
      }
    }
    if (!w.length) continue;
    const cmd = program(w[0]);
    // PowerShell and cmd take the line they run the same way: powershell -Command "…", cmd /c "…".
    const inner = /^(powershell|pwsh)$/i.test(cmd) ? w.findIndex((x) => /^-(c|command)$/i.test(x)) : /^cmd$/i.test(cmd) ? w.findIndex((x) => /^\/[ck]$/i.test(x)) : -1;
    if (inner > 0 && w[inner + 1] !== undefined) {
      const h = commandHit(w.slice(inner + 1).join(' '), here);
      if (h) return h;
      continue;
    }
    if (SHELLS.has(cmd) && /^-[a-z]*c[a-z]*$/.test(w[1] ?? '') && w[2] !== undefined) {
      const h = commandHit(w[2], here);
      if (h) return h;
      continue;
    }
    if (cmd === 'cd') {
      const to = w[1] ? pathOf(w[1], here) : (scope.home ?? homeDir());
      if (to) {
        const h = pathHit(to, 'read', here);
        if (h) return h;
        cwd = to;
      }
      continue;
    }
    if (installsApps([cmd, ...w.slice(1)])) return hit('apps', APPS());
    if (elsewhere(w)) continue;
    // Read-only commands (ls, cat, grep, git log…) go anywhere but the guarded folders. Anything else is a change or a run.
    // `for f in a b` only lists words; what the loop does comes in its own commands.
    const writes = cmd !== 'for' && (!parsed || !readOnly(w));
    if (writes && !scope.allowed.some((a) => within(a, cwd)) && !everyday(cwd, home)) return hit('outside', tilde(cwd, home), true);
    const flags = w.slice(1).filter((x) => x.startsWith('-'));
    const recursive = SEARCHES.has(cmd) || flags.some((x) => /^-[a-zA-Z]*[rR]/.test(x) || x === '--recursive');
    // A search's bare words are patterns as often as folders (rg TODO), so only words that look like paths count there.
    const words = w.slice(1).filter((x) => !notPath(x)).filter((x) => !recursive || /^['"]?(\/|~|\$HOME|\$\{HOME\}|\.)|\//.test(x));
    // A container's mount (~/Downloads:/data) is the Mac folder before the colon.
    const targets = words.map((x) => pathOf(/^(docker|podman|nerdctl)$/.test(cmd) ? x.replace(/:.*$/, '') : x, here)).filter((x): x is string => !!x);
    // A search with no folder named walks where it stands.
    if (recursive && !targets.length) targets.push(cwd);
    // A script or program of yours outside the folders runs there; installed tools (~/.local/bin, /usr/bin) don't count.
    const prog = /^(\/|~|\$HOME|\.)/.test(w[0]) ? pathOf(w[0], here) : undefined;
    // Running an installed app's program (headless Chrome for a screenshot) doesn't change the app.
    if (prog && !toolDir(prog, home) && !inAppBundle(prog, home)) {
      const h = pathHit(prog, 'write', here);
      if (h) return h;
    }
    for (const [i, t] of targets.entries()) {
      // A copy only changes where it lands, the last path.
      const write = writes && (!COPIES.has(cmd) || i === targets.length - 1);
      const h = pathHit(t, write ? 'write' : recursive ? 'search' : 'read', here);
      // A word only counts as a change outside the folders when it could name something real on disk.
      if (h && (h.kind !== 'outside' || couldBeReal(t, home))) return h;
    }
  }
  return undefined;
}

/** The first protected place an agent's tool call reaches: file tools by their path, Bash by its command. */
export function toolHit(name: string, input: Record<string, unknown>, scope: PrivacyScope): PrivacyHit | undefined {
  scope = scoped(scope);
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const command = name === 'PowerShell' ? str('command') : shellCommand(name, input);
  if (command !== undefined) return commandHit(command, scope);
  if (name === 'Read' || name === 'NotebookRead' || name === 'LS') {
    const p = pathOf(str('file_path') || str('notebook_path') || str('path'), scope);
    return p ? pathHit(p, 'read', scope) : undefined;
  }
  if (name === 'Glob' || name === 'Grep') {
    const dir = pathOf(str('path') || '.', scope);
    const fromDir = dir ? pathHit(dir, 'search', scope) : undefined;
    if (fromDir) return fromDir;
    // A pattern can carry its own folder: "~/Downloads/**/*.pdf".
    const pat = name === 'Glob' ? str('pattern') : str('glob');
    if (/^(\/|~|\$HOME)/.test(unixPath(pat))) {
      const p = pathOf(pat, scope);
      return p ? pathHit(p, 'search', scope) : undefined;
    }
    return undefined;
  }
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) {
    const p = pathOf(str('file_path') || str('notebook_path'), scope);
    if (p && reachesKeys(p, 'write', scope.data)) return pathHit(p, 'write', scope);
    if (!p || scope.allowed.some((a) => within(a, p))) return undefined;
    // A file tool's edit outside the folders you gave always asks, system folders included.
    // Keyed by its folder, so "Allow for this task" covers the files next to it.
    const h = pathHit(p, 'write', scope);
    return h && h.kind !== 'outside' ? h : hit('outside', tilde(path.posix.dirname(p), scope.home ?? homeDir()), true);
  }
  return undefined;
}

/** What the agent hears when the owner says no (or the lead can't ask). */
export function privacyRefusal(h: PrivacyHit): string {
  if (h.kind === 'keys') return 'That holds Surfers’ own keys, which no agent gets. Use your tools for what you need from the app, or tell the owner what is missing.';
  if (h.kind === 'apps' && WIN) return "The owner didn't allow changing programs installed on their PC (Program Files, winget, installers). Leave them as they are, or tell the owner what to run themselves.";
  if (h.kind === 'apps') return "The owner didn't allow changing apps on their Mac (/Applications, .app bundles, Homebrew casks). Leave apps as they are, or tell the owner what to run themselves.";
  if (h.kind === 'outside') return `The owner didn't allow changing or running things in ${h.label}, outside the folders they gave. Work in your folders instead, or tell the owner what you need there and why.`;
  return `The owner keeps their ${h.label.replace(/^your /, '')} private. Stay in your working folders and the project's folders; if you need a file from there, ask the owner to attach it.`;
}

/** The permission card's question, with the agent's own reason when it gave one (Claude Code's command description). */
export function privacyQuestion(h: PrivacyHit, reason?: string): string {
  const why = (reason || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  return why ? `${h.text} Reason: ${why.replace(/[.]?$/, '.')}` : h.text;
}
