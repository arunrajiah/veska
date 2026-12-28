/** Reads bank statement files: CSV in the many shapes banks export it, OFX/QFX and CAMT.053. Pure. */
import { createHash } from 'node:crypto';

export interface StatementLine {
  day: string; // YYYY-MM-DD
  amount: number; // cents, money in is positive
  description: string;
  externalId: string;
}

export interface Columns { day: number; description: number[]; amount?: number; debit?: number; credit?: number; kind?: number; reference?: number }
export type DateOrder = 'dmy' | 'mdy';

export interface Statement {
  format: 'csv' | 'ofx' | 'camt';
  lines: StatementLine[];
  /** Rows that hold no transaction or could not be read. */
  skipped: number;
  currency?: string;
  /** CSV only: what was recognised, so the person can correct it. */
  header?: string[];
  columns?: Columns;
  dateOrder?: DateOrder;
  /** 03/04/2026 can be read two ways and nothing in the file settles it. */
  ambiguousDates?: boolean;
}

export class StatementError extends Error {}

const MAX_LINES = 20_000;

// ── Values ────────────────────────────────────────────────────

/** "1,234.56", "1.234,56", "(12.00)", "12.00-", "12.00 DR", "$5" to cents. Null when it is not an amount. */
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/[\s\u00a0\u202f'’]/g, '').replace(/\u2212/g, '-');
  if (!s) return null;
  let negative = false;
  const suffix = /(DR|D|CR|C)\.?$/i.exec(s);
  if (suffix && /\d/.test(s.slice(0, suffix.index).slice(-1))) {
    negative = /^D/i.test(suffix[1]!);
    s = s.slice(0, suffix.index);
  }
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/^([+-]?)[^\d.,+-]+/, '$1').replace(/[^\d.,+-]+$/, '');
  if (/^-|-$/.test(s)) negative = true;
  s = s.replace(/^[+-]|[+-]$/g, '');
  if (!/^[\d.,]*\d[\d.,]*$/.test(s)) return null;
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  // The separator nearest the end is the decimal one, unless three digits follow a lone or repeated separator.
  let decimal = Math.max(comma, dot);
  if (decimal >= 0) {
    const mark = s[decimal]!;
    const both = comma >= 0 && dot >= 0;
    const repeated = s.indexOf(mark) !== decimal;
    if (repeated || (!both && s.length - decimal - 1 === 3 && !/^0/.test(s))) decimal = -1;
  }
  const whole = (decimal < 0 ? s : s.slice(0, decimal)).replace(/[.,]/g, '');
  const fraction = decimal < 0 ? '' : s.slice(decimal + 1);
  const cents = Math.round(Number(`${whole || '0'}.${fraction || '0'}`) * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

const MONTHS: Record<string, number> = {
  jan: 1, ene: 1, feb: 2, fev: 2, mar: 3, mrt: 3, apr: 4, abr: 4, avr: 4, may: 5, mai: 5, mei: 5, mag: 5, jun: 6, giu: 6, jul: 7, lug: 7,
  aug: 8, ago: 8, sep: 9, set: 9, oct: 10, okt: 10, ott: 10, out: 10, nov: 11, dec: 12, dez: 12, dic: 12,
};

const iso = (y: number, m: number, d: number): string | null => {
  const year = y < 100 ? 2000 + y : y;
  if (year < 1990 || year > 2100) return null;
  const t = new Date(Date.UTC(year, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

export function parseDay(raw: string, order: DateOrder): string | null {
  const s = raw.trim();
  let m = /^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})(?!\d)/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?!\d)/.exec(s);
  if (m) return order === 'dmy' ? iso(Number(m[3]), Number(m[2]), Number(m[1])) : iso(Number(m[3]), Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-/. ]*([a-z]{3})[a-z]*\.?[-/., ]*(\d{4}|\d{2})(?!\d)/i.exec(s);
  if (m) return iso(Number(m[3]), MONTHS[m[2]!.toLowerCase()] ?? 0, Number(m[1]));
  m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i.exec(s);
  return m ? iso(Number(m[3]), MONTHS[m[1]!.toLowerCase()] ?? 0, Number(m[2])) : null;
}

/** Which way round 03/04/2026 is read, from the dates that leave no doubt. */
export function dateOrderOf(values: string[]): DateOrder | null {
  let dmy = false;
  let mdy = false;
  for (const v of values) {
    const m = /^\s*(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/.exec(v);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return dmy === mdy ? null : dmy ? 'dmy' : 'mdy';
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 500);

/**
 * Banks rarely number CSV lines, so a line is known by its content. Two equal lines in one file are
 * told apart by their position, which makes importing an overlapping file safe.
 */
function withIds(rows: Array<Omit<StatementLine, 'externalId'> & { bankId?: string }>): StatementLine[] {
  const seen = new Map<string, number>();
  return rows.map(({ bankId, ...r }) => {
    const base = bankId ? `id:${bankId}` : createHash('sha256').update(`${r.day}|${r.amount}|${r.description.toLowerCase()}`).digest('hex').slice(0, 32);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...r, externalId: n ? `${base}#${n}` : base };
  });
}

// ── CSV ───────────────────────────────────────────────────────

export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (ch === delimiter) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const NAMES = {
  day: /^((transaction|trans|txn|tran|posting|posted|booking|value|completed|entry|process(ed|ing)?|effective) ?(date|dt|day)|date|dt|day|datum|buchungstag|buchungsdatum|valuta|valutadatum|wertstellung|fecha.*|data.*|date .*|boekdatum|started date)$/,
  description: /(description|narration|narrative|particulars|details?|memo|payee|name|merchant|counterparty|beneficiary|remarks?|verwendungszweck|buchungstext|beg(ü|u)nstigter|empf(ä|a)nger|auftraggeber|concepto|descripci(ó|o)n|descri(ç|c)(ã|a)o|libell(é|e)|omschrijving|naam|causale|descrizione|reference text)/,
  amount: /^((transaction |net |txn )?(amount|amt|value|sum)( .*)?|betrag.*|importe.*|valor.*|montant.*|bedrag.*|importo.*)$/,
  debit: /(debit|withdraw|paid out|money out|payments?$|spent|soll|cargo|d(é|e)bito?|af$|uscite|dare)/,
  credit: /(credit|deposit|paid in|money in|receipts?$|received|haben|abono|cr(é|e)dito?|bij$|entrate|avere)/,
  kind: /^(dr ?\/ ?cr|cr ?\/ ?dr|debit ?\/ ?credit|credit ?\/ ?debit|type|transaction type|d\/c|sign|af bij|indicator|credit debit indicator|soll\/haben)$/,
  reference: /^((transaction|fit|txn|tran|bank) ?(id|ref(erence)?( no)?|number)|fitid|id|unique id)$/,
  balance: /(balance|saldo|solde|running)/,
};

/** Works out which column is which from the header names. */
export function detectColumns(header: string[]): Columns | null {
  const h = header.map((x) => x.toLowerCase().replace(/^\ufeff/, '').replace(/[._]/g, ' ').replace(/\s+/g, ' ').replace(/\((?!.*\/)[^)]*\)/g, '').trim());
  const open = h.map((x) => !NAMES.balance.test(x));
  const find = (re: RegExp) => h.findIndex((x, i) => open[i] && re.test(x));
  const day = find(NAMES.day);
  if (day < 0) return null;
  h.forEach((x, i) => { if (i === day || NAMES.day.test(x)) open[i] = false; }); // "Value Dt" is no amount
  const kind = find(NAMES.kind);
  if (kind >= 0) open[kind] = false;
  const reference = find(NAMES.reference);
  if (reference >= 0) open[reference] = false;
  const amount = find(NAMES.amount);
  const debit = amount >= 0 ? -1 : find(NAMES.debit);
  if (debit >= 0) open[debit] = false;
  const credit = amount >= 0 ? -1 : find(NAMES.credit);
  if (amount < 0 && (debit < 0 || credit < 0)) return null;
  for (const i of [amount, credit]) if (i >= 0) open[i] = false;
  const description = h.flatMap((x, i) => (open[i] && NAMES.description.test(x) ? [i] : [])).slice(0, 3);
  return {
    day, description,
    ...(amount >= 0 ? { amount } : { debit, credit }),
    ...(kind >= 0 ? { kind } : {}), ...(reference >= 0 ? { reference } : {}),
  };
}

export interface CsvOptions { columns?: Columns; dateOrder?: DateOrder }

function readCsv(text: string, opts: CsvOptions): Statement {
  // The delimiter that gives the most rows with the same, larger number of cells.
  const sample = text.slice(0, 20_000);
  const [delimiter] = [',', ';', '\t', '|'].map((d) => {
    const widths = parseCsv(sample, d).map((r) => r.length).filter((n) => n > 2);
    const common = Math.max(0, ...widths.map((w) => widths.filter((x) => x === w).length));
    return [d, common] as const;
  }).sort((a, b) => b[1] - a[1])[0]!;
  const rows = parseCsv(text, delimiter);
  // Banks put the account holder and dates above the table.
  let at = -1;
  let columns: Columns | null = null;
  for (let i = 0; i < Math.min(rows.length, 40) && at < 0; i++) {
    columns = detectColumns(rows[i]!);
    if (columns) at = i;
  }
  if (opts.columns) {
    columns = opts.columns;
    if (at < 0) at = rows.findIndex((r) => r.length > Math.max(columns!.day, columns!.amount ?? 0, columns!.debit ?? 0, columns!.credit ?? 0));
  }
  if (!columns || at < 0) {
    const widest = rows.slice(0, 40).reduce<string[]>((a, r) => (r.length > a.length ? r : a), []);
    return { format: 'csv', lines: [], skipped: rows.length, header: widest };
  }
  const header = rows[at]!;
  const body = rows.slice(at + 1);
  if (body.length > MAX_LINES) throw new StatementError(`This file has more than ${MAX_LINES} lines. Split it into shorter periods.`);
  const days = body.map((r) => r[columns.day] ?? '');
  const found = dateOrderOf(days);
  const ambiguousDates = !opts.dateOrder && !found && days.some((d) => /^\s*\d{1,2}[-/. ]\d{1,2}[-/. ]\d{2,4}/.test(d));
  const dateOrder = opts.dateOrder ?? found ?? 'dmy';
  let skipped = 0;
  const lines = withIds(body.flatMap((r) => {
    const cell = (i: number | undefined) => (i === undefined ? '' : r[i] ?? '');
    const day = parseDay(cell(columns.day), dateOrder);
    let amount: number | null;
    if (columns.amount !== undefined) {
      amount = parseAmount(cell(columns.amount));
      const kind = cell(columns.kind).toLowerCase();
      if (amount && /^(d|dr|dbit|debit|debe|soll|s|af|out|withdrawal)$/.test(kind)) amount = -Math.abs(amount);
    } else {
      // Some banks write money out as a negative number in its own column, others as a positive one.
      amount = Math.abs(parseAmount(cell(columns.credit)) ?? 0) - Math.abs(parseAmount(cell(columns.debit)) ?? 0);
    }
    if (!day || !amount) { skipped++; return []; }
    const parts = [...new Set(columns.description.map(cell).filter(Boolean))];
    return [{ day, amount, description: tidy(parts.join(' ')) || 'No description', bankId: cell(columns.reference) || undefined }];
  }));
  return { format: 'csv', lines, skipped, header, columns, dateOrder, ...(ambiguousDates ? { ambiguousDates } : {}) };
}

// ── OFX and CAMT.053 ──────────────────────────────────────────

const unescapeXml = (s: string) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e: string) => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  if (e[0] !== '#') return named[e.toLowerCase()] ?? all;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
});

