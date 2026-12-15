import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAmount, parseDate, parseCsv, parseOfx, rowsFromLines, readStatementTool, pdfKitText, pdfjsText, totals, headerRole } from '../src/server/statements';
import { fakePdf } from '../src/server/engine';

/* read_statement: bank and card statements as plain rows. Fixture files are written to a temp folder. */

let dir: string;
let outside: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-stmt-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-stmt-out-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});
const write = (name: string, text: string | Buffer, where = dir) => {
  const f = path.join(where, name);
  fs.writeFileSync(f, text);
  return f;
};

describe('numbers and dates', () => {
  it('reads amounts the way statements write them', () => {
    expect(parseAmount('$1,234.56')).toEqual({ value: 1234.56 });
    expect(parseAmount('-12.00')).toEqual({ value: -12 });
    expect(parseAmount('(45.10)')).toEqual({ value: -45.1 });
    expect(parseAmount('12.50-')).toEqual({ value: -12.5 });
    expect(parseAmount('1.234,56 €')).toEqual({ value: 1234.56 });
    expect(parseAmount('−3,50')).toEqual({ value: -3.5 });
    expect(parseAmount('£45.10 CR')).toEqual({ value: 45.1, mark: 'cr' });
    expect(parseAmount('USD 9.99')).toEqual({ value: 9.99 });
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('Coffee')).toBeNull();
  });
  it('reads dates in common forms', () => {
    expect(parseDate('2026-12-01')).toBe('2026-12-01');
    expect(parseDate('2026-12-01T10:22:00Z')).toBe('2026-12-01');
    expect(parseDate('12/01/2026')).toBe('2026-12-01');
    expect(parseDate('01/12/2026', true)).toBe('2026-12-01');
    expect(parseDate('01.12.26')).toBe('2026-12-01');
    expect(parseDate('1 Dec 2026')).toBe('2026-12-01');
    expect(parseDate('01-Dec-2026')).toBe('2026-12-01');
    expect(parseDate('Dec 1, 2026')).toBe('2026-12-01');
    expect(parseDate('20261201')).toBe('2026-12-01');
    expect(parseDate('Dec 1', false, 2026)).toBe('2026-12-01');
    expect(parseDate('31/02/2026', true)).toBeNull();
    expect(parseDate('Total')).toBeNull();
  });
  it('knows common header names', () => {
    expect(headerRole('Transaction Date')).toBe('date');
    expect(headerRole('Posted Date')).toBe('posted');
    expect(headerRole('Amount (USD)')).toBe('amount');
    expect(headerRole('Paid out')).toBe('debit');
    expect(headerRole('Money In')).toBe('credit');
    expect(headerRole('Running Balance')).toBe('balance');
    expect(headerRole('Transaction Type')).toBe('type');
    expect(headerRole('Payee')).toBe('description');
  });
});

describe('CSV statements', () => {
  it('reads a bank export with account lines on top and quoted cells', () => {
    const s = parseCsv(
      [
        'Account,Everyday Checking',
        'Period,2026-11-01 to 2026-11-30',
        '',
        'Date,Description,Amount,Balance',
        '2026-11-03,"Coffee, Main St",-4.50,995.50',
        '2026-11-05,"Salary ""ACME""",2500.00,3495.50',
        '2026-11-09,Rent,"-1,200.00",2295.50',
        ',Closing balance,,2295.50',
      ].join('\r\n'),
    );
    expect(s.rows).toEqual([
      { date: '2026-11-03', description: 'Coffee, Main St', amount: -4.5, balance: 995.5 },
      { date: '2026-11-05', description: 'Salary "ACME"', amount: 2500, balance: 3495.5 },
      { date: '2026-11-09', description: 'Rent', amount: -1200, balance: 2295.5 },
    ]);
    expect(totals(s.rows)).toEqual({ count: 3, spent: 1204.5, received: 2500, net: 1295.5, from: '2026-11-03', to: '2026-11-09' });
    expect(s.notes.join(' ')).toMatch(/flip_sign/);
  });

  it('turns Debit and Credit columns into one signed amount, with semicolons and day-first dates', () => {
    const s = parseCsv(['Booking date;Details;Debit;Credit;Currency', '13/11/2026;Supermarket;23,40;;EUR', '14/11/2026;Refund;;5,00;EUR', '02/12/2026;Train;7,10;;EUR'].join('\n'));
    expect(s.rows).toEqual([
      { date: '2026-11-13', description: 'Supermarket', amount: -23.4, currency: 'EUR' },
      { date: '2026-11-14', description: 'Refund', amount: 5, currency: 'EUR' },
      { date: '2026-12-02', description: 'Train', amount: -7.1, currency: 'EUR' },
    ]);
    expect(s.notes.join(' ')).not.toMatch(/either way round|flip_sign/);
  });

  it('notices a card export that counts purchases as positive', () => {
    // Like Apple Card: a Type column, purchases positive, payments negative.
    const s = parseCsv(['Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD)', '11/28/2026,11/29/2026,UBER *TRIP,Uber,Transport,Purchase,18.20', '11/30/2026,11/30/2026,PAYMENT THANK YOU,Apple,Payment,Payment,-300.00'].join('\n'));
    expect(s.rows).toEqual([
      { date: '2026-11-28', description: 'UBER *TRIP · Uber', amount: -18.2, currency: 'USD', category: 'Transport' },
      { date: '2026-11-30', description: 'PAYMENT THANK YOU · Apple', amount: 300, currency: 'USD', category: 'Payment' },
    ]);
    expect(s.notes.join(' ')).toMatch(/turned around/);
  });

  it('uses a Type column to sign unsigned amounts, and flips when asked', () => {
    const csv = ['Date,Description,Type,Amount', '2026-12-01,Shop,DEBIT,10.00', '2026-12-02,Wages,CREDIT,100.00'].join('\n');
    expect(parseCsv(csv).rows.map((r) => r.amount)).toEqual([-10, 100]);
    expect(parseCsv(csv, { flipSign: true }).rows.map((r) => r.amount)).toEqual([10, -100]);
  });

  it('says when 03/04 dates could be read either way, and takes day_first', () => {
    const csv = ['Date,Description,Amount', '03/04/2026,A,-1.00', '05/06/2026,B,-2.00'].join('\n');
    const s = parseCsv(csv, {});
    expect(s.notes.join(' ')).toMatch(/either way round.*day_first/);
    expect(parseCsv(csv, { dayFirst: true }).rows[0].date).toBe('2026-04-03');
    expect(parseCsv(csv, { dayFirst: false }).rows[0].date).toBe('2026-03-04');
  });

  it('guesses the columns of a file with no header row', () => {
    const s = parseCsv(['"12/01/2026","-12.50","*","","COFFEE SHOP 123"', '"12/02/2026","1500.00","*","","PAYROLL"', '"12/03/2026","-60.00","*","","GAS STATION"'].join('\n'));
    expect(s.rows.map((r) => [r.date, r.description, r.amount])).toEqual([
      ['2026-12-01', 'COFFEE SHOP 123', -12.5],
      ['2026-12-02', 'PAYROLL', 1500],
      ['2026-12-03', 'GAS STATION', -60],
    ]);
    expect(s.notes.join(' ')).toMatch(/no header row/);
  });
});

