import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TEXT_LIMIT, fileKind, isTextKind, parseDelimited, type FileText } from '../shared/file-kinds';
import { formatBytes } from '../shared/format';
import { usePageSrc } from './page-src';
import { pressedIn } from './page-tap';
import { api, withTokenUrl } from './api';
import { useEscape } from './escape';
import { colourFile } from './review-colour';
import { copyToast, openMenu, toastError } from './menu';
import { Icon, Text } from './ui';
import { PdfView } from './pdf-view';
import { SHOW_IN_FINDER, MAC } from './platform';

export interface ViewFile {
  path: string;
  size: number;
  /** Shown instead of the file name, like an artifact's title. */
  title?: string;
}

/** Where the viewer reads files from: a task's folder, or an artifact the app kept. */
export interface FileSource {
  text(path: string): Promise<FileText>;
  /** The file itself, for images, PDFs. */
  raw(path: string): string;
  open(path: string): Promise<unknown>;
  reveal(path: string): Promise<unknown>;
}

/** What the viewer needs from where it was opened: the files and how to reach them. */
export interface FileViewerProps {
  source: FileSource;
  files: ViewFile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** A web link in a markdown file: ask where to open it, like links in replies. */
  onLink?: (url: string, where: 'here' | 'external') => void;
}

const base = (p: string) => p.split('/').pop() || p;
const dir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const rawUrl = (taskId: string, p: string) => withTokenUrl(`/api/tasks/${taskId}/files/raw?path=${encodeURIComponent(p)}`);

/** Opens with the Mac's own app for that kind of file. */
export const openOutside = (taskId: string, p: string) => api('POST', `/api/tasks/${taskId}/files/open`, { path: p });
export const showInFinder = (taskId: string, p: string) => api('POST', `/api/tasks/${taskId}/files/reveal`, { path: p });

/** A task's files. */
export const taskSource = (taskId: string): FileSource => ({
  text: (p) => api<FileText>('GET', `/api/tasks/${taskId}/files/text?path=${encodeURIComponent(p)}`),
  raw: (p) => rawUrl(taskId, p),
  open: (p) => openOutside(taskId, p),
  reveal: (p) => showInFinder(taskId, p),
});

export interface ChatFileScope {
  projectId?: string;
  taskId?: string;
  groupId?: string;
}

const chatFileQuery = (scope: ChatFileScope, href: string) => {
  const q = new URLSearchParams({ href });
  if (scope.projectId) q.set('projectId', scope.projectId);
  if (scope.taskId) q.set('taskId', scope.taskId);
  if (scope.groupId) q.set('groupId', scope.groupId);
  return q.toString();
};

/** A file opened from a markdown link in a chat reply. */
export const chatFileSource = (scope: ChatFileScope): FileSource => ({
  text: (href) => api<FileText>('GET', `/api/chat-file/text?${chatFileQuery(scope, href)}`),
  raw: (href) => withTokenUrl(`/api/chat-file/raw?${chatFileQuery(scope, href)}`),
  open: (href) => api('POST', '/api/chat-file/open', { ...scope, href }),
  reveal: (href) => api('POST', '/api/chat-file/reveal', { ...scope, href }),
});

/** Whether a file opens in the viewer (true) or straight in another app (false). */
export const viewsInApp = (p: string) => fileKind(p) !== 'external';

/**
 * A big sheet over the window, like Quick Look: one of a task's files, rendered.
 * ← and → step through the task's files, Esc or Space closes. Files the app can't show get Open in another app.
 */
