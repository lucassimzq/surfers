/**
 * read_statement: a bank or card statement the owner gave (CSV, OFX/QFX, or a PDF's text) as plain rows a crew can
 * keep with data_write: { date (ISO), description, amount (negative = money spent), currency?, balance? }, plus totals.
 *
 * CSV exports differ by bank: the header row may sit under a few lines of account details, dates come as
 * 2026-12-01, 12/01/2026, 01/12/2026, 1 Dec 2026…, and spending is a minus sign, a Debit column, a Type column or
 * a positive number on many card statements (flip_sign). PDF text is read on the Mac with its own PDFKit (or
 * pdfjs-dist when it is installed) and rows are found by pattern; the text lines come back when that finds few.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ToolSpec } from './engine.js';
import { realPath } from './platform.js';
import { osascript, type Osa } from './mac-apps.js';

export interface StatementRow {
  date: string;
  description: string;
  amount: number;
  currency?: string;
  balance?: number;
  category?: string;
}

export interface Statement {
  format: 'csv' | 'ofx' | 'pdf';
  rows: StatementRow[];
  /** PDF text, when rows by pattern found too few (or asked for). */
  lines?: string[];
  notes: string[];
}

const MAX_FILE = 20 * 1024 * 1024;
const MAX_ROWS = 1000;
const MAX_LINES = 600;

// ---------- numbers and dates ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

const month = (s: string) => {
  const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase());
  return i < 0 ? 0 : i + 1;
};

/** Whether this Mac writes dates day first (01/12/2026 for 1 December). */
export function localDayFirst(): boolean {
  const parts = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(2000, 10, 22));
  return parts.findIndex((p) => p.type === 'day') < parts.findIndex((p) => p.type === 'month');
}

/** A statement date as YYYY-MM-DD, or null. year fills in dates written without one (12/01, Dec 1). */
export function parseDate(raw: string, dayFirst = false, year?: number): string | null {
  const s = String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm)?\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4})?$/i, '')
    .trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})$/.exec(s);
  if (m) return m[2] === '.' || dayFirst ? iso(+m[4], +m[3], +m[1]) : iso(+m[4], +m[1], +m[3]);
  m = /^(\d{1,2})[-\s]([A-Za-z]{3,9})\.?,?[-\s]*(\d{2}|\d{4})?$/.exec(s);
  if (m && month(m[2])) return m[3] || year ? iso(m[3] ? +m[3] : year!, month(m[2]), +m[1]) : null;
  m = /^([A-Za-z]{3,9})\.?[-\s](\d{1,2})(?:st|nd|rd|th)?,?[-\s]*(\d{4}|\d{2})?$/.exec(s);
  if (m && month(m[1])) return m[3] || year ? iso(m[3] ? +m[3] : year!, month(m[1]), +m[2]) : null;
  m = /^(\d{1,2})[/.-](\d{1,2})$/.exec(s);
  if (m && year) return dayFirst ? iso(year, +m[2], +m[1]) : iso(year, +m[1], +m[2]);
  return null;
}

/**
 * An amount as written on a statement: $1,234.56, -12.00, (12.00), 12.00-, 1.234,56 €, 45.10 CR, −3,50.
 * cr / dr say which side a CR or DR mark put it on.
 */
export function parseAmount(raw: string): { value: number; mark?: 'cr' | 'dr' } | null {
  let s = String(raw || '').trim();
  if (!s || !/\d/.test(s)) return null;
  let neg = false;
  let mark: 'cr' | 'dr' | undefined;
  const cd = /\b(CR|DR)\.?$/i.exec(s);
  if (cd) {
    mark = cd[1].toLowerCase() as 'cr' | 'dr';
    s = s.slice(0, cd.index).trim();
  }
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[−‒–—]/g, '-');
  if (/^[^\d]*-/.test(s) || /-\s*$/.test(s)) neg = true;
  // What's left must be a currency sign or code, spaces and the number.
  s = s.replace(/[-+\s'  ]/g, '').replace(/^[A-Za-z]{0,3}[^\d.,A-Za-z]{0,2}/, '').replace(/[^\d.,]{0,2}[A-Za-z]{0,3}$/, '');
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lastComma >= 0) s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  else if (s.split('.').length > 2) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = parseFloat(s) * (neg ? -1 : 1);
  return Number.isFinite(value) ? { value, ...(mark ? { mark } : {}) } : null;
}

