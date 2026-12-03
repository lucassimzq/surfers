import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// ui.tsx reads the page address and storage when it loads; give it stand-ins.
vi.hoisted(() => {
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.location = { href: 'http://127.0.0.1/?t=x', search: '?t=x', pathname: '/' };
  g.localStorage = g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.history = { replaceState() {} };
  g.addEventListener = g.removeEventListener = () => {};
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.window = g;
});
const { Text, codeOf } = await import('../src/ui/ui');

const html = (text: string, reply = true) => renderToStaticMarkup(createElement(Text, { text, reply }));
const REPLY = 'Run this:\n\n```sh\ncd app\nnpm ci && npm run build\n```\n\nThen open it.';

describe('copy button on code blocks', () => {
  it('puts a labelled copy button beside each code block in a reply', () => {
    const out = html(REPLY + '\n\n```\nls\n```');
    expect(out.match(/<div class="code-box"><pre>/g)).toHaveLength(2);
    expect(out.match(/<button type="button" class="code-copy" aria-label="Copy code"/g)).toHaveLength(2);
    expect(out).toContain('role="status"');
  });
  it('leaves code in your own messages and other text alone', () => {
    expect(html(REPLY, false)).not.toContain('code-copy');
    expect(renderToStaticMarkup(createElement(Text, { text: REPLY, breaks: true }))).not.toContain('code-copy');
  });
  it('leaves inline code alone', () => {
    expect(html('Run `ls` now.')).not.toContain('code-copy');
  });
  it('copies the code as written, without the fence, language or last newline', () => {
    const pre = { textContent: 'cd app\nnpm ci && npm run build\n' } as HTMLElement;
    expect(codeOf(pre)).toBe('cd app\nnpm ci && npm run build');
    expect(codeOf({ textContent: '  indented\n\n' } as HTMLElement)).toBe('  indented\n');
    expect(codeOf(null)).toBe('');
  });
});
