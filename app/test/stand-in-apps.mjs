// Browser tests start the real server, which would open pages, Finder or Terminal on the computer they run on. Importing
// this (test-port.mjs does) puts stand-ins for those programs first on the PATH the server gets: nothing opens, and the
// test fails at the end with what it tried to open. The tests' own browsers are started by full path, not through these.
// Import it before the server's env is made. Windows finds explorer.exe without the PATH, so it isn't covered there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'win32') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-no-apps-'));
  const log = path.join(dir, 'tried');
  for (const name of ['open', 'xdg-open', 'osascript', 'code']) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${log}'\nexit 1\n`, { mode: 0o755 });
  }
  process.env.PATH = dir + path.delimiter + (process.env.PATH || '');
  process.on('exit', () => {
    const tried = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '';
    fs.rmSync(dir, { recursive: true, force: true });
    if (!tried) return;
    console.error(`Error: this test tried to open a real app. Fake the route that opens it (page.route).\n${tried}`);
    process.exitCode = process.exitCode || 1;
  });
}