const round = (n: number) => Math.round(n * 100) / 100;

// ---------- CSV ----------

/** RFC 4180 rows: quotes, doubled quotes, line breaks inside quotes. */
export function csvRows(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (c === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((x) => x)) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x)) rows.push(row);
  return rows;
}

function guessDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  let best = ',';
  let bestScore = -1;
  for (const d of [',', ';', '\t', '|']) {
    // Lines with the same number of cells, the most common number above one: the table's rows.
    const seen = new Map<number, number>();
    for (const l of sample) {
      const n = csvRows(l, d)[0]?.length || 1;
      if (n > 1) seen.set(n, (seen.get(n) || 0) + 1);
    }
    const score = Math.max(0, ...[...seen.entries()].map(([n, times]) => times * 10 + n));
    if (score > bestScore) [best, bestScore] = [d, score];
  }
  return best;
}

type Role = 'date' | 'posted' | 'description' | 'amount' | 'debit' | 'credit' | 'balance' | 'currency' | 'type' | 'category';

const norm = (h: string) =>
  h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** What a header cell holds, by its name. */
export function headerRole(h: string): Role | undefined {
  const n = norm(h);
  if (!n) return undefined;
  if (/^(type|transaction type|trans type|dr cr|cr dr|debit credit|credit debit|d c|(credit )?debit (credit )?indicator|credit or debit|debit or credit)$/.test(n)) return 'type';
  if (/balance|saldo/.test(n)) return 'balance';
  if (/^(currency|ccy|curr|currency code|wahrung|moneda)$/.test(n)) return 'currency';
  if (/categor/.test(n)) return 'category';
  if (/\b(post|posted|posting|value|settle|settlement|cleared)\b.*\bdate\b|\bdate\b.*\b(posted|cleared)\b/.test(n)) return 'posted';
  if (/\bdate\b|^(datum|fecha|data|when|day)$|buchungstag/.test(n)) return 'date';
  if (/^(debit|debits|withdrawal|withdrawals|money out|paid out|out|outflow|outgoing|spent|charge|charges|debit amount|amount debit|withdrawal amount|payments out|soll|ausgang)( [a-z]{3})?$/.test(n)) return 'debit';
  if (/^(credit|credits|deposit|deposits|money in|paid in|in|inflow|incoming|received|credit amount|amount credit|deposit amount|payments in|haben|eingang)( [a-z]{3})?$/.test(n)) return 'credit';
  if (/\b(amount|amt|betrag|importe|montant)\b|^(value|sum)$/.test(n)) return 'amount';
  if (/description|details|narrative|particulars|payee|merchant|memo|^name$|^transaction$|^reference$|^item$|^title$|counterparty|beschreibung|verwendungszweck|concepto|libell/.test(n)) return 'description';
  return undefined;
}

/** Description columns, best first: a "Description" beats a payee, which beats a memo or reference. */
const descRank = (h: string) => {
  const n = norm(h);
  return /description|narrative|particulars|details|beschreibung|concepto|libell/.test(n) ? (/original/.test(n) ? 1 : 0) : /payee|merchant|name|counterparty|transaction|title|item/.test(n) ? 2 : 3;
};

interface Columns {
  date: number;
  description: number[];
  amount?: number;
  debit?: number;
  credit?: number;
  balance?: number;
  currency?: number;
  type?: number;
  category?: number;
  /** A currency code from the amount's header: "Amount (USD)". */
  headerCurrency?: string;
}

