import { sql } from 'drizzle-orm';
import type { Database } from '@veska/core';
import { DAY, ISSUED, TOTAL, usdConverter } from './invoice-sql.js';
import { getExchangeRates } from '../services/exchange-rates.service.js';

export interface BudgetPeriod {
  fiscalYear: number;
  period: string;
  quarter: number | null;
  month: number | null;
  currency?: string;
}

export interface BudgetLine {
  category: string;
  entityType: string | null;
}

/** Compute the inclusive [startDate, endDate] for a budget's period. */
export function budgetDateRange(
  fiscalYear: number,
  period: string,
  quarter: number | null,
  month: number | null,
): { startDate: string; endDate: string } {
  if (period === 'monthly' && month != null) {
    const start = new Date(Date.UTC(fiscalYear, month - 1, 1));
    const end = new Date(Date.UTC(fiscalYear, month, 0)); // last day of month
    return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
  }
  if (period === 'quarterly' && quarter != null) {
    const startMonth = (quarter - 1) * 3; // 0-indexed
    const start = new Date(Date.UTC(fiscalYear, startMonth, 1));
    const end = new Date(Date.UTC(fiscalYear, startMonth + 3, 0));
    return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
  }
  // annual (default)
  return {
    startDate: `${fiscalYear}-01-01`,
    endDate: `${fiscalYear}-12-31`,
  };
}

/** Amounts are recorded in many currencies; a budget is compared in its own. */
export async function totalIn(currency: string) {
  const usd = await usdConverter();
  const rate = (await getExchangeRates())[currency] ?? 1;
  return sql`(${usd(TOTAL)} * ${rate}::numeric)`;
}

const EXPENSE_CATEGORIES = new Set(['travel', 'meals', 'equipment', 'software', 'office', 'other']);

/** Adds what was really spent (or invoiced) to each line of a budget, in the budget's currency. */
export async function withActuals<T extends BudgetLine>(
  db: Pick<Database, 'execute'>,
  tenantId: string,
  budget: BudgetPeriod,
  lines: T[],
): Promise<Array<T & { actualAmount: number }>> {
  const amount = await totalIn(budget.currency ?? 'USD');
  const { startDate, endDate } = budgetDateRange(budget.fiscalYear, budget.period, budget.quarter, budget.month);

  return Promise.all(
    lines.map(async (line) => {
      // Only lines linked to a kind of record have actuals.
      if (!line.entityType) return { ...line, actualAmount: 0 };

      // A line named after an expense category counts that category, so two lines do not count the same expense.
      const category = line.category.trim().toLowerCase();
      const ofCategory =
        line.entityType === 'Expense' && EXPENSE_CATEGORIES.has(category)
          ? sql`AND data->>'category' = ${category}`
          : sql``;
      const result = await db.execute(sql`
        SELECT ROUND(COALESCE(SUM(${amount}), 0), 2) AS total
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = ${line.entityType}
          ${ofCategory}
          AND COALESCE(data->>'status', '') NOT IN ('rejected', 'cancelled')
          AND ("entityType" <> 'Invoice' OR ${ISSUED})
          AND ${DAY} >= ${startDate}::date
          AND ${DAY} <= ${endDate}::date
          AND "deletedAt" IS NULL
      `);
      // createDatabase adds `.rows` to the driver's array.
      const { rows } = result as unknown as { rows: Array<{ total: string }> };
      return { ...line, actualAmount: Number(rows[0]?.total ?? 0) };
    }),
  );
}
