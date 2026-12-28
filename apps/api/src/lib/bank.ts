/**
 * Bank accounts, statement lines and what settles them. The cash entries linked to a line always add up
 * to its amount: that is checked before every commit, so a line can never count money twice.
 */
import { sql } from 'drizzle-orm';
import type { TenantContext } from '../middleware/tenant-context.js';
import { applyPayment, removeBankPayment, totalCents, paidCents } from './invoice-money.js';
import { closedThrough, listAccounts, postJournal, type JournalLine } from './ledger.js';
import { ruleFor, suggest, type Candidate, type Line, type Rule, type Suggestion } from './bank-matching.js';
import type { StatementLine } from './bank-statements.js';

export type Db = TenantContext['tenantCtx']['db'];
type Row = Record<string, unknown>;
export const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const CASH = '1000';

export class BankError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 422 = 409) { super(message); }
}

/** Days are stored at noon UTC, so they are read back in UTC. */
const postedDay = sql`("postedAt" AT TIME ZONE 'UTC')::date`;

const today = () => new Date().toISOString().slice(0, 10);
const dayAfter = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
/** The closest day that is still open. */
async function openDay(db: Db, tenantId: string, day: string): Promise<string> {
  const closed = await closedThrough(db, tenantId);
  if (!closed || day > closed) return day;
  const next = dayAfter(closed);
  return next > today() ? next : today();
}

export interface BankAccount { id: string; name: string; currency: string; openingDay: string; openingBalance: number; openingJournalId: string | null }

export async function getAccount(db: Db, tenantId: string, id: string): Promise<BankAccount> {
  const r = rowsOf(await db.execute(sql`SELECT *, "openingDay"::text AS day FROM "bankAccounts" WHERE "tenantId"::text = ${tenantId} AND id::text = ${id}`))[0];
  if (!r) throw new BankError('Bank account not found', 404);
  return {
    id, name: String(r['name']), currency: String(r['currency']), openingDay: String(r['day']), openingBalance: Number(r['openingBalance']),
    openingJournalId: (r['openingJournalId'] as string | null) ?? null,
  };
}

