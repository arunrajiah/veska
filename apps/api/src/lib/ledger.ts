import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { TenantContext } from '../middleware/tenant-context.js';

type Db = TenantContext['tenantCtx']['db'];
type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export interface Account { code: string; name: string; type: AccountType; standard: boolean }

/** The standard chart. The posting triggers in migration 0041 use these codes, so they cannot be removed. */
export const STANDARD_ACCOUNTS: ReadonlyArray<[string, string, AccountType]> = [
  ['1000', 'Cash and bank', 'asset'],
  ['1100', 'Accounts receivable', 'asset'],
  ['1500', 'Equipment and other assets', 'asset'],
  ['2000', 'Accounts payable', 'liability'],
  ['2100', 'Sales tax payable', 'liability'],
  ['2200', 'Wages payable', 'liability'],
  ['2300', 'Payroll deductions payable', 'liability'],
  ['2500', 'Loans', 'liability'],
  ['3000', "Owner's equity", 'equity'],
  ['4000', 'Sales', 'income'],
  ['4900', 'Other income', 'income'],
  ['6000', 'Wages and salaries', 'expense'],
  ['6100', 'Travel', 'expense'],
  ['6200', 'Meals', 'expense'],
  ['6300', 'Equipment', 'expense'],
  ['6400', 'Software', 'expense'],
  ['6500', 'Office', 'expense'],
  ['6900', 'Other expenses', 'expense'],
];

export async function listAccounts(db: Db, tenantId: string): Promise<Account[]> {
  const own = rowsOf(await db.execute(sql`SELECT code, name, type FROM "ledgerAccounts" WHERE "tenantId"::text = ${tenantId}`));
  const byCode = new Map<string, Account>(STANDARD_ACCOUNTS.map(([code, name, type]) => [code, { code, name, type, standard: true }]));
  for (const a of own) {
    const code = String(a['code']);
    // A standard account can be renamed, never retyped.
    const std = byCode.get(code);
    byCode.set(code, { code, name: String(a['name']), type: std?.type ?? (a['type'] as AccountType), standard: !!std });
  }
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export async function closedThrough(db: Db, tenantId: string): Promise<string | null> {
  const row = rowsOf(await db.execute(sql`SELECT "closedThrough"::text AS day FROM "ledgerSettings" WHERE "tenantId"::text = ${tenantId}`))[0];
  return (row?.['day'] as string | null) ?? null;
}

export interface Balance extends Account { debits: number; credits: number; /** On the side the account normally sits. */ balance: number }

const debitSide = (t: AccountType) => t === 'asset' || t === 'expense';

/** Totals per account for one currency, in cents. */
export async function balances(db: Db, tenantId: string, currency: string, range: { from?: string; to?: string }): Promise<Balance[]> {
  const rows = rowsOf(await db.execute(sql`
    SELECT "accountCode" AS code, sum("debitAmount"::bigint)::text AS debits, sum("creditAmount"::bigint)::text AS credits
    FROM "ledgerEntries"
    WHERE "tenantId"::text = ${tenantId} AND currency = ${currency}
      ${range.from ? sql`AND "postedAt" >= ${range.from}::date` : sql``}
      ${range.to ? sql`AND "postedAt" < ${range.to}::date + 1` : sql``}
    GROUP BY 1
  `));
  const accounts = new Map((await listAccounts(db, tenantId)).map((a) => [a.code, a]));
  return rows.map((r) => {
    const code = String(r['code']);
    // Codes from before accounts were checked still have to show up, or the report would not balance.
    const account = accounts.get(code) ?? { code, name: `Account ${code}`, type: guessType(code), standard: false };
    const debits = Number(r['debits']);
    const credits = Number(r['credits']);
    return { ...account, debits, credits, balance: debitSide(account.type) ? debits - credits : credits - debits };
  }).sort((a, b) => a.code.localeCompare(b.code));
}

export function guessType(code: string): AccountType {
  return ({ '1': 'asset', '2': 'liability', '3': 'equity', '4': 'income' } as Record<string, AccountType>)[code[0] ?? ''] ?? 'expense';
}

const sum = (list: Balance[]) => list.reduce((n, b) => n + b.balance, 0);

export function profitAndLoss(list: Balance[]) {
  const income = list.filter((b) => b.type === 'income');
  const expenses = list.filter((b) => b.type === 'expense');
  return { income, expenses, totalIncome: sum(income), totalExpenses: sum(expenses), netProfit: sum(income) - sum(expenses) };
}

/** Profit that has not been moved to equity by a journal shows as its own line, so both sides agree. */
export function balanceSheet(list: Balance[]) {
  const of = (t: AccountType) => list.filter((b) => b.type === t);
  const earnings = profitAndLoss(list).netProfit;
  const totalAssets = sum(of('asset'));
  const totalLiabilities = sum(of('liability'));
  const totalEquity = sum(of('equity')) + earnings;
  return {
    assets: of('asset'), liabilities: of('liability'), equity: of('equity'), earnings,
    totalAssets, totalLiabilities, totalEquity, balanced: totalAssets === totalLiabilities + totalEquity,
  };
}

export interface JournalLine { accountCode: string; debit: number; credit: number; description?: string }

/** What is wrong with a journal someone typed in, or null. Amounts in cents. */
export function journalProblem(lines: JournalLine[], codes: Set<string>, day: string, closed: string | null): string | null {
  const unknown = lines.find((l) => !codes.has(l.accountCode));
  if (unknown) return `There is no account ${unknown.accountCode}`;
  if (lines.some((l) => l.debit > 0 === l.credit > 0)) return 'Each line needs either a debit or a credit';
  const debits = lines.reduce((n, l) => n + l.debit, 0);
  const credits = lines.reduce((n, l) => n + l.credit, 0);
  if (debits !== credits) return 'Journal does not balance: debits must equal credits';
  if (closed && day <= closed) return `The books are closed up to ${closed}`;
  return null;
}

export async function postJournal(
  db: Db, tenantId: string, j: { lines: JournalLine[]; currency: string; day: string; description: string; createdBy?: string | null },
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO "ledgerEntries" ("tenantId", "journalId", "accountCode", "debitAmount", "creditAmount", currency, description,
      "postedAt", "periodYear", "periodMonth", "createdBy", source)
    VALUES ${sql.join(j.lines.map((l) => sql`(${tenantId}::uuid, ${id}::uuid, ${l.accountCode}, ${String(l.debit)}, ${String(l.credit)}, ${j.currency},
      ${l.description || j.description}, ${j.day}::date + interval '12 hours', ${j.day.slice(0, 4)}, ${j.day.slice(5, 7)}, ${j.createdBy ?? null}::uuid, 'manual')`), sql`, `)}
  `);
  return id;
}
