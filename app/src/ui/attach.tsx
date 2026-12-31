import type React from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Attachment, Message } from '../shared/types';
import { clip, formatBytes, isPastedSnippet, snippetLines } from '../shared/format';
import { api, fileUrl, uploadFile } from './api';
import { dragsOut } from './drag-out';
import { isKept, localPreview } from './sent-previews';
import { useEscape } from './escape';
import { copyText } from './menu';
import { forgetIn, onForgetProfile, profileOf } from './active-remote';
import { keepDraft, keptDrafts } from './draft-keep';
import { Icon } from './ui';
import { SHOW_IN_FINDER, MAC } from './platform';

// ---------- drafts ----------

/** A file in the composer, before you send it. */
export interface PendingFile {
  key: string;
  name: string;
  size: number;
  mime: string;
  /** A local preview for images, until it is sent. */
  preview?: string;
  /** A local copy of a video, so a click can play it before it is sent. */
  video?: string;
  /** Raw text when this chip came from a long paste, so "Paste inline" can restore it. */
  snippet?: string;
  state: 'uploading' | 'ready' | 'failed';
  /** How much of it has gone to the server, 0 to 1, while it uploads. */
  sent?: number;
  error?: string;
  att?: Attachment;
}

export interface Draft {
  text: string;
  files: PendingFile[];
}

/**
 * What you typed and attached but did not send, kept per chat (a project, a bot or a task) of each profile (the keys are
 * scoped(), active-remote.ts), so switching chats or profiles never carries a draft over. The text also survives a restart or an update (draft-keep.ts);
 * files don't.
 */
const drafts = new Map<string, Draft>(keptDrafts().map(([k, text]) => [k, { text, files: [] }]));
// Typing changes the draft on every key: what is kept is written a moment after the last one.
const keepTimers = new Map<string, ReturnType<typeof setTimeout>>();
function keepSoon(key: string): void {
  // A chat on another computer: nothing of that account is saved here, what you typed included.
  if (profileOf(key)) return;
  clearTimeout(keepTimers.get(key));
  keepTimers.set(key, setTimeout(() => (keepTimers.delete(key), keepDraft(key, getDraft(key).text)), 400));
}
/** Writes what is still waiting to be kept, before the window goes. */
export function keepDraftsNow(): void {
  for (const [key, timer] of keepTimers) clearTimeout(timer), keepDraft(key, getDraft(key).text);
  keepTimers.clear();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', keepDraftsNow);
const subs = new Set<() => void>();
const EMPTY: Draft = { text: '', files: [] };
onForgetProfile((id) => forgetIn(drafts, id));

export function getDraft(key: string): Draft {
  return drafts.get(key) || EMPTY;
}

export function setDraft(key: string, f: (d: Draft) => Draft): void {
  const before = getDraft(key);
  const next = f(before);
  if (!next.text && !next.files.length) drafts.delete(key);
  else drafts.set(key, next);
  if (next.text !== before.text) next.text ? keepSoon(key) : (clearTimeout(keepTimers.get(key)), keepTimers.delete(key), !profileOf(key) && keepDraft(key, ''));
  subs.forEach((s) => s());
}

export function useDraft(key: string): Draft {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => getDraft(key),
  );
}

const MAX_FILE = 30 * 1024 * 1024;
const MAX_FILES = 10;
let seq = 0;

