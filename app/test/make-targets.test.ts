// Every browser test target in the Makefile really runs its script: a misnamed or doubled target makes
// `make <name>` say "Nothing to be done" and exit 0 without testing anything.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..');
const make = fs.readFileSync(path.join(root, 'Makefile'), 'utf8');
const targets = [...make.matchAll(/^([a-z][\w-]*-e2e):[^\n]*\n((?:\t[^\n]*\n)*)/gm)].map((m) => ({ name: m[1], recipe: m[2] }));

describe('Makefile e2e targets', () => {
  it('has each target once', () => {
    const names = targets.map((t) => t.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });
  it('runs a script that exists, and the one named like the target when there is one', () => {
    const bad: string[] = [];
    for (const t of targets) {
      const scripts = [...t.recipe.matchAll(/test\/([\w-]+\.(?:mjs|ts))/g)].map((m) => m[1]);
      if (!scripts.length) bad.push(`${t.name}: runs no test script`);
      for (const s of scripts) if (!fs.existsSync(path.join(root, 'app', 'test', s))) bad.push(`${t.name}: test/${s} is missing`);
      const own = ['.mjs', '.ts'].map((x) => t.name + x).find((f) => fs.existsSync(path.join(root, 'app', 'test', f)));
      if (own && !scripts.includes(own)) bad.push(`${t.name}: runs ${scripts.join(', ')} instead of test/${own}`);
    }
    expect(bad).toEqual([]);
  });
  it('has a target for every browser test the sweep added', () => {
    const names = targets.map((t) => t.name);
    for (const n of ['chat-pin-e2e', 'chat-send-e2e', 'chat-scroll-e2e', 'group-squeeze-e2e', 'panel-perf-e2e', 'find-e2e', 'progress-e2e', 'long-chat-scroll-e2e', 'chat-jump-e2e', 'window-e2e', 'speed-e2e', 'scale-e2e', 'lifecycle-e2e', 'local-models-e2e', 'live-reply-e2e', 'review-e2e']) expect(names).toContain(n);
  });
});
