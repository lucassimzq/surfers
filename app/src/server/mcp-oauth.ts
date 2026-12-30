/**
 * Browser sign-in for remote MCP servers (the MCP authorization spec: OAuth 2.1 with PKCE).
 *
 * Signing in opens your default browser at the service. When you approve, the service sends the
 * browser back to a one-time listener on this Mac (http://localhost:<port>/callback), and the app
 * trades the code for tokens. Tokens live in the Keychain, one entry per server, and are renewed
 * with the refresh token before they run out.
 *
 * The heavy lifting (discovery, registration, PKCE, refresh) is the MCP SDK's `auth()`.
 * This file supplies the parts it leaves to the app: where to keep things and how to catch the redirect.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Secrets } from './secrets.js';

/** The MCP SDK's auth(), loaded on first use rather than at start. */
const auth: typeof import('@modelcontextprotocol/sdk/client/auth.js').auth = async (...a) => (await import('@modelcontextprotocol/sdk/client/auth.js')).auth(...a);
import { BrowserStep, closingPage as page } from './browser-step.js';
import { type GoogleBroker, missingScopes, newLinkKey, openTokens } from './google-relay.js';

/**
 * Callback ports, tried in order. Fixed (not random) because a service may check the redirect
 * against the exact list we registered, and our client ID document lists these.
 */
export const CALLBACK_PORTS = [33418, 33419, 33420];
const CALLBACK_PATH = '/callback';
const SIGN_IN_TIMEOUT = 10 * 60_000;
/** Renew a token this long before it runs out. */
const EARLY = 60_000;

/**
 * Our OAuth client ID as a Client ID Metadata Document: an https URL serving docs/oauth/client.json.
 * Off until that file is published (for example with GitHub Pages); servers then fall back to
 * Dynamic Client Registration. Set SURFERS_MCP_CLIENT_ID_URL to turn it on.
 */
export function clientIdUrl(): string | undefined {
  const v = process.env.SURFERS_MCP_CLIENT_ID_URL || '';
  return /^https:\/\/[^/]+\/.+/.test(v) ? v : undefined;
}

export function redirectUri(port: number) {
  return `http://localhost:${port}${CALLBACK_PATH}`;
}

/** What one server's Keychain entry holds. */
interface Saved {
  client?: OAuthClientInformationMixed;
  /** via "relay": signed in with Surfers' Google client, so renewing goes through the relay (google-relay.ts). */
  tokens?: OAuthTokens & { expires_at?: number; issuer?: string; via?: 'relay' };
}

export interface SignInTarget {
  id: string;
  url: string;
  /** Scopes to ask for. Left out, the server's own list is used. */
  scopes?: string[];
  /** A client you registered yourself (Google). */
  client?: { client_id: string; client_secret?: string };
  /** Google only gives a refresh token when asked with access_type=offline. */
  google?: boolean;
  /** Surfers' own Google client, through the relay. Signs in with it when there's no `client`; renews what it signed in. */
  broker?: GoogleBroker;
}

export class NeedsSignIn extends Error {
  constructor(msg = 'Sign in again to keep using this server') {
    super(msg);
  }
}

class Provider implements OAuthClientProvider {
  verifier = '';
  readonly stateValue = crypto.randomBytes(16).toString('hex');
  authUrl = '';

  constructor(
    private store: OAuthStore,
    private t: SignInTarget,
    private port: number,
    private open: ((url: string) => void) | null,
  ) {}

  get redirectUrl() {
    return redirectUri(this.port);
  }