/** Adds files to a chat's draft and uploads them right away, so Send is instant. */
export function attachFiles(key: string, projectId: string, list: File[]): void {
  const room = MAX_FILES - getDraft(key).files.length;
  for (const [i, file] of list.entries()) {
    const k = 'p' + ++seq;
    const name = pastedName(file);
    const pending: PendingFile = { key: k, name, size: file.size, mime: file.type, state: 'uploading' };
    if (i >= room) Object.assign(pending, { state: 'failed', error: `Attach up to ${MAX_FILES} files at a time.` });
    else if (file.size > MAX_FILE) Object.assign(pending, { state: 'failed', error: `Bigger than ${MAX_FILE / 1024 / 1024} MB.` });
    else if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) pending.preview = URL.createObjectURL(file);
    else if (/^video\//.test(file.type)) pending.video = URL.createObjectURL(file);
    setDraft(key, (d) => ({ ...d, files: [...d.files, pending] }));
    if (pending.state !== 'uploading') continue;
    const patch = (p: Partial<PendingFile>) => setDraft(key, (d) => ({ ...d, files: d.files.map((x) => (x.key === k ? { ...x, ...p } : x)) }));
    uploadFile(projectId, file, name, (sent) => patch({ sent })).then(
      (att) => patch({ state: 'ready', att }),
      (e: Error) => patch({ state: 'failed', error: e.message }),
    );
  }
}

/** Frees a waiting file's local picture or video once it is sent or removed. */
export function releaseFile(f: PendingFile): void {
  // A picture that was sent stays for its bubble (sent-previews.ts), which frees it later.
  if (f.preview && !isKept(f.preview)) URL.revokeObjectURL(f.preview);
  if (f.video) URL.revokeObjectURL(f.video);
}

export function dropFile(key: string, fileKey: string): void {
  setDraft(key, (d) => {
    const f = d.files.find((x) => x.key === fileKey);
    if (f) releaseFile(f);
    return { ...d, files: d.files.filter((x) => x.key !== fileKey) };
  });
}

let textSeq = 0;
function pastedTextName(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  textSeq += 1;
  return `Pasted text ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} at ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}${textSeq > 1 ? ` ${textSeq}` : ''}.txt`;
}

/** Turns a long paste into a .txt attachment chip in the composer, keeping the raw text for a 1-tap "Paste inline" undo. */
export function attachPastedText(key: string, projectId: string, text: string): void {
  const room = MAX_FILES - getDraft(key).files.length;
  const k = 'p' + ++seq;
  const name = pastedTextName();
  const file = new File([text], name, { type: 'text/plain' });
  const pending: PendingFile = { key: k, name, size: file.size, mime: 'text/plain', snippet: text, state: 'uploading' };
  if (room <= 0) Object.assign(pending, { state: 'failed', error: `Attach up to ${MAX_FILES} files at a time.` });
  else if (file.size > MAX_FILE) Object.assign(pending, { state: 'failed', error: `Bigger than ${MAX_FILE / 1024 / 1024} MB.` });
  setDraft(key, (d) => ({ ...d, files: [...d.files, pending] }));
  if (pending.state !== 'uploading') return;
  const patch = (p: Partial<PendingFile>) => setDraft(key, (d) => ({ ...d, files: d.files.map((x) => (x.key === k ? { ...x, ...p } : x)) }));
  uploadFile(projectId, file, name).then(
    (att) => patch({ state: 'ready', att }),
    (e: Error) => patch({ state: 'failed', error: e.message }),
  );
}

/** Removes a pasted-text chip and returns its raw text so the composer can put it back inline. */
export function inlineSnippet(key: string, fileKey: string): string | undefined {
  const found = getDraft(key).files.find((x) => x.key === fileKey);
  if (!found?.snippet) return undefined;
  dropFile(key, fileKey);
  return found.snippet;
}

/** A screenshot pasted from the clipboard is always "image.png"; give it a name you can tell apart. */
function pastedName(file: File): string {
  if (!/^image\.(png|jpe?g|gif|webp|tiff?)$/i.test(file.name)) return file.name || 'file';
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `Pasted image ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} at ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.${file.name.split('.').pop()}`;
}

/** Whether a drag carries files (not text or a link). */
export function draggedFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
}

// ---------- dropping files anywhere ----------

/** A message box that takes dropped files. */
interface DropTarget {
  box: () => HTMLElement | null;
  attach: (files: File[]) => void;
  show: (on: boolean) => void;
  /** When you last typed or clicked in it, so a drop outside every chat goes to the box you were using. */
  usedAt: number;
}

