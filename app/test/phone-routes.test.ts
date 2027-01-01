import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_ROUTES } from '../src/server/relay-link';

/**
 * Every call the iPhone app makes must be on the Mac's allow list, or the phone gets "not found".
 * KNOWN is the list as of 2026-11-30 (ios/Sources/). When the iPhone app sits next to this
 * one (or SURFERS_IOS_REPO points at it), its sources are scanned too, so a new phone call shows up here.
 */
const KNOWN: [string, string][] = [
  ['GET', '/api/state'],
  ['GET', '/api/state/delta'],
  ['POST', '/api/live/watch'],
  ['POST', '/api/live/work'],
  ['GET', '/api/pages/writing/x'],
  ['POST', '/api/updates/install'],
  ['POST', '/api/updates/later'],
  ['POST', '/api/updates/undo-later'],
  ['POST', '/api/updates/close'],
  ['GET', '/api/agents'],
  ['POST', '/api/agents/default'],
  ['POST', '/api/agents/x/sign-in-again'],
  ['GET', '/api/computers'],
  ['PATCH', '/api/computers/x'],
  ['POST', '/api/computers/x/start'],
  ['POST', '/api/computers/docker/open'],
  ['GET', '/api/copies'],
  ['POST', '/api/copies/remove'],
  ['GET', '/api/folders'],
  ['POST', '/api/forms/x/answer'],
  ['POST', '/api/forms/x/draft'],
  ['POST', '/api/groups'],
  ['PATCH', '/api/groups/x'],
  ['DELETE', '/api/groups/x'],
  ['POST', '/api/groups/x/messages'],
  ['POST', '/api/groups/x/seen'],
  ['POST', '/api/jobs/x/stop'],
  ['POST', '/api/access/x'],
  ['POST', '/api/messages/x/undo-data'],
  ['POST', '/api/messages/x/undo-memory'],
  ['POST', '/api/messages/x/thread'],
  ['POST', '/api/notes'],
  ['PATCH', '/api/notes/x'],
  ['DELETE', '/api/notes/x'],
  ['POST', '/api/projects'],
  ['PUT', '/api/projects/order'],
  ['PATCH', '/api/projects/x'],
  ['DELETE', '/api/projects/x'],
  ['GET', '/api/projects/x/commit-as'],
  ['PUT', '/api/projects/x/commit-as'],
  ['GET', '/api/projects/x/copy-settings'],
  ['POST', '/api/projects/x/messages'],
  ['POST', '/api/projects/x/retry'],
  ['POST', '/api/projects/x/seen'],
  ['POST', '/api/projects/x/stop'],
  ['GET', '/api/projects/x/data'],
  ['POST', '/api/projects/x/data/mutate'],
  ['GET', '/api/projects/x/files/f_x/x'],
  ['POST', '/api/projects/x/uploads'],
  ['POST', '/api/projects/x/memory/seen'],
  ['POST', '/api/projects/x/queue/resume'],
  ['POST', '/api/projects/x/queued'],
  ['PATCH', '/api/queued/x'],
  ['DELETE', '/api/queued/x'],
  ['POST', '/api/queued/x/send-now'],
  ['PATCH', '/api/tasks/x'],
  ['DELETE', '/api/tasks/x'],
  ['POST', '/api/tasks/x/answer'],
  ['POST', '/api/tasks/x/done'],
  ['POST', '/api/tasks/x/merge'],
  ['POST', '/api/tasks/x/merge-task'],
  ['POST', '/api/tasks/x/messages'],
  ['POST', '/api/tasks/x/open-pr'],
  ['POST', '/api/tasks/x/retry'],
  ['GET', '/api/tasks/x/review'],
  ['POST', '/api/tasks/x/seen'],
  ['POST', '/api/tasks/x/stop'],
  ['POST', '/api/tasks/x/update-base'],
  ['POST', '/api/tasks/x/queue/resume'],
  ['POST', '/api/tasks/x/queued'],
  ['GET', '/api/tasks/x/files/raw'],
  ['GET', '/api/tasks/x/files/text'],
  ['POST', '/api/threads/x/answer'],
  ['POST', '/api/threads/x/messages'],
  ['POST', '/api/threads/x/resolve'],
  ['POST', '/api/threads/x/seen'],
  ['POST', '/api/threads/x/stop'],
  ['POST', '/api/tips'],
  ['POST', '/api/workflows'],
  ['PATCH', '/api/workflows/x'],
  ['DELETE', '/api/workflows/x'],
];

