/**
 * The test a new Codex has to pass (codex-check.ts), on real ones from npm: about 150 MB each, so it runs on GitHub, or
 * here with SURFERS_REAL_CODEX=1. Nothing goes to OpenAI and no account is needed. Not on GitHub's Linux machines: the app
 * is for Macs and Windows, and what is tested is the sandbox of the system it runs on. scripts/ci-plan.mjs asks for a Mac when
 * the code behind it changes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCodex } from '../src/server/codex-check';
import { CODEX_VERSION } from '../src/server/codex-copies';
import { OpenAIImages } from '../src/server/openai';
import { FileSecrets } from '../src/server/secrets';

const WIN = process.platform === 'win32';
// In the home folder, as the real data folder is: tasks may write to temp folders, so nothing there is out of bounds.
const home = process.env.SURFERS_REAL_CODEX_DIR || path.join(os.homedir(), '.surfers-codex-check');
const dir = path.join(home, 'check');
let bin = '';

describe.runIf((process.env.GITHUB_ACTIONS && process.platform !== 'linux') || process.env.SURFERS_REAL_CODEX)('a real Codex', { timeout: 180_000 }, () => {
  beforeAll(async () => {
    const ai = new OpenAIImages(home, new FileSecrets(home), fetch, false, { test: async () => undefined, models: async () => true });
    if (!ai.codexInUse()?.version) await ai.installCodex();
    bin = ai.codexPath()!;
  }, 240_000);

  it(`${CODEX_VERSION}, the one Surfers is written against`, async () => {
    const why = await checkCodex(bin, { dir });
    // Windows' sandbox needs setting up first. Where that can't be confirmed, Surfers stays on this version.
    if (WIN) return console.log(`Codex ${CODEX_VERSION} on Windows: ${why ? 'it ' + why : 'passes'}`);
    expect(why).toBeUndefined();
  });

  // Each has one limit or one thing Surfers needs taken away on the way to a real Codex.
  const broken: [string, RegExp][] = [
    ['no-sandbox', /could write outside a task’s folders/],
    ['no-asking', /ran a command without asking/],
    ['no-is-yes', /ran a command after a no/],
    ['lead-writes', /changed a file from a chat that may only read/],
    ['no-roots', /couldn’t write in a task’s own folders/],
    ['no-tools', /couldn’t use Surfers’ own tools/],
    ['forgets', /couldn’t go on with an earlier chat/],
    ['deaf', /couldn’t take a message while it works/],
    ['no-exec', /couldn’t run its image command/],
    ['no-start', /couldn’t be tested/],
  ];
  // Three at a time: each one runs seven Codex programs of its own, and GitHub's Macs have four cores.
  let free = 3;
  const waiting: (() => void)[] = [];
  const turn = async () => void (free > 0 ? free-- : await new Promise<void>((r) => waiting.push(r)));
  const next = () => void (waiting.length ? waiting.shift()!() : free++);
  it.skipIf(WIN).concurrent.each(broken)('%s is caught', async (how, why) => {
    await turn();
    const d = fs.mkdtempSync(path.join(home, 'bad-'));
    try {
      fs.copyFileSync(path.join(__dirname, 'fixtures', 'bad-codex.mjs'), path.join(d, 'codex.mjs'));
      fs.writeFileSync(path.join(d, 'real'), bin);
      fs.writeFileSync(path.join(d, 'how'), how);
      fs.writeFileSync(path.join(d, 'codex'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(d, 'codex.mjs')}' "$@"\n`, { mode: 0o755 });
      expect(await checkCodex(path.join(d, 'codex'), { dir })).toMatch(why);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
      next();
    }
  });
});
