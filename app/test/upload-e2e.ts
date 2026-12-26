// Copying a file into the sandbox and putting it into a web form's upload field, on a real Chromium,
// without Docker: a stand-in `docker` runs the sandbox's commands on a local X display.
// The sandbox's Downloads is /home/agent/Downloads, so this needs to be able to create that folder
// (Linux, as root or with it already there). Needs Xvfb, openbox, xdotool, scrot and Playwright's Chromium.
// Run: npx tsx test/upload-e2e.ts   (or make upload-e2e)
import './stand-in-apps.mjs';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Sandboxes } from '../src/server/sandboxes.js';
import { computerTools } from '../src/server/computer-tools.js';

const DOWNLOADS = '/home/agent/Downloads';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-upload-'));
const DISPLAY = ':' + (80 + Math.floor(Math.random() * 9));
const PORT = 9400 + Math.floor(Math.random() * 500);
const chrome = process.env.CHROME || createRequire(import.meta.url)('playwright').chromium.executablePath();
const kids: ChildProcess[] = [];
const bg = (cmd: string, args: string[]) => kids.push(spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, DISPLAY } }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A job application: the resume field is hidden behind a styled button, as many sites do. The page
// reads what it got, like a real upload widget would.
const form = (fields: string) => `<title>Apply</title><body style="font:16px sans-serif;padding:40px">
<h1>Apply for Designer</h1>${fields}<pre id="got"></pre>
<script>
for (const el of document.querySelectorAll('input[type=file]')) el.addEventListener('change', async () => {
  const f = el.files[0];
  document.getElementById('got').textContent += el.name + ': ' + f.name + ' ' + f.size + ' ' + JSON.stringify(await f.text()) + '\\n';
});
</script></body>`;
fs.writeFileSync(path.join(root, 'two.html'), form(`
<label>Resume <button onclick="document.getElementById('cv').click()">Choose file</button><input id="cv" name="resume" type="file" accept=".pdf" style="display:none"></label>
<p>Cover letter (optional) <input name="cover" type="file"></p>`));
fs.writeFileSync(path.join(root, 'none.html'), form('<p>No uploads here.</p>'));

const fake = path.join(root, 'docker');
fs.writeFileSync(fake, `#!/bin/sh
case "$1" in
  ps) echo '{"Names":"surfers-sbx-t1","State":"running","Labels":"surfers.sandbox=1,surfers.sandbox.id=t1,surfers.sandbox.name=Linux 1"}' ;;
  inspect) echo '{"9223/tcp":[{"HostPort":"${PORT}"}]}' ;;
  exec) while [ "$1" != "surfers-sbx-t1" ]; do shift; done; shift; DISPLAY=${DISPLAY} exec "$@" ;;
esac
`);
fs.chmodSync(fake, 0o755);

async function pageText(id: string): Promise<string> {
  const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const { default: WebSocket } = await import('ws');
  const ws = new WebSocket(list.find((t) => t.type === 'page' && t.url.endsWith('two.html'))!.webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression: `document.getElementById(${JSON.stringify(id)}).textContent` } }));
  const msg = await new Promise<string>((r) => ws.once('message', (d) => r(String(d))));
  ws.close();
  return JSON.parse(msg).result.result.value;
}

