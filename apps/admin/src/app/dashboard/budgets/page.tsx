import { serverFetch } from '@/lib/api';
import { BudgetsClient } from './_components';
import { errorOf, type Budget } from './_shared';

export default async function BudgetsPage() {
  const res = await serverFetch('/budgets').catch(() => null);
  if (!res?.ok) {
    return (
      <BudgetsClient
        budgets={[]}
        loadError={res ? await errorOf(res) : 'Budgets could not be loaded.'}
      />
    );
  }

  const budgets = (await res.json()) as Budget[];
  const rows = await Promise.all(
    budgets.map(async (budget) => {
      const actuals = await serverFetch(`/budgets/${budget.id}/actuals`).catch(() => null);
      const actual = actuals?.ok
        ? ((await actuals.json()) as { totals: { actual: number } }).totals.actual
        : null;
      const planned = (budget.lineItems ?? []).reduce((s, l) => s + Number(l.plannedAmount), 0);
      return { ...budget, planned, actual };
    }),
  );

  return <BudgetsClient budgets={rows} loadError="" />;
}