  get clientMetadataUrl() {
    return this.t.client ? undefined : clientIdUrl();
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Surfers',
      client_uri: 'https://github.com/lucassimzq/surfers',
      redirect_uris: CALLBACK_PORTS.flatMap((p) => [redirectUri(p), `http://127.0.0.1:${p}${CALLBACK_PATH}`]),
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.t.scopes ? { scope: this.t.scopes.join(' ') } : {}),
    };
  }

  state() {
    return this.stateValue;
  }

  async clientInformation() {
    if (this.t.client) return this.t.client;
    return (await this.store.load(this.t.id)).client;
  }

  async saveClientInformation(info: OAuthClientInformationMixed) {
    if (this.t.client) return;
    await this.store.update(this.t.id, (s) => ({ ...s, client: info }));
  }

  async tokens() {
    return (await this.store.load(this.t.id)).tokens;
  }

  async saveTokens(tokens: OAuthTokens & { issuer?: string }) {
    await this.store.update(this.t.id, (s) => ({
      ...s,
      tokens: {
        ...tokens,
        // Some services (Google) don't send a new refresh token when renewing. Keep the old one.
        refresh_token: tokens.refresh_token || s.tokens?.refresh_token,
        expires_at: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined,
      },
    }));
  }

  redirectToAuthorization(url: URL) {
    // During a renewal nobody is watching, so never open a browser. The caller marks the server "Sign in again".
    if (!this.open) throw new NeedsSignIn();
    if (this.t.google) {
      url.searchParams.set('access_type', 'offline');
      // select_account: a second Google account is picked here, instead of the one the browser used last.
      url.searchParams.set('prompt', 'consent select_account');
    }
    this.authUrl = url.toString();
    this.open(this.authUrl);
  }

  saveCodeVerifier(v: string) {
    this.verifier = v;
  }

  codeVerifier() {
    return this.verifier;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'verifier' || scope === 'discovery') return;
    await this.store.update(this.t.id, (s) => (scope === 'all' ? {} : scope === 'client' ? { ...s, client: undefined } : { ...s, tokens: undefined }));
  }
}

/** One Keychain entry per server, written one at a time so a renewal and a sign-in never clash. */
class OAuthStore {
  private chain = new Map<string, Promise<unknown>>();
  constructor(private secrets: Secrets) {}

  private name(id: string) {
    return `mcp:${id}:oauth` as const;
  }

  async load(id: string): Promise<Saved> {
    const raw = await this.secrets.get(this.name(id));
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Saved;
    } catch {
      return {};
    }
  }

  update(id: string, fn: (s: Saved) => Saved): Promise<void> {
    const next = (this.chain.get(id) || Promise.resolve()).then(async () => {
      const v = fn(await this.load(id));
      if (!v.client && !v.tokens) await this.secrets.remove(this.name(id));
      else await this.secrets.set(this.name(id), JSON.stringify(v));
    });
    this.chain.set(id, next.catch(() => undefined));
    return next;
  }

  clear(id: string) {
    return this.update(id, () => ({}));
  }
}

interface Pending {
  done: (err?: Error) => void;
}

export class McpOAuth {
  readonly store: OAuthStore;
  private pending = new Map<string, Pending>();
  private renewing = new Map<string, Promise<string>>();
  /** Swapped in tests, so nothing opens a real browser. */
  open: (url: string) => void = () => undefined;
  fetchFn: typeof fetch | undefined;

  constructor(secrets: Secrets) {
    this.store = new OAuthStore(secrets);
  }

  async hasTokens(id: string) {
    return !!(await this.store.load(id)).tokens?.access_token;
  }

