import fs from 'node:fs';
import path from 'node:path';
import { findProgramFile, isWin, killTree, spawnProgram } from './platform.js';

/**
 * The app talks to GitHub only through the GitHub CLI's own sign-in: the same account and access your agents have
 * when they run gh, so there is no second sign-in to keep and no OAuth app for orgs to block. ghFetch turns
 * `gh api --include` into a fetch, so the GitHub class works the same over it. Settings, Accounts signs gh in
 * (GhSignIn) when it isn't yet.
 */

/** Runs gh with these arguments (and stdin), giving back what it printed. Rejects only when gh couldn't run at all. */
export type GhRun = (args: string[], input?: string) => Promise<{ code: number; stdout: string }>;

/** Said when gh isn't on this Mac. */
export const NO_GH = "The GitHub CLI (gh) isn't installed. Install it from cli.github.com, then sign in under Settings, Accounts.";

/** Where gh usually is: the Mac app's PATH can leave out Homebrew. */
export function ghPath(): string | undefined {
  // Windows: gh.exe, on PATH or where its installer puts it (platform.ts).
  if (isWin) return findProgramFile('gh');
  const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, 'gh');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return undefined;
}

/**
 * The real gh. It is looked for on each call, so installing gh while the app runs just works; a call without it
 * rejects with NO_GH. SURFERS_GH=off turns it off (the tests do, so they never call the real one).
 */
export function ghRunner(): GhRun | undefined {
  if (process.env.SURFERS_GH === 'off') return undefined;
  return (args, input) =>
    new Promise((resolve, reject) => {
      const bin = ghPath();
      if (!bin) return reject(new Error(NO_GH));
      const child = spawnProgram(bin, args, { env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      const timer = setTimeout(() => killTree(child), 30_000);
      child.stdout!.setEncoding('utf8').on('data', (s: string) => (out += s));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, stdout: out });
      });
      child.stdin!.end(input ?? '');
    });
}

/** Splits `gh api --include` output into a Response. Undefined when gh printed no HTTP answer (not signed in, no network). */
export function ghResponse(out: string): Response | undefined {
  const m = out.match(/^HTTP\/[\d.]+ (\d{3})[^\n]*\n/);
  if (!m) return undefined;
  // A blank line right after the status line: no headers.
  const rest = out.slice(m[0].length).replace(/^\r?\n/, '\n\n');
  const end = rest.search(/\r?\n\r?\n/);
  const head = end < 0 ? rest : rest.slice(0, end);
  const body = end < 0 ? '' : rest.slice(end).replace(/^\r?\n\r?\n/, '');
  const headers = new Headers();
  for (const line of head.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const status = Number(m[1]);
  // A Response can't carry a body with these statuses.
  return new Response([204, 304].includes(status) ? null : body, { status, headers });
}

/** A fetch for api.github.com that goes through gh's sign-in instead of a token. */
export function ghFetch(run: GhRun): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const args = ['api', '--include', '-X', (init?.method || 'GET').toUpperCase(), url.pathname.replace(/^\//, '') + url.search];
    const h = new Headers(init?.headers);
    h.forEach((v, k) => {
      if (!['authorization', 'user-agent', 'content-type'].includes(k)) args.push('-H', `${k}: ${v}`);
    });
    const body = typeof init?.body === 'string' ? init.body : undefined;
    if (body !== undefined) args.push('--input', '-');
    const r = await run(args, body);
    const res = ghResponse(r.stdout);
    if (!res) throw new Error('gh could not reach GitHub. Is it signed in? (gh auth login)');
    return res;
  }) as typeof fetch;
}

/** gh's token, for services that take a GitHub token (the GitHub MCP server). Undefined without gh or its sign-in. */
export async function ghToken(run: GhRun | undefined): Promise<string | undefined> {
  if (!run) return undefined;
  const r = await run(['auth', 'token']).catch(() => undefined);
  const t = r?.code === 0 ? r.stdout.trim() : '';
  return t || undefined;
}

/** Lists recent GitHub repos the signed-in gh user can access, for the 1-step Clone & Attach picker. */
export async function listGitHubRepos(run: GhRun | undefined, limit = 40): Promise<import('../shared/types.js').GitHubRepoItem[]> {
  if (!run) return [];
  const r = await run(['repo', 'list', '--limit', String(Math.max(1, Math.min(100, limit))), '--json', 'nameWithOwner,name,url,description,isPrivate,updatedAt,defaultBranchRef']).catch(() => undefined);
  if (!r || r.code !== 0 || !r.stdout.trim()) return [];
  try {
    const rows = JSON.parse(r.stdout) as Array<{
      nameWithOwner?: string;
      name?: string;
      url?: string;
      description?: string;
      isPrivate?: boolean;
      updatedAt?: string;
      defaultBranchRef?: { name?: string };
    }>;
    return (Array.isArray(rows) ? rows : [])
      .filter((x) => x && x.nameWithOwner && x.url)
      .map((x) => ({
        fullName: x.nameWithOwner!,
        name: x.name || x.nameWithOwner!.split('/').pop() || x.nameWithOwner!,
        url: x.url!,
        ...(x.description ? { description: x.description } : {}),
        ...(typeof x.isPrivate === 'boolean' ? { isPrivate: x.isPrivate } : {}),
        ...(x.updatedAt ? { updatedAt: x.updatedAt } : {}),
        ...(x.defaultBranchRef?.name ? { defaultBranch: x.defaultBranchRef.name } : {}),
      }));
  } catch {
    return [];
  }
}
