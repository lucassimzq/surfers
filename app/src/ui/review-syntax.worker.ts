import { highlightDiff, highlightFile } from './review-syntax';

/* Colours whole files and diffs, off the main thread. One message in ({ id, path, text, kinds? }), one out ({ id, html }).
   kinds is there for a diff: one letter per line (highlightDiff). */
self.onmessage = (e: MessageEvent<{ id: number; path: string; text?: string; kinds?: string }>) => {
  const { id, path, text, kinds } = e.data;
  let html: (string | null)[] | null = null;
  try {
    html = kinds ? highlightDiff(path, kinds, text || '') : highlightFile(path, text || '');
  } catch {
    /* a grammar choked: show this file plain */
  }
  (self as unknown as Worker).postMessage({ id, html });
};