function columnsOf(header: string[]): Columns | undefined {
  const roles = header.map(headerRole);
  const first = (r: Role) => {
    const i = roles.indexOf(r);
    return i < 0 ? undefined : i;
  };
  const date = first('date') ?? first('posted');
  const amount = first('amount');
  const debit = first('debit');
  const credit = first('credit');
  if (date === undefined || (amount === undefined && debit === undefined && credit === undefined)) return undefined;
  const description = roles
    .map((r, i) => (r === 'description' ? i : -1))
    .filter((i) => i >= 0)
    .sort((a, b) => descRank(header[a]) - descRank(header[b]));
  const cur = amount !== undefined ? /\b([A-Z]{3})\b/.exec(header[amount].replace(/amount/i, '')) : null;
  return { date, description, amount, debit, credit, balance: first('balance'), currency: first('currency'), type: first('type'), category: first('category'), headerCurrency: cur?.[1] };
}

/** No header row: the date column is the one that reads as dates, the amount the first one of numbers, the description the longest text. */
function guessColumns(rows: string[][], dayFirst: boolean): Columns | undefined {
  const width = Math.max(...rows.map((r) => r.length));
  const sample = rows.slice(0, 50);
  const share = (i: number, f: (s: string) => boolean) => sample.filter((r) => r[i] && f(r[i])).length / sample.length;
  const cols = Array.from({ length: width }, (_, i) => i);
  const date = cols.find((i) => share(i, (s) => !!parseDate(s, dayFirst)) > 0.7);
  if (date === undefined) return undefined;
  const nums = cols.filter((i) => i !== date && share(i, (s) => /\d[.,]\d{2}\b/.test(s) && !!parseAmount(s)) > 0.7);
  if (!nums.length) return undefined;
  const len = (i: number) => sample.reduce((n, r) => n + (r[i] && !parseAmount(r[i]) ? r[i].length : 0), 0);
  const text = cols.filter((i) => i !== date && !nums.includes(i)).sort((a, b) => len(b) - len(a));
  return { date, description: text.slice(0, 1), amount: nums[0], balance: nums[1] };
}

/** Whether 12/01 style dates in these cells are day first: told, then found (a 13 or more in front), then this Mac's habit. */
function dayOrder(cells: string[], told?: boolean): { dayFirst: boolean; guessed: boolean } {
  if (told !== undefined) return { dayFirst: told, guessed: false };
  let dmy = false;
  let mdy = false;
  for (const c of cells) {
    const m = /^\s*(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}/.exec(c);
    if (!m) continue;
    if (+m[1] > 12) dmy = true;
    if (+m[2] > 12) mdy = true;
  }
  if (dmy !== mdy) return { dayFirst: dmy, guessed: false };
  const ambiguous = cells.some((c) => /^\s*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(c));
  return { dayFirst: localDayFirst(), guessed: ambiguous };
}

const SPEND_TYPE = /^(debit|dr|d|purchase|sale|withdrawal|fee|charge|payment out|pos|atm|direct debit|dd|card payment|transfer out)\b/i;
const INCOME_TYPE = /^(credit|cr|c|deposit|refund|return|interest|payment in|transfer in|salary|reversal)\b/i;