const dropTargets = new Set<DropTarget>();
let useSeq = 0;
let shown: DropTarget | null = null;

/** Registers a message box for dropped files while it is mounted and can take files. */
export function useDropTarget(box: { current: HTMLElement | null }, enabled: boolean, attach: (files: File[]) => void, show: (on: boolean) => void): void {
  useEffect(() => {
    if (!enabled) return;
    const t: DropTarget = { box: () => box.current, attach, show, usedAt: ++useSeq };
    dropTargets.add(t);
    const used = () => (t.usedAt = ++useSeq);
    const el = box.current;
    el?.addEventListener('focusin', used);
    return () => {
      el?.removeEventListener('focusin', used);
      dropTargets.delete(t);
      if (shown === t) shown = null;
      show(false);
    };
  }, [enabled, attach, show]);
}

function visible(el: HTMLElement | null): el is HTMLElement {
  return !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]');
}

/** The box a drop at this spot goes to: the one in the chat under the pointer, else the one you used last. */
function dropTargetFor(at: EventTarget | null): DropTarget | null {
  const live = [...dropTargets].filter((t) => visible(t.box()));
  if (at instanceof Node) {
    const inCol = live.find((t) => t.box()!.closest('.col')?.contains(at));
    if (inCol) return inCol;
  }
  return live.reduce<DropTarget | null>((best, t) => (!best || t.usedAt > best.usedAt ? t : best), null);
}

function showOn(t: DropTarget | null): void {
  if (shown === t) return;
  shown?.show(false);
  shown = t;
  t?.show(true);
}

function editable(at: EventTarget | null): boolean {
  return at instanceof Element && !!at.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
}

/**
 * Stops the window from ever opening a dropped file or link itself (the web view would replace the whole app with it,
 * with no way back). Files dropped anywhere attach to a message box, as if picked with "+"; with no box to take them,
 * the drop does nothing. Installed once, on the window.
 */
export function guardDrops(win: Window = window): () => void {
  const root = win.document.documentElement;
  let depth = 0;
  const end = () => {
    depth = 0;
    root.classList.remove('dragging-files');
    showOn(null);
  };
  const enter = (e: DragEvent) => {
    if (!draggedFiles(e)) return;
    depth++;
    // Previews and screens are frames: they would open the file inside themselves, so the drag goes past them.
    root.classList.add('dragging-files');
  };
  const leave = (e: DragEvent) => {
    if (!draggedFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) end();
  };
  const over = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    if (!draggedFiles(e)) {
      // Text dragged into the message box drops as usual; a link anywhere else must not open in place of the app.
      if (editable(e.target)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.preventDefault();
    root.classList.add('dragging-files');
    const t = dropTargetFor(e.target);
    showOn(t);
    if (e.dataTransfer) e.dataTransfer.dropEffect = t ? 'copy' : 'none';
  };
  const drop = (e: DragEvent) => {
    if (e.defaultPrevented) return end();
    if (!draggedFiles(e)) {
      if (!editable(e.target)) e.preventDefault();
      return;
    }
    e.preventDefault();
    const t = dropTargetFor(e.target);
    end();
    const files = Array.from(e.dataTransfer?.files || []);
    if (t && files.length) t.attach(files);
  };
  win.addEventListener('dragenter', enter);
  win.addEventListener('dragleave', leave);
  win.addEventListener('dragover', over);
  win.addEventListener('drop', drop);
  win.addEventListener('dragend', end);
  return () => {
    win.removeEventListener('dragenter', enter);
    win.removeEventListener('dragleave', leave);
    win.removeEventListener('dragover', over);
    win.removeEventListener('drop', drop);
    win.removeEventListener('dragend', end);
    end();
  };
}

// ---------- showing files ----------

function kindLabel(name: string, mime: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 5) : '';
  return ext || (mime.split('/')[1] || 'File').toUpperCase().slice(0, 5);
}

