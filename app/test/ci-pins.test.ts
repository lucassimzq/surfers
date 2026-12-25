import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../.github/workflows');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.yml'));
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8');

describe('GitHub workflows', () => {
  // A tag like v4 can be moved to other code after the fact; a commit can't. Dependabot keeps both up to date.
  it('run every action at one exact commit, with its version beside it', () => {
    const uses = files.flatMap((f) => [...read(f).matchAll(/^\s*(?:- )?uses:\s*(.+)$/gm)].map((m) => `${f}: ${m[1].trim()}`));
    expect(uses.length).toBeGreaterThan(20);
    expect(uses.filter((u) => !/^\S+: \.\//.test(u) && !/^\S+: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # \S/.test(u))).toEqual([]);
  });

  it('give the relay’s Cloudflare token to the step that deploys, and to no other', () => {
    const steps = read('deploy-relay.yml').split(/^      - /m);
    expect(steps.filter((s) => s.includes('secrets.CLOUDFLARE_API_TOKEN')).map((s) => s.split('\n')[0])).toEqual(['name: Deploy']);
    // Nor to the whole job, which the text before its first step describes.
    expect(steps[0]).not.toContain('secrets.');
  });

  // GitHub has more words for a job that didn't run than anyone remembers to list ("abandoned": it never got a machine).
  it('let a pull request merge only when every job passed or was skipped', () => {
    const ok = read('ci.yml').split(/^  ok:$/m)[1];
    expect(ok).toContain(`map(.result) | all(. == "success" or . == "skipped")`);
  });
});
