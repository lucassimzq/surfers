// Browser tests pick their server's port at random: never in a range that holds a port fetch refuses (6000…).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BAD_PORTS, testPort } from './test-port.mjs';

const dir = __dirname;

describe('test ports', () => {
  it('no test draws a port from a range with one fetch refuses', () => {
    const bad: string[] = [];
    for (const f of fs.readdirSync(dir).filter((f) => /\.(mjs|ts)$/.test(f))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      for (const m of src.matchAll(/(\d{4,5})\s*\+\s*Math\.floor\(Math\.random\(\)\s*\*\s*(\d+)\)/g)) {
        const [base, span] = [Number(m[1]), Number(m[2])];
        for (const p of BAD_PORTS as Set<number>) if (p >= base && p < base + span) bad.push(`${f}: ${base}+${span} holds ${p}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it('testPort never gives a refused port', () => {
    for (let i = 0; i < 5000; i++) expect((BAD_PORTS as Set<number>).has(testPort(5990, 20))).toBe(false);
  });
});
