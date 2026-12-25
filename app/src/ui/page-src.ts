import { useEffect, useState } from 'react';
import { UNREACHABLE, token } from './api';

/**
 * Addresses of the pages handed over lately, by their text, so showing one again doesn't send it again. The server lets
 * go of the oldest ones once it holds too much (KEEP_BYTES in frame-server.ts). This remembers far less than that, so an
 * address in here still works.
 */
const given = new Map<string, Promise<string>>();
const KEEP = 40;
const KEEP_CHARS = 48 * 1024 * 1024;

/** Exported for its test. */
export function addressOf(html: string): Promise<string> {
  const had = given.get(html);
  const p =
    had ||
    fetch('/api/pages', { method: 'POST', headers: { 'x-surfers-token': token, 'Content-Type': 'text/html' }, body: html }).then(
      async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Something went wrong (' + r.status + ')');
        return String(j.url);
      },
      () => Promise.reject(new Error(UNREACHABLE)),
    );
  // Newest last; the one shown longest ago goes first.
  given.delete(html);
  given.set(html, p);
  p.catch(() => given.delete(html));
  let chars = 0;
  for (const text of given.keys()) chars += text.length;
  for (const old of given.keys()) {
    if ((given.size <= KEEP && chars <= KEEP_CHARS) || old === html) break;
    given.delete(old);
    chars -= old.length;
  }
  return p;
}

/**
 * Where a page's frame loads it from: an address of its own, never the app's (server/frame-server.ts). `src` is empty
 * until the server has the page, and stays on the last one while a new version is on its way.
 */
export function usePageSrc(html: string | null | undefined): { src: string; error: string } {
  const [at, setAt] = useState({ src: '', error: '' });
  useEffect(() => {
    if (!html) return setAt({ src: '', error: '' });
    let live = true;
    addressOf(html).then(
      (src) => live && setAt({ src, error: '' }),
      (e: Error) => live && setAt({ src: '', error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [html]);
  return at;
}
