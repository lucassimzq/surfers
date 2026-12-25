/**
 * Sandbox computers: small Linux desktops with Chromium, each in its own Docker container.
 * Docker is the source of truth for what runs: a sandbox is a container with the `surfers.sandbox` label
 * (`ao.sandbox` on ones made before the rename, whose containers are renamed to surfers-sbx-<id> when first listed).
 * The app also remembers each sandbox it has seen (sandboxes.json), so when Docker or OrbStack is
 * closed, or a container was deleted outside the app, the sandbox still shows by name as Offline.
 * The screen is shared with noVNC inside the container and reached only through our own
 * proxy (see viewTicket), never straight from a web page.
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './store.js';
import { SandboxPage, describeFields, type ScrollDistance } from './sandbox-page.js';
import { Desktop, shotScript } from './desktop.js';
import { HELPER_LABEL, networkArgs, ownAddresses } from './sandbox-network.js';
import { installDirs, isWin, launchApart, markDownloaded, openConsole } from './platform.js';
import type { ExternalContainer, SandboxActivity, SandboxActor, SandboxExecResult, SandboxImage, SandboxStorageInfo, SandboxView, SandboxViewport, ToolState } from '../shared/types.js';

// fonts-noto-cjk: Chinese, Japanese and Korean. Without it Chromium shows empty boxes for them.
const PACKAGES = 'xvfb x11vnc novnc python3-websockify openbox tint2 xterm chromium mupdf xdg-utils xdotool scrot fonts-dejavu-core fonts-noto-cjk fonts-noto-color-emoji ca-certificates dbus-x11 socat procps';
const EXTRA: Record<SandboxImage, string> = {
  chromium: '',
  dev: ' nodejs npm python3 python3-pip python3-venv git curl jq ripgrep',
  custom: '',
  office: ' libreoffice-writer libreoffice-calc libreoffice-gtk3',
};
export const VIEWPORTS: readonly SandboxViewport[] = ['1440x900', '1920x1080', '390x844'];
const VALID_IMAGE_REF = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,199}$/;
const VALID_CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/**
 * Brings a sandbox's screen back, in order: the display (Xvfb :1), the desktop (openbox, tint2), the screen
 * server (x11vnc), then noVNC's websockify. Same flags as the first start. Prints what it restarted; when the
 * screen still isn't up it says why on stderr and exits 1. Chromium needs nothing: surfers-start's loop opens it
 * again once the display is there. The app runs it with docker exec, so older sandboxes heal without a rebuild,
 * and new ones run it every few seconds from surfers-start. Uses only what every sandbox has (xdotool, procps).
 */
export const KEEP_SCREEN_UP = `export DISPLAY=:1
up() { xdotool getdisplaygeometry >/dev/null 2>&1; }
# Into the container's own log (docker logs) when we may write there, so a display that dies says why.
out=/proc/1/fd/1; [ -w "$out" ] || out=/dev/null
fresh=
if ! up; then
  if pgrep -x Xvfb >/dev/null; then
    # Running but not answering: it may be starting, so wait a moment, then replace it.
    i=0; while ! up && [ $i -lt 20 ]; do sleep 0.1; i=$((i+1)); done
    up || { pkill -9 -x Xvfb; sleep 0.3; }
  fi
  if ! up; then
    # A lock left by an Xvfb that died, or by the run before a container restart, stops a new one from starting.
    rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
    setsid Xvfb :1 -screen 0 "\${SCREEN:-1440x900}x24" -nolisten tcp >>"$out" 2>&1 </dev/null &
    i=0; while ! up && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
    up || { echo "the display (Xvfb) would not start" >&2; exit 1; }
    echo "the display (Xvfb) had stopped, started it again"
    fresh=1
    # The screen server was showing the old display.
    pkill -x x11vnc && sleep 0.3
  fi
fi
# Chromium writes a 4 MB metrics file at every start and never collects them: a crash loop once left 363 GB.
# A plain file in place of each folder stops that (Chromium keeps its metrics in memory instead). A big pile is
# left alone, since deleting it is the owner's call; with the folder blocked, nothing adds to it.
for d in /home/agent/.chromium/BrowserMetrics /home/agent/.chromium/DeferredBrowserMetrics; do
  [ -d "$d" ] && [ "$(ls -A "$d" | wc -l)" -le 200 ] && rm -rf "$d" && : >"$d" && chown agent "$d"
done
# Chromium crash dumps, if it ever writes any.
find /home/agent/.config/chromium -path '*Crash Reports*' -type f -name '*.dmp' -delete 2>/dev/null
pgrep -x openbox >/dev/null || { setsid su agent -c 'DISPLAY=:1 openbox-session' >/dev/null 2>&1 </dev/null & echo "the desktop (openbox) had stopped, started it again"; }
pgrep -x tint2 >/dev/null || { setsid su agent -c 'DISPLAY=:1 tint2' >/dev/null 2>&1 </dev/null & echo "the task bar (tint2) had stopped, started it again"; }
pgrep -x x11vnc >/dev/null || { x11vnc -display :1 -forever -shared -rfbauth "$([ -f /etc/ao/vncpass ] && echo /etc/ao/vncpass || echo /etc/surfers/vncpass)" -rfbport 5900 -localhost -quiet -bg -o /tmp/x11vnc.log >/dev/null 2>&1; echo "the screen server (x11vnc) had stopped, started it again"; }
pgrep -f "websockify.*6080" >/dev/null || { websockify -D --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1; echo "websockify had stopped, started it again"; }
pgrep -x x11vnc >/dev/null || { echo "the screen server (x11vnc) would not start" >&2; exit 1; }
`;

/** What agents and the app say when the screen is gone and the heal didn't bring it back. */
export const SCREEN_STOPPED = "The sandbox screen stopped and couldn't be restarted";

/** scrot, xdotool and Chromium, when there is no display to talk to. */
export function displayGone(e: unknown): boolean {
  const x = (e || {}) as { message?: string; stderr?: string };
  return /can't open (x )?display|cannot open display|unable to open display|missing x server|failed creating new xdo/i.test(`${x.stderr || ''}\n${x.message || ''}`);
}

export interface ScreenHeal {
  ok: boolean;
  /** What it started again, in order. */
  restarted: string[];
  /** Why it isn't up, when it isn't. */
  error?: string;
}