export function parseCsv(text: string, opts: { dayFirst?: boolean; flipSign?: boolean } = {}): Statement {
  const notes: string[] = [];
  const rows = csvRows(text.replace(/^﻿/, ''), guessDelimiter(text));
  const at = rows.slice(0, 30).findIndex((r) => columnsOf(r));
  let cols = at >= 0 ? columnsOf(rows[at]) : undefined;
  const body = at >= 0 ? rows.slice(at + 1) : rows;
  if (!cols) {
    // No header row: the columns by what they hold. Any date order finds the date column.
    cols = guessColumns(body, opts.dayFirst ?? localDayFirst()) || guessColumns(body, !(opts.dayFirst ?? localDayFirst()));
    if (!cols) throw new Error("Couldn't find the date and amount columns in this file. Read it yourself and tell the owner which columns you used.");
    notes.push('The file has no header row, so its columns were guessed: check a few rows.');
  }
  const c = cols;
  const days = dayOrder(
    body.map((r) => r[c.date] || ''),
    opts.dayFirst,
  );
  if (days.guessed) notes.push(`Dates like 03/04 could be either way round; they were read ${days.dayFirst ? 'day first (3 April)' : 'month first (March 4)'}. If that's wrong, call again with day_first: ${!days.dayFirst}.`);
  // Rows as the file signs them, with what decides the sign: a Debit/Credit column or a CR/DR mark settle it; a
  // Type column says which rows are spending.
  const raw: { r: string[]; date: string; amount: number; settled: boolean; type?: 'spend' | 'income' }[] = [];
  let skipped = 0;
  for (const r of body) {
    const date = parseDate(r[c.date] || '', days.dayFirst);
    if (!date) {
      if (r.filter((x) => x).length > 1) skipped++;
      continue;
    }
    const d = c.debit !== undefined ? parseAmount(r[c.debit]) : null;
    const cr = c.credit !== undefined ? parseAmount(r[c.credit]) : null;
    if (d && d.value !== 0) raw.push({ r, date, amount: -Math.abs(d.value), settled: true });
    else if (cr && cr.value !== 0) raw.push({ r, date, amount: Math.abs(cr.value), settled: true });
    else {
      const a = c.amount !== undefined ? parseAmount(r[c.amount]) : null;
      if (!a && (d || cr)) raw.push({ r, date, amount: 0, settled: true });
      else if (!a) skipped++;
      else if (a.mark) raw.push({ r, date, amount: a.mark === 'dr' ? -Math.abs(a.value) : Math.abs(a.value), settled: true });
      else {
        const type = c.type !== undefined ? (r[c.type] || '').trim() : '';
        raw.push({ r, date, amount: a.value, settled: false, type: SPEND_TYPE.test(type) ? 'spend' : INCOME_TYPE.test(type) ? 'income' : undefined });
      }
    }
  }
  const loose = raw.filter((x) => !x.settled);
  const typed = loose.filter((x) => x.type);
  // Unsigned amounts with a Type column: the type gives the sign. Signed ones: spending typed rows that are mostly
  // positive mean the file counts spending as positive (many card exports), so every row turns around.
  const unsigned = loose.length > 0 && loose.every((x) => x.amount >= 0);
  const backwards = !unsigned && typed.length > 0 && typed.filter((x) => (x.type === 'spend' ? x.amount > 0 : x.amount < 0)).length > typed.length / 2;
  for (const x of loose) {
    if (unsigned && x.type) x.amount = x.type === 'spend' ? -Math.abs(x.amount) : Math.abs(x.amount);
    else if (backwards) x.amount = -x.amount;
  }
  if (backwards) notes.push('This file counts spending as positive, so every sign was turned around: spending is negative here.');
  const out: StatementRow[] = [];
  for (const { r, date, amount: signed } of raw) {
    const amount = opts.flipSign ? -signed : signed;
    const description = c.description
      .map((i) => r[i] || '')
      .filter((x) => x)
      .filter((x, i, all) => all.indexOf(x) === i)
      .join(' · ')
      .replace(/\s+/g, ' ')
      .slice(0, 300);
    const bal = c.balance !== undefined ? parseAmount(r[c.balance]) : null;
    const currency = (c.currency !== undefined && /^[A-Za-z]{3}$/.test(r[c.currency] || '') ? r[c.currency].toUpperCase() : c.headerCurrency) || undefined;
    const category = c.category !== undefined ? (r[c.category] || '').trim().slice(0, 80) : '';
    out.push({ date, description, amount: round(amount), ...(currency ? { currency } : {}), ...(bal ? { balance: round(bal.value) } : {}), ...(category ? { category } : {}) });
  }
  if (skipped) notes.push(`${skipped} line${skipped === 1 ? '' : 's'} without a date or amount (totals, headings) were left out.`);
  const guessed = loose.length > 0 && !typed.length && !opts.flipSign;
  if (opts.flipSign) notes.push('Signs were flipped as asked.');
  else if (guessed) notes.push("Amounts keep the file's signs. If purchases came out positive (many card statements do that), call again with flip_sign: true.");
  return { format: 'csv', rows: out, notes };
}

