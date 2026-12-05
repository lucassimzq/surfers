import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, FAKE_FORM } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { messageFor, normalizeSpec } from '../src/server/forms';
import { answersFrom } from '../src/shared/forms';

describe('form answers', () => {
  const spec = normalizeSpec(FAKE_FORM as any);

  it('starts from the guesses, and skips what you leave empty', () => {
    const a = answersFrom(spec, {});
    expect(a.name).toEqual({ status: 'answered', value: 'Sim Zhen Quan, preferred name Lucas', keptGuess: true });
    expect(a.address).toEqual({ status: 'answered', value: { street: '', city: 'Kuala Lumpur', state: '', postcode: '' }, keptGuess: true });
    expect(a.phone).toEqual({ status: 'unanswered' });
  });

  it('cleans values into fixed shapes', () => {
    const a = answersFrom(spec, {
      nzd: { value: { min: '150k', max: '190,000', per: 'year' } },
      current: { value: { min: '12000', per: 'month' } },
      notice: { value: { amount: '2', unit: 'months' } },
      arrangement: { value: ['Hybrid', 'Fully remote'] },
      bgcheck: { value: true },
      referrals: { value: true, detail: 'Ana at Xero' },
      pronouns: { status: 'prefer_not' },
      ai: { status: 'skipped' },
    });
    expect(a.nzd.value).toEqual({ min: 150000, max: 190000, per: 'year', currency: 'NZD' });
    expect(a.current.value).toEqual({ min: 12000, max: null, per: 'month', currency: 'MYR' });
    expect(a.notice.value).toEqual({ amount: 2, unit: 'months' });
    expect(a.arrangement.value).toEqual(['Hybrid', 'Fully remote']);
    expect(a.referrals).toEqual({ status: 'answered', value: true, detail: 'Ana at Xero' });
    expect(a.pronouns.status).toBe('prefer_not');
    expect(a.ai.status).toBe('skipped');
  });

  it('allows "Prefer not to say" only where the agent offered it', () => {
    expect(answersFrom(spec, { phone: { status: 'prefer_not', value: '+60 1' } }).phone).toEqual({ status: 'answered', value: '+60 1' });
  });

  it('tells the agent each answer by number and as JSON, and only the changes the second time', () => {
    const first = answersFrom(spec, { phone: { value: '+60 12-345 6789' } });
    const text = messageFor(spec, first);
    expect(text).toMatch(/^The owner answered your form "A few details before I fill the forms"/);
    expect(text).toContain('3. Phone number: +60 12-345 6789');
    expect(text).toContain('1. Name on forms: Sim Zhen Quan, preferred name Lucas (kept your guess)');
    expect(text).toContain('"phone":{"status":"answered","value":"+60 12-345 6789"}');
    const second = answersFrom(spec, { phone: { value: '+60 11' } });
    const changed = messageFor(spec, second, first);
    expect(changed).toMatch(/^The owner changed 1 answer/);
    expect(changed).toContain('3. Phone number: +60 11');
    expect(changed).not.toContain('Name on forms');
  });

  it('refuses a choice without options, forms with fewer than 3 questions, and forms that are too long', () => {
    expect(() => normalizeSpec({ title: 'x', sections: [{ title: 'a', questions: [{ id: 'a', label: 'A', type: 'choice', options: ['one'] }] }] } as any)).toThrow('at least two options');
    expect(() => normalizeSpec({ title: 'x', sections: [{ title: 'a', questions: [{ id: 'a', label: 'A', type: 'text' }] }] } as any)).toThrow('3 or more structured questions');
    expect(() => normalizeSpec({ title: 'x', sections: [{ title: 'a', questions: [{ id: 'a', label: 'A', type: 'text' }, { id: 'b', label: 'B', type: 'text' }] }] } as any)).toThrow('3 or more structured questions');
    const many = Array.from({ length: 41 }, (_, i) => ({ id: 'q' + i, label: 'Q', type: 'text' }));
    expect(() => normalizeSpec({ title: 'x', sections: [{ title: 'a', questions: many }] } as any)).toThrow('at most 40');
  });
});

