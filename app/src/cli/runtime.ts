import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDev } from '../server/channel.js';
import { dataFolders } from '../server/data-move.js';
import { defaultDataDir } from '../server/store.js';
import { alive } from '../server/platform.js';

export interface LocalRuntime {
  url: string;
  token: string;
}

/** Finds the running local Surfers app via env vars or <dataDir>/runtime.json. */
export function discoverRuntime(): LocalRuntime {
  if (process.env.SURFERS_URL && process.env.SURFERS_TOKEN) {
    return { url: process.env.SURFERS_URL.replace(/\/+$/, ''), token: process.env.SURFERS_TOKEN };
  }
  const candidates = [
    process.env.SURFERS_DATA_DIR && path.join(path.resolve(process.env.SURFERS_DATA_DIR), 'runtime.json'),
    // Run by an agent of Surfers Dev: only that one, never the app you use.
    ...(isDev() ? [path.join(defaultDataDir(), 'runtime.json')] : [
    // Where the app keeps its data on this system: Application Support on a Mac, ~/.surfers on Windows and Linux.
    path.join(dataFolders().to, 'runtime.json'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Surfers', 'runtime.json'),
    path.join(os.homedir(), '.config', 'surfers', 'runtime.json'),
    ]),
  ].filter((x): x is string => Boolean(x));

  for (const file of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { port?: number; token?: string; pid?: number };
      // A file left behind by an app that was killed: something else may have its port by now.
      if (raw?.pid && !alive(raw.pid)) continue;
      if (raw?.port && raw?.token) return { url: `http://127.0.0.1:${raw.port}`, token: raw.token };
    } catch {}
  }
  throw new Error('Surfers is not running on this computer. Open the Surfers app first.');
}

export async function surfersApi<T = unknown>(method: string, route: string, body?: unknown): Promise<T> {
  const rt = discoverRuntime();
  const res = await fetch(`${rt.url}${route}`, {
    method,
    headers: {
      'x-surfers-token': rt.token,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const parsed = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) {
    const msg = parsed && typeof parsed === 'object' && 'error' in parsed ? String((parsed as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return parsed as T;
}
