import { describe, expect, it } from 'vitest';
import { dateOrderOf, detectColumns, parseAmount, parseDay, readStatement } from '../bank-statements.js';
import { mentionsName, mentionsNumber, ruleFor, suggest, type Candidate } from '../bank-matching.js';
import { applyPayment, removeBankPayment } from '../invoice-money.js';

describe('reading amounts and dates', () => {
  it.each([
    ['1,234.56', 123456], ['1.234,56', 123456], ['1 234,56', 123456], ["1'234.56", 123456], ['(12.00)', -1200], ['12.00-', -1200], ['-12', -1200],
    ['12.50 DR', -1250], ['12.50 Cr', 1250], ['$1,000', 100000], ['-$5.10', -510], ['€ 7,5', 750], ['1,00,000.00', 10000000], ['0.125', 13], ['1.234.567', 123456700],
    ['INR 45.00', 4500], ['+3.00', 300], ['', null], ['abc', null], ['-', null], ['12/01', null],
  ])('%s', (raw, cents) => expect(parseAmount(raw)).toBe(cents));

  it.each([
    ['2026-02-03', 'dmy', '2026-02-03'], ['20260203', 'dmy', '2026-02-03'], ['03/02/2026', 'dmy', '2026-02-03'], ['03/02/2026', 'mdy', '2026-03-02'], ['3.2.26', 'dmy', '2026-02-03'],
    ['12-Dec-2026', 'dmy', '2026-12-12'], ['Dec 12, 2026', 'dmy', '2026-12-12'], ['2026-02-03T10:00:00Z', 'mdy', '2026-02-03'], ['31/02/2026', 'dmy', null], ['x', 'dmy', null],
  ] as const)('%s as %s', (raw, order, day) => expect(parseDay(raw, order)).toBe(day));

  it('works out the date order only when a date settles it', () => {
    expect(dateOrderOf(['01/02/2026', '15/02/2026'])).toBe('dmy');
    expect(dateOrderOf(['01/02/2026', '02/15/2026'])).toBe('mdy');
    expect(dateOrderOf(['01/02/2026'])).toBeNull();
  });
});

describe('reading statements', () => {
  it('reads an Indian statement with a preamble and two amount columns', () => {
    const s = readStatement('HDFC Bank,,,,,\nAccount: 123,,,,,\nDate,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n'
      + '13/11/26,"UPI-SWIGGY, FOOD",111,13/11/26,450.00,,9550.00\n14/11/26,NEFT ACME INV-0012,112,14/11/26,,"1,000.00",10550.00\n');
    expect(s.lines.map((l) => [l.day, l.amount, l.description])).toEqual([['2026-11-13', -45000, 'UPI-SWIGGY, FOOD'], ['2026-11-14', 100000, 'NEFT ACME INV-0012']]);
  });
  it('reads a German statement', () => {
    const s = readStatement('Buchungstag;Valuta;Beg\u00fcnstigter;Verwendungszweck;Betrag;Saldo\r\n01.12.2026;01.12.2026;Miete GmbH;Dezember;-1.200,50;10,00\r\n');
    expect(s.lines[0]).toMatchObject({ day: '2026-12-01', amount: -120050, description: 'Miete GmbH Dezember' });
  });
  it('uses a debit or credit marker and ignores the balance', () => {
    const s = readStatement('Date,Description,Amount,Dr/Cr,Balance\n2026-01-05,Rent,500.00,DR,100\n2026-01-06,Sale,20.00,CR,120');
    expect(s.lines.map((l) => l.amount)).toEqual([-50000, 2000]);
  });
  it('asks when the date order is open, and takes the answer', () => {
    const file = 'Date,Description,Amount\n03/04/2026,A,1.00';
    expect(readStatement(file)).toMatchObject({ ambiguousDates: true });
    expect(readStatement(file, { dateOrder: 'mdy' }).lines[0]?.day).toBe('2026-03-04');
  });
  it('returns the header when it cannot tell the columns, and takes them by hand', () => {
    const file = 'When?,What?,How much?\n2026-01-01,Coffee,-3.00';
    const s = readStatement(file);
    expect(s).toMatchObject({ lines: [], header: ['When?', 'What?', 'How much?'] });
    expect(readStatement(file, { columns: { day: 0, description: [1], amount: 2 } }).lines[0]).toMatchObject({ amount: -300, description: 'Coffee' });
  });
  it('gives equal lines their own id and the same id in an overlapping file', () => {
    const a = readStatement('Date,Description,Amount\n2026-01-01,Coffee,-3.00\n2026-01-01,Coffee,-3.00');
    const b = readStatement('Date,Description,Amount\n2025-12-31,Tea,-2.00\n2026-01-01,Coffee,-3.00\n2026-01-01,Coffee,-3.00');
    expect(new Set(a.lines.map((l) => l.externalId)).size).toBe(2);
    expect(b.lines.slice(1).map((l) => l.externalId)).toEqual(a.lines.map((l) => l.externalId));
  });
  it('reads OFX with open and closed tags', () => {
    const s = readStatement('OFXHEADER:100\n<OFX><CURDEF>USD<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261105120000[-5:EST]<TRNAMT>-12.34<FITID>F1<NAME>AT&amp;T<MEMO>Phone</STMTTRN>'
      + '<STMTTRN><DTPOSTED>20261106</DTPOSTED><TRNAMT>50</TRNAMT><FITID>F2</FITID><NAME>Dana</NAME></STMTTRN></BANKTRANLIST></OFX>');
    expect(s).toMatchObject({ format: 'ofx', currency: 'USD' });
    expect(s.lines).toEqual([
      { day: '2026-11-05', amount: -1234, description: 'AT&T Phone', externalId: 'id:F1' }, { day: '2026-11-06', amount: 5000, description: 'Dana', externalId: 'id:F2' },
    ]);
  });
  it('reads CAMT.053 with a namespace prefix and leaves out pending entries', () => {
    const entry = (sts: string, dir: string, amt: string, ref: string) => `<ns:Ntry><ns:Amt Ccy="EUR">${amt}</ns:Amt><ns:CdtDbtInd>${dir}</ns:CdtDbtInd><ns:Sts><ns:Cd>${sts}</ns:Cd></ns:Sts>`
      + `<ns:BookgDt><ns:Dt>2026-10-02</ns:Dt></ns:BookgDt><ns:AcctSvcrRef>${ref}</ns:AcctSvcrRef><ns:NtryDtls><ns:TxDtls><ns:RltdPties><ns:Dbtr><ns:Pty><ns:Nm>Kunde AG</ns:Nm></ns:Pty></ns:Dbtr>`
      + '<ns:Cdtr><ns:Nm>Lieferant</ns:Nm></ns:Cdtr></ns:RltdPties><ns:RmtInf><ns:Ustrd>RE-77</ns:Ustrd></ns:RmtInf></ns:TxDtls></ns:NtryDtls></ns:Ntry>';
    const s = readStatement(`<?xml version="1.0"?><ns:Document><ns:BkToCstmrStmt>${entry('BOOK', 'CRDT', '10.00', 'a')}${entry('BOOK', 'DBIT', '4.50', 'b')}${entry('PDNG', 'DBIT', '9', 'c')}</ns:BkToCstmrStmt></ns:Document>`);
    expect(s.lines.map((l) => [l.amount, l.description])).toEqual([[1000, 'Kunde AG RE-77'], [-450, 'Lieferant RE-77']]);
    expect(s).toMatchObject({ currency: 'EUR', skipped: 1 });
  });
  it('explains files it cannot read', () => {
    expect(() => readStatement('%PDF-1.7')).toThrow(/CSV/);
    expect(() => readStatement('<html>')).toThrow(/not a bank statement/);
  });
  it('finds no columns in a table without a date', () => expect(detectColumns(['Name', 'Amount'])).toBeNull());
});