/** Brings the books to the opening balance of the first account in a currency. Later accounts add theirs on top. */
export async function createAccount(
  db: Db, tenantId: string, a: { name: string; currency: string; openingDay: string; openingBalance: number; createdBy: string | null },
): Promise<BankAccount> {
  const id = await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`bank:${tenantId}`}))`);
    const others = rowsOf(await tx.execute(sql`SELECT 1 FROM "bankAccounts" WHERE "tenantId"::text = ${tenantId} AND currency = ${a.currency} LIMIT 1`)).length > 0;
    const books = others ? 0 : Number(rowsOf(await tx.execute(sql`
      SELECT COALESCE(sum("debitAmount"::bigint - "creditAmount"::bigint), 0)::text AS cash FROM "ledgerEntries"
      WHERE "tenantId"::text = ${tenantId} AND currency = ${a.currency} AND "accountCode" = ${CASH} AND ${postedDay} < ${a.openingDay}::date
    `))[0]?.['cash'] ?? 0);
    const missing = a.openingBalance - books;
    const journalId = missing === 0 ? null : await postJournal(tx, tenantId, {
      currency: a.currency, day: await openDay(tx, tenantId, new Date(Date.parse(a.openingDay) - 86_400_000).toISOString().slice(0, 10)),
      description: `Opening balance: ${a.name}`, createdBy: a.createdBy,
      lines: [side(CASH, missing), side('3000', -missing)],
    });
    return String(rowsOf(await tx.execute(sql`
      INSERT INTO "bankAccounts" ("tenantId", name, currency, "openingDay", "openingBalance", "openingJournalId", "createdBy")
      VALUES (${tenantId}::uuid, ${a.name}, ${a.currency}, ${a.openingDay}::date, ${a.openingBalance}, ${journalId}::uuid, ${a.createdBy}::uuid) RETURNING id
    `))[0]!['id']);
  });
  return getAccount(db, tenantId, id);
}

/** A journal line from a signed amount, debits positive. */
const side = (accountCode: string, cents: number): JournalLine => ({ accountCode, debit: Math.max(cents, 0), credit: Math.max(-cents, 0) });

/** Only an account whose lines settled nothing can go. Its opening balance is taken back out of the books. */
export async function removeAccount(db: Db, tenantId: string, id: string, by: string | null): Promise<void> {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const account = await getAccount(tx, tenantId, id);
    const [used] = rowsOf(await tx.execute(sql`
      SELECT 1 FROM "bankLines" l WHERE l."accountId" = ${id}::uuid AND (l.status = 'settled' OR EXISTS (SELECT 1 FROM "bankMatches" m WHERE m."lineId" = l.id)) LIMIT 1
    `));
    if (used) throw new BankError('Lines of this account are in the books, so it cannot be removed');
    if (account.openingJournalId) {
      const posted = rowsOf(await tx.execute(sql`SELECT * FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "journalId" = ${account.openingJournalId}::uuid`));
      const marker = `Reversal of ${account.openingJournalId}`;
      const [undone] = rowsOf(await tx.execute(sql`SELECT 1 FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND description = ${marker} LIMIT 1`));
      if (posted.length && !undone) {
        await postJournal(tx, tenantId, {
          currency: account.currency, day: await openDay(tx, tenantId, today()), description: marker, createdBy: by,
          lines: posted.map((e) => ({ accountCode: String(e['accountCode']), debit: Number(e['creditAmount']), credit: Number(e['debitAmount']) })),
        });
      }
    }
    await tx.execute(sql`DELETE FROM "bankAccounts" WHERE id = ${id}::uuid`);
  });
}

// ── Importing ─────────────────────────────────────────────────

export async function importLines(db: Db, tenantId: string, account: BankAccount, lines: StatementLine[]): Promise<{ added: number; alreadyHere: number; tooOld: number }> {
  const recent = lines.filter((l) => l.day >= account.openingDay);
  let added = 0;
  for (let i = 0; i < recent.length; i += 1000) {
    added += rowsOf(await db.execute(sql`
      INSERT INTO "bankLines" ("tenantId", "accountId", day, amount, description, "externalId")
      SELECT ${tenantId}::uuid, ${account.id}::uuid, x.day, x.amount, x.description, x."externalId"
      FROM jsonb_to_recordset(${JSON.stringify(recent.slice(i, i + 1000)).replaceAll('\\u0000', '')}::jsonb) AS x(day date, amount bigint, description text, "externalId" text)
      ON CONFLICT ("accountId", "externalId") DO NOTHING RETURNING id
    `)).length;
  }
  return { added, alreadyHere: recent.length - added, tooOld: lines.length - recent.length };
}

export async function listRules(db: Db, tenantId: string): Promise<Rule[]> {
  return rowsOf(await db.execute(sql`SELECT id, contains, direction, "accountCode" FROM "bankRules" WHERE "tenantId"::text = ${tenantId} ORDER BY contains`)) as unknown as Rule[];
}

const lineOf = (r: Row): Line => ({ id: String(r['id']), day: String(r['day']).slice(0, 10), amount: Number(r['amount']), description: String(r['description']) });

export async function newLines(db: Db, tenantId: string, accountId: string, limit = 2000): Promise<Line[]> {
  return rowsOf(await db.execute(sql`
    SELECT id, day::text AS day, amount::text AS amount, description FROM "bankLines"
    WHERE "tenantId"::text = ${tenantId} AND "accountId" = ${accountId}::uuid AND status = 'new' ORDER BY day, "createdAt" LIMIT ${limit}
  `)).map(lineOf);
}

/** Books lines that a rule covers. A line that clearly pays a document is left for that. */
export async function applyRules(db: Db, tenantId: string, account: BankAccount, by: string | null): Promise<number> {
  const rules = await listRules(db, tenantId);
  if (!rules.length) return 0;
  const lines = (await newLines(db, tenantId, account.id)).filter((l) => ruleFor(l, rules));
  if (!lines.length) return 0;
  const suggestions = suggest(lines, await candidates(db, tenantId, account.currency));
  let done = 0;
  for (const line of lines) {
    if ((suggestions.get(line.id)?.[0]?.score ?? 0) >= 75) continue;
    const rule = ruleFor(line, rules)!;
    try {
      await settle(db, tenantId, line.id, [{ type: 'account', code: rule.accountCode }], by, rule.id);
      done++;
    } catch (err) {
      // An account that was removed, or a line someone else just settled. The line stays in the list.
      if (!(err instanceof BankError)) throw err;
    }
  }
  return done;
}

// ── Suggesting ────────────────────────────────────────────────

/** Open documents, and cash movements in the books that no bank line has claimed. */
export async function candidates(db: Db, tenantId: string, currency: string): Promise<Candidate[]> {
  const [entries, documents] = await Promise.all([
    unclaimedEntries(db, tenantId, currency, 5000),
    db.execute(sql`
      SELECT r.id, r."entityType", r.data, ct.name AS "contactName", v.name AS "vendorName", "veskaDay"(r.data->>'issue_date', r.data->>'date', r."createdAt"::text)::text AS day
      FROM "entityRecords" r
      LEFT JOIN "crmContacts" ct ON ct."tenantId" = r."tenantId"::text AND ct.id = COALESCE(r.data->>'customer_id', r.data->>'contactId')
      LEFT JOIN "vendors" v ON v."tenantId"::text = r."tenantId"::text AND v.id::text = COALESCE(r.data->>'vendorId', r.data->>'supplierId')
      WHERE r."tenantId"::text = ${tenantId} AND r."deletedAt" IS NULL AND upper(COALESCE(NULLIF(r.data->>'currency', ''), 'USD')) = ${currency}
        AND ((r."entityType" = 'Invoice' AND r.data->>'status' IN ('sent', 'viewed', 'open', 'overdue', 'partially_paid'))
          OR (r."entityType" = 'Expense' AND r.data->>'status' = 'approved'))
      ORDER BY r."createdAt" DESC LIMIT 5000
    `),
  ]);
  return [
    ...entries.map((e): Candidate => ({ type: 'entry', id: e.id, amount: e.amount, day: e.day, label: e.description, number: e.description.replace(/^Payment: (Invoice|Bill) /, '') })),
    ...rowsOf(documents).flatMap((r): Candidate[] => {
      const d = (r['data'] ?? {}) as Row;
      const owed = totalCents(d) - paidCents(d);
      if (owed <= 0) return [];
      const expense = r['entityType'] === 'Expense';
      const bill = !expense && !!(d['vendorId'] ?? d['supplierId']);
      const number = expense ? null : ((d['number'] ?? d['invoiceNumber']) as string | null) ?? null;
      const name = expense ? null : (bill ? r['vendorName'] ?? d['vendorName'] : d['customer_name'] || r['contactName'] || d['contactName']) as string | null;
      const what = expense ? `Expense: ${String(d['description'] ?? '')}` : `${bill ? 'Bill' : 'Invoice'} ${number ?? ''}`.trim();
      return [{
        type: 'document', id: String(r['id']), amount: bill || expense ? -owed : owed, day: String(r['day']), number, party: name,
        label: name ? `${what}, ${name}` : what,
      }];
    }),
  ];
}

export interface CashEntry { id: string; day: string; amount: number; description: string }

/** Cash movements since statements began that no bank line explains yet. */
export async function unclaimedEntries(db: Db, tenantId: string, currency: string, limit: number): Promise<CashEntry[]> {
  return rowsOf(await db.execute(sql`
    SELECT id, ${postedDay}::text AS day, ("debitAmount"::bigint - "creditAmount"::bigint)::text AS amount, description FROM "ledgerEntries"
    WHERE ${unclaimed(tenantId, currency)} ORDER BY "postedAt" DESC LIMIT ${limit}
  `)).map((r) => ({ id: String(r['id']), day: String(r['day']), amount: Number(r['amount']), description: String(r['description']) }));
}

const unclaimed = (tenantId: string, currency: string) => sql`
  "tenantId"::text = ${tenantId} AND currency = ${currency} AND "accountCode" = ${CASH}
  AND NOT EXISTS (SELECT 1 FROM "bankMatches" m WHERE m."entryId" = "ledgerEntries".id)
  AND ${postedDay} >= (SELECT min("openingDay") FROM "bankAccounts" WHERE "tenantId"::text = ${tenantId} AND currency = ${currency})
  AND "journalId" NOT IN (SELECT "openingJournalId" FROM "bankAccounts" WHERE "tenantId"::text = ${tenantId} AND "openingJournalId" IS NOT NULL)
