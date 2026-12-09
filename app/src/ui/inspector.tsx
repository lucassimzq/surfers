import { useEffect, useMemo, useState } from 'react';
import { backdropRef } from './backdrop';
import type { RecordedCall } from '../shared/types';
import { addUsage, viewCalls, type CallView, type Part, type Usage } from '../shared/recording';
import { api } from './api';
import { useEscape } from './escape';
import { Icon } from './ui';
import { copyText } from './menu';
import { Glide } from './motion';
import { Foam } from './surf';

type Tab = 'request' | 'reply' | 'raw';
const TABS: { id: Tab; label: string }[] = [
  { id: 'request', label: 'Request' },
  { id: 'reply', label: 'Reply' },
  { id: 'raw', label: 'Raw' },
];

const n = (x: number) => x.toLocaleString('en-US');
const seconds = (ms: number) => (ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's');

/**
 * Developer mode: every request one turn sent to the Claude API and every reply, including
 * the side calls the chat never sees. Opened from Inspect under a recorded reply.
 */
export function Inspector({ projectId, rec, closing, onClose }: { projectId: string; rec: string; closing?: boolean; onClose: () => void }) {
  const [calls, setCalls] = useState<RecordedCall[] | null>(null);
  const [error, setError] = useState('');
  const [cur, setCur] = useState(0);
  const [tab, setTab] = useState<Tab>('request');
  const [onlyHidden, setOnlyHidden] = useState(false);
  useEffect(() => {
    api<{ calls: RecordedCall[] }>('GET', `/api/dev/recordings/${projectId}/${rec}`)
      .then((r) => setCalls(r.calls))
      .catch((e) => setError((e as Error).message));
  }, [projectId, rec]);
  useEscape(!closing, onClose);
  const raw = useMemo(() => (calls || []).filter((c) => /^\/v1\/messages(\?|$)/.test(c.path)), [calls]);
  const views = useMemo(() => viewCalls(raw), [raw]);
  // Start on the first main turn rather than a side call.
  useEffect(() => {
    const i = views.findIndex((v) => !v.side);
    if (i > 0) setCur(i);
  }, [views]);
  const v = views[cur];
  const total = addUsage(views.map((x) => x.usage));

  return (
    <div ref={backdropRef} className={'backdrop' + (closing ? ' closing' : '')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog setwin insp" role="dialog" aria-modal="true" aria-label="Requests">
        <Glide items="button" current="[aria-current]" className="set-nav insp-calls" role="navigation" aria-label="Calls">
          <h1>Requests</h1>
          {views.map((c, i) => (
            <button key={i} className={c.side ? 'is-side' : undefined} aria-current={i === cur ? 'true' : undefined} onClick={() => setCur(i)}>
              <span className="insp-call">
                <b>{c.name}</b>
                <span>
                  {c.side ? 'Side call · ' : ''}
                  {c.model.replace(/^claude-/, '')} · {seconds(raw[i].ms)}
                  {c.error ? ' · failed' : ''}
                </span>
              </span>
            </button>
          ))}
          <span style={{ flex: 1 }} />
          {views.length > 0 && (
            <p className="insp-total">
              {views.length} {views.length === 1 ? 'call' : 'calls'} · {n(total.input + total.cacheWrite + total.cacheRead)} in · {n(total.output)} out
            </p>
          )}
        </Glide>
        <div className="set-body insp-body">
          <div className="insp-head">
            <div className="set-seg" role="tablist" aria-label="Show">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            {tab !== 'raw' && (
              <label className="insp-only">
                Only what the chat hid
                <input type="checkbox" role="switch" className="cm-switch" checked={onlyHidden} onChange={(e) => setOnlyHidden(e.target.checked)} />
              </label>
            )}
            <button className="iconbtn" aria-label="Close" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </div>
          <div className="set-detail insp-detail">
            {error ? (
              <p className="muted">{error}</p>
            ) : !calls ? (
              <Foam rows={5} />
            ) : !v ? (
              <p className="muted">Nothing was recorded for this turn. Recording may have been turned off, or the turn ended before a call finished.</p>
            ) : tab === 'request' ? (
              <RequestTab v={v} call={raw[cur]} onlyHidden={onlyHidden} />
            ) : tab === 'reply' ? (
              <ReplyTab v={v} onlyHidden={onlyHidden} />
            ) : (
              <RawTab call={raw[cur]} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Block({ p, open, onlyHidden }: { p: Part; open?: boolean; onlyHidden: boolean }) {
  if (onlyHidden && !p.hidden) return null;
  return (
    <details className="insp-blk" open={open}>
      <summary>
        <Icon name="chev" size={13} sw={1.6} />
        <span className="insp-blk-t">{p.title}</span>
        {p.hidden && <span className="insp-tag">Not in chat</span>}
        {p.meta && <span className="insp-meta">{p.meta}</span>}
      </summary>
      <pre>{p.text || '(empty)'}</pre>
    </details>
  );
}

function Section({ title, parts, onlyHidden, note }: { title: string; parts: Part[]; onlyHidden: boolean; note?: string }) {
  const shown = onlyHidden ? parts.filter((p) => p.hidden) : parts;
  if (!shown.length) return null;
  return (
    <div className="insp-sec">
      <div className="gcap">
        <span>{title}</span>
        <span>{note ?? shown.length}</span>
      </div>
      {shown.map((p, i) => (
        <Block key={i} p={p} onlyHidden={onlyHidden} />
      ))}
    </div>
  );
}

function RequestTab({ v, call, onlyHidden }: { v: CallView; call: RecordedCall; onlyHidden: boolean }) {
  return (
    <div className="set-narrow insp-narrow">
      {v.side && <p className="insp-note">The Claude Code process made this call on its own. The chat and the SDK never see it.</p>}
      {v.error && <p className="insp-note is-err">{v.error}</p>}
      <dl className="insp-kv">
        {v.settings.map(([k, val]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
        <div>
          <dt>sent</dt>
          <dd>
            {call.method} {call.path} · {call.status ?? 'no reply'} · {seconds(call.ms)}
          </dd>
        </div>
      </dl>
      <Section title="System prompt" parts={v.system} onlyHidden={onlyHidden} note={v.system.length > 1 ? `${v.system.length} parts` : ''} />
      <Section title="Tools" parts={v.tools} onlyHidden={onlyHidden} />
      <Section title="Messages" parts={v.messages} onlyHidden={onlyHidden} note={`${v.messages.length}, the whole history`} />
    </div>
  );
}

function UsageRow({ u }: { u: Usage }) {
  const cells: [number, string][] = [
    [u.input, 'input'],
    [u.cacheWrite, 'cache write'],
    [u.cacheRead, 'cache read'],
    [u.output, 'output'],
  ];
  return (
    <div className="insp-usage">
      {cells.map(([x, l]) => (
        <div key={l}>
          <b>{n(x)}</b>
          <span>{l}</span>
        </div>
      ))}
    </div>
  );
}

function ReplyTab({ v, onlyHidden }: { v: CallView; onlyHidden: boolean }) {
  return (
    <div className="set-narrow insp-narrow">
      {v.error && <p className="insp-note is-err">{v.error}</p>}
      <UsageRow u={v.usage} />
      <p className="insp-line">
        Tokens <span className="insp-tag">Not in chat</span>
        {v.stop && <> · stopped: <code>{v.stop}</code></>}
        {v.requestId && <> · <code>{v.requestId}</code></>}
      </p>
      {v.reply.length ? v.reply.map((p, i) => <Block key={i} p={p} open={!onlyHidden || p.hidden} onlyHidden={onlyHidden} />) : <p className="muted">No content in this reply.</p>}
      {!v.side && <p className="insp-note">Tool calls show in the chat only as a one-line step. Which parts the chat showed is worked out from their kind, so treat the tags as a close guide.</p>}
    </div>
  );
}

const COPY_NOTE = '// Recorded by Surfers. API keys and saved secrets were removed. File contents and command output were not.\n';

function RawTab({ call }: { call: RecordedCall }) {
  const [copied, setCopied] = useState(false);
  const pretty = (s: string) => {
    try {
      return JSON.stringify(JSON.parse(s), null, 2);
    } catch {
      return s;
    }
  };
  const text = JSON.stringify({ ...call, reqBody: undefined, resBody: undefined }, null, 2) + '\n\n// Request body\n' + pretty(call.reqBody) + '\n\n// Reply body\n' + pretty(call.resBody);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="insp-raw">
      <div className="insp-raw-h">
        <span className="muted">Exactly what was sent and received, with keys and saved secrets taken out.</span>
        <button className="btn small quiet" onClick={() => void copyText(COPY_NOTE + text).then(setCopied)}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{text}</pre>
    </div>
  );
}
