// Forms: an agent asks several questions at once and gets each answer back by question.
// The agent calls ask_form with a FormSpec; the app shows it as a step-by-step card in the chat
// (and as a sheet on the phone). Your draft is kept on the message as you type. Sending turns the
// draft into FormAnswers and starts the agent's next turn with them.
import { z } from 'zod';
import { FORM_FIELDS } from '../shared/types.js';
import type { FormAnswer, FormDraftAnswer, FormQuestion, FormSpec, FormState, FormValue } from '../shared/types.js';
import { answerText, questionsOf } from '../shared/forms.js';
export { answersFrom, questionsOf } from '../shared/forms.js';

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 40;
const MAX_SECTIONS = 10;

const value = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.record(z.string(), z.union([z.string(), z.number(), z.null()]))]);

/** The ask_form tool's input. Descriptions are what the agent reads. */
export const formShape = {
  title: z.string().describe('What the form is for, in a few words, like "A few details before I fill the forms"'),
  intro: z.string().optional().describe('Optional one sentence shown under the title'),
  sections: z
    .array(
      z.object({
        title: z.string().describe('Short group name, like "Contact" or "Pay and timing". Each section is one step the owner pages through.'),
        questions: z.array(
          z.object({
            id: z.string().describe('Short unique key, like "phone". The answer comes back under it.'),
            label: z.string().describe('The question as a short label, like "Phone number"'),
            type: z.enum(FORM_FIELDS).describe(
              'text: one line. long: a paragraph. choice: pick one of options. multi: pick any of options. yesno. number. money: an amount or range in currency. phone. address: street, city, state, postcode. duration: a number of days, weeks or months. date.',
            ),
            help: z.string().optional().describe('One short line: why you ask, or the format you need'),
            options: z.array(z.string()).optional().describe('choice and multi only'),
            other: z.boolean().optional().describe('choice and multi: also offer "Other" with a text box'),
            recommended: z.string().optional().describe('choice: the option you recommend'),
            guess: value.optional().describe('Your guess, only when you have real grounds (something the owner said or a file you read). Never invent personal facts. Shape follows the type: string, string[] for multi, boolean for yesno, number, {min,max} for money, {amount,unit} for duration, {street,city,state,postcode} for address.'),
            guess_source: z.string().optional().describe('Where the guess came from, like "from your CV". Required with guess.'),
            suggestions: z.array(z.object({ label: z.string(), value })).max(4).optional().describe('Tap-to-fill values for things you should not guess, like a posted pay band'),
            optional: z.boolean().optional(),
            prefer_not: z.boolean().optional().describe('Offer "Prefer not to say". Only where declining is reasonable, like pronouns or current salary.'),
            currency: z.string().optional().describe('money: currency code, like NZD'),
            per: z.enum(['year', 'month', 'either']).optional().describe('money: per year, per month, or let the owner pick'),
            followup: z.string().optional().describe('yesno: a question shown in a text box when the answer is Yes, like "Who, and where?"'),
          }),
        ),
      }),
    )
    .describe('Two to six questions per section'),
};

type RawSpec = z.infer<z.ZodObject<typeof formShape>>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const clip = (s: unknown, n: number) => String(s ?? '').trim().slice(0, n);