/** Debian, because its Chromium is built for both Intel and Apple Silicon. */
export function dockerfile(image: SandboxImage, customBase?: string): string {
  if (image === 'custom' && customBase) {
    const base = customBase.trim();
    if (!VALID_IMAGE_REF.test(base)) throw new HttpError(400, 'Give a valid Docker image name (like ubuntu:24.04)');
    return `# syntax=docker/dockerfile:1
FROM ${base}
USER root
ENV DEBIAN_FRONTEND=noninteractive
RUN if command -v apt-get >/dev/null 2>&1; then \\
      apt-get update && apt-get install -y --no-install-recommends xvfb x11vnc novnc python3-websockify openbox tint2 xterm mupdf xdg-utils xdotool scrot ca-certificates dbus-x11 socat procps \\
      && (command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1 || apt-get install -y --no-install-recommends chromium || true) \\
      && rm -rf /var/lib/apt/lists/*; \\
    fi
RUN id -u agent >/dev/null 2>&1 || useradd -m -s /bin/bash agent \\
 && mkdir -p /home/agent/Downloads /home/agent/.chromium/Default /home/agent/.config \\
 && touch /home/agent/.chromium/BrowserMetrics /home/agent/.chromium/DeferredBrowserMetrics \\
 && echo '{"download":{"default_directory":"/home/agent/Downloads","prompt_for_download":false,"directory_upgrade":true},"plugins":{"always_open_pdf_externally":true},"browser":{"has_seen_welcome_page":true}}' > /home/agent/.chromium/Default/Preferences \\
 && printf '[Default Applications]\\napplication/pdf=mupdf.desktop\\n' > /home/agent/.config/mimeapps.list \\
 && chown -R agent /home/agent
RUN mkdir -p /etc/chromium/policies/managed && echo '{"InsecureContentAllowedForUrls":["*"]}' > /etc/chromium/policies/managed/surfers.json
RUN cat > /usr/local/bin/surfers-screen <<'EOF'
#!/bin/sh
${KEEP_SCREEN_UP}EOF
RUN cat > /usr/local/bin/surfers-start <<'EOF'
#!/bin/sh
export DISPLAY=:1 HOME=/home/agent
ulimit -c 0
mkdir -p /etc/surfers && x11vnc -storepasswd "\${VNC_PASSWORD:?}" /etc/surfers/vncpass >/dev/null 2>&1
socat TCP-LISTEN:9223,fork,reuseaddr TCP:127.0.0.1:9222 &
(while true; do /usr/local/bin/surfers-screen; sleep 30; done) &
BROWSER=$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)
pause=1
while true; do
  until xdotool getdisplaygeometry >/dev/null 2>&1; do sleep 2; done
  if [ -n "$BROWSER" ]; then
    began=$(date +%s)
    su agent -c "DISPLAY=:1 $BROWSER --no-sandbox --test-type --disable-dev-shm-usage --disable-breakpad --no-first-run --no-default-browser-check --start-maximized --remote-debugging-port=9222 --user-data-dir=/home/agent/.chromium about:blank"
    if [ $(($(date +%s) - began)) -lt 10 ]; then pause=$((pause * 2)); [ $pause -gt 60 ] && pause=60; else pause=1; fi
    sleep $pause
  else
    sleep 30
  fi
done
EOF
RUN chmod +x /usr/local/bin/surfers-start /usr/local/bin/surfers-screen
EXPOSE 6080 9223
CMD ["/usr/local/bin/surfers-start"]
`;
  }
  return `# syntax=docker/dockerfile:1
FROM debian:bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ${PACKAGES}${EXTRA[image]} && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash agent && mkdir -p /home/agent/Downloads /home/agent/.chromium/Default /home/agent/.config
# Files where Chromium would keep its metrics folders: it writes a 4 MB file there at every start and never collects them.
RUN touch /home/agent/.chromium/BrowserMetrics /home/agent/.chromium/DeferredBrowserMetrics
# Chromium saves downloads without asking, and saves PDFs instead of showing them in a tab. PDFs open in MuPDF.
RUN echo '{"download":{"default_directory":"/home/agent/Downloads","prompt_for_download":false,"directory_upgrade":true},"plugins":{"always_open_pdf_externally":true},"browser":{"has_seen_welcome_page":true}}' > /home/agent/.chromium/Default/Preferences \\
 && printf '[Default Applications]\\napplication/pdf=mupdf.desktop\\n' > /home/agent/.config/mimeapps.list \\
 && chown -R agent /home/agent
# Chromium blocks plain-http downloads as "Insecure download blocked". Allowing insecure content lets them through.
RUN mkdir -p /etc/chromium/policies/managed && echo '{"InsecureContentAllowedForUrls":["*"]}' > /etc/chromium/policies/managed/surfers.json
RUN cat > /usr/local/bin/surfers-screen <<'EOF'
#!/bin/sh
${KEEP_SCREEN_UP}EOF
RUN cat > /usr/local/bin/surfers-start <<'EOF'
#!/bin/sh
# One display, a light desktop, Chromium, and the screen on noVNC (port 6080), behind a VNC password.
export DISPLAY=:1 HOME=/home/agent
# No core dumps from anything that crashes.
ulimit -c 0
mkdir -p /etc/surfers && x11vnc -storepasswd "\${VNC_PASSWORD:?}" /etc/surfers/vncpass >/dev/null 2>&1
# Chromium's DevTools port: scroll positions and finding text for agents. Chromium only listens on localhost, so socat forwards it.
socat TCP-LISTEN:9223,fork,reuseaddr TCP:127.0.0.1:9222 &
# surfers-screen starts the display, desktop and screen server, and every few seconds starts again any that stopped.
(while true; do /usr/local/bin/surfers-screen; sleep 30; done) &
pause=1
while true; do
  # No display, no Chromium: wait for it instead of failing every second.
  until xdotool getdisplaygeometry >/dev/null 2>&1; do sleep 2; done
  began=$(date +%s)
  su agent -c 'DISPLAY=:1 chromium --no-sandbox --test-type --disable-dev-shm-usage --disable-breakpad --no-first-run --no-default-browser-check --start-maximized --remote-debugging-port=9222 --user-data-dir=/home/agent/.chromium about:blank'
  # Closed by hand, it comes back in a second; failing right after starting, it waits longer each time, up to a minute.
  if [ $(($(date +%s) - began)) -lt 10 ]; then pause=$((pause * 2)); [ $pause -gt 60 ] && pause=60; else pause=1; fi
  sleep $pause
done
EOF
RUN chmod +x /usr/local/bin/surfers-start /usr/local/bin/surfers-screen
EXPOSE 6080 9223
CMD ["/usr/local/bin/surfers-start"]
`;
}

/** Apps opened from Finder get a bare PATH, so look where Docker Desktop and OrbStack put the CLI too. */
export function toolEnv(): NodeJS.ProcessEnv {
  // Windows: Docker Desktop keeps its CLI in its own folder, on PATH only for programs started after it was installed.
  const extra = isWin
    ? [process.env.ProgramFiles, process.env.ProgramW6432].filter((r): r is string => !!r).map((r) => path.join(r, 'Docker', 'Docker', 'resources', 'bin')).concat(installDirs())
    : ['/usr/local/bin', '/opt/homebrew/bin', path.join(os.homedir(), '.docker', 'bin'), path.join(os.homedir(), '.orbstack', 'bin'), '/Applications/Docker.app/Contents/Resources/bin'];
  return { ...process.env, PATH: [process.env.PATH || '', ...extra].filter(Boolean).join(path.delimiter) };
}

export function run(bin: string, args: string[], opts: { input?: string | Buffer; timeout?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = execFile(bin, args, { env: toolEnv(), timeout: opts.timeout ?? 30_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { stderr?: string };
        e.stderr = String(stderr || '');
        return reject(e);
      }
      resolve(String(stdout));
    });
    if (opts.input !== undefined) p.stdin?.end(opts.input);
  });
}

export interface SandboxInstallOpts {
  customImage?: string;
  autoWrap?: boolean;
  viewport?: SandboxViewport;
  shell?: boolean;
  localhostBridge?: boolean;
}

export interface SandboxPatch {
  name?: string;
  shell?: boolean;
  localhostBridge?: boolean;
  viewport?: SandboxViewport;
}

interface Installing {
  id: string;
  name: string;
  image: SandboxImage;
  customImage?: string;
  autoWrap?: boolean;
  viewport: SandboxViewport;
  shell: boolean;
  localhostBridge: boolean;
  step: string;
  progress?: number;
  error?: string;
  cancelled?: boolean;
  child?: ReturnType<typeof spawn>;
}

/** A sandbox this app knows about, kept on disk so it still shows while Docker is closed. */
interface Known {
  id: string;
  name: string;
  image: SandboxImage;
  addedAt: number;
  customImage?: string;
  attached?: boolean;
  containerName?: string;
  viewport?: SandboxViewport;
  shell?: boolean;
  localhostBridge?: boolean;
}
interface KnownFile {
  sandboxes: Known[];
  /** Removed while Docker was closed: the container is deleted once Docker is back. */
  toDelete?: string[];
}

interface Ticket {
  id: string;
  /** Who may use it: 'local' for this app's own pane. */
  who: string;
  expires: number;
}

const LABEL = 'surfers.sandbox';
/** The label and container name of sandboxes made before the rename. */
const OLD_LABEL = 'ao.sandbox';
const PREFIX = 'surfers-sbx-';
const OLD_PREFIX = 'ao-sbx-';
const DOWNLOADS = '/home/agent/Downloads';

