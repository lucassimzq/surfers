/**
 * Grafana from the gallery, for any Grafana: Cloud or your own (localhost, a company host, a Tailscale address).
 * Grafana's hosted server (mcp.grafana.com) only signs in to Grafana Cloud stacks, so the form runs Grafana's
 * official mcp-grafana on this Mac instead, with your URL and a service account token (or a username and
 * password) in its environment. The app downloads Grafana's release build once, checks it against the sha256
 * Grafana publishes for it, and keeps it in its own folder. Nothing to install.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isWin, RM_TREE, tarProgram, MAC, renameOver } from './platform.js';

export const GRAFANA_MCP_VERSION = '2.3.0';
/** From mcp-grafana_<version>_checksums.txt on Grafana's GitHub release. */
const BUILDS: Record<string, { asset: string; sha256: string }> = {
  'darwin-arm64': { asset: 'mcp-grafana_Darwin_arm64.tar.gz', sha256: 'f62f4ab218c1778b5e34aa6bd135c8e28be95571c3404c959844bc310100e584' },
  'darwin-x64': { asset: 'mcp-grafana_Darwin_x86_64.tar.gz', sha256: '544d082c37e3c43154951131119a75a73a700faf2a4244fbc7a129d4a689aeb1' },
  // Windows builds come as a .zip with mcp-grafana.exe inside.
  'win32-arm64': { asset: 'mcp-grafana_Windows_arm64.zip', sha256: 'ae003c1fe75b707d4a53d4ddbb3cc0593747c22db4b27332e3d6c7a463fcc492' },
  'win32-x64': { asset: 'mcp-grafana_Windows_x86_64.zip', sha256: '13049249ff4e5251ee60ba38ea47e6aba96c20939fbf133915b482a93827edfe' },
};

/** The program's file name inside the download and in the app's folder. */
const PROGRAM = isWin ? 'mcp-grafana.exe' : 'mcp-grafana';

export function grafanaBuildUrl(arch: string = process.arch, platform: string = process.platform): { url: string; sha256: string } | undefined {
  const b = BUILDS[`${platform}-${arch}`];
  return b && { url: `https://github.com/grafana/mcp-grafana/releases/download/v${GRAFANA_MCP_VERSION}/${b.asset}`, sha256: b.sha256 };
}

export interface GrafanaInput {
  url?: unknown;
  token?: unknown;
  username?: unknown;
  password?: unknown;
  orgId?: unknown;
}

export interface GrafanaSettings {
  url: string;
  auth: { token: string } | { username: string; password: string };
  orgId?: string;
}

/** Grafana's address as typed, tidied. Any http(s) address works: self-hosted Grafana is often plain http on a private network. */
export function grafanaUrl(typed: unknown): string {
  const raw = String(typed ?? '').trim();
  if (!raw) throw new Error("Type your Grafana's address");
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    throw new Error('That isn’t a web address. Paste the one you open Grafana at, like https://grafana.example.com');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Use an http:// or https:// address');
  u.hash = '';
  u.search = '';
  return u.toString().replace(/\/+$/, '');
}