/** OFX 1 leaves value tags open, OFX 2 closes them. Reading up to the next tag or line end covers both. */
function readOfx(text: string): Statement {
  const value = (block: string, tag: string) => unescapeXml(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block)?.[1] ?? '').trim();
  const blocks = text.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]!);
  if (blocks.length > MAX_LINES) throw new StatementError(`This file has more than ${MAX_LINES} lines. Split it into shorter periods.`);
  let skipped = 0;
  const lines = withIds(blocks.flatMap((b) => {
    const day = parseDay(value(b, 'DTPOSTED').slice(0, 8), 'dmy');
    const amount = parseAmount(value(b, 'TRNAMT'));
    if (!day || !amount) { skipped++; return []; }
    const parts = [...new Set([value(b, 'NAME'), value(b, 'MEMO')].filter(Boolean))];
    return [{ day, amount, description: tidy(parts.join(' ')) || value(b, 'TRNTYPE') || 'No description', bankId: value(b, 'FITID') || undefined }];
  }));
  return { format: 'ofx', lines, skipped, currency: value(text, 'CURDEF').toUpperCase() || undefined };
}

function readCamt(raw: string): Statement {
  const text = raw.replace(/<(\/?)[A-Za-z0-9]+:/g, '<$1'); // drop namespace prefixes
  const inner = (block: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(block)?.[1];
  const value = (block: string | undefined, tag: string) => unescapeXml((block && inner(block, tag)) ?? '').trim();
  const entries = text.split(/<Ntry(?:\s[^>]*)?>/).slice(1).map((b) => b.split('</Ntry>')[0]!);
  if (entries.length > MAX_LINES) throw new StatementError(`This file has more than ${MAX_LINES} lines. Split it into shorter periods.`);
  let skipped = 0;
  const lines = withIds(entries.flatMap((e) => {
    const details = inner(e, 'NtryDtls');
    const head = e.split('<NtryDtls')[0]!;
    const day = parseDay(value(inner(head, 'BookgDt') ?? inner(head, 'ValDt'), 'Dt') || value(inner(head, 'BookgDt') ?? inner(head, 'ValDt'), 'DtTm'), 'dmy');
    const amount = parseAmount(value(head, 'Amt'));
    if (!day || !amount || /PDNG/.test(value(head, 'Sts'))) { skipped++; return []; }
    const out = value(head, 'CdtDbtInd') === 'DBIT';
    const party = inner(inner(details ?? '', 'RltdPties') ?? '', out ? 'Cdtr' : 'Dbtr');
    const remittance = [...(details ?? '').matchAll(/<Ustrd>([\s\S]*?)<\/Ustrd>/g)].map((m) => unescapeXml(m[1]!)).join(' ');
    const parts = [value(party, 'Nm'), remittance || value(head, 'AddtlNtryInf')].filter(Boolean);
    return [{ day, amount: out ? -amount : amount, description: tidy(parts.join(' ')) || 'No description', bankId: value(head, 'AcctSvcrRef') || undefined }];
  }));
  return { format: 'camt', lines, skipped, currency: /<Ntry[\s\S]*?<Amt\s+Ccy="([A-Z]{3})"/.exec(text)?.[1] };
}

export function readStatement(content: string, opts: CsvOptions = {}): Statement {
  const text = content.replace(/^\ufeff/, '');
  if (/<OFX>/i.test(text)) return readOfx(text);
  if (/<([A-Za-z0-9]+:)?BkToCstmr(Stmt|AcctRpt)/.test(text)) return readCamt(text);
  if (['%PDF', 'PK\u0003\u0004', '\u00d0\u00cf'].some((start) => text.startsWith(start))) throw new StatementError('PDF and Excel files cannot be read. Export the statement as CSV, OFX or CAMT.053.');
  if (/^\s*</.test(text)) throw new StatementError('This file is not a bank statement Veska can read. Use CSV, OFX or CAMT.053.');
  return readCsv(text, opts);
}