`;

/** Why the bank and the books differ, per currency. Amounts in cents. */
export async function reconciliation(db: Db, tenantId: string): Promise<Array<{ currency: string; bank: number; books: number; toReview: number; ignored: number; onlyInBooks: number; other: number }>> {
  const rows = rowsOf(await db.execute(sql`
    SELECT a.currency, sum(a."openingBalance")::text AS opening, sum(l.total)::text AS total, sum(l.new)::text AS new, sum(l.ignored)::text AS ignored
    FROM "bankAccounts" a CROSS JOIN LATERAL (
      SELECT COALESCE(sum(amount), 0) AS total, COALESCE(sum(amount) FILTER (WHERE status = 'new'), 0) AS new, COALESCE(sum(amount) FILTER (WHERE status = 'ignored'), 0) AS ignored
      FROM "bankLines" WHERE "accountId" = a.id
    ) l WHERE a."tenantId"::text = ${tenantId} GROUP BY 1 ORDER BY 1
  `));
  return Promise.all(rows.map(async (r) => {
    const currency = String(r['currency']);
    const books = rowsOf(await db.execute(sql`
      SELECT COALESCE(sum("debitAmount"::bigint - "creditAmount"::bigint), 0)::text AS books,
        COALESCE(sum("debitAmount"::bigint - "creditAmount"::bigint) FILTER (WHERE ${unclaimed(tenantId, currency)}), 0)::text AS open
      FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND currency = ${currency} AND "accountCode" = ${CASH}
    `))[0]!;
    const bank = Number(r['opening']) + Number(r['total']);
    const out = { currency, bank, books: Number(books['books']), toReview: Number(r['new']), ignored: Number(r['ignored']), onlyInBooks: Number(books['open']) };
    // What is left comes from entries dated before the first statement but added later.
    return { ...out, other: bank - out.books - out.toReview - out.ignored + out.onlyInBooks };
  }));
}

export async function suggestionsFor(db: Db, tenantId: string, account: BankAccount): Promise<Map<string, Suggestion[]>> {
  return suggest(await newLines(db, tenantId, account.id), await candidates(db, tenantId, account.currency));
}

// ── Settling ──────────────────────────────────────────────────

export type Target =
  | { type: 'entry'; id: string }
  /** `amount` is what this line pays of the document, as a positive number of cents. Left out: all that is owed. */
  | { type: 'document'; id: string; amount?: number }
  /** `amount` counts like the line itself: money in is positive. Left out: whatever the other parts leave over. */
  | { type: 'account'; code: string; amount?: number };

type Settled =
  | { type: 'entry'; id: string; label: string }
  | { type: 'document'; id: string; entityType: string; status: string; label: string }
  | { type: 'account'; journalId: string; label: string };

async function lockLine(tx: Db, tenantId: string, lineId: string) {
  const r = rowsOf(await tx.execute(sql`
    SELECT l.id, l.day::text AS day, l.amount::text AS amount, l.description, l.status, l."settledWith", a.currency
    FROM "bankLines" l JOIN "bankAccounts" a ON a.id = l."accountId"
    WHERE l."tenantId"::text = ${tenantId} AND l.id::text = ${lineId} FOR UPDATE OF l
  `))[0];
  if (!r) throw new BankError('Bank line not found', 404);
  return { ...lineOf(r), status: String(r['status']), currency: String(r['currency']), settledWith: r['settledWith'] as Settled[] };
}

/** Links the cash entries that this transaction made for a document. now() is the same throughout a transaction. */
const claimNew = (tx: Db, tenantId: string, documentId: string, lineId: string) => tx.execute(sql`
  INSERT INTO "bankMatches" ("entryId", "lineId", "tenantId") SELECT id, ${lineId}::uuid, "tenantId" FROM "ledgerEntries"
  WHERE "tenantId"::text = ${tenantId} AND "referenceId" = ${documentId}::uuid AND "accountCode" = ${CASH} AND "createdAt" = now()
  ON CONFLICT DO NOTHING
