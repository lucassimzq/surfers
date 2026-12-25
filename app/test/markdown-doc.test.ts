import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';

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
const { Text } = await import('../src/ui/ui');
const { fenceFile } = await import('../src/ui/review-colour');
const { highlightFile } = await import('../src/shared/syntax');
const { docUrlTransform } = await import('../src/shared/links');
const { FAKE_DOC } = await import('../src/server/engine');

const doc = (text: string) => renderToStaticMarkup(createElement(Text, { text, doc: true }));
const UI = path.resolve(__dirname, '../src/ui');

describe('Markdown documents (artifacts)', () => {
  const out = doc(FAKE_DOC);

  it('keeps every kind of block, as a document and not a chat reply', () => {
    expect(out).toContain('<h1>Launch plan</h1>');
    expect(out).toContain('<h2>Steps</h2>');
    expect(out).toContain('<h3>Code</h3>');
    expect(out).toMatch(/<ol>[\s\S]*<ul>[\s\S]*Mac tests/);
    expect(out).toContain('class="contains-task-list"');
    expect(out.match(/type="checkbox"/g)).toHaveLength(2);
    expect(out).toContain('<div class="md-table"><table>');
    expect(out).toContain('<blockquote>');
    expect(out).toContain('<hr/>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<a href="https://example.com/docs"');
    // Not a reply: no answer line, no list labels, no bubbles.
    expect(out).not.toMatch(/class="(answer|lead-label|ab)\b/);
  });

  it('gives code blocks their language and a copy button', () => {
    expect(out).toMatch(/<div class="code-box"><pre data-lang="ts">/);
    expect(out).toContain('aria-label="Copy code"');
  });

  it('colours a fenced block by its language', () => {
    expect(fenceFile('ts')).toBe('code.ts');
    expect(fenceFile('Python')).toBe('code.py');
    expect(fenceFile('shell')).toBe('code.sh');
    expect(fenceFile('dockerfile')).toBe('Dockerfile');
    const lines = highlightFile(fenceFile('typescript'), 'export const a = "hi"; // note');
    expect(lines?.[0]).toContain('<span class="sx-kw">export</span>');
    expect(lines?.[0]).toContain('<span class="sx-str">&quot;hi&quot;</span>');
    expect(highlightFile(fenceFile('nonsense'), 'x')).toBeNull();
  });

  it('shows pictures, data: ones included, but never runs a script link', () => {
    expect(out).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="Chart"/);
    expect(docUrlTransform('data:image/png;base64,AAAA', 'src')).toBe('data:image/png;base64,AAAA');
    expect(docUrlTransform('data:image/png;base64,AAAA', 'href')).toBe('');
    expect(docUrlTransform('data:text/html;base64,AAAA', 'src')).toBe('');
    expect(docUrlTransform('javascript:alert(1)', 'href')).toBe('');
    expect(doc('[go](javascript:alert(1))')).not.toContain('javascript:');
  });

  it('shows a picture on another site as a link, in documents and replies', () => {
    const reply = (text: string) => renderToStaticMarkup(createElement(Text, { text, reply: true }));
    for (const draw of [doc, reply]) {
      const out = draw('![The chart](https://example.com/a.png)');
      expect(out).toContain('<a href="https://example.com/a.png"');
      expect(out).toContain('The chart</a>');
      expect(out).not.toContain('<img');
      expect(draw('![](http://example.com/a.png)')).toContain('>Picture</a>');
      // A picture that is a link itself (a badge): one link, to where it goes.
      expect(draw('[![Build](https://example.com/b.svg)](https://example.com/ci)').match(/<a /g)).toHaveLength(1);
    }
  });

  it('chat replies still drop data: pictures', () => {
    expect(renderToStaticMarkup(createElement(Text, { text: '![x](data:image/png;base64,AAAA)', reply: true }))).not.toContain('data:image');
  });

  it('is what the artifact viewer, its card and the file viewer draw', () => {
    for (const [file, n] of [['artifact-window.tsx', 1], ['artifact.tsx', 1], ['file-viewer.tsx', 1]] as const) {
      const src = fs.readFileSync(path.join(UI, file), 'utf8');
      expect(src.match(/className="(fv|art)-md md-doc"><Text doc /g), file).toHaveLength(n);
      expect(src, file).not.toMatch(/(fv|art)-md reply/);
    }
  });
});
