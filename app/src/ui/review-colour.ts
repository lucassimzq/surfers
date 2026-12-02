/* Asks the syntax worker to colour a whole file for the viewer. Never throws: on any trouble the file just shows plain. */

export type Colours = (string | null)[] | null;

let worker: Worker | null | undefined;
let next = 0;
const waiting = new Map<number, (html: Colours) => void>();
// Waiting longer than this for colours would hold the diff back; show it plain instead.
const WAIT_MS = 1500;

function start(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./review-syntax.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; html: Colours }>) => {
      waiting.get(e.data.id)?.(e.data.html);
      waiting.delete(e.data.id);
    };
    worker.onerror = () => {
      for (const done of waiting.values()) done(null);
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

/** Colours a whole file for the viewer, one HTML string per line. Null means show it plain. */
export function colourFile(path: string, text: string): Promise<Colours> {
  return ask(text ? { path, text } : null);
}

function ask(msg: { path: string; text: string } | null): Promise<Colours> {
  const w = start();
  if (!w || !msg) return Promise.resolve(null);
  const id = ++next;
  return new Promise((resolve) => {
    const timer = setTimeout(() => (waiting.delete(id), resolve(null)), WAIT_MS);
    waiting.set(id, (html) => (clearTimeout(timer), resolve(html)));
    w.postMessage({ id, ...msg });
  });
}
