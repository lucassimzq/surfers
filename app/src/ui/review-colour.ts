import type { ParsedLine } from '../shared/pr-view';

/* Asks the syntax worker to colour a file or a diff for the viewer. Never throws: on any trouble the file just shows plain. */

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

const LETTER: Record<ParsedLine['kind'], string> = { hunk: 'h', meta: 'm', add: 'a', del: 'd', ctx: 'c' };

/** Colours a diff's lines, each hunk on its own (highlightDiff). Null means show it plain. */
export function colourDiff(path: string, lines: ParsedLine[]): Promise<Colours> {
  return ask(lines.length ? { path, kinds: lines.map((l) => LETTER[l.kind]).join(''), text: lines.map((l) => (l.kind === 'hunk' || l.kind === 'meta' ? '' : l.text)).join('\n') } : null);
}

function ask(msg: { path: string; text: string; kinds?: string } | null): Promise<Colours> {
  const w = start();
  if (!w || !msg) return Promise.resolve(null);
  const id = ++next;
  return new Promise((resolve) => {
    const timer = setTimeout(() => (waiting.delete(id), resolve(null)), WAIT_MS);
    waiting.set(id, (html) => (clearTimeout(timer), resolve(html)));
    w.postMessage({ id, ...msg });
  });
}

/** A fence's language tag ("ts", "python", "shell") as a file name the syntax worker knows. */
const FENCE: Record<string, string> = {
  typescript: 'ts', javascript: 'js', node: 'js', python: 'py', py3: 'py', shell: 'sh', console: 'sh', zsh: 'sh', bash: 'sh', sh: 'sh',
  ruby: 'rb', rust: 'rs', kotlin: 'kt', csharp: 'cs', 'c#': 'cs', 'c++': 'cpp', golang: 'go', objc: 'm', 'objective-c': 'm', objectivec: 'm',
  markdown: 'md', html: 'html', xml: 'xml', svg: 'svg', yml: 'yml', yaml: 'yaml', jsonc: 'json', json5: 'json', graphql: 'graphql', postgres: 'sql', postgresql: 'sql', mysql: 'sql',
};
const FENCE_NAME: Record<string, string> = { dockerfile: 'Dockerfile', docker: 'Dockerfile', makefile: 'Makefile', make: 'Makefile' };

/** Colours a document's code block, one HTML string per line, by its fence's language. Null leaves it plain. */
export function colourCode(lang: string, text: string): Promise<Colours> {
  return colourFile(fenceFile(lang), text);
}

/** The file name a fence's language colours as: "ts" → code.ts, "python" → code.py, "dockerfile" → Dockerfile. */
export function fenceFile(lang: string): string {
  const tag = lang.toLowerCase();
  return FENCE_NAME[tag] || 'code.' + (FENCE[tag] || tag);
}