// ---------- OFX / QFX ----------

export function parseOfx(text: string, flipSign = false): Statement {
  const tag = (block: string, name: string) => new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block)?.[1]?.trim() || '';
  const currency = tag(text, 'CURDEF').toUpperCase() || undefined;
  const rows: StatementRow[] = [];
  for (const block of text.split(/<STMTTRN>/i).slice(1)) {
    const date = parseDate(tag(block, 'DTPOSTED').slice(0, 8));
    const a = parseAmount(tag(block, 'TRNAMT'));
    if (!date || !a) continue;
    const description = [tag(block, 'NAME'), tag(block, 'MEMO')]
      .filter((x, i, all) => x && all.indexOf(x) === i)
      .join(' · ')
      .replace(/&amp;/g, '&')
      .slice(0, 300);
    rows.push({ date, description, amount: round(flipSign ? -a.value : a.value), ...(currency ? { currency } : {}) });
  }
  return { format: 'ofx', rows, notes: flipSign ? ['Signs were flipped as asked.'] : [] };
}

// ---------- PDF ----------

/** A PDF's text, page by page. */
export type PdfText = (file: string) => Promise<string[]>;

/** The Mac's own PDFKit, through osascript: nothing to install, and no permission to ask for. */
export function pdfKitText(osa: Osa = osascript): PdfText {
  const script = `ObjC.import('PDFKit');
function run(argv) {
  const a = JSON.parse(argv[0]);
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a.file));
  if (!doc || doc.isNil()) throw new Error('not a PDF');
  if (doc.isLocked) throw new Error('locked');
  const out = [];
  const n = Math.min(Number(doc.pageCount), a.pages);
  for (let i = 0; i < n; i++) { const s = doc.pageAtIndex(i).string; out.push(!s || s.isNil() ? '' : s.js); }
  return JSON.stringify(out);
}`;
  return async (file) => JSON.parse(await osa(script, JSON.stringify({ file, pages: 60 }), 60_000));
}

/** pdfjs-dist, when it is installed (the app's development copy has it): lines rebuilt from where the words sit. */
export const pdfjsText: PdfText = async (file) => {
  const spec = 'pdfjs-dist/legacy/build/pdf.mjs';
  const pdfjs: any = await import(spec);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, 60); n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    const lines = new Map<number, { x: number; s: string }[]>();
    for (const it of content.items as { str: string; transform: number[] }[]) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5] / 2) * 2;
      const line = lines.get(y) || [];
      line.push({ x: it.transform[4], s: it.str });
      lines.set(y, line);
    }
    pages.push(
      [...lines.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([, l]) =>
          l
            .sort((a, b) => a.x - b.x)
            .map((w) => w.s)
            .join('  '),
        )
        .join('\n'),
    );
  }
  await doc.destroy?.();
  return pages;
};

