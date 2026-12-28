import Link from 'next/link';
import { Plus, PieChart, TrendingUp, TrendingDown } from 'lucide-react';
import { fmt, periodLabel, type Budget } from './_shared';

/** `actual` is null when it could not be loaded. */
type BudgetRow = Budget & { planned: number; actual: number | null };

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  approved: 'bg-blue-50 text-blue-700',
  active: 'bg-green-50 text-green-700',
  closed: 'bg-gray-100 text-gray-500',
};

function ProgressBar({ pct }: { pct: number }) {
  const color = pct > 90 ? 'bg-red-500' : pct > 70 ? 'bg-yellow-400' : 'bg-green-500';
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${color}`}
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
      <span className="text-xs text-gray-500 w-10 text-right">{pct.toFixed(0)}%</span>
    </div>
  );
}

export function BudgetsClient({ budgets, loadError }: { budgets: BudgetRow[]; loadError: string }) {
  // Different currencies cannot be added up, so each gets its own total.
  const totals = new Map<string, { planned: number; actual: number }>();
  for (const b of budgets) {
    const t = totals.get(b.currency) ?? { planned: 0, actual: 0 };
    totals.set(b.currency, { planned: t.planned + b.planned, actual: t.actual + (b.actual ?? 0) });
  }
  const sums = [...totals];
  const missing = budgets.some((b) => b.actual === null);
  const only = sums.length === 1 && !missing ? sums[0]![1] : null;
  const utilPct = only && only.planned > 0 ? (only.actual / only.planned) * 100 : null;
  const utilColor =
    utilPct === null
      ? 'text-gray-400'
      : utilPct >= 90
        ? 'text-red-600'
        : utilPct >= 70
          ? 'text-yellow-600'
          : 'text-green-700';

  return (
    <div className="px-8 py-8 max-w-6xl">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">Budgets</h1>
        <Link
          href="/dashboard/budgets/new"
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} />
          New Budget
        </Link>
      </div>

      {loadError && (
        <div className="mb-6 text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {loadError}
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-4 gap-4 mb-6">
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <div className="flex items-center gap-2 mb-1">
            <PieChart size={13} className="text-gray-400" />
            <p className="text-xs text-gray-500">Total Budgets</p>
          </div>
          <p className="text-xl font-semibold text-gray-900">{budgets.length}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <div className="flex items-center gap-2 mb-1">
            <TrendingUp size={13} className="text-gray-400" />
            <p className="text-xs text-gray-500">Total Planned</p>
          </div>
          <p className="text-xl font-semibold text-gray-900">
            {sums.map(([cur, t]) => fmt(t.planned, cur)).join(', ') || '-'}
          </p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <div className="flex items-center gap-2 mb-1">
            <TrendingDown size={13} className="text-gray-400" />
            <p className="text-xs text-gray-500">Total Actual</p>
          </div>
          <p className="text-xl font-semibold text-gray-900">
            {missing ? '-' : sums.map(([cur, t]) => fmt(t.actual, cur)).join(', ') || '-'}
          </p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <p className="text-xs text-gray-500 mb-1">% Utilization</p>
          <p className={`text-xl font-semibold ${utilColor}`}>
            {utilPct === null ? '-' : `${utilPct.toFixed(1)}%`}
          </p>
          {utilPct !== null && (
            <div className="mt-2 h-1.5 bg-gray-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${utilPct >= 90 ? 'bg-red-500' : utilPct >= 70 ? 'bg-yellow-400' : 'bg-green-500'}`}
                style={{ width: `${Math.min(utilPct, 100)}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      {loadError ? null : budgets.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No budgets yet.</p>
          <Link
            href="/dashboard/budgets/new"
            className="mt-4 inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
          >
            <Plus size={14} /> Create first budget
          </Link>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Budget Name
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Categories
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Period</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Planned</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Actual</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">
                  Remaining
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 w-36">
                  Progress
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {budgets.map((b) => {
                const remaining = b.actual === null ? null : b.planned - b.actual;
                const pct = b.planned > 0 ? ((b.actual ?? 0) / b.planned) * 100 : 0;
                const categories = [...new Set((b.lineItems ?? []).map((l) => l.category))];
                return (
                  <tr
                    key={b.id}
                    className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900">{b.name}</p>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 capitalize">
                        {categories.length > 2
                          ? `${categories.length} categories`
                          : categories.join(', ') || 'None yet'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 capitalize">{periodLabel(b)}</td>
                    <td className="px-4 py-3 text-right text-gray-900">
                      {fmt(b.planned, b.currency)}
                    </td>
                    <td className="px-4 py-3 text-right text-gray-900">
                      {b.actual === null ? '-' : fmt(b.actual, b.currency)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-medium ${(remaining ?? 0) < 0 ? 'text-red-600' : 'text-gray-900'}`}
                    >
                      {remaining === null ? '-' : fmt(remaining, b.currency)}
                    </td>
                    <td className="px-4 py-3 w-36">
                      <ProgressBar pct={pct} />
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${STATUS_COLORS[b.status] ?? 'bg-gray-100 text-gray-600'}`}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/dashboard/budgets/${b.id}`}
                        className="text-xs text-gray-500 hover:text-gray-900"
                      >
                        View →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
