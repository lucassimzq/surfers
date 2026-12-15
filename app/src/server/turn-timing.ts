/**
 * Where the first seconds of a Claude turn go (finding M15): one log line per turn with three times from the
 * moment the engine took it: Claude Code's process spawned, its init message (ready: tools and MCP servers
 * connected), and the first assistant event. The Mac app's sidecar.log keeps them; `make turn-timing` sums them up.
 *
 *   Turn timing: cli task spawned 38 ms, ready 2210 ms, first reply 4630 ms
 *
 * Codex and ACP turns log the same line (ready: session open). A turn that reused its session's kept program
 * (warm-pool.ts) logs as cli_warm, codex_warm or acp_warm, without a spawn, so the two can be compared.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class TurnTiming {
  private start = performance.now();
  private spawnedAt?: number;
  private readyAt?: number;
  private firstAt?: number;
  private done = false;

  constructor(
    /** cli, sdk, codex or acp; with _warm when the turn reused the program its session's last turn started (warm-pool.ts). */
    private engine: string,
    private role: string,
    private log: (line: string) => void = console.log,
  ) {}

  spawned() {
    this.spawnedAt ??= performance.now() - this.start;
  }

  /** Each message from Claude Code's stream. */
  saw(m: { type?: string; subtype?: string }) {
    if (m.type === 'system' && m.subtype === 'init') this.ready();
    else if (m.type === 'assistant') this.replied();
  }

  /** The program is ready for the prompt: signed in, session open, MCP servers asked to connect. */
  ready() {
    this.readyAt ??= performance.now() - this.start;
  }

  /** The first sign of the model's answer: words, thinking or a tool step. */
  replied() {
    this.firstAt ??= performance.now() - this.start;
  }

  /** Writes the line once, with what was seen (a turn stopped early leaves some out). */
  end() {
    if (this.done) return;
    this.done = true;
    const part = (name: string, ms?: number) => (ms === undefined ? '' : `${name} ${Math.round(ms)} ms`);
    const parts = [part('spawned', this.spawnedAt), part('ready', this.readyAt), part('first reply', this.firstAt)].filter(Boolean);
    if (parts.length) this.log(`Turn timing: ${this.engine} ${this.role} ${parts.join(', ')}`);
  }
}

const LINE = /Turn timing: (\w+) (\w+) (.*)$/;

/** Medians and slow ends per engine from a log's Turn timing lines. */
export function summarize(text: string): string {
  const groups = new Map<string, Record<string, number[]>>();
  for (const l of text.split('\n')) {
    const m = LINE.exec(l);
    if (!m) continue;
    const g = groups.get(m[1]) || {};
    groups.set(m[1], g);
    for (const p of m[3].split(', ')) {
      const x = /^(.+) (\d+) ms$/.exec(p.trim());
      if (x) (g[x[1]] ||= []).push(Number(x[2]));
    }
  }
  if (!groups.size) return 'No Turn timing lines yet. Send a message to a crew member, then look again.';
  const q = (a: number[], f: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))];
  const out: string[] = [];
  for (const [engine, g] of groups) {
    out.push(`${engine} (${(g['spawned'] || g['ready'] || g['first reply'] || []).length} turns)`);
    for (const k of ['spawned', 'ready', 'first reply']) if (g[k]?.length) out.push(`  ${k.padEnd(12)} p10 ${q(g[k], 0.1)} ms · median ${q(g[k], 0.5)} ms · p90 ${q(g[k], 0.9)} ms`);
  }
  return out.join('\n');
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const file = process.argv[2] || path.join(os.homedir(), 'Library', 'Logs', 'com.heysurfers.mac', 'sidecar.log');
  const files = file.endsWith('sidecar.log') ? [file.replace(/sidecar\.log$/, 'sidecar.prev.log'), file] : [file];
  const text = files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')).join('\n');
  console.log(`From ${file}${file.endsWith('sidecar.log') ? ' (and sidecar.prev.log)' : ''}:\n` + summarize(text));
}
