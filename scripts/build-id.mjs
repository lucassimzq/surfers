#!/usr/bin/env node
/**
 * Computes a short deterministic content hash of the built server + UI (`app/dist`)
 * and writes `buildId` (and optional `devTools`) into `app/dist/build.json`.
 *
 * Usage: node scripts/build-id.mjs [distDir] [--dev-tools]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const devTools = args.includes('--dev-tools');
const dir = path.resolve(args.find((a) => !a.startsWith('--')) || 'app/dist');

function walk(root, rel = '') {
  const out = [];
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return out;
  for (const e of fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (childRel === 'build.json') continue;
    if (e.isDirectory()) out.push(...walk(root, childRel));
    else if (e.isFile()) out.push(childRel);
  }
  return out;
}

const hash = crypto.createHash('sha256');
for (const rel of walk(dir)) {
  hash.update(rel);
  hash.update('\0');
  hash.update(fs.readFileSync(path.join(dir, rel)));
  hash.update('\0');
}
const buildId = hash.digest('hex').slice(0, 16);

let existing = {};
const outFile = path.join(dir, 'build.json');
try {
  existing = JSON.parse(fs.readFileSync(outFile, 'utf8'));
} catch {}

const next = {
  ...existing,
  ...(devTools ? { devTools: true } : {}),
  buildId,
};
fs.writeFileSync(outFile, JSON.stringify(next) + '\n');
process.stdout.write(buildId + '\n');