let tmp: string;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('forms in the app', () => {
  it('a bot asks with a form; your draft is kept, and sending starts its next turn with the answers', async () => {
    const b = await api('POST', '/api/projects', { name: 'Jobs', kind: 'bot', job: 'Apply for roles' });
    await api('POST', `/api/projects/${b.id}/messages`, { text: 'send me a questionnaire first' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    const form = s.messages.find((m: any) => m.role === 'form');
    expect(form.form.status).toBe('open');
    expect(form.form.spec.sections).toHaveLength(4);

    await api('POST', `/api/forms/${form.id}/draft`, { draft: { phone: { value: '+60 12' }, junk: { value: 1 } }, step: 1 });
    s = await api('GET', '/api/state');
    const kept = s.messages.find((m: any) => m.id === form.id).form;
    expect(kept.draft).toEqual({ phone: { value: '+60 12' } });
    expect(kept.step).toBe(1);

    await api('POST', `/api/forms/${form.id}/answer`, { draft: { phone: { value: '+60 12' }, pronouns: { status: 'prefer_not' } } });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    const sent = s.messages.find((m: any) => m.id === form.id).form;
    expect(sent.status).toBe('sent');
    expect(sent.answers.phone).toEqual({ status: 'answered', value: '+60 12' });
    expect(sent.answers.pronouns).toEqual({ status: 'prefer_not' });
    // No bubble of its own: the card shows what you sent. The bot read all 13 answers.
    expect(s.messages.filter((m: any) => m.role === 'user').map((m: any) => m.text)).toEqual(['send me a questionnaire first']);
    expect(s.messages.at(-1).text).toContain('13 answers came back');

    // Sending the same again changes nothing; a changed answer sends only that one.
    await expect(api('POST', `/api/forms/${form.id}/answer`, { draft: sent.draft })).rejects.toThrow('Nothing changed');
    await api('POST', `/api/forms/${form.id}/answer`, { draft: { ...sent.draft, phone: { value: '+60 13' } } });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    expect(s.messages.at(-1).text).toContain('1 answer came back');
  });

  it('auto-dismisses an open form when you reply in chat instead of submitting it', async () => {
    const b = await api('POST', '/api/projects', { name: 'Subs', kind: 'bot', job: 'Track subscriptions' });
    await api('POST', `/api/projects/${b.id}/messages`, { text: 'send me a questionnaire first' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    const form = s.messages.find((m: any) => m.role === 'form');
    expect(form.form.status).toBe('open');

    // Reply directly in chat instead of filling the form.
    await api('POST', `/api/projects/${b.id}/messages`, { text: '1. Claude 4 Dec\n2. Grok 4 Dec' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    expect(s.messages.find((m: any) => m.id === form.id).form.status).toBe('dismissed');
  });

  it('a task waits on its form as Needs you, even if you message it meanwhile, and a newer form replaces it', async () => {
    const dir = path.join(tmp, 'notes');
    fs.mkdirSync(dir);
    const p = await api('POST', '/api/projects', { name: 'P', folders: [dir] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'start a task to fill job forms, with a questionnaire for me' });
    await app.orch.idle();
    let s = await api('GET', '/api/state');
    let t = s.tasks[0];
    const form = s.messages.find((m: any) => m.role === 'form' && m.taskId === t.id);
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'form', formId: form.id, text: 'Asked you 13 questions.' });

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'one more form please' });
    await app.orch.idle();
    s = await api('GET', '/api/state');
    t = s.tasks[0];
    expect(t.status).toBe('needs');
    const forms = s.messages.filter((m: any) => m.role === 'form');
    expect(forms.map((m: any) => m.form.status)).toEqual(['withdrawn', 'open']);
    await expect(api('POST', `/api/forms/${form.id}/answer`, {})).rejects.toThrow('newer one');

    await api('POST', `/api/forms/${forms[1].id}/answer`, {});
    await app.orch.idle();
    s = await api('GET', '/api/state');
    t = s.tasks[0];
    expect(t.question).toBeUndefined();
    expect(s.messages.filter((m: any) => m.taskId === t.id && m.role === 'assistant').at(-1).text).toContain('came back by question');
  });

  it('lets your phone save and send forms', async () => {
    const { PHONE_ROUTES } = await import('../src/server/relay-link');
    const ok = (m: string, p: string) => PHONE_ROUTES.some(([mm, re]) => mm === m && re.test(p));
    expect(ok('POST', '/api/forms/m_1/draft')).toBe(true);
    expect(ok('POST', '/api/forms/m_1/answer')).toBe(true);
  });
});

