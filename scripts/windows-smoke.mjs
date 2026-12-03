// Installs the Windows app the way a person does and checks that it really starts: the window leaves the loading
// page, lands on the local server's page and draws the app. Run on Windows after the installer is built:
//   node scripts/windows-smoke.mjs <Surfers_…_x64-setup.exe> [folder for screenshots and logs]
// It drives the app's own web view (WebView2) through its DevTools port, so what it sees is what you would see.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [installer, outDir = path.join(os.tmpdir(), 'surfers-smoke')] = process.argv.slice(2);
if (!installer || !fs.existsSync(installer)) throw new Error('Pass the installer: node scripts/windows-smoke.mjs <setup.exe>');
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const local = process.env.LOCALAPPDATA;

// NSIS: /S installs without questions, for this user, into %LOCALAPPDATA%\Surfers.
console.log(`Installing ${path.basename(installer)}`);
execFileSync(installer, ['/S'], { stdio: 'inherit' });
const home = path.join(local, 'Surfers');
const exe = fs.readdirSync(home).find((f) => /\.exe$/i.test(f) && !/uninstall/i.test(f));
if (!exe) throw new Error(`No program in ${home}: ${fs.readdirSync(home).join(', ')}`);
console.log(`Installed: ${fs.readdirSync(home).join(', ')}`);

/** Ends every copy of the app that is running, with what it started, and forgets the logs so far. */
async function clean() {
  try {
    execFileSync('taskkill', ['/im', exe, '/T', '/F'], { stdio: 'pipe' });
    console.log('(a copy of the app was running; stopped it)');
  } catch { /* none running */ }
  await sleep(1500);
  for (const dir of fs.readdirSync(local).filter((d) => /heysurfers/i.test(d))) fs.rmSync(path.join(local, dir, 'logs'), { recursive: true, force: true });
}

/** One DevTools connection to a page: send(method, params) and the events it reports. */
async function devtools(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools refused the connection')); });
  let id = 0;
  const waiting = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg.result ?? msg.error); waiting.delete(msg.id); } else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  return { send, events, close: () => ws.close() };
}

async function pages(port) {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((p) => p.type === 'page');
  } catch {
    return [];
  }
}

/** Starts the app with its own data folder, waits for it to draw, and says what it saw. */
async function run(name, env) {
  await clean();
  const debugPort = 9333 + Math.floor(Math.random() * 500);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-smoke-data-'));
  const app = spawn(path.join(home, exe), [], {
    env: { ...process.env, SURFERS_DATA_DIR: data, SURFERS_PORT: String(4400 + Math.floor(Math.random() * 500)), SURFERS_WEBVIEW_ARGS: `--remote-debugging-port=${debugPort}`, ...env },
    stdio: 'ignore',
  });
  const seen = { name, urls: [], errors: [], text: '', drawn: false };
  app.on('exit', (code) => (seen.exit = code));
  try {
    const until = Date.now() + 90_000;
    let page;
    let tools;
    while (Date.now() < until && !seen.drawn && seen.exit === undefined) {
      await sleep(1000);
      const now = (await pages(debugPort))[0];
      if (!now) continue;
      if (seen.urls.at(-1) !== now.url) seen.urls.push(now.url);
      if (!tools || page.id !== now.id) {
        tools?.close();
        page = now;
        tools = await devtools(now.webSocketDebuggerUrl);
        await tools.send('Runtime.enable');
        await tools.send('Log.enable');
      }
      const r = await tools.send('Runtime.evaluate', { expression: `JSON.stringify({ url: location.href, kids: document.getElementById('root')?.childElementCount ?? -1, text: document.body.innerText.slice(0, 400) })`, returnByValue: true });
      const at = JSON.parse(r?.result?.value || '{}');
      seen.text = at.text || '';
      // On the server's page (not the shell's loading page) with the app drawn into #root.
      seen.drawn = /^http:\/\/127\.0\.0\.1:\d+\//.test(at.url || '') && at.kids > 0 && seen.text.trim().length > 0;
      // The shell's own "could not start" page: no point waiting longer.
      if (/[?&]error=/.test(at.url || '')) break;
    }
    if (tools) {
      await sleep(1500);
      for (const e of tools.events) {
        if (e.method === 'Runtime.exceptionThrown') seen.errors.push(e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
        if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') seen.errors.push(`${e.params.entry.text} ${e.params.entry.url || ''}`);
        if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') seen.errors.push(e.params.args.map((a) => a.value ?? a.description).join(' '));
      }
      const shot = await tools.send('Page.captureScreenshot', { format: 'png' });
      if (shot?.data) fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(shot.data, 'base64'));
      const html = await tools.send('Runtime.evaluate', { expression: 'document.documentElement.outerHTML.slice(0, 3000)', returnByValue: true });
      if (!seen.drawn) seen.html = html?.result?.value;
      tools.close();
    }
  } finally {
    // Quitting from here on is our doing, not the app's.
    app.removeAllListeners('exit');
    try { execFileSync('taskkill', ['/pid', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
    await sleep(1500);
  }
  return seen;
}

/** The server's own log, which the shell keeps under the app's name. */
function logs() {
  const out = [];
  for (const dir of fs.readdirSync(local).filter((d) => /heysurfers/i.test(d))) {
    const folder = path.join(local, dir, 'logs');
    for (const f of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      const text = fs.readFileSync(path.join(folder, f), 'utf8');
      fs.writeFileSync(path.join(outDir, f), text);
      out.push(`--- ${path.join(folder, f)}\n${text.split('\n').slice(-60).join('\n')}`);
    }
  }
  return out.join('\n');
}

let failed = false;
// As installed (asks you to sign in), then on the stand-in engine (straight into the app).
for (const [name, env] of [['as-installed', {}], ['demo', { SURFERS_ENGINE: 'fake' }]]) {
  const seen = await run(name, env);
  console.log(`\n== ${name}: ${seen.drawn ? 'the app drew' : 'THE APP DID NOT DRAW'}`);
  console.log(`pages: ${seen.urls.map((u) => u.replace(/[?&]t=[^&]+/, '?t=…')).join(' -> ') || '(the window never showed a page)'}`);
  console.log(`text: ${JSON.stringify(seen.text.slice(0, 200))}`);
  if (seen.exit !== undefined) console.log(`the app quit by itself, exit code ${seen.exit}`);
  if (seen.errors.length) console.log(`page errors:\n  ${[...new Set(seen.errors)].join('\n  ')}`);
  if (!seen.drawn) {
    failed = true;
    if (seen.html) console.log(`page source:\n${seen.html}`);
    console.log(logs());
  }
}
if (failed) process.exit(1);
console.log(`\nThe installed app starts and draws. Screenshots: ${outDir}`);