async function main() {
  try {
    fs.mkdirSync(DOWNLOADS, { recursive: true });
  } catch {
    console.log(`Skipped: can't create ${DOWNLOADS} on this machine.`);
    return;
  }
  for (const f of fs.readdirSync(DOWNLOADS)) if (f.startsWith('ao-test-')) fs.rmSync(path.join(DOWNLOADS, f));

  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'ao-test-resume.pdf'), '%PDF-1.4 my resume');
  fs.writeFileSync(path.join(work, 'ao-test-cover.txt'), 'Dear team');

  bg('Xvfb', [DISPLAY, '-screen', '0', '1440x900x24', '-nolisten', 'tcp']);
  await wait(800);
  bg('openbox', []);
  bg(chrome, ['--no-sandbox', '--test-type', '--disable-dev-shm-usage', '--no-first-run', '--start-maximized', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(root, 'profile')}`, 'file://' + path.join(root, 'two.html')]);
  await wait(4000);

  const sbx = new Sandboxes(fake);
  const tool = computerTools({ label: 'Linux 1', act: (a) => sbx.act('t1', a) }, work, [work]).find((t) => t.name === 'computer_upload_file')!;
  const call = async (a: Record<string, unknown>) => {
    const r = await tool.run(a);
    const text = typeof r === 'string' ? r : r.text;
    console.log(`${JSON.stringify(a)}\n  -> ${text}${typeof r !== 'string' && r.image ? ' [screenshot]' : ''}`);
    return { text, image: typeof r === 'string' ? undefined : r.image };
  };

  // Two fields and no pick: it copies, then lists them.
  let r = await call({ path: 'ao-test-resume.pdf' });
  assert.match(r.text, /^Copied ao-test-resume\.pdf \(18 B\) into Downloads\. This page has 2 upload fields, so say which one with field:\n1\. "Resume Choose file", takes \.pdf\n2\. "Cover letter \(optional\)"/);
  assert.equal(fs.readFileSync(path.join(DOWNLOADS, 'ao-test-resume.pdf'), 'utf8'), '%PDF-1.4 my resume');

  // The hidden resume field gets the file, and the page's own change handler reads the bytes.
  // Trying again with the same file reuses the copy; a different file with the same name gets its own.
  r = await call({ path: 'ao-test-resume.pdf', field: 1 });
  assert.match(r.text, /^ao-test-resume\.pdf \(18 B\) is already in Downloads\. Put ao-test-resume\.pdf into upload field 1 \("Resume Choose file"\)/);
  assert.ok(r.image, 'screenshot after filling');
  if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'upload.jpg'), Buffer.from(r.image!, 'base64'));
  await wait(300);
  assert.equal(await pageText('got'), 'resume: ao-test-resume.pdf 18 "%PDF-1.4 my resume"\n');

  r = await call({ path: 'ao-test-cover.txt', field: 2 });
  await wait(300);
  assert.match(await pageText('got'), /cover: ao-test-cover\.txt 9 "Dear team"\n$/);

  r = await call({ path: 'ao-test-cover.txt', field: 5 });
  assert.match(r.text, /^ao-test-cover\.txt \(9 B\) is already in Downloads\. But it could not go into the page: There is no upload field 5\. This page has:\n1\./);

  r = await call({ path: '../two.html' });
  assert.match(r.text, /^Failed: .*outside the folders you may read/);

  fs.writeFileSync(path.join(work, 'ao-test-cover.txt'), 'Dear hiring team');
  r = await call({ path: 'ao-test-cover.txt', copy_only: true });
  assert.match(r.text, /^Copied ao-test-cover \(2\)\.txt \(16 B\) into Downloads\. computer_open_file opens it/);

  // A page with no upload field: the file is still there, with how to pick it by hand.
  await sbx.act('t1', { action: 'key', keys: 'ctrl+l' });
  await sbx.act('t1', { action: 'type', text: 'file://' + path.join(root, 'none.html') + '\n' });
  await wait(1500);
  r = await call({ path: 'ao-test-cover.txt' });
  assert.match(r.text, /is already in Downloads\. This page has no upload field I can fill .* press ctrl\+l, type \/home\/agent\/Downloads\/ao-test-cover \(2\)\.txt and press Return/);

  console.log('\nUpload e2e passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const k of kids) k.kill();
    try {
      for (const f of fs.readdirSync(DOWNLOADS)) if (f.startsWith('ao-test-')) fs.rmSync(path.join(DOWNLOADS, f));
    } catch {}
    setTimeout(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }), 500);
  });