/** Answered in RelayLink.answer itself, before the allow list (a sandbox screen ticket). */
const SPECIAL: [string, RegExp][] = [['POST', /^\/api\/computers\/[\w-]+\/screen$/]];

const allowed = (m: string, p: string) => [...PHONE_ROUTES, ...SPECIAL].some(([mm, re]) => mm === m && re.test(p));

const METHOD = /"(GET|POST|PUT|PATCH|DELETE)"/g;
const PATH = /"(\/api\/[^"?]*)/g;

/** One line of Swift that names API paths, with the methods it sends them with ('?' when that can't be told). */
interface SwiftCall {
  methods: string[];
  paths: string[];
  line: number;
}

const GET_CALL = /\b(get|data|save)\(/;

/**
 * The calls in one Swift file. The methods are the ones named on the line; for a call split over lines, the ones
 * on the lines it continues onto (or from); for a literal put in a variable first (`let path = …`), the ones it is
 * later sent with (`send("POST", path`). `get(`, `data(` and `save(` are GET. Anything else is '?', which the
 * scan refuses, so a new way of calling shows up here instead of passing as a GET.
 */
function swiftCalls(src: string): SwiftCall[] {
  const out: SwiftCall[] = [];
  const lines = src.split('\n');
  const methodsIn = (l: string) => [...l.matchAll(METHOD)].map((m) => m[1]);
  lines.forEach((text, i) => {
    if (/^\s*\/\//.test(text)) return;
    const paths = [...text.matchAll(PATH)].map((m) => m[1].replace(/\\\([^)]*\)/g, 'x_1')); // \(...) stands for an id
    if (!paths.length) return;
    let methods = methodsIn(text);
    const name = !methods.length && /^\s*(?:let |var )?(\w+)(?::\s*\w+)?\s*=\s*[^=]/.exec(text)?.[1];
    if (!methods.length && name) {
      const later = lines.slice(i + 1, i + 40);
      const use = new RegExp(`"(GET|POST|PUT|PATCH|DELETE)",\\s*${name}\\b`, 'g');
      methods = later.flatMap((l) => [...l.matchAll(use)].map((m) => m[1]));
      if (!methods.length && later.some((l) => new RegExp(`(\\.(get|data)|\\bsave)\\(${name}\\b`).test(l))) methods = ['GET'];
    }
    if (!methods.length && /[(,]\s*$/.test(text)) methods = lines.slice(i + 1, i + 4).flatMap(methodsIn);
    if (!methods.length && i > 0 && /[(,]\s*$/.test(lines[i - 1])) methods = lines.slice(Math.max(0, i - 2), i).flatMap(methodsIn);
    if (!methods.length && GET_CALL.test(text)) methods = ['GET'];
    out.push({ methods: methods.length ? methods : ['?'], paths, line: i + 1 });
  });
  return out;
}

/** A line passes when each path fits one of its methods and each method fits one of its paths. */
function lineAllowed(c: SwiftCall, ok: (m: string, p: string) => boolean): boolean {
  return c.paths.every((p) => c.methods.some((m) => ok(m, p))) && c.methods.every((m) => c.paths.some((p) => ok(m, p)));
}

function iosRepo(): string | null {
  const here = path.resolve(__dirname, '..', '..');
  for (const dir of [process.env.SURFERS_IOS_REPO, path.join(here, 'ios')]) {
    if (dir && fs.existsSync(path.join(dir, 'Sources'))) return dir;
  }
  return null;
}

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? swiftFiles(p) : e.name.endsWith('.swift') ? [p] : [];
  });
}

