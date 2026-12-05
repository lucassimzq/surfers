// Builds the Windows app: the server as it ships (built files and production packages), the official Node for
// Windows next to it, and Tauri's NSIS installer around both. Run on Windows with Node 22+, Rust and npm:
//   node app/src-tauri/scripts/build-windows.mjs            the installer (Surfers_<version>_x64-setup.exe)
//   node app/src-tauri/scripts/build-windows.mjs stage      only stage the server and Node (what cargo needs to compile)
// Extra arguments go to `tauri build` (the release adds its signing settings that way).
// A Mac builds with `make app` instead; this file has no part in that.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tauriDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.resolve(tauriDir, '..');
const root = path.resolve(app, '..');
const sidecar = path.join(app, '.sidecar');
const [mode, ...extra] = process.argv[2] === 'stage' ? ['stage'] : ['build', ...process.argv.slice(2)];

/** npm and npx are .cmd files on Windows, which only start through a shell. */
const run = (cmd, args, cwd) => {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
};

// The Node version the Mac app ships too: one number, kept in the Makefile.
const nodeVersion = fs.readFileSync(path.join(root, 'Makefile'), 'utf8').match(/^NODE_VERSION := (\S+)/m)?.[1];
if (!nodeVersion) throw new Error('No NODE_VERSION in the Makefile');
const arch = process.env.SURFERS_WIN_ARCH || 'x64';

/** node.exe from nodejs.org, checked against the SHA-256 list it publishes. Kept between builds. */
async function fetchNode() {
  const out = path.join(tauriDir, 'binaries', 'node.exe');
  const stamp = out + '.version';
  const want = `${nodeVersion} ${arch}`;
  if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === want) return;
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const name = `win-${arch}/node.exe`;
  console.log(`Downloading Node ${nodeVersion} for Windows ${arch} (checked against nodejs.org's SHASUMS256.txt)`);
  const get = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const [exe, sums] = await Promise.all([get(`${base}/${name}`), get(`${base}/SHASUMS256.txt`)]);
  const line = sums.toString('utf8').split('\n').find((l) => l.trim().endsWith(' ' + name));
  const sha = crypto.createHash('sha256').update(exe).digest('hex');
  if (!line || line.split(/\s+/)[0] !== sha) throw new Error(`Checksum did not match for ${name}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, exe);
  fs.writeFileSync(stamp, want);
}

/** The server as it ships inside the app, the same as the Makefile's `sidecar` target. */
function stageSidecar() {
  if (!fs.existsSync(path.join(app, 'node_modules'))) run('npm', ['ci', '--no-audit', '--no-fund'], app);
  run('npm', ['run', 'build'], app);
  const lock = fs.readFileSync(path.join(app, 'package-lock.json'));
  const installed = path.join(sidecar, 'node_modules', '.installed');
  // Production packages are reinstalled only when the lock file changed; the built files are copied every time.
  const fresh = fs.existsSync(installed) && fs.readFileSync(installed).equals(lock);
  if (!fresh) fs.rmSync(sidecar, { recursive: true, force: true });
  fs.mkdirSync(sidecar, { recursive: true });
  for (const name of fs.readdirSync(sidecar)) if (name !== 'node_modules') fs.rmSync(path.join(sidecar, name), { recursive: true, force: true });
  fs.cpSync(path.join(app, 'dist'), sidecar, { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(app, f), path.join(sidecar, f));
  if (!fresh) {
    run('npm', ['ci', '--omit=dev', '--no-bin-links', '--ignore-scripts', '--no-audit', '--no-fund'], sidecar);
    fs.writeFileSync(installed, lock);
  }
  // Claude Code (300 MB) is left out: the app uses yours, or downloads it when you connect Claude with a key.
  const sdk = path.join(sidecar, 'node_modules', '@anthropic-ai');
  for (const name of fs.existsSync(sdk) ? fs.readdirSync(sdk) : []) if (/^claude-agent-sdk-.+/.test(name)) fs.rmSync(path.join(sdk, name), { recursive: true, force: true });
}

stageSidecar();
await fetchNode();
if (mode === 'build') {
  // The CLI's version follows the tauri crate's major version; npx fetches its ready-made program.
  run('npx', ['--yes', '@tauri-apps/cli@2.13.0', 'build', '--bundles', 'nsis', ...extra], tauriDir);
  const out = path.join(process.env.CARGO_TARGET_DIR || path.join(tauriDir, 'target'), 'release', 'bundle', 'nsis');
  const made = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith('.exe')) : [];
  if (!made.length) throw new Error(`No installer in ${out}`);
  for (const f of made) console.log(`Installer: ${path.join(out, f)} (${Math.round(fs.statSync(path.join(out, f)).size / 1024 / 1024)} MB)`);
}