/** What an agent can do to a sandbox. The same actions run here or, through the peer API, on another device. */
export type ComputerAction =
  | { action: 'screenshot' }
  | { action: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle'; double?: boolean }
  | { action: 'type'; text: string }
  | { action: 'key'; keys: string }
  /** `amount` (wheel clicks) is what older app versions send over the peer API; new ones send `distance`. */
  | { action: 'scroll'; x: number; y: number; direction: 'up' | 'down'; distance?: ScrollDistance; amount?: number }
  | { action: 'find_text'; text: string; occurrence?: number }
  | { action: 'open_url'; url: string }
  | { action: 'files' }
  | { action: 'open_file'; name: string }
  | { action: 'read_file'; name: string }
  /** Puts a file (base64) into Downloads. A name already there gets " (2)" and so on; the reply says the name used. */
  | { action: 'write_file'; name: string; file: string }
  /** Puts a file from Downloads into an upload field on the page in Chromium's front tab, by its number from 1. */
  | { action: 'attach_file'; name: string; field?: number }
  /** Runs a Linux shell command inside the sandbox (only when shell access is enabled). */
  | { action: 'exec'; command: string; timeout?: number }
  /** The front tab's clickable items (numbered) and words, as text: on screen, or the whole page. */
  | { action: 'read_page'; all?: boolean }
  /** Clicks item n from the latest read_page. */
  | { action: 'click_item'; item: number; double?: boolean }
  /** Replaces item n's text (or picks a dropdown option), optionally pressing Return after. */
  | { action: 'fill_item'; item: number; text: string; submit?: boolean }
  | { action: 'wait'; ms?: number }
  /** Several screen actions in a row under one lock, with one screenshot at the end (desktop.ts). */
  | { action: 'batch'; steps: ComputerAction[] };
export interface ActionResult {
  text: string;
  /** JPEG, base64. */
  image?: string;
  /** read_file: the file's bytes, base64. */
  file?: string;
  /** write_file: the name the file got in Downloads. */
  name?: string;
}

/** The largest file copied in or out of a sandbox. */
export const MAX_FILE = 20 * 1024 * 1024;
export interface FileInfo {
  name: string;
  size: number;
}
const IMAGE_NAMES: Record<SandboxImage, string> = {
  chromium: 'Chromium desktop',
  dev: 'Dev box',
  custom: 'Custom image',
  office: 'Chromium and office apps',
};

/** Docker Desktop's program on Windows, where its installer puts it. */
function dockerDesktopExe(): string | undefined {
  for (const root of [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    const p = root && path.join(root, 'Docker', 'Docker', 'Docker Desktop.exe');
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

/** Whether the app can open Docker's app itself: any of them on a Mac, Docker Desktop on Windows. */
function canOpenDocker(app: string): boolean {
  if (process.platform === 'darwin') return true;
  return isWin && app === 'Docker Desktop' && !!dockerDesktopExe();
}

/** Opens OrbStack or Docker Desktop, without waiting for Docker to answer. */
async function openDockerApp(app: string): Promise<void> {
  if (!isWin) return void (await run('open', ['-a', app === 'Docker Desktop' ? 'Docker' : app], { timeout: 15_000 }));
  // Its own window, living on by itself: not tied to this server.
  if (!launchApart({ file: dockerDesktopExe()! })) spawn(dockerDesktopExe()!, [], { detached: true, stdio: 'ignore' }).unref();
}

export class Sandboxes {
  private installing = new Map<string, Installing>();
  private tickets = new Map<string, Ticket>();
  private screenChecked = new Map<string, { at: number; result: ScreenHeal }>();
  private healing = new Map<string, Promise<ScreenHeal>>();
  /** How long a tool waits for Chromium after the display came back. Tests set it to 0. */
  chromiumWait = 2500;
  /** Each sandbox's screen actions (desktop.ts), kept so what it learns (wheel click size) stays. */
  private desktops = new Map<string, Desktop>();
  /** Where each sandbox's DevTools port listens on this machine; looked up once, forgotten when it stops answering. */
  private ports = new Map<string, number>();
  /** When each sandbox last answered an action, so the next one within a few seconds skips asking Docker if it's running. */
  private answeredAt = new Map<string, number>();
  /** Per-sandbox FIFO queue so overlapping crew actions never fight over the mouse or tabs. */
  private locks = new Map<string, Promise<unknown>>();
  private drivers = new Map<string, { current?: SandboxActor; queued: SandboxActor[] }>();
  /** Sandboxes currently auto-waking from stopped state on demand. */
  private waking = new Set<string>();
  /** Shared promise while OrbStack / Docker Desktop is auto-starting on demand. */
  private wakingDockerPromise: Promise<boolean> | null = null;
  /** Whether a crew action may auto-launch OrbStack / Docker Desktop when Docker is stopped. */
  autoStartDocker: () => boolean = () => true;
  /** Cached container disk sizes (bytes), refreshed at most once a minute in the background. */
  private sizes = new Map<string, number>();
  private sizesAt = 0;
  private sizing = false;
  /** What each running sandbox's network was last set to, and why it couldn't be, when it couldn't (setNetwork). */
  private networks = new Map<string, { want: string; at: number; error?: string }>();
  private networkJobs = new Map<string, Promise<void>>();
  private networksAt = 0;
  onChange: () => void = () => {};
  /** Docker answered a list in this run, so containers from before the rename have their new names. */
  private listed = false;

  /** A sandbox's container name. Attached containers keep their own Docker name; managed ones use surfers-sbx-<id>. */
  private async cname(id: string): Promise<string> {
    const saved = this.loadKnown().sandboxes.find((k) => k.id === id);
    // A demo or test data folder never reaches a sandbox it didn't make (one of yours, on the same Docker).
    if (this.onlyOwn && !saved && !this.installing.has(id)) throw new HttpError(404, 'No such sandbox');
    if (saved?.containerName) return saved.containerName;
    if (!this.listed) await this.list().catch(() => undefined);
    return PREFIX + id;
  }

  private appName: string | null | undefined;

  /**
   * dataDir: where the list of known sandboxes is kept. Without one (tests), nothing is remembered.
   * onlyOwn: list and control only the sandboxes this data folder made (sandboxes.json), not every one Docker has.
   * The app sets it on the fake engine and for a data folder other than the usual one, so a demo or test server
   * never shows your real sandboxes with a working Stop.
   */
  constructor(private bin = process.env.SURFERS_DOCKER || 'docker', private dataDir?: string, private onlyOwn = false) {}

  async docker(): Promise<ToolState> {
    const app = await this.engineApp();
    const extra = { ...(app ? { app } : {}), ...(app && canOpenDocker(app) ? { canOpen: true } : {}) };
    try {
      await run(this.bin, ['version', '--format', '{{.Server.Version}}'], { timeout: 8000 });
      return { state: 'ok', ...extra };
    } catch (e) {
      const err = e as NodeJS.ErrnoException & { stderr?: string };
      if (err.code === 'ENOENT') return { state: 'missing' };
      return { state: 'stopped', error: (err.stderr || err.message).trim().split('\n').pop(), ...extra };
    }
  }

  /**
   * The Mac app that runs Docker here, so the app can say "OrbStack isn't running" and open it.
   * The Docker CLI's current context says it ("orbstack", "desktop-linux") even while the app is closed;
   * when it doesn't, an installed app is the guess. Undefined when there's no way to tell.
   */
  private async engineApp(): Promise<string | undefined> {
    if (process.env.SURFERS_DOCKER_APP !== undefined) return process.env.SURFERS_DOCKER_APP || undefined;
    if (this.appName !== undefined) return this.appName || undefined;
    const ctx = (await run(this.bin, ['context', 'show'], { timeout: 4000 }).catch(() => '')).trim();
    let app: string | null = null;
    if (/orbstack/i.test(ctx)) app = 'OrbStack';
    else if (/^desktop-linux$/.test(ctx)) app = 'Docker Desktop';
    else if (/colima/i.test(ctx)) app = null;
    // Windows: Docker Desktop calls its context "default" on some setups; the program being there says it's the one.
    else if (isWin && dockerDesktopExe()) app = 'Docker Desktop';
    else if (process.platform === 'darwin' && fs.existsSync('/Applications/OrbStack.app') && !fs.existsSync('/Applications/Docker.app')) app = 'OrbStack';
    else if (process.platform === 'darwin' && fs.existsSync('/Applications/Docker.app')) app = 'Docker Desktop';
    // Only remember a sure answer: the CLI may not be found yet on a first run.
    if (ctx) this.appName = app;
    return app || undefined;
  }

  isWakingDocker(): boolean {
    return !!this.wakingDockerPromise;
  }

  /**
   * Opens OrbStack or Docker Desktop on demand when Docker is stopped and waits until it answers.
   * Safe to call concurrently from several tasks: shares one in-flight wake promise.
   */
  async ensureDockerRunning(timeoutMs = 90_000): Promise<boolean> {
    const d = await this.docker();
    if (d.state === 'ok') return true;
    if (d.state !== 'stopped' || !d.canOpen || !d.app || !this.autoStartDocker()) return false;
    if (this.wakingDockerPromise) return this.wakingDockerPromise;
    const app = d.app;
    this.wakingDockerPromise = (async () => {
      this.onChange();
      try {
        await openDockerApp(app);
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1000));
          if ((await this.docker()).state === 'ok') return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        this.wakingDockerPromise = null;
        this.onChange();
      }
    })();
    return this.wakingDockerPromise;
  }

  /** Opens OrbStack or Docker Desktop. With `start`, starts that sandbox as soon as Docker answers (up to 2 minutes). */
  async openDocker(start?: string): Promise<{ ok: true }> {
    const app = await this.engineApp();
    if (!app || !canOpenDocker(app)) throw new HttpError(400, 'Open Docker yourself, then try again');
    await openDockerApp(app);
    this.onChange();
    void (async () => {
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if ((await this.docker()).state !== 'ok') continue;
        if (start) await this.start(start).catch(() => undefined);
        this.onChange();
        return;
      }
    })();
    return { ok: true };
  }

  private knownFile() {
    return this.dataDir ? path.join(this.dataDir, 'sandboxes.json') : '';
  }
  private loadKnown(): KnownFile {
    try {
      const j = JSON.parse(fs.readFileSync(this.knownFile(), 'utf8'));
      return { sandboxes: Array.isArray(j.sandboxes) ? j.sandboxes : [], toDelete: Array.isArray(j.toDelete) ? j.toDelete : [] };
    } catch {
      return { sandboxes: [], toDelete: [] };
    }
  }
  private saveKnown(k: KnownFile) {
    if (!this.dataDir) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.knownFile(), JSON.stringify(k, null, 2));
  }

  async list(): Promise<SandboxView[]> {
    let rows: SandboxView[] | null = null;
    const known = this.loadKnown();
    try {
      const ps = (label: string) => run(this.bin, ['ps', '-a', '--filter', 'label=' + label, '--format', '{{json .}}'], { timeout: 10_000 });
      const lines = [...new Set((await ps(LABEL)).split('\n').concat((await ps(OLD_LABEL)).split('\n')).filter(Boolean))];
      rows = [];
      for (const line of lines) {
        const c = JSON.parse(line);
        const labels = parseLabels(String(c.Labels || ''));
        const label = (k: string) => labels[LABEL + k] ?? labels[OLD_LABEL + k];
        const id = label('.id') || String(c.Names);
        if (this.onlyOwn && !known.sandboxes.some((k) => k.id === id)) continue;
        // One made before the rename: renamed in place (running or not), so every docker call can use surfers-sbx-<id>.
        if (String(c.Names) === OLD_PREFIX + id) await run(this.bin, ['rename', OLD_PREFIX + id, PREFIX + id]).catch(() => undefined);
        const image = (label('.image') as SandboxImage) || 'chromium';
        // sandboxes.json owns custom display names because Docker container labels are immutable after run.
        const saved = known.sandboxes.find((x) => x.id === id);
        const name = saved?.name || label('.name') || String(c.Names);
        const containerName = saved?.containerName || (String(c.Names) === OLD_PREFIX + id ? PREFIX + id : String(c.Names) || PREFIX + id);
        rows.push({
          id,
          name,
          image,
          imageName: saved?.customImage || IMAGE_NAMES[image],
          ...(saved?.customImage ? { customImage: saved.customImage } : {}),
          containerName,
          viewport: saved?.viewport || '1440x900',
          ...(saved?.shell ? { shell: true } : {}),
          ...(saved?.localhostBridge ? { localhostBridge: true } : {}),
          state: c.State === 'running' ? 'running' : 'stopped',
        } satisfies SandboxView);
      }
      // Also resolve attached user containers (which don't carry the surfers.sandbox label).
      const attached = known.sandboxes.filter((k) => k.attached && k.containerName);
      if (attached.length) {
        const allOut = await run(this.bin, ['ps', '-a', '--format', '{{json .}}'], { timeout: 10_000 }).catch(() => '');
        const byName = new Map<string, { State: string; Image: string }>();
        for (const line of allOut.split('\n').filter(Boolean)) {
          try {
            const c = JSON.parse(line);
            byName.set(String(c.Names || ''), { State: String(c.State || ''), Image: String(c.Image || '') });
          } catch {
            /* ignore */
          }
        }
        for (const k of attached) {
          const hit = byName.get(k.containerName!);
          if (hit) {
            rows.push({
              ...knownView(k),
              customImage: k.customImage || hit.Image,
              imageName: k.customImage || hit.Image || 'Attached container',
              state: hit.State === 'running' ? 'running' : 'stopped',
            });
          }
        }
      }
      this.listed = true;
    } catch {
      /* Docker not running: the ones it knows show as Offline, below */
    }
    if (rows) {
      let changed = false;
      // Removed while Docker was closed: delete them now that it's back.
      for (const id of known.toDelete || []) {
        if (rows.some((r) => r.id === id)) await run(this.bin, ['rm', '-f', await this.cname(id)]).catch(() => undefined);
        rows = rows.filter((r) => r.id !== id);
        changed = true;
      }
      known.toDelete = [];
      // Remember every sandbox seen, including ones made before the app kept a list.
      for (const r of rows) {
        const k = known.sandboxes.find((x) => x.id === r.id);
        if (!k) {
          known.sandboxes.push({ id: r.id, name: r.name, image: r.image, addedAt: Date.now() });
          changed = true;
        }
      }
      if (changed) this.saveKnown(known);
      for (const k of known.sandboxes) {
        if (!rows.some((r) => r.id === k.id) && !this.installing.has(k.id)) rows.push({ ...knownView(k), state: 'offline', step: 'Not found in Docker' });
      }
      if (rows.some((r) => r.state === 'running' || r.state === 'stopped')) this.maybeRefreshSizes();
      this.checkNetworks(rows);
    } else {
      const d = await this.docker();
      const why = d.state === 'missing' ? "Docker isn't installed" : `${d.app || 'Docker'} isn't running`;
      rows = known.sandboxes.map((k) => ({ ...knownView(k), state: 'offline' as const, step: why }));
    }
    for (const i of this.installing.values()) {
      if (!rows.some((r) => r.id === i.id)) {
        rows.push({
          id: i.id,
          name: i.name,
          image: i.image,
          imageName: i.customImage || IMAGE_NAMES[i.image],
          ...(i.customImage ? { customImage: i.customImage } : {}),
          containerName: PREFIX + i.id,
          viewport: i.viewport,
          ...(i.shell ? { shell: true } : {}),
          ...(i.localhostBridge ? { localhostBridge: true } : {}),
          state: i.error ? 'failed' : 'installing',
          step: i.error || i.step,
          progress: i.progress,
        });
      }
    }
    return rows.map((r) => {
      const active = this.activityOf(r.id);
      const sizeBytes = this.sizes.get(r.id);
      const waking = this.waking.has(r.id);
      const networkError = r.state === 'running' && !r.localhostBridge ? this.networks.get(r.id)?.error : undefined;
      return {
        ...r,
        ...(waking ? { waking: true } : {}),
        ...(networkError ? { networkError } : {}),
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        ...(active ? { active } : {}),
      };
    });
  }

  /** Lists non-Surfers Docker containers on this Mac so technical users can attach an existing container. */
  async listExternalContainers(): Promise<ExternalContainer[]> {
    const known = this.loadKnown();
    const attachedNames = new Set(known.sandboxes.filter((k) => k.attached && k.containerName).map((k) => k.containerName!));
    const out = await run(this.bin, ['ps', '-a', '--format', '{{json .}}'], { timeout: 10_000 }).catch(() => '');
    const list: ExternalContainer[] = [];
    for (const line of out.split('\n').filter(Boolean)) {
      try {
        const c = JSON.parse(line);
        const labels = parseLabels(String(c.Labels || ''));
        if (labels[LABEL] || labels[OLD_LABEL] || labels[HELPER_LABEL]) continue;
        const name = String(c.Names || '').trim();
        if (!name || attachedNames.has(name)) continue;
        list.push({
          id: String(c.ID || name),
          name,
          image: String(c.Image || ''),
          state: c.State === 'running' ? 'running' : 'stopped',
          hasNoVnc: /6080/.test(String(c.Ports || '')),
        });
      } catch {
        /* ignore */
      }
    }
    return list;
  }

  /** Attaches an existing Docker container to Surfers without restarting or modifying it. */
  async attach(rawName: string, containerName: string, opts: SandboxInstallOpts = {}): Promise<{ id: string }> {
    const name = rawName.replace(/[,=]/g, ' ').trim().slice(0, 40);
    if (!name) throw new HttpError(400, 'Give it a name');
    const cname = containerName.trim();
    if (!VALID_CONTAINER_NAME.test(cname)) throw new HttpError(400, 'Pick a valid container');
    const info = await run(this.bin, ['inspect', cname, '--format', '{{.Config.Image}}'], { timeout: 10_000 }).catch(() => {
      throw new HttpError(404, `Container "${cname}" wasn't found in Docker`);
    });
    const id = crypto.randomBytes(4).toString('hex');
    const known = this.loadKnown();
    const viewport = opts.viewport && VIEWPORTS.includes(opts.viewport) ? opts.viewport : '1440x900';
    known.sandboxes.push({
      id,
      name,
      image: 'custom',
      customImage: info.trim() || undefined,
      attached: true,
      containerName: cname,
      viewport,
      shell: opts.shell ?? true,
      localhostBridge: !!opts.localhostBridge,
      addedAt: Date.now(),
    });
    this.saveKnown(known);
    this.onChange();
    return { id };
  }

  /** Renames a sandbox in sandboxes.json without restarting its container or touching its browser logins. */
  async rename(id: string, raw: string): Promise<{ id: string; name: string }> {
    const updated = await this.configure(id, { name: raw });
    return { id: updated.id, name: updated.name };
  }

  /** Updates sandbox name, Shell access, localhost bridge, or screen viewport resolution. */
  async configure(id: string, patch: SandboxPatch): Promise<SandboxView> {
    const known = this.loadKnown();
    let entry = known.sandboxes.find((k) => k.id === id);
    const curList = await this.list();
    const cur = curList.find((s) => s.id === id);
    if (!entry) {
      if (!cur) throw new HttpError(404, 'No such sandbox');
      entry = { id, name: cur.name, image: cur.image, addedAt: Date.now() };
      known.sandboxes.push(entry);
    }
    if (patch.name !== undefined) {
      const name = String(patch.name).replace(/[,=]/g, ' ').trim().slice(0, 40);
      if (!name) throw new HttpError(400, 'Give it a name');
      entry.name = name;
      const job = this.installing.get(id);
      if (job) job.name = name;
    }
    if (patch.shell !== undefined) entry.shell = !!patch.shell;
    if (patch.localhostBridge !== undefined) entry.localhostBridge = !!patch.localhostBridge;
    if (patch.viewport !== undefined) {
      if (!VIEWPORTS.includes(patch.viewport)) throw new HttpError(400, 'Unknown viewport');
      const changedVp = (entry.viewport || '1440x900') !== patch.viewport;
      entry.viewport = patch.viewport;
      if (changedVp && cur?.state === 'running' && !entry.attached) {
        await this.applyViewport(id, patch.viewport).catch(() => undefined);
      }
    }
    this.saveKnown(known);
    if (patch.localhostBridge !== undefined && cur?.state === 'running') {
      if (entry.attached) void this.applyLocalhostBridge(id, !!entry.localhostBridge).catch(() => undefined);
      else await this.setNetwork(id);
    }
    this.onChange();
    return (await this.list()).find((s) => s.id === id) || { ...knownView(entry), state: cur?.state || 'stopped' };
  }

  /** Restarts Xvfb and x11vnc at the new resolution inside a running managed sandbox. */
  private async applyViewport(id: string, vp: SandboxViewport) {
    const c = await this.cname(id);
    await run(
      this.bin,
      [
        'exec',
        '-e',
        'SCREEN=' + vp,
        c,
        'sh',
        '-c',
        `pkill -x x11vnc 2>/dev/null || true; pkill -x Xvfb 2>/dev/null || true; sleep 0.3; ${KEEP_SCREEN_UP}`,
      ],
      { timeout: 25_000 },
    );
    this.screenChecked.delete(id);
  }

  /**
   * Makes a running sandbox's network match its "Reach apps on this Mac" switch (sandbox-network.ts). Docker forgets
   * it when the container stops, and what counts as this computer changes with its Wi-Fi and Docker's networks, so
   * this looks again at every start, before a crew member's work, and now and then from list(). Costs three quick docker
   * calls when nothing changed. Never fails: list() says when it couldn't (networkError). An attached container keeps
   * the network you gave it.
   */
  private setNetwork(id: string): Promise<void> {
    const job = (this.networkJobs.get(id) || Promise.resolve()).then(() => this.setNetworkNow(id)).catch(() => undefined);
    this.networkJobs.set(id, job);
    void job.then(() => {
      if (this.networkJobs.get(id) === job) this.networkJobs.delete(id);
    });
    return job;
  }

  private async setNetworkNow(id: string): Promise<void> {
    const saved = this.loadKnown().sandboxes.find((k) => k.id === id);
    if (saved?.attached) return;
    const container = await this.cname(id);
    const info = await run(this.bin, ['inspect', container, '--format', '{{.State.Running}}|{{.State.StartedAt}}|{{.Image}}|{{json .NetworkSettings.Ports}}'], { timeout: 10_000 });
    const [up, since, image, ports] = info.trim().split('|');
    if (up !== 'true' || !image) return;
    const open = !!saved?.localhostBridge;
    const last = this.networks.get(id);
    let want = since;
    let error: string | undefined;
    try {
      const nets = open ? [] : await this.dockerNets();
      const own = open ? [] : ownAddresses();
      want = [since, open ? 'open' : 'closed', ...nets, ...own].join(' ');
      if (last?.want === want && (!last.error || last.at > Date.now() - 5 * 60_000)) return;
      const set = async (to: boolean) => {
        const go = (img: string) => run(this.bin, networkArgs({ container, image: img, open: to, nets, own }), { timeout: 30_000 });
        await go(image).catch(async (e: Error & { stderr?: string }) => {
          // An image of your own without Python: any image the app made has it.
          const other = /executable file not found|no such file/i.test(e.stderr || '') ? (await run(this.bin, ['image', 'ls', '-q', '--filter', 'reference=surfers-sandbox-*', '--filter', 'reference=ao-sandbox-*'])).split('\n')[0] : '';
          if (!other) throw e;
          await go(other);
        });
      };
      // Docker setups differ, and a sandbox without its screen is no use: put it back if this one lost it.
      const port = Number(JSON.parse(ports || '{}')?.['6080/tcp']?.[0]?.HostPort) || 0;
      const had = !open && (await screenAnswers(port));
      await set(open);
      if (had && !(await screenAnswers(port))) {
        await set(true);
        error = 'its screen stopped answering';
      }
    } catch (e) {
      error = shortError((e as { stderr?: string }).stderr || (e as Error).message);
    }
    if (error) console.warn(`sandbox ${id}: couldn't set what it reaches: ${error}`);
    this.networks.set(id, { want, at: Date.now(), ...(error ? { error } : {}) });
    if (last?.error !== error) this.onChange();
  }

  /** Looks over the running sandboxes' networks in the background, at most every 30 s, without slowing down list(). */
  private checkNetworks(rows: SandboxView[]) {
    const ids = rows.filter((r) => r.state === 'running' && !r.attached).map((r) => r.id);
    if (!ids.length || Date.now() - this.networksAt < 30_000) return;
    this.networksAt = Date.now();
    void (async () => {
      for (const id of ids) await this.setNetwork(id);
    })();
  }

  /** The address ranges of Docker's networks, where its containers live. */
  private async dockerNets(): Promise<string[]> {
    const ids = (await run(this.bin, ['network', 'ls', '-q'], { timeout: 10_000 })).split('\n').filter(Boolean);
    if (!ids.length) return [];
    const out = await run(this.bin, ['network', 'inspect', ...ids, '--format', '{{range .IPAM.Config}}{{.Subnet}} {{end}}'], { timeout: 10_000 });
    return [...new Set(out.split(/\s+/).filter((n) => /^[\da-f.:]+\/\d+$/i.test(n)))].sort();
  }

  /** Adds or removes host.docker.internal in an attached container's /etc/hosts using the default gateway. */
  private async applyLocalhostBridge(id: string, enable: boolean) {
    const c = await this.cname(id);
    const script = enable
      ? `gw=$(ip route 2>/dev/null | awk '/default/ {print $3; exit}'); [ -n "$gw" ] && { grep -v 'host.docker.internal' /etc/hosts > /tmp/hosts.new && echo "$gw host.docker.internal" >> /tmp/hosts.new && cat /tmp/hosts.new > /etc/hosts; }`
      : `grep -v 'host.docker.internal' /etc/hosts > /tmp/hosts.new && cat /tmp/hosts.new > /etc/hosts`;
    await run(this.bin, ['exec', c, 'sh', '-c', script], { timeout: 10_000 });
  }

  /** Live driver & queued crew for a sandbox, or undefined when idle. */
  activityOf(id: string): SandboxActivity | undefined {
    const d = this.drivers.get(id);
    if (!d || (!d.current && !d.queued.length)) return undefined;
    return { ...(d.current ? { current: d.current } : {}), queued: [...d.queued] };
  }

  /** Refreshes container disk footprints at most once every 60s without slowing down list(). */
  private maybeRefreshSizes() {
    if (this.sizing || Date.now() - this.sizesAt < 60_000) return;
    this.sizing = true;
    void (async () => {
      try {
        const ps = (label: string) => run(this.bin, ['ps', '-a', '--filter', 'label=' + label, '--format', '{{json .}}', '--size'], { timeout: 15_000 });
        const lines = [...new Set((await ps(LABEL)).split('\n').concat((await ps(OLD_LABEL)).split('\n')).filter(Boolean))];
        let changed = false;
        for (const line of lines) {
          try {
            const c = JSON.parse(line);
            const labels = parseLabels(String(c.Labels || ''));
            const id = labels[LABEL + '.id'] ?? labels[OLD_LABEL + '.id'] ?? String(c.Names);
            const bytes = parseDockerSize(String(c.Size || ''));
            if (bytes !== undefined && this.sizes.get(id) !== bytes) {
              this.sizes.set(id, bytes);
              changed = true;
            }
          } catch {
            /* ignore malformed line */
          }
        }
        this.sizesAt = Date.now();
        if (changed) this.onChange();
      } catch {
        this.sizesAt = Date.now();
      } finally {
        this.sizing = false;
      }
    })();
  }

  /** Builds the image if needed, then starts a container. Returns at once; progress shows in list(). */
  install(name: string, image: SandboxImage, opts: SandboxInstallOpts = {}): { id: string } {
    if (!name.trim()) throw new HttpError(400, 'Give it a name');
    if (!(image in IMAGE_NAMES)) throw new HttpError(400, 'Unknown image');
    const customImage = opts.customImage?.trim();
    if (image === 'custom' && (!customImage || !VALID_IMAGE_REF.test(customImage))) throw new HttpError(400, 'Give a valid Docker image name (like ubuntu:24.04)');
    const viewport = opts.viewport && VIEWPORTS.includes(opts.viewport) ? opts.viewport : '1440x900';
    const id = crypto.randomBytes(4).toString('hex');
    const job: Installing = {
      id,
      name: name.replace(/[,=]/g, ' ').trim().slice(0, 40),
      image,
      ...(customImage ? { customImage } : {}),
      autoWrap: opts.autoWrap ?? true,
      viewport,
      shell: opts.shell ?? image === 'dev',
      localhostBridge: !!opts.localhostBridge,
      step: 'Checking Docker',
    };
    this.installing.set(id, job);
    this.onChange();
    void this.runInstall(job);
    return { id };
  }

  private async runInstall(job: Installing) {
    const update = (p: Partial<Installing>) => {
      Object.assign(job, p);
      this.onChange();
    };
    try {
      const d = await this.docker();
      if (d.state !== 'ok') throw new Error(d.state === 'missing' ? 'Docker is not installed' : "Docker isn't running");
      let tag: string;
      if (job.image === 'custom' && job.customImage && job.autoWrap === false) {
        tag = job.customImage;
        const have = await run(this.bin, ['image', 'inspect', tag], { timeout: 10_000 }).then(() => true, () => false);
        if (!have) {
          update({ step: 'Pulling image', progress: undefined });
          await run(this.bin, ['pull', tag], { timeout: 600_000 });
        }
      } else {
        tag = imageTag(job.image, job.customImage);
        const have = await run(this.bin, ['image', 'inspect', tag], { timeout: 10_000 }).then(() => true, () => false);
        if (!have) await this.build(job, tag, update);
      }
      if (job.cancelled) return;
      update({ step: 'Starting', progress: undefined });
      const password = crypto.randomBytes(6).toString('base64url').slice(0, 8);
      await run(this.bin, [
        'run', '-d', '--name', PREFIX + job.id, '--shm-size', '1g',
        ...(job.localhostBridge ? ['--add-host=host.docker.internal:host-gateway'] : []),
        '--label', LABEL + '=1', '--label', LABEL + '.id=' + job.id, '--label', LABEL + '.name=' + job.name, '--label', LABEL + '.image=' + job.image, '--label', LABEL + '.vnc=' + password,
        '-e', 'VNC_PASSWORD=' + password,
        '-e', 'SCREEN=' + job.viewport,
        // Only on this machine's loopback. The app's proxy is the way in.
        '-p', '127.0.0.1::6080', '-p', '127.0.0.1::9223',
        tag,
      ], { timeout: 60_000 });
      const known = this.loadKnown();
      if (!known.sandboxes.some((k) => k.id === job.id)) {
        known.sandboxes.push({
          id: job.id,
          name: job.name,
          image: job.image,
          ...(job.customImage ? { customImage: job.customImage } : {}),
          containerName: PREFIX + job.id,
          viewport: job.viewport,
          shell: job.shell,
          localhostBridge: job.localhostBridge,
          addedAt: Date.now(),
        });
        this.saveKnown(known);
      }
      await this.setNetwork(job.id);
      this.installing.delete(job.id);
      this.onChange();
    } catch (e) {
      if (job.cancelled) return;
      const err = e as Error & { stderr?: string };
      update({ error: shortError(err.stderr || err.message), progress: undefined });
    }
  }

  private build(job: Installing, tag: string, update: (p: Partial<Installing>) => void): Promise<void> {
    // SURFERS_SANDBOX_CONTEXT: a folder with its own Dockerfile, for networks that need a proxy or mirror.
    const ctx = job.image === 'custom' ? undefined : process.env.SURFERS_SANDBOX_CONTEXT;
    const args = ['build', '--progress=plain', '-t', tag, ...(process.env.SURFERS_SANDBOX_BUILD_ARGS || '').split(' ').filter(Boolean), ctx || '-'];
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, args, { env: toolEnv() });
      job.child = child;
      if (!ctx) child.stdin.end(dockerfile(job.image, job.customImage));
      else child.stdin.end();
      let tail = '';
      const onData = (d: Buffer) => {
        const text = String(d);
        tail = (tail + text).slice(-4000);
        // BuildKit prints "#7 [3/6] RUN apt-get ..." as each step starts.
        const steps = [...text.matchAll(/\[\s*(\d+)\/(\d+)\]/g)].pop();
        if (steps) update({ step: 'Building', progress: Math.round(((Number(steps[1]) - 1) / Number(steps[2])) * 100) });
        else if (/\bGet:\d+|Unpacking|Setting up/.test(text)) update({ step: 'Downloading packages' });
      };
      update({ step: 'Building', progress: 0 });
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', reject);
      child.on('close', (code) => {
        job.child = undefined;
        if (code === 0) resolve();
        else reject(Object.assign(new Error('Build failed'), { stderr: tail }));
      });
    });
  }

  async start(id: string) {
    await run(this.bin, ['start', await this.cname(id)]);
    await this.setNetwork(id);
    this.onChange();
  }
  async stop(id: string) {
    await run(this.bin, ['stop', '-t', '3', await this.cname(id)]);
    this.onChange();
  }
  async remove(id: string) {
    const job = this.installing.get(id);
    if (job) {
      job.cancelled = true;
      job.child?.kill();
      this.installing.delete(id);
    }
    const known = this.loadKnown();
    const existing = known.sandboxes.find((k) => k.id === id);
    const wasKnown = !!existing;
    const attached = !!existing?.attached;
    known.sandboxes = known.sandboxes.filter((k) => k.id !== id);
    // Attached user containers are only detached from Surfers — never deleted with docker rm -f.
    if (!attached) {
      const gone = await run(this.bin, ['rm', '-f', await this.cname(id)]).then(() => true, () => false);
      // Docker is closed: the container is deleted next time it's open, so it doesn't come back.
      if (!gone && wasKnown) known.toDelete = [...new Set([...(known.toDelete || []), id])];
    }
    this.saveKnown(known);
    this.networks.delete(id);
    this.onChange();
  }

  /** Where the container's DevTools port (Chromium's, forwarded) listens on this machine. */
  private async devtoolsPort(id: string): Promise<number> {
    const known = this.ports.get(id);
    if (known) return known;
    const out = await run(this.bin, ['inspect', await this.cname(id), '--format', '{{json .NetworkSettings.Ports}}']);
    const port = Number(JSON.parse(out.trim() || '{}')['9223/tcp']?.[0]?.HostPort);
    if (!port) throw new Error('No DevTools port');
    this.ports.set(id, port);
    return port;
  }

  /**
   * The page in Chromium's front tab. With `front`, only when Chromium is the window in front (not MuPDF
   * or a terminal), which costs one more docker exec; without, whenever its DevTools port answers.
   */
  private async frontPage(id: string, front = true): Promise<SandboxPage | null> {
    if (front) {
      const title = await this.exec(id, ['xdotool', 'getactivewindow', 'getwindowname'], { timeout: 3000 }).catch(() => '');
      // Debian's build calls its windows "… - Chromium"; Chrome builds (used in tests) say "Chrome".
      if (!/chromium|chrome/i.test(title)) return null;
    }
    const port = await this.devtoolsPort(id).catch(() => 0);
    if (!port) return null;
    const page = await SandboxPage.open(port).catch(() => null);
    // A restarted container gets a new port: look it up again next time.
    if (!page) this.ports.delete(id);
    return page;
  }

  /** A sandbox's screen actions, run through docker exec. */
  private desktop(id: string): Desktop {
    const viewport = this.loadKnown().sandboxes.find((k) => k.id === id)?.viewport || '1440x900';
    let d = this.desktops.get(id);
    if (!d || d.viewport !== viewport) {
      d = new Desktop(
        {
          run: (cmd, opts) => this.exec(id, cmd, opts),
          bytes: (script) => this.shell(id, script),
          page: (front) => this.frontPage(id, front),
          openUrl: async (url) => {
            // Chromium below runs in the background, so a missing display would go unnoticed: check it first.
            await this.exec(id, ['xdotool', 'getdisplaygeometry']);
            // Hands the address to the running Chromium, which opens it in a new tab.
            await this.exec(id, ['sh', '-c', 'chromium --no-sandbox --user-data-dir=/home/agent/.chromium "$1" >/dev/null 2>&1 &', '_', url]);
          },
          shotFile: '/tmp/surfers-shot.jpg',
        },
        viewport,
      );
      if (this.desktops.get(id)) d.pxPerClick = this.desktops.get(id)!.pxPerClick;
      this.desktops.set(id, d);
    }
    return d;
  }

  /** Where the container's noVNC listens on this machine, and its password. */
  async target(id: string): Promise<{ port: number; password: string }> {
    const out = await run(this.bin, ['inspect', await this.cname(id), '--format', '{{json .NetworkSettings.Ports}}|{{index .Config.Labels "surfers.sandbox.vnc"}}{{index .Config.Labels "ao.sandbox.vnc"}}']).catch(() => {
      throw new HttpError(404, 'No such sandbox');
    });
    const [ports, password] = out.trim().split('|');
    const bound = JSON.parse(ports || '{}')['6080/tcp'];
    const port = Number(bound?.[0]?.HostPort);
    if (!port) throw new HttpError(409, 'The sandbox is not running');
    return { port, password };
  }

  /**
   * A short-lived secret for one sandbox's screen. The view's address carries it, so a web page
   * that guesses the port still can't connect, and only this app or a verified device can mint one.
   */
  async viewTicket(id: string, who: string): Promise<{ ticket: string; password: string }> {
    const { password } = await this.target(id);
    await this.healScreen(id);
    const now = Date.now();
    for (const [k, t] of this.tickets) if (t.expires < now) this.tickets.delete(k);
    const ticket = crypto.randomBytes(18).toString('base64url');
    this.tickets.set(ticket, { id, who, expires: now + 12 * 3600_000 });
    return { ticket, password };
  }
  /**
   * Older sandboxes start their display and screen server once, so if one stops, the container keeps
   * running while the view drops and reconnects forever. This starts again whatever stopped (see
   * KEEP_SCREEN_UP). Runs each time the view connects, at most every 3 s per sandbox (all is well, it takes
   * a fraction of a second; much longer and a display that died would run out the view's few quick retries); `now` skips that wait (Restart screen, or a tool that found no display). Calls that
   * overlap share one run.
   */
  healScreen(id: string, now = false): Promise<ScreenHeal> {
    const running = this.healing.get(id);
    if (running) return running;
    const last = this.screenChecked.get(id);
    if (!now && last && last.at > Date.now() - 3000) return Promise.resolve(last.result);
    const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
    const p = this.cname(id).then((c) => run(this.bin, ['exec', c, 'sh', '-c', KEEP_SCREEN_UP], { timeout: 20_000 }))
      .then(
        (out): ScreenHeal => ({ ok: true, restarted: lines(out) }),
        (e: Error & { stderr?: string }): ScreenHeal => ({ ok: false, restarted: [], error: lines(e.stderr || '').pop() || e.message }),
      )
      .then((result) => {
        if (result.restarted.length || !result.ok) console.warn(`sandbox ${id}: ${[...result.restarted, result.error].filter(Boolean).join('; ')}`);
        this.screenChecked.set(id, { at: Date.now(), result });
        this.healing.delete(id);
        return result;
      });
    this.healing.set(id, p);
    return p;
  }

  /** Restart screen: heal now, and fail plainly when the screen won't come back. */
  async restartScreen(id: string): Promise<{ restarted: string[] }> {
    const r = await this.healScreen(id, true);
    if (!r.ok) throw new HttpError(503, SCREEN_STOPPED);
    return { restarted: r.restarted };
  }

  /** Restarts the whole container (open pages in Chromium close), then makes sure its screen came back. */
  async restart(id: string): Promise<{ restarted: string[] }> {
    await run(this.bin, ['restart', '-t', '3', await this.cname(id)], { timeout: 60_000 });
    await this.setNetwork(id);
    this.onChange();
    // Older sandboxes keep the last run's display lock through a restart, so their own start fails. The heal clears it.
    await new Promise((r) => setTimeout(r, 1500));
    return this.restartScreen(id);
  }

  /**
   * Runs something that needs the display. When it fails because the display is gone, heals the screen and
   * tries once more; if that doesn't help, fails with a plain sentence instead of scrot's or xdotool's.
   */
  private async onScreen<T>(id: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!displayGone(e)) throw e;
      const heal = await this.healScreen(id, true);
      if (!heal.ok) throw new HttpError(503, SCREEN_STOPPED);
      // A new display starts empty: give Chromium a moment to open on it.
      if (heal.restarted.some((r) => r.includes('Xvfb'))) await new Promise((r) => setTimeout(r, this.chromiumWait));
      try {
        return await fn();
      } catch (e2) {
        throw displayGone(e2) ? new HttpError(503, SCREEN_STOPPED) : e2;
      }
    }
  }
  checkTicket(ticket: string): Ticket | null {
    const t = this.tickets.get(ticket);
    return t && t.expires > Date.now() ? t : null;
  }

  async downloads(id: string): Promise<string[]> {
    return (await this.files(id)).map((f) => f.name);
  }

  /** Files in the sandbox's Downloads folder, newest first. Half-finished downloads are left out. */
  async files(id: string): Promise<FileInfo[]> {
    const out = await run(this.bin, ['exec', await this.cname(id), 'find', DOWNLOADS, '-maxdepth', '1', '-type', 'f', '-printf', '%T@\t%s\t%f\n']).catch(() => '');
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'))
      .filter((p) => p.length === 3 && !/\.(crdownload|part|tmp)$/.test(p[2]))
      .sort((a, b) => Number(b[0]) - Number(a[0]))
      .slice(0, 50)
      .map((p) => ({ name: p[2], size: Number(p[1]) }));
  }

  /** Runs a command in the sandbox as its desktop user, on its screen. */
  private exec(id: string, cmd: string[], opts: { timeout?: number } = {}) {
    return this.onScreen(id, async () => run(this.bin, ['exec', '-u', 'agent', '-e', 'DISPLAY=:1', '-e', 'HOME=/home/agent', await this.cname(id), ...cmd], opts));
  }

  async screenshot(id: string): Promise<string> {
    return (await this.shell(id, shotScript('/tmp/surfers-shot.jpg'))).toString('base64');
  }

  /** Runs a shell script as the desktop user, on the screen, and returns its output as bytes. */
  private async shell(id: string, script: string): Promise<Buffer> {
    const c = await this.cname(id);
    return this.onScreen(id, () => new Promise<Buffer>((resolve, reject) => {
      execFileBuffer(this.bin, ['exec', '-u', 'agent', '-e', 'DISPLAY=:1', c, 'sh', '-c', script], resolve, reject);
    }));
  }

  /**
   * One agent action, serialised per sandbox so two crew members never fight over the mouse or tabs.
   * A stopped sandbox wakes automatically on demand so scheduled routines and tasks keep working.
   */
  act(id: string, a: ComputerAction, actor?: SandboxActor): Promise<ActionResult> {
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
        return await this.actUnlocked(id, a);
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

  private async actUnlocked(id: string, a: ComputerAction): Promise<ActionResult> {
    // A sandbox that answered moments ago is still running: skip asking Docker (two docker ps) on every step.
    const recent = (this.answeredAt.get(id) || 0) > Date.now() - 20_000;
    if (!recent) await this.ensureRunning(id);
    try {
      const r = await this.actRunning(id, a);
      this.answeredAt.set(id, Date.now());
      return r;
    } catch (e) {
      this.answeredAt.delete(id);
      // Stopped since the last step: wake it the usual way and try once more.
      if (recent && /is not running|No such container/i.test(String((e as { stderr?: string }).stderr || (e as Error).message))) {
        this.ports.delete(id);
        await this.ensureRunning(id);
        return this.actRunning(id, a);
      }
      throw e;
    }
  }

  /** Starts a stopped sandbox (and auto-launches OrbStack/Docker if needed), or says why it can't act. */
  private async ensureRunning(id: string): Promise<void> {
    const d = await this.docker();
    if (d.state === 'stopped') {
      if (d.canOpen && this.autoStartDocker()) {
        this.waking.add(id);
        this.onChange();
        try {
          const ok = await this.ensureDockerRunning();
          if (!ok) throw new HttpError(409, `${d.app || 'Docker'} didn't finish starting in time. Open it and try again.`);
        } finally {
          this.waking.delete(id);
          this.onChange();
        }
      } else {
        throw new HttpError(409, `${d.app || 'Docker'} isn't running. Open it and try again.`);
      }
    }
    const { state } = (await this.list()).find((s) => s.id === id) || { state: 'missing' };
    if (state === 'stopped') {
      this.waking.add(id);
      this.onChange();
      try {
        await this.start(id);
        await this.healScreen(id, true);
        if (this.chromiumWait > 0) await new Promise((r) => setTimeout(r, Math.min(this.chromiumWait, 1500)));
      } finally {
        this.waking.delete(id);
        this.onChange();
      }
    } else if (state !== 'running') {
      throw new HttpError(409, state === 'missing' ? 'No such sandbox' : 'The sandbox is ' + state + '. Start it first.');
    } else {
      await this.setNetwork(id);
    }
  }

  private async actRunning(id: string, a: ComputerAction): Promise<ActionResult> {
    const desk = this.desktop(id);
    const screen = await desk.act(a);
    if (screen) return screen;
    const after = async (text: string, wait = 600) => ({ text, image: await desk.look(wait, 6) });
    switch (a.action) {
      case 'exec': {
        const saved = this.loadKnown().sandboxes.find((k) => k.id === id);
        if (!saved?.shell) throw new HttpError(403, 'Shell access is turned off for this sandbox. Turn it on in Settings → Computers.');
        const res = await this.execShell(id, a.command, a.timeout);
        const out = [res.stdout, res.stderr ? `[stderr]\n${res.stderr}` : ''].filter(Boolean).join('\n').trim();
        const header = res.timedOut ? `Timed out (exit ${res.exitCode}).` : `Exit ${res.exitCode}.`;
        return { text: out ? `${header}\n${out}` : header };
      }
      case 'files': {
        const files = await this.files(id);
        return { text: files.length ? files.map((f) => `${f.name} (${size(f.size)})`).join('\n') : 'Downloads is empty.' };
      }
      case 'open_file': {
        const name = safeName(a.name);
        if (!(await this.files(id)).some((f) => f.name === name)) throw new HttpError(404, 'No file called ' + name + ' in Downloads');
        // PDFs go straight to MuPDF; anything else to whatever the desktop has for it.
        const opener = /\.pdf$/i.test(name) ? 'mupdf' : 'xdg-open';
        await this.exec(id, ['sh', '-c', 'cd "$1" && (nohup "$2" "$3" >/dev/null 2>&1 &)', '_', DOWNLOADS, opener, name]);
        return after('Opened ' + name + '.', 800);
      }
      case 'read_file': {
        const name = safeName(a.name);
        const f = (await this.files(id)).find((x) => x.name === name);
        if (!f) throw new HttpError(404, 'No file called ' + name + ' in Downloads');
        if (f.size > MAX_FILE) throw new HttpError(413, 'Files over 20 MB are not copied yet');
        const c = await this.cname(id);
        const buf = await new Promise<Buffer>((resolve, reject) => execFileBuffer(this.bin, ['exec', c, 'cat', DOWNLOADS + '/' + name], resolve, reject));
        return { text: `${name} (${size(f.size)})`, file: buf.toString('base64') };
      }
      case 'write_file': {
        const want = safeName(a.name);
        const buf = Buffer.from(String(a.file || ''), 'base64');
        if (buf.length > MAX_FILE) throw new HttpError(413, 'Files over 20 MB are not copied yet');
        const taken = new Set((await run(this.bin, ['exec', await this.cname(id), 'ls', '-A', DOWNLOADS]).catch(() => '')).split('\n'));
        // The same file copied again (a second try at a form) reuses the copy; a different file with that name gets " (2)".
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        const same = async (n: string) => (await run(this.bin, ['exec', await this.cname(id), 'sha256sum', DOWNLOADS + '/' + n]).catch(() => '')).startsWith(hash);
        let name = want;
        for (let n = 2; taken.has(name); n++) {
          if (await same(name)) return { text: `${name} (${size(buf.length)}) is already in Downloads.`, name };
          name = want.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        }
        // As the desktop user, so its apps and Chromium's file dialog can open it.
        await run(this.bin, ['exec', '-i', '-u', 'agent', await this.cname(id), 'sh', '-c', 'cat > "$1"', '_', DOWNLOADS + '/' + name], { input: buf, timeout: 120_000 });
        return { text: `Copied ${name} (${size(buf.length)}) into Downloads.`, name };
      }
      case 'attach_file': {
        const name = safeName(a.name);
        if (!(await this.files(id)).some((f) => f.name === name)) throw new HttpError(404, 'No file called ' + name + ' in Downloads');
        const page = await this.frontPage(id);
        if (!page)
          throw new HttpError(409, "Chromium is not the window in front. If a file picker window is open, press Escape to close it and try again (or, in the picker, press ctrl+l, type " + DOWNLOADS + '/' + name + ' and press Return).');
        try {
          const fields = await page.fileFields();
          if (!fields.length) return after(`This page has no upload field I can fill (fields inside frames can't be reached). Click the page's upload button, then in the file picker press ctrl+l, type ${DOWNLOADS}/${name} and press Return.`, 100);
          const want = a.field === undefined ? (fields.length === 1 ? 1 : 0) : Math.round(Number(a.field));
          if (!want) return after(`This page has ${fields.length} upload fields, so say which one with field:\n${describeFields(fields)}`, 100);
          if (want < 1 || want > fields.length) throw new HttpError(400, `There is no upload field ${a.field}. This page has:\n${describeFields(fields)}`);
          if (fields[want - 1].disabled) throw new HttpError(409, `Upload field ${want} is turned off on the page right now.`);
          await page.attach(want, DOWNLOADS + '/' + name);
          const f = fields[want - 1];
          return after(`Put ${name} into upload field ${want}${f.label ? ` ("${f.label}")` : ''}. Check the screenshot: the page should now show the file (many sites start uploading it right away).`, 1200);
        } finally {
          page.close();
        }
      }
      default:
        throw new HttpError(400, 'Unknown action');
    }
  }
  /** Runs a Linux shell command inside a running sandbox (used by both the built-in Shell tab and computer_exec). */
  async execShell(id: string, command: string, timeoutMs?: number): Promise<SandboxExecResult> {
    const cmd = String(command || '').trim();
    if (!cmd) throw new HttpError(400, 'Give a command to run');
    if (cmd.length > 8000) throw new HttpError(400, 'Command is too long');
    const c = await this.cname(id);
    const timeout = Math.max(1000, Math.min(120_000, Number(timeoutMs) || 30_000));
    const saved = this.loadKnown().sandboxes.find((k) => k.id === id);
    const userArgs = saved?.attached ? [] : ['-u', 'agent', '-e', 'HOME=/home/agent'];
    return new Promise((resolve) => {
      execFile(
        this.bin,
        ['exec', ...userArgs, '-e', 'DISPLAY=:1', c, 'sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash -lc "$1"; else exec sh -c "$1"; fi', '_', cmd],
        { env: toolEnv(), timeout, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const cap = (s: unknown) => {
            const t = String(s || '');
            return t.length > 32_000 ? t.slice(0, 32_000) + '\n…(truncated)' : t;
          };
          const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
          const exitCode = !e ? 0 : typeof e.code === 'number' ? e.code : 1;
          resolve({ exitCode, stdout: cap(stdout), stderr: cap(stderr), ...(e?.killed ? { timedOut: true } : {}) });
        },
      );
    });
  }

  /** Opens Terminal (a console window on Windows) attached to the sandbox shell, or returns the command to run. */
  async openTerminal(id: string): Promise<{ command: string; opened: boolean }> {
    const c = await this.cname(id);
    const saved = this.loadKnown().sandboxes.find((k) => k.id === id);
    const command = saved?.attached ? `docker exec -it ${c} sh` : `docker exec -it -u agent ${c} bash`;
    if (isWin) return new Promise((resolve) => openConsole({ command }, (e) => resolve({ command, opened: !e })));
    if (process.platform !== 'darwin') return { command, opened: false };
    const escaped = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await run('osascript', ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'], { timeout: 10_000 }).catch(() => undefined);
    return { command, opened: true };
  }

  /** Breakdown of container disk usage: total, Chromium cache, and Downloads. */
  async storage(id: string): Promise<SandboxStorageInfo> {
    const cur = (await this.list()).find((s) => s.id === id);
    if (!cur) throw new HttpError(404, 'No such sandbox');
    let totalBytes = cur.sizeBytes || 0;
    let cacheBytes = 0;
    let downloadsBytes = 0;
    if (cur.state === 'running') {
      const c = await this.cname(id);
      const duScript = `
        sz() { du -sb "$@" 2>/dev/null | awk '{s+=$1} END {print s+0}'; }
        c=$(sz /home/agent/.chromium/Default/Cache /home/agent/.chromium/Default/"Code Cache" /home/agent/.chromium/Default/GPUCache /home/agent/.chromium/Default/"Service Worker"/CacheStorage /home/agent/.cache/chromium)
        d=$(sz /home/agent/Downloads)
        echo "$c $d"
      `;
      const out = await run(this.bin, ['exec', c, 'sh', '-c', duScript], { timeout: 15_000 }).catch(() => '0 0');
      const [cStr, dStr] = out.trim().split(/\s+/);
      cacheBytes = Math.max(0, Number(cStr) || 0);
      downloadsBytes = Math.max(0, Number(dStr) || 0);
    }
    if (totalBytes < cacheBytes + downloadsBytes) totalBytes = cacheBytes + downloadsBytes;
    const baseBytes = Math.max(0, totalBytes - cacheBytes - downloadsBytes);
    return { totalBytes, baseBytes, cacheBytes, downloadsBytes };
  }

  /** Clears Chromium's cache folders while keeping cookies, logins, and Downloads intact. */
  async cleanCache(id: string): Promise<{ freedBytes: number }> {
    const before = await this.storage(id);
    const c = await this.cname(id);
    await run(
      this.bin,
      [
        'exec',
        c,
        'sh',
        '-c',
        'rm -rf /home/agent/.chromium/Default/Cache/* /home/agent/.chromium/Default/"Code Cache"/* /home/agent/.chromium/Default/GPUCache/* /home/agent/.chromium/Default/"Service Worker"/CacheStorage/* /home/agent/.cache/chromium/* /home/agent/.chromium/.org.chromium.Chromium.* 2>/dev/null || true',
      ],
      { timeout: 20_000 },
    );
    this.sizesAt = 0;
    const after = await this.storage(id);
    this.onChange();
    return { freedBytes: Math.max(0, before.cacheBytes - after.cacheBytes) };
  }

  /** Resets Chromium's profile and Downloads to fresh while keeping the container, its name, and crew assignments. */
  async resetBrowser(id: string): Promise<{ ok: true }> {
    const c = await this.cname(id);
    const script = `
      pkill -x chromium 2>/dev/null || pkill -x chrome 2>/dev/null || true
      sleep 0.5
      rm -rf /home/agent/.chromium /home/agent/Downloads/* 2>/dev/null || true
      mkdir -p /home/agent/Downloads /home/agent/.chromium/Default
      touch /home/agent/.chromium/BrowserMetrics /home/agent/.chromium/DeferredBrowserMetrics
      echo '{"download":{"default_directory":"/home/agent/Downloads","prompt_for_download":false,"directory_upgrade":true},"plugins":{"always_open_pdf_externally":true},"browser":{"has_seen_welcome_page":true}}' > /home/agent/.chromium/Default/Preferences
      chown -R agent /home/agent/.chromium /home/agent/Downloads 2>/dev/null || true
    `;
    await run(this.bin, ['exec', c, 'sh', '-c', script], { timeout: 20_000 });
    this.sizesAt = 0;
    this.onChange();
    return { ok: true };
  }

  async saveDownload(id: string, file: string): Promise<{ path: string }> {
    file = safeName(file);
    const dir = path.join(os.homedir(), 'Downloads');
    fs.mkdirSync(dir, { recursive: true });
    let dest = path.join(dir, file);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, file.replace(/(\.[^.]*)?$/, ` (${n})$1`));
    await run(this.bin, ['cp', `${await this.cname(id)}:/home/agent/Downloads/${file}`, dest], { timeout: 120_000 });
    await markDownloaded(dest);
    return { path: dest };
  }
}

