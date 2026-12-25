/**
 * Where the first seconds of a turn go (finding M15), for Claude and the agents that speak ACP: one log line per turn
 * with three times from the moment the engine took it: the program spawned, ready (its tools and MCP servers
 * connected), and the first of its reply or work. The Mac app's sidecar.log keeps them; `make turn-timing` sums them up.
 *
 *   Turn timing: cli task spawned 38 ms, ready 2210 ms, first reply 4630 ms
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class TurnTiming {
  private start = performance.now();
  private reused = false;
  private spawnedAt?: number;
  private readyAt?: number;
  private firstAt?: number;
  private done = false;

  constructor(
    private engine: 'cli' | 'sdk' | 'acp',
    private role: string,
    private log: (line: string) => void = console.log,
  ) {}

  spawned() {
    this.spawnedAt ??= performance.now() - this.start;
  }

  /** Marks this turn as reusing an already-running warm process (no cold spawn or MCP handshake). */
  warm() {
    this.reused = true;
  }

  ready() {
    this.readyAt ??= performance.now() - this.start;
  }

  replied() {
    this.firstAt ??= performance.now() - this.start;
  }

  /** Each message from Claude Code's stream. */
  saw(m: { type?: string; subtype?: string }) {
    if (m.type === 'system' && m.subtype === 'init') this.ready();
    else if (m.type === 'assistant') this.replied();
  }

  /** Writes the line once, with what was seen (a turn stopped early leaves some out). */
  end() {
    if (this.done) return;
    this.done = true;
    const part = (name: string, ms?: number) => (ms === undefined ? '' : `${name} ${Math.round(ms)} ms`);
    const parts = [this.reused ? 'warm' : part('spawned', this.spawnedAt), part('ready', this.readyAt), part('first reply', this.firstAt)].filter(Boolean);
    if (parts.length) this.log(`Turn timing: ${this.engine} ${this.role} ${parts.join(', ')}`);
  }
}

const LINE = /Turn timing: (\w+) (\w+) (.*)$/;

/** Medians and slow ends per engine from a log's Turn timing lines. */
export function summarize(text: string): string {
  const groups = new Map<string, { stats: Record<string, number[]>; turns: number; warm: number }>();
  for (const l of text.split('\n')) {
    const m = LINE.exec(l);
    if (!m) continue;
    let g = groups.get(m[1]);
    if (!g) {
      g = { stats: {}, turns: 0, warm: 0 };
      groups.set(m[1], g);
    }
    g.turns++;
    for (const p of m[3].split(', ')) {
      const t = p.trim();
      if (t === 'warm') {
        g.warm++;
        continue;
      }
      const x = /^(.+) (\d+) ms$/.exec(t);
      if (x) (g.stats[x[1]] ||= []).push(Number(x[2]));
    }
  }
  if (!groups.size) return 'No Turn timing lines yet. Send a message to a crew member, then look again.';
  const q = (a: number[], f: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))];
  const out: string[] = [];
  for (const [engine, g] of groups) {
    out.push(`${engine} (${g.turns} turns${g.warm ? `, ${g.warm} warm` : ''})`);
    for (const k of ['spawned', 'ready', 'first reply']) if (g.stats[k]?.length) out.push(`  ${k.padEnd(12)} p10 ${q(g.stats[k], 0.1)} ms · median ${q(g.stats[k], 0.5)} ms · p90 ${q(g.stats[k], 0.9)} ms`);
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
