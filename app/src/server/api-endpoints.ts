/**
 * Your own API: checks an endpoint you add (any server speaking OpenAI's Chat Completions or Anthropic's Messages
 * format) and reads its models. Turns run through OpenCode (opencode.ts); this is only the Test in the Add endpoint
 * sheet and the model list.
 */
import type { ApiEndpoint } from '../shared/types.js';
import { providerBaseUrl } from './opencode.js';
import { MAC } from './platform.js';

export interface EndpointCheck {
  format: 'openai' | 'anthropic';
  baseUrl: string;
  models: string[];
  /** It answered but listed no models: the sheet asks for names. */
  unlisted?: boolean;
}

/** Anthropic's list marks each entry `type: "model"`; OpenAI's (and Ollama's) mark it `object: "model"`. */
const anthropicList = (json: any) => Array.isArray(json?.data) && json.data.length > 0 && json.data.every((r: any) => r?.type === 'model' && r?.object === undefined);

/** Ids from an OpenAI- or Anthropic-style list ({ data: [{ id }] }), or Ollama's own ({ models: [{ name }] }). */
export function modelIds(json: any): string[] {
  const rows: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
  const ids = rows.map((r) => String(r?.id || r?.name || r?.model || '').trim()).filter(Boolean);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

const UNREACHED = `Couldn’t reach it, or it doesn’t speak the OpenAI or Anthropic format. Check the URL; for a server on this ${MAC}, check it’s running.`;

const REFUSED = 'The endpoint didn’t accept the key.';
/** Some services (Z.ai) answer 200 and put the refusal in the body: { code: 401, success: false }. */
const refusedIn = (j: any) => [401, 403].includes(Number(j?.code)) && j?.success === false;

/** `up`: something answered there, whatever it said. */
async function list(fx: typeof fetch, url: string, headers: Record<string, string>): Promise<{ up: boolean; refused?: boolean; got?: { ids: string[]; anthropic: boolean } }> {
  let res: Response;
  try {
    // A redirect isn't followed: it would take the key to a server you didn't type.
    res = await fx(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  } catch {
    return { up: false };
  }
  if (res.status === 401 || res.status === 403) return { up: true, refused: true };
  if (!res.ok) return { up: true };
  const j = await res.json().catch(() => null);
  if (refusedIn(j)) return { up: true, refused: true };
  return { up: true, ...(j ? { got: { ids: modelIds(j), anthropic: anthropicList(j) } } : {}) };
}

/** A service that lists no models: one tiny message to the first name, the only way to know the key and the name work. */
async function tryModel(fx: typeof fetch, t: { format: 'openai' | 'anthropic'; baseUrl: string }, model: string, key?: string): Promise<void> {
  const anthropic = t.format === 'anthropic';
  const res = await fx(providerBaseUrl(t) + (anthropic ? '/messages' : '/chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(anthropic ? anthropicHeaders(key) : openaiHeaders(key)) },
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Hi' }] }),
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) throw new Error(UNREACHED);
  if (res.status === 401 || res.status === 403 || refusedIn(await res.clone().json().catch(() => null))) throw new Error(REFUSED);
  if (res.status >= 300 && res.status < 400) throw new Error('It sends you on to another address. Type that one instead.');
  if (res.status === 404) throw new Error(`It answered, but found no model called ${model} there. Check the URL and the model names.`);
  if (res.status >= 500) throw new Error(`The endpoint answered with an error (${res.status}). Try again in a moment.`);
  // Out of credit, too many requests or a picky limit: the key and the URL are right.
}

const anthropicHeaders = (key?: string): Record<string, string> => ({ 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key, Authorization: 'Bearer ' + key } : {}) });
const openaiHeaders = (key?: string): Record<string, string> => (key ? { Authorization: 'Bearer ' + key } : {});

/**
 * Finds how to talk to the URL and what it offers. With no format given it tries OpenAI's shape (as typed, then with
 * /v1), then Anthropic's. Throws with a plain reason when it can't reach it or the key is refused.
 */
export async function checkEndpoint(fx: typeof fetch, o: { baseUrl: string; format?: 'openai' | 'anthropic'; key?: string; models?: string[] }): Promise<EndpointCheck> {
  let base = o.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/.test(base)) throw new Error(`Type the whole URL, starting with https:// (or http:// for a server on this ${MAC}).`);
  const openai: { format: 'openai'; baseUrl: string }[] = o.format === 'anthropic' ? [] : [{ format: 'openai', baseUrl: base }, ...(/\/v1$/.test(base) ? [] : [{ format: 'openai' as const, baseUrl: base + '/v1' }])];
  const anthropic: { format: 'anthropic'; baseUrl: string }[] = o.format === 'openai' ? [] : [{ format: 'anthropic', baseUrl: base }];
  // Services publish their Anthropic-format URL as …/anthropic: that one is tried first.
  const tries = /anthropic/i.test(base) ? [...anthropic, ...openai] : [...openai, ...anthropic];
  let answered: { format: 'openai' | 'anthropic'; baseUrl: string } | undefined;
  let reached = false;
  let refused = false;
  for (const t of tries) {
    const url = t.format === 'anthropic' ? providerBaseUrl(t) + '/models' : t.baseUrl + '/models';
    const { up, got, refused: no } = await list(fx, url, t.format === 'anthropic' ? anthropicHeaders(o.key) : openaiHeaders(o.key));
    // Each format sends the key its own way, so one refusal isn't the last word.
    refused ||= !!no;
    reached ||= up;
    // An Anthropic-style list under /v1 answers OpenAI's ask too: its shape says which it is.
    const found = got && t.format === 'openai' && got.anthropic && !o.format ? { format: 'anthropic' as const, baseUrl: t.baseUrl.replace(/\/v1$/, '') } : t;
    if (got?.ids.length) return { ...found, models: got.ids };
    if (got) answered ||= found;
  }
  if (refused) throw new Error(REFUSED);
  // Some services (and Anthropic-format URLs) don't list models: the names you or the preset give are used.
  const fallback = (o.models || []).map((m) => m.trim()).filter(Boolean);
  const format = o.format || answered?.format || (/anthropic/i.test(base) ? 'anthropic' : undefined);
  if (!reached || !format) throw new Error(UNREACHED);
  const at = { format, baseUrl: answered?.baseUrl || base };
  if (!fallback.length) return { ...at, models: [], unlisted: true };
  await tryModel(fx, at, fallback[0], o.key);
  return { ...at, models: fallback };
}

/** Two URLs on the same server (scheme, name and port): where a saved key may go. */
export function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a.trim()).origin === new URL(b.trim()).origin;
  } catch {
    return false;
  }
}

/** A short id for a new endpoint from its name ("Moonshot (Kimi)" → "moonshot-kimi"), not used by another. */
export function endpointId(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'api';
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** Your own API's models for the menu: every endpoint's, headed by its name. */
export function endpointModels(eps: ApiEndpoint[]) {
  return eps.flatMap((ep) => ep.models.map((m) => ({ id: `${ep.id}/${m}`, label: m, efforts: [] as never[], group: ep.name })));
}
