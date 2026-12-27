/**
 * OpenRouter (openrouter.ai): one key for hundreds of models, paid from your OpenRouter credit. Turns run through
 * OpenCode (opencode.ts); this file is what the app asks OpenRouter itself:
 * - its models that can use tools, with prices, for the model menu (GET /api/v1/models)
 * - your key's credit: used, limit, left, today (GET /api/v1/key)
 * - the browser sign-in that hands the app a key without copy and paste (OAuth with PKCE: openrouter.ai/auth, then
 *   POST /api/v1/auth/keys). OpenRouter allows a localhost callback on any port.
 * Read from OpenRouter's docs (Dec 2026).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AgentModel, PlanUsage } from '../shared/types.js';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';
const AUTH_PAGE = 'https://openrouter.ai/auth';
const SIGN_IN_TIMEOUT = 10 * 60 * 1000;

/** "0.000003" dollars per token → 3 dollars per million. Missing or negative (OpenRouter's "-1" for variable) → undefined. */
function perMillion(v: unknown): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 1_000_000 * 10_000) / 10_000;
}

const CHAT = '/api/v1/chat/completions';
/** A model a chat turn can use: it takes tools and answers chat calls (":batch" ones only take batches). "~…-latest" are second names for models in the list. */
const canChat = (m: any) =>
  typeof m?.id === 'string' && !!m.id && !m.id.startsWith('~') && !m.id.endsWith(':batch') && (!Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools')) && (!Array.isArray(m.endpoints) || m.endpoints.includes(CHAT));

/** OpenRouter's models for chat turns, as menu entries: its own names, prices per million tokens, newest first. */
export function openrouterModels(json: any): AgentModel[] {
  const data: any[] = Array.isArray(json?.data) ? json.data : [];
  return data
    .filter(canChat)
    .sort((a, b) => (Number(b.created) || 0) - (Number(a.created) || 0))
    .map((m) => {
      const pin = perMillion(m.pricing?.prompt);
      const pout = perMillion(m.pricing?.completion);
      const efforts: AgentModel['efforts'] = [];
      return {
        id: String(m.id),
        // "Moonshot: Kimi K3" reads as the maker and the model; the menu keeps just the model.
        label: String(m.name || m.id).replace(/^[^:]{1,40}:\s+/, ''),
        efforts,
        ...(pin !== undefined && pout !== undefined ? { price: { in: pin, out: pout } } : {}),
        ...(m.id === 'openrouter/auto' ? { isDefault: true } : {}),
      };
    });
}

export async function askOpenrouterModels(fx: typeof fetch): Promise<AgentModel[]> {
  // The whole list: OpenRouter's own filter for tools leaves out its Auto Router, the app's default.
  const res = await fx(`${OPENROUTER_API}/models`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
  return openrouterModels(await res.json());
}

/** Your key's credit from GET /key: limit and limit_remaining only when the key has a limit. */
export function openrouterCredit(json: any): PlanUsage | null {
  const d = json?.data;
  if (!d || typeof d !== 'object') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const all = num(d.usage) ?? 0;
  const limit = num(d.limit);
  const left = num(d.limit_remaining) ?? (limit !== undefined ? Math.max(0, limit - all) : undefined);
  // `usage` is everything the key ever used, but a limit can start over each day, week or month: against one, what's gone of it counts.
  const used = limit !== undefined ? Math.round(Math.max(0, limit - left!) * 1e6) / 1e6 : all;
  const today = num(d.usage_daily);
  return {
    credit: { used, ...(limit !== undefined ? { limit } : {}), ...(left !== undefined ? { left } : {}), ...(today !== undefined ? { today } : {}) },
    checkedAt: Date.now(),
  };
}

export async function askOpenrouterCredit(fx: typeof fetch, key: string): Promise<PlanUsage | null> {
  const res = await fx(`${OPENROUTER_API}/key`, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 403) throw new Error('OpenRouter didn’t accept the key');
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
  return openrouterCredit(await res.json());
}

/** Checks a pasted key: its shape, then that OpenRouter knows it. */
export async function checkOpenrouterKey(key: string, fx?: typeof fetch): Promise<void> {
  if (!/^sk-or-[\w-]{20,}$/.test(key)) throw new Error('That doesn’t look like an OpenRouter key. It starts with sk-or-.');
  if (!fx) return;
  const res = await fx(`${OPENROUTER_API}/key`, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res) throw new Error('Couldn’t reach OpenRouter to check the key. Try again in a moment.');
  if (res.status === 401 || res.status === 403) throw new Error('OpenRouter didn’t accept that key.');
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}. Try again in a moment.`);
}

/** A PKCE pair: the verifier the app keeps and the S256 challenge it sends. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

/** The page that asks you to allow the app, with the address OpenRouter sends you back to. */
export function authUrl(callback: string, challenge: string): string {
  const u = new URL(AUTH_PAGE);
  u.searchParams.set('callback_url', callback);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

/** Trades the code from the redirect for a key. */
export async function exchangeCode(fx: typeof fetch, code: string, verifier: string): Promise<string> {
  const res = await fx(`${OPENROUTER_API}/auth/keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`OpenRouter didn’t hand over a key (${res.status}). Try again.`);
  const j = (await res.json().catch(() => null)) as any;
  const key = typeof j?.key === 'string' ? j.key : '';
  if (!key) throw new Error('OpenRouter didn’t hand over a key. Try again.');
  return key;
}

const DONE_PAGE = (ok: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>Surfers</title><body style="font:16px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#FAFAF9;color:#141518"><p>${ok ? 'OpenRouter is connected. You can close this tab and go back to Surfers.' : 'That didn’t work. Go back to Surfers and try again.'}</p></body>`;

/**
 * The browser sign-in: listens once on a free localhost port, opens OpenRouter's page, and resolves with the key once
 * you allow it. Rejects when you cancel (the signal), it times out, or OpenRouter sends no code.
 */
export async function openrouterSignIn(o: { fx: typeof fetch; open: (url: string) => void; signal: AbortSignal; timeoutMs?: number }): Promise<string> {
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(12).toString('hex');
  const servers: http.Server[] = [];
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
        const u = URL.canParse(req.url || '/', 'http://localhost') ? new URL(req.url || '/', 'http://localhost') : undefined;
        // The state is in the path, so OpenRouter can add ?code= without clashing with a query of ours.
        if (u?.pathname !== `/callback/${state}`) {
          res.statusCode = 404;
          return res.end();
        }
        const c = u.searchParams.get('code');
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(DONE_PAGE(!!c));
        if (c) resolve(c);
        else reject(new Error('OpenRouter didn’t send a code. Try again.'));
      };
      const s = http.createServer(handle);
      servers.push(s);
      s.on('error', reject);
      const timer = setTimeout(() => reject(new Error('The sign-in took too long. Try again.')), o.timeoutMs ?? SIGN_IN_TIMEOUT);
      timer.unref?.();
      o.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
      s.listen(0, '127.0.0.1', () => {
        const port = (s.address() as { port: number }).port;
        // Browsers may take "localhost" to either loopback address: the same port on ::1 too, when it's free.
        const v6 = http.createServer(handle);
        v6.on('error', () => undefined);
        v6.listen(port, '::1', () => servers.push(v6));
        o.open(authUrl(`http://localhost:${port}/callback/${state}`, challenge));
      });
    });
    return await exchangeCode(o.fx, code, verifier);
  } finally {
    for (const s of servers) {
      s.closeAllConnections?.();
      s.close();
    }
  }
}