export function FileViewer({ source, files, index, onIndex, onClose, onLink }: FileViewerProps) {
  const f = files[index];
  const kind = fileKind(f.path);
  const [showSource, setSource] = useState(false);
  const [text, setText] = useState<FileText | null>(null);
  const [error, setError] = useState('');
  const sheet = useRef<HTMLDivElement>(null);
  // Callers may pass a new source object each render; the file is read again only when it changes.
  const src = useRef(source);
  src.current = source;
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSource(false);
    setText(null);
    setError('');
    body.current?.scrollTo(0, 0);
    if (!isTextKind(kind)) return;
    let live = true;
    src.current
      .text(f.path)
      .then((t) => live && setText(t))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [f.path, kind]);

  // Focus moves into the sheet, and back to where it was when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current?.focus();
    return () => before?.focus?.();
  }, []);

  const step = (d: number) => {
    const i = index + d;
    if (i >= 0 && i < files.length) onIndex(i);
  };

  useEscape(true, (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, [contenteditable="true"]') || document.querySelector('.ctx-wrap')) return false;
    onClose();
    return true;
  });

  const navRef = useRef({ onClose, step });
  navRef.current = { onClose, step };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, [contenteditable="true"]')) return;
      if (document.querySelector('.ctx-wrap')) return;
      const space = e.key === ' ' && !t.closest('button');
      if (!space && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      if (space) navRef.current.onClose();
      else navRef.current.step(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const run = (fn: () => Promise<unknown>) => void fn().catch((e: Error) => toastError(e.message));
  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(r.right - 220, r.bottom + 6, [
      { label: kind === 'html' ? 'Open in browser' : 'Open in another app', run: () => run(() => source.open(f.path)) },
      { label: SHOW_IN_FINDER, run: () => run(() => source.reveal(f.path)) },
      ...(f.title ? [] : [{ label: 'Copy path', run: () => void copyToast(f.path, 'Copied path') }]),
      ...(text && !text.binary ? ['-' as const, { label: kind === 'html' ? 'Copy source' : 'Copy text', run: () => void copyToast(text.text) }] : []),
    ], e.currentTarget);
  };

  // A link to another file in this task opens it here; a file that isn't listed opens outside.
  const openRelative = (href: string) => {
    const clean = decodeURIComponent(href.split('#')[0].split('?')[0]);
    const parts: string[] = [];
    for (const seg of (dir(f.path) ? dir(f.path) + '/' + clean : clean).split('/')) {
      if (seg === '..') parts.pop();
      else if (seg && seg !== '.') parts.push(seg);
    }
    const target = parts.join('/');
    const i = files.findIndex((x) => x.path === target);
    if (i >= 0) onIndex(i);
    else run(() => source.open(target));
  };

  const switchable = kind === 'markdown' || kind === 'csv' || kind === 'html';
  const name = f.title || base(f.path);
  const shown = text && !text.binary ? kind : text?.binary ? 'external' : kind;
  const meta = [dir(f.path), formatBytes(text?.size ?? f.size)].filter(Boolean).join(' · ');

  return createPortal(
    <div className="fv-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={sheet} className="fv-sheet" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <div className="fv-head">
          <span className="fv-name">
            <b title={f.title ? undefined : f.path}>{name}</b>
            {meta && <span>{meta}</span>}
          </span>
          {switchable && shown === kind && text && (
            <span className="fv-seg" role="group" aria-label="Show as">
              <button aria-pressed={!showSource} onClick={() => setSource(false)}>{kind === 'csv' ? 'Table' : kind === 'html' ? 'Page' : 'Rendered'}</button>
              <button aria-pressed={showSource} onClick={() => setSource(true)}>Source</button>
            </span>
          )}
          {files.length > 1 && (
            <>
              <button className="iconbtn" aria-label="Previous file" data-tip="Previous file  ←" disabled={index === 0} onClick={() => step(-1)}><Icon name="back" size={16} /></button>
              <span className="fv-count">{index + 1} of {files.length}</span>
              <button className="iconbtn" aria-label="Next file" data-tip="Next file  →" disabled={index === files.length - 1} onClick={() => step(1)}><Icon name="fwd" size={16} /></button>
            </>
          )}
          <button className="iconbtn" aria-label="More" aria-haspopup="menu" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
          <button className="iconbtn" aria-label="Close" data-tip="Close  Esc" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <div ref={body} className={'fv-body fv-' + shown + (shown === 'html' && showSource ? ' fv-html-src' : '')}>
          {error ? (
            <Cannot title="Couldn't open this file" line={error} onOpen={() => run(() => source.open(f.path))} />
          ) : shown === 'external' ? (
            <Cannot title="The app can't show this file" line={`It opens in the app your ${MAC} uses for ${extOf(f.path)} files.`} onOpen={() => run(() => source.open(f.path))} onReveal={() => run(() => source.reveal(f.path))} />
          ) : kind === 'image' ? (
            <Picture key={f.path} src={source.raw(f.path)} alt={base(f.path)} />
          ) : kind === 'pdf' ? (
            <PdfView key={f.path} url={source.raw(f.path)} name={base(f.path)} />
          ) : !text ? (
            <div className="fv-wait" aria-label="Loading" />
          ) : (
            <>
              {kind === 'html' && !showSource ? (
                <HtmlPage key={f.path} html={text.text} title={name} onLink={onLink} onClose={onClose} />
              ) : kind === 'markdown' && !showSource ? (
                <div className="fv-md md-doc"><Text doc text={text.text} onLink={onLink} onRelative={openRelative} /></div>
              ) : kind === 'csv' && !showSource ? (
                <Table text={text.text} tabs={/\.tsv$/i.test(f.path)} />
              ) : (
                <Code path={kind === 'markdown' || kind === 'csv' || kind === 'text' ? '' : kind === 'html' ? f.path.replace(/\.x?html?$/i, '.html') : f.path} text={text.text} />
              )}
              {text.truncated && (
                <div className="fv-cut">
                  Showing the first {formatBytes(TEXT_LIMIT)} of {formatBytes(text.size)}.
                  <button className="btn small quiet" onClick={() => run(() => source.open(f.path))}>Open in another app</button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    // Inside the app's root (its own stacking layer), so right-click menus and toasts still show above the sheet.
    document.querySelector('.app') || document.body,
  );
}

const extOf = (p: string) => {
  const b = base(p);
  return b.includes('.') ? '.' + b.split('.').pop()!.toLowerCase() : 'these';
};

function Cannot({ title, line, onOpen, onReveal }: { title: string; line: string; onOpen: () => void; onReveal?: () => void }) {
  return (
    <div className="fv-none">
      <span className="fv-none-ico"><Icon name="file" size={24} /></span>
      <b>{title}</b>
      <p>{line}</p>
      <span className="answers">
        <button className="btn" onClick={onOpen}>Open in another app</button>
        {onReveal && <button className="btn quiet" onClick={onReveal}>{SHOW_IN_FINDER}</button>}
      </span>
    </div>
  );
}

/** An HTML page, running in a locked-down frame. */
function HtmlPage({ html, title, onLink, onClose }: { html: string; title: string; onLink?: (url: string, where: 'here' | 'external') => void; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { src, error } = usePageSrc(html);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data || typeof e.data !== 'object') return;
      if (e.data.aoPage === 'close') onClose();
      else if (e.data.aoPage === 'link' && typeof e.data.url === 'string' && /^(https?:|mailto:)/i.test(e.data.url) && pressedIn(frame.current)) onLink?.(e.data.url, 'external');
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [onLink, onClose]);
  if (error) return <div className="fv-none"><b>Couldn't open this</b><p>{error}</p></div>;
  if (!src) return <div className="fv-wait" aria-label="Loading" />;
  return <iframe ref={frame} className="fv-page" title={title} sandbox="allow-scripts allow-forms" src={src} />;
}

/** Fits the sheet; click for actual size. */
export function Picture({ src, alt }: { src: string; alt: string }) {
  const [big, setBig] = useState(false);
  const [broken, setBroken] = useState(false);
  if (broken) return <div className="fv-none"><b>Couldn't load this image</b></div>;
  return (
    <div
      className={'fv-pic' + (big ? ' big' : '')}
      role="button"
      tabIndex={0}
      aria-pressed={big}
      aria-label={big ? 'Fit to window' : 'Actual size'}
      onClick={() => setBig(!big)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setBig(!big);
        }
      }}
    >
      <img src={src} alt={alt} onError={() => setBroken(true)} draggable={false} />
    </div>
  );
}

/** Line numbers, and the same colours as Review when it knows the language. */
function Code({ path, text }: { path: string; text: string }) {
  const lines = useMemo(() => text.replace(/\n$/, '').split('\n'), [text]);
  const [html, setHtml] = useState<(string | null)[] | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!path) return;
    let live = true;
    void colourFile(path, text).then((h) => live && setHtml(h));
    return () => {
      live = false;
    };
  }, [path, text]);
  return (
    <div className="fv-code" role="region" aria-label="File text">
      {lines.map((l, i) => (
        <div key={i} className="fv-line">
          <span className="fv-ln" aria-hidden="true">{i + 1}</span>
          {html?.[i] != null ? <span className="fv-src" dangerouslySetInnerHTML={{ __html: html[i]! }} /> : <span className="fv-src">{l || ' '}</span>}
        </div>
      ))}
    </div>
  );
}

// A table this long is cut, so a huge CSV never freezes the window.
const MAX_TABLE_ROWS = 2000;

function Table({ text, tabs }: { text: string; tabs: boolean }) {
  const rows = useMemo(() => parseDelimited(text, tabs ? '\t' : ','), [text, tabs]);
  if (!rows.length) return <div className="fv-none"><b>This file is empty</b></div>;
  const [head, ...rest] = rows;
  const shown = rest.slice(0, MAX_TABLE_ROWS);
  const numeric = head.map((_, c) => shown.length > 0 && shown.every((r) => !r[c] || /^-?[\d,.]+%?$/.test(r[c].trim())));
  return (
    <div className="fv-table">
      <table>
        <thead>
          <tr><th aria-label="Row" />{head.map((h, c) => <th key={c} className={numeric[c] ? 'num' : undefined}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i}><td className="fv-rn">{i + 1}</td>{head.map((_, c) => <td key={c} className={numeric[c] ? 'num' : undefined}>{r[c] ?? ''}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <div className="fv-foot">{rest.length === 1 ? '1 row' : `${rest.length.toLocaleString()} rows`}{rest.length > shown.length ? `, showing the first ${shown.length.toLocaleString()}` : ''}</div>
    </div>
  );
}