  /**
   * Starts a sign-in: opens the browser and waits for the redirect in the background.
   * `onDone` runs once it ends, with an error if it failed, was cancelled or timed out.
   * Returns the link it opened, so you can copy it if the browser didn't come up.
   */
  async start(t: SignInTarget, onDone: (err?: Error) => void): Promise<{ url: string } | { signedIn: true }> {
    this.cancel(t.id);
    // A fresh sign-in, so auth() doesn't quietly renew old tokens instead of asking you.
    await this.store.update(t.id, (s) => ({ ...s, tokens: undefined }));
    if (t.broker && !t.client) return this.startViaRelay(t, t.broker, onDone);
    const { servers, port } = await listen();
    let provider!: Provider;
    let finished = false;
    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // Close kept-alive connections too, or the browser's next sign-in could land on this old listener.
      for (const s of servers) {
        s.close();
        setTimeout(() => s.closeAllConnections(), 1000).unref();
      }
      if (this.pending.get(t.id)?.done === finish) this.pending.delete(t.id);
      onDone(err);
    };
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), SIGN_IN_TIMEOUT);
    provider = new Provider(this.store, t, port, (u) => this.open(u));
    for (const s of servers)
      s.on('request', (req, res) => {
        const u = new URL(req.url || '/', 'http://localhost');
        if (u.pathname !== CALLBACK_PATH) {
          res.writeHead(404, { Connection: 'close' }).end();
          return;
        }
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error');
        if (u.searchParams.get('state') !== provider.stateValue) {
          page(res, 400, 'This sign-in link is out of date', 'Go back to Surfers and try again.');
          return;
        }
        if (err || !code) {
          page(res, 200, 'Not connected', 'You can close this tab and go back to Surfers.');
          finish(new Error(err === 'access_denied' ? 'You cancelled the sign-in' : `The service said: ${u.searchParams.get('error_description') || err || 'no code'}`));
          return;
        }
        auth(provider, { serverUrl: t.url, authorizationCode: code, scope: t.scopes?.join(' '), fetchFn: this.fetchFn })
          .then(() => {
            page(res, 200, 'Signed in', 'You can close this tab and go back to Surfers.');
            finish();
          })
          .catch((e: Error) => {
            page(res, 200, 'Sign-in failed', 'Go back to Surfers to see why and try again.');
            finish(new Error(shortOAuthError(e)));
          });
      });
    this.pending.set(t.id, { done: finish });
    try {
      const r = await auth(provider, { serverUrl: t.url, scope: t.scopes?.join(' '), fetchFn: this.fetchFn });
      if (r === 'AUTHORIZED') {
        finish();
        return { signedIn: true };
      }
      return { url: provider.authUrl };
    } catch (e) {
      finish(new Error(shortOAuthError(e as Error)));
      throw new Error(shortOAuthError(e as Error));
    }
  }

  /**
   * Google with Surfers' own client: the relay gives a link to open and sends the browser back here when you're done
   * (browser-step.ts). Its answer is sealed to a key made for this sign-in alone (google-relay.ts).
   */
  private async startViaRelay(t: SignInTarget, broker: GoogleBroker, onDone: (err?: Error) => void): Promise<{ url: string }> {
    const key = newLinkKey();
    let finished = false;
    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      if (this.pending.get(t.id)?.done === cancel) this.pending.delete(t.id);
      onDone(err);
    };
    const step = await BrowserStep.start<OAuthTokens>({
      start: (back) => broker.googleStart(t.scopes || [], key.publicKey, back),
      collect: async (flow, code) => {
        const r = await broker.googleFinish(flow, code);
        return r.status === 'waiting' ? undefined : openTokens(key, flow, r.epk, r.sealed);
      },
      done: async (tokens) => {
        if (missingScopes(t.scopes, tokens.scope).length) throw new Error('Google didn’t give access to everything this needs. Sign in again and leave every box ticked.');
        await this.saveRelayTokens(t.id, tokens);
        finish();
      },
      failed: (message) => finish(new Error(shortOAuthError(new Error(message)))),
      title: 'Google is connected',
      timedOut: 'Sign-in timed out. Try again.',
    });
    const cancel = (err?: Error) => {
      step.cancel();
      finish(err);
    };
    this.pending.set(t.id, { done: cancel });
    this.open(step.url);
    return { url: step.url };
  }

  private saveRelayTokens(id: string, tokens: OAuthTokens) {
    return this.store.update(id, (s) => ({
      ...s,
      tokens: {
        ...tokens,
        refresh_token: tokens.refresh_token || s.tokens?.refresh_token,
        expires_at: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined,
        via: 'relay',
      },
    }));
  }

  cancel(id: string) {
    const p = this.pending.get(id);
    if (p) p.done(new Error('Cancelled'));
  }

  waiting(id: string) {
    return this.pending.has(id);
  }

  async signOut(id: string) {
    this.cancel(id);
    await this.store.clear(id);
  }

  /**
   * A token that is good for at least another minute, renewed if needed.
   * `force` renews even if it looks fine (the server just said 401).
   * Throws NeedsSignIn when there's no sign-in or it can't be renewed.
   */
  async accessToken(t: SignInTarget, force = false): Promise<string> {
    const tokens = (await this.store.load(t.id)).tokens;
    if (!tokens?.access_token) throw new NeedsSignIn('Not signed in');
    const fresh = !tokens.expires_at || tokens.expires_at - Date.now() > EARLY;
    if (fresh && !force) return tokens.access_token;
    if (!tokens.refresh_token) {
      if (fresh) throw new NeedsSignIn();
      throw new NeedsSignIn('The sign-in ran out and this service gave no way to renew it');
    }
    // One renewal at a time per server; everyone waiting shares it.
    const running = this.renewing.get(t.id);
    if (running) return running;
    const job = (async () => {
      if (tokens.via === 'relay') {
        if (!t.broker) throw new NeedsSignIn('Sign in to Surfers in Settings, Account to keep using this server');
        let next: OAuthTokens;
        try {
          next = await t.broker.googleRefresh(tokens.refresh_token!);
        } catch (e) {
          throw new NeedsSignIn(`Couldn't renew the sign-in: ${shortOAuthError(e as Error)}`);
        }
        await this.saveRelayTokens(t.id, next);
        return next.access_token;
      }
      const provider = new Provider(this.store, t, CALLBACK_PORTS[0], null);
      try {
        await auth(provider, { serverUrl: t.url, scope: t.scopes?.join(' '), fetchFn: this.fetchFn });
      } catch (e) {
        if (e instanceof NeedsSignIn) throw e;
        throw new NeedsSignIn(`Couldn't renew the sign-in: ${shortOAuthError(e as Error)}`);
      }
      const now = (await this.store.load(t.id)).tokens;
      if (!now?.access_token) throw new NeedsSignIn();
      return now.access_token;
    })();
    this.renewing.set(t.id, job);
    try {
      return await job;
    } finally {
      this.renewing.delete(t.id);
    }
  }

  stop() {
    for (const id of [...this.pending.keys()]) this.cancel(id);
  }
}