/** The host alone, to show which Grafana an account is. Never a name or password typed into the address. */
export function grafanaHost(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/** Grafana's own read-only mode: its server leaves out every tool that creates, updates or deletes. */
export const GRAFANA_READ_ONLY = '--disable-write';

/** Checks the form. */
export function grafanaSettings(input: GrafanaInput): GrafanaSettings {
  const url = grafanaUrl(input.url);
  const token = String(input.token ?? '').trim();
  const username = String(input.username ?? '').trim();
  const password = String(input.password ?? '');
  const orgId = String(input.orgId ?? '').trim();
  if (orgId && !/^\d+$/.test(orgId)) throw new Error('The organization ID is a number, like 1');
  let auth: GrafanaSettings['auth'];
  if (token) auth = { token };
  else if (username && password) auth = { username, password };
  else if (username || password) throw new Error('Type both the username and the password');
  else throw new Error('Paste a service account token, or use a username and password');
  return { url, auth, ...(orgId ? { orgId } : {}) };
}

/** mcp-grafana's environment for these settings. */
export function grafanaEnv(s: GrafanaSettings): Record<string, string> {
  return {
    GRAFANA_URL: s.url,
    ...('token' in s.auth ? { GRAFANA_SERVICE_ACCOUNT_TOKEN: s.auth.token } : { GRAFANA_USERNAME: s.auth.username, GRAFANA_PASSWORD: s.auth.password }),
    ...(s.orgId ? { GRAFANA_ORG_ID: s.orgId } : {}),
  };
}

/**
 * Asks Grafana itself whether the address and sign-in work, so a typo fails here with a plain reason instead of
 * as a server that never connects. Never includes the token or password in the message.
 */
export async function checkGrafana(s: GrafanaSettings, fetchFn: typeof fetch = fetch): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'token' in s.auth ? 'Bearer ' + s.auth.token : 'Basic ' + Buffer.from(`${s.auth.username}:${s.auth.password}`).toString('base64'),
    ...(s.orgId ? { 'X-Grafana-Org-Id': s.orgId } : {}),
  };
  const host = new URL(s.url).host;
  let res: Response;
  try {
    res = await fetchFn(s.url + '/api/search?limit=1', { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    const msg = String((e as Error)?.message || e) + ' ' + String((e as { cause?: { code?: string; message?: string } })?.cause?.code || (e as { cause?: Error })?.cause?.message || '');
    if (/CERT|certificate|self.signed/i.test(msg)) throw new Error(`${host}'s certificate isn't trusted by this ${MAC}`);
    if (/timeout|aborted/i.test(msg)) throw new Error(`${host} didn't answer in 15 seconds. Is this ${MAC} on the same network (or Tailscale)?`);
    throw new Error(`Couldn't reach ${host}. Check the address, and that this ${MAC} can open it.`);
  }
  if (res.status === 401) throw new Error('token' in s.auth ? 'Grafana didn’t accept the token' : 'Grafana didn’t accept the username or password');
  if (res.status === 403) throw new Error('Signed in, but this account can’t read dashboards. Give the service account the Viewer role or higher.');
  if (res.status >= 300 && res.status < 400) throw new Error(`${host} sent the request somewhere else. Paste the address Grafana itself is at.`);
  if (res.status === 404 || !/json/i.test(res.headers.get('content-type') || '')) throw new Error(`${host} answered, but it doesn’t look like Grafana`);
  if (!res.ok) throw new Error(`Grafana answered with error ${res.status}`);
}

export type Downloader = (url: string) => Promise<Buffer>;

const download: Downloader = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
};

function untar(file: string, dir: string): Promise<void> {
  // Windows' own tar reads .zip files too; -xf works out which kind it got.
  return new Promise((resolve, reject) => execFile(tarProgram(), ['-xf', file, '-C', dir, PROGRAM], { timeout: 60_000, windowsHide: true }, (e) => (e ? reject(e) : resolve())));
}

/** Gets Grafana's server once into the app's folder and returns its path. Calls at the same time share one download. */
export class GrafanaProgram {
  private pending?: Promise<string>;
  constructor(
    private root: string,
    private get: Downloader = download,
    private build = grafanaBuildUrl(),
  ) {}

  get file() {
    return path.join(this.root, 'mcp-grafana', GRAFANA_MCP_VERSION, PROGRAM);
  }

  ensure(): Promise<string> {
    if (fs.existsSync(this.file)) return Promise.resolve(this.file);
    return (this.pending ||= this.install().finally(() => (this.pending = undefined)));
  }

  private async install(): Promise<string> {
    const build = this.build;
    if (!build) throw new Error(`Grafana’s server has no build for this ${MAC}`);
    let data: Buffer;
    try {
      data = await this.get(build.url);
    } catch {
      throw new Error("Couldn't download Grafana's server from GitHub. Check your internet connection and try again.");
    }
    if (crypto.createHash('sha256').update(data).digest('hex') !== build.sha256) throw new Error("Grafana's server didn't match Grafana's published checksum, so it wasn't used");
    const dir = path.dirname(this.file);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const tmp = fs.mkdtempSync(path.join(path.dirname(dir), '.dl-'));
    try {
      const tgz = path.join(tmp, 'build.tar.gz');
      fs.writeFileSync(tgz, data);
      await untar(tgz, tmp);
      fs.chmodSync(path.join(tmp, PROGRAM), 0o755);
      fs.mkdirSync(dir, { recursive: true });
      renameOver(path.join(tmp, PROGRAM), this.file);
    } finally {
      fs.rmSync(tmp, RM_TREE);
    }
    return this.file;
  }
}