function knownView(k: Known): Omit<SandboxView, 'state'> {
  const image = k.image in IMAGE_NAMES ? k.image : 'chromium';
  return {
    id: k.id,
    name: k.name,
    image,
    imageName: k.customImage || IMAGE_NAMES[image],
    ...(k.customImage ? { customImage: k.customImage } : {}),
    ...(k.attached ? { attached: true } : {}),
    containerName: k.containerName || PREFIX + k.id,
    viewport: k.viewport || '1440x900',
    ...(k.shell ? { shell: true } : {}),
    ...(k.localhostBridge ? { localhostBridge: true } : {}),
  };
}

/** Whether the sandbox's screen page answers on this machine. */
async function screenAnswers(port: number): Promise<boolean> {
  if (!port) return false;
  return fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD', signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
}

function safeName(n: unknown): string {
  const s = String(n || '');
  // No folder parts either way round, and none of the characters Windows refuses in a file name.
  if (!s || /[/\\<>:"|?*\x00-\x1f]/.test(s) || s.startsWith('.') || s.length > 255) throw new HttpError(400, 'Give a file name from Downloads');
  return s;
}

function size(n: number) {
  return n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
}

function execFileBuffer(bin: string, args: string[], resolve: (b: Buffer) => void, reject: (e: Error) => void) {
  execFile(bin, args, { env: toolEnv(), encoding: 'buffer', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) return reject(Object.assign(err, { stderr: String(stderr || '') }));
    resolve(stdout as Buffer);
  });
}

export function imageTag(image: SandboxImage, customBase?: string) {
  const ctx = image === 'custom' ? undefined : process.env.SURFERS_SANDBOX_CONTEXT;
  const src = ctx ? 'ctx:' + fs.readFileSync(path.join(ctx, 'Dockerfile'), 'utf8') : dockerfile(image, customBase);
  return `surfers-sandbox-${image}:${crypto.createHash('sha256').update(src).digest('hex').slice(0, 12)}`;
}

function parseLabels(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of s.split(',')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

/** Parses Docker ps --size text like "142MB (virtual 1.24GB)" into total bytes. */
export function parseDockerSize(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const target = s.match(/virtual\s+([\d.]+)\s*([kKmMgGtT]?B)/)?.slice(1) || s.match(/^([\d.]+)\s*([kKmMgGtT]?B)/)?.slice(1);
  if (!target) return undefined;
  const n = Number(target[0]);
  if (!Number.isFinite(n)) return undefined;
  const unit = target[1].toUpperCase();
  const mult: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
  return Math.round(n * (mult[unit] || 1));
}

function shortError(s: string) {
  const lines = s.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  const useful = lines.reverse().find((l) => /error|failed|denied|unable|cannot|could not/i.test(l)) || lines[0] || 'Something went wrong';
  return useful.replace(/^#\d+\s+[\d.]+\s+/, '').slice(0, 200);
}