describe('OFX statements', () => {
  it('reads transactions with their signs and currency', () => {
    const s = parseOfx(`OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>GBP
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201120000<TRNAMT>-9.99<NAME>NETFLIX.COM<MEMO>Subscription</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261202<TRNAMT>50.00<NAME>J SMITH</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`);
    expect(s.rows).toEqual([
      { date: '2026-12-01', description: 'NETFLIX.COM · Subscription', amount: -9.99, currency: 'GBP' },
      { date: '2026-12-02', description: 'J SMITH', amount: 50, currency: 'GBP' },
    ]);
  });
});

describe('PDF statements', () => {
  it('finds rows in text lines: a date first, an amount last, a balance after it', () => {
    const rows = rowsFromLines([
      'Statement period Nov 1, 2026 - Nov 30, 2026',
      'Date Description Amount Balance',
      'Nov 3 COFFEE MAIN ST 4.50 995.50',
      'Nov 5 ACME PAYROLL 2,500.00 CR 3,495.50',
      '11/09 11/10 RENT PAYMENT (1,200.00) 2,295.50',
      'Total fees 0.00',
    ]);
    expect(rows).toEqual([
      { date: '2026-11-03', description: 'COFFEE MAIN ST', amount: 4.5, balance: 995.5 },
      { date: '2026-11-05', description: 'ACME PAYROLL', amount: 2500, balance: 3495.5 },
      { date: '2026-11-09', description: 'RENT PAYMENT', amount: -1200, balance: 2295.5 },
    ]);
  });

  it('gives the text lines back when it finds few rows', async () => {
    const f = write('report.pdf', fakePdf('December statement'));
    const tool = readStatementTool(() => [dir], [async () => ['December statement\nNo transactions this month.']]);
    const out = JSON.parse((await tool.run({ path: f })) as string);
    expect(out.format).toBe('pdf');
    expect(out.rows).toEqual([]);
    expect(out.lines).toEqual(['December statement', 'No transactions this month.']);
  });

  it('reads PDF text with pdfjs-dist when it is installed', async () => {
    const f = write('fake.pdf', fakePdf('Statement Dec'));
    const pages = await pdfjsText(f);
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain('Statement Dec');
  });

  it.runIf(process.platform === 'darwin')("reads PDF text with the Mac's own PDFKit", async () => {
    const f = write('fake-kit.pdf', fakePdf('Statement Dec'));
    const pages = await pdfKitText()(f);
    expect(pages).toHaveLength(3);
    expect(pages[1]).toContain('Page 2 of 3.');
  });
});

describe('read_statement', () => {
  const csv = ['Date,Description,Amount', ...Array.from({ length: 350 }, (_, i) => `2026-11-${String((i % 28) + 1).padStart(2, '0')},Item ${i},-1.00`)].join('\n');

  it('reads a file in its folders, pages long statements and totals all rows', async () => {
    write('nov.csv', csv);
    const tool = readStatementTool(() => [dir]);
    const first = JSON.parse((await tool.run({ path: 'nov.csv' })) as string);
    expect(first.rows).toHaveLength(300);
    expect(first.totals).toMatchObject({ count: 350, spent: 350 });
    expect(first.showing).toBe('rows 1-300 of 350');
    expect(first.more).toMatch(/offset 300/);
    const next = JSON.parse((await tool.run({ path: 'nov.csv', offset: 300 })) as string);
    expect(next.rows).toHaveLength(50);
    expect(next.more).toBeUndefined();
  });

  it('refuses files outside its folders, through links too', async () => {
    const secret = write('other.csv', csv, outside);
    const tool = readStatementTool(() => [dir]);
    expect(await tool.run({ path: secret })).toMatch(/^Failed: .*outside your folders/);
    fs.symlinkSync(secret, path.join(dir, 'link.csv'));
    expect(await tool.run({ path: 'link.csv' })).toMatch(/outside your folders/);
    expect(await tool.run({ path: 'missing.csv' })).toMatch(/does not exist/);
  });

  it('asks for a CSV instead of a spreadsheet', async () => {
    write('book.xlsx', Buffer.from('PK\u0003\u0004rest'));
    expect(await readStatementTool(() => [dir]).run({ path: 'book.xlsx' })).toMatch(/export it as CSV/);
  });
});