/** The files waiting in the composer: image thumbnails, pasted-text snippet chips and file chips, each with a remove button.
 *  A click on a picture or a video opens it big, as on a sent message. */
export function PendingFiles({ draftKey, files, onInline }: { draftKey: string; files: PendingFile[]; onInline?: (fileKey: string) => void }) {
  const [big, setBig] = useState<PendingFile | null>(null);
  if (!files.length) return null;
  const open = big && files.find((f) => f.key === big.key);
  return (
    <div className="pend" role="list" aria-label="Attached files">
      {files.map((f) => {
        const body = (
          <>
            <span className="pend-ico"><Icon name={/^video\//.test(f.mime) ? 'video' : 'file'} size={16} /></span>
            <span className="pend-txt">
              <span className="pend-name">{f.snippet ? `Pasted text · ${snippetLines(f.snippet)} lines` : f.name}</span>
              <span className="pend-meta">{f.state === 'failed' ? f.error || 'Could not attach' : kindLabel(f.name, f.mime) + ' · ' + formatBytes(f.size)}</span>
            </span>
          </>
        );
        return (
          <span
            key={f.key}
            role="listitem"
            className={'pend-item' + (f.preview ? ' is-img' : '') + (f.snippet ? ' is-snip' : '') + (f.state === 'failed' ? ' failed' : '') + (f.state === 'uploading' ? ' loading' : '')}
            data-tip={f.state === 'failed' ? f.error || 'Could not attach' : f.state === 'uploading' ? (f.sent !== undefined ? `Attaching… ${Math.round(f.sent * 100)}%` : 'Attaching…') : f.name}
          >
            {/* A ring that fills as the file goes out, on a dark dot so it reads over any picture. */}
            {f.state === 'uploading' && <span className="pend-ring" role="progressbar" aria-label={'Attaching ' + f.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((f.sent || 0) * 100)} style={{ '--sent': f.sent ?? 0 } as React.CSSProperties} data-sent={f.sent === undefined ? undefined : ''} />}
            {f.preview ? (
              <button type="button" className="pend-open" aria-label={'Open ' + f.name} onClick={() => setBig(f)}>
                <img src={f.preview} alt={f.name} />
                {f.state === 'failed' && <span className="pend-bad" aria-hidden="true">!</span>}
              </button>
            ) : f.video ? (
              <button type="button" className="pend-open is-file" aria-label={'Play ' + f.name} onClick={() => setBig(f)}>
                {body}
              </button>
            ) : (
              <>
                {body}
                {f.snippet && onInline && (
                  <button type="button" className="pend-inline" onClick={() => onInline(f.key)}>
                    Paste inline
                  </button>
                )}
              </>
            )}
            <button type="button" className="pend-x" aria-label={'Remove ' + f.name} onClick={() => dropFile(draftKey, f.key)}>
              <Icon name="close" size={12} sw={2} />
            </button>
          </span>
        );
      })}
      {open && <Lightbox name={open.name} src={(open.preview || open.video)!} video={!!open.video} onClose={() => setBig(null)} />}
    </div>
  );
}

/** A picture or video shown big over everything. A click outside, the close button or Esc closes it. */
function Lightbox({ name, src, video, out, onClose }: { name: string; src: string; video: boolean; /** What dragging it out takes along. */ out?: ReturnType<typeof dragsOut>; onClose: () => void }) {
  useEscape(true, onClose);
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={name} onClick={onClose}>
      <button type="button" className="iconbtn lightbox-close" aria-label="Close" data-tip="Close  Esc" onClick={(e) => (e.stopPropagation(), onClose())}><Icon name="close" size={16} /></button>
      {video ? <video src={src} controls autoPlay playsInline onClick={(e) => e.stopPropagation()} /> : <img src={src} alt={name} {...out} />}
      <span className="lightbox-name">{name}</span>
    </div>,
    document.body,
  );
}

const snippetCache = new Map<string, string>();