`);

const claimJournal = (tx: Db, tenantId: string, journalId: string, lineId: string) => tx.execute(sql`
  INSERT INTO "bankMatches" ("entryId", "lineId", "tenantId") SELECT id, ${lineId}::uuid, "tenantId" FROM "ledgerEntries"
  WHERE "tenantId"::text = ${tenantId} AND "journalId" = ${journalId}::uuid AND "accountCode" = ${CASH}
`);

async function linkedTotal(tx: Db, lineId: string): Promise<number> {
  return Number(rowsOf(await tx.execute(sql`
    SELECT COALESCE(sum("debitAmount"::bigint - "creditAmount"::bigint), 0)::text AS n FROM "bankMatches" m JOIN "ledgerEntries" e ON e.id = m."entryId" WHERE m."lineId" = ${lineId}::uuid
  `))[0]!['n']);
}

async function lockDocument(tx: Db, tenantId: string, id: string) {
  const r = rowsOf(await tx.execute(sql`
    SELECT id, "entityType", data FROM "entityRecords"
    WHERE "tenantId"::text = ${tenantId} AND id::text = ${id} AND "entityType" IN ('Invoice', 'Expense') AND "deletedAt" IS NULL FOR UPDATE
  `))[0];
  return r ? { id, entityType: String(r['entityType']), data: r['data'] as Row } : null;
}

const saveDocument = (tx: Db, id: string, data: Row) =>
  tx.execute(sql`UPDATE "entityRecords" SET data = ${JSON.stringify(data)}::jsonb, "updatedAt" = now() WHERE id = ${id}::uuid`);

const units = (cents: number) => (cents / 100).toFixed(2);

export interface PaidDocument { id: string; amount: number; finished: boolean }

/** Books one bank line. Returns the invoices it paid, so the caller can tell other systems. */
export async function settle(db: Db, tenantId: string, lineId: string, targets: Target[], by: string | null, ruleId: string | null = null): Promise<PaidDocument[]> {
  if (!targets.length) throw new BankError('Choose what this line is', 400);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const line = await lockLine(tx, tenantId, lineId);
    if (line.status !== 'new') throw new BankError('This line is already settled');
    const done: Settled[] = [];
    const paid: PaidDocument[] = [];
    let left = line.amount;

    for (const t of targets) {
      if (t.type === 'entry') {
        const e = rowsOf(await tx.execute(sql`
          SELECT description, ("debitAmount"::bigint - "creditAmount"::bigint)::text AS amount FROM "ledgerEntries"
          WHERE "tenantId"::text = ${tenantId} AND id::text = ${t.id} AND "accountCode" = ${CASH} AND currency = ${line.currency}
        `))[0];
        if (!e) throw new BankError('This entry is not in the books', 404);
        const [claimed] = rowsOf(await tx.execute(sql`
          INSERT INTO "bankMatches" ("entryId", "lineId", "tenantId") VALUES (${t.id}::uuid, ${lineId}::uuid, ${tenantId}::uuid) ON CONFLICT DO NOTHING RETURNING "entryId"
        `));
        if (!claimed) throw new BankError('This entry is already matched to another line');
        left -= Number(e['amount']);
        done.push({ type: 'entry', id: t.id, label: String(e['description']) });
      } else if (t.type === 'document') {
        const doc = await lockDocument(tx, tenantId, t.id);
        if (!doc) throw new BankError('This document no longer exists', 404);
        const { data } = doc;
        const status = String(data['status']);
        if (String(data['currency'] || 'USD').toUpperCase() !== line.currency) throw new BankError(`This document is not in ${line.currency}`, 422);
        let next: Row;
        let amount: number;
        let label: string;
        if (doc.entityType === 'Expense') {
          amount = totalCents(data);
          if (status !== 'approved') throw new BankError('Only approved expenses can be paid');
          if (t.amount !== undefined && t.amount !== amount) throw new BankError(`An expense is paid in one go: ${units(amount)}`, 422);
          next = { ...data, status: 'paid', payment_date: line.day };
          left += amount;
          label = `Expense: ${String(data['description'] ?? '')}`;
        } else {
          if (!['sent', 'viewed', 'open', 'overdue', 'partially_paid'].includes(status)) throw new BankError(`This invoice is ${status.replace(/_/g, ' ')}, so it cannot take a payment`);
          const r = applyPayment(data, { ...(t.amount === undefined ? {} : { amount: t.amount / 100 }), date: line.day, method: 'Bank transfer', bankLineId: lineId });
          if ('error' in r) throw new BankError(r.error, 422);
          next = r.data;
          amount = Math.round(r.paid * 100);
          const bill = !!(data['vendorId'] ?? data['supplierId']);
          left -= bill ? -amount : amount;
          label = `${bill ? 'Bill' : 'Invoice'} ${String(data['number'] ?? data['invoiceNumber'] ?? '')}`.trim();
          if (!bill) paid.push({ id: doc.id, amount, finished: next['status'] === 'paid' });
        }
        await saveDocument(tx, doc.id, next);
        await claimNew(tx, tenantId, doc.id, lineId);
        done.push({ type: 'document', id: doc.id, entityType: doc.entityType, status, label });
      }
    }

    const parts = targets.filter((t) => t.type === 'account');
    if (parts.length) {
      const names = new Map((await listAccounts(tx, tenantId)).map((a) => [a.code, a.name]));
      const open = parts.filter((p) => p.amount === undefined);
      if (open.length > 1) throw new BankError('Give an amount for each account', 400);
      const fixed = parts.reduce((n, p) => n + (p.amount ?? 0), 0);
      const booked = parts.map((p) => ({ code: p.code, amount: p.amount ?? left - fixed })).filter((p) => p.amount !== 0);
      for (const p of booked) {
        if (p.code === CASH) throw new BankError('Pick another account. For a transfer between your own accounts, use Ignore.', 422);
        if (!names.has(p.code)) throw new BankError(`There is no account ${p.code}`, 422);
      }
      const total = booked.reduce((n, p) => n + p.amount, 0);
      if (booked.length) {
        const journalId = await postJournal(tx, tenantId, {
          currency: line.currency, day: await openDay(tx, tenantId, line.day), description: line.description, createdBy: by,
          lines: [...(total ? [side(CASH, total)] : []), ...booked.map((p) => side(p.code, -p.amount))],
        });
        await claimJournal(tx, tenantId, journalId, lineId);
        done.push({ type: 'account', journalId, label: booked.map((p) => names.get(p.code)!).join(', ') });
        left -= total;
      }
    }

    if (left !== 0) throw new BankError(`The parts do not add up to this line. ${units(Math.abs(left))} is ${left > 0 === line.amount > 0 ? 'left over' : 'too much'}.`, 422);
    if (await linkedTotal(tx, lineId) !== line.amount) throw new BankError('The books do not agree with this line. Nothing was changed.');
    await tx.execute(sql`
      UPDATE "bankLines" SET status = 'settled', "settledWith" = ${JSON.stringify(done)}::jsonb, "settledBy" = ${by}::uuid, "settledAt" = now(), "ruleId" = ${ruleId}::uuid
      WHERE id = ${lineId}::uuid
    `);
    return paid;
  });
}

/** Puts a line back in the list. Entries stay in the ledger with a counter entry, as everywhere else. */
export async function undo(db: Db, tenantId: string, lineId: string, by: string | null): Promise<void> {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const line = await lockLine(tx, tenantId, lineId);
    if (line.status === 'new') throw new BankError('This line is not settled');
    for (const s of line.settledWith) {
      if (s.type === 'entry') {
        await tx.execute(sql`DELETE FROM "bankMatches" WHERE "entryId" = ${s.id}::uuid AND "lineId" = ${lineId}::uuid`);
      } else if (s.type === 'document') {
        const doc = await lockDocument(tx, tenantId, s.id);
        if (!doc) throw new BankError(`${s.label} was deleted, so this cannot be undone`);
        let next: Row | null;
        if (doc.entityType === 'Expense') {
          next = doc.data['status'] === 'paid' ? { ...doc.data, status: s.status } : null;
          if (next) delete next['payment_date'];
        } else next = removeBankPayment(doc.data, lineId, s.status);
        if (!next) throw new BankError(`${s.label} was changed since, so this cannot be undone`);
        await saveDocument(tx, doc.id, next);
        await claimNew(tx, tenantId, doc.id, lineId);
      } else {
        const posted = rowsOf(await tx.execute(sql`SELECT * FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "journalId" = ${s.journalId}::uuid`));
        const journalId = await postJournal(tx, tenantId, {
          currency: line.currency, day: await openDay(tx, tenantId, line.day), description: `Reversal of ${s.journalId}`, createdBy: by,
          lines: posted.map((e) => ({ accountCode: String(e['accountCode']), debit: Number(e['creditAmount']), credit: Number(e['debitAmount']) })),
        });
        await claimJournal(tx, tenantId, journalId, lineId);
      }
    }
    if (await linkedTotal(tx, lineId) !== 0) throw new BankError('The books changed since, so this cannot be undone');
    await tx.execute(sql`UPDATE "bankLines" SET status = 'new', "settledWith" = '[]', "settledBy" = NULL, "settledAt" = NULL, "ruleId" = NULL WHERE id = ${lineId}::uuid`);
  });
}

export async function setIgnored(db: Db, tenantId: string, lineId: string, by: string | null): Promise<void> {
  const [row] = rowsOf(await db.execute(sql`
    UPDATE "bankLines" SET status = 'ignored', "settledBy" = ${by}::uuid, "settledAt" = now()
    WHERE "tenantId"::text = ${tenantId} AND id::text = ${lineId} AND status = 'new' RETURNING id
  `));
  if (!row) throw new BankError('This line is already settled');
}
