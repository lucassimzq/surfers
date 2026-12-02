// The real relay on this computer (`make relay-dev`, localhost:8787), the Mac app, and a script that acts as the
// iPhone with the same sealing: sign in, make a project from the phone, get the change event, remove the phone.
// Run: make relay-dev (in another terminal), then make relay-e2e. Screenshots go to $SHOTS when set.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const APP = path.resolve('.');
const req = createRequire(APP + '/package.json');
const WebSocket = req('ws');
const { chromium } = req('playwright');
const rc = await import(APP + '/dist/server/relay-crypto.js');
const RELAY = 'http://127.0.0.1:8787';
const SHOTS = process.env.SHOTS;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-e2e-'));
const child = spawn('node', ['dist/server/main.js'], { cwd: APP, env: { ...process.env, HOME: home, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: home + '/data', SURFERS_PORT: '4620', SURFERS_TOKEN: 'tok', SURFERS_FILE_SECRETS: '1', SURFERS_RELAY_URL: RELAY }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const api = async (m, p, b) => { const r = await fetch('http://127.0.0.1:4620' + p, { method: m, headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const until = async (f, ms = 15000) => { const e = Date.now() + ms; for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > e) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 200)); } };
const browser = await chromium.launch();
const shot = async (name, page) => SHOTS && page.screenshot({ path: path.join(SHOTS, name + '.png') });
const pages = {};
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:4620/?t=tok');
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices' }).click();
  await page.locator('[data-devices="signed-out"]').waitFor();
  pages[scheme] = page;
  await shot('devices-1-signed-out' + (scheme === 'dark' ? '-dark' : ''), page);
  // Devices only points to Accounts; signing in starts there, in "Your Surfers account".
  await page.getByRole('button', { name: 'Go to Accounts' }).click();
  await page.locator('[data-account-state="signed-out"]').waitFor();
  await shot('accounts-1-signed-out' + (scheme === 'dark' ? '-dark' : ''), page);
}
const devices = async (page) => {
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices' }).click();
  await page.locator('[data-devices="signed-in"]').waitFor();
};
try {
  // 1. Mac: Continue with Google -> "Finish in your browser".
  await pages.light.locator('[data-sign-in-open]').click();
  await pages.light.locator('[data-google-sign-in]').click();
  await pages.light.locator('[data-account-state="signing-in"]').waitFor();
  await pages.dark.locator('[data-account-state="signing-in"]').waitFor();
  await shot('accounts-2-signing-in', pages.light);
  await shot('accounts-2-signing-in-dark', pages.dark);
  const { signingIn } = await api('GET', '/api/relay');
  console.log('sign-in url:', signingIn.url);
  // 2. The person finishes in the browser (test sign-in stands in for Google).
  const page = await (await fetch(signingIn.url + '&email=lucas@example.com')).text();
  console.log('browser page says signed in:', /signed in/.test(page));
  const v = await until(async () => { const x = await api('GET', '/api/relay'); return x.connected && x; });
  console.log('Mac signed in:', v.account.email, 'devices:', v.devices.map((d) => d.name));
  for (const s of ['light', 'dark']) await pages[s].locator('[data-account-state="signed-in"]').waitFor();
  await shot('accounts-3-signed-in', pages.light);
  await shot('accounts-3-signed-in-dark', pages.dark);
  for (const s of ['light', 'dark']) await devices(pages[s]);

  // 3. iPhone signs in with the same account, straight in.
  const keys = rc.newKeyPair();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const st = await (await fetch(RELAY + '/v1/auth/start', { method: 'POST', body: JSON.stringify({ provider: 'test', challenge, returnTo: 'app' }) })).json();
  const back = await fetch(st.url + '&email=lucas@example.com', { redirect: 'manual' });
  console.log('iPhone redirect:', back.headers.get('location'));
  const fin = await (await fetch(RELAY + '/v1/auth/finish', { method: 'POST', body: JSON.stringify({ flow: st.flow, verifier, device: { name: 'Lucas’s iPhone', kind: 'iphone', publicKey: keys.publicKey } }) })).json();
  const me = await (await fetch(RELAY + '/v1/me', { headers: { authorization: 'Bearer ' + fin.token } })).json();
  const mac = me.devices.filter((d) => d.kind === 'mac').sort((a, b) => b.createdAt - a.createdAt)[0];
  const key = rc.sharedKey(keys, mac.publicKey);
  const ws = new WebSocket(RELAY.replace('http', 'ws') + '/v1/connect', { headers: { authorization: 'Bearer ' + fin.token } });
  const inbox = [];
  const parts = new rc.Parts();
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t !== 'msg') return inbox.push(m); const w = parts.add(m.id, m.data); if (w) inbox.push({ id: m.id, ...rc.open(key, w, mac.id, fin.device.id, m.id) }); });
  await new Promise((r) => ws.once('open', r));
  const next = (f) => until(async () => { const i = inbox.findIndex(f); return i >= 0 && inbox.splice(i, 1)[0]; });
  let n = 0;
  const call = async (method, p, body) => { const id = 'r' + ++n; const sealed = rc.seal(key, { t: 'req', method, path: p, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? Buffer.from(JSON.stringify(body)).toString('base64') : null }, fin.device.id, mac.id, id); for (const part of rc.split(sealed)) ws.send(JSON.stringify({ t: 'send', to: mac.id, id, data: part })); const r = await next((m) => m.id === id && m.t === 'res'); return { status: r.status, json: JSON.parse(Buffer.from(r.body, 'base64').toString()) }; };
  const made = await call('POST', '/api/projects', { name: 'Made on the iPhone' });
  console.log('iPhone made a project through the relay:', made.status, made.json.name || made.json.id);
  console.log('event to iPhone:', (await next((m) => m.t === 'event')).what);
  const state = await call('GET', '/api/state');
  console.log('iPhone reads state:', state.status, state.json.projects.map((p) => p.name));
  console.log('iPhone tries a Mac-only route:', (await call('GET', '/api/relay')).status);
  await until(async () => (await api('GET', '/api/relay')).devices.some((d) => !d.me && d.online));
  for (const s of ['light', 'dark']) await pages[s].locator('[data-device="Lucas’s iPhone"]').getByText('Connected').waitFor();
  await shot('devices-3-signed-in', pages.light);
  await shot('devices-3-signed-in-dark', pages.dark);
  // 4. Remove the iPhone from the Mac: it's cut off at once.
  const closed = new Promise((r) => ws.on('close', (c) => r(c)));
  await pages.light.locator('[data-device="Lucas’s iPhone"]').getByRole('button', { name: 'Remove' }).click();
  await shot('devices-4-remove-confirm', pages.light);
  await pages.light.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  console.log('iPhone connection closed with', await closed);
  console.log('iPhone token now:', (await fetch(RELAY + '/v1/me', { headers: { authorization: 'Bearer ' + fin.token } })).status);
  console.log('E2E OK');
} finally {
  await browser.close();
  child.kill();
}
