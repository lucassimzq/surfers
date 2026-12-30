/** Several accounts of one app in Settings: their names, what agents may do with each, and adding one to your own servers. */
import { useState } from 'react';
import { ACCOUNT_MAX, appName, limitOf } from '../shared/app-accounts';
import type { McpLimit, McpServer } from '../shared/types';
import { api } from './api';
import { useEscape } from './escape';
import { vault } from './platform';

export const LIMIT_LABEL: Record<McpLimit, string> = { all: 'Everything', ask: 'Ask before changes', read: 'Read only' };
const LIMIT_HELP: Record<McpLimit, string> = { all: 'Reads and changes', ask: 'Reads freely. Each change waits for your OK', read: 'Changes are blocked' };

/** Beside an account in a list, only when it's limited. */
export function limitWord(s: McpServer): string {
  const l = limitOf(s);
  return l === 'all' ? '' : l === 'ask' ? 'Asks first' : 'Read only';
}

export function LimitPick({ value, onPick, disabled }: { value: McpLimit; onPick: (l: McpLimit) => void; disabled?: boolean }) {
  return (
    <div>
      <div className="gcap"><span>What agents may do</span></div>
      <div className="group" role="radiogroup" aria-label="What agents may do">
        {(Object.keys(LIMIT_LABEL) as McpLimit[]).map((l) => (
          <button key={l} type="button" role="radio" aria-checked={value === l} className="grow set-li acct-limit" disabled={disabled} onClick={() => value !== l && onPick(l)} data-limit={l}>
            <span className="acct-radio" aria-hidden="true" />
            <span className="frow-name set-stack"><b>{LIMIT_LABEL[l]}</b><span>{LIMIT_HELP[l]}</span></span>
          </button>
        ))}
      </div>
    </div>
  );
}

export interface AccountDraft {
  account: string;
  current: string;
  limit: McpLimit;
}
export const NEW_ACCOUNT: AccountDraft = { account: '', current: '', limit: 'all' };

/** The account that has no name yet: the only one until now. */
export const unnamed = (have: McpServer[]) => have.find((s) => !s.account);
export const accountReady = (d: AccountDraft, have: McpServer[]) => !!d.account.trim() && (!unnamed(have) || !!d.current.trim());
export const accountBody = (d: AccountDraft, have: McpServer[]) => ({ account: d.account, ...(unnamed(have) ? { current: d.current } : {}), limit: d.limit });

/** What to call the new account, and the one you had when it has no name yet. */
export function AccountNames({ have, draft, onDraft, disabled, onEnter }: { have: McpServer[]; draft: AccountDraft; onDraft: (d: AccountDraft) => void; disabled?: boolean; onEnter?: () => void }) {
  const first = unnamed(have);
  const field = (id: 'current' | 'account', label: string, placeholder: string, auto: boolean) => (
    <div className="grow">
      <label className="lbl" htmlFor={'acct-' + id}>{label}</label>
      <input id={'acct-' + id} className="set-field" placeholder={placeholder} maxLength={ACCOUNT_MAX} value={draft[id]} autoFocus={auto} disabled={disabled} autoComplete="off" onChange={(e) => onDraft({ ...draft, [id]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && onEnter?.()} />
    </div>
  );
  return (
    <div className="group acct-names">
      {first && field('current', 'Current one', 'Like Non-prod', true)}
      {field('account', 'New account', first ? 'Like Prod' : 'Like Staging', !first)}
    </div>
  );
}

export const OFF_FOR_NOW = 'Off for every crew member until you turn it on for them.';

/** Another account of a server you added yourself: the same address or command unless you change it, with its own secrets. */
export function OwnAccountSheet({ from, have, onClose, onDone, onSignIn }: { from: McpServer; have: McpServer[]; onClose: () => void; onDone: (id: string) => void; onSignIn: (id: string) => void }) {
  const name = appName(from);
  const remote = from.kind === 'remote';
  const line = [from.command || '', ...(from.args || [])].map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ');
  const [draft, setDraft] = useState(NEW_ACCOUNT);
  const [where, setWhere] = useState(remote ? from.url || '' : line);
  const [token, setToken] = useState('');
  const keys = from.secrets.filter((k) => !(remote && k === 'Authorization'));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEscape(true, () => !busy && onClose());
  const ready = accountReady(draft, have) && !!where.trim();
  const go = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setErr('');
    try {
      const s = await api<McpServer>('POST', `/api/mcp/${from.id}/accounts`, {
        ...accountBody(draft, have),
        ...(remote ? { url: where, ...(token.trim() ? { token } : {}) } : where !== line ? { commandLine: where } : {}),
        secrets: values,
      });
      if (s.auth === 'oauth') onSignIn(s.id);
      else onDone(s.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const secret = (id: string, label: string, value: string, set: (v: string) => void) => (
    <div className="grow" key={id}>
      <label className={'lbl' + (label === 'Token' ? '' : ' mono')} htmlFor={id}>{label}</label>
      <input id={id} className="set-field mono" type="password" placeholder={label === 'Token' && from.auth === 'oauth' ? 'Optional. Empty signs in' : 'Value'} value={value} disabled={busy} autoComplete="off" onChange={(e) => set(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void go()} />
    </div>
  );
  return (
    <div className="mcp-scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="mcp-sheet" role="dialog" aria-modal="true" aria-label={`Add another ${name} account`} data-own-account>
        <h2>Add another {name} account</h2>
        <AccountNames have={have} draft={draft} onDraft={setDraft} disabled={busy} onEnter={() => void go()} />
        <div className="group">
          <div className="grow">
            <label className="lbl" htmlFor="acct-where">{remote ? 'URL' : 'Command'}</label>
            <input id="acct-where" className="set-field mono" value={where} disabled={busy} autoComplete="off" spellCheck={false} onChange={(e) => setWhere(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void go()} />
          </div>
          {remote && secret('acct-token', 'Token', token, setToken)}
          {keys.map((k) => secret('acct-s-' + k, k, values[k] || '', (v) => setValues({ ...values, [k]: v })))}
        </div>
        <LimitPick value={draft.limit} onPick={(limit) => setDraft({ ...draft, limit })} disabled={busy} />
        <p className="acct-note">Secrets are kept in {vault('your Keychain')}. {OFF_FOR_NOW}</p>
        {err && <p className="confirm-err" role="alert" style={{ color: 'var(--del)', fontSize: 13 }}>{err}</p>}
        <div className="mcp-sheet-foot">
          <button className="btn small quiet" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn small" disabled={busy || !ready} aria-busy={busy || undefined} onClick={() => void go()} data-connect>
            {busy && <span className="btn-spin" aria-hidden="true" />}
            {busy ? 'Adding…' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}