/** Listens on the first free callback port, on both loopback addresses (browsers may pick either for "localhost"). */
async function listen(): Promise<{ servers: http.Server[]; port: number }> {
  for (const port of CALLBACK_PORTS) {
    const v4 = http.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        v4.once('error', reject);
        v4.listen(port, '127.0.0.1', resolve);
      });
    } catch {
      continue;
    }
    const servers = [v4];
    const v6 = http.createServer();
    await new Promise<void>((resolve) => {
      v6.once('error', () => resolve());
      v6.listen(port, '::1', () => {
        servers.push(v6);
        resolve();
      });
    });
    return { servers, port: (v4.address() as AddressInfo).port };
  }
  throw new Error(`Ports ${CALLBACK_PORTS.join(', ')} are all busy, so the sign-in can't come back to the app. Close whatever uses them and try again.`);
}

export function shortOAuthError(e: Error): string {
  const m = (e && e.message) || String(e);
  if (/ECONNREFUSED|ENOTFOUND|fetch failed/i.test(m)) return "Couldn't reach the service";
  if (/does not support dynamic client registration|registration_endpoint/i.test(m))
    return "This service doesn't let new apps sign in on their own yet. Paste a token instead.";
  if (/PKCE|code_challenge/i.test(m)) return "This service's sign-in doesn't support PKCE, so the app won't use it";
  return m.length > 200 ? m.slice(0, 197) + '…' : m;
}
