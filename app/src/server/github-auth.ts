import { type ChildProcess } from 'node:child_process';
import type { GitHubDeviceState } from '../shared/types.js';
import { NO_GH, ghPath } from './gh-cli.js';
import { isWin, spawnProgram } from './platform.js';

/**
 * "Sign in with GitHub" in Settings, Accounts signs in the GitHub CLI, not the app: the app has no GitHub sign-in of
 * its own and uses gh's for pull requests and the GitHub MCP server (see gh-cli.ts). It runs
 * `gh auth login --web`, which prints a one-time code (and copies it), then waits while you enter it on
 * github.com/login/device. Without a terminal gh asks nothing else, so no input is needed.
 */

export type DeviceState = GitHubDeviceState;

export interface GitHubSignIn {
  start(): Promise<DeviceState>;
  state(): DeviceState;
  cancel(): void;
}

/** Starts gh: tests pass a stand-in. */
export type GhSpawn = (bin: string, args: string[]) => ChildProcess;

const LOGIN_ARGS = ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https', '--skip-ssh-key'];
/** How long a code lasts on GitHub's side. */
const CODE_LIFE = 15 * 60_000;

export class GhSignIn implements GitHubSignIn {
  private st: DeviceState = { status: 'idle' };
  private child: ChildProcess | null = null;

  constructor(
    private onDone: () => Promise<string | undefined>,
    private bin: () => string | undefined = ghPath,
    private run: GhSpawn = (b, a) => spawnProgram(b, a, { env: { ...process.env, GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', BROWSER: isWin ? 'cmd /c rem' : 'true' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
  ) {}

  state() {
    return this.st;
  }

  cancel() {
    const c = this.child;
    this.child = null;
    c?.kill();
    this.st = { status: 'idle' };
  }

  start(): Promise<DeviceState> {
    this.cancel();
    const bin = this.bin();
    if (!bin) return Promise.reject(new Error(NO_GH));
    const child = this.run(bin, LOGIN_ARGS);
    this.child = child;
    let out = '';
    return new Promise((resolve) => {
      let told = false;
      const tell = () => {
        if (!told) (told = true), resolve(this.st);
      };
      const read = (s: Buffer | string) => {
        out += String(s);
        const code = out.match(/code(?:[^:\n]*?)[:(]\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i);
        const url = out.match(/https:\/\/github\.com\/login\/device\S*/);
        if (code && url && this.child === child && this.st.status === 'idle') {
          this.st = { status: 'waiting', userCode: code[1], verificationUri: url[0], expiresAt: Date.now() + CODE_LIFE };
          tell();
        }
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('error', (e) => {
        if (this.child !== child) return;
        this.child = null;
        this.st = { status: 'error', error: e.message };
        tell();
      });
      child.on('close', async (code) => {
        if (this.child !== child) return tell(); // cancelled
        this.child = null;
        if (code === 0) {
          const login = await this.onDone().catch(() => undefined);
          this.st = login ? { status: 'done', login } : { status: 'error', error: 'gh signed in, but GitHub did not say who you are. Try again.' };
        } else {
          const last = out.trim().split(/\r?\n/).pop() || '';
          this.st = { status: 'error', error: /expired/i.test(out) ? 'The code expired. Start again.' : last.replace(/^[!X✗]\s*/, '') || 'Sign-in did not finish.' };
        }
        tell();
      });
    });
  }
}

/** For SURFERS_ENGINE=fake: a sign-in that finishes by itself after a few seconds, without running gh. */
export class FakeGitHubSignIn implements GitHubSignIn {
  private st: DeviceState = { status: 'idle' };
  private timer: NodeJS.Timeout | null = null;
  /** Who the fake is signed in as, once done. */
  login?: string;
  constructor(private delay = 2500) {}
  state() {
    return this.st;
  }
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.st = { status: 'idle' };
  }
  async start() {
    this.cancel();
    this.st = { status: 'waiting', userCode: 'DEMO-1234', verificationUri: 'https://github.com/login/device', expiresAt: Date.now() + 900_000 };
    this.timer = setTimeout(() => {
      this.login = 'demo-user';
      this.st = { status: 'done', login: this.login };
    }, this.delay);
    return this.st;
  }
}