describe('phone routes', () => {
  it('allows every call the iPhone app makes (checked-in list)', () => {
    const refused = KNOWN.filter(([m, p]) => !allowed(m, p)).map(([m, p]) => `${m} ${p}`);
    expect(refused).toEqual([]);
  });

  it('allows the four calls the Mac used to refuse', () => {
    expect(allowed('POST', '/api/messages/m_1/thread')).toBe(true);
    expect(allowed('POST', '/api/threads/th_1/resolve')).toBe(true);
    expect(allowed('GET', '/api/projects/p_1/commit-as')).toBe(true);
    expect(allowed('PUT', '/api/projects/p_1/commit-as')).toBe(true);
    expect(allowed('POST', '/api/computers/docker/open')).toBe(true);
    // Still on the Mac only.
    expect(allowed('GET', '/api/accounts')).toBe(false);
    expect(allowed('POST', '/api/computers/install')).toBe(false);
  });

  it('reads calls out of Swift source', () => {
    const calls = swiftCalls(
      [
        '  await run { try await $0.send("POST", "/api/threads/\\(thread.id)/resolve") }',
        '  return try? await api.get("/api/projects/\\(project.id)/commit-as")',
        '  /// From GET /api/projects/:id/commit-as',
        '  out = try await api.call(group == nil ? "POST" : "PATCH", group.map { "/api/groups/\\($0.id)" } ?? "/api/groups", body: body)',
        '  let made: Task = try await api.call(',
        '      "POST",',
        '      "/api/messages/\\(id)/thread")',
        '  let x = try await api.call(',
        '      "/api/threads/\\(id)/resolve",',
        '      method: "POST")',
        '  let label = "/api/whatever"',
      ].join('\n'),
    );
    expect(calls.map((c) => `${c.methods.join('|')} ${c.paths.join(' ')}`)).toEqual([
      'POST /api/threads/x_1/resolve',
      'GET /api/projects/x_1/commit-as',
      'POST|PATCH /api/groups/x_1 /api/groups',
      'POST /api/messages/x_1/thread',
      'POST /api/threads/x_1/resolve',
      '? /api/whatever',
    ]);
  });

  it('needs both methods of a two-method line to be allowed (review)', () => {
    const [both] = swiftCalls('api.call(group == nil ? "POST" : "PATCH", group.map { "/api/groups/\\($0.id)" } ?? "/api/groups")');
    expect(lineAllowed(both, allowed)).toBe(true);
    const [half] = swiftCalls('api.call(t == nil ? "POST" : "PUT", t.map { "/api/tasks/\\($0.id)" } ?? "/api/tasks")');
    expect(lineAllowed(half, allowed)).toBe(false);
    const [unknown] = swiftCalls('let label = "/api/state"');
    expect(lineAllowed(unknown, allowed)).toBe(false);
  });

  const repo = iosRepo();
  it.skipIf(!repo)('allows every call in the iPhone sources', () => {
    const refused: string[] = [];
    for (const file of swiftFiles(path.join(repo!, 'Sources'))) {
      for (const c of swiftCalls(fs.readFileSync(file, 'utf8'))) {
        // A file the phone downloads: its name is the last part (any text).
        const named = { ...c, paths: c.paths.map((p) => p.replace(/\/files\/x_1\/x_1$/, '/files/f_x/name')) };
        if (!lineAllowed(named, allowed)) refused.push(`${c.methods.join('|')} ${c.paths.join(' ')} (${path.relative(repo!, file)}:${c.line})`);
      }
    }
    expect(refused).toEqual([]);
  });
});
