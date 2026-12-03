import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { elapsed, InstallBar, InstallWait } from '../src/ui/install-bar';

describe('an AI’s program installing (install-bar.tsx)', () => {
  it('fills the bar to the percent when the download knows its size', () => {
    const html = renderToStaticMarkup(h(InstallWait, { program: 'Codex', p: { percent: 62, since: Date.now() - 20_000 }, from: 'From OpenAI’s releases on GitHub' }));
    expect(html).toContain('Downloading Codex… 62%');
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="62"/);
    expect(html).toContain('width:62%');
    expect(html).not.toContain('indet');
  });

  it('keeps moving and says how long and what the installer last said when it can’t know how far', () => {
    const html = renderToStaticMarkup(h(InstallWait, { program: 'Claude Code', p: { since: Date.now() - 83_000, note: 'Downloading Claude Code 3.1.0…' }, from: 'Anthropic’s installer, from claude.ai' }));
    expect(html).toContain('Installing Claude Code…');
    expect(html).toMatch(/class="cm-bar ag-bar big indet"/);
    expect(html).not.toContain('aria-valuenow');
    expect(html).toContain('Downloading Claude Code 3.1.0…');
    expect(html).toMatch(/1 min 2[3-5] s so far/);
    // Nothing said yet: still a line, so the sheet never looks stuck.
    expect(renderToStaticMarkup(h(InstallWait, { program: 'Grok Build', p: { since: Date.now() }, from: 'x' }))).toContain('Working…');
  });

  it('writes time the short way', () => {
    expect(elapsed(4_900)).toBe('4 s');
    expect(elapsed(125_000)).toBe('2 min 5 s');
    expect(elapsed(-5)).toBe('0 s');
  });

  // SHOT_OUT=<file.html> writes the three looks with the app's styles, to look at in a browser.
  it.runIf(!!process.env.SHOT_OUT)('draws them for a look', () => {
    const css = fs.readFileSync('src/ui/styles.css', 'utf8');
    const cap = (t: string) => `<p style="font:12px system-ui;color:#888;margin:18px 0 6px">${t}</p>`;
    const box = (t: string, el: ReturnType<typeof h>) => `${cap(t)}<div style="width:440px;padding:18px;border:1px solid var(--hover);border-radius:12px;background:var(--card, var(--bg))">${renderToStaticMarkup(el)}</div>`;
    const line = (name: string, status: string, p: { percent?: number }) => `<div class="grow"><span class="frow-name set-stack" style="white-space:normal"><b>${name}</b><span class="ag-line"><span class="acct-status work">${status}</span></span>${renderToStaticMarkup(h(InstallBar, { p, label: name }))}</span></div>`;
    const body =
      box('A download with a known size', h(InstallWait, { program: 'Codex', p: { percent: 62 }, from: 'From OpenAI’s releases on GitHub' })) +
      box('The maker’s own installer', h(InstallWait, { program: 'Claude Code', p: { since: Date.now() - 83_000, note: 'Downloading Claude Code 3.1.0…' }, from: 'Anthropic’s installer, from claude.ai' })) +
      `${cap('The rows in Settings')}<div class="group" style="width:520px">${line('Claude', 'Installing Claude Code…', {})}${line('ChatGPT', 'Downloading Codex… 62%', { percent: 62 })}</div>`;
    fs.writeFileSync(process.env.SHOT_OUT!, `<!doctype html><meta charset="utf-8"><style>${css}</style><body style="padding:24px;background:var(--bg)">${body}</body>`);
  });
});
