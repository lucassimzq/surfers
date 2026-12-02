import { highlightFile } from './review-syntax';

/* Colours whole files for the viewer, off the main thread. One message in ({ id, path, text }), one out ({ id, html }). */
self.onmessage = (e: MessageEvent<{ id: number; path: string; text?: string }>) => {
  const { id, path, text } = e.data;
  let html: (string | null)[] | null = null;
  try {
    html = highlightFile(path, text || '');
  } catch {
    /* a grammar choked: show this file plain */
  }
  (self as unknown as Worker).postMessage({ id, html });
};