/** An amount ending the line, after a space: 4.50, (1,200.00), -£3.10, 2,500.00 CR. */
const AMOUNT_AT_END = /(?:^|\s)(\(?[-−]?\s?[$€£¥]?\s?\d{1,3}(?:[,.']\d{3})*[.,]\d{2}\)?(?:\s?(?:CR|DR|-))?)$/i;

/** Rows found in a statement's text lines: a date first, an amount last (and a balance after it, when there is one). */
export function rowsFromLines(lines: string[], opts: { dayFirst?: boolean; flipSign?: boolean } = {}): StatementRow[] {
  const years = (lines.join(' ').match(/\b(19|20)\d{2}\b/g) || []).map(Number);
  const year = years.length ? years.sort((a, b) => years.filter((x) => x === b).length - years.filter((x) => x === a).length)[0] : new Date().getFullYear();
  const dateStart = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}(?:[-/.]\d{2,4})?|\d{1,2}[-\s][A-Za-z]{3,9}\.?(?:[-\s,]+\d{2,4})?|[A-Za-z]{3,9}\.?\s\d{1,2}(?:st|nd|rd|th)?(?:,?\s\d{4})?)\b\s+/;
  const firstCells = lines.map((l) => dateStart.exec(l.trim())?.[1] || '').filter(Boolean);
  const { dayFirst } = dayOrder(firstCells, opts.dayFirst);
  const out: StatementRow[] = [];
  for (const raw of lines) {
    let l = raw.trim().replace(/\s+/g, ' ');
    const d = dateStart.exec(l);
    if (!d) continue;
    const date = parseDate(d[1], dayFirst, year);
    if (!date) continue;
    l = l.slice(d[0].length);
    // A second date (posted) right after the first.
    const d2 = dateStart.exec(l);
    if (d2 && parseDate(d2[1], dayFirst, year)) l = l.slice(d2[0].length);
    const last = AMOUNT_AT_END.exec(l);
    if (!last) continue;
    let rest = l.slice(0, last.index).trim();
    let amountText = last[1];
    let balance: number | undefined;
    const before = AMOUNT_AT_END.exec(rest);
    if (before) {
      // Two amounts: the transaction, then the running balance.
      balance = parseAmount(amountText)?.value;
      amountText = before[1];
      rest = rest.slice(0, before.index).trim();
    }
    const a = parseAmount(amountText);
    if (!a || !rest) continue;
    let amount = a.mark === 'cr' ? Math.abs(a.value) : a.mark === 'dr' ? -Math.abs(a.value) : a.value;
    if (opts.flipSign) amount = -amount;
    out.push({ date, description: rest.slice(0, 300), amount: round(amount), ...(balance !== undefined ? { balance: round(balance) } : {}) });
  }
  return out;
}

export async function parsePdf(file: string, read: PdfText[], opts: { dayFirst?: boolean; flipSign?: boolean; lines?: boolean } = {}): Promise<Statement> {
  let pages: string[] | undefined;
  for (const f of read) {
    try {
      pages = await f(file);
      if (pages.some((p) => p.trim())) break;
    } catch {
      pages = undefined;
    }
  }
  if (!pages) throw new Error("Couldn't read text from this PDF here. Open it with your own file reading tool instead.");
  const lines = pages
    .join('\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim());
  if (!lines.length) throw new Error('This PDF has no text in it (it may be a scan). Open it with your own file reading tool, or ask the owner for the CSV export.');
  const rows = rowsFromLines(lines, opts);
  const few = rows.length < 3;
  const notes = few
    ? ['Few rows could be found by pattern, so here are the text lines: read the transactions from them.']
    : [`Rows were found in the PDF text by pattern (a date first, an amount last). Check them against the statement; call again with lines: true for the text itself.${opts.flipSign ? '' : ' Signs are as printed: on many card statements purchases are positive, so call again with flip_sign: true if so.'}`];
  return { format: 'pdf', rows: few ? [] : rows, ...(few || opts.lines ? { lines: lines.slice(0, MAX_LINES) } : {}), notes: [...notes, ...(lines.length > MAX_LINES && (few || opts.lines) ? [`Only the first ${MAX_LINES} of ${lines.length} lines.`] : [])] };
}

// ---------- the tool ----------

/** A file inside one of roots (following links to where it really is), or why not. */
export function statementFile(raw: string, roots: string[]): string {
  if (!raw || typeof raw !== 'string') throw new Error('Give the path of the statement file.');
  let real: string;
  try {
    real = realPath(path.resolve(roots[0] || '.', raw));
  } catch {
    throw new Error(`${raw} does not exist.`);
  }
  const inside = roots.some((r) => {
    try {
      const rr = realPath(r);
      return real === rr || real.startsWith(rr + path.sep);
    } catch {
      return false;
    }
  });
  if (!inside) throw new Error(`${raw} is outside your folders. Ask the owner to attach the statement in the chat.`);
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error(`${raw} is not a file.`);
  if (st.size > MAX_FILE) throw new Error(`${path.basename(real)} is over 20 MB.`);
  return real;
}

export function totals(rows: StatementRow[]) {
  const spent = rows.filter((r) => r.amount < 0).reduce((n, r) => n - r.amount, 0);
  const received = rows.filter((r) => r.amount > 0).reduce((n, r) => n + r.amount, 0);
  const dates = rows.map((r) => r.date).sort();
  const currencies = [...new Set(rows.map((r) => r.currency).filter(Boolean))];
  return { count: rows.length, spent: round(spent), received: round(received), net: round(received - spent), ...(dates.length ? { from: dates[0], to: dates[dates.length - 1] } : {}), ...(currencies.length ? { currency: currencies.join(', ') } : {}) };
}

export async function readStatement(file: string, opts: { dayFirst?: boolean; flipSign?: boolean; lines?: boolean; pdf?: PdfText[] } = {}): Promise<Statement> {
  const head = Buffer.alloc(8);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, 8, 0);
  } finally {
    fs.closeSync(fd);
  }
  const ext = path.extname(file).toLowerCase();
  if (head.toString('latin1').startsWith('%PDF') || ext === '.pdf') return parsePdf(file, opts.pdf || defaultPdfReaders(), opts);
  if (['.xlsx', '.xls', '.numbers'].includes(ext) || head.toString('latin1').startsWith('PK')) throw new Error('This is a spreadsheet file. Ask the owner to export it as CSV (most banks offer CSV), or to attach the PDF statement.');
  const text = fs.readFileSync(file, 'utf8');
  if (['.ofx', '.qfx', '.qbo'].includes(ext) || /<OFX>/i.test(text.slice(0, 4000))) return parseOfx(text, opts.flipSign);
  return parseCsv(text, opts);
}

function defaultPdfReaders(): PdfText[] {
  return process.platform === 'darwin' ? [pdfKitText(), pdfjsText] : [pdfjsText];
}

/** read_statement, for files inside roots (the crew's folders and the owner's attachments). */
export function readStatementTool(roots: () => string[], pdf?: PdfText[]): ToolSpec {
  return {
    name: 'read_statement',
    description: 'Read a bank or card statement file the owner gave (CSV, OFX/QFX or PDF) as rows {date, description, amount (negative = spent), currency?, balance?} with totals, ready for data_write.',
    shape: {
      path: z.string().describe('The file, from your working folder or an absolute path'),
      flip_sign: z.boolean().optional().describe('The statement shows purchases as positive numbers'),
      day_first: z.boolean().optional().describe('Dates like 03/04 mean 3 April'),
      lines: z.boolean().optional().describe('PDF: also return its text lines'),
      offset: z.number().optional().describe('Skip this many rows (for long statements)'),
      limit: z.number().optional().describe(`Rows to return, up to ${MAX_ROWS}. Default 300`),
    },
    run: async (a) => {
      try {
        const file = statementFile(a.path, roots());
        const s = await readStatement(file, { dayFirst: a.day_first, flipSign: a.flip_sign, lines: a.lines, pdf });
        const offset = Math.max(0, Number(a.offset) || 0);
        const limit = Math.min(MAX_ROWS, Math.max(1, Number(a.limit) || 300));
        const rows = s.rows.slice(offset, offset + limit);
        const rest = s.rows.length - offset - rows.length;
        return JSON.stringify({
          file: path.basename(file),
          format: s.format,
          totals: totals(s.rows),
          ...(s.rows.length ? { showing: `rows ${rows.length ? offset + 1 : 0}-${offset + rows.length} of ${s.rows.length}` } : {}),
          rows,
          ...(rest > 0 ? { more: `${rest} more: call again with offset ${offset + rows.length}.` } : {}),
          ...(s.lines ? { lines: s.lines } : {}),
          ...(s.notes.length ? { notes: s.notes } : {}),
        });
      } catch (e) {
        return 'Failed: ' + (e as Error).message;
      }
    },
  };
}
