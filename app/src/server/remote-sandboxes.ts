/**
 * Remote sandbox computers (BYO VPS and future Surfers Cloud), paired to your Surfers account
 * through the E2E-encrypted Relay room. Implements the same ComputerTarget contract as local Docker
 * sandboxes so every crew tool works identically across local and remote servers.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NodeFrame } from '../node/protocol.js';
import type { PairCodeView, SandboxActivity, SandboxActor, SandboxExecResult, SandboxView, SandboxViewport } from '../shared/types.js';
import type { RelayLink } from './relay-link.js';
import { VIEWPORTS, type ActionResult, type ComputerAction, type FileInfo } from './sandboxes.js';
import { HttpError } from './store.js';
import { cleanName } from './attachments.js';
import { markDownloaded } from './platform.js';

interface RemoteMeta {
  id: string;
  name?: string;
  shell?: boolean;
  viewport?: SandboxViewport;
}

interface RemoteMetaFile {
  remotes: RemoteMeta[];
}

export class RemoteSandboxes {
  private locks = new Map<string, Promise<unknown>>();
  private drivers = new Map<string, { current?: SandboxActor; queued: SandboxActor[] }>();
  onChange: () => void = () => {};

  constructor(private relay: RelayLink, private dataDir?: string) {}

  private metaFile() {
    return this.dataDir ? path.join(this.dataDir, 'remote-sandboxes.json') : '';
  }

  private loadMeta(): RemoteMetaFile {
    try {
      const j = JSON.parse(fs.readFileSync(this.metaFile(), 'utf8'));
      return { remotes: Array.isArray(j.remotes) ? j.remotes : [] };
    } catch {
      return { remotes: [] };
    }
  }

  private saveMeta(m: RemoteMetaFile) {
    if (!this.dataDir) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.metaFile(), JSON.stringify(m, null, 2));
  }

  activityOf(id: string): SandboxActivity | undefined {
    const d = this.drivers.get(id);
    if (!d || (!d.current && !d.queued.length)) return undefined;
    return { ...(d.current ? { current: d.current } : {}), queued: [...d.queued] };
  }

  /** Lists all paired and waiting remote computers from the Relay, merged with local display metadata. */
  list(): SandboxView[] {
    const meta = this.loadMeta().remotes;
    return this.relay.computerDevices().map((d) => {
      const m = meta.find((x) => x.id === d.id);
      const active = this.activityOf(d.id);
      return {
        id: d.id,
        name: m?.name || d.name,
        image: 'custom',
        imageName: d.osVersion || d.model || 'Remote VPS',
        location: 'remote',
        ...(d.place ? { place: d.place } : {}),
        ...(d.number ? { pairNumber: d.number } : {}),
        viewport: m?.viewport || '1440x900',
        shell: m?.shell ?? true,
        state: d.waiting ? 'waiting' : d.online ? 'running' : 'offline',
        ...(d.waiting ? { step: 'Waiting for approval' } : !d.online ? { step: 'Server is offline' } : {}),
        ...(active ? { active } : {}),
      } satisfies SandboxView;
    });
  }

  /** Mints a 10-minute single-use pairing code and returns copyable Docker and shell install commands. */
  async createPair(name?: string): Promise<PairCodeView> {
    const clean = name?.trim().slice(0, 60);
    const { code, expiresAt } = await this.relay.createPairCode(clean);
    const relayUrl = this.relay.relayUrl;
    const isDefaultRelay = relayUrl === 'https://relay.heysurfers.com';
    const relayArg = isDefaultRelay ? '' : ` --relay ${relayUrl}`;
    const envRelay = isDefaultRelay ? '' : ` -e SURFERS_RELAY_URL=${relayUrl}`;
    const nameArg = clean ? ` --name "${clean.replace(/"/g, '')}"` : '';
    const dockerCommand = `docker run -d --name surfers-node --restart unless-stopped --shm-size 1g -v surfers-node-data:/data${envRelay} ghcr.io/heysurfers/node:latest --pair ${code}`;
    const scriptCommand = `curl -fsSL https://heysurfers.com/node.sh | sh -s -- --pair ${code}${nameArg}${relayArg}`;
    return { code, expiresAt, relayUrl, dockerCommand, scriptCommand };
  }

  async allow(id: string) {
    await this.relay.answerDevice(id, true);
    this.onChange();
  }

  async deny(id: string) {
    await this.relay.answerDevice(id, false);
    this.onChange();
  }

  async configure(id: string, patch: { name?: string; shell?: boolean; viewport?: SandboxViewport }): Promise<SandboxView> {
    const cur = this.list().find((s) => s.id === id);
    if (!cur) throw new HttpError(404, 'No such remote server');
    const file = this.loadMeta();
    let entry = file.remotes.find((r) => r.id === id);
    if (!entry) {
      entry = { id };
      file.remotes.push(entry);
    }
    if (patch.name !== undefined) {
      const name = patch.name.replace(/[,=]/g, ' ').trim().slice(0, 40);
      if (!name) throw new HttpError(400, 'Give it a name');
      entry.name = name;
    }
    if (patch.shell !== undefined) entry.shell = !!patch.shell;
    if (patch.viewport !== undefined) {
      if (!VIEWPORTS.includes(patch.viewport)) throw new HttpError(400, 'Unknown viewport');
      entry.viewport = patch.viewport;
    }
    this.saveMeta(file);
    if (cur.state === 'running' && (patch.shell !== undefined || patch.viewport !== undefined)) {
      await this.relay.callDevice(id, { op: 'configure', ...(patch.shell !== undefined ? { shell: entry.shell } : {}), ...(patch.viewport ? { viewport: entry.viewport } : {}) }).catch(() => undefined);
    }
    this.onChange();
    return this.list().find((s) => s.id === id) || cur;
  }

  async remove(id: string) {
    await this.relay.removeDevice(id);
    const file = this.loadMeta();
    file.remotes = file.remotes.filter((r) => r.id !== id);
    this.saveMeta(file);
    this.onChange();
  }

  /** Serialised per remote server so overlapping crew never clobber each other's clicks. */
  act(id: string, action: ComputerAction, actor?: SandboxActor): Promise<ActionResult> {
    const slot = this.drivers.get(id) || { queued: [] as SandboxActor[] };
    this.drivers.set(id, slot);
    if (actor) {
      slot.queued.push(actor);
      this.onChange();
    }
    const prev = this.locks.get(id) || Promise.resolve();
    const runTask = prev.catch(() => undefined).then(async () => {
      if (actor) {
        const idx = slot.queued.indexOf(actor);
        if (idx >= 0) slot.queued.splice(idx, 1);
        slot.current = actor;
        this.onChange();
      }
      try {
        const s = this.list().find((x) => x.id === id);
        if (!s) throw new HttpError(404, 'Remote server is no longer connected.');
        if (s.state !== 'running') throw new HttpError(409, `${s.name} is ${s.state}. Make sure surfers-node is running on that server.`);
        return await this.relay.callDevice<ActionResult>(id, { op: 'act', action }, 90_000);
      } finally {
        if (actor && slot.current === actor) {
          slot.current = undefined;
          if (!slot.queued.length) this.drivers.delete(id);
          this.onChange();
        }
      }
    });
    const tail = runTask.then(() => undefined, () => undefined);
    this.locks.set(id, tail);
    void tail.finally(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return runTask;
  }

  async execShell(id: string, command: string, timeout?: number): Promise<SandboxExecResult> {
    const s = this.list().find((x) => x.id === id);
    if (!s) throw new HttpError(404, 'No such remote server');
    if (!s.shell) throw new HttpError(403, 'Shell access is turned off for this server.');
    return this.relay.callDevice<SandboxExecResult>(id, { op: 'exec', command, timeout }, Math.max(45_000, (timeout || 30_000) + 10_000));
  }

  async frame(id: string, quality = 55): Promise<NodeFrame> {
    return this.relay.callDevice<NodeFrame>(id, { op: 'frame', quality }, 15_000);
  }

  async files(id: string): Promise<FileInfo[]> {
    return this.relay.callDevice<FileInfo[]>(id, { op: 'files' }, 15_000);
  }

  async saveDownload(id: string, file: string): Promise<{ path: string }> {
    const clean = path.basename(String(file || ''));
    if (!clean || clean.startsWith('.')) throw new HttpError(400, 'Give a file name from Downloads');
    const r = await this.act(id, { action: 'read_file', name: clean });
    const dir = path.join(os.homedir(), 'Downloads');
    fs.mkdirSync(dir, { recursive: true });
    // The name on this computer: a Linux file name can hold characters Windows refuses or reads as something else.
    const here = cleanName(clean);
    let dest = path.join(dir, here);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, here.replace(/(\.[^.]*)?$/, ` (${n})$1`));
    fs.writeFileSync(dest, Buffer.from(r.file || '', 'base64'));
    await markDownloaded(dest);
    return { path: dest };
  }
}
