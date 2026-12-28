import { useEffect, useRef, useState } from 'react';
import type { FormDraftAnswer, FormQuestion, Message } from '../shared/types';
import { answerText, answersFrom, draftOf, questionsOf } from '../shared/forms';
import type { Ctx } from './App';
import { api, apiFor, getActiveRemote } from './api';
import { Icon } from './ui';
import { useAutoHeight } from './motion';

type Draft = Record<string, FormDraftAnswer>;

/**
 * A form an agent asked with ask_form, in the chat. One section per step, so a long questionnaire
 * isn't a wall. Guesses are filled in with a dashed outline until you change them. Anything can be
 * skipped; what you leave empty goes back as not answered. Your draft is kept on the Mac as you type,
 * so the phone opens the same form on the same step.
 */
export function FormCard({ ctx, m, closed }: { ctx: Ctx; m: Message; closed?: boolean }) {
  const form = m.form!;
  const [editing, setEditing] = useState(false);
  const ref = useAutoHeight<HTMLDivElement>();
  if (form.status === 'withdrawn') return <p className="sys">{form.spec.title}: replaced by a newer form.</p>;
  if (form.status === 'dismissed' && !editing) {
    return (
      <div ref={ref} className="fm-skipped-line">
        <span><b>{form.spec.title}</b> · answered in chat</span>
        {!closed && <button type="button" onClick={() => setEditing(true)}>Open form</button>}
      </div>
    );
  }
  if (form.status === 'sent' && !editing) return <div ref={ref}><SentForm m={m} onChange={closed ? undefined : () => setEditing(true)} /></div>;
  return <div ref={ref}><OpenForm ctx={ctx} m={m} onSent={() => setEditing(false)} onCancel={form.status === 'sent' || form.status === 'dismissed' ? () => setEditing(false) : undefined} /></div>;
}

/** Draft saves that must fail in a row before the form says "Not saved": one miss is usually a blip. */
const DRAFT_FAILS = 2;