/** Cleans what the agent sent: ids unique, options present for choices, limits kept. Throws a message the agent can act on. */
export function normalizeSpec(raw: RawSpec): FormSpec {
  const seen = new Set<string>();
  let count = 0;
  const sections = (raw.sections || []).slice(0, MAX_SECTIONS).map((s, si) => ({
    title: clip(s.title, 60) || 'Step ' + (si + 1),
    questions: (s.questions || []).map((q, qi): FormQuestion => {
      count++;
      let id = clip(q.id, 40).replace(/[^\w-]/g, '_') || `q${si + 1}_${qi + 1}`;
      while (seen.has(id)) id += '_';
      seen.add(id);
      const type = FORM_FIELDS.includes(q.type) ? q.type : 'text';
      const options = (q.options || []).map((o) => clip(o, 120)).filter(Boolean).slice(0, 12);
      if ((type === 'choice' || type === 'multi') && options.length < 2 && !q.other) throw new Error(`"${q.label}" is a ${type} question, so it needs at least two options.`);
      const out: FormQuestion = { id, label: clip(q.label, 160) || id, type };
      if (q.help) out.help = clip(q.help, 300);
      if (options.length) out.options = [...new Set(options)];
      if (q.other) out.other = true;
      if (q.recommended && options.includes(q.recommended)) out.recommended = q.recommended;
      if (q.guess !== undefined && q.guess !== '' && q.guess !== null) {
        out.guess = q.guess as FormValue;
        out.guessSource = clip(q.guess_source, 80) || 'my guess';
      }
      if (q.suggestions?.length) out.suggestions = q.suggestions.map((x) => ({ label: clip(x.label, 60), value: x.value as FormValue }));
      if (q.optional) out.optional = true;
      if (q.prefer_not) out.preferNot = true;
      if (type === 'money') {
        out.currency = clip(q.currency, 6).toUpperCase() || 'USD';
        out.per = q.per || 'year';
      }
      if (type === 'yesno' && q.followup) out.followup = clip(q.followup, 120);
      return out;
    }),
  })).filter((s) => s.questions.length);
  if (!count) throw new Error('The form has no questions.');
  if (count < MIN_QUESTIONS) {
    throw new Error(
      `A form is only for ${MIN_QUESTIONS} or more structured questions (you sent ${count}). For 1–2 quick questions, just ask in plain chat — or offer a [!CHOOSE] card if there are 2–4 fixed options.`,
    );
  }
  if (count > MAX_QUESTIONS) throw new Error(`A form holds at most ${MAX_QUESTIONS} questions. Ask the most important ones first.`);
  return { title: clip(raw.title, 100) || 'A few questions', ...(raw.intro ? { intro: clip(raw.intro, 300) } : {}), sections };
}

const KEY = 'Skipped means not now: leave that field blank and ask again only if you must. "Prefer not to say" means pick the decline option where a form has one. Not answered means it was left empty.';

/** What the agent's next turn starts with. Only the changed answers when you send a form again. */
export function messageFor(spec: FormSpec, answers: Record<string, FormAnswer>, before?: Record<string, FormAnswer>): string {
  const qs = questionsOf(spec);
  const changed = before ? qs.filter((q) => JSON.stringify(before[q.id]) !== JSON.stringify(answers[q.id])) : qs;
  const counts = { answered: 0, other: 0 };
  for (const q of qs) answers[q.id]?.status === 'answered' ? counts.answered++ : counts.other++;
  const lines: string[] = [];
  let n = 0;
  for (const s of spec.sections) {
    const mine = s.questions.filter((q) => changed.includes(q));
    if (!mine.length) { n += s.questions.length; continue; }
    lines.push('', s.title);
    for (const q of s.questions) {
      n++;
      if (mine.includes(q)) lines.push(`${n}. ${q.label}: ${answerText(q, answers[q.id])}`);
    }
  }
  const json = JSON.stringify(Object.fromEntries(changed.map((q) => [q.id, answers[q.id]])));
  const head = before
    ? `The owner changed ${changed.length} ${changed.length === 1 ? 'answer' : 'answers'} in your form "${spec.title}":`
    : `The owner answered your form "${spec.title}" (${counts.answered} answered, ${counts.other} not):`;
  return `${head}\n${lines.join('\n')}\n\n${KEY}\n\nAs JSON, by question id:\n${json}`;
}

/** Caps what a client may store as a draft, so a stuck client can't grow state.json without end. */
export function cleanDraft(state: FormState, draft: unknown): Record<string, FormDraftAnswer> {
  const ids = new Set(questionsOf(state.spec).map((q) => q.id));
  const out: Record<string, FormDraftAnswer> = {};
  for (const [id, d] of Object.entries(obj(draft))) {
    if (!ids.has(id)) continue;
    const o = obj(d);
    const a: FormDraftAnswer = {};
    if (o.status === 'skipped' || o.status === 'prefer_not') a.status = o.status;
    if (o.value !== undefined) a.value = o.value;
    if (typeof o.detail === 'string') a.detail = o.detail.slice(0, 1000);
    if (o.guess === true) a.guess = true;
    out[id] = a;
  }
  if (JSON.stringify(out).length > 64_000) throw new Error('That draft is too long');
  return out;
}
