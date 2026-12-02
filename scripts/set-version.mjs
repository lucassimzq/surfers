#!/usr/bin/env node
// Sets the version of Surfers everywhere it's written: `make version VERSION=0.2.0`.
// The Mac app's tauri.conf.json is the one that counts (installed apps compare it with latest.json); Cargo.toml and
// Cargo.lock, app/package.json and its lock, and the iPhone app's MARKETING_VERSION follow it, so a Mac and phone
// pair always say the same version. Prints nothing on success; `node scripts/set-version.mjs` alone prints the current one.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const at = (p) => path.join(root, p);
const conf = at('app/src-tauri/tauri.conf.json');
const v = process.argv[2];

if (!v) {
  console.log(JSON.parse(fs.readFileSync(conf, 'utf8')).version);
  process.exit(0);
}
if (!/^\d+\.\d+\.\d+$/.test(v)) {
  console.error('The version should look like 0.2.0');
  process.exit(1);
}

function edit(file, fn) {
  const before = fs.readFileSync(at(file), 'utf8');
  const after = fn(before);
  if (after === before && !before.includes(v)) throw new Error(`Couldn't find the version in ${file}`);
  fs.writeFileSync(at(file), after);
}
const json = (file, fn) => edit(file, (s) => JSON.stringify(fn(JSON.parse(s)), null, 2) + '\n');

json('app/src-tauri/tauri.conf.json', (c) => ({ ...c, version: v }));
json('app/package.json', (c) => ({ ...c, version: v }));
json('app/package-lock.json', (c) => {
  c.version = v;
  if (c.packages?.['']) c.packages[''].version = v;
  return c;
});
// The first version line in Cargo.toml is the [package] one.
edit('app/src-tauri/Cargo.toml', (s) => s.replace(/^version = ".*"$/m, `version = "${v}"`));
edit('app/src-tauri/Cargo.lock', (s) => s.replace(/(\[\[package\]\]\nname = "surfers"\nversion = )".*"/, `$1"${v}"`));
edit('ios/project.yml', (s) => s.replace(/MARKETING_VERSION: ".*"/, `MARKETING_VERSION: "${v}"`));