/** A sent pasted-text .txt attachment: compact collapsible snippet card showing the first lines with a fade. */
function SnippetCard({ projectId, file }: { projectId: string; file: Attachment }) {
  const url = fileUrl(projectId, file);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(() => snippetCache.get(url) ?? null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (text !== null) return;
    // Preload small snippets so the 3-line faded preview shows immediately; larger ones load on expand.
    if (!open && file.size > 256 * 1024) return;
    let dead = false;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('load'))))
      .then((t) => {
        snippetCache.set(url, t);
        if (!dead) setText(t);
      })
      .catch(() => {
        if (!dead) setFailed(true);
      });
    return () => {
      dead = true;
    };
  }, [url, open, text, file.size]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  const lines = text !== null ? snippetLines(text) : null;
  const preview = text !== null ? (open ? text : text.split(/\r?\n/).slice(0, 6).join('\n')) : null;
  return (
    <div className={'snip-card' + (open ? ' open' : '')}>
      <button type="button" className="snip-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="pend-ico"><Icon name="file" size={16} /></span>
        <span className="pend-txt">
          <span className="pend-name">{lines ? `Pasted text · ${lines} lines` : 'Pasted text'}</span>
          <span className="pend-meta">TXT · {formatBytes(file.size)}{open ? '' : ' · click to expand'}</span>
        </span>
        <Icon name="chev" size={14} className="snip-chev" />
      </button>
      {preview !== null && <pre className="snip-preview">{preview}</pre>}
      {open && text === null && !failed && <div className="snip-loading">Loading…</div>}
      {open && failed && <div className="snip-loading">Could not load snippet.</div>}
      {open && (
        <div className="snip-acts">
          {text !== null && (
            <button type="button" className="snip-act" onClick={() => void copyText(text).then(setCopied)}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          <a className="snip-act" href={url} download={file.name}>Download</a>
        </div>
      )}
    </div>
  );
}

/** Files on a sent message, shown above its bubble. Click an image or video to preview it big; pasted text collapses cleanly. */
export function SentFiles({ projectId, files }: { projectId: string; files: Attachment[] }) {
  const [big, setBig] = useState<Attachment | null>(null);
  const isImg = (a: Attachment) => /^image\/(png|jpeg|gif|webp)$/.test(a.mime);
  const isVid = (a: Attachment) => /^video\//.test(a.mime);
  const imgs = files.filter(isImg);
  const snips = files.filter((a) => !isImg(a) && isPastedSnippet(a));
  const docs = files.filter((a) => !isImg(a) && !isPastedSnippet(a));
  return (
    <div className="sent-files">
      {imgs.length > 0 && (
        <div className={'sent-row' + (imgs.length > 1 ? ' many' : '')}>
          {imgs.map((a) => (
            <button key={a.id} type="button" className="sent-img" {...dragsOut(projectId, a)} aria-label={'Open ' + a.name} onClick={() => setBig(a)}>
              {/* A picture you just sent draws from its local copy: no empty bubble while the server's comes back. */}
              <img src={localPreview(a.id) || fileUrl(projectId, a)} alt={a.name} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {snips.length > 0 && (
        <div className="sent-snips">
          {snips.map((a) => (
            <SnippetCard key={a.id} projectId={projectId} file={a} />
          ))}
        </div>
      )}
      {docs.length > 0 && (
        <div className="sent-row">
          {docs.map((a) =>
            isVid(a) ? (
              <button key={a.id} type="button" className="sent-file" {...dragsOut(projectId, a)} onClick={() => setBig(a)} data-tip="Play video">
                <span className="pend-ico"><Icon name="video" size={16} /></span>
                <span className="pend-txt">
                  <span className="pend-name">{a.name}</span>
                  <span className="pend-meta">{kindLabel(a.name, a.mime) + ' · ' + formatBytes(a.size)}</span>
                </span>
              </button>
            ) : (
              <a key={a.id} className="sent-file" {...dragsOut(projectId, a)} href={fileUrl(projectId, a)} download={a.name} data-tip="Download">
                <span className="pend-ico"><Icon name="file" size={16} /></span>
                <span className="pend-txt">
                  <span className="pend-name">{a.name}</span>
                  <span className="pend-meta">{kindLabel(a.name, a.mime) + ' · ' + formatBytes(a.size)}</span>
                </span>
              </a>
            ),
          )}
        </div>
      )}
      {big && <Lightbox name={big.name} src={fileUrl(projectId, big)} video={isVid(big)} out={dragsOut(projectId, big)} onClose={() => setBig(null)} />}
    </div>
  );
}

// ---------- images agents made ----------

/**
 * An image an agent made with make_image: the picture, a quiet line on what drew it, and on hover
 * Copy, Show in Finder and Try again. Click opens it big. Try again shows a plain square while it works.
 */
export function MadeImage({ m, run, className = '' }: { m: Message; run: (fn: () => Promise<unknown>) => Promise<boolean>; className?: string }) {
  const a = m.attachments?.[0];
  const [big, setBig] = useState(false);
  const [copied, setCopied] = useState(false);
  const [again, setAgain] = useState(false);
  useEscape(big, () => setBig(false));
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  if (!a) return null;
  const src = fileUrl(m.projectId, a);
  // The Mac clipboard is set by the server (the app's web view can't write images); a browser copies it itself.
  const copy = () =>
    run(async () => {
      const r = await api<{ copied: boolean }>('POST', `/api/images/${m.id}/copy`);
      if (!r.copied) {
        const blob = await (await fetch(src)).blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      }
      setCopied(true);
    });
  const retry = async () => {
    setAgain(true);
    await run(() => api('POST', `/api/images/${m.id}/retry`));
    setAgain(false);
  };
  return (
    <div className={'made' + className} data-made-image>
      <div className="made-row">
        <div className="made-img">
          <button type="button" className="made-open" {...dragsOut(m.projectId, a)} aria-label="Open image" onClick={() => setBig(true)}>
            <img src={src} alt={m.text} loading="lazy" />
          </button>
          <span className="made-acts">
            <button type="button" aria-label={copied ? 'Copied' : 'Copy image'} data-tip={copied ? 'Copied' : 'Copy'} className={copied ? 'ok' : undefined} onClick={() => void copy()}>
              <Icon name={copied ? 'check' : 'copy'} size={15} sw={copied ? 1.8 : 1.5} />
            </button>
            <button type="button" aria-label={SHOW_IN_FINDER} data-tip={SHOW_IN_FINDER} onClick={() => void run(() => api('POST', `/api/images/${m.id}/reveal`))}>
              <Icon name="folder" size={15} />
            </button>
            <button type="button" aria-label="Try again" data-tip="Try again" disabled={again} onClick={() => void retry()}>
              <Icon name="reload" size={15} />
            </button>
          </span>
        </div>
        {again && <div className="made-wait" role="status">Making an image</div>}
      </div>
      <span className="made-by">{madeByLabel(m)}</span>
      {big &&
        createPortal(
          <div className="lightbox" role="dialog" aria-modal="true" aria-label="Image" onClick={() => setBig(false)}>
            <button type="button" className="iconbtn lightbox-close" aria-label="Close" data-tip="Close  Esc" onClick={(e) => (e.stopPropagation(), setBig(false))}><Icon name="close" size={16} /></button>
            <img src={src} alt={m.text} {...dragsOut(m.projectId, a)} />
            <span className="lightbox-name">{clip(m.text, 120)}</span>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** The caption under a made image: who drew it. */
export function madeByLabel(m: { madeBy?: string; madeByName?: string }): string {
  if (m.madeBy === 'key') return 'OpenAI image · API key';
  if (!m.madeBy || m.madeBy === 'chatgpt') return 'OpenAI image';
  if (m.madeBy.startsWith('local:')) return `${m.madeByName || 'Image'} · this ${MAC}`;
  return `${m.madeByName || 'Your server'} image`;
}
