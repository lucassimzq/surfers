/**
 * Your own API: checks an endpoint you add (any server speaking OpenAI's Chat Completions or Anthropic's Messages
 * format) and reads its models. Turns run through OpenCode (opencode.ts); this is only the Test in the Add endpoint
 * sheet and the model list.
 */
import type { ApiEndpoint } from '../shared/types.js';
import { providerBaseUrl } from './opencode.js';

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

class Refused extends Error {}

async function list(fx: typeof fetch, url: string, headers: Record<string, string>): Promise<{ ids: string[]; anthropic: boolean } | null> {
  let res: Response;
  try {
    res = await fx(url, { headers, signal: AbortSignal.timeout(15_000) });
  } catch {
    return null;
  }
  if (res.status === 401 || res.status === 403) throw new Refused('The endpoint didn’t accept the key.');
  if (!res.ok) return null;
  const j = await res.json().catch(() => null);
  return j ? { ids: modelIds(j), anthropic: anthropicList(j) } : null;
}

const anthropicHeaders = (key?: string): Record<string, string> => ({ 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key, Authorization: 'Bearer ' + key } : {}) });
const openaiHeaders = (key?: string): Record<string, string> => (key ? { Authorization: 'Bearer ' + key } : {});

/**
 * Finds how to talk to the URL and what it offers. With no format given it tries OpenAI's shape (as typed, then with
 * /v1), then Anthropic's. Throws with a plain reason when it can't reach it or the key is refused.
 */
export async function checkEndpoint(fx: typeof fetch, o: { baseUrl: string; format?: 'openai' | 'anthropic'; key?: string; models?: string[] }): Promise<EndpointCheck> {
  let base = o.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/.test(base)) throw new Error('Type the whole URL, starting with https:// (or http:// for a server on this Mac).');
  const openai: { format: 'openai'; baseUrl: string }[] = o.format === 'anthropic' ? [] : [{ format: 'openai', baseUrl: base }, ...(/\/v1$/.test(base) ? [] : [{ format: 'openai' as const, baseUrl: base + '/v1' }])];
  const anthropic: { format: 'anthropic'; baseUrl: string }[] = o.format === 'openai' ? [] : [{ format: 'anthropic', baseUrl: base }];
  // Services publish their Anthropic-format URL as …/anthropic: that one is tried first.
  const tries = /anthropic/i.test(base) ? [...anthropic, ...openai] : [...openai, ...anthropic];
  let answered: { format: 'openai' | 'anthropic'; baseUrl: string } | undefined;
  for (const t of tries) {
    const url = t.format === 'anthropic' ? providerBaseUrl(t) + '/models' : t.baseUrl + '/models';
    const got = await list(fx, url, t.format === 'anthropic' ? anthropicHeaders(o.key) : openaiHeaders(o.key)).catch((e) => {
      throw e instanceof Refused ? new Error(e.message) : e;
    });
    // An Anthropic-style list under /v1 answers OpenAI's ask too: its shape says which it is.
    const found = got && t.format === 'openai' && got.anthropic && !o.format ? { format: 'anthropic' as const, baseUrl: t.baseUrl.replace(/\/v1$/, '') } : t;
    if (got?.ids.length) return { ...found, models: got.ids };
    if (got) answered ||= found;
  }
  // Some services (and Anthropic-format URLs) don't list models: the names you or the preset give are used.
  const fallback = (o.models || []).map((m) => m.trim()).filter(Boolean);
  const format = o.format || answered?.format;
  if (fallback.length && format) return { format, baseUrl: answered?.baseUrl || base, models: fallback };
  if (format) return { format, baseUrl: answered?.baseUrl || base, models: [], unlisted: true };
  throw new Error('Couldn’t reach it, or it doesn’t speak the OpenAI or Anthropic format. Check the URL; for a server on this Mac, check it’s running.');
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
