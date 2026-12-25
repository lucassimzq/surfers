import { describe, expect, it } from 'vitest';
import { TurnTiming, summarize } from '../src/server/turn-timing';

describe('turn timing', () => {
  it('logs spawned, ready and first reply once per turn', async () => {
    const lines: string[] = [];
    const t = new TurnTiming('cli', 'task', (l) => lines.push(l));
    t.spawned();
    await new Promise((r) => setTimeout(r, 5));
    t.saw({ type: 'system', subtype: 'init' });
    t.saw({ type: 'assistant' });
    t.saw({ type: 'assistant' });
    t.end();
    t.end();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Turn timing: cli task spawned \d+ ms, ready \d+ ms, first reply \d+ ms$/);
  });

  it('leaves out what a turn stopped before', () => {
    const lines: string[] = [];
    const t = new TurnTiming('sdk', 'lead', (l) => lines.push(l));
    t.saw({ type: 'system', subtype: 'init' });
    t.end();
    expect(lines[0]).toMatch(/^Turn timing: sdk lead ready \d+ ms$/);
  });

  it('sums up a log', () => {
    const log = ['noise', 'Turn timing: cli task spawned 40 ms, ready 2000 ms, first reply 4000 ms', 'Turn timing: cli lead spawned 60 ms, ready 3000 ms, first reply 6000 ms', 'Turn timing: sdk task ready 1500 ms'].join('\n');
    const s = summarize(log);
    expect(s).toContain('cli (2 turns)');
    expect(s).toMatch(/first reply\s+p10 4000 ms · median 6000 ms · p90 6000 ms/);
    expect(s).toContain('sdk (1 turns)');
    expect(summarize('')).toMatch(/No Turn timing lines yet/);
  });

  it('logs warm turns and counts them in summarize', () => {
    const lines: string[] = [];
    const t = new TurnTiming('cli', 'task', (l) => lines.push(l));
    t.warm();
    t.saw({ type: 'assistant' });
    t.end();
    expect(lines[0]).toMatch(/^Turn timing: cli task warm, first reply \d+ ms$/);
    const acp = new TurnTiming('acp', 'lead', (l) => lines.push(l));
    acp.spawned();
    acp.ready();
    acp.replied();
    acp.end();
    expect(lines[1]).toMatch(/^Turn timing: acp lead spawned \d+ ms, ready \d+ ms, first reply \d+ ms$/);
    const s = summarize(['Turn timing: cli task spawned 40 ms, ready 2000 ms, first reply 4000 ms', 'Turn timing: cli task warm, first reply 1200 ms'].join('\n'));
    expect(s).toContain('cli (2 turns, 1 warm)');
    expect(s).toMatch(/first reply\s+p10 1200 ms · median 4000 ms/);
  });
});