describe('matching', () => {
  const doc = (o: Partial<Candidate>): Candidate => ({ type: 'document', id: 'd', amount: 10000, day: '2026-11-01', label: 'x', number: 'INV-0012', party: 'Acme Ltd', ...o });
  const line = (description: string, amount = 10000, id = 'l') => ({ id, day: '2026-11-10', amount, description });
  const best = (l: ReturnType<typeof line>, c: Candidate[]) => suggest([l], c).get('l')![0];

  it('finds numbers however they are written, but not inside longer ones', () => {
    expect(mentionsNumber('PAYMENT INV0012 THANKS', 'INV-0012')).toBe(true);
    expect(mentionsNumber('PAYMENT INV-00123', 'INV-0012')).toBe(false);
    expect(mentionsNumber('ref 12', '12')).toBe(false);
  });
  it('needs every real word of a name', () => {
    expect(mentionsName('NEFT ACME ROBOTICS 1', 'Acme Robotics Ltd')).toBe(true);
    expect(mentionsName('NEFT ACME FOODS', 'Acme Robotics Ltd')).toBe(false);
    expect(mentionsName('anything', 'Ltd')).toBe(false);
  });
  it('is sure with amount and number, not with the amount alone', () => {
    expect(best(line('INV 0012'), [doc({})])).toMatchObject({ score: 100, sure: true });
    expect(best(line('transfer'), [doc({})])).toMatchObject({ score: 60, sure: false });
  });
  it('is not sure between two equal answers, or when two lines want the same document', () => {
    expect(best(line('ACME'), [doc({ id: 'a' }), doc({ id: 'b', number: 'INV-0013' })])?.sure).toBe(false);
    const both = suggest([line('INV-0012', 10000, 'l1'), line('INV-0012', 10000, 'l2')], [doc({})]);
    expect([both.get('l1')![0]!.sure, both.get('l2')![0]!.sure]).toEqual([false, false]);
  });
  it('never matches money in with money out, and offers a part payment', () => {
    expect(best(line('INV-0012', -10000), [doc({})])).toBeUndefined();
    expect(best(line('INV-0012', 4000), [doc({})])).toMatchObject({ amount: 4000, sure: false });
  });
  it('prefers what is already in the books', () => {
    const entry: Candidate = { type: 'entry', id: 'e', amount: 10000, day: '2026-11-09', label: 'Payment' };
    expect(best(line('transfer'), [doc({}), entry])).toMatchObject({ type: 'entry', sure: true });
    expect(best(line('transfer'), [{ ...entry, day: '2026-09-01' }])).toBeUndefined();
  });
  it('uses the most precise rule for the direction', () => {
    const rules = [{ id: '1', contains: 'amazon', direction: 'any', accountCode: '6500' }, { id: '2', contains: 'Amazon Web', direction: 'out', accountCode: '6400' }];
    expect(ruleFor(line('AMAZON WEB SERVICES', -1), rules)?.id).toBe('2');
    expect(ruleFor(line('AMAZON WEB SERVICES', 1), rules)?.id).toBe('1');
  });
});

describe('undoing a bank payment', () => {
  it('leaves earlier payments alone', () => {
    const start = { status: 'overdue', total: 100, amount_paid: 40, payment_date: '2026-01-01', payments: [{ amount: 40, date: '2026-01-01' }] };
    const r = applyPayment(start, { date: '2026-02-01', bankLineId: 'x' });
    if ('error' in r) throw new Error(r.error);
    expect(r.data['status']).toBe('paid');
    expect(removeBankPayment(r.data, 'x', 'overdue')).toEqual(start);
    expect(removeBankPayment(r.data, 'other', 'overdue')).toBeNull();
  });
});