function OpenForm({ ctx, m, onSent, onCancel }: { ctx: Ctx; m: Message; onSent: () => void; onCancel?: () => void }) {
  const form = m.form!;
  const { spec } = form;
  const [draft, setDraft] = useState<Draft>(() => form.draft || {});
  const [step, setStep] = useState(() => Math.min(form.step || 0, spec.sections.length - 1));
  const [sending, setSending] = useState(false);
  // Saves of the draft that failed in a row: after DRAFT_FAILS the form says its answers aren't saved yet.
  const [draftFails, setDraftFails] = useState(0);
  const edited = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const unsaved = useRef<() => void>();
  const latest = useRef({ draft, step });
  latest.current = { draft, step };

  // The same form answered on the phone: take its draft, unless you are typing here right now.
  const serverDraft = JSON.stringify(form.draft || {});
  useEffect(() => {
    if (Date.now() - edited.current < 2000) return;
    if (serverDraft !== JSON.stringify(latest.current.draft)) setDraft(form.draft || {});
    if (form.step !== undefined && form.step !== latest.current.step) setStep(Math.min(form.step, spec.sections.length - 1));
  }, [serverDraft, form.step]);

  const save = (d: Draft, s: number) => {
    clearTimeout(timer.current);
    // The profile it is filled in, for a save that goes as you switch to another.
    const send = apiFor(getActiveRemote());
    unsaved.current = () => {
      unsaved.current = undefined;
      clearTimeout(timer.current);
      void send('POST', `/api/forms/${m.id}/draft`, { draft: d, step: s }).then(
        () => setDraftFails(0),
        () => setDraftFails((n) => n + 1),
      );
    };
    timer.current = setTimeout(() => unsaved.current?.(), 500);
  };
  // Leaving the chat saves what you just filled in, rather than dropping it.
  useEffect(() => () => unsaved.current?.(), []);

  const set = (id: string, a: FormDraftAnswer) => {
    edited.current = Date.now();
    const d = { ...draft, [id]: a };
    setDraft(d);
    save(d, step);
  };
  const go = (s: number) => {
    setStep(s);
    save(draft, s);
  };

  const qs = questionsOf(spec);
  const answers = answersFrom(spec, draft);
  const done = qs.filter((q) => answers[q.id].status !== 'unanswered').length;
  const guesses = qs.filter((q) => answers[q.id].keptGuess).length;
  const left = qs.length - done;
  const last = step === spec.sections.length - 1;
  const steps = spec.sections.length > 1;
  const showBar = steps || qs.length >= 5;

  const send = async () => {
    if (sending) return;
    clearTimeout(timer.current);
    unsaved.current = undefined;
    setSending(true);
    const ok = await ctx.run(() => api('POST', `/api/forms/${m.id}/answer`, { draft }));
    setSending(false);
    if (ok) onSent();
  };

  let n = 0;
  const numbers = new Map(qs.map((q) => [q.id, ++n]));
  const sec = spec.sections[step];
  const note = [guesses ? `${guesses} ${guesses === 1 ? 'is a guess' : 'are guesses'}` : '', left ? `${left} empty` : ''].filter(Boolean).join(' · ');

  return (
    <div
      className="fm"
      role="form"
      aria-label={spec.title}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          void send();
        }
      }}
    >
      <div className="fm-head">
        <b>{spec.title}</b>
        <span className="fm-meta">{spec.intro || `${qs.length} ${qs.length === 1 ? 'question' : 'questions'}. Skip anything you'd rather not answer.`}</span>
      </div>
      {steps && (
        <div className="fm-steps" role="tablist" aria-label="Steps">
          {spec.sections.map((s, i) => {
            const got = s.questions.filter((q) => answers[q.id].status !== 'unanswered').length;
            return (
              <button key={i} role="tab" aria-selected={i === step} onClick={() => go(i)}>
                {s.title} <span>{got}/{s.questions.length}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className="fm-sec" key={step}>
        {sec.questions.map((q) => (
          <Field key={q.id} q={q} n={numbers.get(q.id)!} a={draftOf(q, draft)} set={(a) => set(q.id, a)} />
        ))}
      </div>
      <div className="fm-foot">
        <div className="fm-prog">
          {showBar ? (
            <>
              <span><b>{done} of {qs.length}</b> done{note ? ' · ' + note : ''}</span>
              <span className="fm-bar"><i style={{ width: (done / qs.length) * 100 + '%' }} /></span>
            </>
          ) : (
            <span className="fm-meta">{done} of {qs.length} filled{guesses ? ` · ${guesses} ${guesses === 1 ? 'guess' : 'guesses'}` : ''}</span>
          )}
          {draftFails >= DRAFT_FAILS && !sending && (
            <span className="fm-unsaved" role="status" data-tip="Your answers so far are only in this window. They save when the app can reach its server again, or when you send them" data-draft-unsaved>
              Not saved
            </span>
          )}
        </div>
        {onCancel && <button className="btn quiet" onClick={onCancel}>Cancel</button>}
        {steps && step > 0 && <button className="btn quiet" onClick={() => go(step - 1)}>Back</button>}
        {steps && !last ? (
          <button className="btn" onClick={() => go(step + 1)}>Next</button>
        ) : (
          <button className="btn" disabled={sending} onClick={() => void send()} title={left ? `${left} empty ${left === 1 ? 'question goes' : 'questions go'} back as not answered` : undefined}>
            {sending ? 'Sending…' : onCancel ? 'Send changes' : 'Send answers'}
          </button>
        )}
      </div>
    </div>
  );
}

function SentForm({ m, onChange }: { m: Message; onChange?: () => void }) {
  const form = m.form!;
  const [open, setOpen] = useState(false);
  const qs = questionsOf(form.spec);
  const answers = form.answers || {};
  const got = qs.filter((q) => answers[q.id]?.status === 'answered').length;
  return (
    <div className="fm sent">
      <div className="fm-sent-top">
        <b>{form.spec.title}</b>
        <span className="fm-meta">Sent · {got} answered{qs.length - got ? `, ${qs.length - got} not` : ''}</span>
        {onChange && <button className="btn quiet small" onClick={onChange}>Change answers</button>}
      </div>
      <button className="linkbtn fm-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chev" size={14} />{open ? 'Hide your answers' : 'Show your answers'}
      </button>
      {open && (
        <dl className="fm-list">
          {qs.map((q) => {
            const a = answers[q.id];
            return [
              <dt key={q.id + 'k'}>{q.label}</dt>,
              <dd key={q.id + 'v'} className={a?.status === 'answered' ? '' : 'faint'}>{a ? answerText(q, a) : 'not answered'}</dd>,
            ];
          })}
        </dl>
      )}
    </div>
  );
}

// ---------- fields ----------

const o = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const s = (v: unknown) => (v === undefined || v === null ? '' : String(v));

function Field({ q, n, a, set }: { q: FormQuestion; n: number; a: FormDraftAnswer; set: (a: FormDraftAnswer) => void }) {
  const out = a.status === 'skipped' || a.status === 'prefer_not';
  const id = 'fm-' + q.id;
  // Any change makes it yours: the dashed "guess" look goes.
  const put = (value: unknown, extra: Partial<FormDraftAnswer> = {}) => set({ value, detail: a.detail, ...extra });
  const g = a.guess ? ' guess' : '';
  return (
    <div className={'fm-q' + (out ? ' out' : '')}>
      <span className="fm-n">{n}</span>
      <div className="fm-qb">
        <div className="fm-qt">
          <label className="fm-label" htmlFor={id}>{q.label}</label>
          {q.optional && <span className="fm-opt">Optional</span>}
          <span className="fm-acts">
            {out ? (
              <>
                <span className="fm-opt">{a.status === 'skipped' ? 'Skipped' : 'Prefer not to say'}</span>
                <button className="fm-lnk" onClick={() => set({ value: a.value, detail: a.detail, guess: a.guess })}>Undo</button>
              </>
            ) : (
              <>
                {q.preferNot && <button className="fm-lnk" onClick={() => set({ ...a, status: 'prefer_not' })}>Prefer not to say</button>}
                <button className="fm-lnk" onClick={() => set({ ...a, status: 'skipped' })}>Skip</button>
              </>
            )}
          </span>
        </div>
        {!out && (
          <>
            {q.help && <div className="fm-help">{q.help}</div>}
            <Input q={q} a={a} id={id} g={g} put={put} set={set} />
            {q.suggestions?.length && isEmpty(a.value) ? (
              <div className="fm-sugg">
                Fill with
                {q.suggestions.map((x, i) => (
                  <button key={i} onClick={() => put(x.value)}>{x.label}</button>
                ))}
              </div>
            ) : null}
            {a.guess && (
              <div className="fm-guess"><span className="fm-gtag">Guess</span>{q.guessSource}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.values(v as object).some((x) => x !== '' && x !== null && x !== undefined));

function Input({ q, a, id, g, put, set }: { q: FormQuestion; a: FormDraftAnswer; id: string; g: string; put: (v: unknown, extra?: Partial<FormDraftAnswer>) => void; set: (a: FormDraftAnswer) => void }) {
  const grow = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 2 + 'px';
  };
  switch (q.type) {
    case 'text':
    case 'phone':
      return <input id={id} className={'fm-in' + g} type={q.type === 'phone' ? 'tel' : 'text'} value={s(a.value)} placeholder={q.type === 'phone' ? '+60 12-345 6789' : 'Your answer'} onChange={(e) => put(e.target.value)} />;
    case 'number':
      return <input id={id} className={'fm-in narrow' + g} inputMode="decimal" value={s(a.value)} placeholder="Number" onChange={(e) => put(e.target.value)} />;
    case 'date':
      return <input id={id} className={'fm-in narrow' + g} type="date" value={s(a.value)} onChange={(e) => put(e.target.value)} />;
    case 'long':
      return <textarea id={id} className={'fm-in' + g} rows={2} value={s(a.value)} placeholder="Your answer" onInput={grow} onChange={(e) => put(e.target.value)} ref={(t) => { if (t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; } }} />;
    case 'choice':
      return <Choice q={q} a={a} id={id} put={put} />;
    case 'multi':
      return <Multi q={q} a={a} id={id} put={put} />;
    case 'yesno': {
      const v = a.value === true || a.value === 'Yes' ? true : a.value === false || a.value === 'No' ? false : undefined;
      return (
        <>
          <div className="fm-cho" role="radiogroup" id={id} aria-label={q.label}>
            {[true, false].map((b) => (
              <button key={String(b)} role="radio" aria-checked={v === b} className={v === b ? g : ''} onClick={() => put(v === b ? undefined : b)}>
                <Icon name="check" size={13} sw={1.8} />{b ? 'Yes' : 'No'}
              </button>
            ))}
          </div>
          {q.followup && v === true && <input className="fm-in" value={s(a.detail)} placeholder={q.followup} aria-label={q.followup} onChange={(e) => set({ value: true, detail: e.target.value })} />}
        </>
      );
    }
    case 'money': {
      const v = o(a.value);
      const cur = q.currency || '';
      const upd = (k: string, x: string) => put({ min: v.min ?? '', max: v.max ?? '', per: v.per ?? (q.per === 'month' ? 'month' : 'year'), [k]: x });
      return (
        <div className="fm-row">
          <label className={'fm-money' + g}><span>{cur}</span><input id={id} inputMode="decimal" value={s(v.min)} placeholder="Amount" onChange={(e) => upd('min', e.target.value)} /></label>
          <span className="fm-to">to</span>
          <label className="fm-money"><span>{cur}</span><input inputMode="decimal" value={s(v.max)} placeholder="Up to (optional)" aria-label={q.label + ', up to'} onChange={(e) => upd('max', e.target.value)} /></label>
          {q.per === 'either' ? (
            <span className="fm-seg" role="radiogroup" aria-label="Per">
              {['month', 'year'].map((p) => (
                <button key={p} role="radio" aria-checked={(v.per || 'year') === p} onClick={() => upd('per', p)}>per {p}</button>
              ))}
            </span>
          ) : (
            <span className="fm-to">per {q.per === 'month' ? 'month' : 'year'}</span>
          )}
        </div>
      );
    }
    case 'duration': {
      const v = o(a.value);
      const upd = (k: string, x: string) => put({ amount: v.amount ?? '', unit: v.unit || 'weeks', [k]: x });
      return (
        <div className="fm-row">
          <input id={id} className={'fm-in narrow' + g} inputMode="decimal" value={s(v.amount)} placeholder="Number" onChange={(e) => upd('amount', e.target.value)} />
          <span className="fm-seg" role="radiogroup" aria-label="Unit">
            {['days', 'weeks', 'months'].map((u) => (
              <button key={u} role="radio" aria-checked={(v.unit || 'weeks') === u} onClick={() => upd('unit', u)}>{u}</button>
            ))}
          </span>
        </div>
      );
    }
    case 'address': {
      const v = o(a.value);
      const upd = (k: string, x: string) => put({ street: v.street ?? '', city: v.city ?? '', state: v.state ?? '', postcode: v.postcode ?? '', [k]: x });
      const box = (k: string, label: string, wide?: boolean) => (
        <input id={k === 'street' ? id : undefined} className={'fm-in' + (wide ? ' wide' : '') + (a.guess && v[k] ? ' guess' : '')} value={s(v[k])} placeholder={label} aria-label={label} onChange={(e) => upd(k, e.target.value)} />
      );
      return <div className="fm-grid">{box('street', 'Street', true)}{box('city', 'City')}{box('state', 'State')}{box('postcode', 'Postcode')}</div>;
    }
  }
}

function Choice({ q, a, id, put }: { q: FormQuestion; a: FormDraftAnswer; id: string; put: (v: unknown, extra?: Partial<FormDraftAnswer>) => void }) {
  const opts = q.options || [];
  const v = s(a.value);
  const isOther = q.other && (a.detail === 'other' || (!!v && !opts.includes(v)));
  return (
    <>
      <div className="fm-cho" role="radiogroup" id={id} aria-label={q.label}>
        {opts.map((x) => {
          const on = v === x && !isOther;
          return (
            <button key={x} role="radio" aria-checked={on} className={on && a.guess ? 'guess' : ''} onClick={() => put(on ? undefined : x, { detail: undefined })}>
              <Icon name="check" size={13} sw={1.8} />{x}
              {q.recommended === x && <small>Recommended</small>}
            </button>
          );
        })}
        {q.other && (
          <button role="radio" aria-checked={!!isOther} onClick={() => put(isOther ? undefined : '', isOther ? {} : { detail: 'other' })}>
            <Icon name="check" size={13} sw={1.8} />Other
          </button>
        )}
      </div>
      {isOther && <input className={'fm-in' + (a.guess ? ' guess' : '')} autoFocus={!v} value={v} placeholder="Type it" aria-label={q.label + ', other'} onChange={(e) => put(e.target.value, { detail: 'other' })} />}
    </>
  );
}

function Multi({ q, a, id, put }: { q: FormQuestion; a: FormDraftAnswer; id: string; put: (v: unknown, extra?: Partial<FormDraftAnswer>) => void }) {
  const list: string[] = Array.isArray(a.value) ? (a.value as string[]) : [];
  const [other, setOther] = useState(!!a.detail);
  return (
    <>
      <div className="fm-cho" role="group" id={id} aria-label={q.label}>
        {(q.options || []).map((x) => {
          const on = list.includes(x);
          return (
            <button key={x} role="checkbox" aria-checked={on} className={on && a.guess ? 'guess' : ''} onClick={() => put(on ? list.filter((y) => y !== x) : [...list, x])}>
              <Icon name="check" size={13} sw={1.8} />{x}
            </button>
          );
        })}
        {q.other && (
          <button role="checkbox" aria-checked={other} onClick={() => { setOther(!other); if (other) put(list, { detail: '' }); }}>
            <Icon name="check" size={13} sw={1.8} />Other
          </button>
        )}
      </div>
      {other && <input className="fm-in" autoFocus value={s(a.detail)} placeholder="Type it" aria-label={q.label + ', other'} onChange={(e) => put(list, { detail: e.target.value })} />}
    </>
  );
}
