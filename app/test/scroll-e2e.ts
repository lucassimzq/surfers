// Scrolling and finding text on a real Chromium, without Docker: a stand-in `docker` runs the
// sandbox's commands (xdotool, scrot) on a local X display, with Chromium's DevTools port open.
// Needs Xvfb, openbox, xdotool, scrot and Playwright's Chromium (or CHROME=/path/to/chrome).
// Run: npx tsx test/scroll-e2e.ts   (or make scroll-e2e)
import './stand-in-apps.mjs';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Sandboxes } from '../src/server/sandboxes.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-scroll-'));
const DISPLAY = ':' + (90 + Math.floor(Math.random() * 9));
const PORT = 9400 + Math.floor(Math.random() * 500);
const chrome = process.env.CHROME || createRequire(import.meta.url)('playwright').chromium.executablePath();
const kids: ChildProcess[] = [];
const bg = (cmd: string, args: string[]) => kids.push(spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, DISPLAY } }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A long page with a scrolling panel and a heading far down.
const rows = Array.from({ length: 300 }, (_, i) => `<p style="height:40px;margin:0">Row ${i}</p>`).join('');
const panel = Array.from({ length: 60 }, (_, i) => `<div style="height:30px">Panel line ${i}</div>`).join('');
fs.writeFileSync(path.join(root, 'page.html'), `<title>Long page</title><body style="margin:0;font:16px sans-serif">
<div id="panel" style="position:fixed;right:0;top:0;width:300px;height:300px;overflow:auto;background:#eee">${panel}</div>
${rows.replace('Row 200<', '<h2 style="margin:0">Pricing plans</h2>Row 200<')}
<div style="font-size:16px;line-height:40px">${'Filler words in one long paragraph. '.repeat(1500)} The refund policy is here. ${'More filler. '.repeat(500)}</div></body>`);

// Stand-in docker: one running sandbox "t1"; exec runs the command here, on our display.
const fake = path.join(root, 'docker');
fs.writeFileSync(fake, `#!/bin/sh
case "$1" in
  ps) echo '{"Names":"surfers-sbx-t1","State":"running","Labels":"surfers.sandbox=1,surfers.sandbox.id=t1,surfers.sandbox.name=Linux 1"}' ;;
  inspect) echo '{"9223/tcp":[{"HostPort":"${PORT}"}]}' ;;
  exec) while [ "$1" != "surfers-sbx-t1" ]; do shift; done; shift; DISPLAY=${DISPLAY} exec "$@" ;;
esac
`);
fs.chmodSync(fake, 0o755);

/** Where the selected words are, as a share of the visible height. */
async function centreOf(_text: string): Promise<number> {
  const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const { default: WebSocket } = await import('ws');
  const ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression: '(() => { const b = getSelection().getRangeAt(0).getBoundingClientRect(); return (b.top + b.height / 2) / innerHeight; })()' } }));
  const msg = await new Promise<string>((r) => ws.once('message', (d) => r(String(d))));
  ws.close();
  return JSON.parse(msg).result.result.value;
}

async function main() {
  bg('Xvfb', [DISPLAY, '-screen', '0', '1440x900x24', '-nolisten', 'tcp']);
  await wait(800);
  bg('openbox', []);
  bg(chrome, ['--no-sandbox', '--test-type', '--disable-dev-shm-usage', '--no-first-run', '--start-maximized', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(root, 'profile')}`, 'file://' + path.join(root, 'page.html')]);
  await wait(4000);

  const sbx = new Sandboxes(fake);
  const act = async (a: Parameters<Sandboxes['act']>[1]) => {
    const r = await sbx.act('t1', a);
    console.log(`${JSON.stringify(a)}\n  -> ${r.text}${r.image ? ` [screenshot ${Math.round(r.image.length / 1024)}KB]` : ''}`);
    return r;
  };

  let r = await act({ action: 'scroll', x: 500, y: 450, direction: 'down' });
  assert.match(r.text, /^Scrolled down half a screen \(\d+px of \d+px visible\)\. The page is now \d+% of the way down, more below\.$/);
  assert.ok(r.image, 'screenshot after scrolling');
  const half = Number(r.text.match(/\((\d+)px/)![1]);
  const viewH = Number(r.text.match(/of (\d+)px/)![1]);
  assert.ok(half > viewH * 0.3 && half < viewH * 0.7, `half a screen moved ${half}px of ${viewH}`);

  r = await act({ action: 'scroll', x: 500, y: 450, direction: 'down', distance: 'screen' });
  const screen = Number(r.text.match(/\((\d+)px/)![1]);
  assert.ok(screen < viewH && screen > viewH * 0.6, `one screen moved ${screen}px, less than the ${viewH}px visible`);

  r = await act({ action: 'scroll', x: 500, y: 450, direction: 'up', distance: 'small' });
  assert.match(r.text, /^Scrolled up a little/);

  r = await act({ action: 'scroll', x: 1300, y: 150, direction: 'down', distance: 'small' });
  assert.match(r.text, /A panel inside the page \(not the page itself\)/);

  for (let i = 0; i < 3; i++) r = await act({ action: 'scroll', x: 500, y: 450, direction: 'up', distance: 'screen' });
  assert.match(r.text, /did not move\. It is already at the top\.|is now at the top/);

  r = await act({ action: 'find_text', text: 'pricing PLANS' });
  if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'find-text.jpg'), Buffer.from(r.image!, 'base64'));
  assert.match(r.text, /^Found "pricing PLANS" and scrolled it to the middle of the screen, selected\. The page is now \d+% of the way down/);

  // The words sit deep inside one tall paragraph: they still land on screen, not just the paragraph's top.
  r = await act({ action: 'find_text', text: 'refund policy' });
  const box = await centreOf('refund policy');
  assert.ok(box > 0.2 && box < 0.8, 'the words are in the middle of the screen, at ' + box.toFixed(2));

  r = await act({ action: 'find_text', text: 'Row 1', occurrence: 2 });
  assert.match(r.text, /Showing match 2 of \d+; ask for occurrence 3 to see the next/);

  r = await act({ action: 'find_text', text: 'no such words here' });
  assert.match(r.text, /^No visible "no such words here"/);

  // Older app versions over the peer API still send wheel clicks.
  r = await act({ action: 'scroll', x: 500, y: 450, direction: 'down', amount: 2 } as never);
  assert.match(r.text, /^Scrolled down 2 wheel clicks \(\d+px/);

  console.log('\nScroll e2e passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const k of kids) k.kill();
    setTimeout(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }), 500);
  });
