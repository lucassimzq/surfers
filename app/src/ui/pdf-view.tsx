/**
 * PDFs the app draws itself, with pdf.js: an artifact an agent made, or a task's file in the viewer. The window's
 * WebKit (and WebView2 on Windows) won't reliably show a PDF in a frame, and a chat file is sent as a download so it
 * never runs as a page, so the bytes are read and drawn page by page onto canvases. pdf.js loads only when a PDF
 * shows, from its legacy build, since the Mac app targets Safari 14.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Icon } from './ui';
import { isMac } from './platform';
import { MAX_ZOOM as MAX, MIN_ZOOM as MIN, clampZoom, drawScale, fitZoom, pageAt, pageTops, stepZoom } from '../shared/pdf-zoom';

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let lib: Promise<PdfJs> | undefined;
function pdfjs(): Promise<PdfJs> {
  if (!lib) {
    lib = Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(([m, w]) => {
      m.GlobalWorkerOptions.workerSrc = w.default;
      return m;
    });
    lib.catch(() => (lib = undefined));
  }
  return lib;
}

async function load(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status === 404 ? 'This file is gone.' : `Couldn't read it (${r.status}).`);
  const data = new Uint8Array(await r.arrayBuffer());
  return (await pdfjs()).getDocument({ data });
}

/** Documents open in a viewer, by address, so going back to one doesn't read and parse it again. Only one viewer is open at a time. */
const docs = new Map<string, Promise<PDFDocumentProxy>>();
const tasks = new Map<string, { destroy(): Promise<void> }>();
const KEEP = 3;
export function openPdf(url: string): Promise<PDFDocumentProxy> {
  let p = docs.get(url);
  if (p) {
    // Most recently used goes to the end.
    docs.delete(url);
    docs.set(url, p);
    return p;
  }
  p = load(url).then((task) => (tasks.set(url, task), task.promise));
  p.catch(() => docs.delete(url));
  docs.set(url, p);
  while (docs.size > KEEP) {
    const old = docs.keys().next().value as string;
    docs.delete(old);
    void tasks.get(old)?.destroy();
    tasks.delete(old);
  }
  return p;
}

