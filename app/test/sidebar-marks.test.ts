// Pin to top, Mark as unread, Mute and the notification choices in Settings, through the app's own routes.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

describe('marks on sidebar rows', () => {
  let tmp: string;
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('pins, mutes and marks a crew member and a group unread, and opening clears the unread mark', { timeout: 20_000 }, async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-marks-'));
    const app = await startApp({ dataDir: tmp, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(tmp), token: 'tok', noMcpCheck: true, away: async () => false, relayUrl: 'http://127.0.0.1:9' });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    try {
      const p = await api('POST', '/api/projects', { name: 'Books' });
      const g = await api('POST', '/api/groups', { name: 'Launch', members: [p.id] });
      const crew = async () => (await api('GET', '/api/state')).projects.find((x: any) => x.id === p.id);
      const group = async () => (await api('GET', '/api/state')).groups.find((x: any) => x.id === g.id);

      await api('PATCH', `/api/projects/${p.id}`, { pinned: true, muted: true });
      const pinnedAt = (await crew()).pinnedAt;
      expect(pinnedAt).toBeGreaterThan(0);
      expect((await crew()).muted).toBe(true);
      // Pinning again keeps its place among the pinned.
      await api('PATCH', `/api/projects/${p.id}`, { pinned: true });
      expect((await crew()).pinnedAt).toBe(pinnedAt);
      await api('PATCH', `/api/projects/${p.id}`, { pinned: false, muted: false });
      expect((await crew()).pinnedAt).toBeUndefined();
      expect((await crew()).muted).toBeUndefined();

      await api('POST', `/api/projects/${p.id}/unread`);
      expect((await crew()).unread).toBe(true);
      await api('POST', `/api/projects/${p.id}/seen`);
      expect((await crew()).unread).toBeUndefined();

      await api('PATCH', `/api/groups/${g.id}`, { pinned: true });
      await api('POST', `/api/groups/${g.id}/unread`);
      expect((await group()).pinnedAt).toBeGreaterThan(0);
      expect((await group()).unread).toBe(true);
      await api('POST', `/api/groups/${g.id}/seen`);
      expect((await group()).unread).toBeUndefined();

      await api('PATCH', '/api/settings', { notify: { ready: false } });
      await api('PATCH', '/api/settings', { notify: { done: false, needs: 'yes' } });
      expect((await api('GET', '/api/state')).settings.notify).toEqual({ ready: false, done: false });
    } finally {
      await app.close();
    }
  });
});
