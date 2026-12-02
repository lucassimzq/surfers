import type { GhRun } from '../src/server/gh-cli';

/**
 * A stand-in gh CLI over a fake fetch: `gh api` calls become requests to https://api.github.com that the fake
 * answers, printed back the way `gh api --include` prints them; `gh auth token` prints token.
 */
export function ghVia(f: typeof fetch, token = 'gho_test'): GhRun {
  return async (args, input) => {
    if (args[0] === 'auth' && args[1] === 'token') return { code: 0, stdout: token + '\n' };
    if (args[0] !== 'api') return { code: 1, stdout: '' };
    const method = args[args.indexOf('-X') + 1] || 'GET';
    const p = args[4];
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token };
    args.forEach((a, i) => {
      if (a !== '-H') return;
      const [k, ...v] = args[i + 1].split(':');
      // gh lowercases them; the fakes read them as written (If-None-Match).
      headers[k.trim().replace(/(^|-)\w/g, (c) => c.toUpperCase())] = v.join(':').trim();
    });
    const res = await f('https://api.github.com/' + p, { method, headers, body: input || undefined });
    const head = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}\n`).join('');
    const body = await res.text();
    return { code: res.ok ? 0 : 1, stdout: `HTTP/2.0 ${res.status} X\n${head}\n${body}` };
  };
}
