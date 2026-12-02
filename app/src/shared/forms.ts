// Form answers: shared by the sidecar (what goes back to the agent) and the window (progress, the sent summary).
import type { FormAnswer, FormDraftAnswer, FormQuestion, FormSpec, FormValue } from './types.js';

export const questionsOf = (spec: FormSpec) => spec.sections.flatMap((s) => s.questions);

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v ?? '').replace(/[,\s]/g, '').toLowerCase();
  if (!s) return null;
  const m = s.match(/^(-?\d*\.?\d+)(k|m)?$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1);
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** One field's value in its final shape, or null when it is empty. */
export function cleanValue(q: FormQuestion, v: unknown): FormValue | null {
  switch (q.type) {
    case 'text': case 'long': case 'phone': case 'date': case 'choice': {
      const s = str(v).slice(0, 4000);
      return s || null;
    }
    case 'multi': {
      const a = (Array.isArray(v) ? v : []).map(str).filter(Boolean);
      return a.length ? [...new Set(a)] : null;
    }
    case 'yesno':
      return typeof v === 'boolean' ? v : v === 'Yes' ? true : v === 'No' ? false : null;
    case 'number':
      return num(v);
    case 'money': {
      const o = obj(v);
      const min = num(o.min);
      if (min === null) return null;
      const max = num(o.max);
      const per = o.per === 'month' || o.per === 'year' ? o.per : q.per === 'month' ? 'month' : 'year';
      return { min, max: max !== null && max > min ? max : null, per, currency: q.currency || 'USD' };
    }
    case 'duration': {
      const o = obj(v);
      const amount = num(o.amount);
      if (amount === null) return null;
      const unit = ['days', 'weeks', 'months'].includes(String(o.unit)) ? String(o.unit) : 'weeks';
      return { amount, unit };
    }
    case 'address': {
      const o = obj(v);
      const a = { street: str(o.street), city: str(o.city), state: str(o.state), postcode: str(o.postcode) };
      return Object.values(a).some(Boolean) ? a : null;
    }
  }
}

/** A field as it stands: your draft, or the agent's guess while you haven't touched it. */
export function draftOf(q: FormQuestion, draft: Record<string, FormDraftAnswer> = {}): FormDraftAnswer {
  return draft[q.id] ?? (q.guess !== undefined ? { value: q.guess, guess: true } : {});
}

/** Your draft turned into answers. Fields you never touched start from the agent's guess. */
export function answersFrom(spec: FormSpec, draft: Record<string, FormDraftAnswer> = {}): Record<string, FormAnswer> {
  const out: Record<string, FormAnswer> = {};
  for (const q of questionsOf(spec)) {
    const d = draftOf(q, draft);
    if (d.status === 'skipped') out[q.id] = { status: 'skipped' };
    else if (d.status === 'prefer_not' && q.preferNot) out[q.id] = { status: 'prefer_not' };
    else {
      // multi: what you typed under "Other" counts as one more pick.
      const raw = q.type === 'multi' && q.other && str(d.detail) ? [...(Array.isArray(d.value) ? d.value : []), str(d.detail)] : d.value;
      const v = cleanValue(q, raw);
      if (v === null) out[q.id] = { status: 'unanswered' };
      else {
        const a: FormAnswer = { status: 'answered', value: v };
        const detail = q.type === 'yesno' && v === true ? str(d.detail).slice(0, 1000) : '';
        if (detail) a.detail = detail;
        if (d.guess) a.keptGuess = true;
        out[q.id] = a;
      }
    }
  }
  return out;
}

const money = (n: number) => (n >= 1000 && n % 1000 === 0 ? n / 1000 + 'K' : n.toLocaleString('en'));

/** One answer in words, as the owner would say it. */
export function answerText(q: FormQuestion, a: FormAnswer): string {
  if (a.status === 'skipped') return 'skipped';
  if (a.status === 'prefer_not') return 'prefer not to say';
  if (a.status === 'unanswered') return 'not answered';
  const v = a.value;
  let s: string;
  switch (q.type) {
    case 'multi': s = (v as string[]).join(', '); break;
    case 'yesno': s = (v ? 'Yes' : 'No') + (a.detail ? ': ' + a.detail : ''); break;
    case 'money': {
      const o = v as { min: number; max: number | null; per: string; currency: string };
      s = `${o.currency} ${money(o.min)}${o.max ? ' to ' + money(o.max) : ''} per ${o.per}`;
      break;
    }
    case 'duration': { const o = v as { amount: number; unit: string }; s = `${o.amount} ${o.amount === 1 ? o.unit.replace(/s$/, '') : o.unit}`; break; }
    case 'address': s = Object.values(v as Record<string, string>).filter(Boolean).join(', '); break;
    default: s = String(v);
  }
  return s + (a.keptGuess ? ' (kept your guess)' : '');
}