/** The first page as a picture `width` px wide, for a card. Made once per file, from a copy of its own that closes after. */
const thumbs = new Map<string, Promise<string>>();
export function pdfThumb(url: string, width: number): Promise<string> {
  const key = url + '#' + width;
  let p = thumbs.get(key);
  if (!p) {
    p = (async () => {
      const task = await load(url);
      try {
        const page = await (await task.promise).getPage(1);
        const one = page.getViewport({ scale: 1 });
        // Twice as sharp as the card, for a Retina screen.
        const viewport = page.getViewport({ scale: (width * 2) / one.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        return canvas.toDataURL('image/png');
      } finally {
        void task.destroy();
      }
    })();
    p.catch(() => thumbs.delete(key));
    thumbs.set(key, p);
  }
  return p;
}

const PAD = 16;
const GAP = 12;

interface Size {
  w: number;
  h: number;
}

/**
 * A whole PDF: pages down a scroller, and a pill with zoom, the page you're on, Download and Open in Preview.
 * Pinch or ⌘-scroll zooms around the pointer. `scrollRef` gets the scroller, for the artifact window's notes.
 */
export function PdfView({
  url,
  name,
  scrollRef,
  onScroll,
  onOpen,
}: {
  url: string;
  name: string;
  scrollRef?: MutableRefObject<HTMLDivElement | null> | RefObject<HTMLDivElement>;
  onScroll?: (top: number) => void;
  /** Open in Preview (the Mac's PDF app elsewhere). Missing: no button. */
  onOpen?: () => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState<number | null>(null); // null: fit the width
  const [viewW, setViewW] = useState(0);
  const [page, setPage] = useState(1);
  // Where to keep still while the zoom changes: a point in the scroller, as a share of the content.
  const anchor = useRef<{
    x: number;
    y: number;
    fx: number;
    fy: number;
  } | null>(null);

  useEffect(() => {
    let live = true;
    setDoc(null);
    setSizes([]);
    setError('');
    openPdf(url)
      .then(async (d) => {
        const all: Size[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const v = (await d.getPage(i)).getViewport({ scale: 1 });
          all.push({ w: v.width, h: v.height });
        }
        if (live) (setSizes(all), setDoc(d));
      })
      .catch((e: Error) => live && setError(e.message || "It isn't a PDF the app can read."));
    return () => {
      live = false;
    };
  }, [url]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Next frame, not inside the observer: fitting the width can show or hide the scrollbar, which resizes it again.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setViewW(el.clientWidth));
    });
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => (ro.disconnect(), cancelAnimationFrame(frame));
  }, [doc]);

  const widest = sizes.reduce((m, s) => Math.max(m, s.w), 0) || 612;
  const fit = viewW ? fitZoom(viewW, widest, PAD) : 1;
  const scale = zoom ?? fit;
  const tops = pageTops(
    sizes.map((s) => s.h),
    scale,
    PAD,
    GAP,
  );

  const zoomTo = (z: number | null, at?: { x: number; y: number }) => {
    const el = box.current;
    if (el && el.scrollHeight) {
      const x = at?.x ?? el.clientWidth / 2;
      const y = at?.y ?? el.clientHeight / 2;
      anchor.current = {
        x,
        y,
        fx: (el.scrollLeft + x) / el.scrollWidth,
        fy: (el.scrollTop + y) / el.scrollHeight,
      };
    }
    setZoom(z === null ? null : clampZoom(z));
  };
  const zoomRef = useRef(zoomTo);
  zoomRef.current = zoomTo;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // After a zoom, the point under the pointer (or the middle) stays where it was.
  useLayoutEffect(() => {
    const el = box.current;
    const a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollLeft = a.fx * el.scrollWidth - a.x;
    el.scrollTop = a.fy * el.scrollHeight - a.y;
  }, [scale]);

  // Pinch on a trackpad: WebKit sends gesture events, Chromium a wheel with ctrl held. ⌘-scroll zooms too.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const at = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomRef.current(scaleRef.current * Math.exp(-e.deltaY * 0.01), at(e));
    };
    let start = 1;
    const gStart = (e: Event) => (e.preventDefault(), (start = scaleRef.current));
    const gChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      zoomRef.current(start * g.scale, at(g));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gStart);
    el.addEventListener('gesturechange', gChange);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gStart);
      el.removeEventListener('gesturechange', gChange);
    };
  }, [doc]);

  const keys = (e: React.KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.key === '=' || e.key === '+') zoomTo(stepZoom(scale, 1));
    else if (e.key === '-') zoomTo(stepZoom(scale, -1));
    else if (e.key === '0') zoomTo(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const setBox = (el: HTMLDivElement | null) => {
    box.current = el;
    if (scrollRef) (scrollRef as MutableRefObject<HTMLDivElement | null>).current = el;
  };

  if (error)
    return (
      <div className="fv-none">
        <b>Couldn't open this PDF</b>
        <p>{error}</p>
      </div>
    );
  if (!doc) return <div className="fv-wait" aria-label="Loading" />;
  const pct = Math.round(scale * 100) + '%';
  const contentW = Math.round(widest * scale) + PAD * 2;
  return (
    <div className="pdf">
      <div
        ref={setBox}
        className="pdf-scroll"
        tabIndex={0}
        aria-label={name}
        onKeyDown={keys}
        onScroll={(e) => {
          const el = e.currentTarget;
          setPage(pageAt(tops, el.scrollTop, el.clientHeight));
          onScroll?.(el.scrollTop);
        }}
      >
        <div className="pdf-pages" style={{ width: contentW, minWidth: '100%' }}>
          {sizes.map((s, i) => (
            <PdfPage key={i} doc={doc} n={i + 1} w={Math.round(s.w * scale)} h={Math.round(s.h * scale)} scale={scale} root={box} />
          ))}
        </div>
      </div>
      <div className="pdf-dock">
        <div className="pdf-bar" role="toolbar" aria-label="PDF">
          <button type="button" className="pdf-b" aria-label="Zoom out" data-tip="Zoom out  ⌘−" disabled={scale <= MIN + 0.001} onClick={() => zoomTo(stepZoom(scale, -1))}>
            <Icon name="minus" size={14} />
          </button>
          <button type="button" className={'pdf-zoom' + (zoom === null ? ' fit' : '')} aria-label={`Zoom ${pct}. Fit to width`} data-tip="Fit to width  ⌘0" onClick={() => zoomTo(null)}>
            {pct}
          </button>
          <button type="button" className="pdf-b" aria-label="Zoom in" data-tip="Zoom in  ⌘+" disabled={scale >= MAX - 0.001} onClick={() => zoomTo(stepZoom(scale, 1))}>
            <Icon name="plus" size={14} />
          </button>
          <span className="pdf-sep" aria-hidden="true" />
          <span className="pdf-page" aria-live="polite">
            {page} / {sizes.length}
          </span>
          <span className="pdf-sep" aria-hidden="true" />
          <a className="pdf-b" href={url} download={name} aria-label="Download" data-tip="Download">
            <Icon name="download" size={14} />
          </a>
          {onOpen && (
            <button type="button" className="pdf-b" aria-label={isMac ? 'Open in Preview' : 'Open in another app'} data-tip={isMac ? 'Open in Preview' : 'Open in another app'} onClick={onOpen}>
              <Icon name="external-link" size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * One page: a box of the page's size right away, drawn once it's near the view. A zoom stretches the old drawing
 * at once and draws it sharp a moment later, off screen, then swaps it in.
 */
function PdfPage({ doc, n, w, h, scale, root }: { doc: PDFDocumentProxy; n: number; w: number; h: number; scale: number; root: RefObject<HTMLDivElement | null> }) {
  const el = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const drawn = useRef(0);

  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === 'undefined') return setNear(true);
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), {
      root: root.current,
      rootMargin: '800px 0px',
    });
    io.observe(node);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near || drawn.current === scale) return;
    let task: { cancel(): void; promise: Promise<void> } | null = null;
    let live = true;
    const t = setTimeout(
      async () => {
        try {
          const p = await doc.getPage(n);
          if (!live) return;
          const one = p.getViewport({ scale: 1 });
          const viewport = p.getViewport({
            scale: drawScale(one.width, one.height, scale, window.devicePixelRatio || 1),
          });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          task = p.render({ canvas, viewport });
          await task.promise;
          if (!live || !el.current) return;
          el.current.querySelector('canvas')?.remove();
          el.current.appendChild(canvas);
          drawn.current = scale;
        } catch {
          // Cancelled by a newer zoom, or a page pdf.js can't draw: the white page stays.
        }
      },
      drawn.current ? 120 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
      task?.cancel();
    };
  }, [near, scale, doc, n]);

  return <div ref={el} className="pdf-pg" data-page={n} style={{ width: w, height: h }} aria-label={`Page ${n}`} />;
}

/** "page 2" for a note pinned on a PDF, from a point in the scroller's box. */
export function whatInPdf(scroller: HTMLElement, x: number, y: number): string {
  // By the pages' boxes, not elementFromPoint: while commenting, the note layer is on top.
  const r = scroller.getBoundingClientRect();
  const px = r.left + x;
  const py = r.top + y;
  for (const pg of scroller.querySelectorAll<HTMLElement>('[data-page]')) {
    const b = pg.getBoundingClientRect();
    if (px >= b.left && px <= b.right && py >= b.top && py <= b.bottom) return 'page ' + pg.dataset.page;
  }
  return '';
}
